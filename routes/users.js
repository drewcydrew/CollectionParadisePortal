const express = require('express');
const firebaseAdmin = require('firebase-admin');
const {
  DISPLAY_NAME_MAX_LENGTH,
  normalizeOptionalEmail,
  normalizeOptionalDisplayName,
  provisionMissingTenantUsers
} = require('../lib/tenant-user-directory');

function normalizeOptionalText(value) {
  if (value === undefined || value === null) {
    return null;
  }

  const normalized = String(value).trim();
  return normalized === '' ? null : normalized;
}

function isUserInactive(userRow) {
  if (!userRow) {
    return false;
  }
  return userRow.is_active === false || userRow.deleted_at !== null;
}

async function getValidTenantFirebaseIds(firebaseFirestore, tenantId) {
  if (!firebaseFirestore || !tenantId) {
    return [];
  }

  const tenantMembershipSnapshot = await firebaseFirestore
    .collectionGroup('tenants')
    .where('tenantId', '==', tenantId)
    .get();

  const validIds = [];
  for (const membershipDocument of tenantMembershipSnapshot.docs) {
    const membership = membershipDocument.data() || {};
    if (membership.active === false) {
      continue;
    }

    const userDocument = membershipDocument.ref.parent?.parent;
    if (!userDocument || !userDocument.id) {
      continue;
    }

    validIds.push(String(userDocument.id));
  }

  return [...new Set(validIds)];
}

module.exports = function(pool, TABLES, cache, firebaseFirestore) {
  const router = express.Router();

  function getSessionFirebaseId(req) {
    const sessionUserId = req.session?.firebase?.uid || req.session?.userId || req.session?.user_id || req.session?.user?.id || null;
    if (!sessionUserId) {
      return null;
    }
    return String(sessionUserId).trim() || null;
  }

  function getCurrentTenantId() {
    const configuredTenantId = String(process.env.TENANT_ID || process.env.DEFAULT_TENANT_ID || 'Demo').trim();
    return configuredTenantId || 'Demo';
  }

  function getBearerToken(req) {
    const authHeader = req.headers?.authorization || req.headers?.Authorization;
    if (typeof authHeader !== 'string') {
      return null;
    }

    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    return match ? match[1].trim() : null;
  }

  async function resolveAuthenticatedFirebaseIdentity(req) {
    const sessionFirebaseId = getSessionFirebaseId(req);
    if (req.session?.authenticated && sessionFirebaseId) {
      const tenantId = req.session?.tenancy?.id || getCurrentTenantId();
      req.session.tenancy = req.session.tenancy || {};
      req.session.tenancy.id = tenantId;
      return {
        authenticated: true,
        firebaseId: sessionFirebaseId,
        tenantId
      };
    }

    const bearerToken = getBearerToken(req);
    if (!bearerToken) {
      return {
        authenticated: false,
        reason: 'missing-authentication'
      };
    }

    try {
      if (firebaseAdmin.apps.length === 0) {
        firebaseAdmin.initializeApp({
          credential: firebaseAdmin.credential.applicationDefault()
        });
      }

      const decodedToken = await firebaseAdmin.auth().verifyIdToken(bearerToken);
      const firebaseId = String(decodedToken.uid || '').trim();
      if (!firebaseId) {
        throw new Error('No Firebase UID found in bearer token.');
      }

      req.session = req.session || {};
      req.session.authenticated = true;
      req.session.firebase = {
        uid: firebaseId,
        email: decodedToken.email || null,
        name: decodedToken.name || null
      };
      const tenantId = getCurrentTenantId();
      req.session.tenancy = req.session.tenancy || {};
      req.session.tenancy.id = tenantId;

      return {
        authenticated: true,
        firebaseId,
        tenantId
      };
    } catch (err) {
      return {
        authenticated: false,
        reason: 'invalid-bearer-token',
        details: err.message
      };
    }
  }

  // ── GET /api/users ──────────────────────────────────────────────────────
  // Returns only the users who are still valid for the current Firebase tenancy.
  // Postgres remains the source of share metadata, but Firebase membership is the validity gate.
  router.get('/', async (req, res) => {
    const authContext = await resolveAuthenticatedFirebaseIdentity(req);
    if (!authContext.authenticated) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required for the current tenancy.',
        details: authContext.details || null
      });
    }

    const tenantId = authContext.tenantId || req.session?.tenancy?.id || getCurrentTenantId();

    if (!firebaseFirestore) {
      return res.status(500).json({
        success: false,
        error: 'Firebase tenancy validation is unavailable.'
      });
    }

    try {
      const validFirebaseIds = await getValidTenantFirebaseIds(firebaseFirestore, tenantId);
      if (validFirebaseIds.length === 0) {
        return res.status(200).json([]);
      }

      // Selects every row for the members, deactivated ones included, so
      // members with no row at all can be told apart from deactivated ones.
      const selectMemberRows = () => pool.query(
        `SELECT
           id,
           firebase_id,
           email,
           display_name,
           COALESCE(NULLIF(TRIM(display_name), ''), NULLIF(TRIM(email), ''), firebase_id, id::text) AS display_label,
           (COALESCE(is_active, true) = true AND deleted_at IS NULL) AS is_listed
         FROM users
         WHERE firebase_id = ANY($1)
         ORDER BY COALESCE(NULLIF(TRIM(display_name), ''), NULLIF(TRIM(email), ''), firebase_id, id::text)`,
        [validFirebaseIds]
      );
      // Deactivated rows stay deactivated and are simply left out of the list.
      const toListedUsers = (rows) => rows
        .filter((row) => row.is_listed)
        .map(({ is_listed: _isListed, ...user }) => user);

      let memberRows = (await selectMemberRows()).rows;
      const existingIds = new Set(memberRows.map((row) => String(row.firebase_id)));
      const absentFirebaseIds = validFirebaseIds.filter((firebaseId) => !existingIds.has(firebaseId));

      // Members with no row at all are added from their Firestore profile.
      let addedCount = 0;
      if (absentFirebaseIds.length > 0) {
        try {
          const { provisioned, skipped } = await provisionMissingTenantUsers({
            pool,
            firestore: firebaseFirestore,
            firebaseIds: absentFirebaseIds
          });
          console.log('[users/list] Added missing tenant members', {
            tenantId,
            added: provisioned.length,
            skipped
          });
          addedCount = provisioned.length;
        } catch (provisionError) {
          // Show everyone who already has a row rather than failing the list.
          console.error('[users/list] Failed to add missing tenant members', {
            tenantId,
            absentFirebaseIds,
            error: provisionError.message
          });
        }
      }

      if (addedCount > 0) {
        memberRows = (await selectMemberRows()).rows;
      }

      return res.status(200).json(toListedUsers(memberRows));
    } catch (err) {
      console.error('users/list error:', err);
      return res.status(500).json({
        success: false,
        error: 'An error occurred while listing valid tenant users.',
        details: err.message
      });
    }
  });

  // ── GET /api/users/me ───────────────────────────────────────────────────
  // Returns profile information for the authenticated session user.
  router.get('/me', async (req, res) => {
    const authContext = await resolveAuthenticatedFirebaseIdentity(req);
    if (!authContext.authenticated) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required',
        details: authContext.details || null
      });
    }

    const firebaseId = authContext.firebaseId;

    try {
      const result = await pool.query(
        `SELECT
           id,
           firebase_id,
           email,
           display_name,
           created_at,
           is_active,
           deleted_at,
           COALESCE(NULLIF(TRIM(display_name), ''), NULLIF(TRIM(email), ''), firebase_id) AS display_label
         FROM users
         WHERE firebase_id = $1
         LIMIT 1`,
        [firebaseId]
      );

      if (result.rowCount === 0) {
        return res.status(404).json({
          success: false,
          error: 'User profile not found',
          data: {
            firebase_id: firebaseId,
            email: req.session?.firebase?.email || null,
            display_name: req.session?.firebase?.name || null,
            display_label: req.session?.firebase?.name || req.session?.firebase?.email || firebaseId
          }
        });
      }

      const profile = result.rows[0];
      if (isUserInactive(profile)) {
        return res.status(403).json({
          success: false,
          error: 'Account is deactivated'
        });
      }

      const { is_active: _isActive, deleted_at: _deletedAt, ...safeProfile } = profile;

      return res.status(200).json({
        success: true,
        data: safeProfile
      });
    } catch (err) {
      console.error('users/me error:', err);
      return res.status(500).json({
        success: false,
        error: 'An error occurred while loading the current user.',
        details: err.message
      });
    }
  });

  // ── PATCH /api/users/me ────────────────────────────────────────────────
  // Updates display_name for the authenticated session user only.
  router.patch('/me', async (req, res) => {
    const authContext = await resolveAuthenticatedFirebaseIdentity(req);
    if (!authContext.authenticated) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required',
        details: authContext.details || null
      });
    }

    const firebaseId = authContext.firebaseId;
    const body = req.body || {};
    if (!Object.prototype.hasOwnProperty.call(body, 'display_name')) {
      return res.status(400).json({
        success: false,
        error: 'display_name is required in request body'
      });
    }

    const normalizedDisplayName = normalizeOptionalDisplayName(body.display_name);
    if (typeof normalizedDisplayName === 'string' && normalizedDisplayName.length > DISPLAY_NAME_MAX_LENGTH) {
      return res.status(400).json({
        success: false,
        error: `display_name must be ${DISPLAY_NAME_MAX_LENGTH} characters or fewer`
      });
    }

    if (body.display_name !== null && body.display_name !== undefined && typeof body.display_name !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'display_name must be a string or null'
      });
    }

    try {
      const userState = await pool.query(
        `SELECT id, is_active, deleted_at
         FROM users
         WHERE firebase_id = $1
         LIMIT 1`,
        [firebaseId]
      );

      if (userState.rowCount === 0) {
        return res.status(404).json({
          success: false,
          error: 'User profile not found'
        });
      }

      if (isUserInactive(userState.rows[0])) {
        return res.status(403).json({
          success: false,
          error: 'Account is deactivated'
        });
      }

      const result = await pool.query(
        `UPDATE users
         SET display_name = $1
         WHERE firebase_id = $2
         RETURNING
           id,
           firebase_id,
           email,
           display_name,
           created_at,
           COALESCE(NULLIF(TRIM(display_name), ''), NULLIF(TRIM(email), ''), firebase_id) AS display_label`,
        [normalizedDisplayName, firebaseId]
      );

      if (result.rowCount === 0) {
        return res.status(404).json({
          success: false,
          error: 'User profile not found'
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Display name updated successfully.',
        data: result.rows[0]
      });
    } catch (err) {
      console.error('users/me patch error:', err);
      return res.status(500).json({
        success: false,
        error: 'An error occurred while updating display name.',
        details: err.message
      });
    }
  });

  // ── POST /api/users/me/deactivate ──────────────────────────────────────
  // Soft-deactivates the authenticated session user for testing flows.
  router.post('/me/deactivate', async (req, res) => {
    const authContext = await resolveAuthenticatedFirebaseIdentity(req);
    if (!authContext.authenticated) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required',
        details: authContext.details || null
      });
    }

    const firebaseId = authContext.firebaseId;

    try {
      const deactivateResult = await pool.query(
        `UPDATE users
         SET is_active = false,
             deleted_at = CURRENT_TIMESTAMP
         WHERE firebase_id = $1
           AND COALESCE(is_active, true) = true
           AND deleted_at IS NULL
         RETURNING id, firebase_id, is_active, deleted_at`,
        [firebaseId]
      );

      if (deactivateResult.rowCount > 0) {
        return res.status(200).json({
          success: true,
          message: 'User deactivated successfully.',
          data: deactivateResult.rows[0]
        });
      }

      const existingUser = await pool.query(
        `SELECT id, firebase_id, is_active, deleted_at
         FROM users
         WHERE firebase_id = $1
         LIMIT 1`,
        [firebaseId]
      );

      if (existingUser.rowCount === 0) {
        return res.status(404).json({
          success: false,
          error: 'User profile not found'
        });
      }

      if (isUserInactive(existingUser.rows[0])) {
        return res.status(409).json({
          success: false,
          error: 'Account is already deactivated',
          data: {
            id: existingUser.rows[0].id,
            firebase_id: existingUser.rows[0].firebase_id
          }
        });
      }

      return res.status(500).json({
        success: false,
        error: 'Failed to deactivate account'
      });
    } catch (err) {
      console.error('users/me deactivate error:', err);
      return res.status(500).json({
        success: false,
        error: 'An error occurred while deactivating the current user.',
        details: err.message
      });
    }
  });

  // ── POST /api/users/provision ───────────────────────────────────────────
  // Body: { id, email?, display_name?, provider_uid? }
  // `id` is the Firebase UID (canonical). `provider_uid` is accepted temporarily for backward compatibility.
  // If a matching user was previously deactivated, provisioning will reactivate it.
  router.post('/provision', async (req, res) => {
    try {
      const { id, email, display_name, provider_uid } = req.body || {};
      const normalizedEmail = normalizeOptionalEmail(email);
      if (normalizedEmail && normalizedEmail.error) {
        return res.status(400).json({ error: normalizedEmail.error });
      }

      const normalizedDisplayName = normalizeOptionalDisplayName(display_name);
      const normalizedId = normalizeOptionalText(id);
      const normalizedProviderUid = normalizeOptionalText(provider_uid);
      const firebaseId = normalizedId || normalizedProviderUid;

      if (!firebaseId) {
        return res.status(400).json({
          error: 'id is required and must contain a Firebase UID. Temporary fallback: provider_uid.'
        });
      }

      const result = await pool.query(
        `INSERT INTO users (firebase_id, email, display_name)
         VALUES ($1, $2, $3)
         ON CONFLICT (firebase_id)
         DO UPDATE SET
           email = EXCLUDED.email,
           display_name = EXCLUDED.display_name,
           is_active = true,
           deleted_at = NULL
         RETURNING
           id,
           firebase_id,
           email,
           display_name,
           created_at,
           COALESCE(NULLIF(TRIM(display_name), ''), NULLIF(TRIM(email), ''), firebase_id) AS display_label`,
        [firebaseId, normalizedEmail, normalizedDisplayName]
      );

      if (result.rowCount === 0) {
        return res.status(500).json({
          success: false,
          error: 'User provisioning failed unexpectedly.',
          details: 'No row was inserted or updated during provisioning.'
        });
      }

      return res.status(201).json({
        success: true,
        message: 'User provisioned successfully (Firebase ID mode).',
        data: result.rows[0]
      });
    } catch (err) {
      console.error('users/provision error:', err);

      if (err.code === '42703') {
        return res.status(500).json({
          error: 'Users schema is missing firebase_id column. Apply users_firebase_id_phase1.sql.',
          details: err.message,
        });
      }

      if (err.code === '22P02') {
        return res.status(400).json({
          error: 'Invalid identifier format in provisioning request.',
          hint: 'Send Firebase UID in body.id.',
          details: err.message,
        });
      }

      return res.status(500).json({
        error: 'An error occurred while provisioning the user.',
        details: err.message,
      });
    }
  });

  // ── Deprecated: local auth has moved to third-party provider ────────────
  router.post('/register', (req, res) => {
    return res.status(410).json({
      error: 'Deprecated endpoint. Account registration is managed by the external authentication provider.'
    });
  });

  router.post('/login', (req, res) => {
    return res.status(410).json({
      error: 'Deprecated endpoint. Login is managed by the external authentication provider.'
    });
  });

  return router;
};
