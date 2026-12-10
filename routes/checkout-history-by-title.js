const express = require('express');

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();
  const TABLE = TABLES.SEARCHTABLE;
  const ISBNTABLE = TABLES.ISBNTABLE;
  const TH_TABLE = 'transaction_history';
  const MAX_TARGETS = 200;

  function buildLoanPeriods(events) {
    const periods = [];
    let activeStart = null;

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
    const cleaned = String(str || '').replace(/[-\s]/g, '');
    if (cleaned.length === 10) {
      if (!/^\d{9}[\dX]$/.test(cleaned)) return false;
      const sum = cleaned.split('').reduce((acc, c, i) => acc + (c === 'X' ? 10 : parseInt(c, 10)) * (10 - i), 0);
      return sum % 11 === 0;
    }
    if (cleaned.length === 13) {
      if (!/^\d{13}$/.test(cleaned)) return false;
      const sum = cleaned.split('').reduce((acc, c, i) => acc + parseInt(c, 10) * (i % 2 === 0 ? 1 : 3), 0);
      return sum % 10 === 0;
    }
    return false;
  }

  function normalizeLocation(raw) {
    const text = String(raw ?? '').trim();
    return text || 'Unknown';
  }

  function parseTargets(pluralVal, singularVal) {
    if (Array.isArray(pluralVal)) {
      return pluralVal.map(s => String(s || '').trim()).filter(Boolean);
    }
    if (typeof pluralVal === 'string' && pluralVal.trim()) {
      return pluralVal.split(',').map(s => s.trim()).filter(Boolean);
    }
    if (Array.isArray(singularVal)) {
      return singularVal.map(s => String(s || '').trim()).filter(Boolean);
    }
    if (typeof singularVal === 'string' && singularVal.trim()) {
      // Do not split singular parameters (author or title) by comma,
      // as author names ("LastName, FirstName,") and titles frequently contain commas.
      return [singularVal.trim()];
    }
    return [];
  }

  // Shared handler for GET and POST /api/checkout-history-by-title
  // Supports Title Mode and Author Mode, single-item and batch lookups.
  async function handleCheckoutHistory(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }

    if (req.method !== 'GET' && req.method !== 'POST') {
      res.status(405).json({ error: 'Method Not Allowed' });
      return;
    }

    try {
      const query = req.query || {};
      const body = req.body || {};

      const modeParam = query.mode ?? body.mode;
      const libraryCode = query.libraryCode ?? body.libraryCode;
      const collectionCode = query.collectionCode ?? body.collectionCode;
      const detailed = query.detailed ?? body.detailed;
      const isDetailed = detailed === 'true' || detailed === '1' || detailed === true;

      const titleTargets = parseTargets(body.titles ?? query.titles, body.title ?? query.title);
      const authorTargets = parseTargets(body.authors ?? query.authors, body.author ?? query.author);

      const hasTitleTargets = titleTargets.length > 0;
      const hasAuthorTargets = authorTargets.length > 0;

      const requestedMode = String(modeParam || '').trim().toLowerCase();
      let activeMode = 'title';
      if (requestedMode === 'author' || (!hasTitleTargets && hasAuthorTargets)) {
        activeMode = 'author';
      }

      const rawTargetList = activeMode === 'author' ? authorTargets : titleTargets;
      const targetList = [...new Set(rawTargetList)];

      if (activeMode === 'author') {
        if (targetList.length === 0) {
          return res.status(400).json({
            error: 'Missing required author parameter in author mode',
            usage: {
              singleLookup: '/api/checkout-history-by-title?author=Frank+Herbert',
              batchLookup: '/api/checkout-history-by-title?authors=Frank+Herbert,George+Orwell',
              postLookup: 'POST /api/checkout-history-by-title with body { "authors": ["Frank Herbert", "George Orwell"] }'
            }
          });
        }
      } else {
        if (targetList.length === 0) {
          return res.status(400).json({
            error: 'Missing required title parameter',
            usage: {
              singleLookup: '/api/checkout-history-by-title?title=Dune',
              batchLookup: '/api/checkout-history-by-title?titles=Dune,1984',
              authorLookup: '/api/checkout-history-by-title?author=Frank+Herbert',
              postLookup: 'POST /api/checkout-history-by-title with body { "titles": ["Dune", "1984"] }'
            }
          });
        }
      }

      if (targetList.length > MAX_TARGETS) {
        return res.status(400).json({
          error: `Too many ${activeMode}s. Maximum supported is ${MAX_TARGETS}.`,
          provided: targetList.length,
          maxSupported: MAX_TARGETS
        });
      }

      const secondaryAuthor = activeMode === 'title' && authorTargets.length > 0 ? authorTargets[0] : null;
      const secondaryTitle = activeMode === 'author' && titleTargets.length > 0 ? titleTargets[0] : null;

      // Check cache if cache instance is available
      const sortedTargetsKey = targetList.slice().sort().join('|').toLowerCase();
      const cacheKey = `checkout-history-by-title:${activeMode}:${sortedTargetsKey}:${(secondaryTitle || '').toLowerCase()}:${(secondaryAuthor || '').toLowerCase()}:${(libraryCode || '').trim()}:${(collectionCode || '').trim()}:${isDetailed}`;
      if (cache) {
        const cachedResponse = cache.get(cacheKey);
        if (cachedResponse) {
          return res.status(200).json(cachedResponse);
        }
      }

      // Build WHERE conditions for book query
      let whereConditions = [];
      let queryParams = [];
      let paramIdx = 1;

      if (targetList.length === 1) {
        if (activeMode === 'author') {
          whereConditions.push(`catalog_author ILIKE $${paramIdx}`);
          queryParams.push(targetList[0]);
          paramIdx++;

          if (secondaryTitle) {
            whereConditions.push(`catalog_title ILIKE $${paramIdx}`);
            queryParams.push(secondaryTitle);
            paramIdx++;
          }
        } else {
          whereConditions.push(`catalog_title ILIKE $${paramIdx}`);
          queryParams.push(targetList[0]);
          paramIdx++;

          if (secondaryAuthor) {
            whereConditions.push(`catalog_author ILIKE $${paramIdx}`);
            queryParams.push(secondaryAuthor);
            paramIdx++;
          }
        }
      } else {
        const lowerTargets = targetList.map(t => t.toLowerCase());
        if (activeMode === 'author') {
          whereConditions.push(`LOWER(catalog_author) = ANY($${paramIdx}::text[])`);
          queryParams.push(lowerTargets);
          paramIdx++;

          if (secondaryTitle) {
            whereConditions.push(`catalog_title ILIKE $${paramIdx}`);
            queryParams.push(secondaryTitle);
            paramIdx++;
          }
        } else {
          whereConditions.push(`LOWER(catalog_title) = ANY($${paramIdx}::text[])`);
          queryParams.push(lowerTargets);
          paramIdx++;

          if (secondaryAuthor) {
            whereConditions.push(`catalog_author ILIKE $${paramIdx}`);
            queryParams.push(secondaryAuthor);
            paramIdx++;
          }
        }
      }

      if (libraryCode && String(libraryCode).trim()) {
        const libStr = String(libraryCode).trim();
        if (libStr.includes(',')) {
          const codes = libStr.split(',').map(c => c.trim()).filter(Boolean);
          const placeholders = codes.map((_, i) => `$${paramIdx + i}`).join(', ');
          whereConditions.push(`item_library_code IN (${placeholders})`);
          queryParams.push(...codes);
          paramIdx += codes.length;
        } else {
          whereConditions.push(`item_library_code ILIKE $${paramIdx}`);
          queryParams.push(`%${libStr}%`);
          paramIdx++;
        }
      }

      if (collectionCode && String(collectionCode).trim()) {
        const colStr = String(collectionCode).trim();
        if (colStr.includes(',')) {
          const codes = colStr.split(',').map(c => c.trim()).filter(Boolean);
          const placeholders = codes.map((_, i) => `$${paramIdx + i}`).join(', ');
          whereConditions.push(`item_collection IN (${placeholders})`);
          queryParams.push(...codes);
          paramIdx += codes.length;
        } else {
          whereConditions.push(`item_collection ILIKE $${paramIdx}`);
          queryParams.push(`%${colStr}%`);
          paramIdx++;
        }
      }

      const bookQuery = `
        SELECT *
        FROM ${TABLE}
        WHERE ${whereConditions.join(' AND ')}
        ORDER BY item_created_date DESC
      `;

      const bookResult = await pool.query(bookQuery, queryParams);

      // Handle zero matches
      if (bookResult.rows.length === 0) {
        if (targetList.length === 1) {
          const emptyResponse = {
            mode: activeMode,
            title: activeMode === 'title' ? targetList[0] : (secondaryTitle || null),
            author: activeMode === 'author' ? targetList[0] : (secondaryAuthor || null),
            totalItems: 0,
            totalCheckouts: 0,
            checkoutHistory: [],
            items: [],
            criteria: {
              mode: activeMode,
              title: activeMode === 'title' ? targetList[0] : (secondaryTitle || null),
              author: activeMode === 'author' ? targetList[0] : (secondaryAuthor || null),
              libraryCode: libraryCode || null,
              collectionCode: collectionCode || null,
              detailed: isDetailed
            }
          };
          if (cache) cache.set(cacheKey, emptyResponse, 600);
          return res.status(200).json(emptyResponse);
        }

        const results = targetList.map(target => ({
          title: activeMode === 'title' ? target : (secondaryTitle || null),
          author: activeMode === 'author' ? target : (secondaryAuthor || null),
          totalItems: 0,
          totalCheckouts: 0,
          checkoutHistory: [],
          items: []
        }));

        const batchEmptyResponse = {
          mode: activeMode,
          totalSearches: targetList.length,
          results,
          criteria: {
            mode: activeMode,
            titles: activeMode === 'title' ? targetList : (secondaryTitle ? [secondaryTitle] : null),
            authors: activeMode === 'author' ? targetList : (secondaryAuthor ? [secondaryAuthor] : null),
            libraryCode: libraryCode || null,
            collectionCode: collectionCode || null,
            detailed: isDetailed
          }
        };
        if (cache) cache.set(cacheKey, batchEmptyResponse, 600);
        return res.status(200).json(batchEmptyResponse);
      }

      // Group books by target key (lowercase)
      const booksByTargetKey = new Map();
      for (const row of bookResult.rows) {
        const matchField = activeMode === 'author' ? row.catalog_author : row.catalog_title;
        const key = String(matchField || '').toLowerCase();
        if (!booksByTargetKey.has(key)) {
          booksByTargetKey.set(key, []);
        }
        booksByTargetKey.get(key).push(row);
      }

      const barcodeList = [...new Set(bookResult.rows.map(row => row.item_barcode).filter(Boolean))];

      // Resolve ISBNs for discovered barcodes
      const isbnByBarcode = {};
      if (barcodeList.length > 0) {
        const isbnQuery = `
          SELECT item_barcode, bib_marc_isbn
          FROM ${ISBNTABLE}
          WHERE item_barcode = ANY($1::text[])
        `;
        const isbnResult = await pool.query(isbnQuery, [barcodeList]);
        isbnResult.rows.forEach(row => {
          if (!isbnByBarcode[row.item_barcode] && row.bib_marc_isbn) {
            isbnByBarcode[row.item_barcode] = row.bib_marc_isbn;
          }
        });
      }

      function toMonthRow(row) {
        return {
          month: row.month,
          count: parseInt(row.count, 10),
          charges: parseInt(row.charges, 10),
          renewals: parseInt(row.renewals, 10),
          location: normalizeLocation(row.location)
        };
      }

      function accumulateMonthRows(monthLocationMap, events) {
        for (const ev of events) {
          const k = `${ev.month}___${ev.location}`;
          const acc = monthLocationMap.get(k) || { count: 0, charges: 0, renewals: 0 };
          acc.count += ev.count;
          acc.charges += ev.charges;
          acc.renewals += ev.renewals;
          monthLocationMap.set(k, acc);
        }
      }

      function finalizeMonthRows(monthLocationMap) {
        return Array.from(monthLocationMap.entries())
          .map(([k, acc]) => {
            const [month, location] = k.split('___');
            return { month, ...acc, location };
          })
          .sort((a, b) => a.month.localeCompare(b.month) || a.location.localeCompare(b.location));
      }

      // Query checkout history and loan events across all barcodes
      let singleCombinedCheckoutHistory = [];
      const historyByBarcode = new Map();
      const loanEventsByBarcode = new Map();

      if (barcodeList.length > 0) {
        if (targetList.length === 1 && !isDetailed) {
          // Optimization for single non-detailed query to match single-query SQL profile
          const combinedHistoryQuery = `
            SELECT
              TO_CHAR(trans_stat_date, 'YYYY-MM') AS month,
              COALESCE(NULLIF(TRIM(trans_stat_station_library), ''), 'Unknown') AS location,
              COUNT(*) AS count,
              COUNT(*) FILTER (WHERE trans_stat_desc = 'Charge Item Part B')::int AS charges,
              COUNT(*) FILTER (WHERE trans_stat_desc = 'Renew Item')::int AS renewals
            FROM ${TH_TABLE}
            WHERE trans_stat_desc IN ('Charge Item Part B', 'Renew Item')
              AND item_barcode = ANY($1::text[])
            GROUP BY TO_CHAR(trans_stat_date, 'YYYY-MM'), COALESCE(NULLIF(TRIM(trans_stat_station_library), ''), 'Unknown')
            ORDER BY month ASC, location ASC
          `;
          const combinedResult = await pool.query(combinedHistoryQuery, [barcodeList]);
          singleCombinedCheckoutHistory = combinedResult.rows.map(toMonthRow);
        } else {
          // Batch or detailed query: fetch per-barcode breakdown
          const itemHistoryQuery = `
            SELECT
              item_barcode,
              TO_CHAR(trans_stat_date, 'YYYY-MM') AS month,
              COALESCE(NULLIF(TRIM(trans_stat_station_library), ''), 'Unknown') AS location,
              COUNT(*) AS count,
              COUNT(*) FILTER (WHERE trans_stat_desc = 'Charge Item Part B')::int AS charges,
              COUNT(*) FILTER (WHERE trans_stat_desc = 'Renew Item')::int AS renewals
            FROM ${TH_TABLE}
            WHERE trans_stat_desc IN ('Charge Item Part B', 'Renew Item')
              AND item_barcode = ANY($1::text[])
            GROUP BY item_barcode, TO_CHAR(trans_stat_date, 'YYYY-MM'), COALESCE(NULLIF(TRIM(trans_stat_station_library), ''), 'Unknown')
            ORDER BY item_barcode, month ASC, location ASC
          `;

          const queriesToRun = [pool.query(itemHistoryQuery, [barcodeList])];

          if (isDetailed) {
            const loanEventsQuery = `
              SELECT item_barcode, trans_stat_desc, TO_CHAR(trans_stat_date, 'YYYY-MM-DD') AS trans_stat_date
              FROM ${TH_TABLE}
              WHERE item_barcode = ANY($1::text[])
                AND trans_stat_desc IN ('Charge Item Part B', 'Discharge Item')
              ORDER BY item_barcode, trans_stat_date ASC
            `;
            queriesToRun.push(pool.query(loanEventsQuery, [barcodeList]));

            if (targetList.length === 1) {
              const combinedHistoryQuery = `
                SELECT
                  TO_CHAR(trans_stat_date, 'YYYY-MM') AS month,
                  COALESCE(NULLIF(TRIM(trans_stat_station_library), ''), 'Unknown') AS location,
                  COUNT(*) AS count,
                  COUNT(*) FILTER (WHERE trans_stat_desc = 'Charge Item Part B')::int AS charges,
                  COUNT(*) FILTER (WHERE trans_stat_desc = 'Renew Item')::int AS renewals
                FROM ${TH_TABLE}
                WHERE trans_stat_desc IN ('Charge Item Part B', 'Renew Item')
                  AND item_barcode = ANY($1::text[])
                GROUP BY TO_CHAR(trans_stat_date, 'YYYY-MM'), COALESCE(NULLIF(TRIM(trans_stat_station_library), ''), 'Unknown')
                ORDER BY month ASC, location ASC
              `;
              queriesToRun.push(pool.query(combinedHistoryQuery, [barcodeList]));
            }
          }

          const queryResults = await Promise.all(queriesToRun);
          const itemHistResult = queryResults[0];

          for (const row of itemHistResult.rows) {
            if (!historyByBarcode.has(row.item_barcode)) {
              historyByBarcode.set(row.item_barcode, []);
            }
            historyByBarcode.get(row.item_barcode).push(toMonthRow(row));
          }

          if (isDetailed) {
            const loanEventsResult = queryResults[1];
            for (const row of loanEventsResult.rows) {
              if (!loanEventsByBarcode.has(row.item_barcode)) {
                loanEventsByBarcode.set(row.item_barcode, []);
              }
              loanEventsByBarcode.get(row.item_barcode).push({
                trans_stat_desc: row.trans_stat_desc,
                trans_stat_date: row.trans_stat_date
              });
            }

            if (targetList.length === 1 && queryResults[2]) {
              singleCombinedCheckoutHistory = queryResults[2].rows.map(toMonthRow);
            }
          }
        }
      }

      const nowMs = Date.now();

      function processItemRows(rows) {
        return rows.map(row => {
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
            ...(isDetailed && { checkoutsHistoric, checkoutsHistoricByMonth, loanPeriods })
          };
        });
      }

      // Case 1: Single target searched — return single object format
      if (targetList.length === 1) {
        const target = targetList[0];
        const processedRows = processItemRows(bookResult.rows);

        let combinedCheckoutHistory = singleCombinedCheckoutHistory;
        if (combinedCheckoutHistory.length === 0 && barcodeList.length > 0) {
          const monthLocationMap = new Map();
          for (const bc of barcodeList) {
            accumulateMonthRows(monthLocationMap, historyByBarcode.get(bc) || []);
          }
          combinedCheckoutHistory = finalizeMonthRows(monthLocationMap);
        }

        const totalCheckouts = combinedCheckoutHistory.reduce((sum, r) => sum + r.count, 0);

        const response = {
          mode: activeMode,
          title: activeMode === 'title' ? target : (secondaryTitle || null),
          author: activeMode === 'author' ? target : (secondaryAuthor || null),
          totalItems: processedRows.length,
          totalCheckouts,
          checkoutHistory: combinedCheckoutHistory,
          items: processedRows,
          criteria: {
            mode: activeMode,
            title: activeMode === 'title' ? target : (secondaryTitle || null),
            author: activeMode === 'author' ? target : (secondaryAuthor || null),
            libraryCode: libraryCode || null,
            collectionCode: collectionCode || null,
            detailed: isDetailed
          }
        };

        if (cache) cache.set(cacheKey, response, 600);
        return res.status(200).json(response);
      }

      // Case 2: Batch targets searched — return batch results envelope
      const results = targetList.map(target => {
        const targetBooks = booksByTargetKey.get(target.toLowerCase()) || [];
        const processedRows = processItemRows(targetBooks);

        const targetBarcodes = new Set(targetBooks.map(b => b.item_barcode).filter(Boolean));
        const monthLocationMap = new Map();

        for (const bc of targetBarcodes) {
          accumulateMonthRows(monthLocationMap, historyByBarcode.get(bc) || []);
        }

        const checkoutHistory = finalizeMonthRows(monthLocationMap);

        const totalCheckouts = checkoutHistory.reduce((sum, r) => sum + r.count, 0);

        return {
          title: activeMode === 'title' ? target : (secondaryTitle || null),
          author: activeMode === 'author' ? target : (secondaryAuthor || null),
          totalItems: processedRows.length,
          totalCheckouts,
          checkoutHistory,
          items: processedRows
        };
      });

      const batchResponse = {
        mode: activeMode,
        totalSearches: targetList.length,
        results,
        criteria: {
          mode: activeMode,
          titles: activeMode === 'title' ? targetList : (secondaryTitle ? [secondaryTitle] : null),
          authors: activeMode === 'author' ? targetList : (secondaryAuthor ? [secondaryAuthor] : null),
          libraryCode: libraryCode || null,
          collectionCode: collectionCode || null,
          detailed: isDetailed
        }
      };

      if (cache) cache.set(cacheKey, batchResponse, 600);
      return res.status(200).json(batchResponse);

    } catch (err) {
      console.error('checkout-history-by-title error:', err);
      return res.status(500).json({
        error: 'An error occurred while querying the database.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  }

  router.get('/', handleCheckoutHistory);
  router.post('/', handleCheckoutHistory);

  return router;
};
