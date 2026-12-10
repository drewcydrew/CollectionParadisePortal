// API endpoints for user_gardens (garden sharing)

module.exports = function(pool, TABLES, cache) {
  const express = require('express');
  const admin = require('firebase-admin');
  const router = express.Router();
  const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const TEMP_DISABLE_USER_GARDENS_AUTH = String(process.env.TEMP_DISABLE_USER_GARDENS_AUTH || '').toLowerCase() === 'true';

  if (TEMP_DISABLE_USER_GARDENS_AUTH) {
    console.warn('[user-gardens] TEMPORARY auth bypass enabled for testing. Re-enable Firebase auth before production use.');
  }

  function setCorsHeaders(res, methods) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', methods);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }

  function ensureFirebaseAuth() {
    if (admin.apps.length === 0) {
      const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      if (rawServiceAccount) {
        try {
          const serviceAccount = JSON.parse(rawServiceAccount);
          if (serviceAccount.private_key) {
            serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
          }
          admin.initializeApp({
            credential: admin.credential.cert(serviceAccount)
          });
        } catch (error) {
          console.error('user-gardens firebase auth init failed:', error.message);
          admin.initializeApp({
            credential: admin.credential.applicationDefault()
          });
        }
      } else {
        admin.initializeApp({
          credential: admin.credential.applicationDefault()
        });
      }
    }

    return admin.auth();
  }

  async function requireAuthenticatedRequest(req, res, next) {
    if (TEMP_DISABLE_USER_GARDENS_AUTH) {
      req.user = req.user || { uid: 'temp-bypass-user', email: 'temp-bypass@local-test', name: 'Temporary Auth Bypass' };
      return next();
    }

    if (req.method === 'OPTIONS') {
      return next();
    }

    if (req.session && req.session.authenticated) {
      return next();
    }

    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;

    if (!token) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    try {
      const decoded = await ensureFirebaseAuth().verifyIdToken(token);
      req.user = decoded;
      return next();
    } catch (err) {
      return res.status(401).json({ error: 'Authentication required' });
    }
  }

  router.use(requireAuthenticatedRequest);

  // ── GET /api/user-gardens?garden_id=xxx ─────────────────────────────────
  // Returns all shares for a given garden, joined with user details.
  router.get('/', async (req, res) => {
    try {
      setCorsHeaders(res, 'GET, POST, DELETE, OPTIONS');

      const { garden_id } = req.query;

      if (!garden_id || !String(garden_id).trim()) {
        return res.status(400).json({ error: 'Missing required garden_id query parameter.' });
      }

      const result = await pool.query(
        `SELECT
           ug.id,
           ug.user_id,
           ug.user_firebase_id,
           ug.garden_id,
           u.email,
           u.display_name,
           COALESCE(NULLIF(TRIM(u.display_name), ''), NULLIF(TRIM(u.email), ''), ug.user_firebase_id, ug.user_id::text) AS display_label
         FROM user_gardens ug
         LEFT JOIN users u ON u.firebase_id = ug.user_firebase_id
         WHERE ug.garden_id = $1
         ORDER BY COALESCE(NULLIF(TRIM(u.display_name), ''), NULLIF(TRIM(u.email), ''), ug.user_firebase_id, ug.user_id::text)`,
        [String(garden_id).trim()]
      );

      return res.status(200).json(result.rows);
    } catch (err) {
      console.error('user-gardens/list error:', err);
      return res.status(500).json({ error: 'An error occurred while listing garden shares.', details: err.message });
    }
  });

  // ── POST /api/user-gardens ───────────────────────────────────────────────
  // Body: { garden_id, user_id }
  // Shares a garden with a user. Idempotent — duplicate shares are silently ignored.
  router.post('/', async (req, res) => {
    try {
      setCorsHeaders(res, 'GET, POST, DELETE, OPTIONS');

      const { garden_id, user_id } = req.body || {};

      if (!garden_id || !String(garden_id).trim()) {
        return res.status(400).json({ error: 'Missing required garden_id.' });
      }
      if (!user_id || !String(user_id).trim()) {
        return res.status(400).json({ error: 'Missing required user_id.' });
      }

      const normalizedGardenId = String(garden_id).trim();
      const normalizedUserIdentity = String(user_id).trim();

      // Transition behavior: accept Firebase UID first, then fallback to legacy UUID user id.
      let resolvedUser = await pool.query(
        `SELECT id, firebase_id
         FROM users
         WHERE firebase_id = $1
         LIMIT 1`,
        [normalizedUserIdentity]
      );

      if (resolvedUser.rowCount === 0 && UUID_REGEX.test(normalizedUserIdentity)) {
        resolvedUser = await pool.query(
          `SELECT id, firebase_id
           FROM users
           WHERE id = $1::uuid
           LIMIT 1`,
          [normalizedUserIdentity]
        );
      }

      if (resolvedUser.rowCount === 0) {
        return res.status(404).json({
          error: 'User not found for provided identity.',
          user_id: normalizedUserIdentity
        });
      }

      const resolvedFirebaseId = String(resolvedUser.rows[0].firebase_id || '').trim();
      if (!resolvedFirebaseId) {
        return res.status(409).json({
          error: 'Selected user cannot be shared yet because firebase_id is not populated.',
          user_id: normalizedUserIdentity,
          resolved_user_id: resolvedUser.rows[0].id
        });
      }

      const result = await pool.query(
        `INSERT INTO user_gardens (garden_id, user_id, user_firebase_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (garden_id, user_firebase_id) DO NOTHING
         RETURNING id, garden_id, user_id, user_firebase_id`,
        [normalizedGardenId, resolvedUser.rows[0].id, resolvedFirebaseId]
      );

      // If ON CONFLICT suppressed the insert, fetch the existing row
      let share = result.rows[0];
      if (!share) {
        const existing = await pool.query(
          'SELECT id, garden_id, user_id, user_firebase_id FROM user_gardens WHERE garden_id = $1 AND user_firebase_id = $2',
          [normalizedGardenId, resolvedFirebaseId]
        );
        share = existing.rows[0];
      }

      return res.status(200).json({ success: true, share });
    } catch (err) {
      console.error('user-gardens/create error:', err);
      return res.status(500).json({ error: 'An error occurred while sharing the garden.', details: err.message });
    }
  });

  // ── DELETE /api/user-gardens/:id ─────────────────────────────────────────
  // Revokes a share by user_gardens.id (integer PK).
  router.delete('/:id', async (req, res) => {
    try {
      setCorsHeaders(res, 'GET, POST, DELETE, OPTIONS');

      const id = parseInt(req.params.id, 10);
      if (isNaN(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid share id.' });
      }

      const result = await pool.query(
        'DELETE FROM user_gardens WHERE id = $1 RETURNING id',
        [id]
      );

      if (result.rowCount === 0) {
        return res.status(404).json({ error: 'Share not found.' });
      }

      return res.status(200).json({ success: true });
    } catch (err) {
      console.error('user-gardens/delete error:', err);
      return res.status(500).json({ error: 'An error occurred while revoking the share.', details: err.message });
    }
  });

  // ── OPTIONS handler ───────────────────────────────────────────────────────
  router.options('*', (req, res) => {
    setCorsHeaders(res, 'GET, POST, DELETE, OPTIONS');
    res.status(200).end();
  });

  return router;
};
