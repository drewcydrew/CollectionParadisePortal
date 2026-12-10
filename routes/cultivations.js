// API endpoint for saved_cultivations management

module.exports = function(pool, TABLES, cache) {
  const express = require('express');
  const router = express.Router();

  // GET endpoint to fetch cultivations for a garden
  router.get('/', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const includeDeleted = req.query.includeDeleted === 'true';
      const gardenId = req.query.garden;
      const mode = req.query.mode;
      const sinceTimestamp = req.query.since; // ISO datetime for delta sync

      if (sinceTimestamp && Number.isNaN(Date.parse(sinceTimestamp))) {
        return res.status(400).json({ error: '`since` must be a valid ISO datetime' });
      }

      let query = `
        SELECT
          cultivation_id,
          garden_id,
          name,
          mode,
          library_code,
          collection_code,
          bisac_code,
          author,
          title,
          subject,
          filter_params,
          created_date,
          edited_date,
          deleted
        FROM saved_cultivations
      `;

      const whereConditions = [];
      const queryParams = [];

      if (!includeDeleted) {
        whereConditions.push('(deleted = false OR deleted IS NULL)');
      }
      if (gardenId) {
        queryParams.push(gardenId);
        whereConditions.push(`garden_id = $${queryParams.length}`);
      }
      if (mode) {
        queryParams.push(mode);
        whereConditions.push(`mode = $${queryParams.length}`);
      }
      if (sinceTimestamp) {
        queryParams.push(sinceTimestamp);
        // COALESCE ensures newly-created records with no edited_date are included
        whereConditions.push(`COALESCE(edited_date, created_date) >= $${queryParams.length}`);
      }

      if (whereConditions.length > 0) {
        query += ' WHERE ' + whereConditions.join(' AND ');
      }

      query += ' ORDER BY edited_date DESC NULLS LAST';

      const result = await pool.query(query, queryParams);
      res.json(result.rows);

    } catch (error) {
      console.error('Error fetching cultivations:', error);
      res.status(500).json({
        error: 'Failed to fetch cultivations',
        message: error.message
      });
    }
  });

  // GET endpoint to get count of total cultivation records
  router.get('/count', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');

      const includeDeleted = req.query.includeDeleted === 'true';
      const gardenId = req.query.garden;

      const whereConditions = [];
      const queryParams = [];

      if (!includeDeleted) {
        whereConditions.push('(deleted = false OR deleted IS NULL)');
      }
      if (gardenId) {
        queryParams.push(gardenId);
        whereConditions.push(`garden_id = $${queryParams.length}`);
      }

      let query = 'SELECT COUNT(*) as total FROM saved_cultivations';
      if (whereConditions.length > 0) {
        query += ' WHERE ' + whereConditions.join(' AND ');
      }

      const result = await pool.query(query, queryParams);
      res.json({
        total: parseInt(result.rows[0].total)
      });

    } catch (error) {
      console.error('Error fetching cultivations count:', error);
      res.status(500).json({
        error: 'Failed to fetch cultivations count',
        message: error.message
      });
    }
  });

  // POST endpoint to add or update a cultivation record
  router.post('/', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const {
        cultivation_id,
        garden_id,
        name,
        mode,
        library_code,
        collection_code,
        bisac_code,
        author,
        title,
        subject,
        filter_params,
        created_date,
        edited_date,
        deleted
      } = req.body;

      // Validate required fields
      if (!cultivation_id) {
        return res.status(400).json({ success: false, error: 'cultivation_id is required' });
      }
      if (!garden_id) {
        return res.status(400).json({ success: false, error: 'garden_id is required' });
      }

      const validModes = ['weeding', 'find', 'transfer'];
      if (mode && !validModes.includes(mode)) {
        return res.status(400).json({
          success: false,
          error: `Invalid mode. Must be one of: ${validModes.join(', ')}`
        });
      }

      if (created_date && Number.isNaN(Date.parse(created_date))) {
        return res.status(400).json({ success: false, error: 'created_date must be a valid ISO datetime' });
      }
      if (edited_date && Number.isNaN(Date.parse(edited_date))) {
        return res.status(400).json({ success: false, error: 'edited_date must be a valid ISO datetime' });
      }

      // Clock skew: reject timestamps more than 5 minutes in the future
      const CLOCK_SKEW_MS = 5 * 60 * 1000;
      if (edited_date && new Date(edited_date).getTime() > Date.now() + CLOCK_SKEW_MS) {
        return res.status(400).json({
          success: false,
          error: 'Clock skew detected: edited_date is more than 5 minutes in the future'
        });
      }

      // Validate filter_params is valid JSON if provided
      if (filter_params !== undefined && filter_params !== null) {
        try {
          if (typeof filter_params === 'string') {
            JSON.parse(filter_params);
          }
        } catch (e) {
          return res.status(400).json({ success: false, error: 'filter_params must be valid JSON' });
        }
      }

      // Check if record already exists
      const checkResult = await pool.query(
        'SELECT * FROM saved_cultivations WHERE cultivation_id = $1',
        [cultivation_id]
      );
      const isUpdate = checkResult.rows.length > 0;
      const existing = isUpdate ? checkResult.rows[0] : null;

      // Conflict detection (server-wins): reject if the incoming edited_date is
      // strictly older than the server's current edited_date
      if (isUpdate && edited_date && existing.edited_date) {
        const incomingTs = new Date(edited_date).getTime();
        const serverTs = new Date(existing.edited_date).getTime();
        if (incomingTs < serverTs) {
          return res.status(409).json({
            success: false,
            error: 'Conflict: incoming record is older than the server record',
            conflict: {
              cultivation_id,
              incoming_edited_date: edited_date,
              server_edited_date: existing.edited_date
            },
            server_data: existing
          });
        }
      }

      // Preserve existing values for fields not provided on update
      const finalName       = name       ?? existing?.name       ?? '';
      const finalMode       = mode       ?? existing?.mode       ?? 'weeding';
      const finalLibCode    = library_code    !== undefined ? library_code    : existing?.library_code    ?? null;
      const finalColCode    = collection_code !== undefined ? collection_code : existing?.collection_code ?? null;
      const finalBisacCode  = bisac_code      !== undefined ? bisac_code      : existing?.bisac_code      ?? null;
      const finalAuthor     = author     !== undefined ? author     : existing?.author     ?? null;
      const finalTitle      = title      !== undefined ? title      : existing?.title      ?? null;
      const finalSubject    = subject    !== undefined ? subject    : existing?.subject    ?? null;
      const finalParams     = filter_params !== undefined ? (typeof filter_params === 'string' ? filter_params : JSON.stringify(filter_params)) : (existing?.filter_params ?? null);
      const finalCreated    = created_date ? new Date(created_date) : (existing?.created_date ?? new Date());
      const finalEdited     = edited_date  ? new Date(edited_date)  : null;
      const finalDeleted    = deleted  !== undefined ? deleted  : (existing?.deleted ?? false);
      const finalGardenId   = garden_id ?? existing?.garden_id;

      const upsertQuery = `
        INSERT INTO saved_cultivations (
          cultivation_id, garden_id, name, mode,
          library_code, collection_code, bisac_code,
          author, title, subject, filter_params,
          created_date, edited_date, deleted
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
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
          deleted         = EXCLUDED.deleted
        RETURNING *
      `;

      const values = [
        cultivation_id,
        finalGardenId,
        finalName,
        finalMode,
        finalLibCode,
        finalColCode,
        finalBisacCode,
        finalAuthor,
        finalTitle,
        finalSubject,
        finalParams,
        finalCreated,
        finalEdited,
        finalDeleted
      ];

      const result = await pool.query(upsertQuery, values);

      res.json({
        success: true,
        message: isUpdate ? 'Cultivation updated successfully' : 'Cultivation inserted successfully',
        operation: isUpdate ? 'update' : 'insert',
        data: result.rows[0]
      });

    } catch (error) {
      console.error('Error upserting cultivation:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to insert/update cultivation',
        message: error.message
      });
    }
  });

  // GET endpoint to fetch a single cultivation by ID (useful for conflict resolution)
  router.get('/:cultivation_id', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');

      const { cultivation_id } = req.params;
      const includeDeleted = req.query.includeDeleted === 'true';

      const result = await pool.query(
        `SELECT * FROM saved_cultivations
         WHERE cultivation_id = $1
           ${includeDeleted ? '' : 'AND (deleted = false OR deleted IS NULL)'}`,
        [cultivation_id]
      );

      if (result.rowCount === 0) {
        return res.status(404).json({ success: false, error: 'Cultivation not found' });
      }

      res.json({ success: true, data: result.rows[0] });

    } catch (error) {
      console.error('Error fetching cultivation by ID:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to fetch cultivation',
        message: error.message
      });
    }
  });

  // PATCH endpoint for partial updates (rename, edit fields)
  router.patch('/:cultivation_id', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'PATCH, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { cultivation_id } = req.params;

      // Check if cultivation exists
      const checkResult = await pool.query(
        'SELECT * FROM saved_cultivations WHERE cultivation_id = $1',
        [cultivation_id]
      );
      if (checkResult.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'Cultivation not found' });
      }

      const {
        name, mode, library_code, collection_code, bisac_code,
        author, title, subject, filter_params, deleted
      } = req.body;

      const validModes = ['weeding', 'find', 'transfer'];
      if (mode !== undefined && !validModes.includes(mode)) {
        return res.status(400).json({
          success: false,
          error: `Invalid mode. Must be one of: ${validModes.join(', ')}`
        });
      }

      if (filter_params !== undefined && filter_params !== null) {
        try {
          if (typeof filter_params === 'string') JSON.parse(filter_params);
        } catch (e) {
          return res.status(400).json({ success: false, error: 'filter_params must be valid JSON' });
        }
      }

      const updates = [];
      const values = [];
      let paramIndex = 1;

      if (name !== undefined)            { values.push(name);                                                                         updates.push(`name = $${paramIndex++}`); }
      if (mode !== undefined)            { values.push(mode);                                                                         updates.push(`mode = $${paramIndex++}`); }
      if (library_code !== undefined)    { values.push(library_code);                                                                 updates.push(`library_code = $${paramIndex++}`); }
      if (collection_code !== undefined) { values.push(collection_code);                                                              updates.push(`collection_code = $${paramIndex++}`); }
      if (bisac_code !== undefined)      { values.push(bisac_code);                                                                   updates.push(`bisac_code = $${paramIndex++}`); }
      if (author !== undefined)          { values.push(author);                                                                       updates.push(`author = $${paramIndex++}`); }
      if (title !== undefined)           { values.push(title);                                                                        updates.push(`title = $${paramIndex++}`); }
      if (subject !== undefined)         { values.push(subject);                                                                      updates.push(`subject = $${paramIndex++}`); }
      if (filter_params !== undefined)   { values.push(typeof filter_params === 'string' ? filter_params : JSON.stringify(filter_params)); updates.push(`filter_params = $${paramIndex++}`); }
      if (deleted !== undefined)         { values.push(deleted);                                                                      updates.push(`deleted = $${paramIndex++}`); }

      // Always update edited_date
      updates.push('edited_date = CURRENT_TIMESTAMP');

      values.push(cultivation_id);
      const updateQuery = `
        UPDATE saved_cultivations
        SET ${updates.join(', ')}
        WHERE cultivation_id = $${paramIndex}
        RETURNING *
      `;

      const result = await pool.query(updateQuery, values);
      res.json({
        success: true,
        message: 'Cultivation updated successfully',
        operation: 'update',
        data: result.rows[0]
      });

    } catch (error) {
      console.error('Error updating cultivation:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to update cultivation',
        message: error.message
      });
    }
  });

  // DELETE endpoint — soft delete a cultivation
  router.delete('/:cultivation_id', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { cultivation_id } = req.params;

      const result = await pool.query(
        `UPDATE saved_cultivations
         SET deleted = true, edited_date = CURRENT_TIMESTAMP
         WHERE cultivation_id = $1
         RETURNING *`,
        [cultivation_id]
      );

      if (result.rowCount === 0) {
        return res.status(404).json({ success: false, error: 'Cultivation not found' });
      }

      res.json({
        success: true,
        message: 'Cultivation deleted successfully',
        data: result.rows[0]
      });

    } catch (error) {
      console.error('Error deleting cultivation:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to delete cultivation',
        message: error.message
      });
    }
  });

  // POST endpoint to revive a soft-deleted cultivation
  router.post('/:cultivation_id/revive', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { cultivation_id } = req.params;

      const checkResult = await pool.query(
        'SELECT cultivation_id, deleted FROM saved_cultivations WHERE cultivation_id = $1',
        [cultivation_id]
      );

      if (checkResult.rowCount === 0) {
        return res.status(404).json({ success: false, error: 'Cultivation not found' });
      }

      if (!checkResult.rows[0].deleted) {
        return res.status(400).json({
          success: false,
          error: 'Cultivation is not deleted and cannot be revived'
        });
      }

      const result = await pool.query(
        `UPDATE saved_cultivations
         SET deleted = false, edited_date = CURRENT_TIMESTAMP
         WHERE cultivation_id = $1
         RETURNING *`,
        [cultivation_id]
      );

      res.json({
        success: true,
        message: 'Cultivation revived successfully',
        data: result.rows[0]
      });

    } catch (error) {
      console.error('Error reviving cultivation:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to revive cultivation',
        message: error.message
      });
    }
  });

  // POST endpoint for batch delete cultivations
  router.post('/batch-delete', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { cultivation_ids } = req.body;

      if (!Array.isArray(cultivation_ids) || cultivation_ids.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'cultivation_ids array is required and must not be empty'
        });
      }

      const result = await pool.query(
        `UPDATE saved_cultivations
         SET deleted = true, edited_date = CURRENT_TIMESTAMP
         WHERE cultivation_id = ANY($1)
         RETURNING cultivation_id`,
        [cultivation_ids]
      );

      res.json({
        success: true,
        message: `Successfully deleted ${result.rowCount} cultivation(s)`,
        cultivations_deleted: result.rowCount,
        cultivation_ids: result.rows.map(r => r.cultivation_id)
      });

    } catch (error) {
      console.error('Error batch deleting cultivations:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to batch delete cultivations',
        message: error.message
      });
    }
  });

  return router;
};
