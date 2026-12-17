// Combined garden sync endpoint
// GET  /:garden_id?since=<ISO>&includeDeleted=true  — read garden + all crops + nested books + cultivations + tile templates
// POST /:garden_id                                  — atomic write: garden (opt) + crops (opt) + their books + cultivations (opt) + tile templates (opt)

module.exports = function(pool, TABLES, cache) {
  const express = require('express');
  const { normalizeCultivationInput, resolveCultivationToStore } = require('../lib/crop-cultivation');
  const { normalizeHealthReasons, parseHealthReasons, buildHealthReasonsUpdate } = require('../lib/health-reasons');
  const { normalizeTitlePresence, parseTitlePresence, buildTitlePresenceUpdate } = require('../lib/title-presence');
  const { normalizeTitleCheckoutHistory, parseTitleCheckoutHistory, buildTitleCheckoutHistoryUpdate, buildTitleCheckoutHistoryFillUpdate } = require('../lib/title-checkout-history');
  const { normalizePublicData, parsePublicData, buildPublicDataUpdate, buildPublicDataFillUpdate } = require('../lib/public-data');
  const router = express.Router();

  const MAX_TOTAL_BOOKS = 20000;
  const MAX_TOTAL_CROPS = 5000;
  const MAX_TOTAL_CULTIVATIONS = 10000;
  const MAX_TOTAL_TILE_TEMPLATES = 10000;

  const CROP_UPSERT_CHUNK_SIZE = 2000;
  const BOOK_UPSERT_CHUNK_SIZE = 1500;
  const CULTIVATION_UPSERT_CHUNK_SIZE = 2000;
  const TILE_TEMPLATE_UPSERT_CHUNK_SIZE = 4000;
  const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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

  function normalizeOwnerId(value) {
    if (value === undefined || value === null) {
      return null;
    }

    const normalized = String(value).trim();
    return normalized.length > 0 ? normalized : null;
  }

  function normalizeCropCreatedByFirebaseId(value) {
    const normalized = normalizeOwnerId(value);
    if (!normalized) {
      return { value: null };
    }

    if (UUID_REGEX.test(normalized)) {
      return {
        error: 'crop.created_by must be a Firebase ID, not a legacy UUID'
      };
    }

    return { value: normalized };
  }

  function findOverlongCropdataFields(book, cropId) {
    const columnLimits = {
      //author: 255,
      title: Number.POSITIVE_INFINITY,
      isbn: 255,
      cover_url: Number.POSITIVE_INFINITY,
      notes: Number.POSITIVE_INFINITY,
      status: 50,
      item_library_code: 50,
      item_barcode: 50,
      item_call_number: 50,
      item_collection: 50,
      item_type: 50,
      item_status: 50,
      //catalog_author: 255,
      catalog_title: Number.POSITIVE_INFINITY,
      item_category1: 50,
      item_category2: 50,
      item_category3: 250,
      item_category4: 50,
      item_category5: 250,
      user_status: 20
    };

    const overlong = [];

    for (const [field, limit] of Object.entries(columnLimits)) {
      const value = book[field];
      if (typeof value !== 'string') continue;
      if (value.length > limit) {
        overlong.push({ field, length: value.length, limit, value: value.slice(0, 120) });
      }
    }

    return overlong;
  }

  // GET /:garden_id
  // Returns the garden record, all its crops, each crop's books nested inside, all cultivations, and all tile templates.
  // Optional query params:
  //   ?since=<ISO datetime>   — filter crops by edited_date > since, books by last_edited > since,
  //                             cultivations by COALESCE(edited_date, created_date) > since,
  //                             and tile templates by COALESCE(edited_date, created_date) > since
  //   ?includeDeleted=true    — include soft-deleted crops, books, cultivations, and tile templates (default: excluded)
  router.get('/:garden_id', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { garden_id } = req.params;
      const includeDeleted = req.query.includeDeleted === 'true';
      const sinceTimestamp = req.query.since;

      if (sinceTimestamp && Number.isNaN(Date.parse(sinceTimestamp))) {
        return res.status(400).json({
          success: false,
          error: 'since must be a valid ISO datetime string'
        });
      }

      // ── Build dynamic WHERE clauses ────────────────────────────────────────

      // Crops
      const cropParams = [garden_id]; // $1 always = garden_id
      const cropConditions = ['c.garden_id = $1'];
      if (!includeDeleted) cropConditions.push('(c.deleted = false OR c.deleted IS NULL)');
      if (sinceTimestamp) {
        cropParams.push(sinceTimestamp);
        cropConditions.push(`c.edited_date > $${cropParams.length}`);
      }
      const cropWhere = 'WHERE ' + cropConditions.join(' AND ');

      // Books — uses a subquery to avoid a waterfall (no need to wait for crop IDs first)
      const bookParams = [garden_id]; // $1 always = garden_id
      const bookConditions = [
        `cd.crop_id IN (SELECT crop_id FROM crops WHERE garden_id = $1${includeDeleted ? '' : ' AND (deleted = false OR deleted IS NULL)'})`
      ];
      if (!includeDeleted) bookConditions.push('(cd.deleted = false OR cd.deleted IS NULL)');
      if (sinceTimestamp) {
        bookParams.push(sinceTimestamp);
        bookConditions.push(`cd.last_edited > $${bookParams.length}`);
      }
      const bookWhere = 'WHERE ' + bookConditions.join(' AND ');

      // Cultivations
      const cultivationParams = [garden_id]; // $1 always = garden_id
      const cultivationConditions = ['sc.garden_id = $1'];
      if (!includeDeleted) cultivationConditions.push('(sc.deleted = false OR sc.deleted IS NULL)');
      if (sinceTimestamp) {
        cultivationParams.push(sinceTimestamp);
        cultivationConditions.push(`COALESCE(sc.edited_date, sc.created_date) > $${cultivationParams.length}`);
      }
      const cultivationWhere = 'WHERE ' + cultivationConditions.join(' AND ');

      // Tile templates
      const tileTemplateParams = [garden_id]; // $1 always = garden_id
      const tileTemplateConditions = ['tt.garden_id = $1'];
      if (!includeDeleted) tileTemplateConditions.push('(tt.deleted = false OR tt.deleted IS NULL)');
      if (sinceTimestamp) {
        tileTemplateParams.push(sinceTimestamp);
        tileTemplateConditions.push(`COALESCE(tt.edited_date, tt.created_date) > $${tileTemplateParams.length}`);
      }
      const tileTemplateWhere = 'WHERE ' + tileTemplateConditions.join(' AND ');

      // ── Run all five queries in parallel ───────────────────────────────────
      const [gardenResult, cropsResult, booksResult, cultivationsResult, tileTemplatesResult] = await Promise.all([
        pool.query(
          `SELECT g.garden_id, g.name, g.created_date, g.edited_date, g.deleted, g.private, g.created_by, g.created_by_firebase_id,
                  u.display_name AS created_by_display_name
           FROM gardens g
           LEFT JOIN users u ON u.firebase_id = g.created_by_firebase_id
           WHERE garden_id = $1`,
          [garden_id]
        ),
        pool.query(
          `SELECT
             c.crop_id,
             c.name,
             c.type,
             c.created_date,
             c.edited_date,
             c.image_url,
             c.notes,
             c.notifytarget,
             c.tileconfig,
             c.cultivation,
             c.deleted,
             c.garden_id,
             c.created_by,
             u.display_name AS created_by_display_name
           FROM crops c
           LEFT JOIN users u ON u.firebase_id = c.created_by
           ${cropWhere}
           ORDER BY c.edited_date DESC NULLS LAST`,
          cropParams
        ),
        pool.query(
          `SELECT
             cd.crop_id,
             cd.author,
             cd.title,
             cd.isbn,
             cd.cover_url,
             cd.notes,
             cd.status,
             cd.item_library_code,
             cd.item_barcode,
             cd.item_call_number,
             cd.item_collection,
             cd.item_type,
             cd.item_status,
             cd.catalog_author,
             cd.catalog_title,
             cd.item_category1,
             cd.item_category2,
             cd.item_category3,
             cd.item_category4,
             cd.item_category5,
             cd.item_created_date,
             cd.item_last_activity_date,
             cd.item_legacy_total_charges,
             cd.item_price,
             cd.time_frame,
             cd.average_annual_turnover,
             cd.health_reasons,
             cd.title_presence,
             cd.title_checkout_history,
             cd.public_data,
             cd.last_edited,
             cd.user_selected,
             cd.user_status,
             cd.deleted
           FROM cropdata cd
           ${bookWhere}
           ORDER BY cd.last_edited DESC NULLS LAST`,
          bookParams
        ),
        pool.query(
          `SELECT
             sc.cultivation_id,
             sc.garden_id,
             sc.name,
             sc.mode,
             sc.library_code,
             sc.collection_code,
             sc.bisac_code,
             sc.author,
             sc.title,
             sc.subject,
             sc.filter_params,
             sc.created_date,
             sc.edited_date,
             sc.deleted
           FROM saved_cultivations sc
           ${cultivationWhere}
           ORDER BY sc.edited_date DESC NULLS LAST`,
          cultivationParams
        ),
        pool.query(
          `SELECT
             tt.tile_id,
             tt.garden_id,
             tt.name,
             tt.settings,
             tt.created_date,
             tt.edited_date,
             tt.deleted
           FROM tile_templates tt
           ${tileTemplateWhere}
           ORDER BY tt.edited_date DESC NULLS LAST`,
          tileTemplateParams
        )
      ]);

      if (gardenResult.rowCount === 0) {
        return res.status(404).json({
          success: false,
          error: 'Garden not found'
        });
      }

      // Group books by crop_id for fast nesting
      const booksByCrop = new Map();
      for (const book of booksResult.rows) {
        if (!booksByCrop.has(book.crop_id)) booksByCrop.set(book.crop_id, []);
        booksByCrop.get(book.crop_id).push({ ...book, health_reasons: parseHealthReasons(book.health_reasons), title_presence: parseTitlePresence(book.title_presence), title_checkout_history: parseTitleCheckoutHistory(book.title_checkout_history), public_data: parsePublicData(book.public_data) });
      }

      // Nest books inside each crop
      const cropsWithBooks = cropsResult.rows.map(crop => ({
        ...crop,
        books: booksByCrop.get(crop.crop_id) || []
      }));

      res.json({
        success: true,
        garden: gardenResult.rows[0],
        crops: cropsWithBooks,
        crops_count: cropsResult.rowCount,
        cultivations: cultivationsResult.rows,
        cultivations_count: cultivationsResult.rowCount,
        tile_templates: tileTemplatesResult.rows,
        tile_templates_count: tileTemplatesResult.rowCount,
        since: sinceTimestamp || null,
        server_time: new Date().toISOString()
      });

    } catch (error) {
      console.error('Error in garden-sync GET:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to fetch garden sync data',
        message: error.message
      });
    }
  });

  // POST /:garden_id
  // Atomically upserts garden (optional), multiple crops, their nested books, and cultivations
  // in one transaction. Both `crops` and `cultivations` are optional (an empty garden sync is valid).
  //
  // Body:
  //   garden       {object}  optional — omit or null to auto-create if the garden doesn't exist
  //     .garden_id   string  required if garden is provided
  //     .name, .created_date, .edited_date, .deleted,
  //     .created_by (legacy UUID, optional), .created_by_firebase_id (preferred)
  //
  //   crops        {array}   optional — array of crop objects; crop_id required per crop
  //     Each crop: .crop_id, .name, .type, .image_url, .created_date, .edited_date, .deleted, .garden_id,
  //                .created_by (Firebase ID, optional, immutable once set)
  //                .books  {array}  optional — cropdata items; item_barcode required per book
  //
  //   cultivations {array}   optional — array of cultivation objects; cultivation_id required per item
  //     Each cultivation: .cultivation_id, .garden_id, .name, .mode, .library_code, .collection_code,
  //                       .bisac_code, .author, .title, .subject, .filter_params,
  //                       .created_date, .edited_date, .deleted
  //
  //   tile_templates {array}  optional — array of tile template objects; tile_id required per item
  //     Each template: .tile_id, .garden_id, .name, .settings (JSON), .created_date, .edited_date, .deleted
  //
  //   sync_mode    "full" (default) | "delta"
  //     full  — books NOT in the payload are soft-deleted (per crop);
  //             cultivations and tile templates for this garden NOT in the payload are soft-deleted
  //     delta — orphan rows are left untouched
  router.post('/:garden_id', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { garden_id } = req.params;
      const { garden, crops = [], cultivations = [], tile_templates = [], sync_mode } = req.body;

      // ── Validation ───────────────────────────────────────────────────
      const hasCrops = crops.length > 0;
      const hasCultivations = cultivations.length > 0;
      const hasTileTemplates = tile_templates.length > 0;

      if (crops.length > MAX_TOTAL_CROPS) {
        return res.status(400).json({
          success: false,
          error: `Total crops exceeds maximum of ${MAX_TOTAL_CROPS}. Current: ${crops.length}`,
          max_total_crops: MAX_TOTAL_CROPS
        });
      }

      if (cultivations.length > MAX_TOTAL_CULTIVATIONS) {
        return res.status(400).json({
          success: false,
          error: `Total cultivations exceeds maximum of ${MAX_TOTAL_CULTIVATIONS}. Current: ${cultivations.length}`,
          max_total_cultivations: MAX_TOTAL_CULTIVATIONS
        });
      }

      if (tile_templates.length > MAX_TOTAL_TILE_TEMPLATES) {
        return res.status(400).json({
          success: false,
          error: `Total tile templates exceeds maximum of ${MAX_TOTAL_TILE_TEMPLATES}. Current: ${tile_templates.length}`,
          max_total_tile_templates: MAX_TOTAL_TILE_TEMPLATES
        });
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
        const normalizedLegacyGardenOwner = normalizeOwnerId(garden.created_by);
        const normalizedFirebaseGardenOwner = normalizeOwnerId(garden.created_by_firebase_id);
        garden.__normalized_created_by = normalizedLegacyGardenOwner && UUID_REGEX.test(normalizedLegacyGardenOwner)
          ? normalizedLegacyGardenOwner
          : null;
        garden.__normalized_created_by_firebase_id = normalizedFirebaseGardenOwner
          || (normalizedLegacyGardenOwner && !UUID_REGEX.test(normalizedLegacyGardenOwner) ? normalizedLegacyGardenOwner : null);
      }

      // Validate each crop
      if (hasCrops) {
        for (let i = 0; i < crops.length; i++) {
          const crop = crops[i];
          if (!crop.crop_id) {
            return res.status(400).json({ success: false, error: `crops[${i}].crop_id is required` });
          }
          if (crop.created_date && Number.isNaN(Date.parse(crop.created_date))) {
            return res.status(400).json({ success: false, error: `crops[${i}].created_date must be a valid ISO datetime` });
          }
          if (crop.edited_date && Number.isNaN(Date.parse(crop.edited_date))) {
            return res.status(400).json({ success: false, error: `crops[${i}].edited_date must be a valid ISO datetime` });
          }
          const normalizedCropCreatedBy = normalizeCropCreatedByFirebaseId(crop.created_by);
          if (normalizedCropCreatedBy.error) {
            return res.status(400).json({ success: false, error: `crops[${i}].${normalizedCropCreatedBy.error}` });
          }
          crop.__normalized_created_by = normalizedCropCreatedBy.value;
          const normalizedTileconfig = normalizeJsonTextInput(crop.tileconfig, `crops[${i}].tileconfig`);
          if (normalizedTileconfig.error) {
            return res.status(400).json({ success: false, error: normalizedTileconfig.error });
          }
          if (normalizedTileconfig.provided) {
            crop.__normalized_tileconfig = normalizedTileconfig.value;
          }
          const normalizedCultivation = normalizeCultivationInput(crop.cultivation, `crops[${i}].cultivation`);
          if (normalizedCultivation.error) {
            return res.status(400).json({ success: false, error: normalizedCultivation.error });
          }
          crop.__normalized_cultivation = normalizedCultivation;
          if (Array.isArray(crop.books)) {
            const missingBarcodes = crop.books.filter(b => !b.item_barcode);
            if (missingBarcodes.length > 0) {
              return res.status(400).json({
                success: false,
                error: `crops[${i}] has ${missingBarcodes.length} book(s) missing required item_barcode field`
              });
            }
          }
        }
      }

      // Total book count guard (prevent PostgreSQL parameter overflow)
      const totalBooks = hasCrops
        ? crops.reduce((sum, c) => sum + (Array.isArray(c.books) ? c.books.length : 0), 0)
        : 0;
      if (totalBooks > MAX_TOTAL_BOOKS) {
        return res.status(400).json({
          success: false,
          error: `Total books across all crops exceeds maximum of ${MAX_TOTAL_BOOKS}. Current: ${totalBooks}`,
          max_total_books: MAX_TOTAL_BOOKS
        });
      }

      // Validate each cultivation
      const CLOCK_SKEW_MS = 5 * 60 * 1000;
      const validCultivationModes = ['weeding', 'find', 'transfer'];
      if (hasCultivations) {
        for (let i = 0; i < cultivations.length; i++) {
          const cv = cultivations[i];
          if (!cv.cultivation_id) {
            return res.status(400).json({ success: false, error: `cultivations[${i}].cultivation_id is required` });
          }
          if (cv.created_date && Number.isNaN(Date.parse(cv.created_date))) {
            return res.status(400).json({ success: false, error: `cultivations[${i}].created_date must be a valid ISO datetime` });
          }
          if (cv.edited_date && Number.isNaN(Date.parse(cv.edited_date))) {
            return res.status(400).json({ success: false, error: `cultivations[${i}].edited_date must be a valid ISO datetime` });
          }
          if (cv.edited_date && new Date(cv.edited_date).getTime() > Date.now() + CLOCK_SKEW_MS) {
            return res.status(400).json({ success: false, error: `cultivations[${i}].edited_date is more than 5 minutes in the future` });
          }
          if (cv.mode && !validCultivationModes.includes(cv.mode)) {
            return res.status(400).json({ success: false, error: `cultivations[${i}].mode must be one of: ${validCultivationModes.join(', ')}` });
          }
          if (cv.filter_params != null && typeof cv.filter_params === 'string') {
            try { JSON.parse(cv.filter_params); } catch {
              return res.status(400).json({ success: false, error: `cultivations[${i}].filter_params must be valid JSON` });
            }
          }
        }
      }

      // Validate each tile template
      if (hasTileTemplates) {
        for (let i = 0; i < tile_templates.length; i++) {
          const tt = tile_templates[i];
          if (!tt.tile_id) {
            return res.status(400).json({ success: false, error: `tile_templates[${i}].tile_id is required` });
          }
          if (tt.created_date && Number.isNaN(Date.parse(tt.created_date))) {
            return res.status(400).json({ success: false, error: `tile_templates[${i}].created_date must be a valid ISO datetime` });
          }
          if (tt.edited_date && Number.isNaN(Date.parse(tt.edited_date))) {
            return res.status(400).json({ success: false, error: `tile_templates[${i}].edited_date must be a valid ISO datetime` });
          }
          if (tt.edited_date && new Date(tt.edited_date).getTime() > Date.now() + CLOCK_SKEW_MS) {
            return res.status(400).json({ success: false, error: `tile_templates[${i}].edited_date is more than 5 minutes in the future` });
          }
          if (tt.settings != null && typeof tt.settings === 'string') {
            try { JSON.parse(tt.settings); } catch {
              return res.status(400).json({ success: false, error: `tile_templates[${i}].settings must be valid JSON` });
            }
          }
        }
      }

      // ── Transaction ─────────────────────────────────────────────────────────
      await pool.query('BEGIN');

      try {
        // ── 1. Garden ────────────────────────────────────────────────────────
        let gardenOpResult = null;
        let createdGardenByFirebaseId = null;
        let shouldCreateCreatorAccess = false;
        if (garden) {
          const existingGarden = await pool.query(
            'SELECT garden_id, name, private, created_date FROM gardens WHERE garden_id = $1',
            [garden.garden_id]
          );
          const isGardenUpdate = existingGarden.rowCount > 0;
          const eg = isGardenUpdate ? existingGarden.rows[0] : null;

          const gardenName        = garden.name        ?? (eg ? eg.name         : null);
          const gardenCreatedDate = garden.created_date ? new Date(garden.created_date) : eg ? eg.created_date : new Date();
          const gardenEditedDate  = garden.edited_date  ? new Date(garden.edited_date)  : new Date();
          const gardenDeleted     = garden.deleted === true || garden.deleted === 'true' || false;
          const gardenPrivate     = garden.private !== undefined
            ? (garden.private === true || garden.private === 'true')
            : (eg ? eg.private : false);
          const gardenCreatedByLegacy = garden.__normalized_created_by ?? null;
          const gardenCreatedByFirebase = garden.__normalized_created_by_firebase_id ?? null;

          const gardenUpsertResult = await pool.query(
            `INSERT INTO gardens (garden_id, name, created_date, edited_date, deleted, private, created_by, created_by_firebase_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (garden_id)
             DO UPDATE SET
               name        = EXCLUDED.name,
               edited_date = GREATEST(EXCLUDED.edited_date, gardens.edited_date),
               deleted     = EXCLUDED.deleted,
               private     = EXCLUDED.private,
               created_by  = COALESCE(gardens.created_by, EXCLUDED.created_by),
               created_by_firebase_id = COALESCE(gardens.created_by_firebase_id, EXCLUDED.created_by_firebase_id)
             RETURNING *`,
            [
              garden.garden_id,
              gardenName,
              gardenCreatedDate,
              gardenEditedDate,
              gardenDeleted,
              gardenPrivate,
              gardenCreatedByLegacy,
              gardenCreatedByFirebase
            ]
          );
          createdGardenByFirebaseId = gardenUpsertResult.rows[0]?.created_by_firebase_id || null;
          shouldCreateCreatorAccess = !isGardenUpdate && !!createdGardenByFirebaseId;
          gardenOpResult = {
            operation: isGardenUpdate ? 'update' : 'insert',
            data: gardenUpsertResult.rows[0]
          };
        } else {
          // No garden body provided — ensure the garden row exists so that crops
          // (which may reference garden_id via a FK) can be written safely.
          const autoCreateResult = await pool.query(
            `INSERT INTO gardens (garden_id, name, created_date, edited_date, deleted, private)
             VALUES ($1, NULL, NOW(), NOW(), false, false)
             ON CONFLICT (garden_id) DO NOTHING
             RETURNING *`,
            [garden_id]
          );
          if (autoCreateResult.rowCount > 0) {
            gardenOpResult = { operation: 'auto-created', data: autoCreateResult.rows[0] };
          }

          const existingGardenOwnerResult = await pool.query(
            `SELECT created_by_firebase_id
             FROM gardens
             WHERE garden_id = $1
             LIMIT 1`,
            [garden_id]
          );
          createdGardenByFirebaseId = existingGardenOwnerResult.rows[0]?.created_by_firebase_id || null;
        }

        if (shouldCreateCreatorAccess) {
          await pool.query(
            `INSERT INTO user_gardens (garden_id, user_id, user_firebase_id)
             SELECT $1, u.id, u.firebase_id
             FROM users u
             WHERE u.firebase_id = $2
             ON CONFLICT (garden_id, user_firebase_id) DO NOTHING`,
            [garden_id, createdGardenByFirebaseId]
          );
        }

        // ── 2. Batch upsert all crops ─────────────────────────────────────────
        let existingCropsMap = new Map();
        let upsertedCropsMap = new Map();

        if (hasCrops) {
          const cropIds = crops.map(c => c.crop_id);

          // Fetch existing crop rows for strategic merge / field preservation
          const existingCropsResult = await pool.query(
            'SELECT * FROM crops WHERE crop_id = ANY($1)',
            [cropIds]
          );
          existingCropsMap = new Map(existingCropsResult.rows.map(r => [r.crop_id, r]));

          for (const cropChunk of chunkArray(crops, CROP_UPSERT_CHUNK_SIZE)) {
            const cropValues = [];
            const cropPlaceholders = [];
            let cropParamIndex = 1;

            for (const crop of cropChunk) {
              const ec = existingCropsMap.get(crop.crop_id) || null;
              const fallbackCropOwner = ec ? ec.created_by : (createdGardenByFirebaseId || null);
              if (!ec && !fallbackCropOwner && (crop.created_by === undefined || crop.__normalized_created_by === null)) {
                const ownerError = new Error(`New crop '${crop.crop_id}' is missing created_by and no garden owner is available for fallback`);
                ownerError.status = 400;
                throw ownerError;
              }
              cropValues.push(
                crop.crop_id,
                crop.name       ?? (ec ? ec.name       : null),
                crop.type       ?? (ec ? ec.type       : null),
                crop.image_url  ?? (ec ? ec.image_url  : null),
                crop.notes      ?? (ec ? ec.notes      : null),
                crop.notifytarget === undefined ? (ec ? ec.notifytarget : null) : crop.notifytarget,
                crop.tileconfig === undefined ? (ec ? ec.tileconfig : null) : crop.__normalized_tileconfig,
                crop.created_date ? new Date(crop.created_date) : ec ? ec.created_date : new Date(),
                crop.edited_date  ? new Date(crop.edited_date)  : null,
                crop.deleted      ?? (ec ? ec.deleted    : false),
                crop.garden_id ?? garden_id,   // default to the URL garden_id
                crop.created_by === undefined || crop.__normalized_created_by === null
                  ? fallbackCropOwner
                  : crop.__normalized_created_by,
                resolveCultivationToStore(crop.__normalized_cultivation, ec, crop.edited_date)
              );
              const ph = Array.from({ length: 13 }, (_, i) => `$${cropParamIndex + i}${i === 12 ? '::jsonb' : ''}`).join(', ');
              cropPlaceholders.push(`(${ph})`);
              cropParamIndex += 13;
            }

            const cropsUpsertResult = await pool.query(
              `INSERT INTO crops (crop_id, name, type, image_url, notes, notifytarget,               tileconfig, created_date, edited_date, deleted, garden_id, created_by, cultivation)
               VALUES ${cropPlaceholders.join(', ')}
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
               RETURNING crop_id, name, type, image_url, notes, notifytarget, tileconfig, created_date, edited_date, deleted, garden_id, created_by, cultivation`,
              cropValues
            );

            for (const row of cropsUpsertResult.rows) {
              upsertedCropsMap.set(row.crop_id, row);
            }
          }
        }

        // ── 3. Books — strategic merge then batch upsert across all crops ───────
        // Fetch all existing books for all crops in one query
        const allIncomingBarcodes = new Map(); // crop_id -> [item_barcode]
        for (const crop of crops) {
          if (Array.isArray(crop.books) && crop.books.length > 0) {
            allIncomingBarcodes.set(crop.crop_id, crop.books.map(b => b.item_barcode));
          }
          
        }

        let existingBooksMap = new Map(); // "crop_id|item_barcode" -> last_edited
        if (allIncomingBarcodes.size > 0) {
          // Build a VALUES list for (crop_id, item_barcode) pairs
          const pairParams = [];
          const pairPlaceholders = [];
          let pairIdx = 1;
          for (const [cid, barcodes] of allIncomingBarcodes) {
            for (const barcode of barcodes) {
              pairParams.push(cid, barcode);
              pairPlaceholders.push(`($${pairIdx}, $${pairIdx + 1})`);
              pairIdx += 2;
            }
          }
          const existingBooksResult = await pool.query(
            `SELECT crop_id, item_barcode, last_edited
             FROM cropdata
             WHERE (crop_id, item_barcode) IN (${pairPlaceholders.join(', ')})`,
            pairParams
          );
          existingBooksMap = new Map(
            existingBooksResult.rows.map(r => [`${r.crop_id}|${r.item_barcode}`, r.last_edited])
          );
        }

        // Build the upsert candidates across all crops
        const booksToUpsert = [];
        const booksToFill = [];
        const booksToFillPublicData = [];

        for (const crop of crops) {
          if (!Array.isArray(crop.books) || crop.books.length === 0) continue;
          for (const book of crop.books) {
            const overlongFields = findOverlongCropdataFields(book, crop.crop_id);
            if (overlongFields.length > 0) {
              const firstIssue = overlongFields[0];
              console.error(
                `[garden-sync] cropdata validation failed for crop_id=${crop.crop_id}: field=${firstIssue.field} length=${firstIssue.length} limit=${firstIssue.limit}`
              );
              const error = new Error(
                `Invalid cropdata field '${firstIssue.field}' for crop '${crop.crop_id}': value length ${firstIssue.length} exceeds limit ${firstIssue.limit}.`
              );
              error.status = 400;
              throw error;
            }

            const healthReasons = normalizeHealthReasons(book.health_reasons, `crops[].books[].health_reasons`);
            if (healthReasons.error) {
              const error = new Error(`Invalid health_reasons for book '${book.item_barcode}' in crop '${crop.crop_id}': ${healthReasons.error}`);
              error.status = 400;
              throw error;
            }

            const titlePresence = normalizeTitlePresence(book.title_presence, `crops[].books[].title_presence`);
            if (titlePresence.error) {
              const error = new Error(`Invalid title_presence for book '${book.item_barcode}' in crop '${crop.crop_id}': ${titlePresence.error}`);
              error.status = 400;
              throw error;
            }

            const titleCheckoutHistory = normalizeTitleCheckoutHistory(book.title_checkout_history, `crops[].books[].title_checkout_history`);
            if (titleCheckoutHistory.error) {
              const error = new Error(`Invalid title_checkout_history for book '${book.item_barcode}' in crop '${crop.crop_id}': ${titleCheckoutHistory.error}`);
              error.status = 400;
              throw error;
            }

            const publicData = normalizePublicData(book.public_data, `crops[].books[].public_data`);
            if (publicData.error) {
              const error = new Error(`Invalid public_data for book '${book.item_barcode}' in crop '${crop.crop_id}': ${publicData.error}`);
              error.status = 400;
              throw error;
            }

            const existingLastEdited = existingBooksMap.get(`${crop.crop_id}|${book.item_barcode}`);
            const incomingLastEdited = book.last_edited ? new Date(book.last_edited) : null;

            // Skip if server version is strictly newer or equal
            if (existingLastEdited && incomingLastEdited && incomingLastEdited <= existingLastEdited) {
              // Skipped books may still fill an empty title_checkout_history (see fill UPDATE below).
              if (titleCheckoutHistory.provided) {
                booksToFill.push({ crop_id: crop.crop_id, item_barcode: book.item_barcode, value: titleCheckoutHistory.value });
              }
              if (publicData.provided) {
                booksToFillPublicData.push({ crop_id: crop.crop_id, item_barcode: book.item_barcode, value: publicData.value });
              }
              continue; // counted as skipped at response time
            }

            booksToUpsert.push({
              crop_id: crop.crop_id,
              item_barcode: book.item_barcode,
              payload: book,
              incomingLastEdited,
              healthReasons,
              titlePresence,
              titleCheckoutHistory,
              publicData
            });
          }
        }

        let totalBooksInserted = 0;
        let totalBooksUpdated  = 0;
        let totalBooksSkipped  = 0;

        if (booksToUpsert.length > 0) {
          let totalUpsertedRows = 0;

          for (const bookChunk of chunkArray(booksToUpsert, BOOK_UPSERT_CHUNK_SIZE)) {
            const allBookValues = [];
            const allBookPlaceholders = [];
            let bookParamIndex = 1;

            for (const bookRow of bookChunk) {
              const book = bookRow.payload;
              allBookValues.push(
                bookRow.crop_id,                                                  // 1
                book.author                  || null,                             // 2
                book.title                   || null,                             // 3
                book.isbn                    || null,                             // 4
                book.cover_url               || null,                             // 5
                book.notes                   || null,                             // 6
                book.status                  || null,                             // 7
                book.item_library_code       || null,                             // 8
                book.item_barcode            || null,                             // 9
                book.item_call_number        || null,                             // 10
                book.item_collection         || null,                             // 11
                book.item_type               || null,                             // 12
                book.item_status             || null,                             // 13
                book.catalog_author          || null,                             // 14
                book.catalog_title           || null,                             // 15
                book.item_category1          || null,                             // 16
                book.item_category2          || null,                             // 17
                book.item_category3          || null,                             // 18
                book.item_category4          || null,                             // 19
                book.item_category5          || null,                             // 20
                book.item_created_date       || null,                             // 21
                book.item_last_activity_date || null,                             // 22
                book.item_legacy_total_charges || null,                           // 23
                book.item_price              || null,                             // 24
                book.time_frame              || null,                             // 25
                book.average_annual_turnover || null,                             // 26
                bookRow.incomingLastEdited,                                       // 27
                book.user_selected !== undefined ? book.user_selected : null,     // 28
                book.user_status             || null,                             // 29
                book.deleted !== undefined ? book.deleted : false                 // 30
              );

              const ph = Array.from({ length: 30 }, (_, i) => `$${bookParamIndex + i}`).join(', ');
              allBookPlaceholders.push(`(${ph})`);
              bookParamIndex += 30;
            }

            const booksUpsertResult = await pool.query(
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
               ) VALUES ${allBookPlaceholders.join(', ')}
               ON CONFLICT (crop_id, item_barcode)
               DO UPDATE SET
                 author       = EXCLUDED.author,
                 title        = EXCLUDED.title,
                 isbn         = EXCLUDED.isbn,
                 cover_url    = EXCLUDED.cover_url,
                 notes        = EXCLUDED.notes,
                 status       = EXCLUDED.status,
                 item_library_code      = EXCLUDED.item_library_code,
                 item_call_number       = EXCLUDED.item_call_number,
                 item_collection        = EXCLUDED.item_collection,
                 item_type              = EXCLUDED.item_type,
                 item_status            = EXCLUDED.item_status,
                 catalog_author         = EXCLUDED.catalog_author,
                 catalog_title          = EXCLUDED.catalog_title,
                 item_category1         = EXCLUDED.item_category1,
                 item_category2         = EXCLUDED.item_category2,
                 item_category3         = EXCLUDED.item_category3,
                 item_category4         = EXCLUDED.item_category4,
                 item_category5         = EXCLUDED.item_category5,
                 item_created_date      = EXCLUDED.item_created_date,
                 item_last_activity_date = EXCLUDED.item_last_activity_date,
                 item_legacy_total_charges = EXCLUDED.item_legacy_total_charges,
                 item_price             = EXCLUDED.item_price,
                 time_frame             = EXCLUDED.time_frame,
                 average_annual_turnover = EXCLUDED.average_annual_turnover,
                 last_edited  = COALESCE(EXCLUDED.last_edited, CURRENT_TIMESTAMP),
                 user_selected = EXCLUDED.user_selected,
                 user_status  = EXCLUDED.user_status,
                 deleted      = EXCLUDED.deleted`,
              allBookValues
            );
            totalUpsertedRows += booksUpsertResult.rowCount;

            // Only winning books reach this point, so health_reasons follows the last_edited rule.
            // Omitted (provided: false) leaves the stored value untouched.
            const healthReasonsUpdate = buildHealthReasonsUpdate(
              bookChunk
                .filter(b => b.healthReasons.provided)
                .map(b => ({ crop_id: b.crop_id, item_barcode: b.item_barcode, value: b.healthReasons.value }))
            );
            if (healthReasonsUpdate) {
              await pool.query(healthReasonsUpdate.text, healthReasonsUpdate.params);
            }

            // Same last_edited rule as health_reasons; omitted or null leaves the stored value untouched.
            const titlePresenceUpdate = buildTitlePresenceUpdate(
              bookChunk
                .filter(b => b.titlePresence.provided)
                .map(b => ({ crop_id: b.crop_id, item_barcode: b.item_barcode, value: b.titlePresence.value }))
            );
            if (titlePresenceUpdate) {
              await pool.query(titlePresenceUpdate.text, titlePresenceUpdate.params);
            }

            // Same last_edited rule as title_presence; omitted or null leaves the stored value untouched.
            const titleCheckoutHistoryUpdate = buildTitleCheckoutHistoryUpdate(
              bookChunk
                .filter(b => b.titleCheckoutHistory.provided)
                .map(b => ({ crop_id: b.crop_id, item_barcode: b.item_barcode, value: b.titleCheckoutHistory.value }))
            );
            if (titleCheckoutHistoryUpdate) {
              await pool.query(titleCheckoutHistoryUpdate.text, titleCheckoutHistoryUpdate.params);
            }

            // Same last_edited rule as title_checkout_history; omitted or null leaves the stored value untouched.
            const publicDataUpdate = buildPublicDataUpdate(
              bookChunk
                .filter(b => b.publicData.provided)
                .map(b => ({ crop_id: b.crop_id, item_barcode: b.item_barcode, value: b.publicData.value }))
            );
            if (publicDataUpdate) {
              await pool.query(publicDataUpdate.text, publicDataUpdate.params);
            }
          }

          totalBooksUpdated = booksToUpsert.filter(b => existingBooksMap.has(`${b.crop_id}|${b.item_barcode}`)).length;
          totalBooksInserted = totalUpsertedRows - totalBooksUpdated;
        }

        // Books that lost the last_edited check only fill an empty stored title_checkout_history.
        for (const fillChunk of chunkArray(booksToFill, BOOK_UPSERT_CHUNK_SIZE)) {
          const fillUpdate = buildTitleCheckoutHistoryFillUpdate(fillChunk);
          if (fillUpdate) await pool.query(fillUpdate.text, fillUpdate.params);
        }

        // Books that lost the last_edited check only fill an empty stored public_data.
        for (const fillChunk of chunkArray(booksToFillPublicData, BOOK_UPSERT_CHUNK_SIZE)) {
          const fillUpdate = buildPublicDataFillUpdate(fillChunk);
          if (fillUpdate) await pool.query(fillUpdate.text, fillUpdate.params);
        }

        // Skipped = incoming books minus those we actually upserted
        totalBooksSkipped = totalBooks - booksToUpsert.length;

        // ── 4. Orphan deletion for books (full mode, per crop) ──────────────────
        let totalBooksDeleted = 0;
        if (effectiveSyncMode === 'full' && hasCrops) {
          for (const crop of crops) {
            if (!Array.isArray(crop.books)) continue;
            const barcodes = crop.books.map(b => b.item_barcode);
            const orphanResult = await pool.query(
              `UPDATE cropdata
               SET deleted = true, last_edited = CURRENT_TIMESTAMP
               WHERE crop_id = $1
                 AND item_barcode NOT IN (SELECT unnest($2::text[]))
                 AND deleted = false`,
              [crop.crop_id, barcodes]
            );
            totalBooksDeleted += orphanResult.rowCount;
          }
        }

        // ── 5. Cultivations — batch upsert + optional orphan deletion ──────────
        let totalCultivationsInserted = 0;
        let totalCultivationsUpdated  = 0;
        let totalCultivationsSkipped  = 0;
        let totalCultivationsDeleted  = 0;

        if (hasCultivations) {
          const cultivationIds = cultivations.map(cv => cv.cultivation_id);

          // Fetch existing rows for conflict detection
          const existingCultivationsResult = await pool.query(
            'SELECT cultivation_id, edited_date FROM saved_cultivations WHERE cultivation_id = ANY($1)',
            [cultivationIds]
          );
          const existingCultivationsMap = new Map(
            existingCultivationsResult.rows.map(r => [r.cultivation_id, r.edited_date])
          );

          const cultivationsToUpsert = [];
          const cultivationsToUpsertPayload = [];

          for (const cv of cultivations) {
            const existingEdited = existingCultivationsMap.get(cv.cultivation_id);
            const incomingEdited = cv.edited_date ? new Date(cv.edited_date) : null;

            // Skip if server version is strictly newer or equal
            if (existingEdited && incomingEdited && incomingEdited <= new Date(existingEdited)) {
              totalCultivationsSkipped++;
              continue;
            }

            cultivationsToUpsert.push(cv.cultivation_id);

            const finalFilterParams = cv.filter_params != null
              ? (typeof cv.filter_params === 'string' ? cv.filter_params : JSON.stringify(cv.filter_params))
              : null;

            cultivationsToUpsertPayload.push({
              cultivation_id: cv.cultivation_id,
              garden_id: cv.garden_id ?? garden_id,
              name: cv.name ?? null,
              mode: cv.mode ?? null,
              library_code: cv.library_code !== undefined ? cv.library_code : null,
              collection_code: cv.collection_code !== undefined ? cv.collection_code : null,
              bisac_code: cv.bisac_code !== undefined ? cv.bisac_code : null,
              author: cv.author !== undefined ? cv.author : null,
              title: cv.title !== undefined ? cv.title : null,
              subject: cv.subject !== undefined ? cv.subject : null,
              filter_params: finalFilterParams,
              created_date: cv.created_date ? new Date(cv.created_date) : new Date(),
              edited_date: incomingEdited,
              deleted: cv.deleted !== undefined ? cv.deleted : false
            });
          }

          if (cultivationsToUpsertPayload.length > 0) {
            let totalUpsertedRows = 0;

            for (const cvChunk of chunkArray(cultivationsToUpsertPayload, CULTIVATION_UPSERT_CHUNK_SIZE)) {
              const cvValues = [];
              const cvPlaceholders = [];
              let cvParamIndex = 1;

              for (const cvRow of cvChunk) {
                cvValues.push(
                  cvRow.cultivation_id, //  1
                  cvRow.garden_id,      //  2
                  cvRow.name,           //  3
                  cvRow.mode,           //  4
                  cvRow.library_code,   //  5
                  cvRow.collection_code,//  6
                  cvRow.bisac_code,     //  7
                  cvRow.author,         //  8
                  cvRow.title,          //  9
                  cvRow.subject,        // 10
                  cvRow.filter_params,  // 11
                  cvRow.created_date,   // 12
                  cvRow.edited_date,    // 13
                  cvRow.deleted         // 14
                );

                const ph = Array.from({ length: 14 }, (_, i) => `$${cvParamIndex + i}`).join(', ');
                cvPlaceholders.push(`(${ph})`);
                cvParamIndex += 14;
              }

              const cvUpsertResult = await pool.query(
                `INSERT INTO saved_cultivations (
                   cultivation_id, garden_id, name, mode,
                   library_code, collection_code, bisac_code,
                   author, title, subject, filter_params,
                   created_date, edited_date, deleted
                 ) VALUES ${cvPlaceholders.join(', ')}
                 ON CONFLICT (cultivation_id)
                 DO UPDATE SET
                   garden_id       = EXCLUDED.garden_id,
                   name            = EXCLUDED.name,
                   mode            = EXCLUDED.mode,
                   library_code    = EXCLUDED.library_code,
                   collection_code = EXCLUDED.collection_code,
                   bisac_code      = EXCLUDED.bisac_code,
                   author          = EXCLUDED.author,
                   title           = EXCLUDED.title,
                   subject         = EXCLUDED.subject,
                   filter_params   = EXCLUDED.filter_params,
                   edited_date     = COALESCE(EXCLUDED.edited_date, CURRENT_TIMESTAMP),
                   deleted         = EXCLUDED.deleted`,
                cvValues
              );
              totalUpsertedRows += cvUpsertResult.rowCount;
            }

            totalCultivationsUpdated  = cultivationsToUpsert.filter(id => existingCultivationsMap.has(id)).length;
            totalCultivationsInserted = totalUpsertedRows - totalCultivationsUpdated;
          }

          // Orphan deletion for cultivations (full mode)
          if (effectiveSyncMode === 'full') {
            const orphanCvResult = await pool.query(
              `UPDATE saved_cultivations
               SET deleted = true, edited_date = CURRENT_TIMESTAMP
               WHERE garden_id = $1
                 AND cultivation_id NOT IN (SELECT unnest($2::text[]))
                 AND (deleted = false OR deleted IS NULL)`,
              [garden_id, cultivationIds]
            );
            totalCultivationsDeleted = orphanCvResult.rowCount;
          }
        }

        // ── 6. Tile templates — batch upsert + optional orphan deletion ─────────
        let totalTileTemplatesInserted = 0;
        let totalTileTemplatesUpdated  = 0;
        let totalTileTemplatesSkipped  = 0;
        let totalTileTemplatesDeleted  = 0;

        if (hasTileTemplates) {
          const tileIds = tile_templates.map(tt => tt.tile_id);

          // Fetch existing rows for conflict detection
          const existingTileTemplatesResult = await pool.query(
            'SELECT tile_id, edited_date FROM tile_templates WHERE tile_id = ANY($1)',
            [tileIds]
          );
          const existingTileTemplatesMap = new Map(
            existingTileTemplatesResult.rows.map(r => [r.tile_id, r.edited_date])
          );

          const tileTemplatesToUpsert = [];
          const tileTemplatesToUpsertPayload = [];

          for (const tt of tile_templates) {
            const existingEdited = existingTileTemplatesMap.get(tt.tile_id);
            const incomingEdited = tt.edited_date ? new Date(tt.edited_date) : null;

            // Skip if server version is strictly newer or equal
            if (existingEdited && incomingEdited && incomingEdited <= new Date(existingEdited)) {
              totalTileTemplatesSkipped++;
              continue;
            }

            tileTemplatesToUpsert.push(tt.tile_id);

            const finalSettings = tt.settings != null
              ? (typeof tt.settings === 'string' ? tt.settings : JSON.stringify(tt.settings))
              : null;

            tileTemplatesToUpsertPayload.push({
              tile_id: tt.tile_id,
              garden_id: tt.garden_id ?? garden_id,
              name: tt.name ?? null,
              settings: finalSettings,
              created_date: tt.created_date ? new Date(tt.created_date) : new Date(),
              edited_date: incomingEdited,
              deleted: tt.deleted !== undefined ? tt.deleted : false
            });
          }

          if (tileTemplatesToUpsertPayload.length > 0) {
            let totalUpsertedRows = 0;

            for (const ttChunk of chunkArray(tileTemplatesToUpsertPayload, TILE_TEMPLATE_UPSERT_CHUNK_SIZE)) {
              const ttValues = [];
              const ttPlaceholders = [];
              let ttParamIndex = 1;

              for (const ttRow of ttChunk) {
                ttValues.push(
                  ttRow.tile_id,      // 1
                  ttRow.garden_id,    // 2
                  ttRow.name,         // 3
                  ttRow.settings,     // 4
                  ttRow.created_date, // 5
                  ttRow.edited_date,  // 6
                  ttRow.deleted       // 7
                );

                const ph = Array.from({ length: 7 }, (_, i) => `$${ttParamIndex + i}`).join(', ');
                ttPlaceholders.push(`(${ph})`);
                ttParamIndex += 7;
              }

              const ttUpsertResult = await pool.query(
                `INSERT INTO tile_templates (tile_id, garden_id, name, settings, created_date, edited_date, deleted)
                 VALUES ${ttPlaceholders.join(', ')}
                 ON CONFLICT (tile_id)
                 DO UPDATE SET
                   garden_id   = EXCLUDED.garden_id,
                   name        = EXCLUDED.name,
                   settings    = EXCLUDED.settings,
                   edited_date = COALESCE(EXCLUDED.edited_date, CURRENT_TIMESTAMP),
                   deleted     = EXCLUDED.deleted`,
                ttValues
              );
              totalUpsertedRows += ttUpsertResult.rowCount;
            }

            totalTileTemplatesUpdated  = tileTemplatesToUpsert.filter(id => existingTileTemplatesMap.has(id)).length;
            totalTileTemplatesInserted = totalUpsertedRows - totalTileTemplatesUpdated;
          }

          // Orphan deletion for tile templates (full mode)
          if (effectiveSyncMode === 'full') {
            const orphanTtResult = await pool.query(
              `UPDATE tile_templates
               SET deleted = true, edited_date = CURRENT_TIMESTAMP
               WHERE garden_id = $1
                 AND tile_id NOT IN (SELECT unnest($2::text[]))
                 AND (deleted = false OR deleted IS NULL)`,
              [garden_id, tileIds]
            );
            totalTileTemplatesDeleted = orphanTtResult.rowCount;
          }
        }

        await pool.query('COMMIT');

        // Build per-crop results for the response
        const cropResults = hasCrops ? crops.map(crop => ({
          crop_id:   crop.crop_id,
          operation: existingCropsMap.has(crop.crop_id) ? 'update' : 'insert',
          data:      upsertedCropsMap.get(crop.crop_id)
        })) : [];

        res.json({
          success:   true,
          sync_mode: effectiveSyncMode,
          garden:    gardenOpResult,
          crops:     cropResults,
          books: {
            inserted: totalBooksInserted,
            updated:  totalBooksUpdated,
            deleted:  totalBooksDeleted,
            skipped:  totalBooksSkipped
          },
          cultivations: {
            inserted: totalCultivationsInserted,
            updated:  totalCultivationsUpdated,
            deleted:  totalCultivationsDeleted,
            skipped:  totalCultivationsSkipped
          },
          tile_templates: {
            inserted: totalTileTemplatesInserted,
            updated:  totalTileTemplatesUpdated,
            deleted:  totalTileTemplatesDeleted,
            skipped:  totalTileTemplatesSkipped
          },
          server_time: new Date().toISOString()
        });

      } catch (txError) {
        await pool.query('ROLLBACK');
        throw txError;
      }

    } catch (error) {
      console.error('Error in garden-sync POST:', error);
      const statusCode = Number.isInteger(error.status) ? error.status : 500;
      res.status(statusCode).json({
        success: false,
        error: statusCode === 500 ? 'Failed to sync garden data' : 'Invalid sync payload',
        message: error.message
      });
    }
  });

  return router;
};
