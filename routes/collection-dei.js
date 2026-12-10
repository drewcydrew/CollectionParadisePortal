// routes/collection-dei.js
// GET /api/collection-dei       - cross-tab counts: collection x DEI category
// GET /api/collection-dei/items - item rows for current selection (one row per item)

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

  function parseMultiValue(value) {
    if (value === undefined || value === null || value === '') return [];
    return String(value)
      .split(',')
      .map(item => item.trim())
      .filter(Boolean);
  }

  function buildLibraryCondition(libraryCode, paramIndex, columnName = 's.item_library_code') {
    if (!libraryCode) return { clause: null, params: [], nextIndex: paramIndex };
    const codes = String(libraryCode)
      .split(',')
      .map(c => c.trim())
      .filter(Boolean);

    if (codes.length === 0) return { clause: null, params: [], nextIndex: paramIndex };
    if (codes.length === 1) {
      return {
        clause: `${columnName} = $${paramIndex}`,
        params: [codes[0]],
        nextIndex: paramIndex + 1,
      };
    }

    return {
      clause: `${columnName} = ANY($${paramIndex})`,
      params: [codes],
      nextIndex: paramIndex + 1,
    };
  }

  // -------------------------------------------------------------------------
  // GET /api/collection-dei
  // Returns the full collection x DEI category cross-tab.
  // Count metric is DISTINCT items per pair, so multi-category items do not
  // inflate by duplicate join rows.
  // -------------------------------------------------------------------------
  router.get('/', async (req, res) => {
    const { libraryCode } = req.query;
    const includeUnclassified = parseBooleanFlag(
      req.query.includeUnclassified ?? req.query.include_unclassified,
      true
    );
    const cacheKey = `collection-dei:${libraryCode || ''}:${includeUnclassified}`;

    const cached = cache.get(cacheKey);
    if (cached) return res.json(cached);

    try {
      const lib = buildLibraryCondition(libraryCode, 1, 's.item_library_code');
      const conditions = [];
      if (lib.clause) {
        conditions.push(lib.clause);
      }
      if (!includeUnclassified) {
        conditions.push('EXISTS (SELECT 1 FROM dei_books d_filter WHERE d_filter.barcode = s.item_barcode)');
      }
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const rowsQuery = `
        SELECT
          COALESCE(NULLIF(TRIM(s.item_collection), ''), 'Unknown') AS collection,
          COALESCE(NULLIF(TRIM(d.dei_category), ''), 'Unclassified') AS dei_category,
          COUNT(DISTINCT s.item_barcode)::int AS count
        FROM ${TABLES.SEARCHTABLE} s
        LEFT JOIN dei_books d ON d.barcode = s.item_barcode
        ${whereClause}
        GROUP BY collection, dei_category
        ORDER BY collection, dei_category
      `;

      const totalQuery = `
        SELECT COUNT(DISTINCT s.item_barcode)::int AS total_items
        FROM ${TABLES.SEARCHTABLE} s
        ${whereClause}
      `;

      const [rowsResult, totalResult] = await Promise.all([
        pool.query(rowsQuery, lib.params),
        pool.query(totalQuery, lib.params),
      ]);

      const rows = rowsResult.rows;
      const collections = [...new Set(rows.map(r => r.collection))].sort();
      const deiValues = [...new Set(rows.map(r => r.dei_category))].sort();
      const totalItems = parseInt(totalResult.rows[0].total_items, 10) || 0;

      const response = { rows, collections, deiValues, totalItems };
      cache.set(cacheKey, response, 600);
      return res.json(response);
    } catch (err) {
      console.error('[collection-dei] Error:', err);
      return res.status(500).json({ error: 'Failed to fetch collection-dei data', details: err.message });
    }
  });

  // -------------------------------------------------------------------------
  // GET /api/collection-dei/subjects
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

      const lib = buildLibraryCondition(libraryCode, idx, 's.item_library_code');
      if (lib.clause) {
        conditions.push(lib.clause);
        params.push(...lib.params);
        idx = lib.nextIndex;
      }

      if (!includeUnclassified) {
        conditions.push("(TRIM(d.dei_category) IS NOT NULL AND TRIM(d.dei_category) <> '')");
      }

      conditions.push("(TRIM(bs.subject) IS NOT NULL AND TRIM(bs.subject) <> '')");

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const query = `
        SELECT
          COALESCE(NULLIF(TRIM(s.item_collection), ''), 'Unknown') AS collection,
          COALESCE(NULLIF(TRIM(d.dei_category), ''), 'Unclassified') AS dei_category,
          LOWER(TRIM(bs.subject)) AS subject,
          COUNT(*)::int AS count
        FROM ${TABLES.SEARCHTABLE} s
        LEFT JOIN dei_books d ON d.barcode = s.item_barcode
        INNER JOIN barcodesearch bs ON bs.item_barcode = s.item_barcode
        ${whereClause}
        GROUP BY collection, dei_category, LOWER(TRIM(bs.subject))
        ORDER BY collection, dei_category, subject
      `;

      const result = await pool.query(query, params);
      return res.json({
        rows: result.rows,
        totalItems: result.rows.reduce((sum, row) => sum + Number(row.count || 0), 0),
      });
    } catch (err) {
      console.error('[collection-dei/subjects] Error:', err);
      return res.status(500).json({ error: 'Failed to fetch subject data', details: err.message });
    }
  });

  function buildItemFilterConditions({ collection, deiCategory, libraryCode, subjectParam, includeUnclassified }) {
    const conditions = [];
    const params = [];
    let idx = 1;

    const lib = buildLibraryCondition(libraryCode, idx, 's.item_library_code');
    if (lib.clause) {
      conditions.push(lib.clause);
      params.push(...lib.params);
      idx = lib.nextIndex;
    }

    if (collection) {
      const collectionValues = String(collection)
        .split(',')
        .map(v => v.trim())
        .filter(Boolean);

      const named = collectionValues.filter(v => v !== 'Unknown');
      const includesUnknown = collectionValues.includes('Unknown');
      const sub = [];

      if (named.length > 0) {
        sub.push(`TRIM(s.item_collection) = ANY($${idx++})`);
        params.push(named);
      }

      if (includesUnknown) {
        sub.push(`(TRIM(s.item_collection) IS NULL OR TRIM(s.item_collection) = '')`);
      }

      if (sub.length > 0) {
        conditions.push(`(${sub.join(' OR ')})`);
      }
    }

    if (deiCategory) {
      const deiValues = String(deiCategory)
        .split(',')
        .map(v => v.trim())
        .filter(Boolean);

      const named = deiValues.filter(v => v !== 'Unclassified');
      const includesUnclassified = deiValues.includes('Unclassified');
      const sub = [];

      if (named.length > 0) {
        sub.push(`EXISTS (SELECT 1 FROM dei_books d2 WHERE d2.barcode = s.item_barcode AND d2.dei_category = ANY($${idx++}))`);
        params.push(named);
      }

      if (includesUnclassified) {
        sub.push(`NOT EXISTS (SELECT 1 FROM dei_books d3 WHERE d3.barcode = s.item_barcode)`);
      }

      if (sub.length > 0) {
        conditions.push(`(${sub.join(' OR ')})`);
      }
    }

    const subjectValues = parseMultiValue(subjectParam).map(value => value.toLowerCase());
    if (subjectValues.length > 0) {
      conditions.push(`EXISTS (
        SELECT 1
        FROM barcodesearch bs_subject
        WHERE bs_subject.item_barcode = s.item_barcode
          AND LOWER(TRIM(bs_subject.subject)) = ANY($${idx++})
      )`);
      params.push(subjectValues);
    }

    if (!includeUnclassified) {
      conditions.push('EXISTS (SELECT 1 FROM dei_books d4 WHERE d4.barcode = s.item_barcode)');
    }

    return { conditions, params };
  }

  function escapeCsvCell(value) {
    const text = value === null || value === undefined ? '' : String(value);
    if (text.includes(',') || text.includes('"') || text.includes('\n') || text.includes('\r')) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  }

  function parseSubjectValues(subjectValue) {
    if (subjectValue === null || subjectValue === undefined || subjectValue === '') return [];

    const values = String(subjectValue)
      .split(';')
      .map(value => value.trim())
      .filter(Boolean)
      .map(value => value.replace(/\s+/g, ' '));

    return [...new Set(values)];
  }

  function expandSubjectRows(rows) {
    return rows.flatMap((row) => {
      const subjectList = parseSubjectValues(row.subject_names ?? row.subjects ?? row.subject ?? '');

      if (subjectList.length === 0) {
        return [{ ...row, subject_names: '', subjects: '' }];
      }

      return subjectList.map((subject) => ({
        ...row,
        subject_names: subject,
        subjects: subject,
      }));
    });
  }

  function buildItemExportCsv(res, rows, fileName = 'collection-dei.csv') {
    const headers = [
      'item_library_code',
      'item_barcode',
      'item_call_number',
      'item_collection',
      'item_type',
      'item_status',
      'catalog_author',
      'catalog_title',
      'item_category1',
      'item_category2',
      'dei_categories',
      'subjects',
      'item_created_date',
      'item_last_activity_date',
      'item_legacy_total_charges',
      'item_price',
    ];

    const csvContent = [
      headers.join(','),
      ...rows.map(row => headers.map(header => escapeCsvCell(row[header] ?? '')).join(',')),
    ].join('\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(csvContent);
  }

  function buildPivotExportCsv(res, rows, fileName = 'collection-dei-pivot.csv') {
    const expandedRows = expandSubjectRows(rows || []);
    const headers = [
      'item_library_code',
      'item_barcode',
      'item_call_number',
      'item_collection',
      'item_type',
      'item_status',
      'catalog_author',
      'catalog_title',
      'item_category1',
      'item_category2',
      'dei_categories',
      'subjects',
      'item_created_date',
      'item_last_activity_date',
      'item_legacy_total_charges',
      'item_price',
    ];

    const csvContent = [
      headers.join(','),
      ...expandedRows.map(row => headers.map(header => escapeCsvCell(row[header] ?? '')).join(',')),
    ].join('\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(csvContent);
  }

  function buildItemSelectQuery({ whereClause, params, rowLimit = null }) {
    const limitClause = rowLimit ? `LIMIT ${rowLimit}` : '';

    return {
      text: `
        WITH dei_agg AS (
          SELECT
            d.barcode,
            STRING_AGG(DISTINCT d.dei_category, ', ' ORDER BY d.dei_category) AS dei_categories
          FROM dei_books d
          WHERE TRIM(d.dei_category) IS NOT NULL AND TRIM(d.dei_category) <> ''
          GROUP BY d.barcode
        ),
        subject_agg AS (
          SELECT
            bs.item_barcode,
            STRING_AGG(DISTINCT LOWER(TRIM(bs.subject)), '; ' ORDER BY LOWER(TRIM(bs.subject))) AS subject_names
          FROM barcodesearch bs
          WHERE TRIM(bs.subject) IS NOT NULL AND TRIM(bs.subject) <> ''
          GROUP BY bs.item_barcode
        )
        SELECT
          s.item_library_code,
          s.item_barcode,
          s.item_call_number,
          s.item_collection,
          s.item_type,
          s.item_status,
          s.catalog_author,
          s.catalog_title,
          s.item_category1,
          s.item_category2,
          COALESCE(NULLIF(dg.dei_categories, ''), 'Unclassified') AS dei_categories,
          COALESCE(sa.subject_names, '') AS subject_names,
          s.item_created_date,
          s.item_last_activity_date,
          s.item_legacy_total_charges,
          s.item_price
        FROM ${TABLES.SEARCHTABLE} s
        LEFT JOIN dei_agg dg ON dg.barcode = s.item_barcode
        LEFT JOIN subject_agg sa ON sa.item_barcode = s.item_barcode
        ${whereClause}
        ORDER BY COALESCE(NULLIF(TRIM(s.item_collection), ''), 'Unknown'), s.item_barcode
        ${limitClause}
      `,
      params,
    };
  }

  // -------------------------------------------------------------------------
  // GET /api/collection-dei/items
  // Returns one row per item with aggregated DEI categories.
  // Query params:
  //   collection   - comma-separated collection values (supports Unknown)
  //   dei_category - comma-separated DEI categories (supports Unclassified)
  //   libraryCode  - comma-separated library codes
  //   includeUnclassified - true/false (default true)
  //   limit        - max rows 1..10000 (default 10000)
  // -------------------------------------------------------------------------
  router.get('/items', async (req, res) => {
    const { collection, dei_category: deiCategory, libraryCode, limit: limitParam, subject: subjectParam } = req.query;
    const includeUnclassified = parseBooleanFlag(
      req.query.includeUnclassified ?? req.query.include_unclassified,
      true
    );
    const rowLimit = Math.min(Math.max(parseInt(limitParam, 10) || 10000, 1), 10000);

    try {
      const { conditions, params } = buildItemFilterConditions({
        collection,
        deiCategory,
        libraryCode,
        subjectParam,
        includeUnclassified,
      });

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const query = buildItemSelectQuery({ whereClause, params, rowLimit });

      const result = await pool.query(query.text, query.params);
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
      console.error('[collection-dei/items] Error:', err);
      return res.status(500).json({ error: 'Failed to fetch items', details: err.message });
    }
  });

  // -------------------------------------------------------------------------
  // GET /api/collection-dei/export-csv
  // Streams the full filtered item result set as a CSV download.
  // -------------------------------------------------------------------------
  router.get('/export-csv', async (req, res) => {
    const { collection, dei_category: deiCategory, libraryCode, subject: subjectParam } = req.query;
    const includeUnclassified = parseBooleanFlag(
      req.query.includeUnclassified ?? req.query.include_unclassified,
      true
    );
    const pivot = parseBooleanFlag(req.query.pivot ?? req.query.pivoted, false);

    try {
      const { conditions, params } = buildItemFilterConditions({
        collection,
        deiCategory,
        libraryCode,
        subjectParam,
        includeUnclassified,
      });

      if (pivot) {
        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
        const exportQuery = buildItemSelectQuery({ whereClause, params });
        const result = await pool.query(exportQuery.text, exportQuery.params);
        const rows = result.rows.map(row => ({
          item_library_code: row.item_library_code,
          item_barcode: row.item_barcode,
          item_call_number: row.item_call_number,
          item_collection: row.item_collection,
          item_type: row.item_type,
          item_status: row.item_status,
          catalog_author: row.catalog_author,
          catalog_title: row.catalog_title,
          item_category1: row.item_category1,
          item_category2: row.item_category2,
          dei_categories: row.dei_categories || 'Unclassified',
          subjects: row.subject_names || '',
          item_created_date: row.item_created_date,
          item_last_activity_date: row.item_last_activity_date,
          item_legacy_total_charges: row.item_legacy_total_charges,
          item_price: row.item_price,
        }));

        return buildPivotExportCsv(res, rows, 'collection-dei-pivot.csv');
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const exportQuery = buildItemSelectQuery({ whereClause, params });

      const result = await pool.query(exportQuery.text, exportQuery.params);
      const rows = result.rows.map(row => ({
        item_library_code: row.item_library_code,
        item_barcode: row.item_barcode,
        item_call_number: row.item_call_number,
        item_collection: row.item_collection,
        item_type: row.item_type,
        item_status: row.item_status,
        catalog_author: row.catalog_author,
        catalog_title: row.catalog_title,
        item_category1: row.item_category1,
        item_category2: row.item_category2,
        dei_categories: row.dei_categories || 'Unclassified',
        subjects: row.subject_names || '',
        item_created_date: row.item_created_date,
        item_last_activity_date: row.item_last_activity_date,
        item_legacy_total_charges: row.item_legacy_total_charges,
        item_price: row.item_price,
      }));

      return buildItemExportCsv(res, rows, 'collection-dei.csv');
    } catch (err) {
      console.error('[collection-dei/export-csv] Error:', err);
      return res.status(500).json({ error: 'Failed to export DEI items as CSV', details: err.message });
    }
  });

  return router;
};
