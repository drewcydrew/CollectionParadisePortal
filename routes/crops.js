// API endpoint to get crops data
// Returns the first 50 rows from the crops table

module.exports = function(pool, TABLES, cache) {
  const express = require('express');
  const { serializeStoredCultivation } = require('../lib/crop-cultivation');
  const router = express.Router();
  const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  const MAX_SYNC_ITEMS_PER_REQUEST = 20000;
  const ITEM_UPSERT_CHUNK_SIZE = 1500;

  function chunkArray(items, chunkSize) {
    const chunks = [];
    for (let i = 0; i < items.length; i += chunkSize) {
      chunks.push(items.slice(i, i + chunkSize));
    }
    return chunks;
  }

  function normalizeJsonTextInput(value, fieldPath) {
    if (value === undefined) {
      return { provided: false, value: undefined };
    }
    if (value === null) {
      return { provided: true, value: null };
    }

    if (typeof value === 'string') {
      try {
        return { provided: true, value: JSON.stringify(JSON.parse(value)) };
      } catch {
        return { provided: true, error: `${fieldPath} must be valid JSON` };
      }
    }

    if (typeof value === 'object') {
      try {
        return { provided: true, value: JSON.stringify(value) };
      } catch {
        return { provided: true, error: `${fieldPath} could not be serialized to JSON` };
      }
    }

    return {
      provided: true,
      error: `${fieldPath} must be a JSON object, array, JSON string, or null`
    };
  }

  function normalizeCreatedByFirebaseId(value) {
    if (value === undefined) {
      return { provided: false, value: undefined };
    }
    if (value === null) {
      return { provided: true, value: null };
    }

    const normalized = String(value).trim();
    if (!normalized) {
      return { provided: true, value: null };
    }

    if (UUID_REGEX.test(normalized)) {
      return {
        provided: true,
        error: 'created_by must be a Firebase ID, not a legacy UUID'
      };
    }

    return { provided: true, value: normalized };
  }

  function getSessionUserId(req) {
    const sessionUserId = req.session?.firebase?.uid || req.session?.userId || req.session?.user_id || req.session?.user?.id || null;
    if (!sessionUserId) {
      return null;
    }
    return String(sessionUserId).trim() || null;
  }

  // GET endpoint to fetch crops data
  router.get('/', async (req, res) => {
    try {
      // Set CORS headers
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      // Handle preflight OPTIONS request
      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      // Get optional query params
      const includeDeleted = req.query.includeDeleted === 'true';
      const gardenId = req.query.garden;
      const sinceTimestamp = req.query.since;

      if (sinceTimestamp && Number.isNaN(Date.parse(sinceTimestamp))) {
        return res.status(400).json({ error: 'since must be a valid ISO datetime' });
      }

      // Query to get first 50 rows from crops table with book counts
      let query = `
        SELECT 
          c.crop_id,
          c.name,
          c.type,
          c.created_date,
          c.edited_date,
          c.image_url,
          c.notes,
          c.deleted,
          c.garden_id,
          c.created_by,
          u.display_name AS created_by_display_name,
          c.notifytarget,
          c.tileconfig,
          c.cultivation,
          COUNT(cd.item_barcode) FILTER (WHERE cd.deleted = false OR cd.deleted IS NULL) as book_count
        FROM crops c
        LEFT JOIN cropdata cd ON c.crop_id = cd.crop_id
        LEFT JOIN users u ON u.firebase_id = c.created_by
      `;

      // Build WHERE clauses
      const whereConditions = [];
      const queryParams = [];
      
      if (!includeDeleted) {
        whereConditions.push('(c.deleted = false OR c.deleted IS NULL)');
      }
      if (gardenId) {
        queryParams.push(gardenId);
        whereConditions.push(`c.garden_id = $${queryParams.length}`);
      }
      if (sinceTimestamp) {
        queryParams.push(sinceTimestamp);
        whereConditions.push(`COALESCE(c.edited_date, c.created_date) >= $${queryParams.length}`);
      }
      
      if (whereConditions.length > 0) {
        query += ` WHERE ` + whereConditions.join(' AND ');
      }

      query += `
        GROUP BY c.crop_id, c.name, c.type, c.created_date, c.edited_date, c.image_url, c.notes, c.deleted, c.garden_id, c.created_by, u.display_name,         c.notifytarget, c.tileconfig, c.cultivation
        ORDER BY c.edited_date DESC NULLS LAST
      `;

      const result = await pool.query(query, queryParams);
      
      // Return the rows as JSON
      res.json(result.rows);

    } catch (error) {
      console.error('Error fetching crops:', error);
      res.status(500).json({ 
        error: 'Failed to fetch crops',
        message: error.message 
      });
    }
  });

  // GET endpoint to get count of total crop records
  router.get('/count', async (req, res) => {
    try {
      // Set CORS headers
      res.setHeader('Access-Control-Allow-Origin', '*');
      
      // Get optional query params
      const includeDeleted = req.query.includeDeleted === 'true';
      const gardenId = req.query.garden;
      
      let query = `SELECT COUNT(*) as total FROM crops`;
      
      // Build WHERE clauses
      const whereConditions = [];
      const queryParams = [];
      
      if (!includeDeleted) {
        whereConditions.push('deleted = false');
      }
      if (gardenId) {
        queryParams.push(gardenId);
        whereConditions.push(`garden_id = $${queryParams.length}`);
      }
      
      if (whereConditions.length > 0) {
        query += ` WHERE ` + whereConditions.join(' AND ');
      }
      
      const result = await pool.query(query, queryParams);
      
      res.json({ 
        total: parseInt(result.rows[0].total),
        showing: parseInt(result.rows[0].total) // Return all records
      });

    } catch (error) {
      console.error('Error fetching crops count:', error);
      res.status(500).json({ 
        error: 'Failed to fetch crops count',
        message: error.message 
      });
    }
  });

  // GET endpoint for lightweight sync planning (batch read, no per-crop requests)
  router.get('/sync-plan', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');

      const includeDeleted = req.query.includeDeleted !== 'false';
      const gardenId = req.query.garden;
      const sinceTimestamp = req.query.since;

      const queryParams = [];
      const whereConditions = [];

      if (!includeDeleted) {
        whereConditions.push('(deleted = false OR deleted IS NULL)');
      }

      if (gardenId) {
        queryParams.push(gardenId);
        whereConditions.push(`garden_id = $${queryParams.length}`);
      }

      if (sinceTimestamp) {
        if (Number.isNaN(Date.parse(sinceTimestamp))) {
          return res.status(400).json({
            success: false,
            error: 'since must be a valid ISO datetime'
          });
        }
        queryParams.push(sinceTimestamp);
        whereConditions.push(`COALESCE(edited_date, created_date) >= $${queryParams.length}`);
      }

      let query = `
        SELECT
          crop_id,
          garden_id,
          COALESCE(edited_date, created_date) as last_changed,
          deleted
        FROM crops
      `;

      if (whereConditions.length > 0) {
        query += ` WHERE ` + whereConditions.join(' AND ');
      }

      query += ` ORDER BY edited_date DESC NULLS LAST`;

      const result = await pool.query(query, queryParams);

      res.json({
        success: true,
        total: result.rows.length,
        server_time: new Date().toISOString(),
        data: result.rows
      });

    } catch (error) {
      console.error('Error fetching crops sync plan:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to fetch crops sync plan',
        message: error.message
      });
    }
  });

  // GET endpoint to fetch crops created by the authenticated session user
  router.get('/my-crops', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      const sessionUserId = getSessionUserId(req);
      if (!req.session?.authenticated || !sessionUserId) {
        return res.status(401).json({
          success: false,
          error: 'Authentication required'
        });
      }

      const includeDeleted = req.query.includeDeleted === 'true';
      const gardenId = req.query.garden;
      const sinceTimestamp = req.query.since;

      if (sinceTimestamp && Number.isNaN(Date.parse(sinceTimestamp))) {
        return res.status(400).json({
          success: false,
          error: 'since must be a valid ISO datetime'
        });
      }

      let query = `
        SELECT
          c.crop_id,
          c.name,
          c.type,
          c.created_date,
          c.edited_date,
          c.image_url,
          c.notes,
          c.deleted,
          c.garden_id,
          c.created_by,
          u.display_name AS created_by_display_name,
          c.notifytarget,
          c.tileconfig,
          c.cultivation,
          COUNT(cd.item_barcode) FILTER (WHERE cd.deleted = false OR cd.deleted IS NULL) as book_count
        FROM crops c
        LEFT JOIN cropdata cd ON c.crop_id = cd.crop_id
        LEFT JOIN users u ON u.firebase_id = c.created_by
      `;

      const whereConditions = ['c.created_by = $1'];
      const queryParams = [sessionUserId];

      if (!includeDeleted) {
        whereConditions.push('(c.deleted = false OR c.deleted IS NULL)');
      }
      if (gardenId) {
        queryParams.push(gardenId);
        whereConditions.push(`c.garden_id = $${queryParams.length}`);
      }
      if (sinceTimestamp) {
        queryParams.push(sinceTimestamp);
        whereConditions.push(`COALESCE(c.edited_date, c.created_date) >= $${queryParams.length}`);
      }

      query += ` WHERE ` + whereConditions.join(' AND ');
      query += `
        GROUP BY c.crop_id, c.name, c.type, c.created_date, c.edited_date, c.image_url, c.notes, c.deleted, c.garden_id, c.created_by, u.display_name,         c.notifytarget, c.tileconfig, c.cultivation
        ORDER BY c.edited_date DESC NULLS LAST
      `;

      const result = await pool.query(query, queryParams);
      return res.status(200).json({
        success: true,
        data: result.rows
      });
    } catch (error) {
      console.error('Error fetching my crops:', error);
      return res.status(500).json({
        success: false,
        error: 'Failed to fetch my crops',
        message: error.message
      });
    }
  });

  // POST endpoint to add or sync a crop record with optional items
  router.post('/', async (req, res) => {
    try {
      // Set CORS headers
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      // Handle preflight OPTIONS request
      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { crop_id, name, type, image_url, notes, notifytarget, tileconfig, created_date, edited_date, deleted, garden_id, created_by, items, sync_mode } = req.body;

      // Validate required fields
      if (!crop_id) {
        return res.status(400).json({
          success: false,
          error: 'crop_id is required'
        });
      }

      // Validate sync_mode if provided
      const validSyncModes = ['full', 'delta'];
      const effectiveSyncMode = sync_mode || 'full'; // Default to 'full' for backward compatibility
      if (!validSyncModes.includes(effectiveSyncMode)) {
        return res.status(400).json({
          success: false,
          error: `Invalid sync_mode. Must be one of: ${validSyncModes.join(', ')}`
        });
      }

      // Validate created_date if provided
      if (created_date && Number.isNaN(Date.parse(created_date))) {
        return res.status(400).json({
          success: false,
          error: 'created_date must be a valid ISO datetime'
        });
      }

      // Validate edited_date only when provided (backward compatibility)
      if (edited_date && Number.isNaN(Date.parse(edited_date))) {
        return res.status(400).json({
          success: false,
          error: 'edited_date must be a valid ISO datetime'
        });
      }

      const normalizedCreatedBy = normalizeCreatedByFirebaseId(created_by);
      if (normalizedCreatedBy.error) {
        return res.status(400).json({
          success: false,
          error: normalizedCreatedBy.error
        });
      }

      const normalizedTileconfig = normalizeJsonTextInput(tileconfig, 'tileconfig');
      if (normalizedTileconfig.error) {
        return res.status(400).json({
          success: false,
          error: normalizedTileconfig.error
        });
      }

      // Check if items array is provided and valid
      const isSyncOperation = Array.isArray(items) && items.length > 0;
      
      if (isSyncOperation) {
        // Batch size limit validation (prevent PostgreSQL parameter overflow)
        if (items.length > MAX_SYNC_ITEMS_PER_REQUEST) {
          return res.status(400).json({
            success: false,
            error: `Items batch size exceeds maximum of ${MAX_SYNC_ITEMS_PER_REQUEST}. Current: ${items.length}`,
            max_batch_size: MAX_SYNC_ITEMS_PER_REQUEST
          });
        }
        
        // Validate all items have required fields
        const invalidItems = items.filter(
          item => !item.item_barcode || !item.last_edited || Number.isNaN(Date.parse(item.last_edited))
        );
        if (invalidItems.length > 0) {
          return res.status(400).json({
            success: false,
            error: `${invalidItems.length} item(s) missing required item_barcode/last_edited or using invalid last_edited datetime`
          });
        }
      }

      // Check if record already exists
      const checkQuery = `SELECT * FROM crops WHERE crop_id = $1`;
      const existingRecord = await pool.query(checkQuery, [crop_id]);
      const isUpdate = existingRecord.rows.length > 0;

      // For updates, preserve existing values if not provided
      let finalName = name;
      let finalType = type;
      let finalImageUrl = image_url;
      let finalNotes = notes;
      let finalNotifyTarget = notifytarget;
      let finalTileConfig = normalizedTileconfig.provided ? normalizedTileconfig.value : undefined;
      let finalCreatedDate = created_date ? new Date(created_date) : null;
      let finalDeleted = deleted;
      let finalGardenId = garden_id;
      let finalCreatedBy = normalizedCreatedBy.provided
        ? normalizedCreatedBy.value
        : undefined;
      
      if (isUpdate && existingRecord.rows[0]) {
        const existing = existingRecord.rows[0];
        if (finalName === undefined || finalName === null) {
          finalName = existing.name;
        }
        if (finalType === undefined || finalType === null) {
          finalType = existing.type;
        }
        if (finalImageUrl === undefined || finalImageUrl === null) {
          finalImageUrl = existing.image_url;
        }
        if (finalNotes === undefined || finalNotes === null) {
          finalNotes = existing.notes;
        }
        if (finalNotifyTarget === undefined) {
          finalNotifyTarget = existing.notifytarget;
        }
        if (finalTileConfig === undefined) {
          finalTileConfig = existing.tileconfig;
        }
        if (!finalCreatedDate) {
          finalCreatedDate = existing.created_date;
        }
        if (finalDeleted === undefined || finalDeleted === null) {
          finalDeleted = existing.deleted;
        }
        if (finalGardenId === undefined || finalGardenId === null) {
          finalGardenId = existing.garden_id;
        }
        if (finalCreatedBy === undefined || finalCreatedBy === null) {
          finalCreatedBy = existing.created_by;
        }
      } else {
        // For inserts, use defaults
        if (!finalCreatedDate) {
          finalCreatedDate = new Date();
        }
        if (finalDeleted === undefined || finalDeleted === null) {
          finalDeleted = false;
        }
        if (finalTileConfig === undefined) {
          finalTileConfig = null;
        }
        if (finalCreatedBy === undefined) {
          finalCreatedBy = null;
        }
      }

      // Begin transaction for sync operations
      if (isSyncOperation) {
        await pool.query('BEGIN');
      }

      try {
        // Upsert crop
        const cropQuery = `
          INSERT INTO crops (crop_id, name, type, image_url, notes, notifytarget, tileconfig, created_date, edited_date, deleted, garden_id, created_by)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
          ON CONFLICT (crop_id)
          DO UPDATE SET
            name = EXCLUDED.name,
            type = EXCLUDED.type,
            image_url = EXCLUDED.image_url,
            notes = EXCLUDED.notes,
            notifytarget = EXCLUDED.notifytarget,
            tileconfig = EXCLUDED.tileconfig,
            edited_date = COALESCE(EXCLUDED.edited_date, crops.edited_date),
            deleted = EXCLUDED.deleted,
            garden_id = EXCLUDED.garden_id,
            created_by = COALESCE(crops.created_by, EXCLUDED.created_by)
          RETURNING *
        `;

        const editedDateValue = edited_date ? new Date(edited_date) : null;
        const cropValues = [
          crop_id,
          finalName,
          finalType,
          finalImageUrl,
          finalNotes,
          finalNotifyTarget,
          finalTileConfig,
          finalCreatedDate,
          editedDateValue,
          finalDeleted ?? false,
          finalGardenId,
          finalCreatedBy
        ];
        const cropResult = await pool.query(cropQuery, cropValues);

        // If sync operation, handle items
        let itemsInserted = 0;
        let itemsUpdated = 0;
        let itemsDeleted = 0;
        let itemsSkipped = 0;
        let itemData = [];

        if (isSyncOperation) {
          // Check which items already exist and their last_edited timestamps
          const itemBarcodes = items.map(i => i.item_barcode);
          const checkItemsQuery = `
            SELECT item_barcode, last_edited 
            FROM cropdata 
            WHERE crop_id = $1 AND item_barcode = ANY($2)
          `;
          const existingItemsResult = await pool.query(checkItemsQuery, [crop_id, itemBarcodes]);
          const existingItems = new Map(
            existingItemsResult.rows.map(r => [r.item_barcode, r.last_edited])
          );

          // Build upsert query only for items that should be updated
          const itemsToUpsert = [];

          items.forEach((item) => {
            const existingLastEdited = existingItems.get(item.item_barcode);
            // Use the app's timestamp exactly; null when the app sent none
            const incomingLastEdited = item.last_edited ? new Date(item.last_edited) : null;

            // Strategic merge: skip if existing record is newer or equal (only when app supplied a timestamp)
            if (existingLastEdited && incomingLastEdited && incomingLastEdited <= existingLastEdited) {
              itemsSkipped++;
              return;
            }

            itemsToUpsert.push({
              ...item,
              incomingLastEdited
            });
          });

          // Only proceed with upsert if there are items to update
          if (itemsToUpsert.length > 0) {
            let totalUpsertedRows = 0;

            for (const itemChunk of chunkArray(itemsToUpsert, ITEM_UPSERT_CHUNK_SIZE)) {
              const allValues = [];
              const valuePlaceholders = [];
              let paramIndex = 1;

              itemChunk.forEach((item) => {
                const itemValues = [
                  crop_id,
                  item.author || null,
                  item.title || null,
                  item.isbn || null,
                  item.cover_url || null,
                  item.notes || null,
                  item.status || null,
                  item.item_library_code || null,
                  item.item_barcode || null,
                  item.item_call_number || null,
                  item.item_collection || null,
                  item.item_type || null,
                  item.item_status || null,
                  item.catalog_author || null,
                  item.catalog_title || null,
                  item.item_category1 || null,
                  item.item_category2 || null,
                  item.item_category3 || null,
                  item.item_category4 || null,
                  item.item_category5 || null,
                  item.item_created_date || null,
                  item.item_last_activity_date || null,
                  item.item_legacy_total_charges || null,
                  item.item_price || null,
                  item.time_frame || null,
                  item.average_annual_turnover || null,
                  item.incomingLastEdited,
                  item.user_selected !== undefined ? item.user_selected : null,
                  item.user_status || null,
                  item.deleted !== undefined ? item.deleted : false
                ];

                allValues.push(...itemValues);

                const placeholders = Array.from(
                  { length: 30 },
                  (_, i) => `$${paramIndex + i}`
                ).join(', ');
                valuePlaceholders.push(`(${placeholders})`);

                paramIndex += 30;
              });

              const itemsUpsertQuery = `
              INSERT INTO cropdata (
                crop_id, author, title, isbn, cover_url, notes, status,
                item_library_code, item_barcode, item_call_number,
                item_collection, item_type, item_status,
                catalog_author, catalog_title,
                item_category1, item_category2, item_category3,
                item_category4, item_category5,
                item_created_date, item_last_activity_date,
                item_legacy_total_charges, item_price,
                time_frame, average_annual_turnover,
                last_edited, user_selected, user_status, deleted
              ) VALUES ${valuePlaceholders.join(', ')}
              ON CONFLICT (crop_id, item_barcode)
              DO UPDATE SET
                author = EXCLUDED.author,
                title = EXCLUDED.title,
                isbn = EXCLUDED.isbn,
                cover_url = EXCLUDED.cover_url,
                notes = EXCLUDED.notes,
                status = EXCLUDED.status,
                item_library_code = EXCLUDED.item_library_code,
                item_call_number = EXCLUDED.item_call_number,
                item_collection = EXCLUDED.item_collection,
                item_type = EXCLUDED.item_type,
                item_status = EXCLUDED.item_status,
                catalog_author = EXCLUDED.catalog_author,
                catalog_title = EXCLUDED.catalog_title,
                item_category1 = EXCLUDED.item_category1,
                item_category2 = EXCLUDED.item_category2,
                item_category3 = EXCLUDED.item_category3,
                item_category4 = EXCLUDED.item_category4,
                item_category5 = EXCLUDED.item_category5,
                item_created_date = EXCLUDED.item_created_date,
                item_last_activity_date = EXCLUDED.item_last_activity_date,
                item_legacy_total_charges = EXCLUDED.item_legacy_total_charges,
                item_price = EXCLUDED.item_price,
                time_frame = EXCLUDED.time_frame,
                average_annual_turnover = EXCLUDED.average_annual_turnover,
                last_edited = COALESCE(EXCLUDED.last_edited, CURRENT_TIMESTAMP),
                user_selected = EXCLUDED.user_selected,
                user_status = EXCLUDED.user_status,
                deleted = EXCLUDED.deleted
              RETURNING *
              `;

              const itemsUpsertResult = await pool.query(itemsUpsertQuery, allValues);
              totalUpsertedRows += itemsUpsertResult.rowCount;
              itemData.push(...itemsUpsertResult.rows);
            }

            itemsUpdated = itemsToUpsert.filter(i => existingItems.has(i.item_barcode)).length;
            itemsInserted = totalUpsertedRows - itemsUpdated;
          }

          // Soft delete items not in the payload (orphaned items)
          // Only when sync_mode is 'full' - delta mode never deletes orphans
          if (effectiveSyncMode === 'full') {
            const deleteQuery = `
              UPDATE cropdata 
              SET deleted = true, last_edited = CURRENT_TIMESTAMP
              WHERE crop_id = $1 
                AND item_barcode NOT IN (SELECT unnest($2::text[]))
                AND deleted = false
              RETURNING *
            `;
            const deleteResult = await pool.query(deleteQuery, [crop_id, itemBarcodes]);
            itemsDeleted = deleteResult.rowCount;
          }
        }

        // Commit transaction if sync operation
        if (isSyncOperation) {
          await pool.query('COMMIT');
        }

        // Return response
        if (isSyncOperation) {
          const syncMessage = effectiveSyncMode === 'full' 
            ? `Crop sync completed (full mode): ${itemsInserted} items inserted, ${itemsUpdated} items updated, ${itemsDeleted} items deleted, ${itemsSkipped} items skipped`
            : `Crop sync completed (delta mode): ${itemsInserted} items inserted, ${itemsUpdated} items updated, ${itemsSkipped} items skipped (orphans preserved)`;
          
          res.json({
            success: true,
            sync: true,
            sync_mode: effectiveSyncMode,
            message: syncMessage,
            crop_result: {
              operation: isUpdate ? 'update' : 'insert',
              data: cropResult.rows[0]
            },
            items_summary: {
              total: itemData.length,
              inserted: itemsInserted,
              updated: itemsUpdated,
              deleted: itemsDeleted,
              skipped: itemsSkipped
            },
            data: itemData
          });
        } else {
          res.json({
            success: true,
            message: isUpdate ? 'Crop updated successfully' : 'Crop inserted successfully',
            operation: isUpdate ? 'update' : 'insert',
            inserted: isUpdate ? 0 : 1,
            updated: isUpdate ? 1 : 0,
            data: cropResult.rows[0]
          });
        }

      } catch (error) {
        // Rollback transaction if sync operation
        if (isSyncOperation) {
          await pool.query('ROLLBACK');
        }
        throw error;
      }

    } catch (error) {
      console.error('Error upserting crop:', error);
      
      res.status(500).json({
        success: false,
        error: 'Failed to insert/update crop',
        message: error.message
      });
    }
  });

  // PATCH endpoint for metadata-only updates (no items)
  router.patch('/:crop_id', async (req, res) => {
    try {
      // Set CORS headers
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'PATCH, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, If-Unmodified-Since');

      // Handle preflight OPTIONS request
      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { crop_id } = req.params;
      const { name, type, image_url, notes, notifytarget, tileconfig, garden_id, deleted, created_by } = req.body;

      const normalizedTileconfig = normalizeJsonTextInput(tileconfig, 'tileconfig');
      if (normalizedTileconfig.error) {
        return res.status(400).json({
          success: false,
          error: normalizedTileconfig.error
        });
      }

      const normalizedCreatedBy = normalizeCreatedByFirebaseId(created_by);
      if (normalizedCreatedBy.error) {
        return res.status(400).json({
          success: false,
          error: normalizedCreatedBy.error
        });
      }

      // Check if crop exists
      const checkQuery = `SELECT * FROM crops WHERE crop_id = $1`;
      const existingRecord = await pool.query(checkQuery, [crop_id]);
      
      if (existingRecord.rows.length === 0) {
        return res.status(404).json({
          success: false,
          error: 'Crop not found'
        });
      }

      const existing = existingRecord.rows[0];

      // Handle If-Unmodified-Since conditional update
      const ifUnmodifiedSince = req.headers['if-unmodified-since'];
      if (ifUnmodifiedSince) {
        const conditionDate = new Date(ifUnmodifiedSince);
        const existingDate = new Date(existing.edited_date);
        
        // If server record was modified after the condition date, reject
        if (existingDate > conditionDate) {
          res.setHeader('Last-Modified', existing.edited_date.toUTCString());
          return res.status(412).json({
            success: false,
            error: 'Precondition Failed: Crop was modified since specified date',
            server_edited_date: existing.edited_date,
            client_expected_date: ifUnmodifiedSince,
            hint: 'Fetch latest crop data and retry'
          });
        }
      }

      // Build dynamic update query with only provided fields
      const updates = [];
      const values = [];
      let paramIndex = 1;

      if (name !== undefined) {
        values.push(name);
        updates.push(`name = $${paramIndex++}`);
      }
      if (type !== undefined) {
        values.push(type);
        updates.push(`type = $${paramIndex++}`);
      }
      if (image_url !== undefined) {
        values.push(image_url);
        updates.push(`image_url = $${paramIndex++}`);
      }
      if (notes !== undefined) {
        values.push(notes);
        updates.push(`notes = $${paramIndex++}`);
      }
      if (notifytarget !== undefined) {
        values.push(notifytarget);
        updates.push(`notifytarget = $${paramIndex++}`);
      }
      if (normalizedTileconfig.provided) {
        values.push(normalizedTileconfig.value);
        updates.push(`tileconfig = $${paramIndex++}`);
      }
      if (garden_id !== undefined) {
        values.push(garden_id);
        updates.push(`garden_id = $${paramIndex++}`);
      }
      if (deleted !== undefined) {
        values.push(deleted);
        updates.push(`deleted = $${paramIndex++}`);
      }
      if (created_by !== undefined) {
        values.push(normalizedCreatedBy.value);
        updates.push(`created_by = COALESCE(crops.created_by, $${paramIndex++})`);
      }

      // Always update edited_date
      updates.push(`edited_date = CURRENT_TIMESTAMP`);

      // If no updates provided, return current state
      if (updates.length === 1) { // Only edited_date update
        res.setHeader('Last-Modified', existing.edited_date.toUTCString());
        return res.json({
          success: true,
          message: 'No changes provided',
          operation: 'no_change',
          data: existing
        });
      }

      // Add crop_id to values
      values.push(crop_id);

      const updateQuery = `
        UPDATE crops 
        SET ${updates.join(', ')}
        WHERE crop_id = $${paramIndex}
        RETURNING *
      `;

      const result = await pool.query(updateQuery, values);
      const updated = result.rows[0];

      // Set Last-Modified header for client caching
      res.setHeader('Last-Modified', updated.edited_date.toUTCString());

      res.json({
        success: true,
        message: 'Crop metadata updated successfully',
        operation: 'update',
        data: updated
      });

    } catch (error) {
      console.error('Error updating crop metadata:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to update crop metadata',
        message: error.message
      });
    }
  });

  // GET endpoint for sync summary (helps client decide between full/delta sync)
  router.get('/:crop_id/sync-summary', async (req, res) => {
    try {
      // Set CORS headers
      res.setHeader('Access-Control-Allow-Origin', '*');

      const { crop_id } = req.params;

      // Check if crop exists
      const cropQuery = `SELECT * FROM crops WHERE crop_id = $1`;
      const cropResult = await pool.query(cropQuery, [crop_id]);
      
      if (cropResult.rows.length === 0) {
        return res.status(404).json({
          success: false,
          error: 'Crop not found'
        });
      }

      const crop = cropResult.rows[0];

      // Get item statistics
      const statsQuery = `
        SELECT 
          COUNT(*) as total_items,
          COUNT(*) FILTER (WHERE deleted = true) as deleted_items,
          MIN(last_edited) as oldest_edit,
          MAX(last_edited) as newest_edit
        FROM cropdata
        WHERE crop_id = $1
      `;
      const statsResult = await pool.query(statsQuery, [crop_id]);
      const stats = statsResult.rows[0];

      res.json({
        success: true,
        crop_id: crop.crop_id,
        crop_name: crop.name,
        crop_edited_date: crop.edited_date,
        total_items: parseInt(stats.total_items),
        active_items: parseInt(stats.total_items) - parseInt(stats.deleted_items),
        deleted_items: parseInt(stats.deleted_items),
        oldest_item_edit: stats.oldest_edit,
        newest_item_edit: stats.newest_edit
      });

    } catch (error) {
      console.error('Error fetching crop sync summary:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to fetch sync summary',
        message: error.message
      });
    }
  });

  // DELETE endpoint to soft-delete a crop record (tombstone tracking)
  router.delete('/:crop_id', async (req, res) => {
    try {
      // Set CORS headers
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      // Handle preflight OPTIONS request
      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { crop_id } = req.params;

      // Soft delete - mark as deleted instead of removing
      const query = `
        UPDATE crops 
        SET deleted = true, edited_date = CURRENT_TIMESTAMP
        WHERE crop_id = $1 
        RETURNING *
      `;
      const result = await pool.query(query, [crop_id]);

      if (result.rowCount === 0) {
        return res.status(404).json({
          success: false,
          error: 'Crop not found'
        });
      }

      res.json({
        success: true,
        message: 'Crop deleted successfully',
        data: result.rows[0]
      });

    } catch (error) {
      console.error('Error deleting crop:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to delete crop',
        message: error.message
      });
    }
  });

  // POST endpoint to revive a soft-deleted crop and all its books
  router.post('/:crop_id/revive', async (req, res) => {
    try {
      // Set CORS headers
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      // Handle preflight OPTIONS request
      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { crop_id } = req.params;

      // Check if crop exists and is deleted
      const existingCropQuery = `SELECT crop_id, deleted FROM crops WHERE crop_id = $1`;
      const existingCropResult = await pool.query(existingCropQuery, [crop_id]);

      if (existingCropResult.rowCount === 0) {
        return res.status(404).json({
          success: false,
          error: 'Crop not found'
        });
      }

      if (!existingCropResult.rows[0].deleted) {
        return res.status(400).json({
          success: false,
          error: 'Crop is not deleted and cannot be revived'
        });
      }

      // Begin transaction
      await pool.query('BEGIN');

      try {
        // Revive crop
        const reviveCropQuery = `
          UPDATE crops
          SET deleted = false, edited_date = CURRENT_TIMESTAMP
          WHERE crop_id = $1
          RETURNING *
        `;
        const cropResult = await pool.query(reviveCropQuery, [crop_id]);

        // Revive all deleted books in the crop
        const reviveBooksQuery = `
          UPDATE cropdata
          SET deleted = false, last_edited = CURRENT_TIMESTAMP
          WHERE crop_id = $1 AND deleted = true
        `;
        const booksResult = await pool.query(reviveBooksQuery, [crop_id]);

        await pool.query('COMMIT');

        res.json({
          success: true,
          message: `Crop revived successfully with ${booksResult.rowCount} book(s) restored`,
          books_restored: booksResult.rowCount,
          data: cropResult.rows[0]
        });

      } catch (error) {
        await pool.query('ROLLBACK');
        throw error;
      }

    } catch (error) {
      console.error('Error reviving crop:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to revive crop',
        message: error.message
      });
    }
  });

  // POST endpoint to batch delete crops (tombstone for crops, hard delete for cropdata)
  router.post('/batch-delete', async (req, res) => {
    try {
      // Set CORS headers
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      // Handle preflight OPTIONS request
      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { crop_ids } = req.body;

      // Validate required fields
      if (!Array.isArray(crop_ids) || crop_ids.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'crop_ids array is required and must not be empty'
        });
      }

      // Begin transaction
      await pool.query('BEGIN');

      try {
        // Soft delete cropdata records (tombstone)
        const deleteCropdataQuery = `
          UPDATE cropdata
          SET deleted = true, last_edited = CURRENT_TIMESTAMP
          WHERE crop_id = ANY($1) AND deleted = false
        `;
        const cropdataResult = await pool.query(deleteCropdataQuery, [crop_ids]);

        // Mark crops as deleted (tombstone)
        const updateCropsQuery = `
          UPDATE crops
          SET deleted = true, edited_date = CURRENT_TIMESTAMP
          WHERE crop_id = ANY($1)
          RETURNING crop_id
        `;
        const cropsResult = await pool.query(updateCropsQuery, [crop_ids]);

        // Commit transaction
        await pool.query('COMMIT');

        res.json({
          success: true,
          message: `Successfully deleted ${cropsResult.rowCount} crop(s)`,
          crops_deleted: cropsResult.rowCount,
          cropdata_deleted: cropdataResult.rowCount,
          crop_ids: cropsResult.rows.map(r => r.crop_id)
        });

      } catch (error) {
        // Rollback transaction on error
        await pool.query('ROLLBACK');
        throw error;
      }

    } catch (error) {
      console.error('Error batch deleting crops:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to batch delete crops',
        message: error.message
      });
    }
  });

  // POST endpoint to move a crop to a different garden
  router.post('/move', async (req, res) => {
    try {
      // Set CORS headers
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      // Handle preflight OPTIONS request
      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { crop_id, new_garden_id } = req.body;

      // Validate required fields
      if (!crop_id) {
        return res.status(400).json({
          success: false,
          error: 'crop_id is required'
        });
      }

      if (!new_garden_id) {
        return res.status(400).json({
          success: false,
          error: 'new_garden_id is required'
        });
      }

      // Update crop's garden_id
      const query = `
        UPDATE crops
        SET garden_id = $1, edited_date = CURRENT_TIMESTAMP
        WHERE crop_id = $2
        RETURNING *
      `;
      const result = await pool.query(query, [new_garden_id, crop_id]);

      if (result.rowCount === 0) {
        return res.status(404).json({
          success: false,
          error: 'Crop not found'
        });
      }

      res.json({
        success: true,
        message: `Crop moved to garden ${new_garden_id} successfully`,
        data: result.rows[0]
      });

    } catch (error) {
      console.error('Error moving crop:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to move crop',
        message: error.message
      });
    }
  });

  // POST endpoint to copy a crop to a different garden (including all cropdata)
  router.post('/copy', async (req, res) => {
    try {
      // Set CORS headers
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      // Handle preflight OPTIONS request
      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { crop_id, new_garden_id, new_crop_id } = req.body;

      // Validate required fields
      if (!crop_id) {
        return res.status(400).json({
          success: false,
          error: 'crop_id is required'
        });
      }

      if (!new_garden_id) {
        return res.status(400).json({
          success: false,
          error: 'new_garden_id is required'
        });
      }

      // Begin transaction
      await pool.query('BEGIN');

      try {
        // Fetch the source crop
        const sourceCropQuery = `SELECT * FROM crops WHERE crop_id = $1`;
        const sourceCropResult = await pool.query(sourceCropQuery, [crop_id]);

        if (sourceCropResult.rowCount === 0) {
          await pool.query('ROLLBACK');
          return res.status(404).json({
            success: false,
            error: 'Source crop not found'
          });
        }

        const sourceCrop = sourceCropResult.rows[0];

        // Generate new crop_id if not provided
        const finalNewCropId = new_crop_id || `${crop_id}_copy_${Date.now()}`;

        // Check if new crop_id already exists
        const checkQuery = `SELECT crop_id FROM crops WHERE crop_id = $1`;
        const existingCrop = await pool.query(checkQuery, [finalNewCropId]);
        if (existingCrop.rowCount > 0) {
          await pool.query('ROLLBACK');
          return res.status(400).json({
            success: false,
            error: `Crop with ID "${finalNewCropId}" already exists`
          });
        }

        // Insert new crop with copied data
        const insertCropQuery = `
          INSERT INTO crops (crop_id, name, type, image_url, notes, notifytarget, tileconfig, created_date, edited_date, deleted, garden_id, created_by, cultivation)
          VALUES ($1, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, false, $8, $9, $10::jsonb)
          RETURNING *
        `;
        const newCropResult = await pool.query(insertCropQuery, [
          finalNewCropId,
          sourceCrop.name,
          sourceCrop.type,
          sourceCrop.image_url,
          sourceCrop.notes,
          sourceCrop.notifytarget,
          sourceCrop.tileconfig,
          new_garden_id,
          sourceCrop.created_by || null,
          serializeStoredCultivation(sourceCrop.cultivation)
        ]);

        // Copy all associated cropdata records
        const copyDataQuery = `
          INSERT INTO cropdata (
            crop_id, author, title, isbn, cover_url, notes, status,
            item_library_code, item_barcode, item_call_number,
            item_collection, item_type, item_status,
            catalog_author, catalog_title,
            item_category1, item_category2, item_category3,
            item_category4, item_category5,
            item_created_date, item_last_activity_date,
            item_legacy_total_charges, item_price,
            time_frame, average_annual_turnover
          )
          SELECT 
            $1, author, title, isbn, cover_url, notes, status,
            item_library_code, item_barcode, item_call_number,
            item_collection, item_type, item_status,
            catalog_author, catalog_title,
            item_category1, item_category2, item_category3,
            item_category4, item_category5,
            item_created_date, item_last_activity_date,
            item_legacy_total_charges, item_price,
            time_frame, average_annual_turnover
          FROM cropdata
          WHERE crop_id = $2
        `;
        const copiedDataResult = await pool.query(copyDataQuery, [finalNewCropId, crop_id]);

        // Commit transaction
        await pool.query('COMMIT');

        res.json({
          success: true,
          message: `Crop copied to garden ${new_garden_id} successfully`,
          new_crop_id: finalNewCropId,
          items_copied: copiedDataResult.rowCount,
          data: newCropResult.rows[0]
        });

      } catch (error) {
        // Rollback transaction on error
        await pool.query('ROLLBACK');
        throw error;
      }

    } catch (error) {
      console.error('Error copying crop:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to copy crop',
        message: error.message
      });
    }
  });

  return router;
};
