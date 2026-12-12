// Combined crop sync endpoint
// GET  /:crop_id?since=<ISO>&includeDeleted=true  — read crop + filtered books
// POST /:crop_id                                  — atomic write: garden (opt) + crop + books (opt)

module.exports = function(pool, TABLES, cache) {
  const express = require('express');
  const { normalizeCultivationInput, resolveCultivationToStore } = require('../lib/crop-cultivation');
  const { normalizeHealthReasons, parseHealthReasons, buildHealthReasonsUpdate } = require('../lib/health-reasons');
  const { normalizeTitlePresence, parseTitlePresence, buildTitlePresenceUpdate } = require('../lib/title-presence');
  const { normalizeTitleCheckoutHistory, parseTitleCheckoutHistory, buildTitleCheckoutHistoryUpdate, buildTitleCheckoutHistoryFillUpdate } = require('../lib/title-checkout-history');
  const { normalizePublicData, parsePublicData, buildPublicDataUpdate, buildPublicDataFillUpdate } = require('../lib/public-data');
  const router = express.Router();
  const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  const MAX_BOOKS_PER_REQUEST = 20000;
  const BOOK_UPSERT_CHUNK_SIZE = 1500;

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
        error: 'crop.created_by must be a Firebase ID, not a legacy UUID'
      };
    }

    return { provided: true, value: normalized };
  }

  // GET /:crop_id
  // Returns the crop record plus all its books.
  // Optional query params:
  //   ?since=<ISO datetime>   — only return books with last_edited strictly after this timestamp
  //   ?includeDeleted=true    — include soft-deleted books (default: excluded)
  router.get('/:crop_id', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { crop_id } = req.params;
      const includeDeleted = req.query.includeDeleted === 'true';
      const sinceTimestamp = req.query.since;

      // Validate the since timestamp if provided
      if (sinceTimestamp && Number.isNaN(Date.parse(sinceTimestamp))) {
        return res.status(400).json({
          success: false,
          error: 'since must be a valid ISO datetime string'
        });
      }

      // Build the cropdata WHERE conditions
      const bookParams = [crop_id];
      const bookConditions = ['crop_id = $1'];

      if (!includeDeleted) {
        bookConditions.push('deleted = false');
      }

      if (sinceTimestamp) {
        bookParams.push(sinceTimestamp);
        bookConditions.push(`last_edited > $${bookParams.length}`);
      }

      const bookWhereClause = 'WHERE ' + bookConditions.join(' AND ');

      // Run crop and books queries in parallel
      const [cropResult, booksResult] = await Promise.all([
        pool.query(
          `SELECT crop_id, name, type, created_date, edited_date, image_url, notes,           notifytarget, tileconfig, cultivation, deleted, garden_id, created_by
           FROM crops
           WHERE crop_id = $1`,
          [crop_id]
        ),
        pool.query(
          `SELECT
             crop_id,
             author,
             title,
             isbn,
             cover_url,
             notes,
             status,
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
             item_category3,
             item_category4,
             item_category5,
             item_created_date,
             item_last_activity_date,
             item_legacy_total_charges,
             item_price,
             time_frame,
             average_annual_turnover,
             health_reasons,
             title_presence,
             title_checkout_history,
             public_data,
             last_edited,
             user_selected,
             user_status,
             deleted
           FROM cropdata
           ${bookWhereClause}
           ORDER BY last_edited DESC NULLS LAST`,
          bookParams
        )
      ]);

      if (cropResult.rowCount === 0) {
        return res.status(404).json({
          success: false,
          error: 'Crop not found'
        });
      }

      res.json({
        success: true,
        crop: cropResult.rows[0],
        books: booksResult.rows.map(row => ({ ...row, health_reasons: parseHealthReasons(row.health_reasons), title_presence: parseTitlePresence(row.title_presence), title_checkout_history: parseTitleCheckoutHistory(row.title_checkout_history), public_data: parsePublicData(row.public_data) })),
        books_count: booksResult.rowCount,
        since: sinceTimestamp || null,
        server_time: new Date().toISOString()
      });

    } catch (error) {
      console.error('Error in crop-sync:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to fetch crop sync data',
        message: error.message
      });
    }
  });

  // POST /:crop_id
  // Atomically upserts garden (optional), crop metadata, and books (optional) in one transaction.
  //
  // Body:
  //   garden      {object}  optional — omit or null to skip garden upsert
  //     .garden_id   string  required if garden is provided
  //     .name        string
  //     .created_date ISO string
  //     .edited_date  ISO string
  //     .deleted      boolean
  //
  //   crop        {object}  required — crop metadata (crop_id comes from the URL)
  //     .cultivation (optional JSON object with an object "query"; absent/null leaves the stored value; only written when edited_date >= stored)
  //     .name, .type, .image_url, .created_date, .edited_date, .deleted, .garden_id, .created_by (Firebase ID, optional, immutable once set)
  //
  //   books       {array}   optional — cropdata items; item_barcode required per item
  //
  //   sync_mode   "full" (default) | "delta"
  //     full  — books NOT in the payload are soft-deleted (orphan removal)
  //     delta — orphan rows are left untouched
  router.post('/:crop_id', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { crop_id } = req.params;
      const { garden, crop, books, sync_mode } = req.body;

      // ── Validation ────────────────────────────────────────────────────────
      if (!crop) {
        return res.status(400).json({ success: false, error: 'crop object is required' });
      }

      const validSyncModes = ['full', 'delta'];
      const effectiveSyncMode = sync_mode || 'full';
      if (!validSyncModes.includes(effectiveSyncMode)) {
        return res.status(400).json({
          success: false,
          error: `Invalid sync_mode. Must be one of: ${validSyncModes.join(', ')}`
        });
      }

      if (garden) {
        if (!garden.garden_id) {
          return res.status(400).json({ success: false, error: 'garden.garden_id is required when garden is provided' });
        }
        if (garden.created_date && Number.isNaN(Date.parse(garden.created_date))) {
          return res.status(400).json({ success: false, error: 'garden.created_date must be a valid ISO datetime' });
        }
        if (garden.edited_date && Number.isNaN(Date.parse(garden.edited_date))) {
          return res.status(400).json({ success: false, error: 'garden.edited_date must be a valid ISO datetime' });
        }
      }

      if (crop.created_date && Number.isNaN(Date.parse(crop.created_date))) {
        return res.status(400).json({ success: false, error: 'crop.created_date must be a valid ISO datetime' });
      }
      if (crop.edited_date && Number.isNaN(Date.parse(crop.edited_date))) {
        return res.status(400).json({ success: false, error: 'crop.edited_date must be a valid ISO datetime' });
      }
      const normalizedCreatedBy = normalizeCreatedByFirebaseId(crop.created_by);
      if (normalizedCreatedBy.error) {
        return res.status(400).json({ success: false, error: normalizedCreatedBy.error });
      }

      const normalizedTileconfig = normalizeJsonTextInput(crop.tileconfig, 'crop.tileconfig');
      if (normalizedTileconfig.error) {
        return res.status(400).json({ success: false, error: normalizedTileconfig.error });
      }

      const normalizedCultivation = normalizeCultivationInput(crop.cultivation, 'crop.cultivation');
      if (normalizedCultivation.error) {
        return res.status(400).json({ success: false, error: normalizedCultivation.error });
      }

      const hasBooks = Array.isArray(books) && books.length > 0;
      if (hasBooks) {
        if (books.length > MAX_BOOKS_PER_REQUEST) {
          return res.status(400).json({
            success: false,
            error: `books batch size exceeds maximum of ${MAX_BOOKS_PER_REQUEST}. Current: ${books.length}`,
            max_batch_size: MAX_BOOKS_PER_REQUEST
          });
        }
        const invalidBooks = books.filter(b => !b.item_barcode);
        if (invalidBooks.length > 0) {
          return res.status(400).json({
            success: false,
            error: `${invalidBooks.length} book(s) missing required item_barcode field`
          });
        }
        for (const book of books) {
          const normalizedHealthReasons = normalizeHealthReasons(book.health_reasons, `book ${book.item_barcode}.health_reasons`);
          if (normalizedHealthReasons.error) {
            return res.status(400).json({ success: false, error: normalizedHealthReasons.error });
          }
          const normalizedTitlePresence = normalizeTitlePresence(book.title_presence, `book ${book.item_barcode}.title_presence`);
          if (normalizedTitlePresence.error) {
            return res.status(400).json({ success: false, error: normalizedTitlePresence.error });
          }
          const normalizedTitleCheckoutHistory = normalizeTitleCheckoutHistory(book.title_checkout_history, `book ${book.item_barcode}.title_checkout_history`);
          if (normalizedTitleCheckoutHistory.error) {
            return res.status(400).json({ success: false, error: normalizedTitleCheckoutHistory.error });
          }
          const normalizedPublicData = normalizePublicData(book.public_data, `book ${book.item_barcode}.public_data`);
          if (normalizedPublicData.error) {
            return res.status(400).json({ success: false, error: normalizedPublicData.error });
          }
        }
      }

      // ── Transaction ───────────────────────────────────────────────────────
      // Run the whole transaction on ONE pooled connection. Issuing BEGIN /
      // COMMIT through pool.query() can put each statement on a different
      // connection, so the writes were not actually atomic and ROLLBACK could
      // not undo them.
      const client = await pool.connect();

      try {
        await client.query('BEGIN');
        // ── 1. Garden (optional) ────────────────────────────────────────────
        let gardenOpResult = null;
        if (garden) {
          const existingGarden = await client.query(
            'SELECT garden_id, name, created_date FROM gardens WHERE garden_id = $1',
            [garden.garden_id]
          );
          const isGardenUpdate = existingGarden.rowCount > 0;
          const eg = isGardenUpdate ? existingGarden.rows[0] : null;

          const gardenName = garden.name ?? (eg ? eg.name : null);
          const gardenCreatedDate = garden.created_date
            ? new Date(garden.created_date)
            : eg ? eg.created_date : new Date();
          const gardenEditedDate = garden.edited_date ? new Date(garden.edited_date) : new Date();
          const gardenDeleted = garden.deleted === true || garden.deleted === 'true' || false;

          const gardenUpsertResult = await client.query(
            `INSERT INTO gardens (garden_id, name, created_date, edited_date, deleted)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (garden_id)
             DO UPDATE SET
               name = EXCLUDED.name,
               edited_date = GREATEST(EXCLUDED.edited_date, gardens.edited_date),
               deleted = EXCLUDED.deleted
             RETURNING *`,
            [garden.garden_id, gardenName, gardenCreatedDate, gardenEditedDate, gardenDeleted]
          );
          gardenOpResult = {
            operation: isGardenUpdate ? 'update' : 'insert',
            data: gardenUpsertResult.rows[0]
          };
        }

        // ── 2. Crop metadata ────────────────────────────────────────────────
        const existingCrop = await client.query('SELECT * FROM crops WHERE crop_id = $1', [crop_id]);
        const isCropUpdate = existingCrop.rowCount > 0;
        const ec = isCropUpdate ? existingCrop.rows[0] : null;

        const cropName       = crop.name       ?? (ec ? ec.name       : null);
        const cropType       = crop.type       ?? (ec ? ec.type       : null);
        const cropImageUrl   = crop.image_url  ?? (ec ? ec.image_url  : null);
        const cropNotes      = crop.notes      ?? (ec ? ec.notes      : null);
        const cropNotifyTarget = crop.notifytarget === undefined ? (ec ? ec.notifytarget : null) : crop.notifytarget;
        const cropTileConfig = normalizedTileconfig.provided
          ? normalizedTileconfig.value
          : (ec ? ec.tileconfig : null);
        const cropCultivation = resolveCultivationToStore(normalizedCultivation, ec, crop.edited_date);
        const cropGardenId   = crop.garden_id  ?? (ec ? ec.garden_id  : null);
        const cropDeleted    = crop.deleted    ?? (ec ? ec.deleted    : false);
        const cropCreatedBy  = normalizedCreatedBy.provided
          ? normalizedCreatedBy.value
          : (ec ? ec.created_by : null);
        const cropCreatedDate = crop.created_date
          ? new Date(crop.created_date)
          : ec ? ec.created_date : new Date();
        const cropEditedDate = crop.edited_date ? new Date(crop.edited_date) : null;

        const cropUpsertResult = await client.query(
          `INSERT INTO crops (crop_id, name, type, image_url, notes, notifytarget,           tileconfig, created_date, edited_date, deleted, garden_id, created_by, cultivation)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)
           ON CONFLICT (crop_id)
           DO UPDATE SET
             name       = EXCLUDED.name,
             type       = EXCLUDED.type,
             image_url  = EXCLUDED.image_url,
             notes      = EXCLUDED.notes,
             notifytarget = EXCLUDED.notifytarget,
             tileconfig = EXCLUDED.tileconfig,
             edited_date = COALESCE(EXCLUDED.edited_date, crops.edited_date),
             deleted    = EXCLUDED.deleted,
             garden_id  = EXCLUDED.garden_id,
             created_by = COALESCE(crops.created_by, EXCLUDED.created_by),
             cultivation = EXCLUDED.cultivation
           RETURNING *`,
          [crop_id, cropName, cropType, cropImageUrl, cropNotes, cropNotifyTarget, cropTileConfig, cropCreatedDate, cropEditedDate, cropDeleted, cropGardenId, cropCreatedBy, cropCultivation]
        );

        // ── 3. Books (optional) ─────────────────────────────────────────────
        let booksInserted = 0;
        let booksUpdated  = 0;
        let booksDeleted  = 0;
        let booksSkipped  = 0;

        if (hasBooks) {
          const itemBarcodes = books.map(b => b.item_barcode);

          // Strategic merge: fetch existing last_edited for all submitted barcodes
          const existingItemsResult = await client.query(
            `SELECT item_barcode, last_edited FROM cropdata WHERE crop_id = $1 AND item_barcode = ANY($2)`,
            [crop_id, itemBarcodes]
          );
          const existingItems = new Map(existingItemsResult.rows.map(r => [r.item_barcode, r.last_edited]));

          const booksToUpsert = [];
          const booksToFill = [];
          const booksToFillPublicData = [];

          books.forEach((book) => {
            const existingLastEdited = existingItems.get(book.item_barcode);
            const incomingLastEdited = book.last_edited ? new Date(book.last_edited) : null;
            const titleCheckoutHistory = normalizeTitleCheckoutHistory(book.title_checkout_history);
            const publicData = normalizePublicData(book.public_data);

            // Skip if existing record is strictly newer or equal (when a timestamp is provided)
            if (existingLastEdited && incomingLastEdited && incomingLastEdited <= existingLastEdited) {
              booksSkipped++;
              // Skipped books may still fill empty title_checkout_history / public_data (see fill UPDATEs below).
              if (titleCheckoutHistory.provided) {
                booksToFill.push({ crop_id, item_barcode: book.item_barcode, value: titleCheckoutHistory.value });
              }
              if (publicData.provided) {
                booksToFillPublicData.push({ crop_id, item_barcode: book.item_barcode, value: publicData.value });
              }
              return;
            }

            booksToUpsert.push({
              ...book,
              incomingLastEdited,
              healthReasons: normalizeHealthReasons(book.health_reasons),
              titlePresence: normalizeTitlePresence(book.title_presence),
              titleCheckoutHistory,
              publicData
            });
          });

          if (booksToUpsert.length > 0) {
            let totalUpsertedRows = 0;
            const bookChunks = chunkArray(booksToUpsert, BOOK_UPSERT_CHUNK_SIZE);

            for (const bookChunk of bookChunks) {
              const allValues = [];
              const valuePlaceholders = [];
              let paramIndex = 1;

              for (const book of bookChunk) {
                allValues.push(
                  crop_id,                                                    // 1
                  book.author               || null,                          // 2
                  book.title                || null,                          // 3
                  book.isbn                 || null,                          // 4
                  book.cover_url            || null,                          // 5
                  book.notes                || null,                          // 6
                  book.status               || null,                          // 7
                  book.item_library_code    || null,                          // 8
                  book.item_barcode         || null,                          // 9
                  book.item_call_number     || null,                          // 10
                  book.item_collection      || null,                          // 11
                  book.item_type            || null,                          // 12
                  book.item_status          || null,                          // 13
                  book.catalog_author       || null,                          // 14
                  book.catalog_title        || null,                          // 15
                  book.item_category1       || null,                          // 16
                  book.item_category2       || null,                          // 17
                  book.item_category3       || null,                          // 18
                  book.item_category4       || null,                          // 19
                  book.item_category5       || null,                          // 20
                  book.item_created_date    || null,                          // 21
                  book.item_last_activity_date || null,                       // 22
                  book.item_legacy_total_charges || null,                     // 23
                  book.item_price           || null,                          // 24
                  book.time_frame           || null,                          // 25
                  book.average_annual_turnover || null,                       // 26
                  book.incomingLastEdited,                                    // 27
                  book.user_selected !== undefined ? book.user_selected : null, // 28
                  book.user_status          || null,                          // 29
                  book.deleted !== undefined ? book.deleted : false           // 30
                );

                const placeholders = Array.from({ length: 30 }, (_, i) => `$${paramIndex + i}`).join(', ');
                valuePlaceholders.push(`(${placeholders})`);
                paramIndex += 30;
              }

              const booksUpsertResult = await client.query(
                `INSERT INTO cropdata (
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
                   deleted = EXCLUDED.deleted`,
                allValues
              );
              totalUpsertedRows += booksUpsertResult.rowCount;

              // Only winning books reach this point, so health_reasons follows the last_edited rule.
              // Omitted (provided: false) leaves the stored value untouched.
              const healthReasonsUpdate = buildHealthReasonsUpdate(
                bookChunk
                  .filter(b => b.healthReasons.provided)
                  .map(b => ({ crop_id, item_barcode: b.item_barcode, value: b.healthReasons.value }))
              );
              if (healthReasonsUpdate) {
                await client.query(healthReasonsUpdate.text, healthReasonsUpdate.params);
              }

              // Same last_edited rule as health_reasons; omitted or null leaves the stored value untouched.
              const titlePresenceUpdate = buildTitlePresenceUpdate(
                bookChunk
                  .filter(b => b.titlePresence.provided)
                  .map(b => ({ crop_id, item_barcode: b.item_barcode, value: b.titlePresence.value }))
              );
              if (titlePresenceUpdate) {
                await client.query(titlePresenceUpdate.text, titlePresenceUpdate.params);
              }

              // Same last_edited rule as title_presence; omitted or null leaves the stored value untouched.
              const titleCheckoutHistoryUpdate = buildTitleCheckoutHistoryUpdate(
                bookChunk
                  .filter(b => b.titleCheckoutHistory.provided)
                  .map(b => ({ crop_id, item_barcode: b.item_barcode, value: b.titleCheckoutHistory.value }))
              );
              if (titleCheckoutHistoryUpdate) {
                await client.query(titleCheckoutHistoryUpdate.text, titleCheckoutHistoryUpdate.params);
              }

              // Same last_edited rule as title_checkout_history; omitted or null leaves the stored value untouched.
              const publicDataUpdate = buildPublicDataUpdate(
                bookChunk
                  .filter(b => b.publicData.provided)
                  .map(b => ({ crop_id, item_barcode: b.item_barcode, value: b.publicData.value }))
              );
              if (publicDataUpdate) {
                await client.query(publicDataUpdate.text, publicDataUpdate.params);
              }
            }

            booksUpdated  = booksToUpsert.filter(b => existingItems.has(b.item_barcode)).length;
            booksInserted = totalUpsertedRows - booksUpdated;
          }

          // Books that lost the last_edited check only fill an empty stored title_checkout_history.
          for (const fillChunk of chunkArray(booksToFill, BOOK_UPSERT_CHUNK_SIZE)) {
            const fillUpdate = buildTitleCheckoutHistoryFillUpdate(fillChunk);
            if (fillUpdate) await client.query(fillUpdate.text, fillUpdate.params);
          }

          // Books that lost the last_edited check only fill an empty stored public_data.
          for (const fillChunk of chunkArray(booksToFillPublicData, BOOK_UPSERT_CHUNK_SIZE)) {
            const fillUpdate = buildPublicDataFillUpdate(fillChunk);
            if (fillUpdate) await client.query(fillUpdate.text, fillUpdate.params);
          }

          // full mode: soft-delete books that exist in the DB but were not in this payload
          if (effectiveSyncMode === 'full') {
            const orphanResult = await client.query(
              `UPDATE cropdata
               SET deleted = true, last_edited = CURRENT_TIMESTAMP
               WHERE crop_id = $1
                 AND item_barcode NOT IN (SELECT unnest($2::text[]))
                 AND deleted = false`,
              [crop_id, itemBarcodes]
            );
            booksDeleted = orphanResult.rowCount;
          }
        }

        await client.query('COMMIT');

        res.json({
          success: true,
          sync_mode: effectiveSyncMode,
          garden: gardenOpResult,
          crop: {
            operation: isCropUpdate ? 'update' : 'insert',
            data: cropUpsertResult.rows[0]
          },
          books: {
            inserted: booksInserted,
            updated:  booksUpdated,
            deleted:  booksDeleted,
            skipped:  booksSkipped
          },
          server_time: new Date().toISOString()
        });

      } catch (txError) {
        await client.query('ROLLBACK').catch((rollbackError) =>
          console.error('crop-sync ROLLBACK failed:', rollbackError)
        );
        throw txError;
      } finally {
        client.release();
      }

    } catch (error) {
      console.error('Error in crop-sync POST:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to sync crop data',
        message: error.message
      });
    }
  });

  return router;
};
