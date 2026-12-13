const express = require('express');
const { buildItemFilter } = require('./transfer-query');

// Most rows returned per query. Matches the app's crop size limit
// (App/src/constants/cropLimits.ts) so a Cultivate preview can cover a full crop.
const RESULTS_LITE_MAX_ROWS = 10000;

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();

  // GET /api/results-lite
  // Same filters as /api/resultsnew, but only returns item_barcode, catalog_author, catalog_title
  router.get('/', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') { res.status(200).end(); return; }
    if (req.method !== 'GET') { res.status(405).json({ error: 'Method Not Allowed' }); return; }

    try {
      const TABLE = TABLES.SEARCHTABLE;
      const built = buildItemFilter(req.query, TABLE, { endpointName: 'results-lite' });
      if (built.error) {
        return res.status(built.error.status).json(built.error.body);
      }
      const { needsSubjectJoin, fromClause, params } = built;
      const conditions = built.entries.map(entry => entry.sql);

      let selectClause;

      if (needsSubjectJoin) {
        selectClause = `SELECT DISTINCT bd.item_barcode, bd.catalog_author, bd.catalog_title,
            bd.item_status, bd.item_last_activity_date, bd.library_quantity as quantity`;
      } else {
        selectClause = `SELECT item_barcode, catalog_author, catalog_title,
            item_status, item_last_activity_date, library_quantity as quantity`;
      }

      const query = `
        ${selectClause}
        ${fromClause}
        ${conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : ''}
        ORDER BY ${needsSubjectJoin ? 'bd.' : ''}item_barcode
        LIMIT ${RESULTS_LITE_MAX_ROWS}
      `;

      const result = await pool.query(query, params);
      // const items = result.rows.map(row => ({
      //   ...row,
      //   time_frame: parseFloat(row.time_frame) || 0,
      //   average_annual_turnover: parseFloat(row.average_annual_turnover) || 0
      // }));
      res.status(200).json({
        totalItems: result.rows.length,
        isLimited: result.rows.length === RESULTS_LITE_MAX_ROWS,
        limitMessage: result.rows.length === RESULTS_LITE_MAX_ROWS ? `Results limited to ${RESULTS_LITE_MAX_ROWS} items. Use more specific filters to see all matching items.` : null,
        items: result.rows
      });
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({ error: 'An error occurred while querying the database.', details: err.message, code: err.code || 'UNKNOWN' });
    }
  });

  return router;
};