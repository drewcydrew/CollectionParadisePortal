// Bulk crop transfer endpoint
// POST /  — move or copy an array of crops into a target garden
//
// Body:
//   crop_ids          {string[]}  required — array of crop IDs to transfer (max 100)
//   target_garden_id  {string}    required — destination garden
//   operation         "move" | "copy"  required
//
// Move:
//   - Re-assigns each crop to target_garden_id (no new IDs created)
//   - Bumps edited_date on source garden(s) AND target garden
//   - cropdata rows are untouched (they follow their crop)
//
// Copy:
//   - Creates a new crop row per source crop in the target garden
//   - New crop ID: <original_id>_copy_<8-char hex>
//   - Copies all active (non-deleted) cropdata rows to the new crop ID
//   - Bumps edited_date on target garden only; source garden is unchanged

'use strict';

const crypto = require('crypto');
const { serializeStoredCultivation } = require('../lib/crop-cultivation');

module.exports = function (pool, TABLES, cache) {
  const express = require('express');
  const router = express.Router();

  const MAX_CROPS = 100;

  // ── Helpers ─────────────────────────────────────────────────────────────────

  function generateCopyId(originalId) {
    return `${originalId}_copy_${crypto.randomBytes(4).toString('hex')}`;
  }

  // ── POST / ──────────────────────────────────────────────────────────────────
  router.post('/', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { crop_ids, target_garden_id, operation } = req.body;

      // ── Validation ──────────────────────────────────────────────────────────
      if (!Array.isArray(crop_ids) || crop_ids.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'crop_ids must be a non-empty array'
        });
      }

      if (crop_ids.length > MAX_CROPS) {
        return res.status(400).json({
          success: false,
          error: `Too many crops. Maximum allowed per request is ${MAX_CROPS}, got ${crop_ids.length}`
        });
      }

      if (!target_garden_id) {
        return res.status(400).json({
          success: false,
          error: 'target_garden_id is required'
        });
      }

      if (operation !== 'move' && operation !== 'copy') {
        return res.status(400).json({
          success: false,
          error: 'operation must be "move" or "copy"'
        });
      }

      // Deduplicate crop IDs
      const uniqueCropIds = [...new Set(crop_ids)];

      // ── Transaction ─────────────────────────────────────────────────────────
      await pool.query('BEGIN');

      try {
        if (operation === 'move') {
          const result = await handleMove(pool, uniqueCropIds, target_garden_id);
          await pool.query('COMMIT');
          return res.json({
            success: true,
            operation: 'move',
            target_garden_id,
            crops_processed: result.cropsProcessed,
            crops_not_found: result.cropsNotFound,
            crops: result.crops,
            gardens_touched: result.gardensTouched,
            server_time: new Date().toISOString()
          });
        } else {
          const result = await handleCopy(pool, uniqueCropIds, target_garden_id);
          await pool.query('COMMIT');
          return res.json({
            success: true,
            operation: 'copy',
            target_garden_id,
            crops_processed: result.cropsProcessed,
            crops_not_found: result.cropsNotFound,
            crops: result.crops,
            gardens_touched: result.gardensTouched,
            server_time: new Date().toISOString()
          });
        }
      } catch (txError) {
        await pool.query('ROLLBACK');
        throw txError;
      }

    } catch (error) {
      console.error('Error in crop-transfer POST:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to transfer crops',
        message: error.message
      });
    }
  });

  // ── Move handler ─────────────────────────────────────────────────────────────
  // Runs inside an existing transaction. Reassigns each crop to the target garden.
  async function handleMove(pool, cropIds, targetGardenId) {
    // Fetch source crops to verify existence and collect source garden IDs
    const sourceResult = await pool.query(
      `SELECT crop_id, garden_id FROM crops WHERE crop_id = ANY($1)`,
      [cropIds]
    );

    const foundIds = new Set(sourceResult.rows.map(r => r.crop_id));
    const cropsNotFound = cropIds.filter(id => !foundIds.has(id));

    if (sourceResult.rowCount === 0) {
      return {
        cropsProcessed: 0,
        cropsNotFound,
        crops: [],
        gardensTouched: []
      };
    }

    const foundCropIds = sourceResult.rows.map(r => r.crop_id);

    // Collect distinct affected gardens (source + target)
    const sourceGardenIds = [...new Set(
      sourceResult.rows
        .map(r => r.garden_id)
        .filter(id => id != null && id !== targetGardenId)
    )];
    const allAffectedGardens = [...new Set([...sourceGardenIds, targetGardenId])];

    // Reassign crops to target garden
    await pool.query(
      `UPDATE crops
       SET garden_id = $1, edited_date = NOW()
       WHERE crop_id = ANY($2)`,
      [targetGardenId, foundCropIds]
    );

    // Bump last_edited on all books in the moved crops so other devices pick up
    // the change when delta-syncing cropdata
    await pool.query(
      `UPDATE cropdata
       SET last_edited = NOW()
       WHERE crop_id = ANY($1)`,
      [foundCropIds]
    );

    // Bump edited_date on all affected gardens so other devices sync the change
    await pool.query(
      `UPDATE gardens
       SET edited_date = NOW()
       WHERE garden_id = ANY($1)`,
      [allAffectedGardens]
    );

    const crops = sourceResult.rows.map(r => ({
      source_crop_id: r.crop_id,
      source_garden_id: r.garden_id,
      target_garden_id: targetGardenId
    }));

    return {
      cropsProcessed: foundCropIds.length,
      cropsNotFound,
      crops,
      gardensTouched: allAffectedGardens
    };
  }

  // ── Copy handler ─────────────────────────────────────────────────────────────
  // Runs inside an existing transaction. Creates new crop rows and duplicates their
  // active cropdata into the target garden.
  async function handleCopy(pool, cropIds, targetGardenId) {
    // Fetch full source crop rows
    const sourceResult = await pool.query(
      `SELECT crop_id, name, type, image_url, notes, notifytarget, tileconfig, deleted, garden_id, created_by, cultivation FROM crops WHERE crop_id = ANY($1)`,
      [cropIds]
    );

    const foundIds = new Set(sourceResult.rows.map(r => r.crop_id));
    const cropsNotFound = cropIds.filter(id => !foundIds.has(id));

    if (sourceResult.rowCount === 0) {
      return {
        cropsProcessed: 0,
        cropsNotFound,
        crops: [],
        gardensTouched: [targetGardenId]
      };
    }

    // Generate new crop IDs and check for collisions
    const idMap = new Map(); // oldId -> newId
    for (const row of sourceResult.rows) {
      idMap.set(row.crop_id, generateCopyId(row.crop_id));
    }

    const newIds = [...idMap.values()];
    const collisionResult = await pool.query(
      `SELECT crop_id FROM crops WHERE crop_id = ANY($1)`,
      [newIds]
    );

    if (collisionResult.rowCount > 0) {
      const colliding = collisionResult.rows.map(r => r.crop_id).join(', ');
      throw new Error(`Generated crop ID collision(s): ${colliding}. Please retry.`);
    }

    // Insert new crop rows (one INSERT per crop to get RETURNING data cleanly)
    const cropResults = [];
    for (const sourceCrop of sourceResult.rows) {
      const newCropId = idMap.get(sourceCrop.crop_id);
      const insertResult = await pool.query(
        `INSERT INTO crops (crop_id, name, type, image_url, notes, notifytarget, tileconfig, created_date, edited_date, deleted, garden_id, created_by, cultivation)
         VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW(), false, $8, $9, $10::jsonb)
         RETURNING *`,
        [newCropId, sourceCrop.name, sourceCrop.type, sourceCrop.image_url, sourceCrop.notes, sourceCrop.notifytarget, sourceCrop.tileconfig, targetGardenId, sourceCrop.created_by || null, serializeStoredCultivation(sourceCrop.cultivation)]
      );
      cropResults.push({ sourceCrop, newCrop: insertResult.rows[0] });
    }

    // Copy active cropdata rows for each source crop
    const crops = [];
    for (const { sourceCrop, newCrop } of cropResults) {
      const copyResult = await pool.query(
        `INSERT INTO cropdata (
           crop_id,
           author, title, isbn, cover_url, notes, status,
           item_library_code, item_barcode, item_call_number,
           item_collection, item_type, item_status,
           catalog_author, catalog_title,
           item_category1, item_category2, item_category3,
           item_category4, item_category5,
           item_created_date, item_last_activity_date,
           item_legacy_total_charges, item_price,
           time_frame, average_annual_turnover,
           user_selected, user_status,
           health_reasons,
           title_presence,
           title_checkout_history,
           public_data,
           last_edited, deleted
         )
         SELECT
           $1,
           author, title, isbn, cover_url, notes, status,
           item_library_code, item_barcode, item_call_number,
           item_collection, item_type, item_status,
           catalog_author, catalog_title,
           item_category1, item_category2, item_category3,
           item_category4, item_category5,
           item_created_date, item_last_activity_date,
           item_legacy_total_charges, item_price,
           time_frame, average_annual_turnover,
           user_selected, user_status,
           health_reasons,
           title_presence,
           title_checkout_history,
           public_data,
           NOW(), false
         FROM cropdata
         WHERE crop_id = $2
           AND (deleted = false OR deleted IS NULL)`,
        [newCrop.crop_id, sourceCrop.crop_id]
      );

      crops.push({
        source_crop_id: sourceCrop.crop_id,
        new_crop_id: newCrop.crop_id,
        books_copied: copyResult.rowCount
      });
    }

    // Bump target garden edited_date
    await pool.query(
      `UPDATE gardens SET edited_date = NOW() WHERE garden_id = $1`,
      [targetGardenId]
    );

    return {
      cropsProcessed: cropResults.length,
      cropsNotFound,
      crops,
      gardensTouched: [targetGardenId]
    };
  }

  return router;
};
