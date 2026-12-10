const HEALTHY_ITEM_METRICS = [
  { key: 'doa', type: 'DOA', metric: 'Dead On Arrival', metricResponseField: 'createdMonths' },
  { key: 'dead', type: 'Dead', metric: 'Dead', metricResponseField: 'inactiveMonths' },
  { key: 'age', type: 'Age', metric: 'Age', metricResponseField: 'createdMonths' },
  { key: 'grubby', type: 'Grubby', metric: 'Grubby', metricResponseField: 'minCharges' }
];

const DEFAULT_STATUS_EXAMPLES = [
  '/api/targets-charts?chartType=Grubby&status=missing',
  '/api/targets-charts?chartType=Dead&status=lost,claimed',
  '/api/targets-charts?chartType=Dead&status=on-loan,available'
];

function buildMonthsMatchCondition(dateColumn, metricColumn) {
  // Large intervals can overflow PostgreSQL's date range; compare local calendar time instead.
  return `(${metricColumn} IS NULL OR CASE
    WHEN ${metricColumn} > 60000 THEN
      EXTRACT(EPOCH FROM NOW()::timestamp) - EXTRACT(EPOCH FROM ${dateColumn}::timestamp) >= ${metricColumn}::numeric * 2592000
    ELSE ${dateColumn} <= NOW() - (${metricColumn} * INTERVAL '30 days')
  END)`;
}

function buildStatusFilter(statusParam, examples = DEFAULT_STATUS_EXAMPLES, { includeLostAssumedByDefault = false } = {}) {
  const statusMap = {
    missing: 'MISSING',
    lost: 'LOST-ASSUM',
    claimed: 'LOST-CLAIM',
    intransit: 'INTRANSIT',
    'on-loan': 'ON-LOAN',
    holds: 'HOLDS'
  };
  const baseExclusions = ['AVAIL_SOON'];

  if (!statusParam) {
    const defaultExclusions = [
      'MISSING',
      ...(includeLostAssumedByDefault ? [] : ['LOST-ASSUM']),
      'LOST-CLAIM',
      ...baseExclusions
    ];
    return {
      clause: `bd.item_status NOT IN (${defaultExclusions.map((status) => `'${status}'`).join(', ')})`
    };
  }

  const statuses = statusParam.split(',').map((status) => status.trim().toLowerCase()).filter(Boolean);
  const validStatuses = [...Object.keys(statusMap), 'available'];
  const invalidStatuses = statuses.filter((status) => !validStatuses.includes(status));

  if (invalidStatuses.length > 0) {
    return {
      error: {
        error: 'Invalid status parameter(s)',
        validOptions: validStatuses,
        invalidProvided: invalidStatuses,
        examples
      }
    };
  }

  const availableRequested = statuses.includes('available');
  const otherStatuses = statuses.filter((status) => status !== 'available');
  const otherDatabaseStatuses = otherStatuses.map((status) => statusMap[status]);
  const excludedStatuses = Object.values(statusMap);

  if (availableRequested && otherDatabaseStatuses.length === 0) {
    return {
      clause: `bd.item_status NOT IN (${excludedStatuses.map((status) => `'${status}'`).join(', ')}, ${baseExclusions.map((status) => `'${status}'`).join(', ')})`
    };
  }

  if (availableRequested && otherDatabaseStatuses.length > 0) {
    return {
      clause: `(bd.item_status IN (${otherDatabaseStatuses.map((status) => `'${status}'`).join(', ')}) OR bd.item_status NOT IN (${excludedStatuses.map((status) => `'${status}'`).join(', ')}, ${baseExclusions.map((status) => `'${status}'`).join(', ')}))`
    };
  }

  if (otherDatabaseStatuses.length === 0) {
    return {
      clause: "bd.item_status != 'AVAIL_SOON'"
    };
  }

  return {
    clause: `bd.item_status IN (${otherDatabaseStatuses.map((status) => `'${status}'`).join(', ')})`
  };
}

function buildInvalidReasonExpression(windowClause = '') {
  return `CASE
          WHEN BOOL_OR(is_doa)${windowClause} THEN 'doa'
          WHEN BOOL_OR(is_dead)${windowClause} THEN 'dead'
          WHEN BOOL_OR(is_grubby)${windowClause} THEN 'grubby'
          WHEN BOOL_OR(is_age)${windowClause} THEN 'age'
          ELSE NULL
        END`;
}

function buildHealthyItemsCtes({ tableName, whereClause, metricParamRefs, metrics = HEALTHY_ITEM_METRICS, includeStatisticsFields = false }) {
  const normalizedLastActivityDate = `COALESCE(CASE
    WHEN bd.item_last_activity_date IS NULL OR bd.item_last_activity_date < '1970-01-01' THEN CURRENT_DATE
    ELSE bd.item_last_activity_date
  END, CURRENT_DATE)`;

  return `
    collection_metrics AS (
      SELECT
        ct.library,
        ct.collection,
        ${metrics.map((metric) => `
        MAX(ct.metric_value) FILTER (
          WHERE LOWER(ct.metric) = LOWER(${metricParamRefs[metric.key]})
        ) AS ${metric.key}_metric_value,
        MAX(ct.threshold_value) FILTER (
          WHERE LOWER(ct.metric) = LOWER(${metricParamRefs[metric.key]})
        ) AS ${metric.key}_threshold_value`).join(',')}
      FROM collection_thresholds ct
      WHERE LOWER(ct.metric) IN (
        ${metrics.map((metric) => `LOWER(${metricParamRefs[metric.key]})`).join(', ')}
      )
      GROUP BY ct.library, ct.collection
    ),
    item_checks AS (
      SELECT
        bd.item_library_code AS library_code,
        bd.item_collection AS collection_code,
        bd.item_barcode,
        ${includeStatisticsFields ? `bd.item_created_date, bd.item_last_activity_date, bd.item_legacy_total_charges,` : ''}
        (
          COALESCE(bd.item_legacy_total_charges, 0) <= 1
          AND ${buildMonthsMatchCondition('bd.item_created_date', 'cm.doa_metric_value')}
        ) AS is_doa,
        ${buildMonthsMatchCondition(normalizedLastActivityDate, 'cm.dead_metric_value')} AS is_dead,
        (
          cm.grubby_metric_value IS NULL
          OR COALESCE(bd.item_legacy_total_charges, 0) >= cm.grubby_metric_value
        ) AS is_grubby,
        ${buildMonthsMatchCondition('bd.item_created_date', 'cm.age_metric_value')} AS is_age
      FROM ${tableName} bd
      LEFT JOIN collection_metrics cm
        ON cm.library = bd.item_library_code
        AND cm.collection = bd.item_collection
      ${whereClause}
    ),
    classified_items AS (
      SELECT
        library_code,
        collection_code,
        item_barcode,
        BOOL_OR(is_doa) AS is_doa,
        BOOL_OR(is_dead) AS is_dead,
        BOOL_OR(is_grubby) AS is_grubby,
        BOOL_OR(is_age) AS is_age,
        ${buildInvalidReasonExpression()} AS invalid_reason
      FROM item_checks
      GROUP BY library_code, collection_code, item_barcode
    )
  `;
}

module.exports = {
  HEALTHY_ITEM_METRICS,
  buildHealthyItemsCtes,
  buildInvalidReasonExpression,
  buildMonthsMatchCondition,
  buildStatusFilter
};
