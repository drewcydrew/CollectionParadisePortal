const express = require('express');
const { buildItemFilter } = require('./transfer-query');

// GET /api/transfer-targets
//
// Shows how transfer candidates are spread across libraries and collections.
// Takes the same query parameters as /api/results-lite. Scope filters
// (library, collection, status, item type, bisac, ...) decide which items are
// counted. The three transfer criteria are counted separately and together:
//   age      : createdMonths / maxCreatedMonths (or createdYears / maxCreatedYears)
//   use      : minCharges / maxCharges
//   activity : inactiveMonths / maxInactiveMonths
// An item is a candidate (matchingItems) when it meets all three, the same
// rule as Cultivate's Transfers mode.

const CACHE_TTL_SECONDS = 600;
const CRITERIA_KEYS = [
  'createdMonths', 'maxCreatedMonths', 'createdYears', 'maxCreatedYears',
  'minCharges', 'maxCharges', 'inactiveMonths', 'maxInactiveMonths'
];

const toInt = value => {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : 0;
};

function buildCacheKey(query) {
  const keys = Object.keys(query).sort();
  return 'transfer-targets:' + keys.map(k => `${k}=${String(query[k])}`).join('&');
}

/** Shape flat (library, collection) rows into { byLibrary: [...] }. */
function shapeRows(rows) {
  const libraries = new Map();
  for (const row of rows) {
    const libraryCode = row.library_code || 'UNKNOWN';
    const collectionCode = row.collection_code || 'UNKNOWN';
    if (!libraries.has(libraryCode)) {
      libraries.set(libraryCode, {
        libraryCode,
        totalItems: 0,
        matchingItems: 0,
        ageItems: 0,
        useItems: 0,
        activityItems: 0,
        collections: []
      });
    }
    const lib = libraries.get(libraryCode);
    const collection = {
      collectionCode,
      totalItems: toInt(row.total_items),
      matchingItems: toInt(row.matching_items),
      ageItems: toInt(row.age_items),
      useItems: toInt(row.use_items),
      activityItems: toInt(row.activity_items)
    };
    lib.collections.push(collection);
    lib.totalItems += collection.totalItems;
    lib.matchingItems += collection.matchingItems;
    lib.ageItems += collection.ageItems;
    lib.useItems += collection.useItems;
    lib.activityItems += collection.activityItems;
  }
  const byLibrary = Array.from(libraries.values()).sort((a, b) => a.libraryCode.localeCompare(b.libraryCode));
  for (const lib of byLibrary) {
    lib.collections.sort((a, b) => a.collectionCode.localeCompare(b.collectionCode));
  }
  return byLibrary;
}

// ---------------------------------------------------------------------------
// Snap-to-target suggestions
//
// A good transfer candidate is old enough to have had a run (age), was
// borrowed a lot (use), and has since gone quiet (activity). The suggestion
// tries "nice" slider values for each criterion and keeps the combination
// that lands near the target count while asking the most of past use and
// dormancy relative to this scope's own items, so a busy branch and a quiet
// one get different, contextual thresholds.
// ---------------------------------------------------------------------------
const SUGGEST_AGE_MONTHS = [12, 18, 24, 36, 48, 60, 72, 84, 96, 120, 144, 180, 240];
const SUGGEST_MIN_CHARGES = [3, 4, 5, 6, 7, 8, 10, 12, 15, 18, 20, 25, 30, 40, 50, 60, 75, 100, 150, 200];
const SUGGEST_INACTIVE_MONTHS = [6, 9, 12, 15, 18, 24, 30, 36, 48, 60, 72, 96, 120];
const DEFAULT_SUGGEST_TARGET = 100;
const MAX_SUGGEST_TARGET = 10000;

/** Index of the largest candidate <= value, or -1 when below every candidate. */
function bucketOf(value, candidates) {
  let lo = 0;
  let hi = candidates.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (candidates[mid] <= value) { found = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  return found;
}

/** Share of items whose measure is below each candidate (weighted by cell count). */
function percentilesBelow(cells, field, candidates, total) {
  return candidates.map(threshold => {
    if (total <= 0) return 0;
    let below = 0;
    for (const cell of cells) if (cell[field] < threshold) below += cell.count;
    return below / total;
  });
}

/**
 * Pick createdMonths / minCharges / inactiveMonths so roughly `target` items match.
 * cells: [{ ageMonths, charges, inactiveMonths, count }] for every item in scope.
 * Returns null when nothing in scope meets even the lowest candidate values.
 */
function suggestCriteria(cells, target = DEFAULT_SUGGEST_TARGET) {
  const A = SUGGEST_AGE_MONTHS;
  const C = SUGGEST_MIN_CHARGES;
  const I = SUGGEST_INACTIVE_MONTHS;
  const total = cells.reduce((sum, cell) => sum + cell.count, 0);

  // 3-D grid of counts by candidate bucket, then suffix sums so grid[a][c][i]
  // is the number of items meeting A[a], C[c] and I[i] together.
  const grid = A.map(() => C.map(() => new Array(I.length).fill(0)));
  for (const cell of cells) {
    const a = bucketOf(cell.ageMonths, A);
    const c = bucketOf(cell.charges, C);
    const i = bucketOf(cell.inactiveMonths, I);
    if (a < 0 || c < 0 || i < 0) continue;
    grid[a][c][i] += cell.count;
  }
  const at = (a, c, i) => (a < A.length && c < C.length && i < I.length ? grid[a][c][i] : 0);
  for (let a = A.length - 1; a >= 0; a--) {
    for (let c = C.length - 1; c >= 0; c--) {
      for (let i = I.length - 1; i >= 0; i--) {
        grid[a][c][i] = grid[a][c][i]
          + at(a + 1, c, i) + at(a, c + 1, i) + at(a, c, i + 1)
          - at(a + 1, c + 1, i) - at(a + 1, c, i + 1) - at(a, c + 1, i + 1)
          + at(a + 1, c + 1, i + 1);
      }
    }
  }

  const pAge = percentilesBelow(cells, 'ageMonths', A, total);
  const pUse = percentilesBelow(cells, 'charges', C, total);
  const pActivity = percentilesBelow(cells, 'inactiveMonths', I, total);

  const combos = [];
  for (let a = 0; a < A.length; a++) {
    for (let c = 0; c < C.length; c++) {
      for (let i = 0; i < I.length; i++) {
        const count = grid[a][c][i];
        if (count <= 0) continue;
        combos.push({
          a, c, i, count,
          distance: Math.abs(Math.log(count / target)),
          // Past use and dormancy matter most; age only needs to be "enough".
          strength: pUse[c] + pActivity[i] + 0.5 * pAge[a],
        });
      }
    }
  }
  if (combos.length === 0) return null;

  // Accept anything within about 20% of the target; if nothing is that
  // close, fall back to the combinations nearest to it.
  const tolerance = Math.log(1.2);
  const bestDistance = Math.min(...combos.map(combo => combo.distance));
  const limit = Math.max(tolerance, bestDistance + 1e-9);
  const shortlist = combos.filter(combo => combo.distance <= limit);
  shortlist.sort((x, y) => (y.strength - x.strength) || (x.distance - y.distance));
  const best = shortlist[0];

  return {
    createdMonths: A[best.a],
    minCharges: C[best.c],
    inactiveMonths: I[best.i],
    matchingItems: best.count,
  };
}

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();

  // GET /api/transfer-targets/suggest?target=100&<scope params>
  // Suggests slider values that match about `target` items in the current
  // scope. Any criteria in the query are ignored: only the scope is used.
  router.get('/suggest', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    try {
      const requested = parseInt(req.query.target, 10);
      const target = Number.isFinite(requested) && requested > 0
        ? Math.min(requested, MAX_SUGGEST_TARGET)
        : DEFAULT_SUGGEST_TARGET;

      const scopeQuery = Object.fromEntries(
        Object.entries(req.query).filter(([key]) => key !== 'target' && !CRITERIA_KEYS.includes(key))
      );

      const cacheKey = 'transfer-targets-suggest:' + target + ':' + buildCacheKey(scopeQuery);
      const cached = cache && typeof cache.get === 'function' ? cache.get(cacheKey) : undefined;
      if (cached) {
        res.status(200).json(cached);
        return;
      }

      const built = buildItemFilter(scopeQuery, TABLES.SEARCHTABLE, { endpointName: 'transfer-targets' });
      if (built.error) {
        res.status(built.error.status).json(built.error.body);
        return;
      }

      const { entries, params, fromClause, prefix, activityDateExpr } = built;
      const scope = entries.filter(e => e.kind === 'scope').map(e => e.sql);
      const nowIndex = params.length + 1;
      const monthSeconds = 30 * 24 * 60 * 60;
      // Whole months, rounded down, to match how the sliders' >= tests behave.
      const query = `
        SELECT
          FLOOR(EXTRACT(EPOCH FROM ($${nowIndex}::timestamptz - ${prefix}item_created_date)) / ${monthSeconds})::int AS age_months,
          COALESCE(${prefix}item_legacy_total_charges, 0)::int AS charges,
          FLOOR(EXTRACT(EPOCH FROM ($${nowIndex}::timestamptz - (${activityDateExpr})::timestamptz)) / ${monthSeconds})::int AS inactive_months,
          COUNT(DISTINCT ${prefix}item_barcode) AS item_count
        ${fromClause}
        WHERE ${[...scope, `${prefix}item_created_date IS NOT NULL`].join(' AND ')}
        GROUP BY 1, 2, 3
      `;

      const result = await pool.query(query, [...params, new Date()]);
      const cells = (result.rows || []).map(row => ({
        ageMonths: toInt(row.age_months),
        charges: toInt(row.charges),
        inactiveMonths: toInt(row.inactive_months),
        count: toInt(row.item_count),
      }));
      const totalItems = cells.reduce((sum, cell) => sum + cell.count, 0);
      const suggestion = suggestCriteria(cells, target);

      const payload = { target, totalItems, suggestion };
      if (cache && typeof cache.set === 'function') cache.set(cacheKey, payload, CACHE_TTL_SECONDS);
      res.status(200).json(payload);
    } catch (err) {
      console.error('transfer-targets suggest error:', err);
      res.status(500).json({ error: 'An error occurred while suggesting transfer criteria.', details: err.message, code: err.code || 'UNKNOWN' });
    }
  });

  router.get('/', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    try {
      const cacheKey = buildCacheKey(req.query);
      const cached = cache && typeof cache.get === 'function' ? cache.get(cacheKey) : undefined;
      if (cached) {
        res.status(200).json(cached);
        return;
      }

      const TABLE = TABLES.SEARCHTABLE;
      const built = buildItemFilter(req.query, TABLE, { endpointName: 'transfer-targets' });
      if (built.error) {
        res.status(built.error.status).json(built.error.body);
        return;
      }

      const { entries, params, fromClause, prefix } = built;
      const scope = entries.filter(e => e.kind === 'scope').map(e => e.sql);
      const groupOf = kind => {
        const parts = entries.filter(e => e.kind === kind).map(e => `(${e.sql})`);
        return parts.length > 0 ? parts.join(' AND ') : 'TRUE';
      };
      const age = groupOf('age');
      const use = groupOf('use');
      const activity = groupOf('activity');
      const barcode = `${prefix}item_barcode`;

      const query = `
        SELECT
          ${prefix}item_library_code AS library_code,
          ${prefix}item_collection AS collection_code,
          COUNT(DISTINCT ${barcode}) AS total_items,
          COUNT(DISTINCT ${barcode}) FILTER (WHERE ${age}) AS age_items,
          COUNT(DISTINCT ${barcode}) FILTER (WHERE ${use}) AS use_items,
          COUNT(DISTINCT ${barcode}) FILTER (WHERE ${activity}) AS activity_items,
          COUNT(DISTINCT ${barcode}) FILTER (WHERE (${age}) AND (${use}) AND (${activity})) AS matching_items
        ${fromClause}
        ${scope.length > 0 ? 'WHERE ' + scope.join(' AND ') : ''}
        GROUP BY ${prefix}item_library_code, ${prefix}item_collection
      `;

      const result = await pool.query(query, params);
      const byLibrary = shapeRows(result.rows || []);
      const totals = byLibrary.reduce((acc, lib) => {
        acc.totalItems += lib.totalItems;
        acc.matchingItems += lib.matchingItems;
        acc.ageItems += lib.ageItems;
        acc.useItems += lib.useItems;
        acc.activityItems += lib.activityItems;
        return acc;
      }, { totalItems: 0, matchingItems: 0, ageItems: 0, useItems: 0, activityItems: 0 });

      const criteria = {};
      for (const key of CRITERIA_KEYS) {
        if (req.query[key] !== undefined && req.query[key] !== '') criteria[key] = toInt(req.query[key]);
      }

      const payload = { criteria, totals, byLibrary };
      if (cache && typeof cache.set === 'function') cache.set(cacheKey, payload, CACHE_TTL_SECONDS);
      res.status(200).json(payload);
    } catch (err) {
      console.error('transfer-targets error:', err);
      res.status(500).json({ error: 'An error occurred while querying the database.', details: err.message, code: err.code || 'UNKNOWN' });
    }
  });

  return router;
};

module.exports.shapeRows = shapeRows;
module.exports.suggestCriteria = suggestCriteria;
