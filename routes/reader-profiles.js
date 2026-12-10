const express = require('express');

const MAX_PROFILE_NAME_LENGTH = 255;
const MAX_SUBTOPICS = 20;
const MAX_SCOPE_CODES = 100;

class ValidationError extends Error {}

function normalizeName(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ValidationError('name is required.');
  }
  const name = value.trim();
  if (name.length > MAX_PROFILE_NAME_LENGTH) {
    throw new ValidationError(`name must be ${MAX_PROFILE_NAME_LENGTH} characters or fewer.`);
  }
  return name;
}

function normalizeCodes(value, field, { required = false } = {}) {
  if (value === undefined) {
    if (required) {
      throw new ValidationError(`details.${field} must contain at least one collection code.`);
    }
    return undefined;
  }
  if (!Array.isArray(value) || value.some(code => typeof code !== 'string')) {
    throw new ValidationError(`details.${field} must be an array of text codes.`);
  }
  const codes = [...new Set(value.map(code => code.trim()).filter(Boolean))];
  if (codes.length > MAX_SCOPE_CODES || codes.some(code => code.length > 50)) {
    throw new ValidationError(`details.${field} must contain at most ${MAX_SCOPE_CODES} codes, each 50 characters or fewer.`);
  }
  if (required && codes.length === 0) {
    throw new ValidationError('details.collectionCodes must contain at least one collection code.');
  }
  return codes;
}

function normalizeDetails(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError('details must be a reader profile object.');
  }

  const summary = value.summary === undefined ? '' : value.summary;
  if (typeof summary !== 'string' || summary.length > 2000) {
    throw new ValidationError('details.summary must be text of 2,000 characters or fewer.');
  }
  if (!Array.isArray(value.subtopics) || value.subtopics.length === 0 || value.subtopics.length > MAX_SUBTOPICS) {
    throw new ValidationError(`details.subtopics must contain between 1 and ${MAX_SUBTOPICS} entries.`);
  }

  const subtopics = value.subtopics.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new ValidationError(`details.subtopics[${index}] must be an object.`);
    }
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    const percent = Number(entry.percent);
    const description = entry.description === undefined ? '' : entry.description;
    if (!name || name.length > 100) {
      throw new ValidationError(`details.subtopics[${index}].name is required and must be 100 characters or fewer.`);
    }
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
      throw new ValidationError(`details.subtopics[${index}].percent must be between 0 and 100.`);
    }
    if (typeof description !== 'string' || description.length > 500) {
      throw new ValidationError(`details.subtopics[${index}].description must be text of 500 characters or fewer.`);
    }
    return { name, percent, description: description.trim() };
  });

  const details = { summary: summary.trim(), subtopics };
  const libraryCodes = normalizeCodes(value.libraryCodes, 'libraryCodes');
  const collectionCodes = normalizeCodes(value.collectionCodes, 'collectionCodes', { required: true });
  if (libraryCodes !== undefined) details.libraryCodes = libraryCodes;
  if (collectionCodes !== undefined) details.collectionCodes = collectionCodes;
  for (const field of ['readerCharacteristics', 'circulationInsights', 'collectionGaps']) {
    const entries = value[field] === undefined ? [] : value[field];
    if (!Array.isArray(entries) || entries.some(entry => typeof entry !== 'string' || entry.length > 500)) {
      throw new ValidationError(`details.${field} must be an array of text entries, each 500 characters or fewer.`);
    }
    details[field] = entries.map(entry => entry.trim()).filter(Boolean);
  }
  return details;
}

function parseId(value) {
  if (!/^[1-9]\d*$/.test(String(value))) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

module.exports = function createReaderProfilesRouter(pool) {
  const router = express.Router();

  async function writeWithUniqueName(name, excludedId, writeQuery, writeParams) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('reader_profiles_name_unique')::bigint)");
      const duplicate = await client.query(
        `SELECT id FROM reader_profiles
         WHERE LOWER(BTRIM(name)) = LOWER($1)
           AND ($2::integer IS NULL OR id <> $2)
         LIMIT 1`,
        [name, excludedId]
      );
      if (duplicate.rows.length > 0) {
        await client.query('ROLLBACK');
        return { conflict: true };
      }

      const result = await client.query(writeQuery, writeParams);
      await client.query('COMMIT');
      return { conflict: false, row: result.rows[0] || null };
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('reader-profiles transaction rollback failed:', rollbackError);
      }
      throw error;
    } finally {
      client.release();
    }
  }

  router.get('/', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, name FROM reader_profiles ORDER BY LOWER(name), id`
      );
      return res.json({ profiles: result.rows });
    } catch (error) {
      console.error('reader-profiles GET / error:', error);
      return res.status(500).json({ error: 'Could not load reader profiles.' });
    }
  });

  router.get('/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'A valid profile ID is required.' });

    try {
      const result = await pool.query(
        `SELECT id, name, details FROM reader_profiles WHERE id = $1`,
        [id]
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Reader profile not found.' });
      }
      return res.json({ profile: result.rows[0] });
    } catch (error) {
      console.error('reader-profiles GET /:id error:', error);
      return res.status(500).json({ error: 'Could not load the reader profile.' });
    }
  });

  router.post('/', async (req, res) => {
    let name;
    let details;
    try {
      name = normalizeName(req.body?.name);
      details = normalizeDetails(req.body?.details);
    } catch (error) {
      if (!(error instanceof ValidationError)) {
        console.error('reader-profiles POST validation error:', error);
        return res.status(500).json({ error: 'Could not validate the reader profile.' });
      }
      return res.status(400).json({ error: error.message });
    }

    try {
      const result = await writeWithUniqueName(
        name,
        null,
        `INSERT INTO reader_profiles (name, details) VALUES ($1, $2::json) RETURNING id, name, details`,
        [name, JSON.stringify(details)]
      );
      if (result.conflict) {
        return res.status(409).json({ error: 'A reader profile with this name already exists.' });
      }
      return res.status(201).json({ profile: result.row });
    } catch (error) {
      console.error('reader-profiles POST / error:', error);
      return res.status(500).json({ error: 'Could not save the reader profile.' });
    }
  });

  router.put('/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'A valid profile ID is required.' });

    let name;
    let details;
    try {
      name = normalizeName(req.body?.name);
      details = normalizeDetails(req.body?.details);
    } catch (error) {
      if (!(error instanceof ValidationError)) {
        console.error('reader-profiles PUT validation error:', error);
        return res.status(500).json({ error: 'Could not validate the reader profile.' });
      }
      return res.status(400).json({ error: error.message });
    }

    try {
      const result = await writeWithUniqueName(
        name,
        id,
        `UPDATE reader_profiles SET name = $1, details = $2::json WHERE id = $3 RETURNING id, name, details`,
        [name, JSON.stringify(details), id]
      );
      if (result.conflict) {
        return res.status(409).json({ error: 'A reader profile with this name already exists.' });
      }
      if (!result.row) return res.status(404).json({ error: 'Reader profile not found.' });
      return res.json({ profile: result.row });
    } catch (error) {
      console.error('reader-profiles PUT /:id error:', error);
      return res.status(500).json({ error: 'Could not update the reader profile.' });
    }
  });

  return router;
};
