// routes/book-club-plans.js
// CRUD for book club plans and their assignment rows.

const express = require('express');

module.exports = function (pool, TABLES, cache) {
  const router = express.Router();

  function normalizeText(value, fallback = '') {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed || fallback;
    }
    if (value == null) return fallback;
    return String(value);
  }

  function normalizeOptionalText(value, fallback = null) {
    if (value == null || value === undefined) return fallback;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed || fallback;
    }
    return String(value);
  }

  function normalizeSettings(value) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value;
    }
    return {};
  }

  function normalizeClubs(value) {
    if (Array.isArray(value)) {
      return value.filter(item => item && typeof item === 'object');
    }
    return [];
  }

  function normalizeTitles(value) {
    if (Array.isArray(value)) {
      return value.filter(item => typeof item === 'string' && item.trim());
    }
    return [];
  }

  function normalizePreferences(value) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value;
    }
    return {};
  }

  function normalizeLastAssignment(value) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value;
    }
    return null;
  }

  function normalizeMonthNumber(item) {
    const candidates = [
      item && item.month_number,
      item && item.monthNumber,
      item && item.week_number,
      item && item.weekNumber,
      item && item.weekStart
    ];
    const monthNumber = candidates.find(value => Number.isInteger(value) && value >= 1);
    return monthNumber || 1;
  }

  function normalizeReferenceBarcode(item) {
    return normalizeOptionalText(item && (item.reference_barcode || item.referenceBarcode), null);
  }

  function normalizeAssignments(value, lastAssignment) {
    const assignments = [];
    const source = Array.isArray(value) ? value : [];
    if (source.length > 0) {
      source.forEach((item) => {
        if (!item || typeof item !== 'object') return;
        const monthNumber = normalizeMonthNumber(item);
        assignments.push({
          club_name: normalizeText(item.club_name || item.clubName, ''),
          title: normalizeText(item.title, ''),
          assigned_date: normalizeOptionalText(item.assigned_date || item.assignedDate || item.dateStart, null),
          month_number: monthNumber,
          week_number: monthNumber,
          reference_barcode: normalizeReferenceBarcode(item),
          notes: normalizeOptionalText(item.notes, null)
        });
      });
      return assignments;
    }

    if (lastAssignment && lastAssignment.assignments && typeof lastAssignment.assignments === 'object') {
      Object.entries(lastAssignment.assignments).forEach(([clubName, items]) => {
        (Array.isArray(items) ? items : []).forEach((item) => {
          if (!item || typeof item !== 'object') return;
          const monthNumber = normalizeMonthNumber(item);
          assignments.push({
            club_name: normalizeText(clubName, ''),
            title: normalizeText(item.title, ''),
            assigned_date: normalizeOptionalText(item.dateStart || item.assignedDate || item.assigned_date, null),
            month_number: monthNumber,
            week_number: monthNumber,
            reference_barcode: normalizeReferenceBarcode(item),
            notes: normalizeOptionalText(item.notes, null)
          });
        });
      });
    }

    return assignments;
  }

  function normalizeLastAssignmentFields(value, assignmentRows) {
    const lastAssignment = normalizeLastAssignment(value);
    if (!lastAssignment || !lastAssignment.assignments || typeof lastAssignment.assignments !== 'object') {
      return lastAssignment;
    }

    const barcodeByTitle = new Map();
    assignmentRows.forEach((row) => {
      if (row.title && row.reference_barcode) {
        barcodeByTitle.set(row.title.toLocaleLowerCase(), row.reference_barcode);
      }
    });

    return {
      ...lastAssignment,
      assignments: Object.fromEntries(
        Object.entries(lastAssignment.assignments).map(([clubName, items]) => [
          clubName,
          (Array.isArray(items) ? items : []).map((item) => {
            if (!item || typeof item !== 'object') return item;
            const monthNumber = normalizeMonthNumber(item);
            const titleKey = normalizeText(item.title, '').toLocaleLowerCase();
            const referenceBarcode = normalizeReferenceBarcode(item) || barcodeByTitle.get(titleKey) || null;
            return {
              ...item,
              month_number: monthNumber,
              week_number: monthNumber,
              reference_barcode: referenceBarcode
            };
          })
        ])
      )
    };
  }

  async function savePlanWithAssignments(client, payload, planId) {
    const name = normalizeText(payload.name, 'Untitled book club plan');
    const description = normalizeOptionalText(payload.description, null);
    const status = normalizeText(payload.status, 'draft');
    const settings = normalizeSettings(payload.settings);
    const clubs = normalizeClubs(payload.clubs);
    const titles = normalizeTitles(payload.titles);
    const preferences = normalizePreferences(payload.preferences);
    const rawLastAssignment = normalizeLastAssignment(payload.last_assignment || payload.lastAssignment || null);
    const assignmentRows = normalizeAssignments(payload.assignments || payload.assignmentRows, rawLastAssignment);
    const lastAssignment = normalizeLastAssignmentFields(rawLastAssignment, assignmentRows);
    const version = Number.isInteger(payload.version) ? payload.version : 1;
    const createdBy = payload.created_by || payload.createdBy || null;

    let savedPlan;
    if (planId) {
      const result = await client.query(
        `UPDATE book_club_plans
            SET name = $1,
                description = $2,
                created_by = $3,
                status = $4,
                settings = $5::jsonb,
                clubs = $6::jsonb,
                titles = $7::jsonb,
                preferences = $8::jsonb,
                last_assignment = $9::jsonb,
                version = $10,
                updated_at = NOW()
          WHERE id = $11
         RETURNING id, name, description, created_by, status, created_at, updated_at, settings, clubs, titles, preferences, last_assignment, version`,
        [name, description, createdBy, status, JSON.stringify(settings), JSON.stringify(clubs), JSON.stringify(titles), JSON.stringify(preferences), JSON.stringify(lastAssignment), version, planId]
      );

      if (result.rows.length === 0) {
        throw new Error('Plan not found');
      }
      savedPlan = result.rows[0];
    } else {
      const result = await client.query(
        `INSERT INTO book_club_plans (
            name, description, created_by, status, settings, clubs, titles, preferences, last_assignment, version
          ) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10)
         RETURNING id, name, description, created_by, status, created_at, updated_at, settings, clubs, titles, preferences, last_assignment, version`,
        [name, description, createdBy, status, JSON.stringify(settings), JSON.stringify(clubs), JSON.stringify(titles), JSON.stringify(preferences), JSON.stringify(lastAssignment), version]
      );
      savedPlan = result.rows[0];
    }

    await client.query(`DELETE FROM book_club_plan_assignments WHERE plan_id = $1`, [savedPlan.id]);

    if (assignmentRows.length > 0) {
      const insertValues = assignmentRows.map((row, index) => `($1, $${index * 7 + 2}, $${index * 7 + 3}, $${index * 7 + 4}, $${index * 7 + 5}, $${index * 7 + 6}, $${index * 7 + 7}, $${index * 7 + 8})`).join(', ');
      const params = [savedPlan.id];
      assignmentRows.forEach((row) => {
        params.push(
          row.club_name,
          row.title,
          row.assigned_date || null,
          Number.isInteger(row.month_number) ? row.month_number : 1,
          Number.isInteger(row.week_number) ? row.week_number : 1,
          row.reference_barcode || null,
          row.notes || null
        );
      });
      await client.query(`INSERT INTO book_club_plan_assignments (plan_id, club_name, title, assigned_date, month_number, week_number, reference_barcode, notes) VALUES ${insertValues}`, params);
    }

    return savedPlan;
  }

  async function handleSave(req, res, mode) {
    const body = req.body || {};
    const planId = mode === 'update' ? Number.parseInt(req.params.id, 10) : null;

    if (mode === 'update' && (!Number.isInteger(planId) || planId <= 0)) {
      return res.status(400).json({ error: 'id must be a positive integer' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const savedPlan = await savePlanWithAssignments(client, body, planId);
      await client.query('COMMIT');
      return res.status(mode === 'create' ? 201 : 200).json({ plan: savedPlan, assignments: [] });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('book-club-plans save error:', error);
      return res.status(500).json({ error: 'Database error', detail: error.message });
    } finally {
      client.release();
    }
  }

  router.get('/', async (req, res) => {
    try {
      const result = await pool.query(`
        SELECT id, name, description, created_by, status, created_at, updated_at, settings, clubs, titles, preferences, last_assignment, version
          FROM book_club_plans
         ORDER BY updated_at DESC, id DESC
      `);
      return res.json({ plans: result.rows, total: result.rows.length });
    } catch (error) {
      console.error('book-club-plans GET / error:', error);
      return res.status(500).json({ error: 'Database error', detail: error.message });
    }
  });

  router.get('/:id', async (req, res) => {
    const parsedId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      return res.status(400).json({ error: 'id must be a positive integer' });
    }

    try {
      const result = await pool.query(`
        SELECT id, name, description, created_by, status, created_at, updated_at, settings, clubs, titles, preferences, last_assignment, version
          FROM book_club_plans
         WHERE id = $1
      `, [parsedId]);

      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Plan not found' });
      }

      return res.json({ plan: result.rows[0] });
    } catch (error) {
      console.error('book-club-plans GET /:id error:', error);
      return res.status(500).json({ error: 'Database error', detail: error.message });
    }
  });

  router.post('/', async (req, res) => {
    return handleSave(req, res, 'create');
  });

  router.put('/:id', async (req, res) => {
    return handleSave(req, res, 'update');
  });

  router.delete('/:id', async (req, res) => {
    const parsedId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      return res.status(400).json({ error: 'id must be a positive integer' });
    }

    let client;
    let transactionStarted = false;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      transactionStarted = true;
      await client.query(`DELETE FROM book_club_plan_assignments WHERE plan_id = $1`, [parsedId]);
      const result = await client.query(`DELETE FROM book_club_plans WHERE id = $1 RETURNING id`, [parsedId]);
      if (result.rows.length === 0) {
        await client.query('ROLLBACK');
        transactionStarted = false;
        return res.status(404).json({ error: 'Plan not found' });
      }
      await client.query('COMMIT');
      transactionStarted = false;
      return res.json({ deleted: true, id: parsedId });
    } catch (error) {
      if (client && transactionStarted) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          console.error('book-club-plans DELETE rollback error:', rollbackError);
        }
      }
      console.error('book-club-plans DELETE /:id error:', error);
      return res.status(500).json({ error: 'Database error', detail: error.message });
    } finally {
      if (client) client.release();
    }
  });

  return router;
};
