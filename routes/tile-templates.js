// API endpoint for tile_templates management

module.exports = function(pool, TABLES, cache) {
  const express = require('express');
  const router = express.Router();

  // GET endpoint to fetch tile templates
  router.get('/', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const includeDeleted = req.query.includeDeleted === 'true';
      const gardenId = req.query.garden;
      const sinceTimestamp = req.query.since; // ISO datetime for delta sync

      if (sinceTimestamp && Number.isNaN(Date.parse(sinceTimestamp))) {
        return res.status(400).json({ error: '`since` must be a valid ISO datetime' });
      }

      let query = `
        SELECT
          tile_id,
          garden_id,
          name,
          settings,
          created_date,
          edited_date,
          deleted
        FROM tile_templates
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
      console.error('Error fetching tile templates:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to fetch tile templates',
        message: error.message
      });
    }
  });

  // GET endpoint to get count of tile template records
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

      let query = 'SELECT COUNT(*) as total FROM tile_templates';
      if (whereConditions.length > 0) {
        query += ' WHERE ' + whereConditions.join(' AND ');
      }

      const result = await pool.query(query, queryParams);
      res.json({
        total: parseInt(result.rows[0].total)
      });

    } catch (error) {
      console.error('Error fetching tile templates count:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to fetch tile templates count',
        message: error.message
      });
    }
  });

  // POST endpoint to add or update a tile template record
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
        tile_id,
        garden_id,
        name,
        settings,
        created_date,
        edited_date,
        deleted
      } = req.body;

      // Validate required fields
      if (!tile_id) {
        return res.status(400).json({ success: false, error: 'tile_id is required' });
      }
      if (!garden_id) {
        return res.status(400).json({ success: false, error: 'garden_id is required' });
      }

      // Validate date fields if provided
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

      // Validate settings is valid JSON if provided
      if (settings !== undefined && settings !== null) {
        try {
          if (typeof settings === 'string') {
            JSON.parse(settings);
          }
        } catch (e) {
          return res.status(400).json({ success: false, error: 'settings must be valid JSON' });
        }
      }

      // Check if record already exists
      const checkResult = await pool.query(
        'SELECT * FROM tile_templates WHERE tile_id = $1',
        [tile_id]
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
              tile_id,
              incoming_edited_date: edited_date,
              server_edited_date: existing.edited_date
            },
            server_data: existing
          });
        }
      }

      // Preserve existing values for fields not provided on update
      const finalGardenId    = garden_id ?? existing?.garden_id;
      const finalName        = name      ?? existing?.name      ?? '';
      const finalSettings    = settings !== undefined
        ? (typeof settings === 'string' ? settings : JSON.stringify(settings))
        : (existing?.settings ?? null);
      const finalCreated     = created_date ? new Date(created_date) : (existing?.created_date ?? new Date());
      const finalEdited      = edited_date  ? new Date(edited_date)  : null;
      const finalDeleted     = deleted !== undefined ? deleted : (existing?.deleted ?? false);

      const upsertQuery = `
        INSERT INTO tile_templates (
          tile_id, garden_id, name, settings,
          created_date, edited_date, deleted
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (tile_id)
        DO UPDATE SET
          garden_id    = EXCLUDED.garden_id,
          name         = EXCLUDED.name,
          settings     = EXCLUDED.settings,
          edited_date  = COALESCE(EXCLUDED.edited_date, CURRENT_TIMESTAMP),
          deleted      = EXCLUDED.deleted
        RETURNING *
      `;

      const values = [
        tile_id,
        finalGardenId,
        finalName,
        finalSettings,
        finalCreated,
        finalEdited,
        finalDeleted
      ];

      const result = await pool.query(upsertQuery, values);

      res.json({
        success: true,
        message: isUpdate ? 'Tile template updated successfully' : 'Tile template inserted successfully',
        operation: isUpdate ? 'update' : 'insert',
        data: result.rows[0]
      });

    } catch (error) {
      console.error('Error upserting tile template:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to insert/update tile template',
        message: error.message
      });
    }
  });

  // GET endpoint to fetch a single tile template by ID (useful for conflict resolution)
  router.get('/:tile_id', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');

      const { tile_id } = req.params;
      const includeDeleted = req.query.includeDeleted === 'true';

      const result = await pool.query(
        `SELECT * FROM tile_templates
         WHERE tile_id = $1
           ${includeDeleted ? '' : 'AND (deleted = false OR deleted IS NULL)'}`,
        [tile_id]
      );

      if (result.rowCount === 0) {
        return res.status(404).json({ success: false, error: 'Tile template not found' });
      }

      res.json({ success: true, data: result.rows[0] });

    } catch (error) {
      console.error('Error fetching tile template by ID:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to fetch tile template',
        message: error.message
      });
    }
  });

  // PATCH endpoint for partial updates
  router.patch('/:tile_id', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'PATCH, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { tile_id } = req.params;

      const checkResult = await pool.query(
        'SELECT * FROM tile_templates WHERE tile_id = $1',
        [tile_id]
      );
      if (checkResult.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'Tile template not found' });
      }

      const { name, settings, deleted } = req.body;

      if (settings !== undefined && settings !== null) {
        try {
          if (typeof settings === 'string') JSON.parse(settings);
        } catch (e) {
          return res.status(400).json({ success: false, error: 'settings must be valid JSON' });
        }
      }

      const updates = [];
      const values = [];
      let paramIndex = 1;

      if (name !== undefined)     { values.push(name);     updates.push(`name = $${paramIndex++}`); }
      if (settings !== undefined) { values.push(typeof settings === 'string' ? settings : JSON.stringify(settings)); updates.push(`settings = $${paramIndex++}`); }
      if (deleted !== undefined)  { values.push(deleted);  updates.push(`deleted = $${paramIndex++}`); }

      // Always update edited_date
      updates.push('edited_date = CURRENT_TIMESTAMP');

      if (updates.length === 1) {
        return res.json({
          success: true,
          message: 'No changes provided',
          operation: 'no_change',
          data: checkResult.rows[0]
        });
      }

      values.push(tile_id);
      const updateQuery = `
        UPDATE tile_templates
        SET ${updates.join(', ')}
        WHERE tile_id = $${paramIndex}
        RETURNING *
      `;

      const result = await pool.query(updateQuery, values);
      res.json({
        success: true,
        message: 'Tile template updated successfully',
        operation: 'update',
        data: result.rows[0]
      });

    } catch (error) {
      console.error('Error updating tile template:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to update tile template',
        message: error.message
      });
    }
  });

  // DELETE endpoint — soft delete a tile template
  router.delete('/:tile_id', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { tile_id } = req.params;

      const result = await pool.query(
        `UPDATE tile_templates
         SET deleted = true, edited_date = CURRENT_TIMESTAMP
         WHERE tile_id = $1
         RETURNING *`,
        [tile_id]
      );

      if (result.rowCount === 0) {
        return res.status(404).json({ success: false, error: 'Tile template not found' });
      }

      res.json({
        success: true,
        message: 'Tile template deleted successfully',
        data: result.rows[0]
      });

    } catch (error) {
      console.error('Error deleting tile template:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to delete tile template',
        message: error.message
      });
    }
  });

  // POST endpoint to revive a soft-deleted tile template
  router.post('/:tile_id/revive', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { tile_id } = req.params;

      const checkResult = await pool.query(
        'SELECT tile_id, deleted FROM tile_templates WHERE tile_id = $1',
        [tile_id]
      );

      if (checkResult.rowCount === 0) {
        return res.status(404).json({ success: false, error: 'Tile template not found' });
      }

      if (!checkResult.rows[0].deleted) {
        return res.status(400).json({
          success: false,
          error: 'Tile template is not deleted and cannot be revived'
        });
      }

      const result = await pool.query(
        `UPDATE tile_templates
         SET deleted = false, edited_date = CURRENT_TIMESTAMP
         WHERE tile_id = $1
         RETURNING *`,
        [tile_id]
      );

      res.json({
        success: true,
        message: 'Tile template revived successfully',
        data: result.rows[0]
      });

    } catch (error) {
      console.error('Error reviving tile template:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to revive tile template',
        message: error.message
      });
    }
  });

  // POST endpoint for batch soft-delete
  router.post('/batch-delete', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { tile_ids } = req.body;

      if (!Array.isArray(tile_ids) || tile_ids.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'tile_ids array is required and must not be empty'
        });
      }

      const result = await pool.query(
        `UPDATE tile_templates
         SET deleted = true, edited_date = CURRENT_TIMESTAMP
         WHERE tile_id = ANY($1)
         RETURNING tile_id`,
        [tile_ids]
      );

      res.json({
        success: true,
        message: `Successfully deleted ${result.rowCount} tile template(s)`,
        templates_deleted: result.rowCount,
        tile_ids: result.rows.map(r => r.tile_id)
      });

    } catch (error) {
      console.error('Error batch deleting tile templates:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to batch delete tile templates',
        message: error.message
      });
    }
  });

  return router;
};
