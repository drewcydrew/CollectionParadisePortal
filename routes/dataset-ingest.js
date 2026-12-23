const express = require('express');

// Admin view of the emailed-dataset ingest: its settings, the last poll, the
// ingest log, and a way to check the mailbox now.
module.exports = function (ingest) {
  const router = express.Router();

  function requireAdmin(req, res, next) {
    if (req.session?.authenticated && req.session?.tenancy?.role === 'admin') {
      return next();
    }
    return res.status(403).json({ success: false, error: 'Administrator access required' });
  }

  router.use(requireAdmin);

  /**
   * GET /api/dataset-ingest/status
   * Settings (no secrets), the last poll's outcome and recent ingest log rows.
   */
  router.get('/status', async (req, res) => {
    try {
      if (!ingest) {
        return res.json({ success: true, status: { enabled: false, polling: false, problems: ['Ingest is not configured'] }, log: [] });
      }
      const log = await ingest.recentLog(req.query.limit);
      return res.json({ success: true, status: ingest.getStatus(), log });
    } catch (error) {
      console.error('dataset-ingest GET /status error:', error);
      return res.status(500).json({ success: false, error: 'Failed to load ingest status.', details: error.message });
    }
  });

  /**
   * POST /api/dataset-ingest/run
   * Checks the mailbox now. Body: { dryRun: true } reports what each waiting
   * message would do without loading, moving or sending anything.
   */
  router.post('/run', async (req, res) => {
    if (!ingest) {
      return res.status(409).json({ success: false, error: 'Ingest is not configured.' });
    }
    try {
      const dryRun = req.body && typeof req.body.dryRun === 'boolean' ? req.body.dryRun : undefined;
      const run = await ingest.pollOnce(dryRun === undefined ? {} : { dryRun });
      return res.json({ success: true, run });
    } catch (error) {
      console.error('dataset-ingest POST /run error:', error);
      return res.status(500).json({ success: false, error: 'Ingest run failed.', details: error.message });
    }
  });

  return router;
};
