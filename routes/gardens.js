// API endpoint to get gardens data
// Returns the first 50 rows from the gardens table

module.exports = function(pool, TABLES, cache) {
  const express = require('express');
  const router = express.Router();

  function normalizeOptionalId(value) {
    if (value === undefined || value === null) {
      return null;
    }
    const normalized = String(value).trim();
    return normalized === '' ? null : normalized;
  }

  function setCorsHeaders(res, methods) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', methods);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }

  function parseBoolean(value) {
    return value === true || value === 'true';
  }

  function getSessionUserId(req) {
    const sessionUserId = req.session?.firebase?.uid || req.session?.userId || req.session?.user_id || req.session?.user?.id || null;
    if (sessionUserId) {
      return String(sessionUserId).trim();
    }
    return null;
  }

  function getActorUserId(req) {
    // Session identity is authoritative when available.
    const sessionUserId = getSessionUserId(req);
    if (sessionUserId) {
      return sessionUserId;
    }

    // Legacy compatibility fallback.
    return normalizeOptionalId(req.query.user);
  }

  function isAuthenticatedDashboardUser(req) {
    return !!(req.session && req.session.authenticated);
  }

  function canReadAllGardens(req, includePrivate) {
    // Explicit flag + authenticated session to avoid broadening default route behavior.
    return includePrivate === true && isAuthenticatedDashboardUser(req);
  }

  function membershipExistsClause(gardenIdExpr, userParamIndex) {
    return `EXISTS (
      SELECT 1 FROM user_gardens ug
      WHERE ug.garden_id = ${gardenIdExpr}
        AND (
          ug.user_firebase_id = $${userParamIndex}
          OR (ug.user_firebase_id IS NULL AND ug.user_id IS NOT NULL AND ug.user_id::text = $${userParamIndex})
        )
    )`;
  }

  function ownerMatchesClause(firebaseOwnerExpr, legacyOwnerExpr, userParamIndex) {
    return `(
      ${firebaseOwnerExpr} = $${userParamIndex}
      OR (${firebaseOwnerExpr} IS NULL AND ${legacyOwnerExpr} IS NOT NULL AND ${legacyOwnerExpr}::text = $${userParamIndex})
    )`;
  }

  function viewerHasGardenAccessClause(gardenIdExpr, firebaseOwnerExpr, legacyOwnerExpr, userParamIndex) {
    return `(${ownerMatchesClause(firebaseOwnerExpr, legacyOwnerExpr, userParamIndex)} OR ${membershipExistsClause(gardenIdExpr, userParamIndex)})`;
  }

  function getHighestPlaceholderIndex(sqlText) {
    let maxIndex = 0;
    const matches = String(sqlText).matchAll(/\$(\d+)/g);
    for (const match of matches) {
      const index = Number(match[1]);
      if (Number.isFinite(index) && index > maxIndex) {
        maxIndex = index;
      }
    }
    return maxIndex;
  }

  async function queryWithAutoParams(sqlText, params) {
    const maxPlaceholderIndex = getHighestPlaceholderIndex(sqlText);
    if (maxPlaceholderIndex <= 0) {
      return pool.query(sqlText);
    }

    const safeParams = Array.isArray(params) ? params.slice(0, maxPlaceholderIndex) : [];
    return pool.query(sqlText, safeParams);
  }

  async function userHasGardenAccess(gardenId, ownerFirebaseUserId, ownerLegacyUserId, actorUserId) {
    if (!actorUserId) {
      return false;
    }
    if (ownerFirebaseUserId && ownerFirebaseUserId === actorUserId) {
      return true;
    }
    if (!ownerFirebaseUserId && ownerLegacyUserId && String(ownerLegacyUserId) === actorUserId) {
      return true;
    }

    const membershipResult = await pool.query(
      `SELECT 1
       FROM user_gardens
       WHERE garden_id = $1
         AND (
           user_firebase_id = $2
           OR (user_firebase_id IS NULL AND user_id IS NOT NULL AND user_id::text = $2)
         )
       LIMIT 1`,
      [gardenId, actorUserId]
    );

    return membershipResult.rowCount > 0;
  }

  async function gardenHasOwnershipMarkers(gardenId, ownerFirebaseUserId, ownerLegacyUserId) {
    if (ownerFirebaseUserId || ownerLegacyUserId) {
      return true;
    }

    const membershipResult = await pool.query(
      `SELECT 1
       FROM user_gardens
       WHERE garden_id = $1
       LIMIT 1`,
      [gardenId]
    );

    return membershipResult.rowCount > 0;
  }

  router.options('/', (req, res) => {
    setCorsHeaders(res, 'GET, POST, OPTIONS');
    res.status(200).end();
  });

  router.options('/:garden_id', (req, res) => {
    setCorsHeaders(res, 'GET, DELETE, OPTIONS');
    res.status(200).end();
  });

  // GET endpoint to fetch gardens data
  router.get('/', async (req, res) => {
    try {
      setCorsHeaders(res, 'GET, POST, OPTIONS');

      console.log('Fetching gardens data...');

      const includeDeleted = req.query.includeDeleted === 'true';
      const includePrivate = req.query.includePrivate === 'true';
      const sinceTimestamp = req.query.since;
      const actorUserId = getActorUserId(req);
      const readAllGardens = canReadAllGardens(req, includePrivate);

      if (sinceTimestamp && Number.isNaN(Date.parse(sinceTimestamp))) {
        return res.status(400).json({ error: 'since must be a valid ISO datetime' });
      }

      const whereConditions = [];
      const queryParams = [];
      let viewerParamIndex = null;

      if (!readAllGardens && actorUserId) {
        queryParams.push(actorUserId);
        viewerParamIndex = queryParams.length;
      }

      if (readAllGardens) {
        // Authenticated admin read mode: include private gardens across owners.
      } else if (viewerParamIndex) {
        whereConditions.push(
          `(g.private = false OR g.private IS NULL OR ${viewerHasGardenAccessClause('g.garden_id', 'g.created_by_firebase_id', 'g.created_by', viewerParamIndex)})`
        );
      } else {
        whereConditions.push('(g.private = false OR g.private IS NULL)');
      }

      if (!includeDeleted) {
        whereConditions.push('(g.deleted = false OR g.deleted IS NULL)');
      } else if (readAllGardens) {
        // Authenticated admin read mode can include deleted gardens across owners.
      } else if (viewerParamIndex) {
        whereConditions.push(
          `(
            (g.deleted = false OR g.deleted IS NULL)
            OR
            (
              g.deleted = true
                AND ${viewerHasGardenAccessClause('g.garden_id', 'g.created_by_firebase_id', 'g.created_by', viewerParamIndex)}
            )
          )`
        );
      } else {
        // Anonymous callers cannot request deleted records.
        whereConditions.push('(g.deleted = false OR g.deleted IS NULL)');
      }

      if (sinceTimestamp) {
        queryParams.push(sinceTimestamp);
        whereConditions.push(`COALESCE(g.edited_date, g.created_date) >= $${queryParams.length}`);
      }

      const whereClause = whereConditions.length > 0 ? 'WHERE ' + whereConditions.join(' AND ') : '';

      // Query to get gardens with crop and cultivation counts
      const query = `
        SELECT 
          g.garden_id,
          g.name,
          g.private,
          g.created_date,
          g.edited_date,
          g.deleted,
          g.created_by,
          g.created_by_firebase_id,
          u.display_name AS created_by_display_name,
          COUNT(DISTINCT c.crop_id) as crop_count,
          COUNT(DISTINCT sc.cultivation_id) as cultivation_count,
          COUNT(DISTINCT tt.tile_id) as template_count
        FROM gardens g
        LEFT JOIN users u ON u.firebase_id = g.created_by_firebase_id
        LEFT JOIN crops c ON g.garden_id = c.garden_id AND (c.deleted = false OR c.deleted IS NULL)
        LEFT JOIN saved_cultivations sc ON g.garden_id = sc.garden_id AND (sc.deleted = false OR sc.deleted IS NULL)
        LEFT JOIN tile_templates tt ON g.garden_id = tt.garden_id AND (tt.deleted = false OR tt.deleted IS NULL)
        ${whereClause}
        GROUP BY g.garden_id, g.name, g.private, g.created_date, g.edited_date, g.deleted, g.created_by, g.created_by_firebase_id, u.display_name
        ORDER BY g.edited_date DESC NULLS LAST
        LIMIT 50
      `;

      const result = await queryWithAutoParams(query, queryParams);
      console.log(`Successfully fetched ${result.rows.length} gardens`);
      
      // Return the rows as JSON
      res.json(result.rows);

    } catch (error) {
      console.error('Error fetching gardens:', error);
      res.status(500).json({ 
        error: 'Failed to fetch gardens',
        message: error.message 
      });
    }
  });

  // GET endpoint to get count of total garden records
  router.get('/count', async (req, res) => {
    try {
      setCorsHeaders(res, 'GET, OPTIONS');

      const includeDeleted = req.query.includeDeleted === 'true';
      const includePrivate = req.query.includePrivate === 'true';
      const actorUserId = getActorUserId(req);
      const readAllGardens = canReadAllGardens(req, includePrivate);

      const countConditions = [];
      const countParams = [];
      let viewerParamIndex = null;

      if (!readAllGardens && actorUserId) {
        countParams.push(actorUserId);
        viewerParamIndex = countParams.length;
      }

      if (readAllGardens) {
        // Authenticated admin read mode: include private gardens across owners.
      } else if (viewerParamIndex) {
        countConditions.push(
          `(g.private = false OR g.private IS NULL OR ${viewerHasGardenAccessClause('g.garden_id', 'g.created_by_firebase_id', 'g.created_by', viewerParamIndex)})`
        );
      } else {
        countConditions.push('(g.private = false OR g.private IS NULL)');
      }

      if (!includeDeleted) {
        countConditions.push('(g.deleted = false OR g.deleted IS NULL)');
      } else if (readAllGardens) {
        // Authenticated admin read mode can include deleted gardens across owners.
      } else if (viewerParamIndex) {
        countConditions.push(
          `(
            (g.deleted = false OR g.deleted IS NULL)
            OR
            (
              g.deleted = true
              AND ${viewerHasGardenAccessClause('g.garden_id', 'g.created_by_firebase_id', 'g.created_by', viewerParamIndex)}
            )
          )`
        );
      } else {
        countConditions.push('(g.deleted = false OR g.deleted IS NULL)');
      }

      const countWhere = countConditions.length > 0 ? 'WHERE ' + countConditions.join(' AND ') : '';
      const query = `SELECT COUNT(*) as total FROM gardens g ${countWhere}`;
      const result = await queryWithAutoParams(query, countParams);
      
      res.json({ 
        total: parseInt(result.rows[0].total),
        showing: Math.min(50, parseInt(result.rows[0].total))
      });

    } catch (error) {
      console.error('Error fetching gardens count:', error);
      res.status(500).json({ 
        error: 'Failed to fetch gardens count',
        message: error.message 
      });
    }
  });

  // GET endpoint for lightweight sync planning (batch read, no per-garden requests)
  router.get('/sync-plan', async (req, res) => {
    try {
      setCorsHeaders(res, 'GET, OPTIONS');

      const includeDeleted = req.query.includeDeleted !== 'false';
      const includePrivate = req.query.includePrivate === 'true';
      const sinceTimestamp = req.query.since;
      const actorUserId = getActorUserId(req);
      const readAllGardens = canReadAllGardens(req, includePrivate);

      const queryParams = [];
      const whereConditions = [];
      let viewerParamIndex = null;

      if (!readAllGardens && actorUserId) {
        queryParams.push(actorUserId);
        viewerParamIndex = queryParams.length;
      }

      if (readAllGardens) {
        // Authenticated admin read mode: include private gardens across owners.
      } else if (viewerParamIndex) {
        whereConditions.push(
          `(g.private = false OR g.private IS NULL OR ${viewerHasGardenAccessClause('g.garden_id', 'g.created_by_firebase_id', 'g.created_by', viewerParamIndex)})`
        );
      } else {
        whereConditions.push('(g.private = false OR g.private IS NULL)');
      }

      if (!includeDeleted) {
        whereConditions.push('(g.deleted = false OR g.deleted IS NULL)');
      } else if (readAllGardens) {
        // Authenticated admin read mode can include deleted gardens across owners.
      } else if (viewerParamIndex) {
        whereConditions.push(
          `(
            (g.deleted = false OR g.deleted IS NULL)
            OR
            (
              g.deleted = true
              AND ${viewerHasGardenAccessClause('g.garden_id', 'g.created_by_firebase_id', 'g.created_by', viewerParamIndex)}
            )
          )`
        );
      } else {
        whereConditions.push('(g.deleted = false OR g.deleted IS NULL)');
      }

      if (sinceTimestamp) {
        if (Number.isNaN(Date.parse(sinceTimestamp))) {
          return res.status(400).json({
            success: false,
            error: 'since must be a valid ISO datetime'
          });
        }
        queryParams.push(sinceTimestamp);
        whereConditions.push(`COALESCE(g.edited_date, g.created_date) >= $${queryParams.length}`);
      }

      let query = `
        SELECT
          g.garden_id,
          COALESCE(g.edited_date, g.created_date) as last_changed,
          g.deleted
        FROM gardens g
      `;

      if (whereConditions.length > 0) {
        query += ` WHERE ` + whereConditions.join(' AND ');
      }

      query += ` ORDER BY COALESCE(g.edited_date, g.created_date) DESC NULLS LAST`;

      const result = await queryWithAutoParams(query, queryParams);

      res.json({
        success: true,
        total: result.rows.length,
        server_time: new Date().toISOString(),
        data: result.rows
      });

    } catch (error) {
      console.error('Error fetching gardens sync plan:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to fetch gardens sync plan',
        message: error.message
      });
    }
  });

  // GET endpoint to fetch gardens created by the authenticated session user
  router.get('/my-gardens', async (req, res) => {
    try {
      setCorsHeaders(res, 'GET, OPTIONS');

      const sessionUserId = getSessionUserId(req);
      if (!req.session?.authenticated || !sessionUserId) {
        return res.status(401).json({
          success: false,
          error: 'Authentication required'
        });
      }

      const includeDeleted = req.query.includeDeleted === 'true';
      const sinceTimestamp = req.query.since;

      if (sinceTimestamp && Number.isNaN(Date.parse(sinceTimestamp))) {
        return res.status(400).json({
          success: false,
          error: 'since must be a valid ISO datetime'
        });
      }

      const queryParams = [sessionUserId];
      const whereConditions = ['g.created_by_firebase_id = $1'];

      if (!includeDeleted) {
        whereConditions.push('(g.deleted = false OR g.deleted IS NULL)');
      }

      if (sinceTimestamp) {
        queryParams.push(sinceTimestamp);
        whereConditions.push(`COALESCE(g.edited_date, g.created_date) >= $${queryParams.length}`);
      }

      const whereClause = 'WHERE ' + whereConditions.join(' AND ');
      const query = `
        SELECT
          g.garden_id,
          g.name,
          g.private,
          g.created_date,
          g.edited_date,
          g.deleted,
          g.created_by,
          g.created_by_firebase_id,
          u.display_name AS created_by_display_name,
          COUNT(DISTINCT c.crop_id) as crop_count,
          COUNT(DISTINCT sc.cultivation_id) as cultivation_count,
          COUNT(DISTINCT tt.tile_id) as template_count
        FROM gardens g
        LEFT JOIN users u ON u.firebase_id = g.created_by_firebase_id
        LEFT JOIN crops c ON g.garden_id = c.garden_id AND (c.deleted = false OR c.deleted IS NULL)
        LEFT JOIN saved_cultivations sc ON g.garden_id = sc.garden_id AND (sc.deleted = false OR sc.deleted IS NULL)
        LEFT JOIN tile_templates tt ON g.garden_id = tt.garden_id AND (tt.deleted = false OR tt.deleted IS NULL)
        ${whereClause}
        GROUP BY g.garden_id, g.name, g.private, g.created_date, g.edited_date, g.deleted, g.created_by, g.created_by_firebase_id, u.display_name
        ORDER BY g.edited_date DESC NULLS LAST
      `;

      const result = await pool.query(query, queryParams);
      return res.status(200).json({
        success: true,
        data: result.rows
      });
    } catch (error) {
      console.error('Error fetching my gardens:', error);
      return res.status(500).json({
        success: false,
        error: 'Failed to fetch my gardens',
        message: error.message
      });
    }
  });

  // GET endpoint to fetch gardens shared with (but not owned by) the authenticated session user
  router.get('/shared-with-me', async (req, res) => {
    try {
      setCorsHeaders(res, 'GET, OPTIONS');

      const sessionUserId = getSessionUserId(req);
      if (!req.session?.authenticated || !sessionUserId) {
        return res.status(401).json({
          success: false,
          error: 'Authentication required'
        });
      }

      const sinceTimestamp = req.query.since;
      if (sinceTimestamp && Number.isNaN(Date.parse(sinceTimestamp))) {
        return res.status(400).json({
          success: false,
          error: 'since must be a valid ISO datetime'
        });
      }

      const queryParams = [sessionUserId];
      const whereConditions = [
        `${membershipExistsClause('g.garden_id', 1)}`,
        `NOT ${ownerMatchesClause('g.created_by_firebase_id', 'g.created_by', 1)}`,
        '(g.deleted = false OR g.deleted IS NULL)'
      ];

      if (sinceTimestamp) {
        queryParams.push(sinceTimestamp);
        whereConditions.push(`COALESCE(g.edited_date, g.created_date) >= $${queryParams.length}`);
      }

      const query = `
        SELECT
          g.garden_id,
          g.name,
          g.private,
          g.created_date,
          g.edited_date,
          g.deleted,
          g.created_by,
          g.created_by_firebase_id,
          u.display_name AS created_by_display_name,
          COUNT(DISTINCT c.crop_id) as crop_count,
          COUNT(DISTINCT sc.cultivation_id) as cultivation_count,
          COUNT(DISTINCT tt.tile_id) as template_count
        FROM gardens g
        LEFT JOIN users u ON u.firebase_id = g.created_by_firebase_id
        LEFT JOIN crops c ON g.garden_id = c.garden_id AND (c.deleted = false OR c.deleted IS NULL)
        LEFT JOIN saved_cultivations sc ON g.garden_id = sc.garden_id AND (sc.deleted = false OR sc.deleted IS NULL)
        LEFT JOIN tile_templates tt ON g.garden_id = tt.garden_id AND (tt.deleted = false OR tt.deleted IS NULL)
        WHERE ${whereConditions.join(' AND ')}
        GROUP BY g.garden_id, g.name, g.private, g.created_date, g.edited_date, g.deleted, g.created_by, g.created_by_firebase_id, u.display_name
        ORDER BY g.edited_date DESC NULLS LAST
      `;

      const result = await pool.query(query, queryParams);
      return res.status(200).json({
        success: true,
        data: result.rows
      });
    } catch (error) {
      console.error('Error fetching shared gardens:', error);
      return res.status(500).json({
        success: false,
        error: 'Failed to fetch shared gardens',
        message: error.message
      });
    }
  });

  // GET endpoint to fetch a single garden by ID (useful for changed-only sync)
  router.get('/:garden_id', async (req, res) => {
    try {
      setCorsHeaders(res, 'GET, OPTIONS');

      const { garden_id } = req.params;
      const includeDeleted = req.query.includeDeleted === 'true';
      const includePrivate = req.query.includePrivate === 'true';
      const actorUserId = getActorUserId(req);
      const readAllGardens = canReadAllGardens(req, includePrivate);

      const queryParams = [garden_id];
      const whereConditions = ['g.garden_id = $1'];
      let viewerParamIndex = null;

      if (!readAllGardens && actorUserId) {
        queryParams.push(actorUserId);
        viewerParamIndex = queryParams.length;
      }

      if (readAllGardens) {
        // Authenticated admin read mode: include private gardens across owners.
      } else if (viewerParamIndex) {
        whereConditions.push(
          `(g.private = false OR g.private IS NULL OR ${viewerHasGardenAccessClause('g.garden_id', 'g.created_by_firebase_id', 'g.created_by', viewerParamIndex)})`
        );
      } else {
        whereConditions.push('(g.private = false OR g.private IS NULL)');
      }

      if (!includeDeleted) {
        whereConditions.push('(g.deleted = false OR g.deleted IS NULL)');
      } else if (readAllGardens) {
        // Authenticated admin read mode can include deleted gardens across owners.
      } else if (viewerParamIndex) {
        whereConditions.push(
          `(
            (g.deleted = false OR g.deleted IS NULL)
            OR
            (
              g.deleted = true
              AND ${viewerHasGardenAccessClause('g.garden_id', 'g.created_by_firebase_id', 'g.created_by', viewerParamIndex)}
            )
          )`
        );
      } else {
        whereConditions.push('(g.deleted = false OR g.deleted IS NULL)');
      }

      const whereClause = 'WHERE ' + whereConditions.join(' AND ');

      const query = `
        SELECT
          g.garden_id,
          g.name,
          g.private,
          g.created_date,
          g.edited_date,
          g.deleted,
          g.created_by,
          g.created_by_firebase_id,
          u.display_name AS created_by_display_name,
          COUNT(c.crop_id) as crop_count
        FROM gardens g
        LEFT JOIN users u ON u.firebase_id = g.created_by_firebase_id
        LEFT JOIN crops c ON g.garden_id = c.garden_id AND (c.deleted = false OR c.deleted IS NULL)
        ${whereClause}
        GROUP BY g.garden_id, g.name, g.private, g.created_date, g.edited_date, g.deleted, g.created_by, g.created_by_firebase_id, u.display_name
      `;

      const result = await queryWithAutoParams(query, queryParams);

      if (result.rowCount === 0) {
        return res.status(404).json({
          success: false,
          error: 'Garden not found'
        });
      }

      res.json({
        success: true,
        data: result.rows[0]
      });

    } catch (error) {
      console.error('Error fetching garden by ID:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to fetch garden',
        message: error.message
      });
    }
  });

  // POST endpoint to add or update a garden record
  router.post('/', async (req, res) => {
    try {
      setCorsHeaders(res, 'POST, OPTIONS');

      const { garden_id, name, private: privateFlag, created_date, edited_date, deleted, created_by, created_by_firebase_id } = req.body;
      const actorUserId = getActorUserId(req);

      if (!garden_id) {
        return res.status(400).json({
          success: false,
          error: 'garden_id is required'
        });
      }

      if (created_date && Number.isNaN(Date.parse(created_date))) {
        return res.status(400).json({
          success: false,
          error: 'created_date must be a valid ISO datetime'
        });
      }

      if (edited_date && Number.isNaN(Date.parse(edited_date))) {
        return res.status(400).json({
          success: false,
          error: 'edited_date must be a valid ISO datetime'
        });
      }

      const createdByFirebaseValue = normalizeOptionalId(created_by_firebase_id ?? created_by);

      if (privateFlag !== undefined && privateFlag !== null && privateFlag !== true && privateFlag !== false && privateFlag !== 'true' && privateFlag !== 'false') {
        return res.status(400).json({
          success: false,
          error: 'private must be a boolean'
        });
      }

      const checkQuery = `
        SELECT garden_id, name, private, created_date, edited_date, deleted, created_by, created_by_firebase_id
        FROM gardens
        WHERE garden_id = $1
      `;
      const existingRecord = await pool.query(checkQuery, [garden_id]);
      const isUpdate = existingRecord.rows.length > 0;

      let existing = null;
      if (isUpdate && existingRecord.rows[0]) {
        existing = existingRecord.rows[0];
      }

      const incomingEditedDate = edited_date ? new Date(edited_date) : null;

      if (isUpdate && existing?.edited_date && incomingEditedDate && incomingEditedDate <= new Date(existing.edited_date)) {
        return res.status(409).json({
          success: false,
          error: 'Stale write conflict',
          conflict: 'incoming edited_date is not newer than server edited_date',
          server_edited_date: existing.edited_date,
          server_record: existing
        });
      }

      const existingDeletedValue = isUpdate ? parseBoolean(existing.deleted) : false;
      const requestedDeletedValue = deleted === undefined ? existingDeletedValue : parseBoolean(deleted);

      const isDeletionStateChange = isUpdate && requestedDeletedValue !== existingDeletedValue;
      if (isDeletionStateChange) {
        const hasOwnershipMarkers = await gardenHasOwnershipMarkers(garden_id, existing.created_by_firebase_id, existing.created_by);
        if (hasOwnershipMarkers) {
          const isAuthorized = await userHasGardenAccess(garden_id, existing.created_by_firebase_id, existing.created_by, actorUserId);
          if (!isAuthorized) {
            return res.status(403).json({
              success: false,
              error: 'Forbidden',
              message: 'Owned garden deletion changes require owner or authorized membership'
            });
          }
        }
      }

      let finalName = name;
      let finalCreatedDate = created_date ? new Date(created_date) : null;
      let finalPrivate = privateFlag;
      
      if (isUpdate && existing) {
        if (finalName === undefined || finalName === null) {
          finalName = existing.name;
        }
        if (!finalCreatedDate) {
          finalCreatedDate = existing.created_date;
        }
        if (finalPrivate === undefined || finalPrivate === null) {
          finalPrivate = existing.private;
        }
      } else {
        if (!finalCreatedDate) {
          finalCreatedDate = new Date();
        }
        if (finalPrivate === undefined || finalPrivate === null) {
          finalPrivate = false;
        }
      }

      const finalDeleted = requestedDeletedValue;
      const finalPrivateBool = parseBoolean(finalPrivate);
      const createdByLegacyValue = null;

      let result;

      if (!isUpdate) {
        const insertQuery = `
          INSERT INTO gardens (garden_id, name, private, created_date, edited_date, deleted, created_by, created_by_firebase_id)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          RETURNING *
        `;
        const insertValues = [
          garden_id,
          finalName,
          finalPrivateBool,
          finalCreatedDate,
          incomingEditedDate || new Date(),
          finalDeleted,
          createdByLegacyValue,
          createdByFirebaseValue
        ];
        result = await pool.query(insertQuery, insertValues);
      } else if (incomingEditedDate) {
        const updateQuery = `
          UPDATE gardens
          SET
            name = $2,
            private = $3,
            edited_date = $4,
            deleted = $5,
            created_by_firebase_id = COALESCE(gardens.created_by_firebase_id, $6)
          WHERE garden_id = $1
            AND (gardens.edited_date IS NULL OR $4 > gardens.edited_date)
          RETURNING *
        `;

        const updateValues = [
          garden_id,
          finalName,
          finalPrivateBool,
          incomingEditedDate,
          finalDeleted,
          createdByFirebaseValue
        ];

        result = await pool.query(updateQuery, updateValues);
        if (result.rowCount === 0) {
          const latest = await pool.query(
            `SELECT garden_id, name, private, created_date, edited_date, deleted, created_by, created_by_firebase_id
             FROM gardens
             WHERE garden_id = $1`,
            [garden_id]
          );

          return res.status(409).json({
            success: false,
            error: 'Stale write conflict',
            conflict: 'incoming edited_date is not newer than server edited_date',
            server_edited_date: latest.rows[0]?.edited_date || null,
            server_record: latest.rows[0] || null
          });
        }
      } else {
        const updateQuery = `
          UPDATE gardens
          SET
            name = $2,
            private = $3,
            edited_date = CURRENT_TIMESTAMP,
            deleted = $4,
            created_by_firebase_id = COALESCE(gardens.created_by_firebase_id, $5)
          WHERE garden_id = $1
          RETURNING *
        `;

        const updateValues = [
          garden_id,
          finalName,
          finalPrivateBool,
          finalDeleted,
          createdByFirebaseValue
        ];

        result = await pool.query(updateQuery, updateValues);
      }

      // Ensure newly created gardens are accessible to their creator.
      if (!isUpdate && result.rows[0]?.created_by_firebase_id) {
        await pool.query(
          `INSERT INTO user_gardens (garden_id, user_id, user_firebase_id)
           SELECT $1, u.id, u.firebase_id
           FROM users u
           WHERE u.firebase_id = $2
           ON CONFLICT (garden_id, user_firebase_id) DO NOTHING`,
          [garden_id, result.rows[0].created_by_firebase_id]
        );
      }

      res.json({
        success: true,
        canonical_tombstone_endpoint: '/api/gardens (POST)',
        message: isUpdate ? 'Garden updated successfully' : 'Garden inserted successfully',
        operation: isUpdate ? 'update' : 'insert',
        inserted: isUpdate ? 0 : 1,
        updated: isUpdate ? 1 : 0,
        data: result.rows[0]
      });

    } catch (error) {
      console.error('Error upserting garden:', error);
      
      res.status(500).json({
        success: false,
        error: 'Failed to insert/update garden',
        message: error.message
      });
    }
  });

  // DELETE endpoint to soft-delete a garden record (tombstone tracking)
  router.delete('/:garden_id', async (req, res) => {
    try {
      setCorsHeaders(res, 'DELETE, OPTIONS');
      // Keep DELETE for compatibility, but POST /api/gardens is canonical for tombstones.
      res.setHeader('X-Canonical-Tombstone-Endpoint', 'POST /api/gardens');

      const { garden_id } = req.params;
      const actorUserId = getActorUserId(req);
      const incomingEditedDate = req.query.edited_date;

      if (incomingEditedDate && Number.isNaN(Date.parse(incomingEditedDate))) {
        return res.status(400).json({
          success: false,
          error: 'edited_date must be a valid ISO datetime'
        });
      }

      const existingResult = await pool.query(
        `SELECT garden_id, name, private, created_date, edited_date, deleted, created_by, created_by_firebase_id
         FROM gardens
         WHERE garden_id = $1`,
        [garden_id]
      );

      if (existingResult.rowCount === 0) {
        return res.status(404).json({
          success: false,
          error: 'Garden not found'
        });
      }

      const existing = existingResult.rows[0];
      const hasOwnershipMarkers = await gardenHasOwnershipMarkers(garden_id, existing.created_by_firebase_id, existing.created_by);
      if (hasOwnershipMarkers) {
        const isAuthorized = await userHasGardenAccess(garden_id, existing.created_by_firebase_id, existing.created_by, actorUserId);
        if (!isAuthorized) {
          return res.status(403).json({
            success: false,
            error: 'Forbidden',
            message: 'Owned garden deletion requires owner or authorized membership'
          });
        }
      }

      const parsedIncomingEditedDate = incomingEditedDate ? new Date(incomingEditedDate) : null;
      if (parsedIncomingEditedDate && existing.edited_date && parsedIncomingEditedDate <= new Date(existing.edited_date)) {
        return res.status(409).json({
          success: false,
          error: 'Stale write conflict',
          conflict: 'incoming edited_date is not newer than server edited_date',
          server_edited_date: existing.edited_date,
          server_record: existing
        });
      }

      // Soft delete - mark as deleted instead of removing
      let result;
      if (parsedIncomingEditedDate) {
        const query = `
          UPDATE gardens
          SET deleted = true, edited_date = CURRENT_TIMESTAMP
          WHERE garden_id = $1
            AND (edited_date IS NULL OR $2 > edited_date)
          RETURNING *
        `;
        result = await pool.query(query, [garden_id, parsedIncomingEditedDate]);

        if (result.rowCount === 0) {
          const latest = await pool.query(
            `SELECT garden_id, name, private, created_date, edited_date, deleted, created_by, created_by_firebase_id
             FROM gardens
             WHERE garden_id = $1`,
            [garden_id]
          );
          return res.status(409).json({
            success: false,
            error: 'Stale write conflict',
            conflict: 'incoming edited_date is not newer than server edited_date',
            server_edited_date: latest.rows[0]?.edited_date || null,
            server_record: latest.rows[0] || null
          });
        }
      } else {
        const query = `
          UPDATE gardens
          SET deleted = true, edited_date = CURRENT_TIMESTAMP
          WHERE garden_id = $1
          RETURNING *
        `;
        result = await pool.query(query, [garden_id]);
      }

      if (result.rowCount === 0) {
        return res.status(404).json({
          success: false,
          error: 'Garden not found'
        });
      }

      res.json({
        success: true,
        message: 'Garden deleted successfully',
        data: result.rows[0]
      });

    } catch (error) {
      console.error('Error deleting garden:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to delete garden',
        message: error.message
      });
    }
  });

  return router;
};
