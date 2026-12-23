'use strict';

// Shared upload logic for the four LMS datasets: library items, ISBNs,
// subjects and transactions.
//
// The browser upload routes use the record normalisers and batch inserts here
// while keeping their own chunked-request handling. loadDataset() runs a whole
// file in one transaction, for callers that already hold every record (for
// example a file that arrived by email).

const DATASET_KINDS = ['library', 'isbn', 'subjects', 'transactions'];

const DATASET_METADATA_TABLE = 'dataset_sync_metadata';
const DATASET_METADATA_KEYS = {
  library: 'library_book_data',
  isbn: 'isbns',
  subjects: 'subjects',
  transactions: 'transactions'
};

// A file that is readable but must not be loaded (wrong shape, too few rows,
// already loaded). Callers report err.message to whoever sent the file.
class DatasetRejectedError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'DatasetRejectedError';
    this.code = code;
    this.details = details;
  }
}

// Another load of the same table is under way; try again later.
class DatasetBusyError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DatasetBusyError';
    this.code = 'dataset-busy';
  }
}

// --- Metadata ----------------------------------------------------------------

async function ensureDatasetMetadataTable(clientOrPool) {
  await clientOrPool.query(`
      CREATE TABLE IF NOT EXISTS ${DATASET_METADATA_TABLE} (
        dataset_key TEXT PRIMARY KEY,
        last_updated TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        uploaded_by TEXT,
        record_count INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
}

async function writeDatasetMetadata(clientOrPool, datasetKey, uploadedBy, recordCount) {
  await clientOrPool.query(
    `
          INSERT INTO ${DATASET_METADATA_TABLE} (dataset_key, last_updated, uploaded_by, record_count, updated_at)
          VALUES ($1, NOW(), $2, $3, NOW())
          ON CONFLICT (dataset_key)
          DO UPDATE SET
            last_updated = EXCLUDED.last_updated,
            uploaded_by = EXCLUDED.uploaded_by,
            record_count = EXCLUDED.record_count,
            updated_at = EXCLUDED.updated_at
        `,
    [datasetKey, uploadedBy, recordCount]
  );
}

// --- Shared helpers ----------------------------------------------------------

function normalizeFieldName(field) {
  return String(field || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function excelSerialToIsoDate(serial) {
  const epoch = Date.UTC(1899, 11, 30);
  const ms = Math.round(Number(serial) * 24 * 60 * 60 * 1000);
  const date = new Date(epoch + ms);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function toIsoDateFromParts(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);

  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) {
    return '';
  }

  if (m < 1 || m > 12 || d < 1 || d > 31) {
    return '';
  }

  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    Number.isNaN(date.getTime())
    || date.getUTCFullYear() !== y
    || date.getUTCMonth() !== m - 1
    || date.getUTCDate() !== d
  ) {
    return '';
  }

  const mm = String(m).padStart(2, '0');
  const dd = String(d).padStart(2, '0');
  return `${y}-${mm}-${dd}`;
}

// --- ISBNs -------------------------------------------------------------------

function sanitizeIsbnField(value, maxLength = 255) {
  return String(value || '').trim().substring(0, maxLength);
}

function normalizeIsbnRecord(record) {
  if (!record || typeof record !== 'object') {
    return null;
  }

  const keys = Object.keys(record);
  const barcodeKey = keys.find((key) => {
    const normalized = normalizeFieldName(key);
    return normalized === 'item_barcode' || normalized === 'barcode' || normalized.includes('barcode');
  });

  const isbnKey = keys.find((key) => {
    const normalized = normalizeFieldName(key);
    return normalized === 'bib_marc_isbn' || normalized === 'isbn' || normalized.includes('isbn');
  });

  const flexKey = keys.find((key) => {
    const normalized = normalizeFieldName(key);
    return normalized === 'catalog_flex_id' || normalized.includes('flex');
  });

  const item_barcode = sanitizeIsbnField(barcodeKey ? record[barcodeKey] : '');
  const bib_marc_isbn = sanitizeIsbnField(isbnKey ? record[isbnKey] : '');
  const catalog_flex_id = sanitizeIsbnField(flexKey ? record[flexKey] : '');

  if (!item_barcode && !bib_marc_isbn && !catalog_flex_id) {
    return null;
  }

  return {
    item_barcode,
    bib_marc_isbn,
    catalog_flex_id
  };
}

async function insertIsbnRecords(client, tableName, normalizedRecords, batchSize = 500) {
  let insertedCount = 0;

  for (let index = 0; index < normalizedRecords.length; index += batchSize) {
    const batch = normalizedRecords.slice(index, index + batchSize);
    const isbns = batch.map((row) => row.bib_marc_isbn);
    const barcodes = batch.map((row) => row.item_barcode);
    const flexIds = batch.map((row) => row.catalog_flex_id);

    await client.query(
      `
          INSERT INTO ${tableName} (bib_marc_isbn, item_barcode, catalog_flex_id)
          SELECT * FROM UNNEST ($1::text[], $2::text[], $3::text[])
        `,
      [isbns, barcodes, flexIds]
    );

    insertedCount += batch.length;
  }

  return insertedCount;
}

// --- Subjects ----------------------------------------------------------------

function normalizeSubjectRecord(record) {
  if (!record || typeof record !== 'object') {
    return null;
  }

  const availableFields = Object.keys(record);
  const barcodeField = availableFields.find((field) => {
    const lower = field.toLowerCase();
    return lower === 'item_barcode' || lower === 'barcode' || lower.includes('barcode');
  });

  const subjectField = availableFields.find((field) => {
    const lower = field.toLowerCase();
    return lower === 'subject' || lower.includes('subject');
  });

  if (!barcodeField || !subjectField) {
    return null;
  }

  const itemBarcode = String(record[barcodeField] || '').trim();
  const subject = String(record[subjectField] || '').trim();

  if (!itemBarcode && !subject) {
    return null;
  }

  return {
    item_barcode: itemBarcode || 'UNKNOWN',
    subject: subject || 'UNKNOWN'
  };
}

async function insertSubjectRecords(client, normalizedRecords, batchSize = 500) {
  let insertedCount = 0;

  for (let index = 0; index < normalizedRecords.length; index += batchSize) {
    const batch = normalizedRecords.slice(index, index + batchSize);
    const barcodes = batch.map((row) => row.item_barcode);
    const subjects = batch.map((row) => row.subject);

    await client.query(
      `
            INSERT INTO barcodesearch (item_barcode, subject)
            SELECT * FROM UNNEST ($1::text[], $2::text[])
          `,
      [barcodes, subjects]
    );

    insertedCount += batch.length;
  }

  return insertedCount;
}

// --- Transactions ------------------------------------------------------------

function normalizeTransactionDate(value) {
  if (value === null || value === undefined) {
    return '';
  }

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      return '';
    }
    return toIsoDateFromParts(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return excelSerialToIsoDate(value);
  }

  const text = String(value).trim();
  if (!text) {
    return '';
  }

  if (/^\d+(\.\d+)?$/.test(text)) {
    return excelSerialToIsoDate(Number(text));
  }

  const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    return toIsoDateFromParts(isoMatch[1], isoMatch[2], isoMatch[3]);
  }

  const dayFirstMatch = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (dayFirstMatch) {
    return toIsoDateFromParts(dayFirstMatch[3], dayFirstMatch[2], dayFirstMatch[1]);
  }

  const compactMatch = text.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compactMatch) {
    return toIsoDateFromParts(compactMatch[1], compactMatch[2], compactMatch[3]);
  }

  const isoDatePrefix = text.match(/^(\d{4})-(\d{2})-(\d{2})[T\s].*$/);
  if (isoDatePrefix) {
    return toIsoDateFromParts(isoDatePrefix[1], isoDatePrefix[2], isoDatePrefix[3]);
  }

  const parsedDate = new Date(text);
  if (!Number.isNaN(parsedDate.getTime())) {
    return toIsoDateFromParts(parsedDate.getUTCFullYear(), parsedDate.getUTCMonth() + 1, parsedDate.getUTCDate());
  }

  return '';
}

function normalizeTransactionRecord(record) {
  if (!record || typeof record !== 'object') {
    return null;
  }

  const availableFields = Object.keys(record);
  const barcodeField = availableFields.find((field) => {
    const normalized = normalizeFieldName(field);
    return normalized === 'item_barcode' || normalized === 'barcode' || normalized.includes('barcode');
  });

  const statusField = availableFields.find((field) => {
    const normalized = normalizeFieldName(field);
    return normalized === 'trans_stat_desc' || normalized === 'status' || normalized.includes('trans_stat_desc') || normalized.includes('status');
  });

  const explicitDateField = availableFields.find((field) => {
    const normalized = normalizeFieldName(field);
    return normalized === 'trans_stat_date' || normalized === 'date';
  });

  const locationField = availableFields.find((field) => {
    const normalized = normalizeFieldName(field);
    return normalized === 'trans_stat_station_library'
      || normalized.includes('station_library')
      || normalized.includes('location');
  });

  let dateField = explicitDateField;
  if (!dateField) {
    const dateLikeFields = availableFields.filter((field) => {
      const normalized = normalizeFieldName(field);
      return normalized.includes('date') || normalized.includes('trans_stat');
    });

    dateField = dateLikeFields.find((field) => normalizeTransactionDate(record[field])) || null;
  }

  if (!barcodeField || !statusField || !dateField) {
    return null;
  }

  const item_barcode = String(record[barcodeField] || '').trim();
  const trans_stat_desc = String(record[statusField] || '').trim();
  const trans_stat_date = normalizeTransactionDate(record[dateField]);
  const trans_stat_station_library = locationField ? (String(record[locationField] || '').trim() || null) : null;

  if (!item_barcode || !trans_stat_desc || !trans_stat_date) {
    return null;
  }

  return {
    item_barcode,
    trans_stat_desc,
    trans_stat_date,
    trans_stat_station_library
  };
}

async function insertTransactionRecords(client, normalizedRecords, batchSize = 500) {
  let insertedCount = 0;

  for (let index = 0; index < normalizedRecords.length; index += batchSize) {
    const batch = normalizedRecords.slice(index, index + batchSize);
    const barcodes = batch.map((row) => row.item_barcode);
    const statuses = batch.map((row) => row.trans_stat_desc);
    const dates = batch.map((row) => row.trans_stat_date);
    const locations = batch.map((row) => row.trans_stat_station_library);

    await client.query(
      `
            INSERT INTO transaction_history (item_barcode, trans_stat_desc, trans_stat_date, trans_stat_station_library)
            SELECT * FROM UNNEST ($1::text[], $2::text[], $3::date[], $4::text[])
          `,
      [barcodes, statuses, dates, locations]
    );

    insertedCount += batch.length;
  }

  return insertedCount;
}

// --- Library items -----------------------------------------------------------

// Library records are keyed by these exact column names.
const LIBRARY_REQUIRED_FIELDS = [
  'Item_Library_Code', 'Item_Barcode', 'Item_Call_Number',
  'Item_Collection', 'Item_Type', 'Item_Status',
  'Item_Category1', 'Item_Category2', 'Item_Category3',
  'Item_Category4', 'Item_Category5', 'Item_Created_Date',
  'Item_Last_Activity_Date', 'Item_Legacy_Total_Charges'
];

const LIBRARY_CANONICAL_HEADERS = {
  item_library_code: 'Item_Library_Code',
  item_barcode: 'Item_Barcode',
  item_call_number: 'Item_Call_Number',
  item_collection: 'Item_Collection',
  item_type: 'Item_Type',
  item_status: 'Item_Status',
  catalog_title: 'Catalog_Title',
  catalog_author: 'Catalog_Author',
  item_category1: 'Item_Category1',
  item_category2: 'Item_Category2',
  item_category3: 'Item_Category3',
  item_category4: 'Item_Category4',
  item_category5: 'Item_Category5',
  item_created_date: 'Item_Created_Date',
  item_last_activity_date: 'Item_Last_Activity_Date',
  item_legacy_total_charges: 'Item_Legacy_Total_Charges',
  item_price: 'Item_Price',
  time_frame: 'Time_Frame',
  average_annual_turnover: 'Average_Annual_Turnover',
  bisac: 'Bisac',
  geography: 'Geography',
  library_quantity: 'Library_Quantity'
};

function normalizeLibraryHeaderName(header) {
  return String(header || '')
    .replace(/^['"]|['"]$/g, '')
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

// Maps a header in any case or punctuation to the exact name the insert reads.
function canonicalLibraryHeaderName(header) {
  return LIBRARY_CANONICAL_HEADERS[normalizeLibraryHeaderName(header)] || header;
}

// Accepts ISO dates/datetimes and day-first dd/mm/yyyy. Returns a Date at UTC
// midnight for day-first input, so the stored calendar date does not depend on
// the server's timezone.
function parseLibraryDate(dateStr) {
  if (!dateStr || dateStr === '') return null;

  const trimmed = String(dateStr).trim();
  if (!trimmed) return null;

  const isoRegex = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].+)?$/i;
  if (isoRegex.test(trimmed)) {
    const date = new Date(trimmed);
    if (!isNaN(date.getTime())) {
      return date;
    }
  }

  const ddmmyyyyRegex = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
  const dayFirst = ddmmyyyyRegex.exec(trimmed);
  if (dayFirst) {
    const dayNum = parseInt(dayFirst[1], 10);
    const monthNum = parseInt(dayFirst[2], 10);
    const yearNum = parseInt(dayFirst[3], 10);

    if (dayNum >= 1 && dayNum <= 31 &&
        monthNum >= 1 && monthNum <= 12 &&
        yearNum >= 1900 && yearNum <= 2100) {
      const date = new Date(Date.UTC(yearNum, monthNum - 1, dayNum));
      if (date.getUTCFullYear() === yearNum &&
          date.getUTCMonth() === (monthNum - 1) &&
          date.getUTCDate() === dayNum) {
        return date;
      }
    }
  }

  return null;
}

// Text cells can arrive padded (Excel exports) or as numbers (barcodes).
function libraryText(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

function buildLibraryRow(record, now) {
  const createdDate = parseLibraryDate(record.Item_Created_Date);
  const lastActivityDate = parseLibraryDate(record.Item_Last_Activity_Date);
  const toSqlDate = (date) => (date ? date.toISOString().split('T')[0] : null);

  let charges = record.Item_Legacy_Total_Charges ? parseInt(record.Item_Legacy_Total_Charges, 10) : 0;
  if (isNaN(charges)) charges = 0;

  let cost = record.Item_Price ? parseFloat(record.Item_Price) : 0.00;
  if (isNaN(cost)) cost = 0.00;

  let timeFrameDays = 0;
  if (createdDate) {
    const daysDifference = Math.floor((now - createdDate.getTime()) / (1000 * 3600 * 24));
    timeFrameDays = daysDifference >= 0 ? daysDifference : 0;
  }

  // Charges per day, scaled to a year, rounded to 2 decimal places.
  const annualTurnover = timeFrameDays > 0
    ? Math.round((charges / timeFrameDays) * 365 * 100) / 100
    : 0.00;

  return {
    libraryCode: libraryText(record.Item_Library_Code) || 'UNKNOWN',
    barcode: libraryText(record.Item_Barcode) || 'UNKNOWN',
    callNumber: libraryText(record.Item_Call_Number) || 'UNKNOWN',
    collection: libraryText(record.Item_Collection) || 'UNKNOWN',
    type: libraryText(record.Item_Type) || 'UNKNOWN',
    status: libraryText(record.Item_Status) || 'UNKNOWN',
    title: libraryText(record.Catalog_Title) || null,
    author: libraryText(record.Catalog_Author) || null,
    category1: libraryText(record.Item_Category1) || 'UNKNOWN',
    category2: libraryText(record.Item_Category2) || 'UNKNOWN',
    category3: libraryText(record.Item_Category3) || 'UNKNOWN',
    category4: libraryText(record.Item_Category4) || 'UNKNOWN',
    category5: libraryText(record.Item_Category5) || 'UNKNOWN',
    createdDate: toSqlDate(createdDate),
    lastActivityDate: toSqlDate(lastActivityDate),
    charges,
    cost,
    timeFrameDays,
    annualTurnover
  };
}

const LIBRARY_INSERT_COLUMNS = [
  'item_library_code', 'item_barcode', 'item_call_number', 'item_collection',
  'item_type', 'item_status', 'catalog_title', 'catalog_author',
  'item_category1', 'item_category2', 'item_category3', 'item_category4', 'item_category5',
  'item_created_date', 'item_last_activity_date', 'item_legacy_total_charges',
  'item_price', 'time_frame', 'average_annual_turnover'
];

/**
 * Inserts library records (keyed by the canonical column names) in batches.
 *
 * options.initialLibraryQuantity: when set, also writes library_quantity with
 *   this value; when omitted the column is left to its default.
 * options.onBatch({ inserted, total, batchNumber, batchCount }): progress hook.
 * options.seenBarcodes: a Set kept by the caller across the chunks of one
 *   upload, so a barcode repeated in a later chunk is dropped too.
 * options.onDuplicates(count): told how many repeated barcodes were dropped.
 */
/**
 * Drops repeated barcodes, which the table's unique barcode rule would refuse.
 * Barcodes are compared as they are stored (trimmed). Of two rows with the same
 * barcode, the one written without stray spaces is kept; otherwise the first.
 * Rows with no barcode are left for the database to judge.
 * alreadyStored: an optional Set of barcodes inserted by earlier calls of the
 *   same upload (the upload page sends a file in chunks); rows repeating one of
 *   those are dropped, and this call's barcodes are added to it.
 * Returns { rows, duplicates } and never changes the input array.
 */
function dedupeLibraryRecords(records, alreadyStored = null) {
  const rows = [];
  const seen = new Map(); // trimmed barcode -> { index in rows, spaced }
  let duplicates = 0;

  for (const record of records) {
    const raw = record && record.Item_Barcode !== null && record.Item_Barcode !== undefined ? String(record.Item_Barcode) : '';
    const barcode = raw.trim();
    if (!barcode) {
      rows.push(record);
      continue;
    }
    if (alreadyStored && alreadyStored.has(barcode)) {
      duplicates += 1;
      continue;
    }
    const earlier = seen.get(barcode);
    if (!earlier) {
      seen.set(barcode, { index: rows.length, spaced: raw !== barcode });
      rows.push(record);
      continue;
    }
    duplicates += 1;
    if (earlier.spaced && raw === barcode) {
      rows[earlier.index] = record;
      earlier.spaced = false;
    }
  }

  if (alreadyStored) {
    for (const barcode of seen.keys()) alreadyStored.add(barcode);
  }

  return { rows, duplicates };
}

async function insertLibraryRecords(client, tableName, allRecords, options = {}) {
  const { rows: records, duplicates } = dedupeLibraryRecords(allRecords, options.seenBarcodes || null);
  if (duplicates > 0 && options.onDuplicates) options.onDuplicates(duplicates);
  const batchSize = options.batchSize || 200;
  const withQuantity = options.initialLibraryQuantity !== undefined;
  const now = Date.now();
  const batchCount = Math.ceil(records.length / batchSize);
  let insertedCount = 0;

  const columns = withQuantity
    ? [...LIBRARY_INSERT_COLUMNS, 'library_quantity']
    : LIBRARY_INSERT_COLUMNS;
  const insertQuery = `
          INSERT INTO ${tableName} (${columns.join(', ')})
          SELECT * FROM UNNEST (
            $1::text[], $2::text[], $3::text[], $4::text[], $5::text[],
            $6::text[], $7::text[], $8::text[], $9::text[], $10::text[],
            $11::text[], $12::text[], $13::text[], $14::date[], $15::date[],
            $16::integer[], $17::decimal[], $18::integer[], $19::decimal[]${withQuantity ? ', $20::integer[]' : ''}
          )
        `;

  for (let i = 0; i < records.length; i += batchSize) {
    const rows = records.slice(i, i + batchSize).map((record) => buildLibraryRow(record, now));
    const column = (key) => rows.map((row) => row[key]);

    const params = [
      column('libraryCode'), column('barcode'), column('callNumber'), column('collection'), column('type'),
      column('status'), column('title'), column('author'), column('category1'), column('category2'),
      column('category3'), column('category4'), column('category5'), column('createdDate'), column('lastActivityDate'),
      column('charges'), column('cost'), column('timeFrameDays'), column('annualTurnover')
    ];
    if (withQuantity) {
      params.push(rows.map(() => options.initialLibraryQuantity));
    }

    await client.query(insertQuery, params);

    insertedCount += rows.length;
    if (options.onBatch) {
      options.onBatch({
        inserted: insertedCount,
        total: records.length,
        batchNumber: Math.floor(i / batchSize) + 1,
        batchCount
      });
    }
  }

  return insertedCount;
}

// --- Caches ------------------------------------------------------------------

function deleteCacheKeysWithPrefix(cache, prefixes) {
  const keys = cache.keys().filter((key) => prefixes.some((prefix) => key.startsWith(prefix)));
  if (keys.length > 0) {
    cache.del(keys);
  }
}

function clearDatasetCaches(cache, kind) {
  if (!cache) return;

  try {
    if (kind === 'library') {
      cache.flushAll();
    } else if (kind === 'isbn') {
      deleteCacheKeysWithPrefix(cache, ['isbn_']);
      cache.del('isbn:metadata');
    } else if (kind === 'subjects') {
      deleteCacheKeysWithPrefix(cache, ['barcodesearch_']);
    } else if (kind === 'transactions') {
      deleteCacheKeysWithPrefix(cache, ['transaction-history:', 'transaction-location-codes:']);
    }
  } catch (error) {
    console.error(`Failed clearing ${kind} cache keys:`, error);
  }
}

// --- Whole-file load ---------------------------------------------------------

const RECORD_NORMALIZERS = {
  isbn: normalizeIsbnRecord,
  subjects: normalizeSubjectRecord,
  transactions: normalizeTransactionRecord
};

function datasetTableName(kind, tables) {
  if (kind === 'library') return tables.SEARCHTABLE;
  if (kind === 'isbn') return tables.ISBNTABLE;
  if (kind === 'subjects') return 'barcodesearch';
  if (kind === 'transactions') return 'transaction_history';
  throw new Error(`Unknown dataset kind: ${kind}`);
}

function defaultDatasetMode(kind) {
  return kind === 'transactions' ? 'append' : 'replace';
}

// Turns raw file records into the rows that will be inserted.
function prepareDatasetRecords(kind, records) {
  const source = Array.isArray(records) ? records : [];

  if (kind === 'library') {
    const { rows, duplicates } = dedupeLibraryRecords(source);
    return { rows, skipped: duplicates };
  }

  const normalize = RECORD_NORMALIZERS[kind];
  if (!normalize) {
    throw new Error(`Unknown dataset kind: ${kind}`);
  }

  const rows = source.map(normalize).filter((row) => row !== null);
  return { rows, skipped: source.length - rows.length };
}

function transactionDateRange(rows) {
  let from = null;
  let to = null;
  for (const row of rows) {
    const date = row.trans_stat_date;
    if (from === null || date < from) from = date;
    if (to === null || date > to) to = date;
  }
  return from === null ? null : { from, to };
}

/**
 * Loads a complete dataset file in one transaction.
 *
 * Library, ISBN and subjects replace the table; transactions append to it.
 * Nothing is written unless every check passes, and a failure part-way rolls
 * the table back to what it held before.
 *
 * Library: this loads the rows only, and empties tables that reference the
 * library table (dei_books). Classification, quantities and the library
 * metadata row are written by the update-library-data pipeline, which the
 * caller must run afterwards.
 *
 * options.tables         { SEARCHTABLE, ISBNTABLE }
 * options.mode           'replace' | 'append' (append: transactions only)
 * options.uploadedBy     recorded in dataset_sync_metadata
 * options.minRowRatio    replace: reject when the file has fewer rows than this
 *                        share of the current table (default 0.5; 0 disables)
 * options.allowDateOverlap  append: skip the already-loaded date check
 * options.allowNewLibraries library: skip the check that every library name
 *                        in the file is already in the current table
 * options.cache          node-cache instance to clear after the load
 * options.onProgress({ inserted, total })
 *
 * Throws DatasetRejectedError when the file must not be loaded.
 */
function libraryNameKey(name) {
  return String(name === null || name === undefined ? '' : name).trim().toLowerCase();
}

function resolveLoadPlan(kind, options) {
  if (!DATASET_KINDS.includes(kind)) {
    throw new Error(`Unknown dataset kind: ${kind}`);
  }

  const mode = options.mode || defaultDatasetMode(kind);
  if (mode !== 'replace' && mode !== 'append') {
    throw new Error('mode must be either "replace" or "append".');
  }
  if (mode === 'append' && kind !== 'transactions') {
    throw new Error(`Append mode is not supported for ${kind}.`);
  }

  const tableName = datasetTableName(kind, options.tables || {});
  if (!tableName) {
    throw new Error(`No table configured for ${kind}.`);
  }

  const minRowRatio = options.minRowRatio === undefined ? 0.5 : Number(options.minRowRatio);
  return { mode, tableName, minRowRatio };
}

// The checks a file must pass before a load may change the table. Reads only.
// Throws DatasetRejectedError; returns what the load needs afterwards.
async function runLoadGuards(client, { kind, mode, tableName, rows, minRowRatio, options }) {
  const countResult = await client.query(`SELECT COUNT(*)::int AS count FROM ${tableName}`);
  const previousCount = Number(countResult.rows[0]?.count) || 0;

  if (mode === 'replace' && minRowRatio > 0 && previousCount > 0 && rows.length < previousCount * minRowRatio) {
    throw new DatasetRejectedError(
      'too-few-rows',
      `The file has ${rows.length} rows but ${tableName} currently holds ${previousCount}. `
        + `A replacement must have at least ${Math.round(minRowRatio * 100)}% of the current rows.`,
      { fileRows: rows.length, previousCount, minRowRatio }
    );
  }

  // A library file for another tenancy has the right columns and a plausible
  // row count; the library names are what give it away.
  if (kind === 'library' && mode === 'replace' && previousCount > 0 && !options.allowNewLibraries) {
    const current = await client.query(
      `SELECT DISTINCT item_library_code AS name FROM ${tableName} WHERE item_library_code IS NOT NULL`
    );
    const known = new Set(current.rows.map((row) => libraryNameKey(row.name)).filter(Boolean));
    const fileNames = new Map();
    for (const row of rows) {
      const key = libraryNameKey(row.Item_Library_Code);
      if (key && !fileNames.has(key)) fileNames.set(key, String(row.Item_Library_Code).trim());
    }
    const unknown = [...fileNames.keys()].filter((key) => !known.has(key)).map((key) => fileNames.get(key));
    if (known.size > 0 && unknown.length > 0) {
      const listNames = (names) => names.slice(0, 8).join(', ') + (names.length > 8 ? `, and ${names.length - 8} more` : '');
      const tableList = current.rows.map((row) => String(row.name).trim()).filter(Boolean);
      throw new DatasetRejectedError(
        'unknown-libraries',
        `The file has ${unknown.length === 1 ? 'a library' : 'libraries'} that ${tableName} does not: ${listNames(unknown)}. `
          + `The table holds ${listNames(tableList)}. The file may belong to a different tenancy. `
          + 'If a library is genuinely new, upload the file once from the application and later emails will be accepted.',
        { unknownLibraries: unknown, tableLibraries: tableList }
      );
    }
  }

  let dateRange = null;
  if (kind === 'transactions') {
    dateRange = transactionDateRange(rows);
  }

  if (mode === 'append' && !options.allowDateOverlap) {
    const overlap = await client.query(
      `SELECT COUNT(*)::int AS count FROM ${tableName} WHERE trans_stat_date BETWEEN $1::date AND $2::date`,
      [dateRange.from, dateRange.to]
    );
    const overlapCount = Number(overlap.rows[0]?.count) || 0;
    if (overlapCount > 0) {
      throw new DatasetRejectedError(
        'dates-already-loaded',
        `${tableName} already holds ${overlapCount} rows dated ${dateRange.from} to ${dateRange.to}, `
          + 'the period this file covers. Appending it would duplicate them.',
        { dateRange, overlapCount }
      );
    }
  }

  return { previousCount, dateRange };
}

/**
 * Reports what loadDataset would do with a file, without changing anything:
 * the same checks, run with SELECT statements only.
 *
 * Returns { kind, mode, tableName, fileRows, skipped, previousCount, wouldLoad,
 *           rejection: { code, message } | null, notes: [string] }.
 * Library files also get barcode notes: how many barcodes the file shares with
 * the table, and whether either side stores them with surrounding spaces.
 */
async function checkDataset(pool, kind, records, options = {}) {
  const { mode, tableName, minRowRatio } = resolveLoadPlan(kind, options);
  const { rows, skipped } = prepareDatasetRecords(kind, records);
  const report = {
    kind, mode, tableName, fileRows: rows.length, skipped, previousCount: null, wouldLoad: false, rejection: null, notes: []
  };

  if (rows.length === 0) {
    report.rejection = { code: 'no-valid-rows', message: `No valid ${kind} rows found in the file.` };
    return report;
  }

  const client = await pool.connect();
  try {
    const countResult = await client.query(`SELECT COUNT(*)::int AS count FROM ${tableName}`);
    report.previousCount = Number(countResult.rows[0]?.count) || 0;

    try {
      await runLoadGuards(client, { kind, mode, tableName, rows, minRowRatio, options });
      report.wouldLoad = true;
    } catch (error) {
      if (!(error instanceof DatasetRejectedError)) throw error;
      report.rejection = { code: error.code, message: error.message };
    }

    if (kind === 'library' && report.previousCount > 0) {
      const barcodes = new Set();
      let spacedInFile = 0;
      for (const row of rows) {
        const raw = row.Item_Barcode === null || row.Item_Barcode === undefined ? '' : String(row.Item_Barcode);
        const trimmed = raw.trim();
        if (raw !== trimmed) spacedInFile += 1;
        if (trimmed) barcodes.add(trimmed);
      }
      const spaced = await client.query(
        `SELECT COUNT(*)::int AS count FROM ${tableName} WHERE item_barcode <> btrim(item_barcode)`
      );
      const spacedInTable = Number(spaced.rows[0]?.count) || 0;
      const shared = await client.query(
        `SELECT COUNT(*)::int AS count FROM ${tableName} WHERE btrim(item_barcode) = ANY($1::text[])`,
        [[...barcodes]]
      );
      const sharedCount = Number(shared.rows[0]?.count) || 0;

      report.barcodes = { inFile: barcodes.size, sharedWithTable: sharedCount, spacedInFile, spacedInTable, duplicatesInFile: skipped };
      if (skipped > 0) {
        report.notes.push(`${skipped} repeated barcode${skipped === 1 ? '' : 's'} in the file ${skipped === 1 ? 'is' : 'are'} dropped`);
      }
      report.notes.push(`${sharedCount} of the table's ${report.previousCount} items are in the file (matched by barcode)`);
      if (spacedInFile > 0) {
        report.notes.push(`${spacedInFile} barcode${spacedInFile === 1 ? ' in the file has' : 's in the file have'} surrounding spaces, which the load removes`);
      }
      if (spacedInTable > 0) {
        report.notes.push(
          `WARNING: the table stores ${spacedInTable} barcodes with surrounding spaces; the load stores them without, `
            + 'so check the other tables match on trimmed barcodes'
        );
      }
    }

    return report;
  } finally {
    client.release();
  }
}

async function loadDataset(pool, kind, records, options = {}) {
  const { mode, tableName, minRowRatio } = resolveLoadPlan(kind, options);
  const { rows, skipped } = prepareDatasetRecords(kind, records);

  if (rows.length === 0) {
    throw new DatasetRejectedError('no-valid-rows', `No valid ${kind} rows found in the file.`, { skipped });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // One load per table at a time, across every instance. A transaction-level
    // lock, so it also holds through a connection pooler and frees itself.
    const lock = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked', [`dataset-load:${tableName}`]);
    if (lock.rows[0] && lock.rows[0].locked === false) {
      throw new DatasetBusyError(`Another load of ${tableName} is in progress.`);
    }

    const { previousCount, dateRange } = await runLoadGuards(client, { kind, mode, tableName, rows, minRowRatio, options });

    if (kind !== 'library') {
      await ensureDatasetMetadataTable(client);
    }

    if (mode === 'replace') {
      // Library: dei_books references this table, so it is emptied with it (as
      // the upload page does) and rebuilt by the classification pipeline.
      await client.query(`TRUNCATE TABLE ${tableName}${kind === 'library' ? ' CASCADE' : ''}`);
    }

    const reportProgress = (inserted) => {
      if (options.onProgress) options.onProgress({ inserted, total: rows.length });
    };

    let inserted = 0;
    if (kind === 'library') {
      inserted = await insertLibraryRecords(client, tableName, rows, {
        initialLibraryQuantity: 0,
        onBatch: ({ inserted: done }) => reportProgress(done)
      });
    } else if (kind === 'isbn') {
      inserted = await insertIsbnRecords(client, tableName, rows);
    } else if (kind === 'subjects') {
      inserted = await insertSubjectRecords(client, rows);
    } else {
      inserted = await insertTransactionRecords(client, rows);
    }
    reportProgress(inserted);

    const tableCount = mode === 'append' ? previousCount + inserted : inserted;

    if (kind !== 'library') {
      await writeDatasetMetadata(client, DATASET_METADATA_KEYS[kind], options.uploadedBy || null, tableCount);
    }

    await client.query('COMMIT');
    clearDatasetCaches(options.cache, kind);

    return { kind, mode, tableName, inserted, skipped, previousCount, tableCount, dateRange };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      console.error(`[dataset-uploads] ${kind} rollback error:`, rollbackError);
    }
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  DATASET_KINDS,
  DATASET_METADATA_TABLE,
  DATASET_METADATA_KEYS,
  DatasetRejectedError,
  DatasetBusyError,
  dedupeLibraryRecords,
  ensureDatasetMetadataTable,
  writeDatasetMetadata,
  normalizeFieldName,
  excelSerialToIsoDate,
  toIsoDateFromParts,
  normalizeIsbnRecord,
  insertIsbnRecords,
  normalizeSubjectRecord,
  insertSubjectRecords,
  normalizeTransactionDate,
  normalizeTransactionRecord,
  insertTransactionRecords,
  LIBRARY_REQUIRED_FIELDS,
  normalizeLibraryHeaderName,
  canonicalLibraryHeaderName,
  parseLibraryDate,
  insertLibraryRecords,
  clearDatasetCaches,
  prepareDatasetRecords,
  defaultDatasetMode,
  datasetTableName,
  transactionDateRange,
  checkDataset,
  loadDataset
};
