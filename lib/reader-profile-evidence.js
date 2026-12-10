// Builds an aggregate-only evidence bundle describing demand for a collection. It contains no
// patron data and no LLM calls; the propagation route and the MCP tool both use it.

const DEFAULT_TOP_TITLES = 100;
const DEFAULT_TOP_AUTHORS = 25;
const MAX_TOP_AUTHORS = 50;
const DEFAULT_RECENT_MONTHS = 24;
const MAX_RECENT_MONTHS = 120;
const LIST_LIMIT = 25;
const DISTRIBUTION_LIMIT = 20;
const MIN_COPIES_FOR_GAP = 5;
const GAP_UNDER_RATIO = 1.25;
const GAP_OVER_RATIO = 0.75;
const TREND_MONTHS = 24;

const DISTRIBUTIONS = [
  { key: 'bisac', expr: 'b.bisac' },
  { key: 'geography', expr: 'b.geography' },
  { key: 'category1', expr: 'b.item_category1' },
  { key: 'category2', expr: 'b.item_category2' },
  { key: 'category3', expr: 'b.item_category3' },
  { key: 'itemType', expr: 'b.item_type' },
  {
    key: 'collectionAge',
    expr: `CASE
      WHEN b.item_created_date IS NULL THEN NULL
      WHEN b.item_created_date >= NOW() - INTERVAL '1 year' THEN '0-1 years'
      WHEN b.item_created_date >= NOW() - INTERVAL '3 years' THEN '1-3 years'
      WHEN b.item_created_date >= NOW() - INTERVAL '5 years' THEN '3-5 years'
      WHEN b.item_created_date >= NOW() - INTERVAL '10 years' THEN '5-10 years'
      ELSE '10+ years' END`
  },
  {
    key: 'deiCategory',
    expr: 'dei.dei_category',
    join: 'JOIN dei_books dei ON dei.barcode = b.item_barcode'
  },
  {
    key: 'subject',
    expr: 'bs.subject',
    join: 'JOIN barcodesearch bs ON bs.item_barcode = b.item_barcode',
    extraWhere: 'LENGTH(bs.subject) <= 50'
  }
];

const ON_LOAN_STATUSES = "('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT')";

function cleanText(value, maxLength = 250) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function toInt(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.round(numeric) : 0;
}

function round(value, places = 2) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function clampInt(value, defaultValue, min, max) {
  if (value === undefined || value === null || value === '') return defaultValue;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return defaultValue;
  return Math.min(max, Math.max(min, Math.round(numeric)));
}

function buildScope({ TABLE, collectionCodes, libraryCodes }) {
  const params = [collectionCodes];
  const conditions = [
    'LOWER(TRIM(b.item_collection)) = ANY($1::text[])',
    'NOT EXISTS (SELECT 1 FROM active_exclusion_list el WHERE el.barcode = b.item_barcode)'
  ];
  if (libraryCodes.length > 0) {
    params.push(libraryCodes);
    conditions.push(`LOWER(TRIM(b.item_library_code)) = ANY($${params.length}::text[])`);
  }
  return { from: `FROM ${TABLE} b`, where: conditions.join(' AND '), params };
}

function titleKey(alias = 'b') {
  return `LOWER(TRIM(${alias}.catalog_title)), LOWER(TRIM(COALESCE(${alias}.catalog_author, '')))`;
}

function shapeTitle(row) {
  const entry = {
    title: cleanText(row.title, 255),
    author: cleanText(row.author, 255),
    totalCheckouts: toInt(row.total_checkouts),
    copies: toInt(row.copies)
  };
  for (const [key, column] of [['bisac', 'bisac'], ['geography', 'geography'],
    ['category1', 'category1'], ['category2', 'category2'], ['category3', 'category3']]) {
    const value = cleanText(row[column]);
    if (value) entry[key] = value;
  }
  if (row.latest_copy_added) {
    const date = new Date(row.latest_copy_added);
    if (!Number.isNaN(date.getTime())) entry.latestCopyAdded = date.toISOString().slice(0, 10);
  }
  return entry;
}

// Adds shares and a demand/supply ratio to raw distribution rows.
function shapeDistribution(rows, totals) {
  return rows.map(row => {
    const copies = toInt(row.copies);
    const checkouts = toInt(row.checkouts);
    const checkoutShare = totals.checkouts > 0 ? checkouts / totals.checkouts : 0;
    const copyShare = totals.copies > 0 ? copies / totals.copies : 0;
    return {
      value: cleanText(row.value),
      titles: toInt(row.titles),
      copies,
      checkouts,
      checkoutShare: round(checkoutShare * 100, 1),
      copyShare: round(copyShare * 100, 1),
      demandSupplyRatio: copyShare > 0 ? round(checkoutShare / copyShare) : null
    };
  });
}

// Categories whose share of checkouts is well above (or below) their share of copies.
function computeDemandVsSupply(distributions) {
  const underSupplied = [];
  const overSupplied = [];
  for (const [dimension, entries] of Object.entries(distributions)) {
    if (dimension === 'collectionAge') continue;
    for (const entry of entries) {
      if (!entry.value || entry.value === 'Unknown' || entry.copies < MIN_COPIES_FOR_GAP || entry.demandSupplyRatio === null) continue;
      const item = { dimension, ...entry };
      if (entry.demandSupplyRatio >= GAP_UNDER_RATIO) underSupplied.push(item);
      else if (entry.demandSupplyRatio <= GAP_OVER_RATIO) overSupplied.push(item);
    }
  }
  underSupplied.sort((a, b) => b.demandSupplyRatio - a.demandSupplyRatio || b.checkouts - a.checkouts);
  overSupplied.sort((a, b) => a.demandSupplyRatio - b.demandSupplyRatio || b.copies - a.copies);
  return {
    method: `checkoutShare / copyShare; under-supplied >= ${GAP_UNDER_RATIO}, over-supplied <= ${GAP_OVER_RATIO}; categories with fewer than ${MIN_COPIES_FOR_GAP} copies are ignored`,
    underSupplied: underSupplied.slice(0, LIST_LIMIT),
    overSupplied: overSupplied.slice(0, LIST_LIMIT)
  };
}

async function buildReaderProfileEvidence(pool, TABLES, input = {}) {
  const collectionCodes = (input.collectionCodes || []).map(code => String(code).trim().toLowerCase()).filter(Boolean);
  const libraryCodes = (input.libraryCodes || []).map(code => String(code).trim().toLowerCase()).filter(Boolean);
  if (collectionCodes.length === 0) {
    throw new Error('collectionCodes is required.');
  }
  const selectedTopTitleCount = clampInt(input.topTitleCount, DEFAULT_TOP_TITLES, 0, 200);
  const topAuthorCount = clampInt(input.topAuthorCount, DEFAULT_TOP_AUTHORS, 0, MAX_TOP_AUTHORS);
  const recentMonths = clampInt(input.recentMonths, DEFAULT_RECENT_MONTHS, 1, MAX_RECENT_MONTHS);

  const TABLE = TABLES.SEARCHTABLE;
  const TH_TABLE = 'transaction_history';
  const scope = buildScope({ TABLE, collectionCodes, libraryCodes });
  const warnings = [];

  const run = (sql, extraParams = []) => pool.query(sql, [...scope.params, ...extraParams]);
  // Optional sections must not take down the whole bundle if a supporting table is unavailable.
  const optional = async (name, fn, fallback) => {
    try {
      return await fn();
    } catch (error) {
      warnings.push(`${name} unavailable: ${error.message}`);
      return fallback;
    }
  };

  const titleFilter = "b.catalog_title IS NOT NULL AND TRIM(b.catalog_title) <> ''";
  const limitParam = `$${scope.params.length + 1}`;
  const monthsParam = `$${scope.params.length + 2}`;

  const totalsPromise = run(
    `SELECT COUNT(*)::int AS copies,
            COUNT(DISTINCT (${titleKey()}))::int AS titles,
            COALESCE(SUM(COALESCE(b.item_legacy_total_charges, 0)), 0)::bigint AS checkouts,
            COUNT(*) FILTER (WHERE COALESCE(b.item_legacy_total_charges, 0) < 2)::int AS low_circulation_copies,
            COUNT(*) FILTER (WHERE b.item_status IN ${ON_LOAN_STATUSES})::int AS on_loan_copies,
            MIN(b.item_created_date) AS earliest_copy_added,
            MAX(b.item_created_date) AS latest_copy_added
     ${scope.from}
     WHERE ${scope.where} AND ${titleFilter}`
  );

  const topLifetimePromise = selectedTopTitleCount > 0 ? run(
    `SELECT MAX(b.catalog_title) AS title, MAX(b.catalog_author) AS author,
            SUM(COALESCE(b.item_legacy_total_charges, 0))::int AS total_checkouts,
            COUNT(*)::int AS copies,
            MAX(b.bisac) AS bisac, MAX(b.geography) AS geography,
            MAX(b.item_category1) AS category1, MAX(b.item_category2) AS category2, MAX(b.item_category3) AS category3,
            MAX(b.item_created_date) AS latest_copy_added
     ${scope.from}
     WHERE ${scope.where} AND ${titleFilter}
     GROUP BY ${titleKey()}
     ORDER BY total_checkouts DESC, title ASC
     LIMIT ${limitParam}`,
    [selectedTopTitleCount]
  ) : Promise.resolve({ rows: [] });

  const recentSql = `
    SELECT MAX(b.catalog_title) AS title, MAX(b.catalog_author) AS author,
           COUNT(th.item_barcode)::int AS recent_checkouts,
           SUM(COALESCE(b.item_legacy_total_charges, 0))::int AS total_checkouts,
           COUNT(DISTINCT b.item_barcode)::int AS copies,
           MAX(b.bisac) AS bisac, MAX(b.geography) AS geography,
           MAX(b.item_category1) AS category1, MAX(b.item_category2) AS category2, MAX(b.item_category3) AS category3,
           MAX(b.item_created_date) AS latest_copy_added
    ${scope.from}
    JOIN ${TH_TABLE} th ON th.item_barcode = b.item_barcode
    WHERE ${scope.where} AND ${titleFilter}
      AND th.trans_stat_desc != 'Discharge Item'
      AND th.trans_stat_date >= NOW() - (${monthsParam}::int * INTERVAL '1 month')
    GROUP BY ${titleKey()}
    ORDER BY recent_checkouts DESC, title ASC
    LIMIT ${limitParam}`;

  const trendSql = `
    SELECT TO_CHAR(th.trans_stat_date, 'YYYY-MM') AS month, COUNT(*)::int AS checkouts
    ${scope.from}
    JOIN ${TH_TABLE} th ON th.item_barcode = b.item_barcode
    WHERE ${scope.where}
      AND th.trans_stat_desc != 'Discharge Item'
      AND th.trans_stat_date >= NOW() - ($${scope.params.length + 1}::int * INTERVAL '1 month')
    GROUP BY 1
    ORDER BY 1`;

  const authorsPromise = topAuthorCount > 0 ? optional('authors', () => run(
    `SELECT MAX(b.catalog_author) AS value,
            COUNT(DISTINCT (${titleKey()}))::int AS titles,
            COUNT(*)::int AS copies,
            SUM(COALESCE(b.item_legacy_total_charges, 0))::int AS checkouts
     ${scope.from}
     WHERE ${scope.where} AND ${titleFilter}
       AND b.catalog_author IS NOT NULL AND TRIM(b.catalog_author) <> ''
     GROUP BY LOWER(TRIM(b.catalog_author))
     ORDER BY checkouts DESC, value ASC
     LIMIT ${limitParam}`,
    [topAuthorCount]
  ), { rows: [] }) : Promise.resolve({ rows: [] });

  const distributionPromises = DISTRIBUTIONS.map(dimension => optional(
    `distribution ${dimension.key}`,
    async () => {
      const where = [scope.where, titleFilter, `${dimension.expr} IS NOT NULL`, `TRIM(${dimension.expr}::text) <> ''`];
      if (dimension.extraWhere) where.push(dimension.extraWhere);
      const result = await run(
        `SELECT TRIM(${dimension.expr}::text) AS value,
                COUNT(DISTINCT (${titleKey()}))::int AS titles,
                COUNT(DISTINCT b.item_barcode)::int AS copies,
                SUM(COALESCE(b.item_legacy_total_charges, 0))::int AS checkouts
         ${scope.from} ${dimension.join || ''}
         WHERE ${where.join(' AND ')}
         GROUP BY 1
         ORDER BY checkouts DESC, value ASC
         LIMIT ${limitParam}`,
        [DISTRIBUTION_LIMIT]
      );
      return result.rows;
    },
    []
  ));

  const [totalsResult, topLifetimeResult, authorsResult, ...distributionRows] = await Promise.all([
    totalsPromise,
    topLifetimePromise,
    authorsPromise,
    ...distributionPromises
  ]);

  const authorNames = authorsResult.rows
    .map(row => cleanText(row.value).toLowerCase())
    .filter(Boolean);
  const recentAuthorsPromise = authorNames.length > 0 ? optional('recent author demand', () => run(
    `SELECT LOWER(TRIM(b.catalog_author)) AS author_key,
            COUNT(th.item_barcode)::int AS recent_checkouts
     ${scope.from}
     JOIN ${TH_TABLE} th ON th.item_barcode = b.item_barcode
     WHERE ${scope.where} AND ${titleFilter}
       AND b.catalog_author IS NOT NULL AND TRIM(b.catalog_author) <> ''
       AND LOWER(TRIM(b.catalog_author)) = ANY($${scope.params.length + 1}::text[])
       AND th.trans_stat_desc != 'Discharge Item'
       AND th.trans_stat_date >= NOW() - ($${scope.params.length + 2}::int * INTERVAL '1 month')
     GROUP BY LOWER(TRIM(b.catalog_author))`,
    [authorNames, recentMonths]
  ), { rows: [] }) : Promise.resolve({ rows: [] });

  const [recentResult, recentAuthorsResult, trendResult] = await Promise.all([
    selectedTopTitleCount > 0
      ? optional('recent demand', () => run(recentSql, [selectedTopTitleCount, recentMonths]), { rows: [] })
      : Promise.resolve({ rows: [] }),
    recentAuthorsPromise,
    optional('monthly trend', () => run(trendSql, [Math.max(recentMonths, TREND_MONTHS)]), { rows: [] })
  ]);

  const totalsRow = totalsResult.rows[0] || {};
  const totals = {
    copies: toInt(totalsRow.copies),
    titles: toInt(totalsRow.titles),
    checkouts: toInt(totalsRow.checkouts)
  };
  totals.averageCheckoutsPerCopy = totals.copies > 0 ? round(totals.checkouts / totals.copies) : 0;
  totals.lowCirculationCopyPercent = totals.copies > 0
    ? round((toInt(totalsRow.low_circulation_copies) / totals.copies) * 100, 1) : 0;
  totals.onLoanOrHeldCopyPercent = totals.copies > 0
    ? round((toInt(totalsRow.on_loan_copies) / totals.copies) * 100, 1) : 0;
  if (totalsRow.earliest_copy_added) totals.earliestCopyAdded = new Date(totalsRow.earliest_copy_added).toISOString().slice(0, 10);
  if (totalsRow.latest_copy_added) totals.latestCopyAdded = new Date(totalsRow.latest_copy_added).toISOString().slice(0, 10);

  const topByLifetime = topLifetimeResult.rows.map(shapeTitle);
  const lifetimeRank = new Map(topByLifetime.map((entry, index) => [`${entry.title.toLowerCase()}|${entry.author.toLowerCase()}`, index + 1]));

  const topRecent = recentResult.rows.map((row, index) => {
    const entry = shapeTitle(row);
    delete entry.totalCheckouts;
    const recentCheckouts = toInt(row.recent_checkouts);
    const lifetimeCheckouts = toInt(row.total_checkouts);
    return {
      ...entry,
      recentCheckouts,
      lifetimeCheckouts,
      recentRank: index + 1,
      lifetimeRank: lifetimeRank.get(`${entry.title.toLowerCase()}|${entry.author.toLowerCase()}`) || null,
      recentShareOfLifetimePercent: lifetimeCheckouts > 0 ? round((recentCheckouts / lifetimeCheckouts) * 100, 1) : null
    };
  });

  // Titles whose demand is concentrated in the recent window, regardless of lifetime rank.
  const risingTitles = topRecent
    .filter(entry => entry.recentCheckouts >= 3 && entry.recentShareOfLifetimePercent !== null)
    .sort((a, b) => b.recentShareOfLifetimePercent - a.recentShareOfLifetimePercent || b.recentCheckouts - a.recentCheckouts)
    .slice(0, LIST_LIMIT);

  const distributions = {};
  DISTRIBUTIONS.forEach((dimension, index) => {
    const shaped = shapeDistribution(distributionRows[index] || [], totals);
    if (shaped.length > 0) distributions[dimension.key] = shaped;
  });

  const recentAuthorCounts = new Map(recentAuthorsResult.rows.map(row => [row.author_key, toInt(row.recent_checkouts)]));
  const topAuthors = shapeDistribution(authorsResult.rows, totals).map(({ value, titles, copies, checkouts, checkoutShare }) => ({
    author: value,
    titles,
    copies,
    checkouts,
    checkoutShare,
    recentCheckouts: recentAuthorCounts.get(cleanText(value).toLowerCase()) || 0
  }));

  const monthlyTrend = trendResult.rows
    .slice(-TREND_MONTHS)
    .map(row => ({ month: row.month, checkouts: toInt(row.checkouts) }));

  return {
    scope: {
      collectionCodes,
      libraryCodes: libraryCodes.length > 0 ? libraryCodes : 'all libraries',
      topTitleCount: selectedTopTitleCount,
      topAuthorCount,
      recentMonths,
      generatedAt: new Date().toISOString(),
      measures: {
        lifetimeCheckouts: 'bookdatadev.item_legacy_total_charges summed across copies',
        recentCheckouts: `transaction_history charges in the last ${recentMonths} months (discharges excluded)`,
        recentAuthorCheckouts: `transaction_history charges by author in the last ${recentMonths} months (discharges excluded)`,
        shares: 'percent of the scoped collection total'
      }
    },
    totals,
    topByLifetime,
    topRecent,
    risingTitles,
    distributions,
    demandVsSupply: computeDemandVsSupply(distributions),
    topAuthors,
    monthlyTrend,
    warnings
  };
}

function summariseEvidence(evidence) {
  return {
    titlesInCollection: evidence.totals.titles,
    copiesInCollection: evidence.totals.copies,
    lifetimeTitlesAnalysed: evidence.topByLifetime.length,
    recentTitlesAnalysed: evidence.topRecent.length,
    authorsAnalysed: evidence.topAuthors.length,
    recentMonths: evidence.scope.recentMonths,
    distributionsUsed: Object.keys(evidence.distributions),
    warnings: evidence.warnings
  };
}

module.exports = {
  buildReaderProfileEvidence,
  summariseEvidence,
  DEFAULT_TOP_TITLES,
  DEFAULT_TOP_AUTHORS,
  DEFAULT_RECENT_MONTHS,
  MAX_RECENT_MONTHS,
  MAX_TOP_AUTHORS
};
