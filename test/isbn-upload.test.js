const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const XLSX = require('@e965/xlsx');

const context = vm.createContext({
  XLSX,
  document: { addEventListener() {} },
  FileReader: class {
    readAsText(file) {
      this.onload({ target: { result: file.contents } });
    }

    readAsArrayBuffer(file) {
      this.onload({ target: { result: file.contents } });
    }
  }
});
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'isbn.js'), 'utf8'), context);

const plain = value => JSON.parse(JSON.stringify(value));

function workbookFile(rows, merges, bookType) {
  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.aoa_to_sheet(rows);
  worksheet['!merges'] = merges.map(range => XLSX.utils.decode_range(range));
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Data');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['ISBN', 'Barcode'], ['later-sheet', 'later-barcode']
  ]), 'Later');
  return {
    name: `upload.${bookType}`,
    contents: XLSX.write(workbook, { type: 'array', bookType })
  };
}

for (const bookType of ['xlsx', 'xls']) {
  test(`${bookType} upload fills merged ISBNs only inside each range`, async () => {
    const rows = [
      ['Bib_Marc_ISBN', 'Item_Barcode', 'Catalog_Flex_Id'],
      ...Array.from({ length: 8 }, (_, i) => [i === 0 ? '978-0-00-744155-6' : null, `barcode-${i + 1}`]),
      ['standalone', 'barcode-9'],
      ['next-isbn', 'barcode-10'],
      [null, 'barcode-11'],
      [null, 'barcode-12'],
      [null, 'unmerged-blank'],
      [null, 'empty-anchor'],
      [null, 'empty-anchor-next'],
      ['other-isbn', 'other-barcode', 'flex'],
      [null, 'other-barcode-2']
    ];
    const file = workbookFile(rows, ['A2:A9', 'A11:A13', 'A15:A16', 'C17:C18'], bookType);
    const parsed = await context.parseIsbnFile(file);
    const normalized = plain(context.normalizeIsbnRecords(parsed).normalizedRecords);

    assert.deepEqual(normalized.slice(0, 8).map(row => [row.item_barcode, row.bib_marc_isbn]),
      Array.from({ length: 8 }, (_, i) => [`barcode-${i + 1}`, '978-0-00-744155-6']));
    assert.deepEqual(normalized.slice(8).map(row => [row.item_barcode, row.bib_marc_isbn, row.catalog_flex_id]), [
      ['barcode-9', 'standalone', ''],
      ['barcode-10', 'next-isbn', ''],
      ['barcode-11', 'next-isbn', ''],
      ['barcode-12', 'next-isbn', ''],
      ['unmerged-blank', '', ''],
      ['empty-anchor', '', ''],
      ['empty-anchor-next', '', ''],
      ['other-barcode', 'other-isbn', 'flex'],
      ['other-barcode-2', '', 'flex']
    ]);
  });
}

test('merge expansion respects physical row positions and preserves existing values', () => {
  const worksheet = XLSX.utils.aoa_to_sheet([
    ['Barcode', ' ISBN '],
    ['first', 'original'],
    [],
    ['second'],
    ['third', 'existing'],
    ['outside']
  ]);
  worksheet['!merges'] = [XLSX.utils.decode_range('B2:B5')];
  const normalized = plain(context.normalizeIsbnRecords(context.parseIsbnWorksheet(worksheet)).normalizedRecords);
  assert.deepEqual(normalized.map(row => [row.item_barcode, row.bib_marc_isbn]), [
    ['first', 'original'],
    ['second', 'original'],
    ['third', 'existing'],
    ['outside', '']
  ]);
});

test('only merges down a single column are expanded on an offset worksheet', () => {
  const worksheet = XLSX.utils.aoa_to_sheet([]);
  XLSX.utils.sheet_add_aoa(worksheet, [
    ['Barcode', 'ISBN', 'Other'],
    ['first', 'horizontal', 'detail'],
    [null, null, 'detail'],
    ['third', 'vertical'],
    ['fourth']
  ], { origin: 'B2' });
  worksheet['!ref'] = 'B2:D6';
  worksheet['!merges'] = ['C2:D2', 'B3:B4', 'C3:D4', 'C5:C6']
    .map(range => XLSX.utils.decode_range(range));
  const parsed = context.parseIsbnWorksheet(worksheet);
  assert.equal(parsed[1].Barcode, 'first');
  assert.equal(parsed[1].ISBN, undefined);
  const normalized = plain(context.normalizeIsbnRecords(parsed).normalizedRecords);
  assert.deepEqual(normalized.map(row => [row.item_barcode, row.bib_marc_isbn]), [
    ['first', 'horizontal'],
    ['first', ''],
    ['third', 'vertical'],
    ['fourth', 'vertical']
  ]);
});

test('unmerged Excel and CSV uploads leave blank ISBNs unchanged', async () => {
  const rows = [['ISBN', 'Barcode'], ['one', 'first'], [null, 'second']];
  const excel = await context.parseIsbnFile(workbookFile(rows, [], 'xlsx'));
  const csv = await context.parseIsbnFile({ name: 'upload.csv', contents: 'ISBN,Barcode\none,first\n,second\n' });
  const normalize = records => plain(context.normalizeIsbnRecords(records).normalizedRecords);
  assert.deepEqual(normalize(excel), normalize(csv));
  assert.deepEqual(normalize(excel).map(row => row.bib_marc_isbn), ['one', '']);
});

test('an item barcode and flex ID merged down beside several ISBNs reach every row', () => {
  const worksheet = XLSX.utils.aoa_to_sheet([
    ['Item_Barcode', 'Catalog_Flex_Id', 'Bib_Marc_ISBN'],
    ['1054603-186001', 'i9781405089456', '9780230706477 (paperback)'],
    [null, null, '9780330532518'],
    [null, null, '9781405089456 (hardback)'],
    ['11003401', 'i9780522841855', '9780522841855'],
    [null, null, '9780522842197']
  ]);
  worksheet['!merges'] = ['A2:A4', 'B2:B4', 'A5:A6', 'B5:B6'].map(range => XLSX.utils.decode_range(range));
  const normalized = plain(context.normalizeIsbnRecords(context.parseIsbnWorksheet(worksheet)).normalizedRecords);
  assert.deepEqual(normalized.map(row => [row.item_barcode, row.catalog_flex_id, row.bib_marc_isbn]), [
    ['1054603-186001', 'i9781405089456', '9780230706477 (paperback)'],
    ['1054603-186001', 'i9781405089456', '9780330532518'],
    ['1054603-186001', 'i9781405089456', '9781405089456 (hardback)'],
    ['11003401', 'i9780522841855', '9780522841855'],
    ['11003401', 'i9780522841855', '9780522842197']
  ]);
});
