const express = require('express');
const router = express.Router();
const { resolveCollectionGroupNames, collectionGroupCacheKey } = require('./collection-group-resolver');

module.exports = function(pool, TABLES, cache) {
  // GET /api/dei-categories
  // Returns all distinct non-empty DEI category names.
  // Optional query params:
  //   ?libraryCode=CPL  - filter by item_library_code (partial, case-insensitive)
  //   ?collection=JF    - filter by item_collection (one or many, case-insensitive)
  //   ?collectionGroup=Other - filter by fixed collection group(s); merged with ?collection
  router.get('/', async (req, res) => {
    const { libraryCode, collection, collectionGroup, itemType, itemTypes, includeCount } = req.query;

    const includeCountFlag = includeCount === 'true' || includeCount === '1' || includeCount === 'yes' || includeCount === 'on';
    const collectionKey = collection
      ? collection.split(',').map(c => c.trim()).filter(Boolean).sort().join(',')
      : '';
    // dedupes and merges the two accepted param names into one filter list
    const itemTypeValues = [...new Set(
      [
        ...(itemType ? String(itemType).split(',') : []),
        ...(itemTypes ? String(itemTypes).split(',') : [])
      ]
        .map(value => value.trim())
        .filter(Boolean)
    )];
    const itemTypeKey = itemTypeValues.length ? [...itemTypeValues].sort().join(',') : '';
    const cacheKey = `dei-categories:${libraryCode || ''}:${collectionKey}:${collectionGroupCacheKey(collectionGroup)}:${itemTypeKey}:${includeCountFlag ? 'with-count' : 'plain'}`;
    const cached = cache.get(cacheKey);
    if (cached) {
      return res.json(cached);
    }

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
      const groupNames = await resolveCollectionGroupNames(pool, collectionGroup);
      const explicitCollections = collection ? collection.split(',').map(c => c.trim().toLowerCase()).filter(Boolean) : [];
      const combinedCollections = [...new Set([...explicitCollections, ...groupNames])];
      const normalizedLibraryCodes = libraryCode
        ? String(libraryCode)
            .split(',')
            .map(code => code.trim())
            .filter(Boolean)
        : [];

      // item_type only exists on the joined SEARCHTABLE, so requesting it forces the joined query path
      const hasItemFilters = Boolean(libraryCode) || combinedCollections.length > 0 || itemTypeValues.length > 0;
      const conditions = [`dc.name IS NOT NULL`, `TRIM(dc.name) <> ''`];
      const params = [];
      let idx = 1;

      if (libraryCode) {
        if (normalizedLibraryCodes.length > 1) {
          const placeholders = normalizedLibraryCodes.map((_, index) => `$${idx + index}`).join(', ');
          conditions.push(`st.item_library_code IN (${placeholders})`);
          params.push(...normalizedLibraryCodes);
          idx += normalizedLibraryCodes.length;
        } else if (normalizedLibraryCodes.length === 1) {
          conditions.push(`st.item_library_code ILIKE $${idx++}`);
          params.push(`%${normalizedLibraryCodes[0]}%`);
        }
      }

      if (combinedCollections.length > 0) {
        conditions.push(`LOWER(st.item_collection) = ANY($${idx++})`);
        params.push(combinedCollections);
      }

      if (itemTypeValues.length === 1) {
        conditions.push(`LOWER(st.item_type) = LOWER($${idx++})`);
        params.push(itemTypeValues[0]);
      } else if (itemTypeValues.length > 1) {
        const itemTypePlaceholders = itemTypeValues.map(() => `$${idx++}`).join(', ');
        conditions.push(`LOWER(st.item_type) IN (${itemTypePlaceholders})`);
        params.push(...itemTypeValues.map(v => v.toLowerCase()));
      }

      let categories;

      if (includeCountFlag) {
        const query = hasItemFilters
          ? `
            SELECT filtered.name, COUNT(*)::int AS category_count
            FROM (
              SELECT DISTINCT dc.name, db.barcode
              FROM dei_categories dc
              INNER JOIN dei_books db ON LOWER(TRIM(db.dei_category)) = LOWER(TRIM(dc.name))
              INNER JOIN ${TABLES.SEARCHTABLE} st ON st.item_barcode = db.barcode
              WHERE ${conditions.join(' AND ')}
            ) filtered
            GROUP BY filtered.name
            ORDER BY LOWER(filtered.name), filtered.name
          `
          : `
            SELECT dc.name, COUNT(*)::int AS category_count
            FROM dei_categories dc
            INNER JOIN dei_books db ON LOWER(TRIM(db.dei_category)) = LOWER(TRIM(dc.name))
            WHERE ${conditions.join(' AND ')}
            GROUP BY dc.name
            ORDER BY LOWER(dc.name), dc.name
          `;

        const result = await pool.query(query, params);
        categories = result.rows.map(row => [row.name, row.category_count]);
      } else {
        const query = hasItemFilters
          ? `
            SELECT filtered.name
            FROM (
              SELECT DISTINCT dc.name
              FROM dei_categories dc
              INNER JOIN dei_books db ON LOWER(TRIM(db.dei_category)) = LOWER(TRIM(dc.name))
              INNER JOIN ${TABLES.SEARCHTABLE} st ON st.item_barcode = db.barcode
              WHERE ${conditions.join(' AND ')}
            ) filtered
            ORDER BY LOWER(filtered.name), filtered.name
          `
          : `
            SELECT dc.name
            FROM dei_categories dc
            WHERE ${conditions.join(' AND ')}
            ORDER BY LOWER(dc.name), dc.name
          `;

        const result = await pool.query(query, params);
        categories = result.rows.map(row => row.name);
      }

      const cacheTtl = collectionGroup ? 300 : 1800;
      cache.set(cacheKey, categories, cacheTtl);
      return res.status(200).json(categories);
    } catch (err) {
      console.error('[dei-categories] PostgreSQL error:', err);
      return res.status(500).json({
        error: 'Failed to fetch DEI categories',
        details: err.message,
        code: err.code || 'UNKNOWN',
      });
    }
  });

  return router;
};
