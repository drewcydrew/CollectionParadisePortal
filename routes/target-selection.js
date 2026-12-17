const { resolveCollectionGroupNames } = require('./collection-group-resolver');
const {
  HEALTHY_ITEM_METRICS,
  buildHealthyItemsCtes,
  buildStatusFilter
} = require('./healthy-items-query');
const { buildCategoryFilters } = require('./item-category-filters');

const METRIC_TYPE_ORDER = ['doa', 'dead', 'grubby', 'age'];
const VALID_METRIC_TYPES = METRIC_TYPE_ORDER.map((key) =>
  HEALTHY_ITEM_METRICS.find((metric) => metric.key === key).type
);
const STATUS_EXAMPLES = [
  '/api/results-by-target?metricType=DOA&status=missing',
  '/api/results-by-target?metricType=Dead&status=lost,claimed',
  '/api/results-by-target?metricType=Grubby&status=on-loan,available'
];

function parseCodeList(value) {
  if (value === undefined) return [];
  if (typeof value !== 'string') return null;
  return value.split(',').map((code) => code.trim()).filter(Boolean);
}

function parseMetricTypes(value) {
  if (typeof value !== 'string') return null;
  const requestedTypes = value.split(',').map((type) => type.trim()).filter(Boolean);
  if (requestedTypes.length === 0) return null;

  const metricByType = new Map(
    HEALTHY_ITEM_METRICS.map((metric) => [metric.type.toLowerCase(), metric])
  );
  const selectedKeys = new Set();
  for (const requestedType of requestedTypes) {
    const metric = metricByType.get(requestedType.toLowerCase());
    if (!metric) return null;
    selectedKeys.add(metric.key);
  }
  return METRIC_TYPE_ORDER
    .filter((key) => selectedKeys.has(key))
    .map((key) => HEALTHY_ITEM_METRICS.find((metric) => metric.key === key));
}

async function prepareTargetSelection(pool, tableName, query, { includeStatisticsFields = false } = {}) {
  const { metricType, libraryCode, collectionCode, collectionGroup, status: statusParam, bisac, dei } = query;
  const selectedMetrics = parseMetricTypes(metricType);
  if (!selectedMetrics) {
    return { error: {
      error: 'A valid metricType parameter is required',
      validOptions: VALID_METRIC_TYPES,
      invalidProvided: metricType,
      examples: [
        '/api/results-by-target?libraryCode=Broadmeadows%20Library&collectionGroup=Adult&metricType=Grubby',
        '/api/results-by-target?libraryCode=Broadmeadows%20Library&collectionGroup=Adult&metricType=DOA,Grubby'
      ]
    } };
  }

  const libraryCodes = parseCodeList(libraryCode);
  const collectionCodes = parseCodeList(collectionCode);
  if (libraryCodes === null || collectionCodes === null || (collectionGroup !== undefined && typeof collectionGroup !== 'string')) {
    return { error: { error: 'libraryCode, collectionCode, and collectionGroup must be comma-separated strings' } };
  }
  if (statusParam !== undefined && typeof statusParam !== 'string') {
    return { error: { error: 'status must be a comma-separated string' } };
  }
  const statusFilter = buildStatusFilter(statusParam, STATUS_EXAMPLES, {
    includeLostAssumedByDefault: true
  });
  if (statusFilter.error) return { error: statusFilter.error };

  const collectionGroupNames = await resolveCollectionGroupNames(pool, collectionGroup);
  const normalizedCollectionCodes = [...new Set([
    ...collectionCodes.map((code) => code.toLowerCase()),
    ...collectionGroupNames
  ])];
  const params = [];
  const whereConditions = [statusFilter.clause, 'NOT EXISTS (SELECT 1 FROM active_exclusion_list ex WHERE ex.barcode = bd.item_barcode)'];
  if (libraryCodes.length > 0) {
    whereConditions.push(`LOWER(bd.item_library_code) = ANY($${params.length + 1}::text[])`);
    params.push(libraryCodes.map((code) => code.toLowerCase()));
  }
  if (normalizedCollectionCodes.length > 0) {
    whereConditions.push(`LOWER(bd.item_collection) = ANY($${params.length + 1}::text[])`);
    params.push(normalizedCollectionCodes);
  }
  const categoryFilters = buildCategoryFilters({ bisac, dei }, params);
  if (categoryFilters.error) return { error: categoryFilters.error };
  whereConditions.push(...categoryFilters.conditions);
  const metricParamRefs = {};
  HEALTHY_ITEM_METRICS.forEach((item) => {
    metricParamRefs[item.key] = `$${params.length + 1}`;
    params.push(item.metric);
  });
  const selectedMetricParam = `$${params.length + 1}`;
  params.push(selectedMetrics.map((metric) => metric.key));
  const whereClause = `WHERE ${whereConditions.join(' AND ')}`;
  const ctes = buildHealthyItemsCtes({ tableName, whereClause, metricParamRefs, includeStatisticsFields });
  return { selectedMetrics, selectedMetricParam, params, whereClause, ctes };
}

module.exports = { prepareTargetSelection };
