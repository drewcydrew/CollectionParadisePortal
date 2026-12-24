const assert = require('node:assert/strict');
const test = require('node:test');
const XLSX = require('@e965/xlsx');
const { detectDataset, inspectDatasetFile } = require('../lib/dataset-file-parser');

const LIBRARY_HEADERS = [
  'Item_Library_Code', 'Item_Barcode', 'Item_Call_Number', 'Item_Collection', 'Item_Type', 'Item_Status',
  'Catalog_Title', 'Catalog_Author', 'Item_Category1', 'Item_Category2', 'Item_Category3', 'Item_Category4',
  'Item_Category5', 'Item_Created_Date', 'Item_Last_Activity_Date', 'Item_Legacy_Total_Charges', 'Item_Price'
];

function csv(lines) {
  return Buffer.from(lines.join('\r\n'), 'utf8');
}

function workbook(rows, { merges = [], origin = 'A1', bookType = 'xlsx' } = {}) {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([]);
  XLSX.utils.sheet_add_aoa(sheet, rows, { origin });
  sheet['!merges'] = merges.map((range) => XLSX.utils.decode_range(range));
  XLSX.utils.book_append_sheet(book, sheet, 'Data');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['ISBN', 'Barcode'], ['later', 'later']]), 'Later');
  return XLSX.write(book, { type: 'buffer', bookType });
}

test('each dataset is recognised from its columns alone', () => {
  assert.equal(detectDataset(LIBRARY_HEADERS, 'export.csv').kind, 'library');
  assert.equal(detectDataset(['Bib_Marc_ISBN', 'Item_Barcode', 'Catalog_Flex_Id'], 'export.csv').kind, 'isbn');
  assert.equal(detectDataset(['item_barcode', 'subject'], 'export.csv').kind, 'subjects');
  assert.equal(
    detectDataset(['item_barcode', 'trans_stat_desc', 'trans_stat_date', 'trans_stat_station_library'], 'export.csv').kind,
    'transactions'
  );
});

test('library columns are not mistaken for transactions despite status and date columns', () => {
  const detection = detectDataset(LIBRARY_HEADERS, 'transactions.csv');
  assert.deepEqual(detection.columnKinds, ['library']);
  assert.equal(detection.kind, null);
  assert.match(detection.reason, /file name suggests transactions/);
});

test('a file name that agrees is recorded, one that disagrees refuses the file', () => {
  const headers = ['Bib_Marc_ISBN', 'Item_Barcode', 'Catalog_Flex_Id'];
  assert.equal(detectDataset(headers, 'weekly_isbn.xlsx').matchedBy, 'columns+filename');
  assert.equal(detectDataset(headers, 'report-2026-12-01.xlsx').matchedBy, 'columns');
  assert.equal(detectDataset(headers, 'subjects.xlsx').kind, null);
});

test('columns that fit two datasets need the file name to decide', () => {
  const headers = ['Item_Barcode', 'ISBN', 'Subject'];
  assert.equal(detectDataset(headers, 'export.csv').kind, null);
  assert.equal(detectDataset(headers, 'subjects_weekly.csv').kind, 'subjects');
  assert.equal(detectDataset(headers, 'isbn_weekly.csv').kind, 'isbn');
});

test('loosely named transaction columns are accepted only when the file name says transactions', () => {
  const headers = ['Barcode', 'Status', 'Date', 'Location'];
  assert.equal(detectDataset(headers, 'export.csv').kind, null);
  const detection = detectDataset(headers, 'Transactions November.csv');
  assert.equal(detection.kind, 'transactions');
  assert.equal(detection.matchedBy, 'filename');
});

test('unknown columns and unsupported file types are refused', () => {
  assert.equal(detectDataset(['Name', 'Email'], 'isbn.csv').kind, null);
  const report = inspectDatasetFile(Buffer.from('anything'), 'isbn.pdf');
  assert.equal(report.ok, false);
  assert.match(report.reason, /Unsupported file type/);
});

test('library csv: title lines above the header, quoted commas and day-first dates', () => {
  const report = inspectDatasetFile(csv([
    'Collection report',
    'Generated 01/12/2026',
    LIBRARY_HEADERS.join(','),
    'CEN,30001,F SMI,AF,BOOK,Available,"Dogs, cats and birds","Smith, Jo",A,B,C,D,E,24/06/2024,01/11/2026,12,29.99',
    'CEN,30002,F JON,AF,BOOK,On Loan,Short row,Jones'
  ]), 'bookdata.csv');

  assert.equal(report.ok, true);
  assert.equal(report.kind, 'library');
  assert.equal(report.validRows, 2);
  assert.equal(report.records[0].Catalog_Title, 'Dogs, cats and birds');
  assert.equal(report.records[0].Catalog_Author, 'Smith, Jo');
  assert.equal(report.records[0].Item_Created_Date, '24/06/2024');
  assert.equal(report.records[1].Item_Price, '');
});

test('library file missing required columns is refused with the missing names', () => {
  const headers = LIBRARY_HEADERS.filter((header) => header !== 'Item_Status' && header !== 'Item_Category5');
  const report = inspectDatasetFile(csv([headers.join(','), headers.map(() => 'x').join(',')]), 'bookdata.csv');
  assert.equal(report.ok, false);
  assert.equal(report.kind, 'library');
  assert.match(report.reason, /Item_Status, Item_Category5/);
});

test('library xlsx: header case is normalised and Excel date serials become ISO dates', () => {
  const headers = LIBRARY_HEADERS.map((header) => header.toUpperCase());
  const row = ['CEN', 30001, 'F SMI', 'AF', 'BOOK', 'Available', 'Title', 'Author', 'A', 'B', 'C', 'D', 'E', 45467, '01/11/2026', 12, 29.99];
  const report = inspectDatasetFile(workbook([headers, row]), 'items.xlsx');

  assert.equal(report.ok, true);
  assert.equal(report.records[0].Item_Barcode, 30001);
  assert.equal(report.records[0].Item_Created_Date, '2024-06-24');
  assert.equal(report.records[0].Item_Last_Activity_Date, '01/11/2026');
});

test('isbn csv and xlsx give the same rows', () => {
  const rows = [['ISBN', 'Barcode'], ['9780007441556', 'first'], ['', 'second']];
  const fromCsv = inspectDatasetFile(csv(rows.map((row) => row.join(','))), 'isbn.csv');
  const fromXlsx = inspectDatasetFile(workbook(rows), 'isbn.xlsx');

  assert.equal(fromCsv.ok, true);
  assert.deepEqual(fromXlsx.records, fromCsv.records);
  assert.deepEqual(fromCsv.records, [
    { item_barcode: 'first', bib_marc_isbn: '9780007441556', catalog_flex_id: '' },
    { item_barcode: 'second', bib_marc_isbn: '', catalog_flex_id: '' }
  ]);
});

for (const bookType of ['xlsx', 'xls']) {
  test(`${bookType}: a value merged down a column applies to every row of the merge and no further`, () => {
    const report = inspectDatasetFile(workbook([
      ['Bib_Marc_ISBN', 'Item_Barcode', 'Catalog_Flex_Id'],
      ['978-0-00-744155-6', 'b1'],
      [null, 'b2'],
      [null, 'b3'],
      ['standalone', 'b4'],
      [null, 'unmerged-blank'],
      ['other', 'b6', 'flex'],
      [null, 'b7']
    ], { merges: ['A2:A4', 'C7:C8'], bookType }), `isbn.${bookType}`);

    assert.equal(report.ok, true);
    assert.deepEqual(report.records.map((row) => [row.item_barcode, row.bib_marc_isbn, row.catalog_flex_id]), [
      ['b1', '978-0-00-744155-6', ''],
      ['b2', '978-0-00-744155-6', ''],
      ['b3', '978-0-00-744155-6', ''],
      ['b4', 'standalone', ''],
      ['unmerged-blank', '', ''],
      ['b6', 'other', 'flex'],
      ['b7', '', 'flex']
    ]);
  });
}

test('merged ISBNs are filled on a sheet that does not start at A1', () => {
  const report = inspectDatasetFile(workbook([
    ['Barcode', 'ISBN', 'Other'],
    ['first', 'horizontal', 'detail'],
    [null, null, 'detail'],
    ['third', 'vertical'],
    ['fourth']
  ], { origin: 'B2', merges: ['C2:D2', 'B3:B4', 'C3:D4', 'C5:C6'] }), 'isbn.xlsx');

  assert.deepEqual(report.records.map((row) => [row.item_barcode, row.bib_marc_isbn]), [
    ['first', 'horizontal'],
    ['first', ''],
    ['third', 'vertical'],
    ['fourth', 'vertical']
  ]);
  assert.equal(report.skippedRows, 0);
});

test('subjects file: blank rows are dropped and blanks become UNKNOWN', () => {
  const report = inspectDatasetFile(csv([
    'item_barcode,subject',
    '30001,Dogs -- Fiction',
    ',',
    '30002,'
  ]), 'subjects.csv');

  assert.equal(report.ok, true);
  assert.equal(report.kind, 'subjects');
  assert.deepEqual(report.records, [
    { item_barcode: '30001', subject: 'Dogs -- Fiction' },
    { item_barcode: '30002', subject: 'UNKNOWN' }
  ]);
  assert.equal(report.totalRows, 2);
  assert.equal(report.skippedRows, 0);
});

test('transactions: dates are normalised, bad rows skipped and the date range reported', () => {
  const report = inspectDatasetFile(workbook([
    ['item_barcode', 'trans_stat_desc', 'trans_stat_date', 'trans_stat_station_library'],
    [30001, 'Check Out', 45962, 'CEN'],
    [30002, 'Check In', '30/11/2025', ''],
    [30003, 'Check Out', 'not a date', 'CEN'],
    ['', 'Check Out', '2025-11-05', 'CEN']
  ]), 'transactions_2025_11.xlsx');

  assert.equal(report.ok, true);
  assert.equal(report.kind, 'transactions');
  assert.deepEqual(report.records, [
    { item_barcode: '30001', trans_stat_desc: 'Check Out', trans_stat_date: '2025-11-01', trans_stat_station_library: 'CEN' },
    { item_barcode: '30002', trans_stat_desc: 'Check In', trans_stat_date: '2025-11-30', trans_stat_station_library: null }
  ]);
  assert.equal(report.totalRows, 4);
  assert.equal(report.skippedRows, 2);
  assert.deepEqual(report.dateRange, { from: '2025-11-01', to: '2025-11-30' });
});

test('a UTF-8 byte order mark and whole-line quoting do not hide the header', () => {
  const body = ['"item_barcode,subject"', '"30001,History"'].join('\n');
  const report = inspectDatasetFile(Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(body)]), 'export.csv');
  assert.equal(report.kind, 'subjects');
  assert.deepEqual(report.records, [{ item_barcode: '30001', subject: 'History' }]);
});

test('a file with headings and no usable rows is refused', () => {
  const report = inspectDatasetFile(csv(['item_barcode,subject', ',']), 'subjects.csv');
  assert.equal(report.ok, false);
  assert.match(report.reason, /No valid subjects rows/);
});

test('an item barcode and flex ID merged down beside several ISBNs reach every row', () => {
  // The layout the LMS report uses: one item, its barcode and flex ID shown once.
  const report = inspectDatasetFile(workbook([
    ['Item_Barcode', 'Catalog_Flex_Id', 'Bib_Marc_ISBN'],
    ['1054603-186001', 'i9781405089456', '9780230706477 (paperback)'],
    [null, null, '9780330532518'],
    [null, null, '9781405089456 (hardback)'],
    ['108695-82001', 'i9781876485078', '9781876485283'],
    ['11003401', 'i9780522841855', '9780522841855'],
    [null, null, '9780522842197']
  ], { merges: ['A2:A4', 'B2:B4', 'A6:A7', 'B6:B7'] }), 'item report - isbns.xlsx');

  assert.equal(report.kind, 'isbn');
  assert.deepEqual(report.records.map((row) => [row.item_barcode, row.catalog_flex_id, row.bib_marc_isbn]), [
    ['1054603-186001', 'i9781405089456', '9780230706477 (paperback)'],
    ['1054603-186001', 'i9781405089456', '9780330532518'],
    ['1054603-186001', 'i9781405089456', '9781405089456 (hardback)'],
    ['108695-82001', 'i9781876485078', '9781876485283'],
    ['11003401', 'i9780522841855', '9780522841855'],
    ['11003401', 'i9780522841855', '9780522842197']
  ]);
});

test('a barcode merged down beside several subjects reaches every row', () => {
  const report = inspectDatasetFile(workbook([
    ['Item_Barcode', 'Subject'],
    ['30001', 'Dogs -- Fiction'],
    [null, 'Friendship -- Fiction'],
    ['30002', 'Cooking']
  ], { merges: ['A2:A3'] }), 'item report - subjects.xlsx');

  assert.equal(report.kind, 'subjects');
  assert.deepEqual(report.records.map((row) => [row.item_barcode, row.subject]), [
    ['30001', 'Dogs -- Fiction'], ['30001', 'Friendship -- Fiction'], ['30002', 'Cooking']
  ]);
});
