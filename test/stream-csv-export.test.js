const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const transactionHistoryFactory = require('../routes/transaction-history');
const { formatIsoDateForCsv, escapeCsvValue } = require('../lib/stream-csv-export');

// A fake pg client that serves `rows` through DECLARE/FETCH in batches.
function createCursorPool(rows, { failOn } = {}) {
  const queries = [];
  let position = 0;
  let released = null;
  const client = {
    query: async (sql, params = []) => {
      queries.push({ sql, params });
      if (failOn && sql.includes(failOn)) {
        throw new Error(`boom on ${failOn}`);
      }
      const fetchMatch = /^FETCH (\d+)/.exec(sql);
      if (fetchMatch) {
        const size = Number(fetchMatch[1]);
        const batch = rows.slice(position, position + size);
        position += size;
        return { rows: batch };
      }
      return { rows: [] };
    },
    release: (discard) => {
      released = { discard: Boolean(discard) };
    }
  };
  const pool = { connect: async () => client, query: async () => ({ rows: [] }) };
  return { pool, queries, getReleased: () => released };
}

async function getExport(pool, path) {
  const app = express();
  const cache = { get: () => undefined, set: () => {}, keys: () => [], del: () => {} };
  app.use('/api/transaction-history', transactionHistoryFactory(pool, {}, cache));

  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });

  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}${path}`);
    return {
      status: response.status,
      contentType: response.headers.get('content-type') || '',
      disposition: response.headers.get('content-disposition') || '',
      body: await response.text()
    };
  } finally {
    server.close();
  }
}

test('transaction export streams every row as CSV across several cursor batches', async () => {
  const rows = Array.from({ length: 25003 }, (_, i) => ({
    item_barcode: String(1000000 + i),
    trans_stat_desc: i === 0 ? 'Charge, "Part B"' : 'Discharge Item',
    trans_stat_day: '2026-09-03'
  }));
  const { pool, queries, getReleased } = createCursorPool(rows);

  const result = await getExport(pool, '/api/transaction-history/export?sortBy=date&sortOrder=DESC&q=disc');

  assert.equal(result.status, 200);
  assert.match(result.contentType, /^text\/csv/);
  assert.match(result.disposition, /attachment; filename="transactions_data_full_\d{4}-\d{2}-\d{2}\.csv"/);

  const lines = result.body.trimEnd().split('\n');
  assert.equal(lines[0], 'item_barcode,trans_stat_desc,trans_stat_date');
  assert.equal(lines.length, rows.length + 1);
  assert.equal(lines[1], '="1000000","Charge, ""Part B""",03 Sept 2026');
  assert.equal(lines[2], '="1000001",Discharge Item,03 Sept 2026');

  const declare = queries.find((q) => q.sql.startsWith('DECLARE'));
  assert.deepEqual(declare.params, ['%disc%']);
  assert.equal(queries.filter((q) => q.sql.startsWith('FETCH')).length, 3);
  assert.ok(queries.some((q) => q.sql === 'COMMIT'));
  assert.deepEqual(getReleased(), { discard: false });
});

test('transaction export reports a query failure as JSON before any CSV is sent', async () => {
  const { pool, queries, getReleased } = createCursorPool([], { failOn: 'DECLARE' });

  const result = await getExport(pool, '/api/transaction-history/export');

  assert.equal(result.status, 500);
  assert.match(result.contentType, /application\/json/);
  assert.equal(JSON.parse(result.body).message, 'boom on DECLARE');
  assert.ok(queries.some((q) => q.sql === 'ROLLBACK'));
  assert.deepEqual(getReleased(), { discard: false });
});

test('CSV helpers format dates without timezone shifts and quote special characters', () => {
  assert.equal(formatIsoDateForCsv('2026-12-31'), '31 Dec 2026');
  assert.equal(formatIsoDateForCsv('2026-01-01'), '01 Jan 2026');
  assert.equal(formatIsoDateForCsv(null), '');
  assert.equal(escapeCsvValue('a\nb'), '"a\nb"');
  assert.equal(escapeCsvValue('  plain  '), 'plain');
});
