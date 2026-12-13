const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const countFactory = require('../routes/count');
const allStatisticsFactory = require('../routes/allstatistics');

async function startAllStatistics(mockPool) {
  const app = express();
  app.use('/api/allstatistics', allStatisticsFactory(
    mockPool,
    { SEARCHTABLE: 'bookdatadev' },
    { get: () => null, set: () => {} }
  ));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

test('count applies current and previous title presence exclusions', { concurrency: false }, async () => {
  const app = express();
  const queries = [];

  const mockPool = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('COUNT(DISTINCT')) {
        return {
          rows: [{
            total_count: '1',
            on_loan_count: '0',
            missing_count: '0',
            lost_assumed_count: '0',
            available_count: '1'
          }]
        };
      }

      return { rows: [] };
    }
  };

  const mockCache = { get: () => null, set: () => {} };
  const TABLES = { SEARCHTABLE: 'bookdatadev' };

  app.use('/api/count', countFactory(mockPool, TABLES, mockCache));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const res = await fetch(
      `http://127.0.0.1:${port}/api/count?excludedLibraries=SUNBURY&excludedPreviousLibraries=KALKALLO`
    );
    assert.strictEqual(res.status, 200);

    const { sql, params } = queries.at(-1);
    assert.match(sql, /LOWER\(TRIM\(presence_item\.catalog_title\)\) = LOWER\(TRIM\(bookdatadev\.catalog_title\)\)/);
    assert.match(sql, /LOWER\(TRIM\(presence_item\.catalog_author\)\) = LOWER\(TRIM\(bookdatadev\.catalog_author\)\)/);
    assert.equal((sql.match(/presence_item\.item_status IS DISTINCT FROM 'AVAIL_SOON'/g) || []).length, 2);
    assert.match(sql, /INNER JOIN transaction_history presence_history/);
    assert.match(sql, /presence_history\.trans_stat_desc = 'Charge Item Part B'/);
    assert.ok(params.some(value => Array.isArray(value) && value.includes('sunbury')));
    assert.ok(params.some(value => Array.isArray(value) && value.includes('kalkallo')));
    assert.equal((sql.match(/NOT EXISTS \(/g) || []).length, 5);

    const data = await res.json();
    assert.strictEqual(data.total, 1);
    assert.deepEqual(data.criteria.excludedLibraries, ['sunbury']);
    assert.deepEqual(data.criteria.excludedPreviousLibraries, ['kalkallo']);
    assert.deepEqual(data.criteria.params.excludedLibraries, ['sunbury']);
    assert.deepEqual(data.criteria.params.excludedPreviousLibraries, ['kalkallo']);
  } finally {
    server.close();
  }
});

test('count excludes AVAIL_SOON and rejects explicit requests before collection group lookup', async () => {
  const queries = [];
  const app = express();
  app.use('/api/count', countFactory({
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.includes('FROM collection_groupings')) return { rows: [{ collection_name: 'Fiction' }] };
      return { rows: [{ total_count: '1', on_loan_count: '0', missing_count: '0', lost_assumed_count: '0', available_count: '1' }] };
    }
  }, { SEARCHTABLE: 'bookdatadev' }, {}));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/count`;
    for (const suffix of ['', '?status=available', '?status=missing', '?status=available,on-loan', '?subject=Fiction']) {
      const start = queries.length;
      const response = await fetch(`${base}${suffix}`);
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.equal(data.total, 1);
      if (!suffix) assert.equal(data.criteria, undefined);
      const query = queries[start];
      const column = suffix.includes('subject=') ? 'bd.item_status' : 'item_status';
      assert.ok(query.sql.includes(`${column} IS DISTINCT FROM 'AVAIL_SOON'`));
      if (suffix.includes('status=available')) assert.ok(query.params.includes('AVAIL_SOON'));
    }
    const groupStart = queries.length;
    const grouped = await fetch(`${base}?collectionGroup=Fiction&status=available`);
    assert.equal(grouped.status, 200);
    assert.equal((await grouped.json()).criteria.collectionGroup, 'Fiction');
    assert.match(queries[groupStart].sql, /FROM collection_groupings/);
    assert.match(queries[groupStart + 1].sql, /LOWER\(item_collection\) = ANY/);
    assert.ok(queries[groupStart + 1].params.some(param => Array.isArray(param) && param.includes('fiction')));
    for (const suffix of ['?status=avail-soon', '?status=available,AVAIL-SOON&collectionGroup=Fiction']) {
      const start = queries.length;
      const response = await fetch(`${base}${suffix}`);
      assert.equal(response.status, 400);
      const data = await response.json();
      assert.deepEqual(data.invalidProvided, ['avail-soon']);
      assert.ok(!data.validOptions.includes('avail-soon'));
      assert.equal(queries.length, start);
    }
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('count ignores barcodes present in exclusion_list', { concurrency: false }, async () => {
  const queries = [];
  const mockPool = {
    async query(sql, params) {
      queries.push({ sql, params });
      return { rows: [{ total_count: '1', on_loan_count: '0', missing_count: '0', lost_assumed_count: '0', available_count: '1' }] };
    }
  };
  const countApp = express();
  countApp.use('/api/count', countFactory(mockPool, { SEARCHTABLE: 'bookdatadev' }, { get: () => null, set: () => {} }));
  const countServer = http.createServer(countApp);
  await new Promise(resolve => countServer.listen(0, '127.0.0.1', resolve));
  try {
    const countBase = `http://127.0.0.1:${countServer.address().port}/api/count`;
    const plainClause = /NOT EXISTS \(SELECT 1 FROM active_exclusion_list el WHERE el\.barcode = item_barcode\)/;
    const subjectClause = /NOT EXISTS \(SELECT 1 FROM active_exclusion_list el WHERE el\.barcode = bd\.item_barcode\)/;

    let start = queries.length;
    assert.equal((await fetch(countBase)).status, 200);
    assert.match(queries[start].sql, plainClause);

    start = queries.length;
    assert.equal((await fetch(`${countBase}?subject=Fiction`)).status, 200);
    assert.match(queries[start].sql, subjectClause);
  } finally {
    countServer.closeAllConnections();
    await new Promise(resolve => countServer.close(resolve));
  }
});

test('count ignores the removed singular excludedLibrary parameter', { concurrency: false }, async () => {
  const app = express();
  const queries = [];
  const mockPool = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      return {
        rows: [{
          total_count: '1',
          on_loan_count: '0',
          missing_count: '0',
          lost_assumed_count: '0',
          available_count: '1'
        }]
      };
    }
  };
  app.use('/api/count', countFactory(mockPool, { SEARCHTABLE: 'bookdatadev' }, { get: () => null, set: () => {} }));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/count?excludedLibrary=SUNBURY`
    );
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.criteria, undefined);
    assert.doesNotMatch(queries[0].sql, /presence_item|presence_history/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('count supports excludedPreviousLibraries without excludedLibraries', { concurrency: false }, async () => {
  const queries = [];
  const app = express();
  const mockPool = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      return {
        rows: [{
          total_count: '2',
          on_loan_count: '1',
          missing_count: '0',
          lost_assumed_count: '0',
          available_count: '1'
        }]
      };
    }
  };
  app.use('/api/count', countFactory(mockPool, { SEARCHTABLE: 'bookdatadev' }, { get: () => null, set: () => {} }));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/count?excludedPreviousLibraries=KALKALLO`
    );
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.total, 2);
    assert.equal(data.criteria.excludedLibraries, null);
    assert.deepEqual(data.criteria.excludedPreviousLibraries, ['kalkallo']);
    assert.doesNotMatch(queries[0].sql, /presence_item\.item_library_code/);
    assert.match(queries[0].sql, /presence_history\.trans_stat_desc = 'Charge Item Part B'/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('allstatistics excludes unavailable items and applies presence exclusions', { concurrency: false }, async () => {
  const queries = [];
  const server = await startAllStatistics({
    query: async (sql, params) => {
      queries.push({ sql, params });
      return { rows: [{ total_count: '1' }] };
    }
  });

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/allstatistics?excludedLibraries=SUNBURY&excludedPreviousLibraries=KALKALLO`
    );
    assert.equal(response.status, 200);

    const query = queries.find(({ sql }) =>
      sql.includes('presence_item.item_library_code') && sql.includes('presence_history.trans_stat_desc')
    );
    assert.ok(query);
    assert.match(query.sql, /NOT EXISTS/);
    assert.match(query.sql, /LOWER\(TRIM\(presence_item\.catalog_title\)\) = LOWER\(TRIM\(bookdatadev\.catalog_title\)\)/);
    assert.match(query.sql, /LOWER\(TRIM\(presence_item\.catalog_author\)\) = LOWER\(TRIM\(bookdatadev\.catalog_author\)\)/);
    assert.equal((query.sql.match(/presence_item\.item_status IS DISTINCT FROM 'AVAIL_SOON'/g) || []).length, 2);
    assert.match(query.sql, /INNER JOIN transaction_history presence_history/);
    assert.match(query.sql, /presence_history\.trans_stat_desc = 'Charge Item Part B'/);
    assert.ok(query.params.some(value => Array.isArray(value) && value.includes('sunbury')));
    assert.ok(query.params.some(value => Array.isArray(value) && value.includes('kalkallo')));
    const filteredQueries = queries.filter(({ sql }) => sql.includes('presence_item'));
    assert.equal(filteredQueries.length, 7);
    assert.ok(queries.every(({ sql }) => /NOT EXISTS \(SELECT 1 FROM active_exclusion_list el WHERE el\.barcode = item_barcode\)/.test(sql)));
    assert.ok(queries.every(({ sql }) => /NOT EXISTS \(SELECT 1 FROM active_exclusion_list presence_ex WHERE presence_ex\.barcode = presence_item\.item_barcode\)/.test(sql)));
    assert.ok(filteredQueries.every(({ sql }) =>
      sql.includes('presence_item.item_library_code') &&
      sql.includes('presence_history.trans_stat_desc') &&
      (sql.match(/presence_item\.item_status IS DISTINCT FROM 'AVAIL_SOON'/g) || []).length === 2
    ));

    const data = await response.json();
    assert.deepEqual(data.criteria.excludedLibraries, ['sunbury']);
    assert.deepEqual(data.criteria.excludedPreviousLibraries, ['kalkallo']);
    assert.deepEqual(data.criteria.params.excludedLibraries, ['sunbury']);
    assert.deepEqual(data.criteria.params.excludedPreviousLibraries, ['kalkallo']);

    const priorQueryCount = queries.length;
    const legacyResponse = await fetch(
      `http://127.0.0.1:${server.address().port}/api/allstatistics?excludedLibrary=SUNBURY`
    );
    assert.equal(legacyResponse.status, 200);
    const legacyQueries = queries.slice(priorQueryCount);
    assert.equal(legacyQueries.some(({ sql }) =>
      sql.includes('presence_item') || sql.includes('presence_history')
    ), false);
    const legacyData = await legacyResponse.json();
    assert.equal(legacyData.criteria.excludedLibraries, null);
    assert.equal(legacyData.criteria.excludedPreviousLibraries, null);

    for (const [queryString, statusValue] of [
      ['', null],
      ['?status=available', 'available'],
      ['?status=missing', 'missing'],
      ['?status=available,on-loan', 'available,on-loan'],
      ['?subject=Fiction&status=available', 'available']
    ]) {
      const start = queries.length;
      const result = await fetch(`http://127.0.0.1:${server.address().port}/api/allstatistics${queryString}`);
      assert.equal(result.status, 200);
      const data = await result.json();
      assert.equal(data.criteria.status || null, statusValue);
      const generated = queries.slice(start);
      assert.equal(generated.length, 7);
      const column = queryString.includes('subject=') ? 'bd.item_status' : 'item_status';
      assert.ok(generated.every(({ sql }) => sql.includes(`${column} IS DISTINCT FROM 'AVAIL_SOON'`)));
      if (queryString.includes('status=available')) {
        assert.ok(generated.every(({ params }) => params.includes('AVAIL_SOON')));
      }
    }

    for (const status of ['avail-soon', 'available,AVAIL-SOON']) {
      const start = queries.length;
      const result = await fetch(`http://127.0.0.1:${server.address().port}/api/allstatistics?status=${status}`);
      assert.equal(result.status, 400);
      const data = await result.json();
      assert.deepEqual(data.invalidProvided, ['avail-soon']);
      assert.ok(!data.validOptions.includes('avail-soon'));
      assert.equal(queries.length, start);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('count groupBy=itemType returns per-type counts and ignores the item type filter', { concurrency: false }, async () => {
  const app = express();
  const queries = [];
  const mockPool = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('GROUP BY')) {
        return { rows: [{ item_type: 'BOOK', item_count: '16' }, { item_type: 'BOOK-FLT', item_count: '857' }] };
      }
      return { rows: [] };
    }
  };
  app.use('/api/count', countFactory(mockPool, { SEARCHTABLE: 'bookdatadev' }, { get: () => null, set: () => {} }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const res = await fetch(
      `http://127.0.0.1:${port}/api/count?groupBy=itemType&itemType=BOOK-FLT&excludedLibraries=SUNBURY&bisac=FIC`
    );
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(await res.json(), { total: 873, itemTypes: [['BOOK', 16], ['BOOK-FLT', 857]] });

    const { sql, params } = queries.at(-1);
    assert.match(sql, /GROUP BY item_type/);
    assert.match(sql, /active_exclusion_list/);
    assert.match(sql, /AVAIL_SOON/);
    assert.doesNotMatch(sql, /LOWER\(item_type\) = /);
    assert.ok(!params.includes('BOOK-FLT'));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('count groupBy=status returns every filterable status and ignores the status filter', { concurrency: false }, async () => {
  const app = express();
  const queries = [];
  const mockPool = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      return { rows: sql.includes('GROUP BY') ? [{ status: 'on-loan', item_count: '12' }, { status: 'available', item_count: '30' }] : [] };
    }
  };
  app.use('/api/count', countFactory(mockPool, { SEARCHTABLE: 'bookdatadev' }, { get: () => null, set: () => {} }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/count?groupBy=status&status=missing&itemType=BOOK`);
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(await res.json(), {
      total: 42,
      statuses: [['available', 30], ['missing', 0], ['lost', 0], ['claimed', 0], ['intransit', 0], ['on-loan', 12], ['holds', 0]]
    });

    const { sql, params } = queries.at(-1);
    assert.match(sql, /active_exclusion_list/);
    assert.match(sql, /AVAIL_SOON/);
    assert.match(sql, /item_status IS NOT NULL/);
    assert.ok(!params.includes('MISSING'));
    assert.ok(params.includes('BOOK'));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
