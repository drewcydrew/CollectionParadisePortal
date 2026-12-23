const assert = require('node:assert/strict');
const test = require('node:test');
const {
  DatasetRejectedError,
  insertLibraryRecords,
  loadDataset,
  parseLibraryDate
} = require('../lib/dataset-uploads');

const TABLES = { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' };

// Fake pool: records every statement, answers COUNT queries from `counts` in order.
function fakePool({ counts = [0], failOn = null, libraries = [] } = {}) {
  const queries = [];
  const remaining = [...counts];
  let released = 0;
  const client = {
    query: async (sql, params = []) => {
      queries.push({ sql, params });
      if (failOn && sql.includes(failOn)) {
        throw new Error('insert failed');
      }
      if (sql.includes('SELECT DISTINCT item_library_code')) {
        return { rows: libraries.map((name) => ({ name })) };
      }
      if (sql.includes('SELECT COUNT(*)')) {
        return { rows: [{ count: remaining.length > 1 ? remaining.shift() : remaining[0] }] };
      }
      return { rows: [] };
    },
    release: () => { released += 1; }
  };
  return {
    pool: { connect: async () => client },
    queries,
    ran: (text) => queries.some((q) => q.sql.includes(text)),
    order: (text) => queries.findIndex((q) => q.sql.includes(text)),
    releasedCount: () => released
  };
}

function fakeCache(keys = []) {
  const deleted = [];
  let flushed = false;
  return {
    keys: () => keys,
    del: (key) => deleted.push(...(Array.isArray(key) ? key : [key])),
    flushAll: () => { flushed = true; },
    deleted,
    wasFlushed: () => flushed
  };
}

const isbnRecords = (count) => Array.from({ length: count }, (_, i) => ({
  Bib_Marc_ISBN: `978${i}`, Item_Barcode: `b${i}`, Catalog_Flex_Id: `f${i}`
}));

const transactionRecords = [
  { item_barcode: '111', trans_stat_desc: 'Check Out', trans_stat_date: '2025-11-03', trans_stat_station_library: 'CEN' },
  { item_barcode: '222', trans_stat_desc: 'Check In', trans_stat_date: '28/11/2025' }
];

test('isbn load replaces the table in one transaction and records metadata', async () => {
  const db = fakePool({ counts: [1000] });
  const cache = fakeCache(['isbn_/bulk?x', 'other']);
  const result = await loadDataset(db.pool, 'isbn', isbnRecords(800), { tables: TABLES, uploadedBy: 'ingest', cache });

  assert.equal(result.mode, 'replace');
  assert.equal(result.inserted, 800);
  assert.equal(result.tableCount, 800);
  assert.equal(result.previousCount, 1000);
  assert.ok(db.order('BEGIN') < db.order('TRUNCATE TABLE isbndata'));
  assert.ok(db.order('TRUNCATE TABLE isbndata') < db.order('INSERT INTO isbndata'));
  assert.ok(db.order('INSERT INTO isbndata') < db.order('COMMIT'));

  const metadata = db.queries.find((q) => q.sql.includes('dataset_sync_metadata') && q.sql.includes('ON CONFLICT'));
  assert.deepEqual(metadata.params, ['isbns', 'ingest', 800]);
  assert.deepEqual(cache.deleted, ['isbn_/bulk?x', 'isbn:metadata']);
  assert.equal(db.releasedCount(), 1);
});

test('a replacement with under half the current rows is refused before anything is truncated', async () => {
  const db = fakePool({ counts: [1000] });
  await assert.rejects(
    loadDataset(db.pool, 'isbn', isbnRecords(499), { tables: TABLES }),
    (error) => error instanceof DatasetRejectedError && error.code === 'too-few-rows' && /499 rows/.test(error.message)
  );
  assert.equal(db.ran('TRUNCATE'), false);
  assert.equal(db.ran('INSERT INTO isbndata'), false);
  assert.equal(db.ran('ROLLBACK'), true);
  assert.equal(db.releasedCount(), 1);
});

test('the row-count check allows exactly half, an empty table, and can be turned off', async () => {
  const half = fakePool({ counts: [1000] });
  await loadDataset(half.pool, 'isbn', isbnRecords(500), { tables: TABLES });
  assert.equal(half.ran('COMMIT'), true);

  const empty = fakePool({ counts: [0] });
  await loadDataset(empty.pool, 'isbn', isbnRecords(1), { tables: TABLES });
  assert.equal(empty.ran('COMMIT'), true);

  const disabled = fakePool({ counts: [1000] });
  await loadDataset(disabled.pool, 'isbn', isbnRecords(10), { tables: TABLES, minRowRatio: 0 });
  assert.equal(disabled.ran('COMMIT'), true);
});

test('a file with no usable rows is refused without opening a connection', async () => {
  let connected = false;
  const pool = { connect: async () => { connected = true; } };
  await assert.rejects(
    loadDataset(pool, 'subjects', [{ item_barcode: '', subject: '' }, { other: 'x' }], { tables: TABLES }),
    (error) => error instanceof DatasetRejectedError && error.code === 'no-valid-rows'
  );
  assert.equal(connected, false);
});

test('a failed insert rolls back and releases the connection', async () => {
  const db = fakePool({ counts: [0], failOn: 'INSERT INTO barcodesearch' });
  await assert.rejects(
    loadDataset(db.pool, 'subjects', [{ item_barcode: '1', subject: 'Dogs' }], { tables: TABLES }),
    /insert failed/
  );
  assert.equal(db.ran('ROLLBACK'), true);
  assert.equal(db.ran('COMMIT'), false);
  assert.equal(db.releasedCount(), 1);
});

test('transactions append without truncating and record the full table count', async () => {
  const db = fakePool({ counts: [1500, 0] });
  const result = await loadDataset(db.pool, 'transactions', transactionRecords, { tables: TABLES, uploadedBy: 'ingest' });

  assert.equal(result.mode, 'append');
  assert.equal(result.inserted, 2);
  assert.equal(result.tableCount, 1502);
  assert.deepEqual(result.dateRange, { from: '2025-11-03', to: '2025-11-28' });
  assert.equal(db.ran('TRUNCATE'), false);

  const overlapCheck = db.queries.find((q) => q.sql.includes('trans_stat_date BETWEEN'));
  assert.deepEqual(overlapCheck.params, ['2025-11-03', '2025-11-28']);
  const metadata = db.queries.find((q) => q.sql.includes('dataset_sync_metadata') && q.sql.includes('ON CONFLICT'));
  assert.deepEqual(metadata.params, ['transactions', 'ingest', 1502]);
});

test('transactions for a period already in the table are refused', async () => {
  const db = fakePool({ counts: [1500, 40] });
  await assert.rejects(
    loadDataset(db.pool, 'transactions', transactionRecords, { tables: TABLES }),
    (error) => error instanceof DatasetRejectedError && error.code === 'dates-already-loaded' && /40 rows/.test(error.message)
  );
  assert.equal(db.ran('INSERT INTO transaction_history'), false);

  const allowed = fakePool({ counts: [1500] });
  await loadDataset(allowed.pool, 'transactions', transactionRecords, { tables: TABLES, allowDateOverlap: true });
  assert.equal(allowed.ran('trans_stat_date BETWEEN'), false);
  assert.equal(allowed.ran('COMMIT'), true);
});

test('transactions are not subject to the row-count check', async () => {
  const db = fakePool({ counts: [100000, 0] });
  const result = await loadDataset(db.pool, 'transactions', transactionRecords, { tables: TABLES });
  assert.equal(result.inserted, 2);
});

test('append is refused for the replace-only datasets', async () => {
  const db = fakePool();
  await assert.rejects(loadDataset(db.pool, 'isbn', isbnRecords(1), { tables: TABLES, mode: 'append' }), /Append mode/);
});

test('library load truncates, inserts with a zero quantity, flushes the cache and leaves metadata to the pipeline', async () => {
  const db = fakePool({ counts: [2] });
  const cache = fakeCache();
  const records = [
    { Item_Library_Code: 'CEN', Item_Barcode: '30001', Item_Created_Date: '24/06/2024', Item_Legacy_Total_Charges: '12', Item_Price: '29.99' },
    { Item_Library_Code: 'CEN', Item_Barcode: '30002' }
  ];
  const result = await loadDataset(db.pool, 'library', records, { tables: TABLES, cache });

  assert.equal(result.inserted, 2);
  assert.equal(db.ran('TRUNCATE TABLE bookdatadev'), true);
  assert.equal(db.ran('dataset_sync_metadata'), false);
  assert.equal(cache.wasFlushed(), true);

  const insert = db.queries.find((q) => q.sql.includes('INSERT INTO bookdatadev'));
  assert.match(insert.sql, /library_quantity/);
  assert.equal(insert.params.length, 20);
  assert.deepEqual(insert.params[19], [0, 0]);
});

test('library rows: defaults, day-first dates and turnover', async () => {
  const queries = [];
  const client = { query: async (sql, params) => { queries.push({ sql, params }); return { rows: [] }; } };
  const created = new Date(Date.now() - 365 * 24 * 3600 * 1000);
  const createdText = `${created.getUTCDate()}/${created.getUTCMonth() + 1}/${created.getUTCFullYear()}`;

  const inserted = await insertLibraryRecords(client, 'bookdatadev', [
    { Item_Library_Code: 'CEN', Item_Barcode: 30001, Catalog_Title: 'T', Item_Created_Date: createdText,
      Item_Last_Activity_Date: '2026-11-01', Item_Legacy_Total_Charges: '10', Item_Price: 'abc' },
    {}
  ]);

  assert.equal(inserted, 2);
  const { sql, params } = queries[0];
  assert.doesNotMatch(sql, /library_quantity/);
  assert.equal(params.length, 19);
  assert.deepEqual(params[0], ['CEN', 'UNKNOWN']);
  assert.deepEqual(params[6], ['T', null]);
  assert.deepEqual(params[13], [created.toISOString().split('T')[0], null]);
  assert.deepEqual(params[14], ['2026-11-01', null]);
  assert.deepEqual(params[15], [10, 0]);
  assert.deepEqual(params[16], [0, 0]);
  assert.deepEqual(params[17], [365, 0]);
  assert.deepEqual(params[18], [10, 0]);
});

test('library dates keep their calendar day whatever the server timezone', () => {
  assert.equal(parseLibraryDate('24/06/2024').toISOString(), '2024-06-24T00:00:00.000Z');
  assert.equal(parseLibraryDate('2024-06-24').toISOString(), '2024-06-24T00:00:00.000Z');
  assert.equal(parseLibraryDate('31/02/2024'), null);
  assert.equal(parseLibraryDate('24/06/1850'), null);
  assert.equal(parseLibraryDate(''), null);
});

const libraryRecords = (count, library, start = 0) => Array.from({ length: count }, (_, i) => ({
  Item_Barcode: `3000${start + i}`, Item_Library_Code: library, Catalog_Title: `Title ${i}`, Item_Created_Date: '01/02/2024'
}));

test('a library file naming a library the table does not hold is refused before anything is truncated', async () => {
  const db = fakePool({ counts: [10], libraries: ['Broadmeadows Library', 'Sunbury Library'] });
  await assert.rejects(
    loadDataset(db.pool, 'library', libraryRecords(10, 'Fitzroy Library'), { tables: TABLES }),
    (error) => error instanceof DatasetRejectedError && error.code === 'unknown-libraries'
      && /Fitzroy Library/.test(error.message) && /Broadmeadows Library, Sunbury Library/.test(error.message)
  );
  assert.equal(db.ran('TRUNCATE'), false);
  assert.equal(db.ran('ROLLBACK'), true);

  // The real case: every library of the table is present, plus others.
  const superset = fakePool({ counts: [10], libraries: ['Broadmeadows Library', 'Sunbury Library'] });
  const records = [...libraryRecords(6, 'Sunbury Library'), ...libraryRecords(3, 'Broadmeadows Library', 6), ...libraryRecords(1, 'Tullamarine Library', 9)];
  await assert.rejects(
    loadDataset(superset.pool, 'library', records, { tables: TABLES }),
    (error) => error.code === 'unknown-libraries' && error.details.unknownLibraries.join() === 'Tullamarine Library'
  );
  assert.equal(superset.ran('TRUNCATE'), false);
});

test('the library-name check ignores case and spacing, and allows a file missing one of the table\'s libraries', async () => {
  const db = fakePool({ counts: [10], libraries: ['Sunbury Library', 'Broadmeadows Library'] });
  const records = libraryRecords(10, ' sunbury library ');
  await loadDataset(db.pool, 'library', records, { tables: TABLES });
  assert.equal(db.ran('COMMIT'), true);
});

test('the library-name check is skipped for an empty table, a table with no names, and when turned off', async () => {
  const empty = fakePool({ counts: [0], libraries: [] });
  await loadDataset(empty.pool, 'library', libraryRecords(3, 'Anywhere'), { tables: TABLES });
  assert.equal(empty.ran('SELECT DISTINCT item_library_code'), false);
  assert.equal(empty.ran('COMMIT'), true);

  const unnamed = fakePool({ counts: [3], libraries: [] });
  await loadDataset(unnamed.pool, 'library', libraryRecords(3, 'Anywhere'), { tables: TABLES });
  assert.equal(unnamed.ran('COMMIT'), true);

  const allowed = fakePool({ counts: [3], libraries: ['Sunbury Library'] });
  await loadDataset(allowed.pool, 'library', libraryRecords(3, 'Anywhere'), { tables: TABLES, allowNewLibraries: true });
  assert.equal(allowed.ran('COMMIT'), true);
});

test('checkDataset reports a passing library file with barcode notes, using only SELECT statements', async () => {
  const { checkDataset } = require('../lib/dataset-uploads');
  const db = fakePool({ counts: [10, 10, 0, 8], libraries: ['Sunbury Library'] });
  const records = libraryRecords(10, 'Sunbury Library').map((r, i) => (i < 4 ? { ...r, Item_Barcode: ` ${r.Item_Barcode}` } : r));
  const report = await checkDataset(db.pool, 'library', records, { tables: TABLES });

  assert.equal(report.wouldLoad, true);
  assert.equal(report.rejection, null);
  assert.equal(report.previousCount, 10);
  assert.deepEqual(report.barcodes, { inFile: 10, sharedWithTable: 8, spacedInFile: 4, spacedInTable: 0, duplicatesInFile: 0 });
  assert.match(report.notes.join('; '), /8 of the table's 10 items are in the file/);
  assert.match(report.notes.join('; '), /4 barcodes in the file have surrounding spaces/);
  assert.equal(db.queries.every((q) => /^\s*SELECT/i.test(q.sql)), true);
  assert.equal(db.releasedCount(), 1);
});

test('checkDataset reports the rejection a load would raise, and warns about spaced barcodes in the table', async () => {
  const { checkDataset } = require('../lib/dataset-uploads');
  const unknown = fakePool({ counts: [10, 10, 7, 0], libraries: ['Sunbury Library'] });
  const report = await checkDataset(unknown.pool, 'library', libraryRecords(10, 'Fitzroy Library'), { tables: TABLES });
  assert.equal(report.wouldLoad, false);
  assert.equal(report.rejection.code, 'unknown-libraries');
  assert.match(report.notes.join('; '), /WARNING: the table stores 7 barcodes with surrounding spaces/);
  assert.equal(unknown.ran('TRUNCATE'), false);

  const small = fakePool({ counts: [1000] });
  const few = await checkDataset(small.pool, 'isbn', isbnRecords(10), { tables: TABLES });
  assert.equal(few.rejection.code, 'too-few-rows');
  assert.deepEqual(few.notes, []);
});

test('repeated barcodes are dropped, keeping the copy written without stray spaces', async () => {
  const { dedupeLibraryRecords } = require('../lib/dataset-uploads');
  const records = [
    { Item_Barcode: ' 3041473681', Catalog_Title: 'spaced copy', Item_Library_Code: 'A' },
    { Item_Barcode: '111', Catalog_Title: 'first 111', Item_Library_Code: 'A' },
    { Item_Barcode: '3041473681', Catalog_Title: 'clean copy', Item_Library_Code: 'A' },
    { Item_Barcode: '111', Catalog_Title: 'second 111', Item_Library_Code: 'A' },
    { Item_Barcode: '', Catalog_Title: 'no barcode', Item_Library_Code: 'A' }
  ];
  const { rows, duplicates } = dedupeLibraryRecords(records);
  assert.equal(duplicates, 2);
  assert.deepEqual(rows.map((r) => r.Catalog_Title), ['clean copy', 'first 111', 'no barcode']);
  assert.equal(records.length, 5);

  const db = fakePool({ counts: [0] });
  const result = await loadDataset(db.pool, 'library', records, { tables: TABLES });
  assert.equal(result.inserted, 3);
  assert.equal(result.skipped, 2);
  const insert = db.queries.find((q) => q.sql.includes('INSERT INTO bookdatadev'));
  assert.deepEqual(insert.params[1], ['3041473681', '111', 'UNKNOWN']);

  let reported = 0;
  const direct = fakePool();
  const client = await direct.pool.connect();
  assert.equal(await insertLibraryRecords(client, 'bookdatadev', records, { onDuplicates: (n) => { reported = n; } }), 3);
  assert.equal(reported, 2);
});

test('a load is refused as busy when another load of the table holds the lock', async () => {
  const db = fakePool({ counts: [10] });
  const inner = await db.pool.connect();
  const original = inner.query;
  inner.query = async (sql, params) => (sql.includes('pg_try_advisory_xact_lock') ? { rows: [{ locked: false }] } : original(sql, params));
  await assert.rejects(loadDataset(db.pool, 'isbn', isbnRecords(10), { tables: TABLES }), (error) => error.code === 'dataset-busy');
  assert.equal(db.ran('TRUNCATE'), false);
  assert.equal(db.ran('ROLLBACK'), true);
});

test('a barcode repeated in a later chunk of the same upload is dropped', async () => {
  const db = fakePool();
  const client = await db.pool.connect();
  const seenBarcodes = new Set();
  const first = [{ Item_Barcode: ' 3041473681', Item_Library_Code: 'A' }, { Item_Barcode: '111', Item_Library_Code: 'A' }];
  const later = [{ Item_Barcode: '222', Item_Library_Code: 'A' }, { Item_Barcode: '3041473681', Item_Library_Code: 'A' }];

  assert.equal(await insertLibraryRecords(client, 'bookdatadev', first, { seenBarcodes }), 2);
  let dropped = 0;
  assert.equal(await insertLibraryRecords(client, 'bookdatadev', later, { seenBarcodes, onDuplicates: (n) => { dropped = n; } }), 1);
  assert.equal(dropped, 1);

  const inserts = db.queries.filter((q) => q.sql.includes('INSERT INTO bookdatadev'));
  assert.deepEqual(inserts.map((q) => q.params[1]), [['3041473681', '111'], ['222']]);
  assert.deepEqual([...seenBarcodes].sort(), ['111', '222', '3041473681']);
});
