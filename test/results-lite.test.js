const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const resultsLiteFactory = require('../routes/results-lite');

async function startResultsLite(mockPool) {
  const app = express();
  app.use('/api/results-lite', resultsLiteFactory(
    mockPool,
    { SEARCHTABLE: 'bookdatadev' },
    { get: () => null, set: () => {} }
  ));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

function matchingRows() {
  return [{
    item_barcode: 'A-100',
    catalog_author: 'First Author',
    catalog_title: 'First Title',
    item_status: 'AVAILABLE',
    item_last_activity_date: '2024-04-01',
    quantity: 1
  }];
}

test('results-lite excludes titles with any copy at excludedLibraries', { concurrency: false }, async () => {
  const queries = [];
  const server = await startResultsLite({
    query: async (sql, params) => {
      queries.push({ sql, params });
      return { rows: matchingRows() };
    }
  });

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/results-lite?excludedLibraries=Broadmeadows%20Library`
    );
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.totalItems, 1);

    const { sql, params } = queries[0];
    assert.match(sql, /NOT EXISTS/);
    assert.match(sql, /FROM bookdatadev presence_item/);
    assert.match(sql, /LOWER\(TRIM\(presence_item\.catalog_title\)\) = LOWER\(TRIM\(bookdatadev\.catalog_title\)\)/);
    assert.match(sql, /LOWER\(TRIM\(presence_item\.catalog_author\)\) = LOWER\(TRIM\(bookdatadev\.catalog_author\)\)/);
    assert.match(sql, /presence_item\.item_library_code\)\) = ANY/);
    assert.match(sql, /presence_item\.item_status IS DISTINCT FROM 'AVAIL_SOON'/);
    assert.doesNotMatch(sql, /transaction_history/);
    assert.ok(params.some(value =>
      Array.isArray(value) && value.includes('broadme') && value.includes('broadmead')
    ));
    assert.equal(params.length, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('results-lite excludes titles checked out at excludedPreviousLibraries', { concurrency: false }, async () => {
  const queries = [];
  const server = await startResultsLite({
    query: async (sql, params) => {
      queries.push({ sql, params });
      return { rows: matchingRows() };
    }
  });

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/results-lite?excludedPreviousLibraries=Broadmeadows%20Library`
    );
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.totalItems, 1);

    const { sql, params } = queries[0];
    assert.match(sql, /NOT EXISTS/);
    assert.match(sql, /INNER JOIN transaction_history presence_history/);
    assert.match(sql, /presence_item\.item_status IS DISTINCT FROM 'AVAIL_SOON'/);
    assert.match(sql, /presence_history\.trans_stat_desc = 'Charge Item Part B'/);
    assert.match(sql, /LOWER\(TRIM\(presence_item\.catalog_title\)\) = LOWER\(TRIM\(bookdatadev\.catalog_title\)\)/);
    assert.match(sql, /LOWER\(TRIM\(presence_item\.catalog_author\)\) = LOWER\(TRIM\(bookdatadev\.catalog_author\)\)/);
    assert.match(sql, /LOWER\(TRIM\(presence_history\.trans_stat_station_library\)\) = ANY/);
    assert.ok(params.some(value =>
      Array.isArray(value) && value.includes('broadme') && value.includes('broadmead')
    ));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('results-lite excludes AVAIL_SOON and rejects explicit status requests', async () => {
  const queries = [];
  const server = await startResultsLite({
    async query(sql, params) {
      queries.push({ sql, params });
      return { rows: matchingRows() };
    }
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/results-lite`;
    for (const suffix of ['', '?status=available', '?status=missing', '?status=available,on-loan', '?subject=Fiction']) {
      const start = queries.length;
      const response = await fetch(`${base}${suffix}`);
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.equal(data.totalItems, 1);
      const query = queries[start];
      const column = suffix.includes('subject=') ? 'bd.item_status' : 'item_status';
      assert.ok(query.sql.includes(`${column} IS DISTINCT FROM 'AVAIL_SOON'`));
      if (suffix.includes('status=available')) assert.ok(query.params.includes('AVAIL_SOON'));
    }
    for (const status of ['avail-soon', 'available,AVAIL-SOON']) {
      const start = queries.length;
      const response = await fetch(`${base}?status=${status}`);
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

test('results-lite gateway does not advertise an unsupported status', () => {
  const { ENDPOINTS } = require('../routes/agent-gateway');
  const endpoint = ENDPOINTS['/api/results-lite'];
  assert.ok(!endpoint.params.status.enumList.includes('avail-soon'));
  assert.match(endpoint.mcp.description, /AVAIL_SOON copies are excluded/);
});

test('results-lite excludes a title when either presence filter matches', { concurrency: false }, async () => {
  const queries = [];
  const server = await startResultsLite({
    query: async (sql, params) => {
      queries.push({ sql, params });
      return { rows: matchingRows() };
    }
  });

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/results-lite?excludedLibraries=SUNBURY&excludedPreviousLibraries=KALKALLO`
    );
    assert.equal(response.status, 200);

    const { sql, params } = queries[0];
    assert.equal((sql.match(/NOT EXISTS/g) || []).length, 3);
    assert.match(sql, /presence_item\.item_library_code\)\) = ANY/);
    assert.match(sql, /presence_history\.trans_stat_desc = 'Charge Item Part B'/);
    assert.ok(params.some(value => Array.isArray(value) && value.includes('sunbury')));
    assert.ok(params.some(value => Array.isArray(value) && value.includes('kalkallo')));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('results-lite ignores the removed singular excludedLibrary parameter and preserves default results', { concurrency: false }, async () => {
  const queries = [];
  const server = await startResultsLite({
    query: async (sql, params) => {
      queries.push({ sql, params });
      return { rows: matchingRows() };
    }
  });

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/results-lite?excludedLibrary=SUNBURY`
    );
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.totalItems, 1);
    assert.equal(data.items[0].item_barcode, 'A-100');
    assert.doesNotMatch(queries[0].sql, /presence_item|presence_history/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('results-lite keeps existing behavior without presence filters', { concurrency: false }, async () => {
  const queries = [];
  const server = await startResultsLite({
    query: async (sql, params) => {
      queries.push({ sql, params });
      return { rows: matchingRows() };
    }
  });

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/results-lite?libraryCode=SUNBURY`
    );
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.totalItems, 1);
    assert.equal(data.items[0].item_barcode, 'A-100');
    assert.match(queries[0].sql, /NOT EXISTS \(SELECT 1 FROM active_exclusion_list el WHERE el\.barcode = item_barcode\)/);
    assert.deepEqual(queries[0].params, ['SUNBURY']);
    assert.doesNotMatch(queries[0].sql, /presence_item|presence_history/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('results-lite always omits barcodes listed in exclusion_list', { concurrency: false }, async () => {
  const queries = [];
  const server = await startResultsLite({
    query: async (sql, params) => {
      queries.push({ sql, params });
      return { rows: [] };
    }
  });

  try {
    const port = server.address().port;
    const plain = await fetch(`http://127.0.0.1:${port}/api/results-lite?libraryCode=SUNBURY`);
    assert.equal(plain.status, 200);
    assert.match(
      queries[0].sql,
      /NOT EXISTS \(SELECT 1 FROM active_exclusion_list el WHERE el\.barcode = item_barcode\)/
    );
    assert.deepEqual(queries[0].params, ['SUNBURY']);
    assert.ok(queries[0].sql.indexOf('exclusion_list') < queries[0].sql.indexOf('LIMIT 5000'));

    const subject = await fetch(`http://127.0.0.1:${port}/api/results-lite?subject=history`);
    assert.equal(subject.status, 200);
    assert.match(
      queries[1].sql,
      /NOT EXISTS \(SELECT 1 FROM active_exclusion_list el WHERE el\.barcode = bd\.item_barcode\)/
    );
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
