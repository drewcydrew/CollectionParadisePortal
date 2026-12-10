const express = require('express');

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();
  const TABLE = TABLES.SEARCHTABLE;
  const ISBNTABLE = TABLES.ISBNTABLE;
  const TH_TABLE = 'transaction_history';
  const MAX_BARCODES = 5000;

  function buildLoanPeriods(events) {
    const periods    = [];
    let activeStart  = null;

    for (const ev of events) {
      if (ev.trans_stat_desc === 'Charge Item Part B') {
        if (activeStart !== null) {
          // Previous loan never discharged (data gap) — close as open
          periods.push({ start: activeStart, end: null });
        }
        activeStart = ev.trans_stat_date;
      } else if (ev.trans_stat_desc === 'Discharge Item') {
        if (activeStart !== null) {
          periods.push({ start: activeStart, end: ev.trans_stat_date });
          activeStart = null;
        }
      }
    }

    if (activeStart !== null) {
      periods.push({ start: activeStart, end: null });
    }

    return periods;
  }

  function isValidISBN(str) {
    const cleaned = str.replace(/[-\s]/g, '');
    if (cleaned.length === 10) {
      if (!/^\d{9}[\dX]$/.test(cleaned)) return false;
      const sum = cleaned.split('').reduce((acc, c, i) => acc + (c === 'X' ? 10 : parseInt(c)) * (10 - i), 0);
      return sum % 11 === 0;
    }
    if (cleaned.length === 13) {
      if (!/^\d{13}$/.test(cleaned)) return false;
      const sum = cleaned.split('').reduce((acc, c, i) => acc + parseInt(c) * (i % 2 === 0 ? 1 : 3), 0);
      return sum % 10 === 0;
    }
    return false;
  }

  function normalizeLocation(raw) {
    const text = String(raw ?? '').trim();
    return text || 'Unknown';
  }

  function titleAuthorKey(title, author) {
    const normalizedTitle = String(title ?? '').trim().toLowerCase();
    const normalizedAuthor = String(author ?? '').trim().toLowerCase();
    return normalizedTitle && normalizedAuthor
      ? JSON.stringify([normalizedTitle, normalizedAuthor])
      : null;
  }

  // GET /api/results-by-barcodes
  // Returns a resultsnew-compatible payload for a provided barcode list.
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
      const { barcodes, detailed, includeTitlePresence } = req.query;
      const isDetailed = detailed === 'true' || detailed === '1';
      const shouldIncludeTitlePresence = includeTitlePresence === 'true' || includeTitlePresence === '1';

      if (!barcodes || !barcodes.trim()) {
        return res.status(400).json({
          error: 'Missing required barcodes parameter',
          usage: {
            singleLookup: '/api/results-by-barcodes?barcodes=123456789',
            bulkLookup: '/api/results-by-barcodes?barcodes=123456789,987654321,555666777'
          }
        });
      }

      const parsedBarcodes = barcodes
        .split(',')
        .map(b => b.trim())
        .filter(b => b.length > 0);

      if (parsedBarcodes.length === 0) {
        return res.status(400).json({
          error: 'No valid barcodes provided',
          example: '/api/results-by-barcodes?barcodes=123456789,987654321'
        });
      }

      const barcodeSet = new Set(parsedBarcodes);
      const barcodeList = [...barcodeSet];

      if (barcodeList.length > MAX_BARCODES) {
        return res.status(400).json({
          error: `Too many barcodes. Maximum supported is ${MAX_BARCODES}.`,
          provided: barcodeList.length,
          maxSupported: MAX_BARCODES
        });
      }

      const placeholders = barcodeList.map((_, i) => `$${i + 1}`).join(', ');

      const query = `
        SELECT *
        FROM ${TABLE}
        WHERE item_barcode IN (${placeholders})
        ORDER BY item_created_date DESC
      `;

      const result = await pool.query(query, barcodeList);

      const isbnByBarcode = {};
      if (result.rows.length > 0) {
        const foundBarcodes = [...new Set(result.rows.map(row => row.item_barcode))];
        const isbnPlaceholders = foundBarcodes.map((_, i) => `$${i + 1}`).join(', ');
        const isbnQuery = `
          SELECT item_barcode, bib_marc_isbn
          FROM ${ISBNTABLE}
          WHERE item_barcode IN (${isbnPlaceholders})
        `;

        const isbnResult = await pool.query(isbnQuery, foundBarcodes);
        isbnResult.rows.forEach(row => {
          if (!isbnByBarcode[row.item_barcode] && row.bib_marc_isbn) {
            isbnByBarcode[row.item_barcode] = row.bib_marc_isbn;
          }
        });
      }

      const titlePresenceByKey = new Map();
      if (shouldIncludeTitlePresence && result.rows.length > 0) {
        const titlePairsByKey = new Map();
        for (const row of result.rows) {
          const key = titleAuthorKey(row.catalog_title, row.catalog_author);
          if (key && !titlePairsByKey.has(key)) {
            titlePairsByKey.set(key, {
              title: String(row.catalog_title).trim(),
              author: String(row.catalog_author).trim()
            });
          }
        }

        if (titlePairsByKey.size > 0) {
          const titlePairs = [...titlePairsByKey.values()];
          const titles = titlePairs.map(pair => pair.title);
          const authors = titlePairs.map(pair => pair.author);
          for (const key of titlePairsByKey.keys()) {
            titlePresenceByKey.set(key, { availability: [], checkoutHistory: [] });
          }

          const availabilityQuery = `
            WITH requested_titles AS (
              SELECT LOWER(TRIM(title)) AS normalized_title, LOWER(TRIM(author)) AS normalized_author
              FROM UNNEST($1::text[], $2::text[]) AS requested(title, author)
            ),
            matching_items AS (
              SELECT
                LOWER(TRIM(book.catalog_title)) AS normalized_title,
                LOWER(TRIM(book.catalog_author)) AS normalized_author,
                book.item_library_code,
                book.item_status
              FROM ${TABLE} book
              INNER JOIN requested_titles requested
                ON LOWER(TRIM(book.catalog_title)) = requested.normalized_title
                AND LOWER(TRIM(book.catalog_author)) = requested.normalized_author
            )
            SELECT
              normalized_title,
              normalized_author,
              COALESCE(NULLIF(TRIM(item_library_code), ''), 'Unknown') AS library_code,
              COUNT(*) FILTER (WHERE item_status = 'ON-LOAN')::int AS on_loan,
              COUNT(*) FILTER (
                WHERE item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM')
                  OR item_status IS NULL
              )::int AS available
            FROM matching_items
            GROUP BY normalized_title, normalized_author, COALESCE(NULLIF(TRIM(item_library_code), ''), 'Unknown')
            ORDER BY normalized_title, normalized_author, library_code
          `;

          const checkoutHistoryQuery = `
            WITH requested_titles AS (
              SELECT LOWER(TRIM(title)) AS normalized_title, LOWER(TRIM(author)) AS normalized_author
              FROM UNNEST($1::text[], $2::text[]) AS requested(title, author)
            ),
            matching_items AS (
              SELECT DISTINCT
                book.item_barcode,
                LOWER(TRIM(book.catalog_title)) AS normalized_title,
                LOWER(TRIM(book.catalog_author)) AS normalized_author
              FROM ${TABLE} book
              INNER JOIN requested_titles requested
                ON LOWER(TRIM(book.catalog_title)) = requested.normalized_title
                AND LOWER(TRIM(book.catalog_author)) = requested.normalized_author
            )
            SELECT
              matching_items.normalized_title,
              matching_items.normalized_author,
              COALESCE(NULLIF(TRIM(history.trans_stat_station_library), ''), 'Unknown') AS location,
              COUNT(*)::int AS count,
              COUNT(*) FILTER (WHERE history.trans_stat_desc = 'Charge Item Part B')::int AS charges,
              COUNT(*) FILTER (WHERE history.trans_stat_desc = 'Renew Item')::int AS renewals
            FROM matching_items
            INNER JOIN ${TH_TABLE} history
              ON history.item_barcode = matching_items.item_barcode
              AND history.trans_stat_desc IN ('Charge Item Part B', 'Renew Item')
            GROUP BY
              matching_items.normalized_title,
              matching_items.normalized_author,
              COALESCE(NULLIF(TRIM(history.trans_stat_station_library), ''), 'Unknown')
            ORDER BY matching_items.normalized_title, matching_items.normalized_author, location
          `;

          const [availabilityResult, checkoutHistoryResult] = await Promise.all([
            pool.query(availabilityQuery, [titles, authors]),
            pool.query(checkoutHistoryQuery, [titles, authors])
          ]);

          for (const row of availabilityResult.rows) {
            const key = titleAuthorKey(row.normalized_title, row.normalized_author);
            const presence = titlePresenceByKey.get(key);
            if (presence) {
              presence.availability.push({
                libraryCode: normalizeLocation(row.library_code),
                available: parseInt(row.available, 10),
                onLoan: parseInt(row.on_loan, 10)
              });
            }
          }

          for (const row of checkoutHistoryResult.rows) {
            const key = titleAuthorKey(row.normalized_title, row.normalized_author);
            const presence = titlePresenceByKey.get(key);
            if (presence) {
              presence.checkoutHistory.push({
                location: normalizeLocation(row.location),
                count: parseInt(row.count, 10),
                charges: parseInt(row.charges, 10),
                renewals: parseInt(row.renewals, 10)
              });
            }
          }
        }
      }

      // Build per-barcode monthly checkout history + loan periods when ?detailed=true
      const historyByBarcode   = new Map();
      const loanEventsByBarcode = new Map();
      if (isDetailed && barcodeList.length > 0) {
        const histPlaceholders = barcodeList.map((_, i) => `$${i + 1}`).join(', ');

        const historyQuery = `
          SELECT
            item_barcode,
            TO_CHAR(trans_stat_date, 'YYYY-MM') AS month,
            COALESCE(NULLIF(TRIM(trans_stat_station_library), ''), 'Unknown') AS location,
            COUNT(*)::int AS count,
            COUNT(*) FILTER (WHERE trans_stat_desc = 'Charge Item Part B')::int AS charges,
            COUNT(*) FILTER (WHERE trans_stat_desc = 'Renew Item')::int AS renewals
          FROM ${TH_TABLE}
          WHERE trans_stat_desc IN ('Charge Item Part B', 'Renew Item')
            AND item_barcode IN (${histPlaceholders})
          GROUP BY item_barcode, TO_CHAR(trans_stat_date, 'YYYY-MM'), COALESCE(NULLIF(TRIM(trans_stat_station_library), ''), 'Unknown')
          ORDER BY item_barcode, month ASC, location ASC
        `;

        const loanEventsQuery = `
          SELECT item_barcode, trans_stat_desc, TO_CHAR(trans_stat_date, 'YYYY-MM-DD') AS trans_stat_date
          FROM ${TH_TABLE}
          WHERE item_barcode IN (${histPlaceholders})
            AND trans_stat_desc IN ('Charge Item Part B', 'Discharge Item')
          ORDER BY item_barcode, trans_stat_date ASC
        `;

        const [historyResult, loanEventsResult] = await Promise.all([
          pool.query(historyQuery, barcodeList),
          pool.query(loanEventsQuery, barcodeList),
        ]);

        for (const row of historyResult.rows) {
          if (!historyByBarcode.has(row.item_barcode)) historyByBarcode.set(row.item_barcode, []);
          historyByBarcode.get(row.item_barcode).push({
            month: row.month,
            count: parseInt(row.count, 10),
            charges: parseInt(row.charges, 10),
            renewals: parseInt(row.renewals, 10),
            location: normalizeLocation(row.location),
          });
        }

        for (const row of loanEventsResult.rows) {
          if (!loanEventsByBarcode.has(row.item_barcode)) loanEventsByBarcode.set(row.item_barcode, []);
          loanEventsByBarcode.get(row.item_barcode).push({
            trans_stat_desc: row.trans_stat_desc,
            trans_stat_date: row.trans_stat_date,
          });
        }
      }

      const processedRows = result.rows.map(row => {
        const nowMs = Date.now();
        const createdDateMs = row.item_created_date ? new Date(row.item_created_date).getTime() : null;
        const ageDays = createdDateMs ? (nowMs - createdDateMs) / (24 * 60 * 60 * 1000) : 0;
        const ageYears = createdDateMs ? (nowMs - createdDateMs) / (365.25 * 24 * 60 * 60 * 1000) : 0;
        const charges = row.item_legacy_total_charges || 0;

        const checkoutsHistoricByMonth = isDetailed ? (historyByBarcode.get(row.item_barcode) || []) : undefined;
        const checkoutsHistoric = isDetailed ? (checkoutsHistoricByMonth.reduce((sum, r) => sum + r.count, 0)) : undefined;
        const loanPeriods = isDetailed ? buildLoanPeriods(loanEventsByBarcode.get(row.item_barcode) || []) : undefined;

        return {
          ...row,
          isbn: isbnByBarcode[row.item_barcode] || (isValidISBN(row.item_barcode) ? row.item_barcode : null),
          time_frame: parseFloat(ageDays) || 0,
          average_annual_turnover: ageYears > 0 ? charges / ageYears : charges,
          ...(isDetailed && { checkoutsHistoric, checkoutsHistoricByMonth, loanPeriods }),
          ...(shouldIncludeTitlePresence && {
            titlePresence: titlePresenceByKey.get(titleAuthorKey(row.catalog_title, row.catalog_author)) || {
              availability: [],
              checkoutHistory: []
            }
          })
        };
      });

      const onLoanItems = processedRows.filter(item => item.item_status === 'ON-LOAN');
      const missingItems = processedRows.filter(item => item.item_status === 'MISSING');
      const lostAssumedItems = processedRows.filter(item => item.item_status === 'LOST-ASSUM');
      const availableItems = processedRows.filter(item =>
        item.item_status !== 'ON-LOAN' &&
        item.item_status !== 'MISSING' &&
        item.item_status !== 'LOST-ASSUM'
      );

      const totalItems = processedRows.length;
      const onLoanPercentage = totalItems > 0 ? parseFloat(((onLoanItems.length / totalItems) * 100).toFixed(2)) : 0;
      const missingPercentage = totalItems > 0 ? parseFloat(((missingItems.length / totalItems) * 100).toFixed(2)) : 0;
      const lostAssumedPercentage = totalItems > 0 ? parseFloat(((lostAssumedItems.length / totalItems) * 100).toFixed(2)) : 0;
      const availablePercentage = totalItems > 0 ? parseFloat(((availableItems.length / totalItems) * 100).toFixed(2)) : 0;

      const response = {
        totalItems,
        isLimited: false,
        limitMessage: null,
        onLoanItems: {
          count: onLoanItems.length,
          percentage: onLoanPercentage,
          items: onLoanItems
        },
        missingItems: {
          count: missingItems.length,
          percentage: missingPercentage,
          items: missingItems
        },
        lostAssumedItems: {
          count: lostAssumedItems.length,
          percentage: lostAssumedPercentage,
          items: lostAssumedItems
        },
        availableItems: {
          count: availableItems.length,
          percentage: availablePercentage,
          items: availableItems
        },
        criteria: {
          appliedFilters: [{ type: 'barcodes', count: barcodeList.length }],
          libraryCode: null,
          collectionCode: null,
          status: null,
          author: null,
          title: null,
          subject: null,
          bisac: null,
          geography: null,
          doa: null,
          params: {
            minCharges: null,
            maxCharges: null,
            inactiveMonths: null,
            maxInactiveMonths: null,
            createdYears: null,
            maxCreatedYears: null,
            createdMonths: null,
            maxCreatedMonths: null,
            doa: null,
            author: null,
            title: null,
            subject: null,
            bisac: null,
            geography: null
          }
        }
      };

      return res.status(200).json(response);
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      return res.status(500).json({
        error: 'An error occurred while querying the database.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  return router;
};