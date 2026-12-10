const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const createRoute = require('../routes/book-club-titles');

async function startRoute(pool) {
  const app = express();
  app.use('/api/book-club-titles', createRoute(pool, { SEARCHTABLE: 'bookdatadev' }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

test('BOOKCLUB catalogue returns distinct titles with a barcode using a fixed collection filter', { concurrency: false }, async () => {
  const calls = [];
  const server = await startRoute({
    query: async (sql, params) => {
      calls.push({ sql, params });
      return { rows: [{ title: 'The Example', barcode: '12345' }] };
    }
  });

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/book-club-titles`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      titles: [{ title: 'The Example', barcode: '12345' }]
    });
    assert.equal(calls.length, 1);
    assert.match(calls[0].sql, /DISTINCT ON \(LOWER\(TRIM\(catalog_title\)\)\)/);
    assert.match(calls[0].sql, /LOWER\(TRIM\(item_collection\)\) = LOWER\(\$1\)/);
    assert.match(calls[0].sql, /NULLIF\(TRIM\(catalog_title\), ''\) IS NOT NULL/);
    assert.match(calls[0].sql, /NULLIF\(TRIM\(item_barcode::text\), ''\) AS barcode/);
    assert.match(calls[0].sql, /ORDER BY LOWER\(TRIM\(catalog_title\)\), \(NULLIF\(TRIM\(item_barcode::text\), ''\) IS NULL\), item_barcode::text/);
    assert.deepEqual(calls[0].params, ['BOOKCLUB']);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('BOOKCLUB catalogue reports query failures explicitly', { concurrency: false }, async () => {
  const server = await startRoute({
    query: async () => { throw new Error('database unavailable'); }
  });

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/book-club-titles`);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'Unable to load BOOKCLUB titles.' });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
