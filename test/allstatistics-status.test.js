const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const createAllStatistics = require('../routes/allstatistics');
const createResultsLite = require('../routes/results-lite');
const createCount = require('../routes/count');

test('PostgreSQL excludes AVAIL_SOON from statistics, results, counts and presence checks', {
  skip: !process.env.COLLECTION_THRESHOLDS_TEST_DATABASE_URL
}, async () => {
  const { Pool } = require('pg');
  const schema = `allstatistics_test_${process.pid}_${Date.now()}`;
  const pool = new Pool({
    connectionString: process.env.COLLECTION_THRESHOLDS_TEST_DATABASE_URL,
    options: `-c search_path=${schema}`,
    max: 4
  });
  let server;
  try {
    await pool.query(`CREATE SCHEMA ${schema}`);
    await pool.query(`CREATE TABLE bookdatadev (
      item_barcode TEXT, item_library_code TEXT, item_collection TEXT, item_status TEXT,
      item_created_date TIMESTAMPTZ, item_last_activity_date TIMESTAMPTZ,
      item_legacy_total_charges INTEGER, catalog_title TEXT, catalog_author TEXT, library_quantity INTEGER
    )`);
    await pool.query('CREATE TABLE barcodesearch (item_barcode TEXT, subject TEXT)');
    await pool.query('CREATE TABLE exclusion_list (barcode TEXT)');
    await pool.query(`CREATE TABLE transaction_history (
      item_barcode TEXT, trans_stat_station_library TEXT, trans_stat_desc TEXT
    )`);
    await pool.query(`INSERT INTO bookdatadev
      SELECT barcode, library, 'Collection', status, NOW() - INTERVAL '120 days',
        NOW() - INTERVAL '40 days', 0, title, 'Author', 1
      FROM (VALUES
        ('a', 'BASE', 'AVAILABLE', 'Alpha'),
        ('b', 'BASE', NULL, 'Beta'),
        ('c', 'BASE', 'MISSING', 'Gamma'),
        ('d', 'BASE', 'AVAIL_SOON', 'Future'),
        ('e', 'OUTSIDE', 'AVAIL_SOON', 'Alpha'),
        ('f', 'OUTSIDE', NULL, 'Beta')
      ) AS items(barcode, library, status, title)`);
    await pool.query("INSERT INTO barcodesearch SELECT item_barcode, 'Fiction' FROM bookdatadev");
    await pool.query(`INSERT INTO transaction_history VALUES
      ('e', 'KALKALLO', 'Charge Item Part B'),
      ('f', 'KALKALLO', 'Charge Item Part B')`);

    const app = express();
    app.use('/api/allstatistics', createAllStatistics(pool, { SEARCHTABLE: 'bookdatadev' }, {}));
    app.use('/api/results-lite', createResultsLite(pool, { SEARCHTABLE: 'bookdatadev' }, {}));
    app.use('/api/count', createCount(pool, { SEARCHTABLE: 'bookdatadev' }, {}));
    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/allstatistics?libraryCode=BASE`;
    const read = async suffix => {
      const response = await fetch(`${base}${suffix}`);
      assert.equal(response.status, 200);
      return response.json();
    };

    for (const suffix of ['', '&subject=Fiction']) {
      const data = await read(suffix);
      assert.equal(data.count, 3);
      for (const key of [
        'age_distribution', 'age_months_distribution', 'charges_distribution',
        'inactivity_distribution', 'doa_distribution', 'doa_months_distribution'
      ]) {
        assert.equal(data[key].reduce((sum, [, count]) => sum + count, 0), 3, key);
      }
    }
    assert.equal((await read('&status=available')).count, 1);
    assert.equal((await read('&status=missing')).count, 1);
    assert.equal((await read('&status=available,missing')).count, 2);

    for (const exclusion of ['excludedLibraries=OUTSIDE', 'excludedPreviousLibraries=KALKALLO']) {
      for (const subject of ['', '&subject=Fiction']) {
        assert.equal((await read(`&title=Alpha&${exclusion}${subject}`)).count, 1);
        assert.equal((await read(`&title=Beta&${exclusion}${subject}`)).count, 0);
      }
    }

    for (const route of ['results-lite', 'count']) {
      const readRoute = async suffix => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${route}?libraryCode=BASE${suffix}`);
        assert.equal(response.status, 200);
        return response.json();
      };
      const total = data => route === 'count' ? data.total : data.totalItems;
      for (const subject of ['', '&subject=Fiction']) {
        const data = await readRoute(subject);
        assert.equal(total(data), 3);
        if (route === 'count') {
          assert.equal(data.available, 2);
          assert.equal(data.missing, 1);
          assert.equal(data.onLoan, 0);
          assert.equal(data.lostAssumed, 0);
        } else {
          assert.deepEqual(data.items.map(item => item.item_barcode), ['a', 'b', 'c']);
          assert.equal(data.isLimited, false);
        }
        for (const exclusion of ['excludedLibraries=OUTSIDE', 'excludedPreviousLibraries=KALKALLO']) {
          assert.equal(total(await readRoute(`&title=Alpha&${exclusion}${subject}`)), 1);
          assert.equal(total(await readRoute(`&title=Beta&${exclusion}${subject}`)), 0);
        }
      }
      assert.equal(total(await readRoute('&status=available')), 1);
      assert.equal(total(await readRoute('&status=missing')), 1);
      assert.equal(total(await readRoute('&status=available,missing')), 2);
    }
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    try {
      await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await pool.end();
    }
  }
});
