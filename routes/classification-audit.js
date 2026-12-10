const express = require('express');
const router = express.Router();

module.exports = function (pool, TABLES) {
  function parseMultiValue(value) {
    if (value === undefined || value === null || value === '') return [];
    return String(value)
      .split(',')
      .map(v => v.trim())
      .filter(Boolean);
  }

  function parseBoolean(value, fallback = false) {
    if (value === undefined || value === null || value === '') return fallback;
    const normalized = String(value).trim().toLowerCase();
    if (['true', '1', 'yes', 'y', 'on'].includes(normalized)) return true;
    if (['false', '0', 'no', 'n', 'off'].includes(normalized)) return false;
    return fallback;
  }

  function writeCsv(res, rows, filename) {
    const headers = [
      'item_barcode',
      'item_library_code',
      'item_collection',
      'catalog_author',
      'catalog_title',
      'item_call_number',
      'bisac',
      'geography',
      'subject',
      'dei_categories',
      'item_type',
      'item_status',
      'is_unclassified',
    ];

    const escapeCell = (value) => {
      const text = value === null || value === undefined ? '' : String(value);
      if (text.includes(',') || text.includes('"') || text.includes('\n') || text.includes('\r')) {
        return `"${text.replace(/"/g, '""')}"`;
      }
      return text;
    };

    const content = [
      headers.join(','),
      ...rows.map(row => headers.map(h => escapeCell(row[h])).join(',')),
    ].join('\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(content);
  }

  function buildFilterConditions(reqQuery) {
    const params = [];
    const conditions = [];
    let idx = 1;

    const libraryCodes = parseMultiValue(reqQuery.libraryCode);
    if (libraryCodes.length > 0) {
      if (libraryCodes.length === 1) {
        conditions.push(`s.item_library_code = $${idx++}`);
        params.push(libraryCodes[0]);
      } else {
        conditions.push(`s.item_library_code = ANY($${idx++})`);
        params.push(libraryCodes);
      }
    }

    const collections = parseMultiValue(reqQuery.collection);
    if (collections.length > 0) {
      const normalized = collections.map(value => value.toLowerCase() === 'unknown' ? 'unknown' : value);
      if (normalized.length === 1) {
        if (normalized[0].toLowerCase() === 'unknown') {
          conditions.push(`(TRIM(s.item_collection) IS NULL OR TRIM(s.item_collection) = '')`);
        } else {
          conditions.push(`LOWER(TRIM(COALESCE(s.item_collection, ''))) = $${idx++}`);
          params.push(normalized[0].toLowerCase());
        }
      } else {
        const values = normalized.filter(v => v.toLowerCase() !== 'unknown');
        const unknownRequested = normalized.some(v => v.toLowerCase() === 'unknown');
        const sub = [];
        if (values.length > 0) {
          sub.push(`LOWER(TRIM(COALESCE(s.item_collection, ''))) = ANY($${idx++})`);
          params.push(values.map(v => v.toLowerCase()));
        }
        if (unknownRequested) {
          sub.push(`(TRIM(s.item_collection) IS NULL OR TRIM(s.item_collection) = '')`);
        }
        if (sub.length > 0) {
          conditions.push(`(${sub.join(' OR ')})`);
        }
      }
    }

    const subjectFilter = String(reqQuery.subject || '').trim();
    if (subjectFilter) {
      conditions.push(`EXISTS (SELECT 1 FROM barcodesearch bs_filter WHERE bs_filter.item_barcode = s.item_barcode AND bs_filter.subject ILIKE $${idx++})`);
      params.push(`%${subjectFilter}%`);
    }

    const bisacFilter = String(reqQuery.bisac || '').trim();
    if (bisacFilter) {
      const bisacValues = parseMultiValue(reqQuery.bisac);
      const named = bisacValues.filter(v => v.toLowerCase() !== 'unclassified');
      const includeUnclassified = bisacValues.some(v => v.toLowerCase() === 'unclassified');
      const sub = [];

      if (named.length > 0) {
        sub.push(`LOWER(COALESCE(NULLIF(TRIM(s.bisac), ''), 'unclassified')) = ANY($${idx++})`);
        params.push(named.map(v => v.toLowerCase()));
      }
      if (includeUnclassified) {
        sub.push(`(TRIM(s.bisac) IS NULL OR TRIM(s.bisac) = '')`);
      }
      if (sub.length > 0) {
        conditions.push(`(${sub.join(' OR ')})`);
      }
    }

    const geographyFilter = String(reqQuery.geography || '').trim();
    if (geographyFilter) {
      const geographyValues = parseMultiValue(reqQuery.geography);
      const named = geographyValues.filter(v => v.toLowerCase() !== 'unclassified');
      const includeUnclassified = geographyValues.some(v => v.toLowerCase() === 'unclassified');
      const sub = [];

      if (named.length > 0) {
        sub.push(`LOWER(COALESCE(NULLIF(TRIM(s.geography), ''), 'unclassified')) = ANY($${idx++})`);
        params.push(named.map(v => v.toLowerCase()));
      }
      if (includeUnclassified) {
        sub.push(`(TRIM(s.geography) IS NULL OR TRIM(s.geography) = '')`);
      }
      if (sub.length > 0) {
        conditions.push(`(${sub.join(' OR ')})`);
      }
    }

    const deiFilter = String(reqQuery.deiCategory || '').trim();
    if (deiFilter) {
      const deiValues = parseMultiValue(reqQuery.deiCategory);
      const named = deiValues.filter(v => v.toLowerCase() !== 'unclassified');
      const includeUnclassified = deiValues.some(v => v.toLowerCase() === 'unclassified');
      const sub = [];

      if (named.length > 0) {
        sub.push(`EXISTS (SELECT 1 FROM dei_books d_filter WHERE d_filter.barcode = s.item_barcode AND LOWER(d_filter.dei_category) = ANY($${idx++}))`);
        params.push(named.map(v => v.toLowerCase()));
      }
      if (includeUnclassified) {
        sub.push(`NOT EXISTS (SELECT 1 FROM dei_books d_empty WHERE d_empty.barcode = s.item_barcode)`);
      }
      if (sub.length > 0) {
        conditions.push(`(${sub.join(' OR ')})`);
      }
    }

    const unclassifiedOnly = parseBoolean(reqQuery.unclassifiedOnly, false);
    if (unclassifiedOnly) {
      conditions.push(`(
        (TRIM(s.bisac) IS NULL OR TRIM(s.bisac) = '') OR
        (TRIM(s.geography) IS NULL OR TRIM(s.geography) = '') OR
        NOT EXISTS (SELECT 1 FROM barcodesearch bs_missing WHERE bs_missing.item_barcode = s.item_barcode) OR
        NOT EXISTS (SELECT 1 FROM dei_books d_missing WHERE d_missing.barcode = s.item_barcode)
      )`);
    }

    return { conditions, params, idx };
  }

  router.get('/', async (req, res) => {
    const isCsvExport = String(req.query.format || '').toLowerCase() === 'csv';
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 5000);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const offset = (page - 1) * limit;
    const sortBy = ['item_barcode', 'catalog_title', 'catalog_author', 'bisac', 'geography', 'item_collection'].includes(String(req.query.sortBy || ''))
      ? String(req.query.sortBy)
      : 'item_barcode';
    const sortOrder = ['ASC', 'DESC'].includes(String(req.query.sortOrder || '').toUpperCase())
      ? String(req.query.sortOrder).toUpperCase()
      : 'ASC';

    try {
      const { conditions, params } = buildFilterConditions(req.query);
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const baseQuery = `
        SELECT
          s.item_barcode,
          s.item_library_code,
          s.item_collection,
          s.catalog_author,
          s.catalog_title,
          s.item_call_number,
          s.item_type,
          s.item_status,
          COALESCE(NULLIF(TRIM(s.bisac), ''), 'Unclassified') AS bisac,
          COALESCE(NULLIF(TRIM(s.geography), ''), 'Unclassified') AS geography,
          COALESCE(STRING_AGG(DISTINCT bs.subject, ' | ' ORDER BY bs.subject), 'No subject') AS subject,
          COALESCE(STRING_AGG(DISTINCT db.dei_category, ' | ' ORDER BY db.dei_category), 'No DEI mapping') AS dei_categories,
          (
            (TRIM(s.bisac) IS NULL OR TRIM(s.bisac) = '') OR
            (TRIM(s.geography) IS NULL OR TRIM(s.geography) = '') OR
            NOT EXISTS (SELECT 1 FROM barcodesearch bs_missing WHERE bs_missing.item_barcode = s.item_barcode) OR
            NOT EXISTS (SELECT 1 FROM dei_books d_missing WHERE d_missing.barcode = s.item_barcode)
          ) AS is_unclassified
        FROM ${TABLES.SEARCHTABLE} s
        LEFT JOIN barcodesearch bs ON bs.item_barcode = s.item_barcode
        LEFT JOIN dei_books db ON db.barcode = s.item_barcode
        ${whereClause}
        GROUP BY
          s.item_barcode,
          s.item_library_code,
          s.item_collection,
          s.catalog_author,
          s.catalog_title,
          s.item_call_number,
          s.item_type,
          s.item_status,
          s.bisac,
          s.geography
      `;

      const countQuery = `SELECT COUNT(*)::int AS total FROM (${baseQuery}) counted`;
      const countResult = await pool.query(countQuery, params);
      const total = Number(countResult.rows[0]?.total || 0);
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const safePage = Math.min(page, totalPages);
      const safeOffset = (safePage - 1) * limit;

      const dataQuery = isCsvExport
        ? `
            SELECT *
            FROM (${baseQuery}) audit_rows
            ORDER BY ${sortBy} ${sortOrder}
          `
        : `
            SELECT *
            FROM (${baseQuery}) audit_rows
            ORDER BY ${sortBy} ${sortOrder}
            LIMIT $${params.length + 1}
            OFFSET $${params.length + 2}
          `;

      const dataParams = isCsvExport ? params : [...params, limit, safeOffset];
      const result = await pool.query(dataQuery, dataParams);

      const rows = result.rows.map(row => ({
        item_barcode: row.item_barcode,
        item_library_code: row.item_library_code,
        item_collection: row.item_collection || 'Unknown',
        catalog_author: row.catalog_author,
        catalog_title: row.catalog_title,
        item_call_number: row.item_call_number,
        item_type: row.item_type,
        item_status: row.item_status,
        bisac: row.bisac,
        geography: row.geography,
        subject: row.subject === 'No subject' ? '' : row.subject,
        dei_categories: row.dei_categories === 'No DEI mapping' ? '' : row.dei_categories,
        is_unclassified: Boolean(row.is_unclassified),
      }));

      if (isCsvExport) {
        return writeCsv(res, rows, 'classification-audit.csv');
      }

      return res.json({
        rows,
        pagination: {
          page: safePage,
          pageSize: limit,
          total,
          totalPages,
        },
        filters: {
          libraryCode: req.query.libraryCode || null,
          collection: req.query.collection || null,
          subject: req.query.subject || null,
          bisac: req.query.bisac || null,
          geography: req.query.geography || null,
          deiCategory: req.query.deiCategory || null,
          unclassifiedOnly: parseBoolean(req.query.unclassifiedOnly, false),
        },
      });
    } catch (err) {
      console.error('[classification-audit] Error:', err);
      return res.status(500).json({ error: 'Failed to fetch classification audit rows', details: err.message });
    }
  });

  return router;
};
