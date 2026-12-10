const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const createStatisticsByTarget = require('../routes/statistics-by-target');
const createResultsByTarget = require('../routes/results-by-target');
const createAllStatistics = require('../routes/allstatistics');

async function startServer(pool, includeAllStatistics = false) {
  const app = express();
  const tables = { SEARCHTABLE: 'bookdata' };
  app.use('/api/statistics-by-target', createStatisticsByTarget(pool, tables));
  app.use('/api/results-by-target', createResultsByTarget(pool, tables));
  if (includeAllStatistics) app.use('/api/allstatistics', createAllStatistics(pool, tables, {}));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

async function closeServer(server) {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

test('statistics-by-target validates parameters and returns the allstatistics shape', async () => {
  const queries = [];
  const server = await startServer({
    async query(sql, params) {
      queries.push({ sql, params });
      return { rows: [
        { kind: 'count', value: null, frequency: '3' },
        { kind: 'age', value: '1', frequency: '3' },
        { kind: 'age_months', value: '12', frequency: '3' },
        { kind: 'charges', value: '2', frequency: '3' },
        { kind: 'inactivity', value: '4', frequency: '3' }
      ] };
    }
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/statistics-by-target`;
    for (const suffix of ['', '?metricType=Old', '?metricType=DOA&status=avail-soon',
      '?metricType=DOA&minCharges=3', '?metricType=DOA&libraryCode[]=a']) {
      assert.equal((await fetch(base + suffix)).status, 400, suffix);
    }
    assert.equal(queries.length, 0);

    const response = await fetch(`${base}?metricType=age,DOA,age&libraryCode=LIB&status=lost`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    const body = await response.json();
    assert.deepEqual(body, {
      count: 3,
      min_age: 1, max_age: 1, min_age_months: 12, max_age_months: 12,
      min_charges: 2, max_charges: 2, min_inactive_months: 4, max_inactive_months: 4,
      age_distribution: [[1, 3]], age_months_distribution: [[12, 3]],
      charges_distribution: [[2, 3]], inactivity_distribution: [[4, 3]],
      doa_distribution: [], doa_months_distribution: [],
      criteria: {
        libraryCode: 'LIB', metricType: 'DOA,Age', itemType: null, bisac: null,
        geography: null, dei: null, status: 'lost', excludedLibraries: null,
        excludedPreviousLibraries: null, author: null, title: null, subject: null,
        params: {
          minCharges: null, maxCharges: null, inactiveMonths: null, maxInactiveMonths: null,
          createdYears: null, maxCreatedYears: null, createdMonths: null, maxCreatedMonths: null,
          doa: null, excludedLibraries: null, excludedPreviousLibraries: null, author: null,
          title: null, subject: null, itemType: null, bisac: null, geography: null, dei: null
        }
      }
    });
    assert.deepEqual(queries[0].params, [
      ['lib'], 'Dead On Arrival', 'Dead', 'Age', 'Grubby', ['doa', 'age']
    ]);
  } finally {
    await closeServer(server);
  }
});

test('PostgreSQL statistics cover the same target barcodes without the result cap', {
  skip: !process.env.COLLECTION_THRESHOLDS_TEST_DATABASE_URL
}, async () => {
  const { Pool } = require('pg');
  const schema = `target_statistics_test_${process.pid}_${Date.now()}`;
  const pool = new Pool({
    connectionString: process.env.COLLECTION_THRESHOLDS_TEST_DATABASE_URL,
    options: `-c search_path=${schema}`,
    max: 4
  });
  let server;
  try {
    await pool.query(`CREATE SCHEMA ${schema}`);
    await pool.query(`CREATE TABLE bookdata (
      item_library_code TEXT, item_collection TEXT, item_barcode TEXT, item_status TEXT,
      item_created_date TIMESTAMPTZ, item_last_activity_date TIMESTAMPTZ,
      item_legacy_total_charges INTEGER
    )`);
    await pool.query(`CREATE TABLE collection_thresholds (
      library TEXT, collection TEXT, metric TEXT, metric_value INTEGER, threshold_value INTEGER
    )`);
    await pool.query('CREATE TABLE collection_groupings (collection_group TEXT, collection_name TEXT)');
    await pool.query(`INSERT INTO collection_thresholds
      SELECT 'Branch', collection, metric, value, 0
      FROM (VALUES ('Main'), ('Other'), ('Compare')) AS collections(collection)
      CROSS JOIN (VALUES ('Dead On Arrival', 3), ('Dead', 3), ('Grubby', 5), ('Age', 3))
        AS metrics(metric, value)`);
    await pool.query("INSERT INTO collection_groupings VALUES ('Group', 'Main')");
    await pool.query(`INSERT INTO bookdata VALUES
      ('Branch', 'Main', 'doa', 'AVAILABLE', NOW() - INTERVAL '100 days', NOW() - INTERVAL '100 days', 0),
      ('Branch', 'Main', 'dead', 'AVAILABLE', NOW() - INTERVAL '100 days', NOW() - INTERVAL '100 days', 2),
      ('Branch', 'Main', 'grubby', 'AVAILABLE', NOW() - INTERVAL '100 days', NOW() - INTERVAL '1 day', 6),
      ('Branch', 'Main', 'age', 'AVAILABLE', NOW() - INTERVAL '100 days', NOW() - INTERVAL '1 day', 2),
      ('Branch', 'Main', 'healthy', 'AVAILABLE', NOW() - INTERVAL '1 day', NOW() - INTERVAL '1 day', 2),
      ('Branch', 'Main', 'lost', 'LOST-ASSUM', NOW() - INTERVAL '100 days', NOW() - INTERVAL '1 day', 0),
      ('Branch', 'Main', 'missing', 'MISSING', NOW() - INTERVAL '100 days', NOW() - INTERVAL '1 day', 0),
      ('Branch', 'Main', 'soon', 'AVAIL_SOON', NOW() - INTERVAL '100 days', NOW() - INTERVAL '1 day', 0),
      ('Branch', 'Main', 'null-status', NULL, NOW() - INTERVAL '100 days', NOW() - INTERVAL '1 day', 0),
      ('Branch', 'Main', 'null-date', 'AVAILABLE', NULL, NOW() - INTERVAL '1 day', 6),
      ('Branch', 'Main', 'old-date', 'AVAILABLE', '1960-01-01', NOW() - INTERVAL '1 day', 2),
      ('Branch', 'Main', 'future-date', 'AVAILABLE', NOW() + INTERVAL '1 year', NOW() - INTERVAL '1 day', 6),
      ('Branch', 'Main', 'duplicate', 'AVAILABLE', NOW() - INTERVAL '200 days', NOW() - INTERVAL '1 day', 6),
      ('Branch', 'Main', 'duplicate', 'AVAILABLE', NOW() - INTERVAL '100 days', NOW() - INTERVAL '1 day', 9),
      ('Branch', 'Main', 'duplicate', 'AVAIL_SOON', NOW() - INTERVAL '300 days', NOW() - INTERVAL '1 day', 99),
      ('Branch', 'Main', 'duplicate', 'AVAIL_SOON', NOW() - INTERVAL '300 days', NOW() - INTERVAL '300 days', 0),
      ('Branch', 'Main', 'mixed', 'AVAILABLE', NOW() - INTERVAL '200 days', NOW() - INTERVAL '1 day', 6),
      ('Branch', 'Main', 'mixed', 'AVAILABLE', NOW() - INTERVAL '100 days', NOW() - INTERVAL '1 day', 0),
      ('Branch', 'Other', 'duplicate', 'AVAILABLE', NOW() - INTERVAL '300 days', NOW() - INTERVAL '1 day', 8),
      ('Branch', 'Compare', 'compare-doa', 'AVAILABLE', NOW() - INTERVAL '500 days', NULL, 0),
      ('Branch', 'Compare', 'compare-dead', 'AVAILABLE', NOW() - INTERVAL '400 days', NOW() - INTERVAL '300 days', 2),
      ('Branch', 'Compare', 'compare-grubby', 'AVAILABLE', NOW() - INTERVAL '200 days', NOW() - INTERVAL '1 day', 6)`);
    server = await startServer(pool, true);
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const read = async (route, query) => {
      const response = await fetch(`${base}/${route}?${query}`);
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    const filter = 'libraryCode=branch&collectionGroup=Group';
    for (const [metric, expected] of [
      ['DOA', ['doa', 'lost', 'mixed']],
      ['Dead', ['dead']],
      ['Grubby', ['duplicate', 'future-date', 'grubby', 'null-date']],
      ['Age', ['age', 'old-date']],
      ['Age,Grubby,DOA,Dead', ['age', 'dead', 'doa', 'duplicate', 'future-date', 'grubby', 'lost', 'mixed', 'null-date', 'old-date']]
    ]) {
      const query = `metricType=${metric}&${filter}`;
      const barcodes = await read('results-by-target', query);
      const stats = await read('statistics-by-target', query);
      assert.deepEqual(barcodes.barcodes, expected);
      assert.deepEqual(barcodes.items.map(item => item.barcode), expected);
      assert.equal(stats.count, expected.length, metric);
    }
    const grubbyItems = await read('results-by-target', `metricType=Grubby&${filter}`);
    assert.deepEqual(grubbyItems.items.find(item => item.barcode === 'duplicate').metrics, ['age', 'grubby']);
    assert.deepEqual(grubbyItems.items.find(item => item.barcode === 'null-date').metrics, ['grubby']);
    const doaItems = await read('results-by-target', `metricType=DOA&${filter}`);
    assert.deepEqual(doaItems.items.find(item => item.barcode === 'doa').metrics, ['doa', 'dead', 'age']);
    assert.deepEqual(doaItems.items.find(item => item.barcode === 'mixed').metrics, ['doa', 'age', 'grubby']);
    const grubby = await read('statistics-by-target', `metricType=Grubby&${filter}`);
    assert.deepEqual(grubby.charges_distribution, [[6, 4]]);
    assert.equal(grubby.charges_distribution.flat().includes(99), false);
    assert.deepEqual(grubby.doa_distribution, []);
    assert.ok(grubby.age_distribution.reduce((sum, [, count]) => sum + count, 0) < grubby.count);
    const doa = await read('statistics-by-target', `metricType=DOA&${filter}`);
    assert.deepEqual(doa.charges_distribution, [[0, 2], [6, 1]]);
    for (const [status, expected] of [['lost', 1], ['missing', 1], ['available', 2]]) {
      const query = `metricType=DOA&${filter}&status=${status}`;
      assert.equal((await read('statistics-by-target', query)).count, expected);
      assert.equal((await read('results-by-target', query)).totalItems, expected);
    }
    const empty = await read('statistics-by-target', 'metricType=DOA&libraryCode=absent');
    assert.equal(empty.count, 0);
    assert.equal(empty.min_age, null);
    assert.deepEqual(empty.age_distribution, []);
    assert.deepEqual((await read('results-by-target', 'metricType=DOA&libraryCode=absent')).items, []);

    const multiCollection = 'metricType=Grubby&libraryCode=branch&collectionCode=main,other';
    const stats = await read('statistics-by-target', multiCollection);
    assert.equal(stats.count, (await read('results-by-target', multiCollection)).totalItems);
    assert.deepEqual(stats.charges_distribution, [[6, 4]]);
    for (const [query, expected] of [
      ['metricType=Grubby&libraryCode=branch&collectionGroup=Group&collectionCode=other', 4],
      ['metricType=DOA&libraryCode=branch&collectionGroup=Unknown', 4]
    ]) {
      assert.equal((await read('statistics-by-target', query)).count, expected);
      assert.equal((await read('results-by-target', query)).totalItems, expected);
    }

    const compareQuery = 'libraryCode=Branch&collectionCode=Compare';
    const targetStats = await read('statistics-by-target', `metricType=DOA,Dead,Grubby,Age&${compareQuery}`);
    const allStats = await read('allstatistics', compareQuery);
    for (const key of [
      'count', 'min_age', 'max_age', 'min_age_months', 'max_age_months',
      'min_charges', 'max_charges', 'min_inactive_months', 'max_inactive_months',
      'age_distribution', 'age_months_distribution', 'charges_distribution',
      'inactivity_distribution', 'doa_distribution', 'doa_months_distribution'
    ]) {
      assert.deepEqual(targetStats[key], allStats[key], key);
    }

    await pool.query(`INSERT INTO bookdata
      SELECT 'Branch', 'Main', 'bulk-' || LPAD(i::text, 5, '0'), 'AVAILABLE',
        NOW() - INTERVAL '100 days', NOW() - INTERVAL '1 day', 6
      FROM generate_series(1, 4996) AS i`);
    await pool.query('ANALYZE bookdata');
    const query = `metricType=Grubby&${filter}`;
    const atLimit = await read('results-by-target', query);
    assert.equal(atLimit.totalItems, 5000);
    assert.equal(atLimit.isLimited, false);
    assert.deepEqual(atLimit.items.map(item => item.barcode), atLimit.barcodes);
    await pool.query(`INSERT INTO bookdata
      SELECT 'Branch', 'Main', 'bulk-' || LPAD(i::text, 5, '0'), 'AVAILABLE',
        NOW() - INTERVAL '100 days', NOW() - INTERVAL '1 day', 6
      FROM generate_series(4997, 5001) AS i`);
    const capped = await read('results-by-target', query);
    assert.equal(capped.totalItems, 5000);
    assert.equal(capped.isLimited, true);
    assert.deepEqual(capped.items.map(item => item.barcode), capped.barcodes);
    assert.equal((await read('statistics-by-target', query)).count, 5005);

    await pool.query(`INSERT INTO bookdata VALUES
      ('Branch', 'Main', 'cross', 'MISSING', NOW() - INTERVAL '100 days', NOW() - INTERVAL '1 day', 0),
      ('Branch', 'Other', 'cross', 'MISSING', NOW() - INTERVAL '100 days', NOW() - INTERVAL '1 day', 6)`);
    for (const [metric, expectedCharges] of [['DOA', [[0, 2]]], ['Grubby', [[6, 1]]]]) {
      const crossQuery = `metricType=${metric}&libraryCode=branch&collectionCode=main,other&status=missing`;
      const crossStats = await read('statistics-by-target', crossQuery);
      const crossBarcodes = await read('results-by-target', crossQuery);
      assert.equal(crossStats.count, crossBarcodes.totalItems);
      assert.ok(crossBarcodes.barcodes.includes('cross'));
      assert.deepEqual(crossBarcodes.items.find(item => item.barcode === 'cross').metrics, ['doa', 'age', 'grubby']);
      assert.deepEqual(crossStats.charges_distribution, expectedCharges);
    }
    const mainOnly = await read('results-by-target',
      'metricType=DOA&libraryCode=branch&collectionCode=main&status=missing');
    assert.deepEqual(mainOnly.items.find(item => item.barcode === 'cross').metrics, ['doa', 'age']);

    await pool.query(`INSERT INTO bookdata VALUES
      ('Branch', 'Unconfigured', 'no-thresholds', 'AVAILABLE', NULL, NULL, 0)`);
    const unconfigured = await read('results-by-target',
      'metricType=DOA&libraryCode=branch&collectionCode=unconfigured');
    assert.deepEqual(unconfigured.items, [{
      barcode: 'no-thresholds', metrics: ['doa', 'dead', 'age', 'grubby']
    }]);
  } finally {
    if (server) await closeServer(server);
    try {
      await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await pool.end();
    }
  }
});
