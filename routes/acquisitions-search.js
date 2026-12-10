const express = require('express');
const router = express.Router();

module.exports = function (pool, TABLES) {
  const TABLE = TABLES.SEARCHTABLE;
  const ISBNTABLE = TABLES.ISBNTABLE;
  const MAX_ENTRIES = 500;

  function normalizeText(value) {
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string') value = String(value);
    return value.trim();
  }

  function normalizeIsbn(raw) {
    return String(raw || '')
      .trim()
      .split(/[\s(]/)[0]
      .replace(/[^0-9Xx]/g, '')
      .toUpperCase();
  }

  function normalizeSearchEntry(entry) {
    const raw = entry || {};
    return {
      isbn: normalizeText(raw.isbn || raw.ISBN || raw.isbn_number),
      author: normalizeText(raw.author || raw.catalog_author),
      title: normalizeText(raw.title || raw.catalog_title),
    };
  }

  function parseFilterValues(value) {
    if (value === undefined || value === null || value === '') return [];
    return String(value)
      .split(',')
      .map(part => normalizeText(part))
      .filter(Boolean);
  }

  function parseEntriesFromRequest(req) {
    const body = req.body || {};
    let rawEntries = [];

    if (Array.isArray(body.entries)) rawEntries = body.entries;
    else if (Array.isArray(body.items)) rawEntries = body.items;
    else if (Array.isArray(body)) rawEntries = body;
    else if (req.query && (req.query.entries || req.query.items)) {
      try {
        const raw = req.query.entries || req.query.items;
        rawEntries = JSON.parse(String(raw));
      } catch (_error) {
        rawEntries = [];
      }
    } else if (body.isbn || body.author || body.title) {
      rawEntries = [body];
    } else if (req.query && (req.query.isbn || req.query.author || req.query.title)) {
      rawEntries = [{
        isbn: req.query.isbn || '',
        author: req.query.author || '',
        title: req.query.title || '',
      }];
    }

    const entries = Array.isArray(rawEntries) ? rawEntries.map(normalizeSearchEntry) : [];
    return entries.filter(entry => entry.isbn || entry.author || entry.title);
  }

  function parseFiltersFromRequest(req) {
    const body = req.body || {};
    const query = req.query || {};

    const libraryCode = parseFilterValues(
      body.libraryCode ?? body.library_code ?? query.libraryCode ?? query.library_code
    );
    const collectionCode = parseFilterValues(
      body.collectionCode ?? body.collection_code ?? query.collectionCode ?? query.collection_code
    );

    return { libraryCode, collectionCode };
  }

  function normalizeTitle(value) {
    return normalizeText(value)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function extractAuthorWords(value) {
    return [...new Set(
      normalizeText(value)
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .split(/\s+/)
        .filter(word => word.length > 1)
    )];
  }

  function appendLibraryCollectionConditions(conditions, params, paramIndex, libraryCode, collectionCode) {
    let nextParamIndex = paramIndex;

    if (libraryCode.length > 0) {
      if (libraryCode.length === 1) {
        conditions.push(`item_library_code ILIKE $${nextParamIndex}`);
        params.push(`%${libraryCode[0]}%`);
        nextParamIndex += 1;
      } else {
        const placeholders = libraryCode.map((_, idx) => `$${nextParamIndex + idx}`).join(', ');
        conditions.push(`item_library_code IN (${placeholders})`);
        params.push(...libraryCode);
        nextParamIndex += libraryCode.length;
      }
    }

    if (collectionCode.length > 0) {
      if (collectionCode.length === 1) {
        conditions.push(`item_collection ILIKE $${nextParamIndex}`);
        params.push(`%${collectionCode[0]}%`);
        nextParamIndex += 1;
      } else {
        const placeholders = collectionCode.map((_, idx) => `$${nextParamIndex + idx}`).join(', ');
        conditions.push(`item_collection IN (${placeholders})`);
        params.push(...collectionCode);
        nextParamIndex += collectionCode.length;
      }
    }

    return { nextParamIndex, params, conditions };
  }

  async function searchByIsbnList(entries, filters = {}) {
    const isbnCandidates = [...new Set(
      entries
        .map(entry => normalizeIsbn(entry.isbn))
        .filter(Boolean)
    )];

    if (isbnCandidates.length === 0) return { entriesByIsbn: new Map(), missingIsbns: [] };

    const placeholders = isbnCandidates.map((_, index) => `$${index + 1}`).join(', ');
    const isbnSql = `
      SELECT item_barcode, bib_marc_isbn
      FROM ${ISBNTABLE}
      WHERE UPPER(REGEXP_REPLACE(bib_marc_isbn, '[^0-9Xx]', '', 'g')) IN (${placeholders})
        AND item_barcode IS NOT NULL
        AND item_barcode != ''
    `;

    const isbnResult = await pool.query(isbnSql, isbnCandidates);
    const entriesByIsbn = new Map();
    const barcodeToIsbns = new Map();

    for (const row of isbnResult.rows) {
      const normalizedStoredIsbn = normalizeIsbn(row.bib_marc_isbn);
      const barcode = row.item_barcode;
      if (!normalizedStoredIsbn || !barcode) continue;

      if (!entriesByIsbn.has(normalizedStoredIsbn)) {
        entriesByIsbn.set(normalizedStoredIsbn, new Set());
      }
      entriesByIsbn.get(normalizedStoredIsbn).add(barcode);

      if (!barcodeToIsbns.has(barcode)) {
        barcodeToIsbns.set(barcode, new Set());
      }
      barcodeToIsbns.get(barcode).add(normalizedStoredIsbn);
    }

    return {
      entriesByIsbn,
      barcodeToIsbns,
      missingIsbns: isbnCandidates.filter(isbn => !entriesByIsbn.has(isbn)),
    };
  }

  async function searchByBarcodes(barcodeSet, filters = {}) {
    const barcodeList = [...new Set(barcodeSet)];
    if (barcodeList.length === 0) return [];

    const placeholders = barcodeList.map((_, index) => `$${index + 1}`).join(', ');
    const conditions = [`item_barcode IN (${placeholders})`];
    const params = [...barcodeList];
    let paramIndex = barcodeList.length + 1;

    const { conditions: filteredConditions, params: filteredParams } = appendLibraryCollectionConditions(
      conditions,
      params,
      paramIndex,
      filters.libraryCode || [],
      filters.collectionCode || []
    );

    const itemSql = `
      SELECT *
      FROM ${TABLE}
      WHERE ${filteredConditions.join(' AND ')}
      ORDER BY item_created_date DESC
    `;

    const itemResult = await pool.query(itemSql, filteredParams);
    return itemResult.rows;
  }

  async function searchByTitleAuthor(entry, filters = {}) {
    const normalizedTitle = normalizeTitle(entry.title);
    const authorWords = extractAuthorWords(entry.author);
    if (!normalizedTitle && authorWords.length === 0) return [];

    const conditions = [];
    const params = [];
    let paramIndex = 1;

    if (normalizedTitle) {
      const normalizedCatalogTitle = "TRIM(REGEXP_REPLACE(LOWER(COALESCE(catalog_title, '')), '[^[:alnum:]]+', ' ', 'g'))";
      conditions.push(`(${normalizedCatalogTitle} = $${paramIndex} OR ${normalizedCatalogTitle} LIKE ($${paramIndex} || ' %'))`);
      params.push(normalizedTitle);
      paramIndex += 1;
    }

    authorWords.forEach(word => {
      conditions.push(`LOWER(catalog_author) ILIKE $${paramIndex}`);
      params.push(`%${word}%`);
      paramIndex += 1;
    });

    const { conditions: filteredConditions, params: filteredParams } = appendLibraryCollectionConditions(
      conditions,
      params,
      paramIndex,
      filters.libraryCode || [],
      filters.collectionCode || []
    );

    const sql = `
      SELECT *
      FROM ${TABLE}
      WHERE ${filteredConditions.join(' AND ')}
      ORDER BY item_created_date DESC
      LIMIT 50
    `;

    const result = await pool.query(sql, filteredParams);
    return result.rows;
  }

  function buildBucketedSummary(rows) {
    const nowMs = Date.now();
    const processedRows = rows.map(row => {
      const createdDateMs = row.item_created_date ? new Date(row.item_created_date).getTime() : null;
      const ageDays = createdDateMs ? (nowMs - createdDateMs) / (24 * 60 * 60 * 1000) : 0;
      const ageYears = createdDateMs ? (nowMs - createdDateMs) / (365.25 * 24 * 60 * 60 * 1000) : 0;
      const charges = row.item_legacy_total_charges || 0;

      return {
        ...row,
        time_frame: parseFloat(ageDays) || 0,
        average_annual_turnover: ageYears > 0 ? charges / ageYears : charges,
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

    return {
      totalItems: processedRows.length,
      onLoanItems: { count: onLoanItems.length, items: onLoanItems },
      missingItems: { count: missingItems.length, items: missingItems },
      lostAssumedItems: { count: lostAssumedItems.length, items: lostAssumedItems },
      availableItems: { count: availableItems.length, items: availableItems },
    };
  }

  async function runSearch(entries, filters = {}) {
    const cleanedEntries = entries.map(normalizeSearchEntry);
    const results = [];
    const allMatchedRows = [];
    const missingEntries = [];
    let isbnMatchCount = 0;
    let authorTitleMatchCount = 0;

    const isbnLookup = await searchByIsbnList(cleanedEntries, filters);

    for (const entry of cleanedEntries) {
      const normalizedIsbn = normalizeIsbn(entry.isbn);
      let matchedRows = [];
      let matchType = null;

      if (normalizedIsbn && isbnLookup.entriesByIsbn.has(normalizedIsbn)) {
        const barcodes = [...isbnLookup.entriesByIsbn.get(normalizedIsbn)];
        matchedRows = await searchByBarcodes(barcodes, filters);
        matchType = 'isbn';
      } else if (entry.title || entry.author) {
        matchedRows = await searchByTitleAuthor(entry, filters);
        matchType = matchedRows.length > 0 ? 'author_title' : null;
      }

      if (matchedRows.length > 0) {
        matchedRows = matchedRows.map(row => ({
          ...row,
          matchType,
          input: {
            isbn: entry.isbn,
            author: entry.author,
            title: entry.title,
          },
        }));
        allMatchedRows.push(...matchedRows);
        results.push(...matchedRows);

        if (matchType === 'isbn') isbnMatchCount += 1;
        if (matchType === 'author_title') authorTitleMatchCount += 1;
      } else {
        missingEntries.push({
          isbn: entry.isbn,
          author: entry.author,
          title: entry.title,
          reason: 'No ISBN or author/title match found',
        });
      }
    }

    const grouped = buildBucketedSummary(allMatchedRows);

    return {
      totalSearched: cleanedEntries.length,
      totalMatched: allMatchedRows.length,
      totalMissing: missingEntries.length,
      results,
      missingEntries,
      matchSummary: {
        isbn: isbnMatchCount,
        author_title: authorTitleMatchCount,
        total: cleanedEntries.length,
      },
      availableItems: grouped.availableItems,
      onLoanItems: grouped.onLoanItems,
      missingItems: grouped.missingItems,
      lostAssumedItems: grouped.lostAssumedItems,
      isbnLookup: {
        totalIsbns: cleanedEntries.filter(entry => normalizeIsbn(entry.isbn)).length,
        foundIsbns: allMatchedRows.filter(row => row.matchType === 'isbn').length,
        notFoundIsbns: missingEntries.length,
        missingIsbns: missingEntries.map(entry => [entry.isbn, entry.author, entry.title].filter(Boolean)).flatMap(values => values.filter(value => value && value !== '')).filter(Boolean),
        foundIsbnList: [...new Set(cleanedEntries.filter(entry => normalizeIsbn(entry.isbn)).map(entry => normalizeIsbn(entry.isbn)))].filter(isbn => allMatchedRows.some(row => row.matchType === 'isbn' && row.item_barcode && isbnLookup.entriesByIsbn.get(isbn)?.has(row.item_barcode)))
      },
      criteria: {
        hasIsbnSearch: cleanedEntries.some(entry => normalizeIsbn(entry.isbn)),
        hasAuthorTitleSearch: cleanedEntries.some(entry => entry.author || entry.title),
      }
    };
  }

  router.get('/', async (req, res) => {
    try {
      const entries = parseEntriesFromRequest(req);
      const filters = parseFiltersFromRequest(req);
      if (entries.length === 0) {
        return res.status(400).json({ error: 'At least one ISBN, author, or title value is required.' });
      }

      if (entries.length > MAX_ENTRIES) {
        return res.status(400).json({ error: `Too many search entries. Maximum supported is ${MAX_ENTRIES}.` });
      }

      const response = await runSearch(entries, filters);
      return res.status(200).json(response);
    } catch (err) {
      console.error('acquisitions-search GET error:', err);
      return res.status(500).json({
        error: 'An error occurred while searching acquisition items.',
        details: err.message,
        code: err.code || 'UNKNOWN',
      });
    }
  });

  router.post('/', async (req, res) => {
    try {
      const entries = parseEntriesFromRequest(req);
      const filters = parseFiltersFromRequest(req);
      if (entries.length === 0) {
        return res.status(400).json({ error: 'At least one ISBN, author, or title value is required.' });
      }

      if (entries.length > MAX_ENTRIES) {
        return res.status(400).json({ error: `Too many search entries. Maximum supported is ${MAX_ENTRIES}.` });
      }

      const response = await runSearch(entries, filters);
      return res.status(200).json(response);
    } catch (err) {
      console.error('acquisitions-search POST error:', err);
      return res.status(500).json({
        error: 'An error occurred while searching acquisition items.',
        details: err.message,
        code: err.code || 'UNKNOWN',
      });
    }
  });

  return router;
};
