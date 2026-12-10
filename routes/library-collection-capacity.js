const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  // GET /api/library-collection-capacity/download-csv
  // Downloads the full library_collection_capacity table as CSV.
  router.get('/download-csv', async (_req, res) => {
    try {
      const query = `
        SELECT
          item_library_code,
          item_collection,
          capacity_metres,
          average_width
        FROM library_collection_capacity
        ORDER BY item_library_code ASC, item_collection ASC
      `;

      const result = await pool.query(query);
      const headers = ['item_library_code', 'item_collection', 'capacity_metres', 'average_width'];

      const escapeCsvValue = (value) => {
        if (value === null || value === undefined) return '';
        const str = String(value);
        if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
          return `"${str.replace(/"/g, '""')}"`;
        }
        return str;
      };

      const lines = [headers.join(',')];
      for (const row of result.rows) {
        lines.push([
          escapeCsvValue(row.item_library_code),
          escapeCsvValue(row.item_collection),
          escapeCsvValue(row.capacity_metres),
          escapeCsvValue(row.average_width),
        ].join(','));
      }

      const csv = lines.join('\n');
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="library_collection_capacity_${timestamp}.csv"`);
      return res.status(200).send(csv);
    } catch (error) {
      console.error('[library-collection-capacity] CSV download error:', error);
      return res.status(500).json({
        success: false,
        error: 'Failed to download capacity CSV',
        details: error.message,
      });
    }
  });

  // POST /api/library-collection-capacity/replace
  // Replaces the entire library_collection_capacity table with provided rows.
  router.post('/replace', async (req, res) => {
    const client = await pool.connect();
    try {
      const rows = Array.isArray(req.body?.rows) ? req.body.rows : null;
      if (!rows) {
        return res.status(400).json({
          success: false,
          error: 'Body must include a rows array',
        });
      }

      const libraries = [];
      const collections = [];
      const capacities = [];
      const averageWidths = [];

      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i] || {};
        const libraryCode = typeof row.item_library_code === 'string' ? row.item_library_code.trim() : '';
        const collectionCode = typeof row.item_collection === 'string' ? row.item_collection.trim() : '';

        if (!libraryCode || !collectionCode) {
          return res.status(400).json({
            success: false,
            error: `Row ${i + 1}: item_library_code and item_collection are required`,
          });
        }

        const capacity = Number(row.capacity_metres);
        const averageWidth = Number(row.average_width);

        if (!Number.isFinite(capacity) || !Number.isFinite(averageWidth)) {
          return res.status(400).json({
            success: false,
            error: `Row ${i + 1}: capacity_metres and average_width must be numeric`,
          });
        }

        libraries.push(libraryCode);
        collections.push(collectionCode);
        capacities.push(capacity);
        averageWidths.push(averageWidth);
      }

      await client.query('BEGIN');
      await client.query('TRUNCATE TABLE library_collection_capacity');

      if (rows.length > 0) {
        await client.query(
          `
            INSERT INTO library_collection_capacity (
              item_library_code,
              item_collection,
              capacity_metres,
              average_width
            )
            SELECT *
            FROM UNNEST($1::text[], $2::text[], $3::numeric[], $4::numeric[])
          `,
          [libraries, collections, capacities, averageWidths]
        );
      }

      await client.query('COMMIT');

      if (cache && typeof cache.flushAll === 'function') {
        cache.flushAll();
      }

      return res.json({
        success: true,
        replaced_rows: rows.length,
        message: `Replaced library_collection_capacity with ${rows.length} row(s)`,
      });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('[library-collection-capacity] replace error:', error);
      return res.status(500).json({
        success: false,
        error: 'Failed to replace capacity table from CSV',
        details: error.message,
      });
    } finally {
      client.release();
    }
  });

  // GET /api/library-collection-capacity
  // Optional filters:
  //   ?libraryCode=<partial code>
  //   ?collectionCode=<partial collection>
  router.get('/', async (req, res) => {
    try {
      const { libraryCode, collectionCode } = req.query;
      const requestedItemMode = String(req.query.itemMode || 'total').toLowerCase();
      const itemMode = requestedItemMode === 'on_shelf' ? 'on_shelf' : 'total';
      const itemModeLabel = itemMode === 'on_shelf' ? 'Items on shelf' : 'Total items';

      const itemCountExpression = itemMode === 'on_shelf'
        ? `COUNT(*) FILTER (WHERE COALESCE(item_status, '') NOT IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM'))::int`
        : `COUNT(*) FILTER (WHERE COALESCE(item_status, '') NOT IN ('AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM'))::int`;

      const conditions = [];
      const params = [];

      if (libraryCode) {
        params.push(libraryCode);
        conditions.push(`cap.item_library_code = $${params.length}`);
      }

      if (collectionCode) {
        params.push(`%${collectionCode}%`);
        conditions.push(`cap.item_collection ILIKE $${params.length}`);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const query = `
        SELECT
          cap.item_library_code,
          cap.item_collection,
          cap.capacity_metres,
          cap.average_width,
          COALESCE(bd.item_count, 0)::int AS item_count
        FROM library_collection_capacity cap
        LEFT JOIN (
          SELECT
            item_library_code,
            item_collection,
            ${itemCountExpression} AS item_count
          FROM ${TABLES.SEARCHTABLE}
          GROUP BY item_library_code, item_collection
        ) bd
          ON cap.item_library_code = bd.item_library_code
         AND cap.item_collection = bd.item_collection
        ${whereClause}
        ORDER BY cap.item_library_code ASC, cap.item_collection ASC
      `;

      const result = await pool.query(query, params);
      const rows = result.rows.map((row) => {
        const capacityMetres = row.capacity_metres !== null ? parseFloat(row.capacity_metres) : null;
        const averageWidth = row.average_width !== null ? parseFloat(row.average_width) : null;
        const itemCount = parseInt(row.item_count, 10) || 0;

        const usedSpaceMetres = Number.isFinite(averageWidth)
          ? (itemCount * averageWidth) / 1000
          : null;

        const percentageUsed = (Number.isFinite(usedSpaceMetres) && Number.isFinite(capacityMetres) && capacityMetres > 0)
          ? (usedSpaceMetres / capacityMetres) * 100
          : null;

        return {
          item_library_code: row.item_library_code,
          item_collection: row.item_collection,
          capacity_metres: capacityMetres,
          average_width: averageWidth,
          item_count: itemCount,
          used_space_metres: usedSpaceMetres,
          percentage_used: percentageUsed,
        };
      });

      const libraryMap = new Map();
      for (const row of rows) {
        const libraryCode = row.item_library_code;
        if (!libraryMap.has(libraryCode)) {
          libraryMap.set(libraryCode, {
            library_code: libraryCode,
            collection_count: 0,
            total_items: 0,
            total_capacity_metres: 0,
            total_used_space_metres: 0,
            weighted_capacity_metres: 0,
            weighted_used_space_metres: 0,
          });
        }

        const bucket = libraryMap.get(libraryCode);
        bucket.collection_count += 1;
        bucket.total_items += row.item_count || 0;

        if (Number.isFinite(row.capacity_metres)) {
          bucket.total_capacity_metres += row.capacity_metres;
        }

        if (Number.isFinite(row.used_space_metres)) {
          bucket.total_used_space_metres += row.used_space_metres;
        }

        if (Number.isFinite(row.capacity_metres) && row.capacity_metres > 0 && Number.isFinite(row.used_space_metres)) {
          bucket.weighted_capacity_metres += row.capacity_metres;
          bucket.weighted_used_space_metres += row.used_space_metres;
        }
      }

      const libraries = Array.from(libraryMap.values())
        .map((lib) => ({
          library_code: lib.library_code,
          collection_count: lib.collection_count,
          total_items: lib.total_items,
          total_capacity_metres: lib.total_capacity_metres,
          total_used_space_metres: lib.total_used_space_metres,
          percentage_used: lib.weighted_capacity_metres > 0
            ? (lib.weighted_used_space_metres / lib.weighted_capacity_metres) * 100
            : null,
        }))
        .sort((a, b) => a.library_code.localeCompare(b.library_code));

      const totalItems = rows.reduce((sum, row) => sum + row.item_count, 0);
      const totalCapacityMetres = rows.reduce((sum, row) => sum + (Number.isFinite(row.capacity_metres) ? row.capacity_metres : 0), 0);
      const totalUsedSpaceMetres = rows.reduce((sum, row) => sum + (Number.isFinite(row.used_space_metres) ? row.used_space_metres : 0), 0);

      return res.json({
        success: true,
        item_mode: itemMode,
        item_mode_label: itemModeLabel,
        count: rows.length,
        totalItems,
        totalCapacityMetres,
        totalUsedSpaceMetres,
        rows,
        collections: rows,
        libraries,
      });
    } catch (error) {
      console.error('[library-collection-capacity] GET error:', error);
      return res.status(500).json({
        success: false,
        error: 'Failed to fetch library collection capacity data',
        details: error.message,
      });
    }
  });

  // PATCH /api/library-collection-capacity/:libraryCode/:collectionCode
  // Updates only capacity_metres and/or average_width on an existing row.
  router.patch('/:libraryCode/:collectionCode', async (req, res) => {
    try {
      const { libraryCode, collectionCode } = req.params;
      const { capacity_metres, average_width } = req.body || {};

      const hasCapacity = Object.prototype.hasOwnProperty.call(req.body || {}, 'capacity_metres');
      const hasAverage = Object.prototype.hasOwnProperty.call(req.body || {}, 'average_width');

      if (!hasCapacity && !hasAverage) {
        return res.status(400).json({
          success: false,
          error: 'At least one editable field is required: capacity_metres or average_width',
        });
      }

      const updates = [];
      const params = [];

      if (hasCapacity) {
        const raw = typeof capacity_metres === 'string' ? capacity_metres.trim() : capacity_metres;
        if (raw === '' || raw === null || raw === undefined) {
          return res.status(400).json({
            success: false,
            error: 'capacity_metres cannot be blank',
          });
        }
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) {
          return res.status(400).json({
            success: false,
            error: 'capacity_metres must be a valid number',
          });
        }
        params.push(parsed);
        updates.push(`capacity_metres = $${params.length}`);
      }

      if (hasAverage) {
        const raw = typeof average_width === 'string' ? average_width.trim() : average_width;
        if (raw === '' || raw === null || raw === undefined) {
          return res.status(400).json({
            success: false,
            error: 'average_width cannot be blank',
          });
        }
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) {
          return res.status(400).json({
            success: false,
            error: 'average_width must be a valid number',
          });
        }
        params.push(parsed);
        updates.push(`average_width = $${params.length}`);
      }

      params.push(libraryCode);
      params.push(collectionCode);

      const query = `
        UPDATE library_collection_capacity
        SET ${updates.join(', ')}
        WHERE item_library_code = $${params.length - 1}
          AND item_collection = $${params.length}
        RETURNING item_library_code, item_collection, capacity_metres, average_width
      `;

      const result = await pool.query(query, params);

      if (result.rowCount === 0) {
        return res.status(404).json({
          success: false,
          error: 'Capacity record not found for the given library and collection',
        });
      }

      if (cache && typeof cache.flushAll === 'function') {
        cache.flushAll();
      }

      const updated = result.rows[0];
      return res.json({
        success: true,
        row: {
          item_library_code: updated.item_library_code,
          item_collection: updated.item_collection,
          capacity_metres: updated.capacity_metres !== null ? parseFloat(updated.capacity_metres) : null,
          average_width: updated.average_width !== null ? parseFloat(updated.average_width) : null,
        },
      });
    } catch (error) {
      console.error('[library-collection-capacity] PATCH error:', error);
      return res.status(500).json({
        success: false,
        error: 'Failed to update library collection capacity record',
        details: error.message,
      });
    }
  });

  return router;
};
