// routes/collection-bisac.js
// GET /api/collection-bisac          — cross-tab counts: collection × BISAC
// GET /api/collection-bisac/items    — raw rows for a specific collection/BISAC combo (download)

const express = require('express');
const router = express.Router();

module.exports = function (pool, TABLES, cache) {

  function parseMultiValue(value) {
    if (value === undefined || value === null || value === '') return [];
    return String(value)
      .split(',')
      .map(item => item.trim())
      .filter(Boolean);
  }

  function parseBooleanFlag(value, defaultValue = true) {
    if (value === undefined || value === null || value === '') return defaultValue;
    const normalized = String(value).trim().toLowerCase();
    if (['true', '1', 'yes', 'y'].includes(normalized)) return true;
    if (['false', '0', 'no', 'n'].includes(normalized)) return false;
    return defaultValue;
  }

  // -------------------------------------------------------------------------
  // Helper: parse a comma-separated libraryCode param into a WHERE clause
  // -------------------------------------------------------------------------
  function buildLibraryCondition(libraryCode, paramIndex) {
    if (!libraryCode) return { clause: null, params: [], nextIndex: paramIndex };
    const codes = libraryCode.split(',').map(c => c.trim()).filter(Boolean);
    if (codes.length === 0) return { clause: null, params: [], nextIndex: paramIndex };
    if (codes.length === 1) {
      return {
        clause: `item_library_code = $${paramIndex}`,
        params: [codes[0]],
        nextIndex: paramIndex + 1,
      };
    }
    return {
      clause: `item_library_code = ANY($${paramIndex})`,
      params: [codes],
      nextIndex: paramIndex + 1,
    };
  }

  // -------------------------------------------------------------------------
  // GET /api/collection-bisac
  // Returns the full collection × BISAC cross-tab (count per combination).
  // Query params:
  //   libraryCode  — comma-separated exact library codes  (optional)
  // -------------------------------------------------------------------------
  router.get('/', async (req, res) => {
    const { libraryCode } = req.query;
    const includeUnclassified = parseBooleanFlag(
      req.query.includeUnclassified ?? req.query.include_unclassified,
      true
    );
    const cacheKey = `collection-bisac:${libraryCode || ''}:${includeUnclassified}`;

    const cached = cache.get(cacheKey);
    if (cached) return res.json(cached);

    try {
      const { clause, params } = buildLibraryCondition(libraryCode, 1);
      const conditions = [];
      if (clause) conditions.push(clause);
      if (!includeUnclassified) {
        conditions.push("(TRIM(bisac) IS NOT NULL AND TRIM(bisac) <> '')");
      }
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const query = `
        SELECT
          COALESCE(NULLIF(TRIM(item_collection), ''), 'Unknown') AS collection,
          COALESCE(NULLIF(TRIM(bisac),            ''), 'Unclassified') AS bisac,
          COUNT(*)::int AS count
        FROM ${TABLES.SEARCHTABLE}
        ${whereClause}
        GROUP BY collection, bisac
        ORDER BY collection, bisac
      `;

      const result = await pool.query(query, params);
      const rows = result.rows;

      const collections = [...new Set(rows.map(r => r.collection))].sort();
      const bisacValues = [...new Set(rows.map(r => r.bisac))].sort();
      const totalItems = rows.reduce((sum, r) => sum + r.count, 0);

      const response = { rows, collections, bisacValues, totalItems };
      cache.set(cacheKey, response, 600); // 10-minute TTL
      return res.json(response);
    } catch (err) {
      console.error('[collection-bisac] Error:', err);
      return res.status(500).json({ error: 'Failed to fetch collection-bisac data', details: err.message });
    }
  });

  // -------------------------------------------------------------------------
  // GET /api/collection-bisac/subjects
  // Returns subject occurrence counts for the current filtered scope.
  // -------------------------------------------------------------------------
  router.get('/subjects', async (req, res) => {
    const { libraryCode } = req.query;
    const includeUnclassified = parseBooleanFlag(
      req.query.includeUnclassified ?? req.query.include_unclassified,
      true
    );

    try {
      const conditions = [];
      const params = [];
      let idx = 1;

      const libCond = buildLibraryCondition(libraryCode, idx);
      if (libCond.clause) {
        conditions.push(libCond.clause);
        params.push(...libCond.params);
        idx = libCond.nextIndex;
      }

      if (!includeUnclassified) {
        conditions.push("(TRIM(s.bisac) IS NOT NULL AND TRIM(s.bisac) <> '')");
      }

      conditions.push("(TRIM(bs.subject) IS NOT NULL AND TRIM(bs.subject) <> '')");

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const query = `
        SELECT
          COALESCE(NULLIF(TRIM(s.item_collection), ''), 'Unknown') AS collection,
          COALESCE(NULLIF(TRIM(s.bisac), ''), 'Unclassified') AS bisac,
          LOWER(TRIM(bs.subject)) AS subject,
          COUNT(*)::int AS count
        FROM ${TABLES.SEARCHTABLE} s
        INNER JOIN barcodesearch bs ON bs.item_barcode = s.item_barcode
        ${whereClause}
        GROUP BY collection, bisac, LOWER(TRIM(bs.subject))
        ORDER BY collection, bisac, subject
      `;

      const result = await pool.query(query, params);
      return res.json({ rows: result.rows, totalItems: result.rows.reduce((sum, row) => sum + Number(row.count || 0), 0) });
    } catch (err) {
      console.error('[collection-bisac/subjects] Error:', err);
      return res.status(500).json({ error: 'Failed to fetch subject data', details: err.message });
    }
  });

  // -------------------------------------------------------------------------
  // GET /api/collection-bisac/items
  // Returns raw book rows for a given collection + bisac (exact matching).
  // Used by the download feature so items can be exported to CSV.
  // Query params:
  //   collection   — exact collection name  (optional)
  //   bisac        — exact BISAC category   (optional)
  //   libraryCode  — comma-separated exact library codes (optional)
  // -------------------------------------------------------------------------
  router.get('/items', async (req, res) => {
    const { collection, bisac, libraryCode, limit: limitParam, subject: subjectParam } = req.query;
    const includeUnclassified = parseBooleanFlag(
      req.query.includeUnclassified ?? req.query.include_unclassified,
      true
    );
    const rowLimit = Math.min(Math.max(parseInt(limitParam, 10) || 10000, 1), 10000);

    try {
      const conditions = [
        "item_created_date >= '1970-01-01'",
        "item_last_activity_date >= '1970-01-01'",
      ];
      const params = [];
      let idx = 1;

      // Library filter
      const libCond = buildLibraryCondition(libraryCode, idx);
      if (libCond.clause) {
        conditions.push(libCond.clause);
        params.push(...libCond.params);
        idx = libCond.nextIndex;
      }

      // Collection filter — supports comma-separated multiple values
      if (collection) {
        const colArr = collection.split(',').map(c => c.trim()).filter(Boolean);
        const unknownCols = colArr.filter(c => c === 'Unknown');
        const namedCols   = colArr.filter(c => c !== 'Unknown');
        const colSubConds = [];
        if (namedCols.length === 1) {
          colSubConds.push(`TRIM(item_collection) = $${idx++}`);
          params.push(namedCols[0]);
        } else if (namedCols.length > 1) {
          colSubConds.push(`TRIM(item_collection) = ANY($${idx++})`);
          params.push(namedCols);
        }
        if (unknownCols.length > 0) {
          colSubConds.push(`(TRIM(item_collection) IS NULL OR TRIM(item_collection) = '')`);
        }
        if (colSubConds.length > 0) conditions.push(`(${colSubConds.join(' OR ')})`);
      }

      // BISAC filter — supports comma-separated multiple values
      if (bisac) {
        const bisacArr = bisac.split(',').map(b => b.trim()).filter(Boolean);
        const unclassified = bisacArr.filter(b => b === 'Unclassified');
        const namedBisacs  = bisacArr.filter(b => b !== 'Unclassified');
        const bisacSubConds = [];
        if (namedBisacs.length === 1) {
          bisacSubConds.push(`TRIM(bisac) = $${idx++}`);
          params.push(namedBisacs[0]);
        } else if (namedBisacs.length > 1) {
          bisacSubConds.push(`TRIM(bisac) = ANY($${idx++})`);
          params.push(namedBisacs);
        }
        if (unclassified.length > 0) {
          bisacSubConds.push(`(TRIM(bisac) IS NULL OR TRIM(bisac) = '')`);
        }
        if (bisacSubConds.length > 0) conditions.push(`(${bisacSubConds.join(' OR ')})`);
      }

      const subjectValues = parseMultiValue(subjectParam).map(value => value.toLowerCase());
      if (subjectValues.length > 0) {
        conditions.push(`EXISTS (
          SELECT 1
          FROM barcodesearch bs_subject
          WHERE bs_subject.item_barcode = ${TABLES.SEARCHTABLE}.item_barcode
            AND LOWER(TRIM(bs_subject.subject)) = ANY($${idx++})
        )`);
        params.push(subjectValues);
      }

      if (!includeUnclassified) {
        conditions.push("(TRIM(bisac) IS NOT NULL AND TRIM(bisac) <> '')");
      }

      const query = `
        SELECT
          item_library_code,
          item_barcode,
          item_call_number,
          item_collection,
          item_type,
          item_status,
          catalog_author,
          catalog_title,
          item_category1,
          item_category2,
          bisac,
          item_created_date,
          item_last_activity_date,
          item_legacy_total_charges,
          item_price
        FROM ${TABLES.SEARCHTABLE}
        WHERE ${conditions.join(' AND ')}
        ORDER BY item_collection, bisac, item_barcode
        LIMIT ${rowLimit}
      `;

      const result = await pool.query(query, params);
      const isLimited = result.rows.length === rowLimit && rowLimit === 10000;

      return res.json({
        items: result.rows,
        totalItems: result.rows.length,
        isLimited,
        limitMessage: isLimited
          ? 'Results limited to 10,000 rows. Use more specific filters to see all matching items.'
          : null,
      });
    } catch (err) {
      console.error('[collection-bisac/items] Error:', err);
      return res.status(500).json({ error: 'Failed to fetch items', details: err.message });
    }
  });

  return router;
};
