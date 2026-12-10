module.exports = function (pool, TABLES, cache) {
  const express = require('express');
  const router  = express.Router();

  // GET /api/checkout-analysis?collections=A,B
  // Returns monthly checkout counts grouped by library.
  // Collection filter is applied server-side (requires JOIN rewrite).
  // Library filter is intentionally omitted here — the client handles it
  // by hiding/showing datasets without a network round-trip.
  router.get('/', async (req, res) => {
    try {
      const { collections } = req.query;

      const cacheKey = `checkout-analysis:${collections || 'all'}`;
      const cached   = cache.get(cacheKey);
      if (cached) return res.json(cached);

      const params     = [];
      let   paramIdx   = 1;
      const conditions = [];

      if (collections && collections.trim() && collections !== 'all') {
        const collList = collections.split(',').map(c => c.trim()).filter(Boolean);
        if (collList.length > 0) {
          const ph = collList.map((_, i) => `$${paramIdx + i}`).join(', ');
          conditions.push(`item_collection IN (${ph})`);
          params.push(...collList);
          paramIdx += collList.length;
        }
      }

      const whereClause = conditions.length > 0
        ? `WHERE ${conditions.join(' AND ')}`
        : '';

      // DISTINCT ON (item_barcode) picks one row per barcode so that items
      // which appear multiple times in bookdatadev don't inflate counts.
      const query = `
        SELECT
          TO_CHAR(DATE_TRUNC('month', th.trans_stat_date), 'YYYY-MM') AS ym,
          bd.item_library_code                                         AS library,
          th.trans_stat_desc                                           AS status,
          COUNT(*)::int                                                AS count
        FROM transaction_history th
        INNER JOIN (
          SELECT DISTINCT ON (item_barcode)
            item_barcode,
            item_library_code,
            item_collection
          FROM ${TABLES.SEARCHTABLE}
          ${whereClause}
          ORDER BY item_barcode, item_last_activity_date DESC NULLS LAST
        ) bd ON th.item_barcode = bd.item_barcode
        GROUP BY 1, 2, 3
        ORDER BY 1, 2, 3
      `;

      const result = await pool.query(query, params);

      // Build a contiguous month list (fills gaps with zero-count months)
      const monthSet     = new Set(result.rows.map(r => r.ym));
      const sortedMonths = [...monthSet].sort();
      const months       = [];
      if (sortedMonths.length > 0) {
        let cur  = sortedMonths[0];
        const last = sortedMonths[sortedMonths.length - 1];
        while (cur <= last) {
          months.push(cur);
          const [y, m] = cur.split('-').map(Number);
          cur = m === 12
            ? `${y + 1}-01`
            : `${y}-${String(m + 1).padStart(2, '0')}`;
        }
      }

      const librarySet = new Set(result.rows.map(r => r.library).filter(Boolean));
      const statusSet  = new Set(result.rows.map(r => r.status).filter(Boolean));

      const responseData = {
        rows:      result.rows,
        libraries: [...librarySet].sort(),
        statuses:  [...statusSet].sort(),
        months,
      };

      cache.set(cacheKey, responseData, 600);
      res.json(responseData);
    } catch (error) {
      console.error('Checkout analysis error:', error);
      res.status(500).json({ error: 'Failed to fetch checkout analysis', message: error.message });
    }
  });

  return router;
};
