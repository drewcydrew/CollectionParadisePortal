const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const targetsChartsFactory = require('../routes/targets-charts');
const resultsByTargetFactory = require('../routes/results-by-target');
const { buildMonthsMatchCondition } = require('../routes/healthy-items-query');

async function requestHealthyItemsChart(rowOverrides = {}) {
  const queries = [];
  const mockPool = {
    async query(sql, params = []) {
      queries.push({ sql, params });
      return {
        rows: [{
          library_code: 'Branch Library',
          collection_code: 'Adult Fiction',
          total_items: '20',
          invalid_items: '8',
          doa_items: '2',
          dead_items: '3',
          age_items: '2',
          grubby_items: '1',
          metric_combinations: [
            { metrics: ['doa'], count: 2 },
            { metrics: ['dead'], count: 3 },
            { metrics: ['age'], count: 2 },
            { metrics: ['grubby'], count: 1 }
          ],
          doa_metric_value: '6',
          doa_threshold_value: '2',
          dead_metric_value: '12',
          dead_threshold_value: '3',
          age_metric_value: '24',
          age_threshold_value: '4',
          grubby_metric_value: '5',
          grubby_threshold_value: '1',
          ...rowOverrides
        }]
      };
    }
  };
  const app = express();
  app.use('/api/targets-charts', targetsChartsFactory(
    mockPool,
    { SEARCHTABLE: 'bookdata' },
    { get: () => null, set: () => {} }
  ));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/targets-charts?chartType=healthyitems&libraryCode=Branch%20Library&collectionCode=Adult%20Fiction&status=missing`
    );
    return { status: response.status, body: await response.json(), queries };
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

test('healthyitems returns inclusive metric counts and combination counts', async () => {
  const response = await requestHealthyItemsChart();

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    chartType: 'healthyitems',
    byLibrary: [{
      libraryCode: 'Branch Library',
      collections: [{
        collectionCode: 'Adult Fiction',
        totalItems: 20,
        invalidItems: 8,
        doaItems: 2,
        deadItems: 3,
        ageItems: 2,
        grubbyItems: 1,
        metricCombinations: [
          { metrics: ['doa'], count: 2 },
          { metrics: ['dead'], count: 3 },
          { metrics: ['age'], count: 2 },
          { metrics: ['grubby'], count: 1 }
        ],
        doa: {
          matchingItems: 2,
          totalItems: 20,
          createdMonths: 6,
          thresholdValue: 2
        },
        dead: {
          matchingItems: 3,
          totalItems: 20,
          inactiveMonths: 12,
          thresholdValue: 3
        },
        age: {
          matchingItems: 2,
          totalItems: 20,
          createdMonths: 24,
          thresholdValue: 4
        },
        grubby: {
          matchingItems: 1,
          totalItems: 20,
          minCharges: 5,
          thresholdValue: 1
        }
      }]
    }]
  });

  const [{ sql, params }] = response.queries;
  assert.match(sql, /WITH\s+collection_metrics AS/);
  for (const reason of ['doa', 'dead', 'age', 'grubby']) {
    assert.match(sql, new RegExp(`AS ${reason}_metric_value`));
    assert.match(sql, new RegExp(`AS ${reason}_threshold_value`));
  }
  assert.match(sql, /COUNT\(DISTINCT CASE WHEN ci\.invalid_reason IS NOT NULL THEN ci\.item_barcode END\) AS invalid_items/);
  for (const reason of ['doa', 'dead', 'age', 'grubby']) {
    assert.match(sql, new RegExp(`COUNT\\(DISTINCT CASE WHEN ci\\.is_${reason} THEN ci\\.item_barcode END\\)`));
  }
  assert.deepEqual(params, [
    'Branch Library',
    'adult fiction',
    'Dead On Arrival',
    'Dead',
    'Age',
    'Grubby'
  ]);
  assert.match(sql, /bd\.item_status IN \('MISSING'\)/);
  assert.match(sql, /bd\.item_created_date >= '1970-01-01'/);

  const precedence = [
    "WHEN BOOL_OR(is_doa) THEN 'doa'",
    "WHEN BOOL_OR(is_dead) THEN 'dead'",
    "WHEN BOOL_OR(is_grubby) THEN 'grubby'",
    "WHEN BOOL_OR(is_age) THEN 'age'"
  ].map(condition => sql.indexOf(condition));
  assert.ok(precedence.every(index => index >= 0));
  assert.deepEqual(precedence, [...precedence].sort((a, b) => a - b));
  assert.match(sql, /COALESCE\(bd\.item_legacy_total_charges, 0\) <= 1/);
  assert.match(sql, /COALESCE\(CASE\s+WHEN bd\.item_last_activity_date IS NULL OR bd\.item_last_activity_date < '1970-01-01' THEN CURRENT_DATE\s+ELSE bd\.item_last_activity_date\s+END, CURRENT_DATE\) <= NOW\(\)/);
  assert.match(sql, /bd\.item_created_date <= NOW\(\)/);
  assert.match(sql, /cm\.dead_metric_value IS NULL OR CASE/);
  assert.match(sql, /COALESCE\(bd\.item_legacy_total_charges, 0\) >= cm\.grubby_metric_value/);
});

test('healthyitems returns an empty combination array when no items match', async () => {
  const response = await requestHealthyItemsChart({
    invalid_items: '0',
    doa_items: '0',
    dead_items: '0',
    age_items: '0',
    grubby_items: '0',
    metric_combinations: []
  });
  assert.equal(response.status, 200);
  const [collection] = response.body.byLibrary[0].collections;
  assert.equal(collection.invalidItems, 0);
  assert.deepEqual(collection.metricCombinations, []);
});

test('healthyitems preserves null metric and threshold values in nested reason details', async () => {
  const response = await requestHealthyItemsChart({
    doa_metric_value: null,
    doa_threshold_value: null,
    dead_metric_value: null,
    dead_threshold_value: null,
    age_metric_value: null,
    age_threshold_value: null,
    grubby_metric_value: null,
    grubby_threshold_value: null
  });

  assert.equal(response.status, 200);
  const [collection] = response.body.byLibrary[0].collections;
  assert.equal(collection.invalidItems, 8);
  assert.deepEqual(collection.doa, {
    matchingItems: 2,
    totalItems: 20,
    createdMonths: null,
    thresholdValue: null
  });
  assert.deepEqual(collection.dead, {
    matchingItems: 3,
    totalItems: 20,
    inactiveMonths: null,
    thresholdValue: null
  });
  assert.deepEqual(collection.age, {
    matchingItems: 2,
    totalItems: 20,
    createdMonths: null,
    thresholdValue: null
  });
  assert.deepEqual(collection.grubby, {
    matchingItems: 1,
    totalItems: 20,
    minCharges: null,
    thresholdValue: null
  });
});

test('only healthyitems includes lost-assumed items by default and explicit status filters remain unchanged', async () => {
  const queries = [];
  const server = await startMetricServer({
    async query(sql) {
      queries.push(sql);
      return { rows: [] };
    }
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/targets-charts`;
    for (const [query, expected] of [
      ['chartType=healthyitems', "bd.item_status NOT IN ('MISSING', 'LOST-CLAIM', 'AVAIL_SOON')"],
      ['chartType=healthyitems&status=lost', "bd.item_status IN ('LOST-ASSUM')"],
      ['chartType=healthyitems&status=available', "bd.item_status NOT IN ('MISSING', 'LOST-ASSUM', 'LOST-CLAIM', 'INTRANSIT', 'ON-LOAN', 'HOLDS', 'AVAIL_SOON')"],
      ['chartType=dead', "bd.item_status NOT IN ('MISSING', 'LOST-ASSUM', 'LOST-CLAIM', 'AVAIL_SOON')"],
      ['chartType=age', "bd.item_status NOT IN ('MISSING', 'LOST-ASSUM', 'LOST-CLAIM', 'AVAIL_SOON')"],
      ['chartType=grubby', "bd.item_status NOT IN ('MISSING', 'LOST-ASSUM', 'LOST-CLAIM', 'AVAIL_SOON')"],
      ['chartType=shelffill', "bd.item_status NOT IN ('MISSING', 'LOST-ASSUM', 'LOST-CLAIM', 'AVAIL_SOON')"]
    ]) {
      const response = await fetch(`${base}?${query}`);
      assert.equal(response.status, 200);
      assert.ok(queries.at(-1).includes(expected), query);
      if (query.startsWith('chartType=dead') || query.startsWith('chartType=age')) {
        assert.doesNotMatch(queries.at(-1), /bd\.item_created_date >= '1970-01-01'/);
        assert.doesNotMatch(queries.at(-1), /COALESCE\(CASE\s+WHEN bd\.item_last_activity_date IS NULL/);
      }
    }
  } finally {
    await closeServer(server);
  }
});

test('collection filters use case-insensitive exact matches for single and multiple names', async () => {
  const queries = [];
  const server = await startMetricServer({
    async query(sql, params = []) {
      queries.push({ sql, params });
      return { rows: [] };
    }
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/targets-charts`;
    for (const [chartType, collectionCode, expectedCollectionParams] of [
      ['dead', 'FICTION', ['fiction']],
      ['healthyitems', 'FICTION,YA-FICTION', ['fiction', 'ya-fiction']]
    ]) {
      const query = new URLSearchParams({ chartType, collectionCode });
      const response = await fetch(`${base}?${query}`);
      assert.equal(response.status, 200);

      const { sql, params } = queries.at(-1);
      assert.match(sql, /LOWER\(bd\.item_collection\) IN \(\$1(?:, \$2)?\)/);
      assert.doesNotMatch(sql, /bd\.item_collection ILIKE/);
      assert.deepEqual(params.slice(0, expectedCollectionParams.length), expectedCollectionParams);
    }
  } finally {
    await closeServer(server);
  }
});

test('bisac and dei filters narrow every chart type before the metric params', async () => {
  const queries = [];
  const server = await startMetricServer({
    async query(sql, params = []) {
      queries.push({ sql, params });
      return { rows: [] };
    }
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/targets-charts`;

    // One BISAC value: partial match, placed before the healthyitems metric names.
    let response = await fetch(`${base}?${new URLSearchParams({ chartType: 'healthyitems', bisac: 'FAMILY' })}`);
    assert.equal(response.status, 200);
    let { sql, params } = queries.at(-1);
    assert.match(sql, /bd\.bisac ILIKE \$1\b/);
    assert.doesNotMatch(sql, /dei_books/);
    assert.equal(params[0], '%FAMILY%');
    assert.ok(params.length > 1, 'metric params follow the category filter');
    assert.ok(params.slice(1).every((value) => typeof value === 'string' && !value.startsWith('%')));

    // Several BISAC values and one DEI value, together with a library filter.
    response = await fetch(`${base}?${new URLSearchParams({
      chartType: 'dead',
      libraryCode: 'Branch Library',
      bisac: 'FAMILY & RELATIONSHIPS, FICTION',
      dei: 'Culturally And Linguistically Diverse'
    })}`);
    assert.equal(response.status, 200);
    ({ sql, params } = queries.at(-1));
    assert.match(sql, /bd\.bisac IN \(\$2, \$3\)/);
    assert.match(sql, /EXISTS \(SELECT 1 FROM dei_books db_filter WHERE db_filter\.barcode = bd\.item_barcode AND db_filter\.dei_category ILIKE \$4\)/);
    assert.deepEqual(params.slice(0, 4), [
      'Branch Library', 'FAMILY & RELATIONSHIPS', 'FICTION', '%Culturally And Linguistically Diverse%'
    ]);
    assert.equal(params[4], 'Dead');
    assert.match(sql, /LOWER\(ct\.metric\) = LOWER\(\$5\)/);

    // Several DEI values use exact matches.
    response = await fetch(`${base}?${new URLSearchParams({ chartType: 'grubby', dei: 'A,B' })}`);
    assert.equal(response.status, 200);
    ({ sql, params } = queries.at(-1));
    assert.match(sql, /db_filter\.dei_category IN \(\$1, \$2\)/);
    assert.deepEqual(params.slice(0, 2), ['A', 'B']);

    // A repeated parameter is not a comma-separated string.
    const queryCount = queries.length;
    response = await fetch(`${base}?chartType=dead&bisac=A&bisac=B`);
    assert.equal(response.status, 400);
    assert.equal(queries.length, queryCount);
  } finally {
    await closeServer(server);
  }
});

test('targets queries exclude barcodes present in exclusion_list in every query', async () => {
  const queries = [];
  const server = await startMetricServer({
    async query(sql, params = []) {
      queries.push({ sql, params });
      return { rows: [] };
    }
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/targets-charts`;
    for (const chartType of ['dead', 'healthyitems']) {
      const response = await fetch(`${base}?${new URLSearchParams({ chartType })}`);
      assert.equal(response.status, 200);
    }
    assert.ok(queries.length > 0);
    for (const { sql } of queries) {
      assert.match(sql, /NOT EXISTS \(SELECT 1 FROM active_exclusion_list ex WHERE ex\.barcode = bd\.item_barcode\)/);
    }
  } finally {
    await closeServer(server);
  }
});

async function startMetricServer(pool, cache = {}) {
  const app = express();
  app.use(express.json());
  app.use('/api/targets-charts', targetsChartsFactory(pool, { SEARCHTABLE: 'bookdata' }, cache));
  app.use('/api/results-by-target', resultsByTargetFactory(pool, { SEARCHTABLE: 'bookdata' }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

async function putMetric(server, body) {
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/targets-charts/metric-value`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { status: response.status, body: await response.json() };
}

async function closeServer(server) {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

function createMetricPool({ existing = [], known = true, failInsert = false } = {}) {
  const rows = existing.map(row => ({ ...row }));
  const calls = [];
  let released = 0;
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes('FROM bookdata')) return { rowCount: known ? 1 : 0, rows: known ? [{}] : [] };
      if (sql.startsWith('UPDATE collection_thresholds')) {
        const [library, collection, metric, value, thresholdValue] = params;
        const found = rows.filter(row => row.library === library && row.collection === collection &&
          row.metric.toLowerCase() === metric.toLowerCase());
        found.forEach(row => {
          row.metric_value = value;
          if (sql.includes('threshold_value = $5')) row.threshold_value = thresholdValue;
        });
        return { rowCount: found.length, rows: found };
      }
      if (sql.startsWith('INSERT INTO collection_thresholds')) {
        if (failInsert) throw new Error('test database failure');
        const [library, collection, metric, metric_value, thresholdValue] = params;
        rows.push({ library, collection, metric, metric_value, threshold_value: params.length > 4 ? thresholdValue : 0 });
      }
      return { rowCount: 0, rows: [] };
    },
    release() { released++; }
  };
  return { pool: { connect: async () => client }, rows, calls, get released() { return released; } };
}

const metricRequest = { libraryCode: 'Branch Library', collectionCode: 'Adult Fiction', metric: 'doa', value: 12 };

test('metric updates map each key, create settings, and flush only after commit', async () => {
  const mock = createMetricPool();
  let flushes = 0;
  const server = await startMetricServer(mock.pool, { flushAll() {
    assert.equal(mock.calls.at(-1).sql, 'COMMIT');
    flushes++;
  } });
  try {
    for (const [metric, name, value] of [
      ['grubby', 'Grubby', 0], ['dead', 'Dead', 10],
      ['doa', 'Dead On Arrival', 12], ['age', 'Age', 2147483647]
    ]) {
      const request = { ...metricRequest, metric, value };
      const response = await putMetric(server, request);
      assert.deepEqual(response, { status: 200, body: request });
      assert.deepEqual(mock.rows.at(-1), {
        library: request.libraryCode, collection: request.collectionCode,
        metric: name, threshold_value: 0, metric_value: value
      });
    }
    assert.equal(flushes, 4);
    assert.equal(mock.released, 4);
    assert.ok(mock.calls.some(call => call.sql === 'LOCK TABLE collection_thresholds IN SHARE ROW EXCLUSIVE MODE'));
  } finally {
    await closeServer(server);
  }
});

test('metric updates preserve thresholds and update case-insensitive existing metrics', async () => {
  const mock = createMetricPool({ existing: [
    { library: 'Branch Library', collection: 'Adult Fiction', metric: 'dead on arrival', threshold_value: 31, metric_value: 1 },
    { library: 'Branch Library', collection: 'Adult Fiction', metric: 'Dead On Arrival', threshold_value: 32, metric_value: 2 },
    { library: 'Branch Library', collection: 'Adult Fiction', metric: 'Age', threshold_value: 33, metric_value: 3 }
  ] });
  const server = await startMetricServer(mock.pool);
  try {
    assert.equal((await putMetric(server, metricRequest)).status, 200);
    assert.deepEqual(mock.rows.map(row => [row.threshold_value, row.metric_value]), [[31, 12], [32, 12], [33, 3]]);
    assert.equal(mock.calls.filter(call => call.sql.startsWith('INSERT')).length, 0);
  } finally {
    await closeServer(server);
  }
});

test('combined updates persist both values across case variants and new settings', async () => {
  const mock = createMetricPool({ existing: [
    { library: 'Branch Library', collection: 'Adult Fiction', metric: 'dead on arrival', threshold_value: 31, metric_value: 1 },
    { library: 'Branch Library', collection: 'Adult Fiction', metric: 'Dead On Arrival', threshold_value: 32, metric_value: 2 }
  ] });
  let flushes = 0;
  const server = await startMetricServer(mock.pool, { flushAll() {
    assert.equal(mock.calls.at(-1).sql, 'COMMIT');
    flushes++;
  } });
  try {
    for (const thresholdValue of [0, -2147483648, 2147483647]) {
      const request = { ...metricRequest, value: 15, thresholdValue };
      assert.deepEqual(await putMetric(server, request), { status: 200, body: request });
      assert.deepEqual(mock.rows.map(row => [row.metric_value, row.threshold_value]), [
        [15, thresholdValue], [15, thresholdValue]
      ]);
    }
    const request = { ...metricRequest, metric: 'age', value: 9, thresholdValue: -25 };
    assert.deepEqual(await putMetric(server, request), { status: 200, body: request });
    assert.deepEqual(mock.rows.at(-1), {
      library: request.libraryCode, collection: request.collectionCode,
      metric: 'Age', metric_value: 9, threshold_value: -25
    });
    assert.equal(flushes, 4);
    assert.equal(mock.released, 4);
  } finally {
    await closeServer(server);
  }
});

test('invalid metric requests are rejected before database access', async () => {
  const mock = createMetricPool();
  const server = await startMetricServer(mock.pool);
  try {
    for (const request of [
      {}, { ...metricRequest, libraryCode: '' }, { ...metricRequest, libraryCode: 'x'.repeat(101) },
      { ...metricRequest, collectionCode: '\u0000' }, { ...metricRequest, collectionCode: 1 },
      { ...metricRequest, metric: 'DOA' }, { ...metricRequest, metric: 'unknown' },
      ...[null, -1, 1.5, '2', true, 2147483648].map(value => ({ ...metricRequest, value })),
      ...[null, -2147483649, 2147483648, 1.5, '25', true, {}, []]
        .map(thresholdValue => ({ ...metricRequest, thresholdValue }))
    ]) {
      assert.equal((await putMetric(server, request)).status, 400, JSON.stringify(request));
    }
    assert.equal(mock.calls.length, 0);
  } finally {
    await closeServer(server);
  }
});

test('unknown inventory and failed writes roll back without flushing', async () => {
  for (const [options, expectedStatus] of [[{ known: false }, 404], [{ failInsert: true }, 500]]) {
    const mock = createMetricPool(options);
    let flushes = 0;
    const server = await startMetricServer(mock.pool, { flushAll() { flushes++; } });
    try {
      const response = await putMetric(server, { ...metricRequest, thresholdValue: 25 });
      assert.equal(response.status, expectedStatus);
      assert.equal(mock.calls.at(-1).sql, 'ROLLBACK');
      assert.equal(mock.released, 1);
      assert.equal(flushes, 0);
    } finally {
      await closeServer(server);
    }
  }
});

test('metric write works without authentication while collection settings remain admin-only', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const start = source.indexOf('function requireAuthenticatedTenant(');
  const end = source.indexOf('// Login endpoint handler', start);
  assert.ok(start >= 0 && end > start);
  const { requireTenantAdmin, isAdminOnlyMutation } = vm.runInNewContext(
    `${source.slice(start, end)}; ({ requireTenantAdmin, isAdminOnlyMutation })`,
    { CURRENT_TENANT_ID: 'test' }
  );
  const app = express();
  const mock = createMetricPool();
  app.use(require('cors')());
  app.use(express.json());
  app.use((req, res, next) => {
    const role = req.get('x-test-role');
    if (role) req.session = { authenticated: true, tenancy: { id: 'test', role } };
    if (isAdminOnlyMutation(req)) return requireTenantAdmin(req, res, next);
    next();
  });
  app.get('/api/targets-charts', (_req, res) => res.status(204).end());
  app.use('/api/targets-charts', targetsChartsFactory(mock.pool, { SEARCHTABLE: 'bookdata' }, {}));
  app.put('/api/collection-thresholds/batch', (_req, res) => res.status(204).end());
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/targets-charts`;
    assert.deepEqual(await putMetric(server, metricRequest), { status: 200, body: metricRequest });
    assert.equal(mock.rows[0].metric_value, metricRequest.value);
    const combined = { ...metricRequest, thresholdValue: 25 };
    assert.deepEqual(await putMetric(server, combined), { status: 200, body: combined });
    assert.equal(mock.rows[0].threshold_value, 25);
    for (const role of ['standard', 'admin']) {
      const response = await fetch(`${base}/metric-value`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-test-role': role },
        body: JSON.stringify(metricRequest)
      });
      assert.equal(response.status, 200);
    }
    const preflight = await fetch(`${base}/metric-value`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://example.com', 'Access-Control-Request-Method': 'PUT' }
    });
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get('access-control-allow-methods'), /\bPUT\b/);
    assert.equal((await fetch(base)).status, 204);
    const settings = `http://127.0.0.1:${server.address().port}/api/collection-thresholds/batch`;
    assert.equal((await fetch(settings, { method: 'PUT' })).status, 401);
    assert.equal((await fetch(settings, { method: 'PUT', headers: { 'x-test-role': 'standard' } })).status, 403);
    assert.equal((await fetch(settings, { method: 'PUT', headers: { 'x-test-role': 'admin' } })).status, 204);
  } finally {
    await closeServer(server);
  }
});

test('PostgreSQL writes persist and update chart and healthy-item classifications', {
  skip: !process.env.COLLECTION_THRESHOLDS_TEST_DATABASE_URL
}, async () => {
  const { Pool } = require('pg');
  const schema = `targets_test_${process.pid}_${Date.now()}`;
  const pool = new Pool({
    connectionString: process.env.COLLECTION_THRESHOLDS_TEST_DATABASE_URL,
    options: `-c search_path=${schema}`,
    max: 4
  });
  let server;
  try {
    await pool.query(`CREATE SCHEMA ${schema}`);
    await pool.query(`CREATE TABLE collection_thresholds (
      id SERIAL PRIMARY KEY, library VARCHAR(100) NOT NULL, collection VARCHAR(100) NOT NULL,
      metric VARCHAR(50) NOT NULL, threshold_value INTEGER NOT NULL, metric_value INTEGER,
      UNIQUE (metric, collection, library)
    )`);
    await pool.query(`CREATE TABLE bookdata (
      item_library_code TEXT, item_collection TEXT, item_barcode TEXT, item_status TEXT,
      item_created_date TIMESTAMPTZ, item_last_activity_date TIMESTAMPTZ,
      item_legacy_total_charges INTEGER
    )`);
    await pool.query(`INSERT INTO bookdata VALUES
      ('Branch Library', 'Adult Fiction', 'one', 'AVAILABLE', NOW() - INTERVAL '100 days', NOW() - INTERVAL '100 days', 0),
      ('Branch Library', 'Adult Fiction', 'two', 'AVAILABLE', NOW() - INTERVAL '100 days', NOW() - INTERVAL '100 days', 5)`);
    await pool.query(`INSERT INTO collection_thresholds (library, collection, metric, threshold_value, metric_value)
      VALUES ('Branch Library', 'Adult Fiction', 'dead', 19, 1)`);
    server = await startMetricServer(pool, { flushAll() {} });
    const base = `http://127.0.0.1:${server.address().port}/api/targets-charts`;
    const chart = async type => {
      const response = await fetch(`${base}?chartType=${type}&libraryCode=Branch%20Library&collectionCode=Adult%20Fiction`);
      assert.equal(response.status, 200);
      return (await response.json()).byLibrary[0].collections[0];
    };

    for (const metric of ['grubby', 'dead', 'doa', 'age']) {
      assert.equal((await putMetric(server, { ...metricRequest, metric, value: 2147483647 })).status, 200);
    }
    let healthy = await chart('healthyitems');
    assert.equal(healthy.invalidItems, 0);
    assert.equal(healthy.dead.inactiveMonths, 2147483647);
    for (const metric of ['dead', 'doa', 'age']) {
      assert.equal((await chart(metric)).matchingItems, 0);
    }
    for (const [metric, matchingItems] of [['grubby', 1], ['dead', 2], ['doa', 1], ['age', 2]]) {
      assert.equal((await putMetric(server, { ...metricRequest, metric, value: 3 })).status, 200);
      assert.equal((await chart(metric)).matchingItems, matchingItems);
    }
    healthy = await chart('healthyitems');
    assert.equal(healthy.grubby.minCharges, 3);
    assert.equal(healthy.dead.inactiveMonths, 3);
    assert.equal(healthy.dead.thresholdValue, 19);
    assert.equal(healthy.doa.createdMonths, 3);
    assert.equal(healthy.age.createdMonths, 3);
    assert.equal(healthy.invalidItems, 2);
    const classified = await fetch(`http://127.0.0.1:${server.address().port}/api/results-by-target?metricType=doa`);
    assert.equal(classified.status, 200);
    assert.deepEqual((await classified.json()).barcodes, ['one']);

    const client = await pool.connect();
    try {
      await client.query("SET TIME ZONE 'Australia/Sydney'");
      for (const dateType of ['timestamp', 'timestamptz']) {
        const comparison = await client.query(`SELECT
          ${buildMonthsMatchCondition('sample.item_date', 'sample.months')} AS actual,
          sample.item_date <= NOW() - (sample.months * INTERVAL '30 days') AS expected
          FROM (
            SELECT (NOW() - (60001 * INTERVAL '30 days') + seconds * INTERVAL '1 second')::${dateType} AS item_date,
              60001 AS months
            FROM generate_series(-1, 1) AS seconds
          ) sample`);
        assert.deepEqual(comparison.rows.map(row => row.actual), [true, true, false]);
        assert.ok(comparison.rows.every(row => row.actual === row.expected));
      }
    } finally {
      client.release();
    }

    const requests = await Promise.all([4, 5].map(value => putMetric(server, { ...metricRequest, metric: 'dead', value })));
    assert.ok(requests.every(response => response.status === 200));
    const result = await pool.query(`SELECT metric, metric_value, threshold_value FROM collection_thresholds
      WHERE LOWER(metric) = 'dead' AND library = $1 AND collection = $2`, [metricRequest.libraryCode, metricRequest.collectionCode]);
    assert.equal(result.rowCount, 1);
    assert.equal(result.rows[0].metric, 'dead');
    assert.ok([4, 5].includes(result.rows[0].metric_value));
    assert.equal(result.rows[0].threshold_value, 19);

    const combined = { ...metricRequest, metric: 'dead', value: 2, thresholdValue: 42 };
    assert.deepEqual(await putMetric(server, combined), { status: 200, body: combined });
    const persisted = await pool.query(`SELECT metric_value, threshold_value FROM collection_thresholds
      WHERE LOWER(metric) = 'dead' AND library = $1 AND collection = $2`, [metricRequest.libraryCode, metricRequest.collectionCode]);
    assert.deepEqual(persisted.rows, [{ metric_value: 2, threshold_value: 42 }]);
    assert.equal((await chart('dead')).thresholdValue, 42);
    healthy = await chart('healthyitems');
    assert.equal(healthy.dead.inactiveMonths, 2);
    assert.equal(healthy.dead.thresholdValue, 42);

    await pool.query(`INSERT INTO collection_thresholds (library, collection, metric, threshold_value, metric_value)
      VALUES ($1, $2, 'DEAD', 3, 5)`, [metricRequest.libraryCode, metricRequest.collectionCode]);
    assert.equal((await putMetric(server, combined)).status, 200);
    const variants = await pool.query(`SELECT metric_value, threshold_value FROM collection_thresholds
      WHERE LOWER(metric) = 'dead' AND library = $1 AND collection = $2`, [metricRequest.libraryCode, metricRequest.collectionCode]);
    assert.deepEqual(variants.rows, [
      { metric_value: 2, threshold_value: 42 }, { metric_value: 2, threshold_value: 42 }
    ]);
    await pool.query(`DELETE FROM collection_thresholds
      WHERE metric = 'DEAD' AND library = $1 AND collection = $2`, [metricRequest.libraryCode, metricRequest.collectionCode]);

    const concurrent = await Promise.all([[11, 110], [12, 120]].map(([value, thresholdValue]) =>
      putMetric(server, { ...combined, value, thresholdValue })));
    assert.ok(concurrent.every(response => response.status === 200));
    const afterConcurrent = await pool.query(`SELECT metric_value, threshold_value FROM collection_thresholds
      WHERE LOWER(metric) = 'dead' AND library = $1 AND collection = $2`, [metricRequest.libraryCode, metricRequest.collectionCode]);
    assert.ok([[11, 110], [12, 120]].some(([value, thresholdValue]) =>
      afterConcurrent.rows[0].metric_value === value && afterConcurrent.rows[0].threshold_value === thresholdValue));
    assert.equal((await putMetric(server, combined)).status, 200);

    await pool.query('ALTER TABLE collection_thresholds ADD CONSTRAINT test_threshold_check CHECK (threshold_value <> -999)');
    assert.equal((await putMetric(server, { ...combined, value: 8, thresholdValue: -999 })).status, 500);
    const afterFailure = await pool.query(`SELECT metric_value, threshold_value FROM collection_thresholds
      WHERE LOWER(metric) = 'dead' AND library = $1 AND collection = $2`, [metricRequest.libraryCode, metricRequest.collectionCode]);
    assert.deepEqual(afterFailure.rows, [{ metric_value: 2, threshold_value: 42 }]);
    await pool.query('ALTER TABLE collection_thresholds DROP CONSTRAINT test_threshold_check');

    await pool.query(`INSERT INTO bookdata
      SELECT item_library_code, 'Other', item_barcode, item_status, item_created_date,
        item_last_activity_date, item_legacy_total_charges
      FROM bookdata WHERE item_barcode = 'one'`);
    const newRequests = await Promise.all([6, 7].map(value =>
      putMetric(server, { ...metricRequest, collectionCode: 'Other', metric: 'age', value })));
    assert.ok(newRequests.every(response => response.status === 200));
    const inserted = await pool.query(`SELECT metric_value, threshold_value FROM collection_thresholds
      WHERE metric = 'Age' AND library = $1 AND collection = 'Other'`, [metricRequest.libraryCode]);
    assert.equal(inserted.rowCount, 1);
    assert.ok([6, 7].includes(inserted.rows[0].metric_value));
    assert.equal(inserted.rows[0].threshold_value, 0);

    await pool.query(`INSERT INTO bookdata
      SELECT item_library_code, 'New Target', item_barcode, item_status, item_created_date,
        item_last_activity_date, item_legacy_total_charges
      FROM bookdata WHERE item_barcode = 'one' AND item_collection = 'Adult Fiction'`);
    const newTarget = { ...metricRequest, collectionCode: 'New Target', metric: 'age', value: 7, thresholdValue: -4 };
    assert.deepEqual(await putMetric(server, newTarget), { status: 200, body: newTarget });
    const newSetting = await pool.query(`SELECT metric_value, threshold_value FROM collection_thresholds
      WHERE metric = 'Age' AND library = $1 AND collection = 'New Target'`, [metricRequest.libraryCode]);
    assert.deepEqual(newSetting.rows, [{ metric_value: 7, threshold_value: -4 }]);
    for (const thresholdValue of [-2147483648, 0, 2147483647]) {
      assert.equal((await putMetric(server, { ...newTarget, thresholdValue })).status, 200);
      const boundary = await pool.query(`SELECT threshold_value FROM collection_thresholds
        WHERE metric = 'Age' AND library = $1 AND collection = 'New Target'`, [metricRequest.libraryCode]);
      assert.equal(boundary.rows[0].threshold_value, thresholdValue);
    }

    await pool.query(`INSERT INTO bookdata
      SELECT 'Branch Library', 'Health Status', barcode, status,
        NOW() - INTERVAL '100 days', NOW() - INTERVAL '100 days', charges
      FROM (VALUES
        ('open', 'AVAILABLE', 5), ('lost', 'LOST-ASSUM', 0),
        ('missing', 'MISSING', 0), ('claimed', 'LOST-CLAIM', 0),
        ('soon', 'AVAIL_SOON', 0), ('unknown', NULL, 0)
      ) AS sample(barcode, status, charges)`);
    await pool.query(`INSERT INTO collection_thresholds (library, collection, metric, threshold_value, metric_value)
      VALUES ('Branch Library', 'Health Status', 'Dead On Arrival', 0, 3),
        ('Branch Library', 'Health Status', 'Dead', 0, 100),
        ('Branch Library', 'Health Status', 'Age', 0, 100),
        ('Branch Library', 'Health Status', 'Grubby', 0, 100)`);
    const healthBase = `${base}?chartType=healthyitems&libraryCode=Branch%20Library&collectionCode=Health%20Status`;
    const targetBase = `http://127.0.0.1:${server.address().port}/api/results-by-target?metricType=DOA&libraryCode=Branch%20Library&collectionCode=Health%20Status`;
    for (const [suffix, expectedTotal, expectedInvalid, expectedBarcodes] of [
      ['', 2, 1, ['lost']],
      ['&status=available', 1, 0, []],
      ['&status=lost', 1, 1, ['lost']],
      ['&status=missing', 1, 1, ['missing']],
      ['&status=available,lost', 2, 1, ['lost']]
    ]) {
      const response = await fetch(`${healthBase}${suffix}`);
      assert.equal(response.status, 200);
      const collection = (await response.json()).byLibrary[0].collections[0];
      assert.equal(collection.totalItems, expectedTotal, suffix);
      assert.equal(collection.invalidItems, expectedInvalid, suffix);
      assert.equal(collection.doaItems, expectedInvalid, suffix);
      const target = await fetch(`${targetBase}${suffix}`);
      assert.equal(target.status, 200);
      assert.deepEqual((await target.json()).barcodes, expectedBarcodes, suffix);
    }
    const individual = await fetch(`${base}?chartType=doa&libraryCode=Branch%20Library&collectionCode=Health%20Status`);
    assert.equal(individual.status, 200);
    const individualCollection = (await individual.json()).byLibrary[0].collections[0];
    assert.equal(individualCollection.totalItems, 1);
    assert.equal(individualCollection.matchingItems, 0);

    await pool.query(`INSERT INTO collection_thresholds (library, collection, metric, threshold_value, metric_value)
      SELECT 'Branch Library', collection, metric, 0, metric_value
      FROM (VALUES ('Overlap'), ('NoFlags'), ('ZeroItems'), ('NullDates')) AS collections(collection)
      CROSS JOIN (VALUES ('Dead On Arrival', 3), ('Dead', 3), ('Grubby', 1), ('Age', 6))
        AS metrics(metric, metric_value)`);
    await pool.query(`INSERT INTO bookdata VALUES
      ('Branch Library', 'Overlap', 'all', 'AVAILABLE', NOW() - INTERVAL '210 days', NOW() - INTERVAL '100 days', 1),
      ('Branch Library', 'Overlap', 'both', 'AVAILABLE', NOW() - INTERVAL '100 days', NOW() - INTERVAL '100 days', 2),
      ('Branch Library', 'Overlap', 'both-again', 'AVAILABLE', NOW() - INTERVAL '100 days', NOW() - INTERVAL '100 days', 2),
      ('Branch Library', 'Overlap', 'doa-only', 'AVAILABLE', NOW() - INTERVAL '100 days', NOW() - INTERVAL '1 day', 0),
      ('Branch Library', 'Overlap', 'split', 'AVAILABLE', NOW() - INTERVAL '210 days', NOW() - INTERVAL '1 day', 0),
      ('Branch Library', 'Overlap', 'split', 'AVAILABLE', NOW() - INTERVAL '100 days', NOW() - INTERVAL '100 days', 0),
      ('Branch Library', 'Overlap', 'healthy', 'AVAILABLE', NOW() - INTERVAL '1 day', NOW() - INTERVAL '1 day', 0),
      ('Branch Library', 'Overlap', 'doa-only', 'AVAIL_SOON', NOW() - INTERVAL '210 days', NOW() - INTERVAL '100 days', 1),
      ('Branch Library', 'Overlap', 'missing', 'MISSING', NOW() - INTERVAL '210 days', NOW() - INTERVAL '100 days', 1),
      ('Branch Library', 'Overlap', 'unknown', NULL, NOW() - INTERVAL '210 days', NOW() - INTERVAL '100 days', 1),
      ('Branch Library', 'Overlap', NULL, 'AVAILABLE', NOW() - INTERVAL '210 days', NOW() - INTERVAL '100 days', 1),
      ('Branch Library', 'NoFlags', 'all', 'AVAILABLE', NOW() - INTERVAL '1 day', NOW() - INTERVAL '1 day', 0),
      ('Branch Library', 'NoFlags', NULL, 'AVAILABLE', NOW() - INTERVAL '210 days', NOW() - INTERVAL '100 days', 1),
      ('Branch Library', 'ZeroItems', NULL, 'AVAILABLE', NOW() - INTERVAL '210 days', NOW() - INTERVAL '100 days', 1),
      ('Branch Library', 'NullDates', 'unknown-dates', 'AVAILABLE', NULL, NULL, 2),
      ('Branch Library', 'NoThreshold', 'missing-thresholds', 'AVAILABLE', NULL, NULL, 0)`);
    const readHealth = async (collection, suffix = '') => {
      const response = await fetch(`${base}?chartType=healthyitems&libraryCode=Branch%20Library&collectionCode=${collection}${suffix}`);
      assert.equal(response.status, 200);
      return (await response.json()).byLibrary[0].collections[0];
    };
    const overlap = await readHealth('Overlap');
    assert.equal(overlap.totalItems, 6);
    assert.equal(overlap.invalidItems, 5);
    for (const [metric, expected] of [['doa', 3], ['dead', 4], ['grubby', 3], ['age', 2]]) {
      assert.equal(overlap[`${metric}Items`], expected, metric);
      assert.equal(overlap[metric].matchingItems, expected, metric);
    }
    const expectedMatches = {
      all: ['doa', 'dead', 'grubby', 'age'],
      both: ['dead', 'grubby'],
      'both-again': ['dead', 'grubby'],
      'doa-only': ['doa'],
      split: ['doa', 'dead', 'age']
    };
    const expectedCombinations = [
      { metrics: ['doa', 'dead', 'grubby', 'age'], count: 1 },
      { metrics: ['dead', 'grubby'], count: 2 },
      { metrics: ['doa'], count: 1 },
      { metrics: ['doa', 'dead', 'age'], count: 1 }
    ];
    const canonical = combinations => combinations
      .map(({ metrics, count }) => `${metrics.join(',')}:${count}`)
      .sort();
    assert.deepEqual(canonical(overlap.metricCombinations), canonical(expectedCombinations));
    assert.equal(overlap.metricCombinations.reduce((sum, item) => sum + item.count, 0), overlap.invalidItems);
    const metrics = ['doa', 'dead', 'grubby', 'age'];
    for (let mask = 1; mask < 16; mask++) {
      const selected = metrics.filter((_, index) => mask & (1 << index));
      const expected = Object.values(expectedMatches)
        .filter(matches => matches.some(metric => selected.includes(metric))).length;
      const actual = overlap.metricCombinations
        .filter(item => item.metrics.some(metric => selected.includes(metric)))
        .reduce((sum, item) => sum + item.count, 0);
      assert.equal(actual, expected, selected.join(','));
    }
    const noFlags = await readHealth('NoFlags');
    assert.equal(noFlags.totalItems, 1);
    assert.equal(noFlags.invalidItems, 0);
    assert.deepEqual(noFlags.metricCombinations, []);
    const zeroItems = await readHealth('ZeroItems');
    assert.equal(zeroItems.totalItems, 0);
    assert.equal(zeroItems.invalidItems, 0);
    assert.deepEqual(zeroItems.metricCombinations, []);
    const nullDates = await readHealth('NullDates');
    assert.equal(nullDates.invalidItems, 1);
    assert.deepEqual(nullDates.metricCombinations, [{ metrics: ['grubby'], count: 1 }]);
    const noThreshold = await readHealth('NoThreshold');
    assert.equal(noThreshold.invalidItems, 1);
    assert.deepEqual(noThreshold.metricCombinations, [{
      metrics: ['doa', 'dead', 'grubby', 'age'], count: 1
    }]);
    const missingStatus = await readHealth('Overlap', '&status=missing');
    assert.equal(missingStatus.totalItems, 1);
    assert.deepEqual(missingStatus.metricCombinations, [{
      metrics: ['doa', 'dead', 'grubby', 'age'], count: 1
    }]);
  } finally {
    if (server) await closeServer(server);
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  }
});
