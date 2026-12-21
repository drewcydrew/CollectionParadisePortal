// Keeps the Postgres users table in step with Firestore tenant membership.

const DISPLAY_NAME_MAX_LENGTH = 120;
const PROFILE_READ_CHUNK_SIZE = 100;

// Basic email format check — not RFC-exhaustive, catches obvious mistakes
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeOptionalEmail(email) {
  if (email === undefined || email === null || String(email).trim() === '') {
    return null;
  }

  const normalized = String(email).trim().toLowerCase();
  if (!EMAIL_RE.test(normalized)) {
    return { error: 'If provided, email must be a valid email address.' };
  }

  return normalized;
}

function normalizeOptionalDisplayName(displayName) {
  if (displayName === undefined || displayName === null) {
    return null;
  }

  const normalized = String(displayName).trim();
  return normalized === '' ? null : normalized;
}

function chunk(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

// Builds a users row from a Firestore profile, or the reason it cannot be used.
// Mirrors the sign-in checks in server.js getFirebaseUserTenantAccess, so only
// people who could sign in are added.
function profileToUserRow(firebaseId, snapshot) {
  if (!snapshot || !snapshot.exists) {
    return { skipped: 'profile-not-found' };
  }

  const profile = snapshot.data() || {};
  if (profile.userId && String(profile.userId).trim() !== firebaseId) {
    return { skipped: 'profile-mismatch' };
  }

  const email = normalizeOptionalEmail(profile.email);
  const displayName = typeof profile.displayName === 'string'
    ? normalizeOptionalDisplayName(profile.displayName)
    : null;

  return {
    row: {
      firebaseId,
      // An invalid email is dropped rather than blocking the row.
      email: typeof email === 'string' ? email : null,
      displayName: displayName ? displayName.slice(0, DISPLAY_NAME_MAX_LENGTH) : null
    }
  };
}

// Creates users rows for tenant members that have none, from their Firestore
// profile (users/{uid}). Existing rows are never changed or reactivated.
async function provisionMissingTenantUsers({ pool, firestore, firebaseIds }) {
  const ids = [...new Set((firebaseIds || []).map((id) => String(id).trim()).filter(Boolean))];
  const skipped = [];
  const rows = [];

  for (const idChunk of chunk(ids, PROFILE_READ_CHUNK_SIZE)) {
    const refs = idChunk.map((id) => firestore.collection('users').doc(id));
    const snapshots = await firestore.getAll(...refs);

    idChunk.forEach((firebaseId, index) => {
      const result = profileToUserRow(firebaseId, snapshots[index]);
      if (result.skipped) {
        skipped.push({ firebaseId, reason: result.skipped });
      } else {
        rows.push(result.row);
      }
    });
  }

  if (rows.length === 0) {
    return { provisioned: [], skipped };
  }

  const insertResult = await pool.query(
    `INSERT INTO users (firebase_id, email, display_name)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[])
     ON CONFLICT (firebase_id) DO NOTHING
     RETURNING firebase_id`,
    [
      rows.map((row) => row.firebaseId),
      rows.map((row) => row.email),
      rows.map((row) => row.displayName)
    ]
  );

  return {
    provisioned: insertResult.rows.map((row) => String(row.firebase_id)),
    skipped
  };
}

module.exports = {
  DISPLAY_NAME_MAX_LENGTH,
  EMAIL_RE,
  normalizeOptionalEmail,
  normalizeOptionalDisplayName,
  provisionMissingTenantUsers
};
