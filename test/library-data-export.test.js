const assert = require('node:assert/strict');
const test = require('node:test');
const zlib = require('node:zlib');
const express = require('express');

// routes/libraryData.js creates its router once per module load, so each test
// loads a fresh copy to get routes bound to its own fake pool.
function loadLibraryDataFactory() {
  delete require.cache[require.resolve('../routes/libraryData')];
  return require('../routes/libraryData');
}

const TABLES = { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' };

// A fake pg pool whose client serves DECLARE/FETCH cursors. `datasets` maps a
// substring of the cursor's SELECT to the rows it should return.
function createFakePool({ itemBarcodes = [], datasets = {} } = {}) {
  const queries = [];
  const cursors = new Map();
  let released = null;

  const client = {
    query: async (sql, params = []) => {
      queries.push({ sql, params });
      const declare = /^DECLARE (\w+) NO SCROLL CURSOR FOR ([\s\S]*)$/.exec(sql);
      if (declare) {
        const key = Object.keys(datasets).find((k) => declare[2].includes(k));
        cursors.set(declare[1], { rows: key ? datasets[key] : [], position: 0 });
        return { rows: [] };
      }
      const fetchMatch = /^FETCH (\d+) FROM (\w+)$/.exec(sql);
      if (fetchMatch) {
        const cursor = cursors.get(fetchMatch[2]);
        const batch = cursor.rows.slice(cursor.position, cursor.position + Number(fetchMatch[1]));
        cursor.position += batch.length;
        return { rows: batch };
      }
      if (sql.startsWith('SELECT item_barcode FROM bookdatadev')) {
        return { rows: itemBarcodes.map((item_barcode) => ({ item_barcode })), rowCount: itemBarcodes.length };
      }
      return { rows: [] };
    },
    release: (discard) => {
      released = { discard: Boolean(discard) };
    }
  };

  return {
    pool: { connect: async () => client, query: async () => ({ rows: [] }) },
    queries,
    getReleased: () => released
  };
}

async function request(pool, path, init) {
  const app = express();
  app.use(express.json());
  app.use('/libraryData', loadLibraryDataFactory()(pool, TABLES, { get: () => undefined, set: () => {} }));

  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });

  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}${path}`, init);
    return {
      status: response.status,
      headers: response.headers,
      buffer: Buffer.from(await response.arrayBuffer())
    };
  } finally {
    server.close();
  }
}

// Reads a ZIP's central directory and inflates each entry.
function unzip(buffer) {
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const entryCount = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const files = {};

  for (let i = 0; i < entryCount; i++) {
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);

    const dataStart = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
    const data = buffer.subarray(dataStart, dataStart + compressedSize);
    files[name] = (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');

    offset += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

const sampleItem = {
  item_library_code: 'Rose Library',
  item_barcode: '61100',
  item_call_number: null,
  item_collection: 'J-GRAPHIC',
  item_type: 'BOOK-FLT',
  item_status: 'LOST-ASSUM',
  catalog_author: 'Baltazar, Art,',
  catalog_title: 'The "Gwash" war',
  item_category1: '',
  item_category2: null,
  item_category3: null,
  item_category4: null,
  item_category5: null,
  item_created_date: '2024-02-09',
  item_last_activity_date: null,
  item_legacy_total_charges: 0,
  item_price: '12.5',
  time_frame: 0,
  average_annual_turnover: '1.25',
  bisac: 'CGN',
  geography: null,
  library_quantity: 2
};

test('library export-csv streams the full-table CSV in the original format', async () => {
  const { pool, queries, getReleased } = createFakePool({ datasets: { 'FROM bookdatadev': [sampleItem] } });

  const result = await request(pool, '/libraryData/export-csv?sortBy=item_price&sortOrder=ASC&libraries=Rose%20Library&excludeNeverBorrowed=true');

  assert.equal(result.status, 200);
  assert.match(result.headers.get('content-type'), /^text\/csv/);
  const lines = result.buffer.toString('utf8').split('\n');
  assert.equal(lines[0], 'Item_Library_Code,Item_Barcode,Item_Call_Number,Item_Collection,Item_Type,Item_Status,Catalog_Author,Catalog_Title,Item_Category1,Item_Category2,Item_Category3,Item_Category4,Item_Category5,Item_Created_Date,Item_Last_Activity_Date,Item_Legacy_Total_Charges,Item_Price,Time_Frame,Average_Annual_Turnover');
  assert.equal(lines[1], 'Rose Library,61100,N/A,J-GRAPHIC,BOOK-FLT,LOST-ASSUM,"Baltazar, Art,","The ""Gwash"" war",,N/A,N/A,N/A,N/A,09/02/2024,N/A,0,12.50,0,1.3');

  const declare = queries.find((q) => q.sql.startsWith('DECLARE'));
  assert.match(declare.sql, /WHERE item_library_code IN \(\$1\) AND item_legacy_total_charges > 0/);
  assert.match(declare.sql, /ORDER BY bookdatadev\.item_price ASC NULLS LAST/);
  assert.deepEqual(declare.params, ['Rose Library']);
  assert.deepEqual(getReleased(), { discard: false });
});

test('library export-csv returns 404 JSON when no items match, and rejects unknown sort fields', async () => {
  const empty = await request(createFakePool().pool, '/libraryData/export-csv');
  assert.equal(empty.status, 404);
  assert.equal(JSON.parse(empty.buffer).error, 'No data available to download');

  const invalid = await request(createFakePool().pool, '/libraryData/export-csv?sortBy=catalog_title;DROP');
  assert.equal(invalid.status, 400);
});

test('extract-related-data streams one ZIP of five CSVs with consistently randomised barcodes', async () => {
  const { pool, queries, getReleased } = createFakePool({
    itemBarcodes: ['61100', '61100', '72200'],
    datasets: {
      'FROM bookdatadev': [sampleItem, { ...sampleItem, item_barcode: '72200', catalog_title: 'Second' }],
      'FROM isbndata': [{ item_barcode: '72200', bib_marc_isbn: '9780000000001', catalog_flex_id: 'F1' }],
      'FROM barcodesearch': [{ item_barcode: '61100', subject: 'Comics, graphic novels' }],
      'FROM transaction_history': [{ item_barcode: '61100', trans_stat_desc: 'Discharge Item', trans_stat_date: '2026-09-03', trans_stat_station_library: null }]
    }
  });

  const result = await request(pool, '/libraryData/extract-related-data', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ libraries: ['Rose Library'], collections: [] })
  });

  assert.equal(result.status, 200);
  assert.equal(result.headers.get('content-type'), 'application/zip');
  assert.equal(result.headers.get('x-record-count'), '3');

  const files = unzip(result.buffer);
  assert.deepEqual(Object.keys(files).sort(), [
    'library_barcode_mapping.csv',
    'library_bookdatadev_filtered.csv',
    'library_isbndata_filtered.csv',
    'library_subjects_filtered.csv',
    'library_transactions_filtered.csv'
  ]);

  const mapping = new Map(files['library_barcode_mapping.csv'].trim().split('\n').slice(1).map((line) => line.split(',')));
  assert.equal(files['library_barcode_mapping.csv'].split('\n')[0], 'Original_Barcode,Random_Barcode');
  assert.deepEqual([...mapping.keys()], ['61100', '72200']);
  for (const random of mapping.values()) {
    assert.match(random, /^[1-9]\d{4}$/);
  }

  const books = files['library_bookdatadev_filtered.csv'].split('\n');
  assert.ok(books[0].startsWith('Item_Library_Code,Item_Barcode,Item_Call_Number'));
  assert.equal(books[1], `Rose Library,${mapping.get('61100')},,J-GRAPHIC,BOOK-FLT,LOST-ASSUM,"The ""Gwash"" war","Baltazar, Art,",,,,,,09/02/2024,,0,12.5,0,1.25,CGN,,2`);
  assert.equal(files['library_isbndata_filtered.csv'], `Item_Barcode,Bib_Marc_Isbn,Catalog_Flex_Id\n${mapping.get('72200')},9780000000001,F1\n`);
  assert.equal(files['library_subjects_filtered.csv'], `Item_Barcode,Subject\n${mapping.get('61100')},"Comics, graphic novels"\n`);
  assert.equal(files['library_transactions_filtered.csv'], `Item_Barcode,Trans_Stat_Desc,Trans_Stat_Date,Trans_Stat_Station_Library\n${mapping.get('61100')},Discharge Item,03/09/2026,\n`);

  const isbnDeclare = queries.find((q) => q.sql.includes('FROM isbndata'));
  assert.deepEqual(isbnDeclare.params, [['61100', '72200']]);
  assert.ok(queries.some((q) => q.sql === 'COMMIT'));
  assert.deepEqual(getReleased(), { discard: false });
});

test('extract-related-data returns recordCount 0 as JSON when no items match', async () => {
  const result = await request(createFakePool().pool, '/libraryData/extract-related-data', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ libraries: ['Nowhere'] })
  });

  assert.equal(result.status, 200);
  assert.deepEqual(JSON.parse(result.buffer), { success: true, recordCount: 0 });
});
