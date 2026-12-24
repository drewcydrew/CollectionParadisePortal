'use strict';

// Reads an LMS dataset file (csv, xlsx or xls) on the server and works out
// which of the four tables it belongs to.
//
// The browser upload pages do this parsing client-side; this is the same
// behaviour for files that never pass through a browser.

const path = require('path');
const XLSX = require('@e965/xlsx');
const {
  LIBRARY_REQUIRED_FIELDS,
  normalizeFieldName,
  excelSerialToIsoDate,
  canonicalLibraryHeaderName,
  prepareDatasetRecords,
  transactionDateRange
} = require('./dataset-uploads');

const SUPPORTED_EXTENSIONS = ['csv', 'xlsx', 'xls'];
const HEADER_SCAN_ROWS = 5;

// Words in a file name that point at a dataset. Provisional: to be confirmed
// against the names the LMS reports actually arrive with.
const FILENAME_PATTERNS = {
  library: /book[\s_.-]?data|library[\s_.-]?data|holdings|items?[\s_.-]?(data|export|report|list)/i,
  isbn: /isbn/i,
  subjects: /subject/i,
  transactions: /trans/i
};

// --- Reading -----------------------------------------------------------------

function fileExtension(filename) {
  return path.extname(String(filename || '')).replace(/^\./, '').toLowerCase();
}

function decodeText(buffer) {
  if (typeof buffer === 'string') {
    return buffer.replace(/^\uFEFF/, '');
  }
  if (buffer.length >= 2 && buffer[0] === 0xFF && buffer[1] === 0xFE) {
    return buffer.subarray(2).toString('utf16le');
  }
  if (buffer.length >= 3 && buffer[0] === 0xEF && buffer[1] === 0xBB && buffer[2] === 0xBF) {
    return buffer.subarray(3).toString('utf8');
  }
  return buffer.toString('utf8');
}

// Same quoting rules as the browser upload pages: a quote toggles quoted mode,
// a doubled quote inside quotes is a literal quote.
function parseCsvLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;
  let i = 0;

  while (i < line.length) {
    const char = line[i];

    if (char === '"') {
      if (!inQuotes) {
        inQuotes = true;
      } else if (line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = false;
      }
    } else if (char === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += char;
    }
    i += 1;
  }

  result.push(current.trim());
  return result;
}

function stripWrappingQuote(value) {
  return value.replace(/^['"]|['"]$/g, '').trim();
}

function parseCsvRows(text) {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');

  return lines
    .filter((line) => line.trim() !== '')
    .map((line) => {
      let values = parseCsvLine(line.trim());
      // Some exports wrap each whole line in one pair of quotes.
      if (values.length === 1 && values[0].includes(',')) {
        values = parseCsvLine(values[0]);
      }
      return values.map(stripWrappingQuote);
    });
}

function isBlankCell(value) {
  return value === null || value === undefined || String(value).trim() === '';
}

function readWorkbookRows(buffer) {
  // Dense storage and no formatted text or formulas: a large export otherwise
  // needs several times more memory to read.
  const workbook = XLSX.read(buffer, { type: 'buffer', dense: true, cellFormula: false, cellHTML: false, cellText: false });
  const worksheet = workbook.Sheets[workbook.SheetNames[0]];

  if (!worksheet || !worksheet['!ref']) {
    return { rows: [], worksheet: null, origin: { r: 0, c: 0 } };
  }

  // blankrows keeps each array index aligned with its physical sheet row,
  // which the merged-cell handling below depends on.
  const rows = XLSX.utils.sheet_to_json(worksheet, { header: 1, raw: true, defval: '', blankrows: true });
  const range = XLSX.utils.decode_range(worksheet['!ref']);
  return { rows, worksheet, origin: { r: range.s.r, c: range.s.c } };
}

// --- Header row --------------------------------------------------------------

function looksLikeHeaderRow(row) {
  return row.some((cell) => {
    const lower = String(cell === null || cell === undefined ? '' : cell).toLowerCase();
    return lower.includes('barcode') || lower.includes('isbn');
  });
}

// Reports sometimes carry title lines above the column headings; every dataset
// has a barcode or ISBN column, so the first such row is the header.
function findHeaderRowIndex(rows) {
  let scanned = 0;
  for (let i = 0; i < rows.length && scanned < HEADER_SCAN_ROWS; i += 1) {
    if (rows[i].every(isBlankCell)) continue;
    scanned += 1;
    if (looksLikeHeaderRow(rows[i])) return i;
  }
  const firstNonBlank = rows.findIndex((row) => !row.every(isBlankCell));
  return firstNonBlank === -1 ? 0 : firstNonBlank;
}

// --- Detection ---------------------------------------------------------------

function columnKinds(headers) {
  const names = headers.map(normalizeFieldName);
  const has = (test) => names.some(test);
  const hasBarcode = has((name) => name.includes('barcode'));

  // The item export and the transaction export each have a column no other
  // dataset carries, so either one settles the question outright.
  if (has((name) => name === 'item_library_code')) return ['library'];
  if (has((name) => name.includes('trans_stat'))) return ['transactions'];

  const kinds = [];
  if (has((name) => name.includes('isbn')) && (hasBarcode || has((name) => name.includes('flex')))) {
    kinds.push('isbn');
  }
  if (has((name) => name.includes('subject')) && hasBarcode) {
    kinds.push('subjects');
  }
  return kinds;
}

// Looser column check, used only when the file name has already named the dataset.
function columnsCouldBe(kind, headers) {
  const names = headers.map(normalizeFieldName);
  const has = (test) => names.some(test);
  const hasBarcode = has((name) => name.includes('barcode'));

  if (kind === 'transactions') {
    return hasBarcode && has((name) => name.includes('status')) && has((name) => name.includes('date'));
  }
  if (kind === 'isbn') {
    return has((name) => name.includes('isbn'));
  }
  return false;
}

function filenameKinds(filename) {
  const base = path.basename(String(filename || ''));
  return Object.keys(FILENAME_PATTERNS).filter((kind) => FILENAME_PATTERNS[kind].test(base));
}

/**
 * Decides which dataset a file is.
 *
 * Columns decide. The file name is a cross-check, a tie-break when the columns
 * fit more than one dataset, and a fallback when the columns use looser names.
 * A file whose name and columns point at different datasets is refused.
 *
 * Returns { kind, matchedBy, columnKinds, filenameKinds, reason }; kind is null
 * when the file is refused, with reason saying why.
 */
function detectDataset(headers, filename) {
  const byColumns = columnKinds(headers || []);
  const byFilename = filenameKinds(filename);
  const result = { kind: null, matchedBy: null, columnKinds: byColumns, filenameKinds: byFilename, reason: null };

  if (byColumns.length === 1) {
    const kind = byColumns[0];
    if (byFilename.length > 0 && !byFilename.includes(kind)) {
      result.reason = `The columns look like ${kind} data but the file name suggests ${byFilename.join(' or ')}.`;
      return result;
    }
    result.kind = kind;
    result.matchedBy = byFilename.includes(kind) ? 'columns+filename' : 'columns';
    return result;
  }

  if (byColumns.length > 1) {
    const narrowed = byColumns.filter((kind) => byFilename.includes(kind));
    if (narrowed.length === 1) {
      result.kind = narrowed[0];
      result.matchedBy = 'columns+filename';
      return result;
    }
    result.reason = `The columns fit more than one dataset (${byColumns.join(', ')}) and the file name does not settle it.`;
    return result;
  }

  if (byFilename.length === 1 && columnsCouldBe(byFilename[0], headers || [])) {
    result.kind = byFilename[0];
    result.matchedBy = 'filename';
    return result;
  }

  const found = (headers || []).filter((header) => String(header).trim() !== '');
  const shown = found.slice(0, 25).join(', ') + (found.length > 25 ? `, and ${found.length - 25} more` : '');
  result.reason = `The columns do not match any known dataset. Columns found: ${shown || 'none'}.`;
  return result;
}

// --- Records -----------------------------------------------------------------

// A value shown once in a vertically merged cell applies to every row of the
// merge. The LMS reports list an item's barcode and flex ID once, merged down
// beside each of its ISBNs (or subjects); a merged ISBN works the same way.
// Mirrors parseIsbnWorksheet in public/isbn.js.
function fillMergedCells(rows, worksheet, origin, headerIndex) {
  const merges = worksheet && worksheet['!merges'];
  if (!merges || merges.length === 0) return;

  const headerRow = origin.r + headerIndex;

  merges.forEach((merge) => {
    // Cells merged down one column, below the header.
    if (merge.s.c !== merge.e.c || merge.s.r <= headerRow || merge.e.r <= merge.s.r) return;

    const anchorCell = (worksheet['!data'][merge.s.r] || [])[merge.s.c];
    if (!anchorCell || anchorCell.t === 'e' || isBlankCell(anchorCell.v)) return;

    const column = merge.s.c - origin.c;
    for (let sheetRow = merge.s.r + 1; sheetRow <= merge.e.r; sheetRow += 1) {
      const row = rows[sheetRow - origin.r];
      if (!row || row.every(isBlankCell)) continue;
      if (!isBlankCell(row[column])) continue;
      row[column] = anchorCell.v;
    }
  });
}

function buildRecords(rows, headerIndex, headers, keyFor = (header) => header) {
  const records = [];
  const keys = headers.map(keyFor);
  let malformedRows = 0;

  for (let i = headerIndex + 1; i < rows.length; i += 1) {
    const row = rows[i];
    if (row.every(isBlankCell)) continue;

    // A row with more values than headings has shifted columns; skip it, as
    // the browser upload does.
    let lastValueIndex = row.length - 1;
    while (lastValueIndex >= 0 && isBlankCell(row[lastValueIndex])) lastValueIndex -= 1;
    if (lastValueIndex >= headers.length) {
      malformedRows += 1;
      continue;
    }

    const record = {};
    for (let index = 0; index < headers.length; index += 1) {
      if (headers[index] === '') continue;
      const value = row[index];
      record[keys[index]] = value === null || value === undefined ? '' : value;
    }
    records.push(record);
    rows[i] = null; // release the source row as we go
  }

  return { records, malformedRows };
}

function toLibraryDateValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return excelSerialToIsoDate(value);
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString().split('T')[0];
  }
  return value;
}

// Turns Excel date serials in library records into ISO dates, in place.
function convertLibraryDates(records) {
  for (const record of records) {
    record.Item_Created_Date = toLibraryDateValue(record.Item_Created_Date);
    record.Item_Last_Activity_Date = toLibraryDateValue(record.Item_Last_Activity_Date);
  }
  return records;
}

// --- Entry point -------------------------------------------------------------

/**
 * Reads a dataset file and reports what it is and whether it can be loaded.
 * Reads only: nothing is written anywhere.
 *
 * Returns:
 *   ok            true when the file can be passed to loadDataset()
 *   reason        why not, when ok is false
 *   kind          'library' | 'isbn' | 'subjects' | 'transactions' | null
 *   matchedBy     'columns' | 'columns+filename' | 'filename'
 *   format        'csv' | 'xlsx' | 'xls'
 *   headers       column headings as found in the file
 *   records       rows ready for loadDataset(pool, kind, records)
 *   totalRows     data rows in the file
 *   validRows     rows that will be loaded
 *   skippedRows   rows left out (blank key fields, unreadable dates, shifted columns)
 *   dateRange     { from, to } for transactions
 */
function inspectDatasetFile(buffer, filename) {
  const format = fileExtension(filename);
  const result = {
    ok: false,
    reason: null,
    filename: path.basename(String(filename || '')),
    format,
    kind: null,
    matchedBy: null,
    columnKinds: [],
    filenameKinds: [],
    headers: [],
    records: [],
    totalRows: 0,
    validRows: 0,
    skippedRows: 0,
    dateRange: null
  };

  if (!SUPPORTED_EXTENSIONS.includes(format)) {
    result.reason = `Unsupported file type "${format || 'none'}". Expected ${SUPPORTED_EXTENSIONS.join(', ')}.`;
    return result;
  }

  let rows;
  let worksheet = null;
  let origin = { r: 0, c: 0 };
  try {
    if (format === 'csv') {
      rows = parseCsvRows(decodeText(buffer));
    } else {
      ({ rows, worksheet, origin } = readWorkbookRows(buffer));
    }
  } catch (error) {
    result.reason = `The file could not be read: ${error.message}`;
    return result;
  }

  if (rows.length === 0) {
    result.reason = 'The file is empty.';
    return result;
  }

  const headerIndex = findHeaderRowIndex(rows);
  const headers = rows[headerIndex].map((cell) => String(cell === null || cell === undefined ? '' : cell).trim());
  result.headers = headers.filter((header) => header !== '');

  const detection = detectDataset(result.headers, filename);
  result.columnKinds = detection.columnKinds;
  result.filenameKinds = detection.filenameKinds;
  result.matchedBy = detection.matchedBy;
  if (!detection.kind) {
    result.reason = detection.reason;
    return result;
  }
  const kind = detection.kind;
  result.kind = kind;

  if ((kind === 'isbn' || kind === 'subjects') && worksheet) {
    fillMergedCells(rows, worksheet, origin, headerIndex);
  }

  // Library records are keyed by the exact column names the insert reads.
  const { records: rawRecords, malformedRows } = buildRecords(
    rows, headerIndex, headers, kind === 'library' ? canonicalLibraryHeaderName : undefined
  );
  result.totalRows = rawRecords.length + malformedRows;

  if (kind === 'library') {
    const canonicalHeaders = result.headers.map(canonicalLibraryHeaderName);
    const missing = LIBRARY_REQUIRED_FIELDS.filter((field) => !canonicalHeaders.includes(field));
    if (missing.length > 0) {
      result.reason = `The file is missing required columns: ${missing.join(', ')}.`;
      return result;
    }
  }

  const prepared = prepareDatasetRecords(kind, kind === 'library' ? convertLibraryDates(rawRecords) : rawRecords);
  result.records = prepared.rows;
  result.validRows = prepared.rows.length;
  result.skippedRows = prepared.skipped + malformedRows;

  if (result.validRows === 0) {
    result.reason = `No valid ${kind} rows found in the file.`;
    return result;
  }

  if (kind === 'transactions') {
    result.dateRange = transactionDateRange(prepared.rows);
  }

  result.ok = true;
  return result;
}

module.exports = {
  SUPPORTED_EXTENSIONS,
  FILENAME_PATTERNS,
  parseCsvRows,
  detectDataset,
  inspectDatasetFile
};
