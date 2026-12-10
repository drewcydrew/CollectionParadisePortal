const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const transactionHistoryFactory = require('../routes/transaction-history');

async function runUpload(body) {
  const app = express();
  const queries = [];
  const client = {
    query: async (sql, params = []) => {
      queries.push({ sql, params });
      if (sql.includes('SELECT COUNT(*)')) {
        return { rows: [{ count: 1500 }] };
      }
      return { rows: [] };
    },
    release: () => {}
  };
  const pool = { connect: async () => client, query: async () => ({ rows: [] }) };
  const cache = { keys: () => [], del: () => {} };

  app.use(express.json());
  app.use((req, res, next) => {
    req.session = { authenticated: true, username: 'tester' };
    next();
  });
  app.use('/api/transaction-history', transactionHistoryFactory(pool, {}, cache));

  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });

  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/api/transaction-history/upload-csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        records: [
          { item_barcode: '111', trans_stat_desc: 'Check Out', trans_stat_date: '2025-01-01' },
          { item_barcode: '222', trans_stat_desc: 'Check In', trans_stat_date: '2025-01-02' }
        ],
        isFirstChunk: true,
        isLastChunk: true,
        chunkIndex: 0,
        totalChunks: 1,
        ...body
      })
    });
    return { status: response.status, payload: await response.json(), queries };
  } finally {
    server.close();
  }
}

test('append mode inserts without truncating and records the full table count', { concurrency: false }, async () => {
  const { status, payload, queries } = await runUpload({ mode: 'append' });

  assert.equal(status, 200);
  assert.equal(payload.message, 'Transactions appended successfully.');
  assert.equal(queries.some((q) => q.sql.includes('TRUNCATE')), false);

  const metadataWrite = queries.find((q) => q.sql.includes('dataset_sync_metadata') && q.sql.includes('ON CONFLICT'));
  assert.equal(metadataWrite.params[2], 1500);
});

test('replace mode truncates before inserting', { concurrency: false }, async () => {
  const { status, payload, queries } = await runUpload({ mode: 'replace' });

  assert.equal(status, 200);
  assert.equal(payload.message, 'Transactions updated successfully.');
  assert.equal(queries.some((q) => q.sql.includes('TRUNCATE TABLE transaction_history')), true);
});

test('missing mode defaults to replace for existing API callers', { concurrency: false }, async () => {
  const { status, queries } = await runUpload({});

  assert.equal(status, 200);
  assert.equal(queries.some((q) => q.sql.includes('TRUNCATE TABLE transaction_history')), true);
});

test('unknown mode is rejected before any database work', { concurrency: false }, async () => {
  const { status, payload, queries } = await runUpload({ mode: 'merge' });

  assert.equal(status, 400);
  assert.match(payload.error, /mode must be/);
  assert.equal(queries.length, 0);
});
