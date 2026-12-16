// Item searches that combine several weeding filters with AND or OR.
//
//   GET /api/weeding-search/count      how many items match
//   GET /api/weeding-search/results    the items, in the same shape as /api/results-lite
//   GET /api/weeding-search/top-items  the most borrowed titles, as /api/resultsaggregated
//
// Parameters:
//   match    "any" (OR) or "all" (AND)
//   filters  comma-separated type:min:max, e.g. grubby:20:,tooold:60:120
//            An empty min or max means no limit. Only doa may leave out both.
//   Plus the scope parameters of /api/results-lite (libraryCode, status, author, ...).
//
// Results also say which filters each item passed, in `matched`.
const express = require('express');
const { buildItemFilter } = require('./transfer-query');

// Same cap as /api/results-lite
const MAX_ROWS = 10000;
const TOP_LIMITS = [10, 20, 100];
const DEFAULT_TOP_LIMIT = 20;
const MONTH_MS = 30 * 24 * 60 * 60 * 1000;

const FILTER_TYPES = ['grubby', 'dead', 'tooold', 'doa'];
const MATCH_OPERATORS = { any: ' OR ', all: ' AND ' };

// Parameters that are not part of the scope. The ranges arrive in `filters` instead, as
// tooold and doa can both limit the created date.
const NON_SCOPE_KEYS = new Set([
  'match', 'filters', 'minCharges', 'maxCharges', 'inactiveMonths', 'maxInactiveMonths',
  'createdYears', 'maxCreatedYears', 'createdMonths', 'maxCreatedMonths', 'doa'
]);

const parseBound = value => (value === '' ? null : parseInt(value, 10));

/** Returns { filters: [{ type, min, max }] } or { error }. */
function parseFilters(value) {
  const parts = String(value || '').split(',').map(part => part.trim()).filter(Boolean);
  if (parts.length === 0) return { error: 'filters is required, e.g. filters=grubby:20:,tooold:60:' };

  const filters = [];
  for (const part of parts) {
    const match = /^([a-z]+):(\d{0,6}):(\d{0,6})$/.exec(part);
    if (!match || !FILTER_TYPES.includes(match[1])) {
      return { error: `Invalid filter "${part}". Use type:min:max with a type of ${FILTER_TYPES.join(', ')}.` };
    }
    const [, type, min, max] = match;
    if (filters.some(filter => filter.type === type)) return { error: `Filter "${type}" was given twice.` };
    if (type !== 'doa' && min === '' && max === '') return { error: `Filter "${type}" needs a min or a max.` };
    filters.push({ type, min: parseBound(min), max: parseBound(max) });
  }
  return { filters };
}

/**
 * One SQL condition per filter. The comparisons are those buildItemFilter uses for the
 * same ranges, so a search finds the same items here as in /api/results-lite.
 * Values are added to `params`.
 */
function buildFilterConditions(filters, { params, prefix, activityDateExpr }) {
  const charges = `${prefix}item_legacy_total_charges`;
  const created = `${prefix}item_created_date`;
  const add = value => `$${params.push(value)}`;
  const monthsAgo = months => new Date(Date.now() - months * MONTH_MS);

  return filters.map(({ type, min, max }) => {
    const parts = [];
    if (type === 'grubby') {
      if (min !== null) parts.push(`${charges} >= ${add(min)}`);
      if (max !== null) parts.push(`${charges} <= ${add(max)}`);
    } else if (type === 'dead') {
      if (min !== null) parts.push(`${activityDateExpr} <= ${add(monthsAgo(min))}`);
      if (max !== null) parts.push(`${activityDateExpr} >= ${add(monthsAgo(max + 1))}`);
    } else {
      if (type === 'doa') parts.push(`${charges} < 2`);
      if (min !== null) parts.push(`${created} <= ${add(monthsAgo(min))}`);
      if (max !== null) parts.push(`${created} >= ${add(monthsAgo(max))}`);
    }
    return { type, sql: `(${parts.join(' AND ')})` };
  });
}

/** Everything the three queries share, or { error: { status, body } }. */
function buildSearch(query, TABLE) {
  const operator = Object.hasOwn(MATCH_OPERATORS, query.match) ? MATCH_OPERATORS[query.match] : null;
  if (!operator) return { error: { status: 400, body: { error: 'match must be "any" or "all"' } } };

  const parsed = parseFilters(query.filters);
  if (parsed.error) return { error: { status: 400, body: { error: parsed.error } } };

  const scopeQuery = Object.fromEntries(
    Object.entries(query).filter(([key]) => !NON_SCOPE_KEYS.has(key))
  );
  const built = buildItemFilter(scopeQuery, TABLE, { endpointName: 'weeding-search' });
  if (built.error) return { error: built.error };

  const conditions = buildFilterConditions(parsed.filters, built);
  const where = [
    ...built.entries.map(entry => entry.sql),
    `(${conditions.map(condition => condition.sql).join(operator)})`
  ].join(' AND ');

  return {
    params: built.params,
    prefix: built.prefix,
    needsSubjectJoin: built.needsSubjectJoin,
    fromWhere: `${built.fromClause} WHERE ${where}`,
    types: parsed.filters.map(filter => filter.type),
    // A condition is NULL, not false, for an item without that date
    matchColumns: conditions.map(({ type, sql }) => `COALESCE(${sql}, FALSE) AS match_${type}`).join(', ')
  };
}

/** Replaces a row's match_ columns with the list of filters it passed. */
function withMatched(row, types) {
  const item = { ...row };
  const matched = types.filter(type => row[`match_${type}`] === true);
  for (const type of types) delete item[`match_${type}`];
  return { ...item, matched };
}

const isOnLoan = item => item.item_status === 'ON-LOAN';
const isMissing = item => item.item_status === 'MISSING';
const isAssumedLost = item => item.item_status === 'LOST-ASSUM';
const isOther = item => !isOnLoan(item) && !isMissing(item) && !isAssumedLost(item);

const DAYS_OLD = created => `EXTRACT(EPOCH FROM (NOW() - ${created})) / (24 * 60 * 60)`;
const TURNOVER = (charges, created) => `
  CASE WHEN ${DAYS_OLD(created)} > 0
    THEN COALESCE(${charges}, 0) / (${DAYS_OLD(created)} / 365.25)
    ELSE COALESCE(${charges}, 0)
  END`;
const ISBN = barcode =>
  `(SELECT i.bib_marc_isbn FROM isbndata i WHERE i.item_barcode = ${barcode} LIMIT 1)`;
const ONE_OR = (column, fallback) =>
  `CASE WHEN COUNT(DISTINCT ${column}) = 1 THEN MIN(${column}) ELSE '${fallback}' END AS ${column}`;

/** Every copy of the top titles that passed the search. */
const topCopiesQuery = topLimit => `
  , title_ranking AS (
    SELECT catalog_title, catalog_author, SUM(item_legacy_total_charges) AS title_total_charges
    FROM matching
    GROUP BY catalog_title, catalog_author
    ORDER BY title_total_charges DESC NULLS LAST, catalog_title, catalog_author
    LIMIT ${topLimit}
  )
  SELECT m.*, tr.title_total_charges, ${ISBN('m.item_barcode')} AS isbn,
    ${DAYS_OLD('m.item_created_date')} AS time_frame,
    ${TURNOVER('m.item_legacy_total_charges', 'm.item_created_date')} AS average_annual_turnover
  FROM matching m
  INNER JOIN title_ranking tr
    ON m.catalog_title = tr.catalog_title AND m.catalog_author IS NOT DISTINCT FROM tr.catalog_author
  ORDER BY tr.title_total_charges DESC NULLS LAST, m.catalog_title, m.catalog_author, m.item_created_date ASC
`;

/** One row per top title, with its copies added together. */
const topTitlesQuery = (topLimit, types) => `
  , aggregated AS (
    SELECT catalog_title, catalog_author,
      (array_agg(item_barcode ORDER BY item_created_date ASC))[1] AS item_barcode,
      ${ONE_OR('item_library_code', 'MULTIPLE')},
      MIN(item_call_number) AS item_call_number,
      ${ONE_OR('item_collection', 'MULTIPLE')},
      MIN(item_type) AS item_type,
      ${ONE_OR('item_status', 'MIXED')},
      MIN(item_category1) AS item_category1,
      MIN(item_category2) AS item_category2,
      MIN(item_category3) AS item_category3,
      MIN(item_category4) AS item_category4,
      MIN(item_category5) AS item_category5,
      MIN(item_created_date) AS item_created_date,
      MAX(item_last_activity_date) AS item_last_activity_date,
      SUM(item_legacy_total_charges) AS item_legacy_total_charges,
      SUM(item_price) AS item_price,
      ${ONE_OR('bisac', 'MULTIPLE')},
      ${ONE_OR('geography', 'MULTIPLE')},
      ${DAYS_OLD('MIN(item_created_date)')} AS time_frame,
      ${TURNOVER('SUM(item_legacy_total_charges)', 'MIN(item_created_date)')} AS average_annual_turnover,
      COUNT(*) AS copy_count,
      ${types.map(type => `BOOL_OR(match_${type}) AS match_${type}`).join(', ')}
    FROM matching
    GROUP BY catalog_title, catalog_author
    ORDER BY SUM(item_legacy_total_charges) DESC NULLS LAST, catalog_title, catalog_author
    LIMIT ${topLimit}
  )
  SELECT aggregated.*, ${ISBN('aggregated.item_barcode')} AS isbn
  FROM aggregated
  ORDER BY item_legacy_total_charges DESC NULLS LAST, catalog_title, catalog_author
`;

function shapeTopCopies(items, topLimit) {
  const titles = new Map();
  for (const item of items) {
    const key = JSON.stringify([item.catalog_title, item.catalog_author]);
    if (!titles.has(key)) {
      titles.set(key, {
        catalog_title: item.catalog_title,
        catalog_author: item.catalog_author,
        title_total_charges: item.title_total_charges,
        items: []
      });
    }
    titles.get(key).items.push(item);
  }
  return {
    totalTitles: titles.size,
    totalItems: items.length,
    isLimited: titles.size === topLimit,
    limitMessage: titles.size === topLimit ? `Showing all copies for the top ${topLimit} titles. Use more specific filters to narrow results.` : null,
    titles: [...titles.values()].map(title => ({ ...title, copy_count: title.items.length }))
  };
}

function shapeTopTitles(items, topLimit) {
  const section = belongs => {
    const list = items.filter(belongs);
    return { count: list.length, items: list };
  };
  return {
    totalItems: items.length,
    isLimited: items.length === topLimit,
    limitMessage: items.length === topLimit ? `Results limited to ${topLimit} title groups. Use more specific filters to see all matching items.` : null,
    onLoanItems: section(isOnLoan),
    missingItems: section(isMissing),
    lostAssumedItems: section(isAssumedLost),
    availableItems: section(isOther)
  };
}

module.exports = function(pool, TABLES) {
  const router = express.Router();

  // Builds the search, answers bad requests, and reports database errors.
  const handle = respond => async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    try {
      const search = buildSearch(req.query, TABLES.SEARCHTABLE);
      if (search.error) return res.status(search.error.status).json(search.error.body);
      return await respond(search, req, res);
    } catch (err) {
      console.error('weeding-search error:', err);
      return res.status(500).json({
        error: 'An error occurred while querying the database.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  };

  router.get('/count', handle(async ({ needsSubjectJoin, fromWhere, params }, req, res) => {
    const counted = needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*';
    const result = await pool.query(`SELECT COUNT(${counted}) AS total ${fromWhere}`, params);
    res.status(200).json({ total: parseInt(result.rows[0].total, 10) });
  }));

  router.get('/results', handle(async (search, req, res) => {
    const { needsSubjectJoin, prefix, fromWhere, matchColumns, params, types } = search;
    const columns = ['item_barcode', 'catalog_author', 'catalog_title', 'item_status', 'item_last_activity_date']
      .map(column => `${prefix}${column}`).join(', ');
    // A subject search joins one row per subject, so an item could otherwise repeat
    const result = await pool.query(`
      SELECT ${needsSubjectJoin ? 'DISTINCT ' : ''}${columns}, ${prefix}library_quantity AS quantity, ${matchColumns}
      ${fromWhere}
      ORDER BY ${prefix}item_barcode
      LIMIT ${MAX_ROWS}
    `, params);

    const isLimited = result.rows.length === MAX_ROWS;
    res.status(200).json({
      totalItems: result.rows.length,
      isLimited,
      limitMessage: isLimited ? `Results limited to ${MAX_ROWS} items. Use more specific filters to see all matching items.` : null,
      items: result.rows.map(row => withMatched(row, types))
    });
  }));

  router.get('/top-items', handle(async (search, req, res) => {
    const { needsSubjectJoin, fromWhere, matchColumns, params, types } = search;
    const requested = req.query.top === undefined || req.query.top === '' ? DEFAULT_TOP_LIMIT : Number(req.query.top);
    if (!TOP_LIMITS.includes(requested)) {
      return res.status(400).json({ error: 'Invalid top limit', validOptions: TOP_LIMITS, provided: req.query.top });
    }
    const isVerbose = req.query.verbose === 'true' || req.query.verbose === '1';

    const source = needsSubjectJoin
      ? `SELECT DISTINCT ON (bd.item_barcode) bd.*, ${matchColumns} ${fromWhere} ORDER BY bd.item_barcode`
      : `SELECT *, ${matchColumns} ${fromWhere}`;
    const result = await pool.query(
      `WITH matching AS (${source}) ${isVerbose ? topCopiesQuery(requested) : topTitlesQuery(requested, types)}`,
      params
    );

    const items = result.rows.map(row => ({
      ...withMatched(row, types),
      time_frame: parseFloat(row.time_frame) || 0,
      average_annual_turnover: parseFloat(row.average_annual_turnover) || 0,
      ...(isVerbose
        ? { title_total_charges: parseFloat(row.title_total_charges) || 0 }
        : { copy_count: parseInt(row.copy_count, 10) || 1 })
    }));
    return res.status(200).json(isVerbose ? shapeTopCopies(items, requested) : shapeTopTitles(items, requested));
  }));

  return router;
};
