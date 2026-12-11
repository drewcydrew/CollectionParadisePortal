const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const exportFactory = require('../routes/export-items-by-barcodes');

async function startExport(mockPool) {
  const app = express();
  app.use(express.json({ limit: '150mb' }));
  app.use('/api/export-items-by-barcodes', exportFactory(
    mockPool,
    { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' },
  ));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

async function post(server, body) {
  return fetch(`http://127.0.0.1:${server.address().port}/api/export-items-by-barcodes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function readCsv(response) {
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xEF, 0xBB, 0xBF], 'CSV starts with a UTF-8 BOM');
  return new TextDecoder().decode(bytes.slice(3)).trimEnd().split('\r\n');
}

test('exports items in requested order with legacy health reasons and not-found rows', async () => {
  const queries = [];
  const pool = {
    async query(sql, params) {
      queries.push({ sql, params });
      return {
        rows: [
          {
            item_barcode: 'B-2',
            catalog_title: 'Second "Book", with comma',
            catalog_author: 'Author Two',
            item_status: 'ON-LOAN',
            item_created_date: new Date('2020-05-04T00:00:00Z'),
            isbn: '9780000000002',
          },
          {
            item_barcode: 'A-1',
            catalog_title: '=HYPERLINK("x")',
            catalog_author: 'Author One',
            item_status: 'CHECKEDIN',
            item_legacy_total_charges: 12,
          },
        ],
      };
    },
  };
  const server = await startExport(pool);

  try {
    const response = await post(server, {
      barcodes: ['A-1', ' B-2 ', 'A-1', 'C-3'],
      healthReasons: { 'A-1': ['dead', 'age'], 'B-2': ['doa'] },
      fileName: 'Dead selection 12/10/2026',
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/csv/);
    assert.equal(
      response.headers.get('content-disposition'),
      'attachment; filename="Dead_selection_12_10_2026.csv"',
    );
    assert.equal(response.headers.get('x-export-found'), '2');
    assert.equal(response.headers.get('x-export-requested'), '3');

    const lines = await readCsv(response);
    assert.equal(lines.length, 4);
    assert.match(lines[0], /^"Barcode","Title","Author"/);
    assert.match(lines[0], /"Price","Reason"$/);
    assert.match(lines[1], /^"A-1","'=HYPERLINK\(""x""\)","Author One"/);
    assert.match(lines[1], /"12","","Health: Dead; Old"$/);
    assert.match(lines[2], /^"B-2","Second ""Book"", with comma","Author Two"/);
    assert.match(lines[2], /"2020-05-04"/);
    assert.match(lines[2], /"Health: DOA"$/);
    assert.match(lines[3], /^"C-3","","",.*"Not found"/);

    assert.equal(queries.length, 1);
    assert.match(queries[0].sql, /item_barcode = ANY\(\$1::text\[\]\)/);
    assert.deepEqual(queries[0].params, [['A-1', 'B-2', 'C-3']]);
  } finally {
    server.close();
  }
});

test('fills the Reason column from per-item reasons, then the shared reason', async () => {
  const pool = {
    async query(_sql, params) {
      return { rows: params[0].map((barcode) => ({ item_barcode: barcode, item_status: 'CHECKEDIN' })) };
    },
  };
  const server = await startExport(pool);

  try {
    const response = await post(server, {
      barcodes: ['A-1', 'B-2', 'C-3'],
      reasons: { 'A-1': 'Popular title #1 (12 months)', 'B-2': 42, 'Z-9': 'unused' },
      reason: '  Weed: Grubby, 21 or more checkouts  ',
      healthReasons: { 'C-3': ['doa'] },
    });
    assert.equal(response.status, 200);
    const lines = await readCsv(response);
    assert.match(lines[0], /"Reason"$/);
    assert.match(lines[1], /^"A-1".*"Popular title #1 \(12 months\)"$/);
    // A non-string per-item reason is ignored, so the shared reason applies.
    assert.match(lines[2], /^"B-2".*"Weed: Grubby, 21 or more checkouts"$/);
    assert.match(lines[3], /^"C-3".*"Weed: Grubby, 21 or more checkouts"$/);
  } finally {
    server.close();
  }
});

test('leaves the Reason column empty when no reason is sent', async () => {
  const pool = { async query() { return { rows: [{ item_barcode: 'A-1', item_status: 'CHECKEDIN' }] }; } };
  const server = await startExport(pool);

  try {
    const lines = await readCsv(await post(server, { barcodes: ['A-1'] }));
    assert.match(lines[0], /"Reason"$/);
    assert.match(lines[1], /^"A-1".*,""$/);
  } finally {
    server.close();
  }
});

test('queries large exports in batches', async () => {
  const batchSizes = [];
  const pool = {
    async query(_sql, params) {
      batchSizes.push(params[0].length);
      return { rows: params[0].map((barcode) => ({ item_barcode: barcode, item_status: 'CHECKEDIN' })) };
    },
  };
  const server = await startExport(pool);

  try {
    const barcodes = Array.from({ length: exportFactory.QUERY_BATCH_SIZE * 2 + 5 }, (_, i) => `BC${i}`);
    const response = await post(server, { barcodes });
    assert.equal(response.status, 200);
    assert.deepEqual(batchSizes, [exportFactory.QUERY_BATCH_SIZE, exportFactory.QUERY_BATCH_SIZE, 5]);
    const lines = await readCsv(response);
    assert.equal(lines.length, barcodes.length + 1);
    assert.match(lines.at(-1), /^"BC4004"/);
  } finally {
    server.close();
  }
});

test('rejects empty and oversized exports', async () => {
  const pool = { async query() { throw new Error('should not query'); } };
  const server = await startExport(pool);

  try {
    assert.equal((await post(server, { barcodes: [] })).status, 400);
    assert.equal((await post(server, {})).status, 400);
    const tooMany = Array.from({ length: exportFactory.MAX_EXPORT_BARCODES + 1 }, (_, i) => `BC${i}`);
    const response = await post(server, { barcodes: tooMany });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).maxSupported, exportFactory.MAX_EXPORT_BARCODES);
  } finally {
    server.close();
  }
});

test('csvField neutralises formula prefixes and escapes quotes', () => {
  assert.equal(exportFactory.csvField('+1'), `"'+1"`);
  assert.equal(exportFactory.csvField('@sum'), `"'@sum"`);
  assert.equal(exportFactory.csvField('a"b'), '"a""b"');
  assert.equal(exportFactory.csvField(null), '""');
  assert.equal(exportFactory.csvField(42), '"42"');
});
