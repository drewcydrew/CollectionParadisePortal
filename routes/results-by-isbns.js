const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  const TABLE = TABLES.SEARCHTABLE;
  const ISBNTABLE = TABLES.ISBNTABLE;
  const MAX_ISBNS = 500;

  /**
   * Normalise a raw ISBN string:
   * - Take the first token before any space or '(' (strips trailing annotations)
   * - Strip all non-digit / non-X characters (removes hyphens, dots, etc.)
   * - Uppercase so ISBN-10 check digit 'x' becomes 'X'
   */
  function normaliseIsbn(raw) {
    return String(raw || '')
      .trim()
      .split(/[\s(]/)[0]
      .replace(/[^0-9Xx]/g, '')
      .toUpperCase();
  }

  // GET /api/results-by-isbns
  // Accepts: ?isbns=<comma-separated list of ISBNs>
  // Returns items from bookdatadev grouped by status, plus a missingIsbns list
  // for any input ISBNs that had no matching records in isbndata.
  router.get('/', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }

    if (req.method !== 'GET') {
      res.status(405).json({ error: 'Method Not Allowed' });
      return;
    }

    try {
      const { isbns, libraryCode, collectionCode } = req.query;

      if (!isbns || !isbns.trim()) {
        return res.status(400).json({
          error: 'Missing required isbns parameter',
          usage: {
            singleLookup: '/api/results-by-isbns?isbns=9780141036144',
            bulkLookup:   '/api/results-by-isbns?isbns=9780141036144,9780007148578,9780316769174'
          }
        });
      }

      // Parse, normalise, and deduplicate input ISBNs
      const rawList = isbns.split(',').map(s => s.trim()).filter(s => s.length > 0);
      const normalisedSet = new Set(rawList.map(normaliseIsbn).filter(s => s.length > 0));
      const normalisedList = [...normalisedSet];

      if (normalisedList.length === 0) {
        return res.status(400).json({
          error: 'No valid ISBNs provided after normalisation',
          example: '/api/results-by-isbns?isbns=9780141036144,9780007148578'
        });
      }

      if (normalisedList.length > MAX_ISBNS) {
        return res.status(400).json({
          error: `Too many ISBNs. Maximum supported is ${MAX_ISBNS}.`,
          provided: normalisedList.length,
          maxSupported: MAX_ISBNS
        });
      }

      // ── Query 1: resolve ISBNs → barcodes via isbndata ─────────────────────
      // Normalise the stored bib_marc_isbn on the DB side by stripping all
      // non-digit/non-X characters, so values like "9780778325505 (hbk.)" or
      // "978-0-14-103614-4" in the DB match a clean input like "9780778325505".
      const isbnPlaceholders = normalisedList.map((_, i) => `$${i + 1}`).join(', ');
      const isbnQuery = `
        SELECT item_barcode, bib_marc_isbn
        FROM ${ISBNTABLE}
        WHERE UPPER(REGEXP_REPLACE(bib_marc_isbn, '[^0-9Xx]', '', 'g')) IN (${isbnPlaceholders})
          AND item_barcode IS NOT NULL
          AND item_barcode != ''
      `;

      const isbnResult = await pool.query(isbnQuery, normalisedList);

      // Build bidirectional maps
      // isbnToBarcodesMap : normalised_isbn  → Set<item_barcode>
      // barcodeToIsbnsMap : item_barcode     → Set<normalised_isbn>
      const isbnToBarcodesMap = new Map();
      const barcodeToIsbnsMap = new Map();

      for (const row of isbnResult.rows) {
        const normStored = normaliseIsbn(row.bib_marc_isbn);
        const barcode    = row.item_barcode;

        if (!isbnToBarcodesMap.has(normStored)) isbnToBarcodesMap.set(normStored, new Set());
        isbnToBarcodesMap.get(normStored).add(barcode);

        if (!barcodeToIsbnsMap.has(barcode)) barcodeToIsbnsMap.set(barcode, new Set());
        barcodeToIsbnsMap.get(barcode).add(normStored);
      }

      // Determine which input ISBNs were found / missing
      const foundIsbnList  = normalisedList.filter(isbn => isbnToBarcodesMap.has(isbn));
      const missingIsbns   = normalisedList.filter(isbn => !isbnToBarcodesMap.has(isbn));

      // Collect unique barcodes across all matched ISBNs
      const allBarcodes = new Set();
      for (const isbn of foundIsbnList) {
        for (const bc of isbnToBarcodesMap.get(isbn)) {
          allBarcodes.add(bc);
        }
      }
      const barcodeList = [...allBarcodes];

      // Early-exit when no barcodes resolved
      if (barcodeList.length === 0) {
        return res.status(200).json(buildResponse([], barcodeToIsbnsMap, normalisedList, foundIsbnList, missingIsbns, libraryCode, collectionCode));
      }

      // ── Query 2: fetch library items from bookdatadev ───────────────────────
      // Build optional library/collection filter conditions on top of barcode list
      const extraConditions = [];
      const extraParams = [];
      let paramIndex = barcodeList.length + 1;

      if (libraryCode) {
        if (libraryCode.includes(',')) {
          const codes = libraryCode.split(',').map(c => c.trim());
          extraConditions.push(`item_library_code IN (${codes.map((_, i) => `$${paramIndex + i}`).join(', ')})`);
          extraParams.push(...codes);
          paramIndex += codes.length;
        } else {
          extraConditions.push(`item_library_code ILIKE $${paramIndex}`);
          extraParams.push(`%${libraryCode}%`);
          paramIndex++;
        }
      }

      if (collectionCode) {
        if (collectionCode.includes(',')) {
          const codes = collectionCode.split(',').map(c => c.trim());
          extraConditions.push(`item_collection IN (${codes.map((_, i) => `$${paramIndex + i}`).join(', ')})`);
          extraParams.push(...codes);
          paramIndex += codes.length;
        } else {
          extraConditions.push(`item_collection ILIKE $${paramIndex}`);
          extraParams.push(`%${collectionCode}%`);
          paramIndex++;
        }
      }

      const bcPlaceholders = barcodeList.map((_, i) => `$${i + 1}`).join(', ');
      const extraWhere = extraConditions.length > 0 ? ' AND ' + extraConditions.join(' AND ') : '';
      const itemQuery = `
        SELECT *
        FROM ${TABLE}
        WHERE item_barcode IN (${bcPlaceholders})${extraWhere}
        ORDER BY item_created_date DESC
      `;

      const itemResult = await pool.query(itemQuery, [...barcodeList, ...extraParams]);

      return res.status(200).json(
        buildResponse(itemResult.rows, barcodeToIsbnsMap, normalisedList, foundIsbnList, missingIsbns, libraryCode, collectionCode)
      );

    } catch (err) {
      console.error('results-by-isbns error:', err);
      return res.status(500).json({
        error: 'An error occurred while querying the database.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  return router;
};

// ── Helper ────────────────────────────────────────────────────────────────────

function buildResponse(rows, barcodeToIsbnsMap, normalisedList, foundIsbnList, missingIsbns, libraryCode, collectionCode) {
  const nowMs = Date.now();

  const processedRows = rows.map(row => {
    const createdDateMs = row.item_created_date ? new Date(row.item_created_date).getTime() : null;
    const ageDays  = createdDateMs ? (nowMs - createdDateMs) / (24 * 60 * 60 * 1000) : 0;
    const ageYears = createdDateMs ? (nowMs - createdDateMs) / (365.25 * 24 * 60 * 60 * 1000) : 0;
    const charges  = row.item_legacy_total_charges || 0;

    const matchedIsbns = barcodeToIsbnsMap.has(row.item_barcode)
      ? [...barcodeToIsbnsMap.get(row.item_barcode)]
      : [];

    return {
      ...row,
      matchedIsbns,
      time_frame:             parseFloat(ageDays) || 0,
      average_annual_turnover: ageYears > 0 ? charges / ageYears : charges
    };
  });

  const onLoanItems = processedRows.filter(item =>
    ['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT'].includes(item.item_status)
  );
  const missingItems = processedRows.filter(item => item.item_status === 'MISSING');
  const lostAssumedItems = processedRows.filter(item =>
    ['LOST-ASSUM', 'LOST-CLAIM'].includes(item.item_status)
  );
  const availableItems = processedRows.filter(item =>
    !['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(item.item_status)
  );

  const totalItems = processedRows.length;
  const pct = (n) => totalItems > 0 ? parseFloat(((n / totalItems) * 100).toFixed(2)) : 0;

  // Recompute found/missing based on items actually returned after all filters
  // (library/collection filters in Query 2 may exclude items for ISBNs that
  //  exist in the catalogue but have no copies at the requested library/collection)
  const returnedIsbnSet = new Set(processedRows.flatMap(row => row.matchedIsbns));
  const effectiveFoundIsbnList = normalisedList.filter(isbn => returnedIsbnSet.has(isbn));
  const effectiveMissingIsbns  = normalisedList.filter(isbn => !returnedIsbnSet.has(isbn));

  return {
    totalItems,
    isLimited:    false,
    limitMessage: null,
    onLoanItems: {
      count:      onLoanItems.length,
      percentage: pct(onLoanItems.length),
      items:      onLoanItems
    },
    missingItems: {
      count:      missingItems.length,
      percentage: pct(missingItems.length),
      items:      missingItems
    },
    lostAssumedItems: {
      count:      lostAssumedItems.length,
      percentage: pct(lostAssumedItems.length),
      items:      lostAssumedItems
    },
    availableItems: {
      count:      availableItems.length,
      percentage: pct(availableItems.length),
      items:      availableItems
    },
    isbnLookup: {
      totalIsbns:    normalisedList.length,
      foundIsbns:    effectiveFoundIsbnList.length,
      notFoundIsbns: effectiveMissingIsbns.length,
      missingIsbns:  effectiveMissingIsbns,
      foundIsbnList: effectiveFoundIsbnList
    },
    criteria: {
      appliedFilters: [
        { type: 'isbns', count: normalisedList.length },
        ...(libraryCode    ? [{ type: 'libraryCode',    value: libraryCode    }] : []),
        ...(collectionCode ? [{ type: 'collectionCode', value: collectionCode }] : [])
      ],
      libraryCode:    libraryCode    || null,
      collectionCode: collectionCode || null,
      status:         null,
      author:         null,
      title:          null,
      subject:        null,
      bisac:          null,
      geography:      null,
      doa:            null,
      params: {
        minCharges:      null,
        maxCharges:      null,
        inactiveMonths:  null,
        maxInactiveMonths: null,
        createdYears:    null,
        maxCreatedYears: null,
        createdMonths:   null,
        maxCreatedMonths: null,
        doa:             null,
        author:          null,
        title:           null,
        subject:         null,
        bisac:           null,
        geography:       null
      }
    }
  };
}
