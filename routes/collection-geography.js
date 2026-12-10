// routes/collection-geography.js
// GET /api/collection-geography          — cross-tab counts: collection × geography
// GET /api/collection-geography/items    — raw rows for a specific collection/geography combo (download)

const express = require('express');
const router = express.Router();

module.exports = function (pool, TABLES, cache) {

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
  // GET /api/collection-geography
  // Returns the full collection × geography cross-tab (count per combination).
  // Query params:
  //   libraryCode  — comma-separated exact library codes  (optional)
  // -------------------------------------------------------------------------
  router.get('/', async (req, res) => {
    const { libraryCode } = req.query;
    const includeUnclassified = parseBooleanFlag(
      req.query.includeUnclassified ?? req.query.include_unclassified,
      true
    );
    const cacheKey = `collection-geography:${libraryCode || ''}:${includeUnclassified}`;

    const cached = cache.get(cacheKey);
    if (cached) return res.json(cached);

    try {
      const { clause, params } = buildLibraryCondition(libraryCode, 1);
      const conditions = [];
      if (clause) conditions.push(clause);
      if (!includeUnclassified) {
        conditions.push("(TRIM(geography) IS NOT NULL AND TRIM(geography) <> '')");
      }
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const query = `
        SELECT
          COALESCE(NULLIF(TRIM(item_collection), ''), 'Unknown')     AS collection,
          COALESCE(NULLIF(TRIM(geography),        ''), 'Unclassified') AS geography,
          COUNT(*)::int AS count
        FROM ${TABLES.SEARCHTABLE}
        ${whereClause}
        GROUP BY collection, geography
        ORDER BY collection, geography
      `;

      const result = await pool.query(query, params);
      const rows = result.rows;

      const collections     = [...new Set(rows.map(r => r.collection))].sort();
      const geographyValues = [...new Set(rows.map(r => r.geography))].sort();
      const totalItems      = rows.reduce((sum, r) => sum + r.count, 0);

      const response = { rows, collections, geographyValues, totalItems };
      cache.set(cacheKey, response, 600); // 10-minute TTL
      return res.json(response);
    } catch (err) {
      console.error('[collection-geography] Error:', err);
      return res.status(500).json({ error: 'Failed to fetch collection-geography data', details: err.message });
    }
  });

  // -------------------------------------------------------------------------
  // GET /api/collection-geography/items
  // Returns raw book rows for a given collection + geography (exact matching).
  // Used by the download feature so items can be exported to CSV.
  // Query params:
  //   collection   — exact collection name     (optional)
  //   geography    — exact geography value     (optional)
  //   libraryCode  — comma-separated exact library codes (optional)
  //   limit        — max rows, 1–10000 (default 10000)
  // -------------------------------------------------------------------------
  router.get('/items', async (req, res) => {
    const { collection, geography, libraryCode, limit: limitParam } = req.query;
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

      // Geography filter — supports comma-separated multiple values
      if (geography) {
        const geoArr = geography.split(',').map(g => g.trim()).filter(Boolean);
        const unclassified = geoArr.filter(g => g === 'Unclassified');
        const namedGeos    = geoArr.filter(g => g !== 'Unclassified');
        const geoSubConds  = [];
        if (namedGeos.length === 1) {
          geoSubConds.push(`TRIM(geography) = $${idx++}`);
          params.push(namedGeos[0]);
        } else if (namedGeos.length > 1) {
          geoSubConds.push(`TRIM(geography) = ANY($${idx++})`);
          params.push(namedGeos);
        }
        if (unclassified.length > 0) {
          geoSubConds.push(`(TRIM(geography) IS NULL OR TRIM(geography) = '')`);
        }
        if (geoSubConds.length > 0) conditions.push(`(${geoSubConds.join(' OR ')})`);
      }

      if (!includeUnclassified) {
        conditions.push("(TRIM(geography) IS NOT NULL AND TRIM(geography) <> '')");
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
          geography,
          item_created_date,
          item_last_activity_date,
          item_legacy_total_charges,
          item_price
        FROM ${TABLES.SEARCHTABLE}
        WHERE ${conditions.join(' AND ')}
        ORDER BY item_collection, geography, item_barcode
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
      console.error('[collection-geography/items] Error:', err);
      return res.status(500).json({ error: 'Failed to fetch items', details: err.message });
    }
  });

  return router;
};
