const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

function createDownloadContext() {
  const elements = new Map();
  const createdUrls = [];
  const revokedUrls = [];
  const downloadLinks = [];
  let downloadedBlob = null;
  const document = {
    addEventListener() {},
    getElementById(id) {
      if (!elements.has(id)) {
        elements.set(id, { textContent: '', checked: false, value: '1' });
      }
      return elements.get(id);
    },
    createElement(tagName) {
      const element = {
        tagName,
        click() {
          downloadLinks.push({ href: this.href, download: this.download });
        }
      };
      return element;
    }
  };
  const context = vm.createContext({
    Blob,
    Date,
    URL: {
      createObjectURL(blob) {
        downloadedBlob = blob;
        createdUrls.push('blob:author-books');
        return 'blob:author-books';
      },
      revokeObjectURL(url) {
        revokedUrls.push(url);
      }
    },
    document,
    console: { error() {} }
  });
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'author-books.js'), 'utf8');
  vm.runInContext(source, context);

  return {
    context,
    document,
    createdUrls,
    revokedUrls,
    downloadLinks,
    get downloadedBlob() {
      return downloadedBlob;
    }
  };
}

test('author books CSV exports all displayed columns and every loaded book with escaped values', async () => {
  const page = createDownloadContext();
  page.context.testAuthor = 'King, Stephen';
  page.context.testLibrary = 'Central Branch';
  page.context.testBooks = [
    {
      catalog_title: 'A "Quoted", Title',
      item_barcode: '123',
      item_library_code: 'Central',
      item_collection: 'Fiction',
      item_status: 'AVAILABLE',
      item_price: '12.5',
      item_created_date: '2020-01-02T00:00:00.000Z',
      recent_checkout_count: 3,
      item_legacy_total_charges: 9,
      time_frame: 2,
      average_annual_turnover: '4.25'
    },
    {
      catalog_title: 'Second line\nTitle',
      item_barcode: '456',
      item_library_code: 'West',
      item_collection: 'Mystery',
      item_status: null,
      item_price: 0,
      item_created_date: null,
      recent_checkout_count: 0,
      item_legacy_total_charges: 0,
      time_frame: 0,
      average_annual_turnover: 0
    }
  ];
  vm.runInContext(
    'currentAuthorBooksAuthor = testAuthor; currentAuthorBookFilters = { libraries: [testLibrary], collections: ["Fiction", "Mystery"] }; currentAuthorBooks = testBooks;',
    page.context
  );

  page.context.downloadAuthorBooksCsv();

  assert.equal(page.document.getElementById('booksCsvDownloadStatus').textContent, 'Downloaded 2 books.');
  const csv = (await page.downloadedBlob.text()).replace(/^\uFEFF/, '');
  assert.ok(csv.startsWith(
    'Title,Barcode,Library,Collection,Status,Price,Created Date,Checkouts in Last 1 Year,Total Charges,Time Frame,Annual Turnover\r\n'
  ));
  assert.match(csv, /"A ""Quoted"", Title",123,Central,Fiction,AVAILABLE,\$12\.50,02\/01\/2020,3,9,/);
  assert.match(csv, /"Second line\nTitle",456,West,Mystery,N\/A,\$0\.00,N\/A,0,0,Today,0 charges\/year/);
  assert.equal(page.downloadLinks.length, 1);
  assert.match(page.downloadLinks[0].download, /^author-books_King-Stephen_libraries-Central-Branch_collections-Fiction-plus1_\d{4}-\d{2}-\d{2}\.csv$/);
  assert.equal(page.document.getElementById('booksCsvDownloadStatus').textContent, 'Downloaded 2 books.');
  assert.deepEqual(page.createdUrls, ['blob:author-books']);
  assert.deepEqual(page.revokedUrls, ['blob:author-books']);
});

test('author-books page exposes the age filter and keeps the Created Date column', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'author-books.html'), 'utf8');
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'author-books.js'), 'utf8');

  assert.match(html, /<input id="ignoreNewerTitles" type="checkbox">\s*Ignore titles less than a year old/);
  assert.match(html, /id="checkoutHistoryYears" type="number" min="1" step="1" value="1"/);
  assert.match(html, /<th>Created Date<\/th>/);
  assert.match(html, /<th>Checkouts in Period<\/th>/);
  assert.match(source, /params\.set\('checkoutYears', String\(checkoutHistoryYears\)\)/);
});

test('author-books table renders recent checkout counts for the selected period', () => {
  const elements = new Map();
  const resultsBody = {
    rows: [],
    insertRow() {
      const row = {
        cells: [],
        insertCell() {
          const cell = { textContent: '', innerHTML: '' };
          this.cells.push(cell);
          return cell;
        }
      };
      this.rows.push(row);
      return row;
    }
  };
  elements.set('booksResultsBody', resultsBody);
  elements.set('ignoreNewerTitles', { checked: true });
  elements.set('checkoutHistoryYears', { value: '3' });

  const context = vm.createContext({
    document: {
      addEventListener() {},
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, { textContent: '', disabled: false });
        return elements.get(id);
      }
    },
    console
  });
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, '..', 'public', 'author-books.js'), 'utf8'),
    context
  );
  context.displayAuthorBooks({
    author: 'Test Author',
    books: [{
      catalog_title: 'A Title',
      item_barcode: '123',
      item_created_date: '2020-01-02',
      recent_checkout_count: 7
    }]
  });

  assert.equal(resultsBody.rows[0].cells[7].textContent, '7');
  assert.match(elements.get('booksResultsInfo').textContent, /last 3 years/);
  assert.match(elements.get('booksResultsInfo').textContent, /excluding titles less than a year old/);
});

test('author book filter selections support Ctrl/Meta multi-select and send both filters together', async () => {
  const urls = [];
  const elements = new Map();
  const context = vm.createContext({
    URLSearchParams,
    document: {
      addEventListener() {},
      getElementById(id) {
        if (!elements.has(id)) {
          elements.set(id, { textContent: '', disabled: false, checked: false, value: '1', replaceChildren() {} });
        }
        return elements.get(id);
      },
      querySelectorAll() {
        return [];
      }
    },
    fetch: async url => {
      urls.push(url);
      return {
        ok: false,
        status: 500,
        json: async () => ({ error: 'Expected test request' })
      };
    },
    console: { log() {}, error() {} }
  });
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'author-books.js'), 'utf8');
  vm.runInContext(source, context);
  vm.runInContext('currentAuthorBooksAuthor = "Test Author";', context);

  assert.deepEqual(
    JSON.parse(vm.runInContext('JSON.stringify(currentAuthorBookFilters)', context)),
    { libraries: ['all'], collections: ['all'] }
  );
  await context.loadAuthorBooks('Test Author');
  assert.equal(urls[0], '/libraryData/author-books/Test%20Author?checkoutYears=1');

  elements.get('ignoreNewerTitles').checked = true;
  await context.loadAuthorBooks('Test Author');
  assert.equal(urls[1], '/libraryData/author-books/Test%20Author?ignoreNewerTitles=true&checkoutYears=1');

  const click = (attribute, value, multiSelect = true) => context.handleAuthorBookFilterClick({
    target: {
      closest() {
        return { getAttribute: () => value };
      }
    },
    ctrlKey: multiSelect,
    metaKey: false
  }, attribute === 'library' ? 'libraries' : 'collections', attribute);

  click('library', 'LIB1');
  click('library', 'LIB2');
  click('collection', 'COL1');
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(
    JSON.parse(vm.runInContext('JSON.stringify(currentAuthorBookFilters)', context)),
    { libraries: ['LIB1', 'LIB2'], collections: ['COL1'] }
  );
  assert.match(urls[4], /libraries=LIB1%2CLIB2&collections=COL1&ignoreNewerTitles=true&checkoutYears=1$/);

  click('library', 'LIB3', false);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(
    JSON.parse(vm.runInContext('JSON.stringify(currentAuthorBookFilters)', context)),
    { libraries: ['LIB3'], collections: ['COL1'] }
  );
  assert.match(urls[5], /libraries=LIB3&collections=COL1&ignoreNewerTitles=true&checkoutYears=1$/);
});

test('author books CSV does not download an empty result set', () => {
  const page = createDownloadContext();

  page.context.downloadAuthorBooksCsv();

  assert.equal(page.downloadLinks.length, 0);
  assert.equal(page.document.getElementById('booksCsvDownloadStatus').textContent, 'No books are available to download.');
  assert.equal(page.createdUrls.length, 0);
});
