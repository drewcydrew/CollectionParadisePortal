const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const transactionLocationCodesFactory = require('../routes/transaction-location-codes');

async function startRoute(mockPool, cache = { get: () => null, set: () => {} }) {
  const app = express();
  app.use('/api/transaction-location-codes', transactionLocationCodesFactory(
    mockPool,
    {},
    cache
  ));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

test('transaction-location-codes returns distinct non-empty locations', { concurrency: false }, async () => {
  let query;
  const server = await startRoute({
    query: async sql => {
      query = sql;
      return { rows: [{ location: 'Broadmeadows' }, { location: 'Sunbury' }] };
    }
  });

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/transaction-location-codes`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), ['Broadmeadows', 'Sunbury']);
    assert.match(query, /SELECT DISTINCT TRIM\(trans_stat_station_library\) AS location/);
    assert.match(query, /NULLIF\(TRIM\(trans_stat_station_library\), ''\) IS NOT NULL/);
    assert.doesNotMatch(query, /trans_stat_desc = 'Charge Item Part B'/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('transaction-location-codes optionally counts loan-start events', { concurrency: false }, async () => {
  let query;
  let cached;
  let cacheKey;
  let cacheTtl;
  const server = await startRoute(
    {
      query: async sql => {
        query = sql;
        return {
          rows: [
            { location: 'Broadmeadows', checkout_count: 12 },
            { location: 'Sunbury', checkout_count: 5 }
          ]
        };
      }
    },
    {
      get: () => null,
      set: (key, value, ttl) => {
        cacheKey = key;
        cached = value;
        cacheTtl = ttl;
      }
    }
  );

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/transaction-location-codes?includeCount=true`
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), [['Broadmeadows', 12], ['Sunbury', 5]]);
    assert.match(query, /COUNT\(\*\)::int AS checkout_count/);
    assert.match(query, /trans_stat_desc = 'Charge Item Part B'/);
    assert.equal(cacheKey, 'transaction-location-codes:with-count');
    assert.deepEqual(cached, [['Broadmeadows', 12], ['Sunbury', 5]]);
    assert.equal(cacheTtl, 1800);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('transaction-location-codes returns explicit database errors', { concurrency: false }, async () => {
  const server = await startRoute({
    query: async () => {
      const error = new Error('database unavailable');
      error.code = 'DB_DOWN';
      throw error;
    }
  });

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/transaction-location-codes`);
    assert.equal(response.status, 500);
    const data = await response.json();
    assert.equal(data.error, 'An error occurred while fetching transaction location codes.');
    assert.equal(data.details, 'database unavailable');
    assert.equal(data.code, 'DB_DOWN');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
