const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const transferTargetsFactory = require('../routes/transfer-targets');

function makeCache() {
  const store = new Map();
  return {
    store,
    get: key => store.get(key),
    set: (key, value) => { store.set(key, value); return true; }
  };
}

async function startServer(mockPool, cache = makeCache()) {
  const app = express();
  app.use('/api/transfer-targets', transferTargetsFactory(mockPool, { SEARCHTABLE: 'bookdatadev' }, cache));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

const url = (server, qs = '') => `http://127.0.0.1:${server.address().port}/api/transfer-targets${qs}`;

test('transfer-targets puts criteria in FILTER clauses, not WHERE', { concurrency: false }, async () => {
  const queries = [];
  const server = await startServer({
    query: async (sql, params) => { queries.push({ sql, params }); return { rows: [] }; }
  });
  try {
    const response = await fetch(url(server, '?libraryCode=SUNBURY&createdMonths=60&minCharges=15&inactiveMonths=13'));
    assert.equal(response.status, 200);
    const { sql, params } = queries[0];
    const selectPart = sql.slice(0, sql.lastIndexOf('FROM bookdatadev'));

    // Scope stays in WHERE
    assert.match(sql, /LOWER\(item_library_code\) = LOWER\(\$1\)/);
    assert.match(sql, /item_status IS DISTINCT FROM 'AVAIL_SOON'/);
    assert.match(sql, /active_exclusion_list/);
    assert.match(sql, /GROUP BY item_library_code, item_collection/);

    // Criteria appear only inside FILTER expressions
    assert.match(selectPart, /FILTER \(WHERE \(item_created_date <= \$4\)\) AS age_items/);
    assert.match(selectPart, /FILTER \(WHERE \(item_legacy_total_charges >= \$2\)\) AS use_items/);
    assert.match(selectPart, /AS activity_items/);
    assert.match(selectPart, /AS matching_items/);
    const scopeWhere = sql.slice(sql.lastIndexOf('FROM bookdatadev'), sql.indexOf('GROUP BY'));
    assert.doesNotMatch(scopeWhere, /item_legacy_total_charges >=/);
    assert.doesNotMatch(scopeWhere, /item_created_date/);

    assert.equal(params[0], 'SUNBURY');
    assert.equal(params[1], 15);
    assert.ok(params[2] instanceof Date);
    assert.ok(params[3] instanceof Date);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('transfer-targets uses TRUE for criteria that are not set', { concurrency: false }, async () => {
  const queries = [];
  const server = await startServer({
    query: async (sql, params) => { queries.push({ sql, params }); return { rows: [] }; }
  });
  try {
    const response = await fetch(url(server));
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.deepEqual(data.byLibrary, []);
    assert.deepEqual(data.totals, { totalItems: 0, matchingItems: 0, ageItems: 0, useItems: 0, activityItems: 0 });
    assert.deepEqual(data.criteria, {});
    assert.match(queries[0].sql, /FILTER \(WHERE TRUE\) AS age_items/);
    assert.deepEqual(queries[0].params, []);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('transfer-targets groups rows by library and adds up totals', { concurrency: false }, async () => {
  const server = await startServer({
    query: async () => ({
      rows: [
        { library_code: 'SUNBURY', collection_code: 'HORROR', total_items: '100', age_items: '60', use_items: '30', activity_items: '50', matching_items: '10' },
        { library_code: 'KALKALLO', collection_code: 'A-FICTION', total_items: '40', age_items: '20', use_items: '5', activity_items: '35', matching_items: '4' },
        { library_code: 'SUNBURY', collection_code: 'ACTION', total_items: '50', age_items: '25', use_items: '10', activity_items: '20', matching_items: '6' }
      ]
    })
  });
  try {
    const response = await fetch(url(server, '?minCharges=15&inactiveMonths=13&createdMonths=60'));
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.deepEqual(data.criteria, { minCharges: 15, inactiveMonths: 13, createdMonths: 60 });
    assert.deepEqual(data.totals, { totalItems: 190, matchingItems: 20, ageItems: 105, useItems: 45, activityItems: 105 });
    assert.deepEqual(data.byLibrary.map(l => l.libraryCode), ['KALKALLO', 'SUNBURY']);
    const sunbury = data.byLibrary[1];
    assert.equal(sunbury.totalItems, 150);
    assert.equal(sunbury.matchingItems, 16);
    assert.deepEqual(sunbury.collections.map(c => c.collectionCode), ['ACTION', 'HORROR']);
    assert.deepEqual(sunbury.collections[1], {
      collectionCode: 'HORROR', totalItems: 100, matchingItems: 10, ageItems: 60, useItems: 30, activityItems: 50
    });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('transfer-targets rejects invalid status values and caches results', { concurrency: false }, async () => {
  let calls = 0;
  const server = await startServer({
    query: async () => { calls++; return { rows: [] }; }
  });
  try {
    const bad = await fetch(url(server, '?status=avail-soon'));
    assert.equal(bad.status, 400);
    const body = await bad.json();
    assert.deepEqual(body.invalidProvided, ['avail-soon']);
    assert.equal(calls, 0);

    await fetch(url(server, '?minCharges=3'));
    await fetch(url(server, '?minCharges=3'));
    assert.equal(calls, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('transfer-targets prefixes columns with bd. when filtering by subject', { concurrency: false }, async () => {
  const queries = [];
  const server = await startServer({
    query: async (sql, params) => { queries.push({ sql, params }); return { rows: [] }; }
  });
  try {
    const response = await fetch(url(server, '?subject=war&minCharges=2'));
    assert.equal(response.status, 200);
    const { sql } = queries[0];
    assert.match(sql, /LEFT JOIN barcodesearch bs/);
    assert.match(sql, /GROUP BY bd\.item_library_code, bd\.item_collection/);
    assert.match(sql, /COUNT\(DISTINCT bd\.item_barcode\) FILTER \(WHERE \(bd\.item_legacy_total_charges >= \$2\)\)/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('suggestCriteria lands near the target and prefers heavy past use and long dormancy', () => {
  const { suggestCriteria } = transferTargetsFactory;
  const cells = [
    // Strong candidates: old, heavily borrowed, quiet for years.
    { ageMonths: 120, charges: 60, inactiveMonths: 40, count: 100 },
    // Weak candidates: old, borrowed a little, quiet for a while.
    { ageMonths: 120, charges: 4, inactiveMonths: 7, count: 100 },
    // Busy items that should never be suggested.
    { ageMonths: 30, charges: 30, inactiveMonths: 0, count: 5000 },
  ];
  const suggestion = suggestCriteria(cells, 100);
  assert.equal(suggestion.matchingItems, 100);
  assert.ok(suggestion.minCharges > 4 && suggestion.minCharges <= 60);
  assert.ok(suggestion.inactiveMonths > 7 && suggestion.inactiveMonths <= 40);
  assert.ok(suggestion.createdMonths <= 120);

  assert.equal(suggestCriteria([{ ageMonths: 2, charges: 1, inactiveMonths: 0, count: 50 }], 100), null);
});

test('transfer-targets/suggest ignores criteria params and returns a suggestion', { concurrency: false }, async () => {
  const queries = [];
  const mockPool = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      return { rows: [{ age_months: 120, charges: 60, inactive_months: 40, item_count: '100' }] };
    }
  };
  const server = await startServer(mockPool);
  try {
    const res = await fetch(url(server, '/suggest?libraryCode=ROSE&minCharges=5&inactiveMonths=3&createdMonths=12'));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.target, 100);
    assert.equal(body.totalItems, 100);
    assert.equal(body.suggestion.matchingItems, 100);

    const { sql, params } = queries.at(-1);
    assert.match(sql, /GROUP BY 1, 2, 3/);
    assert.match(sql, /active_exclusion_list/);
    assert.doesNotMatch(sql, /item_legacy_total_charges >=/);
    assert.ok(params.at(-1) instanceof Date);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
