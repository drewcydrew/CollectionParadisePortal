const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const XLSX = require('@e965/xlsx');

const normalizationSource = fs.readFileSync(
  path.join(__dirname, '..', 'public', 'top-authors-normalization.js'),
  'utf8'
);
const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'top-authors.js'), 'utf8');
const standingOrdersSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'standing-orders.js'), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const tiers = [{ min: 4, copies: 1 }, { min: 7, copies: 2 }, { min: 10, copies: 3 }];
const baseRules = [
  { min: 2, copies: 1 },
  { min: 3, copies: 2 },
  { min: 6, copies: 3 },
  { min: 7, copies: 4 },
  { min: 8, copies: 5 }
];
const context = vm.createContext({
  document: { addEventListener() {}, getElementById() { return null; } },
  URLSearchParams,
  TextDecoder,
  Uint8Array,
  XLSX,
  console
});
context.window = context;
context.FileReader = class {
  readAsText(file) {
    this.result = file.contents;
    this.onload();
  }
  readAsArrayBuffer(file) {
    this.result = file.contents;
    this.onload();
  }
};
vm.runInContext(normalizationSource, context);
vm.runInContext(standingOrdersSource, context);
vm.runInContext(source, context);
const initialAverageCheckoutBasis = vm.runInContext('averageCheckoutBasis', context);
const initialCheckoutYears = vm.runInContext('currentAuthorSort.checkoutYears', context);
vm.runInContext("averageCheckoutBasis = 'total';", context);

test('Top Authors initial checkout settings match shared recommendation defaults', () => {
  const defaults = plain(context.StandingOrders.DEFAULT_RECOMMENDATION_INPUTS);
  assert.equal(initialAverageCheckoutBasis, defaults.averageCheckoutBasis);
  assert.equal(initialCheckoutYears, defaults.checkoutYears);
  assert.equal(defaults.onlyItemsAddedWithinWindow, false);
  assert.equal(defaults.ignoreNewerTitles, false);
});

test('standing-orders CSV parser locates an author header in any column and ignores unrelated fields', () => {
  const names = context.parseStandingOrdersCsv(
    '\uFEFFLibrary,Author Name,Status,Copies\r\nCentral,"King, Stephen",Active,1\r\nWest,"king, stephen",Closed,1\r\nEast,Ursula Le Guin,Active,1\r\n'
  );

  assert.deepEqual(plain(names), [
    { name: 'King, Stephen', copies: 2 },
    { name: 'Ursula Le Guin', copies: 1 }
  ]);
});

test('standing-orders CSV parser preserves one-author-per-row files without a header', () => {
  assert.deepEqual(
    plain(context.parseStandingOrdersCsv('Jane Austen\r\nUrsula Le Guin\r\n')),
    [{ name: 'Jane Austen', copies: 1 }, { name: 'Ursula Le Guin', copies: 1 }]
  );
});

test('standing-orders CSV parser reads copies from plain or prefixed headers and skips 0 copies', () => {
  assert.deepEqual(
    plain(context.parseStandingOrdersCsv('Author,Copies\r\nA One,3\r\nB Two,0\r\nC Three,\r\nA one,2\r\n')),
    [{ name: 'A One', copies: 5 }, { name: 'C Three', copies: 1 }]
  );
  assert.deepEqual(
    plain(context.parseStandingOrdersCsv('Author,26/26 copies\r\nA One,2/4\r\nB Two,0/3\r\n')),
    [{ name: 'A One', copies: 2 }]
  );
  assert.throws(
    () => context.parseStandingOrdersCsv('Author,Copies\r\nA One,lots\r\n'),
    /Unrecognized copies value/
  );
  assert.throws(
    () => context.parseStandingOrdersCsv('Author,Copies\r\nA One,0\r\n'),
    /0 copies/
  );
});

test('standing-orders CSV parser rejects missing author columns, malformed quotes, and empty author values', () => {
  assert.throws(
    () => context.parseStandingOrdersCsv('Library,Status\nCentral,Active'),
    /No supported author column/
  );
  assert.throws(
    () => context.parseStandingOrdersCsv('"Jane Austen'),
    /unterminated quoted/
  );
  assert.throws(
    () => context.parseStandingOrdersCsv('Author\n'),
    /No author names/
  );
});

test('XLSX parser selects the first worksheet with a supported author column', () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Export metadata', 'Created today'],
    ['Library', 'Branch']
  ]), 'Metadata');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Standing orders export'],
    ['ID', '  AUTHOR  ', 'Status'],
    [1, 'King, Stephen', 'Active'],
    [2, 'king, stephen', 'Inactive'],
    [3, 'Ursula Le Guin', 'Active']
  ]), 'Standing Orders');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Author', 'ID'],
    ['Later Sheet Author', 4]
  ]), 'Later');

  const data = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' });
  assert.deepEqual(
    plain(context.parseStandingOrdersXlsx(data)),
    [{ name: 'King, Stephen', copies: 2 }, { name: 'Ursula Le Guin', copies: 1 }]
  );
});

test('XLSX parser rejects workbooks without an author header or author values', () => {
  const noHeader = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(noHeader, XLSX.utils.aoa_to_sheet([
    ['Library', 'Status'],
    ['Central', 'Active']
  ]), 'Sheet1');
  assert.throws(
    () => context.parseStandingOrdersXlsx(XLSX.write(noHeader, { type: 'array', bookType: 'xlsx' })),
    /No worksheet contains a supported author column/
  );

  const noAuthors = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(noAuthors, XLSX.utils.aoa_to_sheet([['ID', 'catalog_author'], [1, '']]), 'Sheet1');
  assert.throws(
    () => context.parseStandingOrdersXlsx(XLSX.write(noAuthors, { type: 'array', bookType: 'xlsx' })),
    /No author names were found/
  );
  assert.throws(
    () => context.parseStandingOrdersXlsx(new Uint8Array([1, 2, 3])),
    /No worksheet contains a supported author column/
  );
});

test('upload file parser dispatches CSV and XLSX locally and rejects unsupported formats', async () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['ID', 'catalog_author'],
    [1, 'Jane Austen']
  ]), 'Sheet1');
  const workbookData = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' });

  assert.deepEqual(
    plain(await context.parseStandingOrdersFile({
      name: 'authors.csv',
      type: 'text/csv',
      contents: 'Branch,Author\nCentral,Jane Austen'
    })),
    [{ name: 'Jane Austen', copies: 1 }]
  );
  assert.deepEqual(
    plain(await context.parseStandingOrdersFile({
      name: 'authors.xlsx',
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      contents: workbookData
    })),
    [{ name: 'Jane Austen', copies: 1 }]
  );
  await assert.rejects(
    context.parseStandingOrdersFile({ name: 'authors.xls', type: 'application/vnd.ms-excel' }),
    /Choose a CSV or \.xlsx file/
  );
});

test('unified quantity editor loads five shared tiers and preserves legacy threshold payloads', async () => {
  const elements = {
    standingOrdersThresholdStatus: {
      textContent: '',
      classList: { toggle(name, enabled) { this.error = name === 'is-error' && enabled; } }
    }
  };
  const timers = new Map();
  let nextTimerId = 1;
  const requests = [];
  const savedValues = new Map();
  const storage = {
    getItem(key) { return savedValues.get(key) || null; },
    setItem(key, value) { savedValues.set(key, value); }
  };
  const editorContext = vm.createContext({
    document: {
      addEventListener() {},
      getElementById(id) { return elements[id] || null; }
    },
    URLSearchParams,
    TextDecoder,
    Uint8Array,
    console,
    setTimeout(callback, delay) {
      const id = nextTimerId++;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    fetch: async (url, options) => {
      requests.push({ url, options });
      return {
        ok: true,
        async json() {
          return options?.method === 'PUT'
            ? { success: true, thresholds: [] }
            : {
              success: true,
              minimumHeldItems: 4,
              thresholds: [
                { checkout_threshold: '4.5', order_quantity: '1' },
                { checkout_threshold: '8', order_quantity: '2' },
                { checkout_threshold: '12', order_quantity: '3' },
                { checkout_threshold: '13', order_quantity: '4' },
                { checkout_threshold: '14', order_quantity: '5' }
              ],
              stageTwoThresholds: [
                { condition_key: 'five_copy_last_year_total', checkout_threshold: '700' },
                { condition_key: 'five_copy_last_year_per_item', checkout_threshold: '8' },
                { condition_key: 'four_copy_last_year_total', checkout_threshold: '300' },
                { condition_key: 'four_copy_three_year_per_item', checkout_threshold: '7' }
              ],
              stageThreeThresholds: [
                { condition_key: 'four_copy_window_per_item', checkout_threshold: '7' },
                { condition_key: 'five_copy_window_per_item', checkout_threshold: '8' }
              ]
            };
        }
      };
    }
  });
  editorContext.window = editorContext;
  editorContext.window.localStorage = storage;
  vm.runInContext(normalizationSource, editorContext);
  vm.runInContext(standingOrdersSource, editorContext);
  vm.runInContext(source, editorContext);

  await editorContext.setupQuantityRulesEditor();
  assert.deepEqual(plain(editorContext.getBandThresholds()), [4.5, 8, 12, 13, 14]);
  assert.equal(vm.runInContext('minimumHeldItems', editorContext), 4);
  assert.match(elements.standingOrdersThresholdStatus.textContent, /loaded/);
  assert.match(savedValues.get('topAuthorsStandingOrderQuantityRules'), /"min":4.5/);

  editorContext.applyBandThresholds([5, 10, 16, 17, 18]);
  const saveTimer = [...timers.values()].find(timer => timer.delay === 500);
  assert.ok(saveTimer);
  saveTimer.callback();
  await vm.runInContext('quantityRulesSaveQueue', editorContext);

  assert.equal(requests.length, 2);
  assert.equal(requests[1].url, '/api/standing-orders-thresholds');
  assert.equal(requests[1].options.method, 'PUT');
  assert.deepEqual(JSON.parse(requests[1].options.body), {
    thresholds: [
      { checkout_threshold: 5, order_quantity: 1 },
      { checkout_threshold: 10, order_quantity: 2 },
      { checkout_threshold: 16, order_quantity: 3 },
      { checkout_threshold: 17, order_quantity: 4 },
      { checkout_threshold: 18, order_quantity: 5 }
    ],
    stageTwoThresholds: [
      { condition_key: 'five_copy_last_year_total', checkout_threshold: 700 },
      { condition_key: 'five_copy_last_year_per_item', checkout_threshold: 8 },
      { condition_key: 'four_copy_last_year_total', checkout_threshold: 300 },
      { condition_key: 'four_copy_three_year_per_item', checkout_threshold: 7 }
    ],
    stageThreeThresholds: [
      { condition_key: 'four_copy_window_per_item', checkout_threshold: 7 },
      { condition_key: 'five_copy_window_per_item', checkout_threshold: 8 }
    ],
    minimumHeldItems: 4
  });
  assert.match(elements.standingOrdersThresholdStatus.textContent, /saved/);
});

test('quantity-rules editor falls back to browser-saved tiers when the endpoint is unavailable', async () => {
  const elements = {
    standingOrdersThresholdStatus: {
      textContent: '',
      classList: { toggle(name, enabled) { this.error = name === 'is-error' && enabled; } }
    }
  };
  const storage = {
    getItem() {
      return JSON.stringify([
        { min: 3, copies: 1 },
        { min: 6, copies: 2 },
        { min: 11, copies: 3 }
      ]);
    },
    setItem() {}
  };
  const editorContext = vm.createContext({
    document: {
      addEventListener() {},
      getElementById(id) { return elements[id] || null; }
    },
    URLSearchParams,
    TextDecoder,
    Uint8Array,
    console,
    fetch: async () => { throw new Error('offline'); },
    setTimeout() { return 1; },
    clearTimeout() {}
  });
  editorContext.window = editorContext;
  editorContext.window.localStorage = storage;
  vm.runInContext(normalizationSource, editorContext);
  vm.runInContext(standingOrdersSource, editorContext);
  vm.runInContext(source, editorContext);

  await editorContext.setupQuantityRulesEditor();

  assert.deepEqual(plain(editorContext.getBandThresholds()), [3, 6, 11, 11.1, 11.2]);
  assert.match(elements.standingOrdersThresholdStatus.textContent, /Using this browser's saved tiers/);
  assert.equal(elements.standingOrdersThresholdStatus.classList.error, true);
});

test('comparison assigns tiered copies, compares with current copies, and includes absent standing authors', () => {
  const authors = [
    { catalog_author: 'Needs three has two', total_charges: 22, total_books: 2, last_three_year_checkouts: 36, last_year_checkouts: 0 },
    { catalog_author: 'Exactly four', total_charges: 8, total_books: 2, last_three_year_checkouts: 12, last_year_checkouts: 0 },
    { catalog_author: 'Below tiers listed', total_charges: 2, total_books: 2, last_three_year_checkouts: 5, last_year_checkouts: 0 },
    { catalog_author: 'Seven unlisted', total_charges: 10, total_books: 2, last_three_year_checkouts: 18, last_year_checkouts: 0 },
    { catalog_author: 'Has too many', total_charges: 10, total_books: 2, last_three_year_checkouts: 18, last_year_checkouts: 0 },
    { catalog_author: 'No books', total_charges: 50, total_books: 0, last_three_year_checkouts: 0, last_year_checkouts: 0 }
  ];
  const rows = context.buildStandingOrderComparison(
    authors,
    [
      { name: ' needs THREE has two ', copies: 2 },
      { name: 'Below tiers listed', copies: 1 },
      { name: 'Has too many', copies: 3 },
      { name: 'Missing Author', copies: 2 }
    ],
    baseRules
  );
  const byName = new Map(rows.map(row => [row.authorName, row]));

  assert.equal(byName.get('Needs three has two').averageCheckouts, 11);
  assert.equal(byName.get('Needs three has two').recommendedCopies, 3);
  assert.equal(byName.get('Needs three has two').currentCopies, 2);
  assert.equal(byName.get('Needs three has two').band, 'Should add');
  assert.equal(byName.get('Needs three has two').bandLabel, 'Add 1 copy');
  assert.equal(byName.get('Exactly four').recommendedCopies, 2);
  assert.equal(byName.get('Exactly four').band, 'Should add');
  assert.equal(byName.get('Below tiers listed').averageCheckouts, 1);
  assert.equal(byName.get('Below tiers listed').recommendedCopies, 0);
  assert.equal(byName.get('Below tiers listed').bandLabel, 'Remove 1 copy');
  assert.equal(byName.get('Seven unlisted').recommendedCopies, 2);
  assert.equal(byName.get('Seven unlisted').bandLabel, 'Add 2 copies');
  assert.equal(byName.get('Has too many').recommendedCopies, 2);
  assert.equal(byName.get('Has too many').band, 'Should remove');
  assert.equal(byName.get('Has too many').bandLabel, 'Remove 1 copy');
  assert.equal(byName.get('No books').recommendedCopies, 0);
  assert.equal(byName.get('No books').averageCheckouts, null);
  assert.equal(byName.get('No books').band, 'Fine');
  assert.equal(byName.get('Missing Author').recommendedCopies, 0);
  assert.equal(byName.get('Missing Author').currentCopies, 2);
  assert.equal(byName.get('Missing Author').bandLabel, 'Remove 2 copies');
  assert.equal(byName.get('Missing Author').missingFromResults, true);
  assert.equal(context.countRecommendedStandingOrderAuthors(rows), 4);
  assert.deepEqual(
    plain(context.countStandingOrderActions(rows)),
    { add: 3, remove: 3, addCopies: 5, removeCopies: 4 }
  );

  const customRules = context.buildStandingOrderComparison(
    [authors[0]],
    [{ name: 'Needs three has two', copies: 2 }],
    [{ min: 12, copies: 1 }]
  )[0];
  assert.equal(customRules.recommendedCopies, 0);
  assert.equal(customRules.band, 'Should remove');
});

test('recommended copies use the highest tier reached and handle overlapping or empty rules', () => {
  assert.equal(context.getRecommendedCopies(3.99, tiers), 0);
  assert.equal(context.getRecommendedCopies(4, tiers), 1);
  assert.equal(context.getRecommendedCopies(6.99, tiers), 1);
  assert.equal(context.getRecommendedCopies(7, tiers), 2);
  assert.equal(context.getRecommendedCopies(9.99, tiers), 2);
  assert.equal(context.getRecommendedCopies(10, tiers), 3);
  assert.equal(context.getRecommendedCopies(null, tiers), 0);
  assert.equal(context.getRecommendedCopies(50, []), 0);
});

test('unified quantity tiers assign all five levels and gate 4- and 5-copy recommendations by held items', () => {
  const rules = [
    { min: 2, copies: 1 },
    { min: 3, copies: 2 },
    { min: 6, copies: 3 },
    { min: 7, copies: 4 },
    { min: 8, copies: 5 }
  ];
  const author = (held, checkouts) => ({
    total_books: held,
    total_charges: checkouts,
    window_checkouts: checkouts
  });

  assert.equal(context.getStandingOrderCopies(author(0, 100), rules, 3), 0);
  assert.equal(context.getStandingOrderCopies(author(10, 0), rules, 3), 0);
  assert.equal(context.getStandingOrderCopies(author(10, 80), rules, 3), 5);
  assert.equal(context.getStandingOrderCopies(author(2, 20), rules, 3), 3);
  assert.equal(context.getStandingOrderCopies(author(3, 21), rules, 3), 4);
  assert.equal(context.getStandingOrderCopies(author(2, 14), rules, 3), 3);

  vm.runInContext('minimumHeldItems = 3;', context);
  assert.deepEqual(plain(context.getBandCounts([
    { average: 8, heldItems: 2 },
    { average: 8, heldItems: 3 },
    { average: 6, heldItems: 2 },
    { average: 8 }
  ], [2, 3, 6, 7, 8])), [0, 0, 0, 3, 0, 1]);
  vm.runInContext('minimumHeldItems = 3;', context);
});

test('minimum-held-items control validates positive integers and updates the recommendation gate', () => {
  const elements = {
    minimumHeldItems: {
      value: '',
      addEventListener(type, handler) { this.handler = handler; }
    },
    minimumHeldItemsStatus: { textContent: '' }
  };
  const inputContext = vm.createContext({
    document: { addEventListener() {}, getElementById(id) { return elements[id] || null; } },
    URLSearchParams,
    console,
    setTimeout() { return 1; },
    clearTimeout() {}
  });
  inputContext.window = inputContext;
  inputContext.window.localStorage = { getItem() { return null; }, setItem() {} };
  vm.runInContext(standingOrdersSource, inputContext);
  vm.runInContext(source, inputContext);

  inputContext.setupMinimumHeldItemsInput();
  assert.equal(elements.minimumHeldItems.value, '3');
  elements.minimumHeldItems.value = '5';
  elements.minimumHeldItems.handler();
  assert.equal(vm.runInContext('minimumHeldItems', inputContext), 5);
  assert.match(elements.minimumHeldItemsStatus.textContent, /at least 5 held items/);

  elements.minimumHeldItems.value = '0';
  elements.minimumHeldItems.handler();
  assert.equal(elements.minimumHeldItems.value, '5');
  assert.match(elements.minimumHeldItemsStatus.textContent, /positive whole number/);
});

test('recommended standing-order quantities sort locally in both directions', () => {
  const rows = [
    { authorName: 'Three copies', recommendedCopies: 3 },
    { authorName: 'Zero copies', recommendedCopies: 0 },
    { authorName: 'One copy', recommendedCopies: 1 }
  ];

  assert.deepEqual(
    plain(context.sortStandingOrderRows(rows, 'ASC').map(row => row.authorName)),
    ['Zero copies', 'One copy', 'Three copies']
  );
  assert.deepEqual(
    plain(context.sortStandingOrderRows(rows, 'DESC').map(row => row.authorName)),
    ['Three copies', 'One copy', 'Zero copies']
  );
});

test('recommended-copies header toggles local sorting without changing API sort state', () => {
  const listeners = {};
  const header = {
    dataset: { sort: 'recommended_copies' },
    style: {},
    classList: { add() {} },
    addEventListener(type, listener) { listeners[type] = listener; },
    appendChild() {}
  };
  const sortingContext = vm.createContext({
    document: {
      addEventListener() {},
      querySelectorAll(selector) {
        return selector === '#authorsResultsTable th[data-sort]' ? [header] : [];
      },
      querySelector(selector) {
        return selector.includes('recommended_copies') ? header : null;
      },
      createElement() { return { className: '', textContent: '' }; }
    },
    console
  });
  vm.runInContext(standingOrdersSource, sortingContext);
  vm.runInContext(source, sortingContext);
  sortingContext.setupAuthorTableSorting();

  listeners.click();
  assert.deepEqual(
    plain(vm.runInContext(
      '({ quantitySortOrder: standingOrderQuantitySortOrder, apiSortBy: currentAuthorSort.sortBy })',
      sortingContext
    )),
    { quantitySortOrder: 'DESC', apiSortBy: 'total_charges' }
  );
  listeners.click();
  assert.deepEqual(
    plain(vm.runInContext(
      '({ quantitySortOrder: standingOrderQuantitySortOrder, apiSortBy: currentAuthorSort.sortBy })',
      sortingContext
    )),
    { quantitySortOrder: 'ASC', apiSortBy: 'total_charges' }
  );
});

test('quantity rules are sanitized, persisted, and default when storage is invalid', () => {
  const store = new Map();
  const storage = {
    getItem: key => store.has(key) ? store.get(key) : null,
    setItem: (key, value) => store.set(key, value)
  };
  assert.deepEqual(plain(context.loadQuantityRules(storage)), baseRules);

  context.saveQuantityRules(storage, [{ min: 5, copies: 2 }, { min: 1, copies: 1 }]);
  assert.deepEqual(plain(context.loadQuantityRules(storage)), [{ min: 1, copies: 1 }, { min: 5, copies: 2 }]);

  store.set('topAuthorsStandingOrderQuantityRules', '[{"min":-1,"copies":1}]');
  assert.deepEqual(plain(context.loadQuantityRules(storage)), baseRules);
  store.set('topAuthorsStandingOrderQuantityRules', 'not json');
  assert.deepEqual(plain(context.loadQuantityRules(storage)), baseRules);
  assert.equal(context.sanitizeQuantityRules([{ min: 1, copies: 1.5 }]), null);
});

test('selected checkout basis drives averages, standing-order decisions, and CSV output', () => {
  const authors = [
    { catalog_author: 'Author One', total_books: 4, total_charges: 120, window_checkouts: 20, last_three_year_checkouts: 72, last_year_checkouts: 20 },
    { catalog_author: 'Author Two', total_books: 5, total_charges: 50, window_checkouts: 80, last_three_year_checkouts: 90, last_year_checkouts: 80 }
  ];

  try {
    vm.runInContext("currentAuthorSort.checkoutYears = 3; averageCheckoutBasis = 'total';", context);
    const lifetimeRows = context.buildStandingOrderComparison(authors, [{ name: 'Author One', copies: 3 }], baseRules);
    const lifetimeByName = new Map(lifetimeRows.map(row => [row.authorName, row]));
    assert.equal(lifetimeByName.get('Author One').averageCheckouts, 30);
    assert.equal(lifetimeByName.get('Author One').band, 'Should add');
    assert.equal(lifetimeByName.get('Author Two').averageCheckouts, 10);
    assert.equal(lifetimeByName.get('Author Two').bandLabel, 'Add 5 copies');

    vm.runInContext("averageCheckoutBasis = 'window';", context);
    const windowRows = context.buildStandingOrderComparison(authors, [{ name: 'Author One', copies: 3 }], baseRules);
    const windowByName = new Map(windowRows.map(row => [row.authorName, row]));
    assert.equal(windowByName.get('Author One').averageCheckouts, 5);
    assert.equal(windowByName.get('Author One').recommendedCopies, 2);
    assert.equal(windowByName.get('Author One').bandLabel, 'Remove 1 copy');
    assert.equal(windowByName.get('Author Two').averageCheckouts, 16);
    assert.equal(windowByName.get('Author Two').band, 'Should add');
    assert.deepEqual(
      plain(context.countStandingOrderActions(windowRows)),
      { add: 1, remove: 1, addCopies: 5, removeCopies: 1 }
    );

    const csv = context.tableRowsToCsv(windowRows, {
      includeStandingOrderList: true,
      includeAdditionalColumns: false
    });
    assert.match(csv.split('\r\n')[0], /"Average Checkouts \(Last 3 Years\)"/);
    assert.match(csv, /"Author One","2","3","Remove 1 copy","4","120","20","5\.00"/);
    assert.match(csv, /"Author Two","5","0","Add 5 copies","5","50","80","16\.00"/);

    vm.runInContext("currentAuthorSort.checkoutYears = 2;", context);
    const allItemsAuthor = {
      catalog_author: 'Newer Items Only',
      total_books: 4,
      total_charges: 12,
      window_checkouts: 4,
      last_three_year_checkouts: 6,
      last_year_checkouts: 4
    };
    const unfilteredRow = context.buildStandingOrderComparison(
      [allItemsAuthor],
      [],
      baseRules
    )[0];
    assert.equal(unfilteredRow.averageCheckouts, 1);
    assert.equal(unfilteredRow.recommendedCopies, 0);

    const filteredItemsAuthor = {
      catalog_author: 'Newer Items Only',
      total_books: 2,
      total_charges: 12,
      window_checkouts: 6,
      last_three_year_checkouts: 6,
      last_year_checkouts: 4
    };
    const filteredRow = context.buildStandingOrderComparison(
      [filteredItemsAuthor],
      [],
      baseRules
    )[0];
    assert.equal(filteredRow.averageCheckouts, 3);
    assert.equal(filteredRow.recommendedCopies, 2);
    assert.equal(context.getAverageCheckoutsLabel(), 'Average Checkouts (Last 2 Years)');
  } finally {
    vm.runInContext("averageCheckoutBasis = 'total'; currentAuthorSort.checkoutYears = 1;", context);
  }
});

test('author and total-books links drill through to the same filtered author-books page', () => {
  const originalCreateElement = context.document.createElement;
  const createCell = () => ({
    child: null,
    appendChild(child) {
      this.child = child;
    }
  });
  context.document.createElement = tagName => {
    assert.equal(tagName, 'a');
    return {};
  };

  try {
    const authorCell = createCell();
    const booksCell = createCell();
    context.addAuthorBooksLink(
      authorCell,
      'Jane Austen',
      'Jane Austen',
      ['LIB1', 'LIB2'],
      ['all'],
      'book-author-link',
      'View books by Jane Austen'
    );
    context.addBookCountLink(booksCell, 'Jane Austen', '4', ['LIB1', 'LIB2'], ['all']);

    assert.equal(authorCell.child.href, booksCell.child.href);
    assert.equal(authorCell.child.href, '/author-books.html?author=Jane+Austen&libraries=LIB1%2CLIB2');
    assert.equal(authorCell.child.textContent, 'Jane Austen');
    assert.equal(authorCell.child.target, '_blank');
    assert.equal(authorCell.child.rel, 'noopener noreferrer');
  } finally {
    context.document.createElement = originalCreateElement;
  }
});

test('copies are formatted with correct pluralization and band labels', () => {
  assert.equal(context.formatCopies(1), '1 copy');
  assert.equal(context.formatCopies(3), '3 copies');
  assert.equal(context.getStandingOrderBandLabel(1), 'Add 1 copy');
  assert.equal(context.getStandingOrderBandLabel(-2), 'Remove 2 copies');
  assert.equal(context.getStandingOrderBandLabel(0), 'Fine');
});

test('band slider scale max, counts, and threshold clamping follow the loaded data', () => {
  const authors = [
    { total_books: 2, total_charges: 3 },
    { total_books: 2, total_charges: 9 },
    { total_books: 2, total_charges: 16 },
    { total_books: 1, total_charges: 25.5 },
    { total_books: 0, total_charges: 40 }
  ];
  assert.equal(context.getAverageCheckoutsScaleMax(authors), 26);
  assert.equal(context.getAverageCheckoutsScaleMax([]), 20);

  assert.deepEqual(plain(context.getBandCounts([1, 4, 6.9, 7, 9.9, 10, 30], [4, 7, 10])), [1, 2, 2, 2]);
  assert.deepEqual(plain(context.getBandCounts([0, 0.1], [0, 2])), [1, 1, 0]);
  assert.deepEqual(plain(context.getBandThresholds(tiers)), [4, 7, 10]);
  assert.deepEqual(plain(context.getBandThresholds([{ min: 5, copies: 2 }])), [2, 3, 6, 7, 8]);

  assert.equal(context.clampBandThreshold([4, 7, 10], 1, 3, 20), 4.1);
  assert.equal(context.clampBandThreshold([4, 7, 10], 1, 15, 20), 9.9);
  assert.equal(context.clampBandThreshold([4, 7, 10], 2, 99, 20), 20);
  assert.equal(context.clampBandThreshold([4, 7, 10], 0, -5, 20), 0);
  assert.equal(context.clampBandThreshold([4, 7, 10], 2, 99, 8), 8);
});

test('band slider handles update thresholds, counts, and persisted rules via keyboard and pointer', async () => {
  const makeElement = () => ({
    children: [],
    style: {},
    attributes: {},
    listeners: {},
    dataset: {},
    classList: { _set: new Set(), add(c) { this._set.add(c); }, remove(c) { this._set.delete(c); }, contains(c) { return this._set.has(c); } },
    appendChild(child) { this.children.push(child); },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(type, fn) { this.listeners[type] = fn; },
    setPointerCapture() {},
    focus() {},
    querySelector(selector) {
      const band = selector.match(/data-band="(\d)"/);
      const handle = selector.match(/data-handle="(\d)"/);
      const bubble = selector === '.band-slider-bubble';
      const find = node => {
        if (band && node.dataset.band === band[1]) return node;
        if (handle && node.dataset.handle === handle[1]) return node;
        if (bubble && node.className === 'band-slider-bubble') return node;
        for (const child of node.children) {
          const result = child.children ? find(child) : null;
          if (result) return result;
        }
        return null;
      };
      return find(this);
    },
    getBoundingClientRect() { return { left: 0, width: 200 }; }
  });
  const elements = {
    bandSliderTrack: makeElement(),
    bandSliderLegend: makeElement(),
    bandSliderMax: makeElement(),
    resetQuantityRules: makeElement(),
    addBand: makeElement(),
    removeBand: makeElement()
  };
  const saved = {};
  const savedValues = new Map();
  const sliderContext = vm.createContext({
    document: {
      addEventListener() {},
      getElementById(id) { return elements[id] || null; },
      createElement() { return makeElement(); }
    },
    URLSearchParams,
    TextDecoder,
    Uint8Array,
    console,
    fetch: async () => ({
      ok: true,
      async json() {
        return {
          success: true,
          thresholds: [
            { checkout_threshold: 2, order_quantity: 1 },
            { checkout_threshold: 3, order_quantity: 2 },
            { checkout_threshold: 6, order_quantity: 3 },
            { checkout_threshold: 7, order_quantity: 4 },
            { checkout_threshold: 8, order_quantity: 5 }
          ],
          stageTwoThresholds: [
            { condition_key: 'five_copy_last_year_total', checkout_threshold: 700 },
            { condition_key: 'five_copy_last_year_per_item', checkout_threshold: 8 },
            { condition_key: 'four_copy_last_year_total', checkout_threshold: 300 },
            { condition_key: 'four_copy_three_year_per_item', checkout_threshold: 7 }
          ]
        };
      }
    }),
    setTimeout() { return 1; },
    clearTimeout() {}
  });
  sliderContext.window = sliderContext;
  sliderContext.window.localStorage = {
    getItem: key => savedValues.get(key) || null,
    setItem: (key, value) => { saved[key] = value; savedValues.set(key, value); }
  };
  vm.runInContext(normalizationSource, sliderContext);
  vm.runInContext(standingOrdersSource, sliderContext);
  vm.runInContext(source, sliderContext);
  vm.runInContext("averageCheckoutBasis = 'total';", sliderContext);

  await sliderContext.setupQuantityRulesEditor();
  sliderContext.updateBandSlider([
    { total_books: 1, total_charges: 2, last_three_year_checkouts: 6, last_year_checkouts: 0 },
    { total_books: 1, total_charges: 5, last_three_year_checkouts: 15, last_year_checkouts: 0 },
    { total_books: 1, total_charges: 8, last_three_year_checkouts: 24, last_year_checkouts: 0 },
    { total_books: 1, total_charges: 20, last_three_year_checkouts: 60, last_year_checkouts: 0 }
  ]);
  const track = elements.bandSliderTrack;
  const handles = track.children.filter(child => child.dataset.handle !== undefined);
  assert.equal(handles.length, 5);
  assert.equal(elements.bandSliderMax.textContent, '20');
  assert.equal(handles[0].style.left, '10%');
  assert.equal(elements.bandSliderLegend.children.length, 6);
  assert.deepEqual(
    plain(track.children.filter(child => child.dataset.band !== undefined).map(child => child.textContent)),
    ['0', '1', '1', '2', '0', '0']
  );

  handles[1].listeners.keydown({ key: 'ArrowRight', shiftKey: true, preventDefault() {} });
  assert.deepEqual(plain(sliderContext.getBandThresholds()), [2, 4, 6, 7, 8]);
  assert.equal(handles[1].attributes['aria-valuenow'], '4');
  assert.match(saved.topAuthorsStandingOrderQuantityRules, /"min":4/);

  handles[0].listeners.pointerdown({ preventDefault() {}, pointerId: 1 });
  handles[0].listeners.pointermove({ clientX: 100 });
  assert.equal(sliderContext.getBandThresholds()[0], 3.9);
  handles[0].listeners.pointerup();
  handles[0].listeners.pointermove({ clientX: 20 });
  assert.equal(sliderContext.getBandThresholds()[0], 3.9);

  elements.resetQuantityRules.listeners.click();
  assert.deepEqual(plain(sliderContext.getBandThresholds()), [2, 3, 6, 7, 8]);
  assert.equal(track.children.filter(child => child.dataset.handle !== undefined).length, 5);
});

test('band histogram bins whole-number averages, colours bars by band, and picks axis ticks', () => {
  assert.deepEqual(
    plain(context.getAverageHistogram([0, 0.4, 1, 1.99, 2, 3, 3], 3)),
    [2, 2, 3]
  );
  assert.deepEqual(plain(context.getAverageHistogram([], 5)), [0, 0, 0, 0, 0]);
  assert.deepEqual(plain(context.getAverageHistogram([0.5], 0.2)), [1]);

  assert.equal(context.getBandForValue(3, [4, 7, 10]), 0);
  assert.equal(context.getBandForValue(4, [4, 7, 10]), 1);
  assert.equal(context.getBandForValue(9, [4, 7, 10]), 2);
  assert.equal(context.getBandForValue(10, [4, 7, 10]), 3);

  assert.equal(context.getBarHeightFraction(0, 10, false), 0);
  assert.equal(context.getBarHeightFraction(5, 10, false), 0.5);
  assert.equal(context.getBarHeightFraction(10, 10, true), 1);
  assert.ok(context.getBarHeightFraction(1, 100, true) > 0.1);

  assert.equal(context.getAxisTickStep(20), 5);
  assert.equal(context.getAxisTickStep(40), 10);
  assert.equal(context.getAxisTickStep(99), 20);
  assert.equal(context.getAxisTickStep(300), 50);
});

test('band slider renders one bar per whole step and recolours bars when handles move', () => {
  const makeElement = () => ({
    children: [],
    style: {},
    attributes: {},
    listeners: {},
    dataset: {},
    className: '',
    appendChild(child) { this.children.push(child); },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(type, fn) { this.listeners[type] = fn; },
    querySelector() { return null; }
  });
  const elements = {
    bandSliderTrack: makeElement(),
    bandSliderChart: makeElement(),
    bandSliderPeak: makeElement(),
    bandSliderMax: makeElement(),
    bandSliderTicks: makeElement(),
    standingOrdersBaseRateBasis: makeElement(),
    standingOrdersThresholdBasis: makeElement(),
    bandSliderLog: Object.assign(makeElement(), { checked: false })
  };
  const chartContext = vm.createContext({
    document: {
      addEventListener() {},
      getElementById(id) { return elements[id] || null; },
      createElement() { return makeElement(); }
    },
    URLSearchParams,
    TextDecoder,
    Uint8Array,
    console,
    setTimeout() {},
    clearTimeout() {}
  });
  chartContext.window = chartContext;
  chartContext.window.localStorage = { getItem: () => null, setItem() {} };
  vm.runInContext(normalizationSource, chartContext);
  vm.runInContext(standingOrdersSource, chartContext);
  vm.runInContext(source, chartContext);
  vm.runInContext("averageCheckoutBasis = 'total';", chartContext);

  const authors = [1, 1, 1, 5, 8, 12].map(average => ({
    total_books: 1,
    total_charges: average,
    last_three_year_checkouts: average * 3,
    last_year_checkouts: 0
  }));
  chartContext.updateBandSlider(authors);
  assert.equal(elements.standingOrdersBaseRateBasis.textContent, 'Average Checkouts (Lifetime)');
  assert.equal(elements.standingOrdersThresholdBasis.textContent, 'Average Checkouts (Lifetime)');

  const bars = elements.bandSliderChart.children;
  assert.equal(bars.length, 12);
  assert.equal(elements.bandSliderPeak.textContent, '3');
  assert.equal(bars[1].style.height, '100%');
  assert.equal(bars[2].style.height, '0%');
  assert.match(bars[1].title, /3 authors with average checkouts per held item 1 to under 2/);
  assert.match(bars[1].className, /segment--0/);
  assert.match(bars[3].className, /segment--2/);
  assert.match(bars[5].className, /segment--2/);
  assert.match(bars[8].className, /segment--5/);
  assert.match(bars[11].className, /segment--5/);
  assert.deepEqual(plain(elements.bandSliderTicks.children.map(tick => tick.textContent)), ['0', '5', '10']);

  chartContext.applyBandThresholds([2, 6, 9, 10, 11]);
  assert.equal(elements.bandSliderChart.children, bars);
  assert.match(bars[3].className, /segment--1/);
  assert.match(bars[8].className, /segment--2/);
  assert.match(bars[9].className, /segment--3/);

  elements.bandSliderLog.checked = true;
  chartContext.renderBandHistogram([2, 6, 9], true);
  assert.notEqual(elements.bandSliderChart.children[5].style.height, '0%');

  vm.runInContext("averageCheckoutBasis = 'window'; currentAuthorSort.checkoutYears = 2;", chartContext);
  const filteredAuthors = [
    { total_books: 2, total_charges: 20, window_checkouts: 2, last_three_year_checkouts: 8, last_year_checkouts: 2 },
    { total_books: 1, total_charges: 100, window_checkouts: 6, last_three_year_checkouts: 18, last_year_checkouts: 6 }
  ];
  chartContext.updateBandSlider(filteredAuthors);
  assert.deepEqual(plain(vm.runInContext('bandSliderAverages', chartContext)), [1, 6]);
  assert.equal(elements.bandSliderMax.textContent, '11');
  assert.equal(elements.standingOrdersBaseRateBasis.textContent, 'Average Checkouts (Last 2 Years)');
  assert.equal(elements.standingOrdersThresholdBasis.textContent, 'Average Checkouts (Last 2 Years)');
  assert.match(elements.bandSliderChart.children[1].title, /1 author with average checkouts per held item 1 to under 2/);
});

test('top authors defaults to a 1-year window basis, uses red/green/grey for add/remove/fine, and has no mojibake', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'top-authors.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'top-authors.js'), 'utf8');
  assert.equal(initialAverageCheckoutBasis, 'window');
  assert.match(html, /<option value="window" selected>/);
  assert.doesNotMatch(html, /<option value="total" selected>/);
  assert.match(html, /id="checkoutHistoryYears"[^>]*value="1"/);
  assert.match(html, /segment--add \{\s*background: #2e9e56/);
  assert.match(html, /segment--remove \{\s*background: #d64545/);
  assert.match(html, /segment--fine \{\s*background: #9aa3ad/);
  assert.doesNotMatch(js, /[\u00c2\u00c3\u00e2][\u0080-\u00bf\u0152-\u2122]/);
});

test('unified quantity rules retain five tiers and ignore unsupported extra tiers', () => {
  const six = [4, 7, 10, 15, 18, 22].map((min, index) => ({ min, copies: index + 1 }));
  assert.deepEqual(plain(context.getBandThresholds(six)), [4, 7, 10, 15, 18]);
  assert.deepEqual(plain(context.getBandCopiesList([4, 7, 10, 15, 20])), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(plain(context.getBandCounts([1, 5, 8, 12, 16], [4, 7, 10, 15])), [1, 1, 1, 1, 1]);
  assert.deepEqual(
    plain(context.getBandThresholds([{ min: 5, copies: 1 }, { min: 3, copies: 2 }, { min: 9, copies: 3 }])),
    [2, 3, 6, 7, 8]
  );
  assert.equal(context.getRecommendedCopies(19, six), 5);
});

test('standing-orders distribution covers all authors and switches categories when a list is uploaded', () => {
  const rows = [
    { shouldBeInStandingOrders: true, band: 'Fine', missingFromResults: false },
    { shouldBeInStandingOrders: false, band: 'Should remove', missingFromResults: false },
    { shouldBeInStandingOrders: true, band: 'Should add', missingFromResults: false },
    { shouldBeInStandingOrders: false, band: 'Fine', missingFromResults: false },
    { shouldBeInStandingOrders: false, band: 'Should remove', missingFromResults: true }
  ];

  const recommendations = context.getStandingOrderDistribution(rows, false);
  assert.equal(recommendations.total, 5);
  assert.deepEqual(
    JSON.parse(JSON.stringify(recommendations.categories)),
    [
      { key: 'recommended', label: 'Should be in standing orders', count: 2 },
      { key: 'not-recommended', label: 'Not recommended', count: 3 }
    ]
  );

  const bands = context.getStandingOrderDistribution(rows, true);
  assert.equal(bands.total, 5);
  assert.deepEqual(
    JSON.parse(JSON.stringify(bands.categories)),
    [
      { key: 'add', label: 'Should add', count: 1 },
      { key: 'fine', label: 'Fine', count: 2 },
      { key: 'remove', label: 'Should remove', count: 2 }
    ]
  );
});

test('standing-orders distribution renderer exposes counts and scales the full stacked bar', () => {
  const makeElement = () => ({
    children: [],
    style: {},
    attributes: {},
    replaceChildren(...children) { this.children = children; },
    appendChild(child) { this.children.push(child); },
    append(...children) { this.children.push(...children); },
    setAttribute(name, value) { this.attributes[name] = value; }
  });
  const elements = {
    standingOrderDistributionBar: makeElement(),
    standingOrderDistributionLegend: makeElement(),
    standingOrderDistributionSummary: makeElement()
  };
  const renderContext = vm.createContext({
    document: {
      addEventListener() {},
      getElementById(id) { return elements[id] || null; },
      createElement() { return makeElement(); }
    },
    URLSearchParams,
    TextDecoder,
    Uint8Array,
    console
  });
  renderContext.window = renderContext;
  vm.runInContext(normalizationSource, renderContext);
  vm.runInContext(standingOrdersSource, renderContext);
  vm.runInContext(source, renderContext);

  renderContext.renderStandingOrderDistribution([
    { shouldBeInStandingOrders: true, band: 'Fine' },
    { shouldBeInStandingOrders: false, band: 'Should remove' },
    { shouldBeInStandingOrders: true, band: 'Should add' },
    { shouldBeInStandingOrders: false, band: 'Fine' }
  ], true);

  assert.equal(elements.standingOrderDistributionBar.children.length, 3);
  assert.deepEqual(
    elements.standingOrderDistributionBar.children.map(segment => segment.style.flexBasis),
    ['25%', '50%', '25%']
  );
  assert.equal(elements.standingOrderDistributionLegend.children.length, 3);
  assert.match(elements.standingOrderDistributionSummary.textContent, /across 4 authors: Should add: 1; Fine: 2; Should remove: 1/);
});

test('normalization standardizes punctuation, spacing, case, initials, and identifiable encoding corruption', () => {
  const normalizer = context.TopAuthorsNormalization;
  const variants = [
    'Dixon, Berys.',
    'Dixon, Berys.,',
    'Dixon, Berys,'
  ].map(name => normalizer.getNameProfile(name));
  assert.deepEqual(variants.map(profile => profile.displayName), [
    'Dixon, Berys',
    'Dixon, Berys',
    'Dixon, Berys'
  ]);
  assert.equal(normalizer.getNameProfile('McKenzie,Heath.').displayName, 'McKenzie, Heath');
  assert.equal(
    normalizer.getNameProfile('Maas, sarah J.').matchKey,
    normalizer.getNameProfile('Maas, Sarah J.').matchKey
  );
  assert.equal(normalizer.getNameProfile('Rowling, J.K.').displayName, 'Rowling, J. K.');
  assert.equal(normalizer.getNameProfile('Rowling, J. K.,').displayName, 'Rowling, J. K.');
  assert.equal(normalizer.repairEncoding('GÃ¼nsberg, Osher'), 'Günsberg, Osher');
  assert.equal(normalizer.repairEncoding('GÃ¼nsberg, Renée'), 'Günsberg, Renée');
  assert.equal(normalizer.getNameProfile('Unknown ??? Author').needsReview, true);
});

test('normalization combines ordered contributor variants and aggregates metrics without title-casing', () => {
  const result = context.TopAuthorsNormalization.normalizeAuthors([
    {
      catalog_author: 'Rowling, J.K.; Thorne, Jack; Tiffany, John',
      total_books: 2,
      total_charges: 20,
      window_checkouts: 8,
      last_year_checkouts: 4,
      last_three_year_checkouts: 12,
      available_for_loan: 1,
      total_annual_turnover: 4,
      avg_annual_turnover: 2,
      avg_price: 10
    },
    {
      catalog_author: 'Rowling, J. K.;Tiffany, John;Thorne, Jack',
      total_books: 3,
      total_charges: 45,
      window_checkouts: 13,
      last_year_checkouts: 5,
      last_three_year_checkouts: 21,
      available_for_loan: 3,
      total_annual_turnover: 9,
      avg_annual_turnover: 4,
      avg_price: 20
    },
    {
      catalog_author: 'McDonald, Sarah',
      total_books: 1,
      total_charges: 7,
      available_for_loan: 1,
      total_annual_turnover: 2,
      avg_annual_turnover: 2,
      avg_price: 12
    }
  ]);

  assert.equal(result.authors.length, 2);
  const grouped = result.authors.find(author => author.catalog_author.includes('Rowling'));
  assert.equal(grouped.catalog_author, 'Rowling, J. K.; Thorne, Jack; Tiffany, John');
  assert.equal(grouped.total_books, 5);
  assert.equal(grouped.total_charges, 65);
  assert.equal(grouped.window_checkouts, 21);
  assert.equal(grouped.last_year_checkouts, 9);
  assert.equal(grouped.last_three_year_checkouts, 33);
  assert.equal(grouped.available_for_loan, 4);
  assert.equal(grouped.percentage_available, 80);
  assert.equal(grouped.total_annual_turnover, 13);
  assert.equal(grouped.avg_annual_turnover, 3.2);
  assert.equal(grouped.avg_price, 16);
  assert.equal(result.authors.find(author => author.catalog_author.startsWith('McDonald')).catalog_author, 'McDonald, Sarah');
});

test('normalization keeps date variants separate and suggests accent, reversed-order, and parenthetical review', () => {
  const normalizer = context.TopAuthorsNormalization;
  const authors = [
    { catalog_author: 'Croser, Josephine, 1943-', total_books: 1, total_charges: 10, last_three_year_checkouts: 12, last_year_checkouts: 0 },
    { catalog_author: 'Croser, Josephine', total_books: 1, total_charges: 8, last_three_year_checkouts: 12, last_year_checkouts: 0 },
    { catalog_author: 'Treml, Renée', total_books: 1, total_charges: 7 },
    { catalog_author: 'Treml, Renee', total_books: 1, total_charges: 6 },
    { catalog_author: 'Do, Anh', total_books: 1, total_charges: 5 },
    { catalog_author: 'Anh Do', total_books: 1, total_charges: 4 },
    { catalog_author: 'Crumble, P. (Paul)', total_books: 1, total_charges: 3 },
    { catalog_author: 'Crumble, P.', total_books: 1, total_charges: 2 },
    { catalog_author: 'J.K. Rowling', total_books: 1, total_charges: 1 },
    { catalog_author: 'Rowling, J. K.', total_books: 1, total_charges: 1 },
    { catalog_author: 'Alexander McCall Smith', total_books: 1, total_charges: 1 },
    { catalog_author: 'McCall Smith, Alexander', total_books: 1, total_charges: 1 }
  ];
  const result = normalizer.normalizeAuthors(authors);
  const reasons = result.candidates.map(candidate => candidate.reason);

  assert.equal(result.authors.length, 12);
  assert.ok(reasons.some(reason => reason.includes('Date suffixes')));
  assert.ok(reasons.some(reason => reason.includes('accents')));
  assert.ok(reasons.some(reason => reason.includes('Natural and surname-first')));
  assert.ok(reasons.some(reason => reason.includes('Parenthetical expansion')));
  assert.equal(normalizer.getNameProfile('Croser, Josephine, 1943-').dates[0], '1943-');
  assert.ok(result.candidates.some(candidate =>
    [candidate.firstName, candidate.secondName].includes('J.K. Rowling') &&
    [candidate.firstName, candidate.secondName].includes('Rowling, J. K.')
  ));
  assert.ok(result.candidates.some(candidate =>
    [candidate.firstName, candidate.secondName].includes('Alexander McCall Smith') &&
    [candidate.firstName, candidate.secondName].includes('McCall Smith, Alexander')
  ));

  const confirmedAliases = normalizer.approveAlias(
    { aliases: [], dismissed: [] },
    'Croser, Josephine, 1943-',
    'Croser, Josephine',
    'Croser, Josephine'
  );
  const confirmed = normalizer.normalizeAuthors(authors.slice(0, 2), confirmedAliases.aliases);
  const confirmedRows = context.buildStandingOrderComparison(
    confirmed.authors,
    [],
    tiers,
    { aliasGroups: confirmedAliases.aliases }
  );
  const datedCsv = context.tableRowsToCsv(confirmedRows, {
    includeStandingOrderList: false,
    includeAdditionalColumns: false,
    includeNameDates: true
  });
  assert.deepEqual(Array.from(confirmed.authors[0].name_dates), ['1943-']);
  assert.match(datedCsv, /"Author","Recommended Copies","Total Books","Total Checkouts"/);
  assert.match(datedCsv, /"Croser, Josephine","2","2","18"/);
});

test('normalization review suggestions are paginated without dropping later variants', () => {
  const authors = Array.from({ length: 60 }, (_, index) => ({
    catalog_author: `Author, Example, ${1900 + index}-`,
    total_books: 1,
    total_charges: 1
  }));
  const firstPage = context.TopAuthorsNormalization.normalizeAuthors(authors);
  const secondPage = context.TopAuthorsNormalization.normalizeAuthors(
    authors,
    [],
    [],
    [],
    'total_charges',
    'DESC',
    50
  );

  assert.ok(firstPage.candidateCount > 50);
  assert.equal(firstPage.candidates.length, 50);
  assert.equal(secondPage.candidateOffset, 50);
  assert.notEqual(firstPage.candidates[0].key, secondPage.candidates[0].key);
  assert.equal(secondPage.candidates.length, firstPage.candidateCount - 50);
});

test('approved aliases are reusable locally and apply to standing-orders comparison', () => {
  const normalizer = context.TopAuthorsNormalization;
  const storage = {
    value: '',
    getItem() { return this.value; },
    setItem(key, value) { this.value = value; }
  };
  let aliasState = normalizer.loadAliasState(storage);
  aliasState = normalizer.approveAlias(aliasState, 'Treml, Renée', 'Treml, Renee', 'Treml, Renée');
  normalizer.saveAliasState(aliasState, storage);
  aliasState = normalizer.loadAliasState(storage);

  const result = normalizer.normalizeAuthors([
    { catalog_author: 'Treml, Renée', total_books: 2, total_charges: 12, last_three_year_checkouts: 12, last_year_checkouts: 0 },
    { catalog_author: 'Treml, Renee', total_books: 3, total_charges: 21, last_three_year_checkouts: 18, last_year_checkouts: 0 }
  ], aliasState.aliases);
  const comparison = context.buildStandingOrderComparison(
    result.authors,
    [{ name: 'Treml, Renee', copies: 1 }],
    baseRules,
    { aliasGroups: aliasState.aliases }
  );

  assert.equal(result.authors.length, 1);
  assert.equal(result.authors[0].catalog_author, 'Treml, Renée');
  assert.equal(comparison[0].alreadyInStandingOrders, true);
  assert.equal(comparison[0].recommendedCopies, 3);
  assert.equal(comparison[0].band, 'Should add');
});

test('corrupted names can be corrected explicitly and unnamed rows remain separate', () => {
  const normalizer = context.TopAuthorsNormalization;
  const aliasState = normalizer.approveAlias(
    { aliases: [], dismissed: [] },
    'Unknown ??? Author',
    '',
    'Corrected Author'
  );
  const result = normalizer.normalizeAuthors([
    { catalog_author: 'Unknown ??? Author', total_books: 1, total_charges: 10 },
    { catalog_author: '', total_books: 2, total_charges: 20 },
    { catalog_author: '', total_books: 3, total_charges: 30 }
  ], aliasState.aliases);

  assert.equal(result.authors.length, 3);
  assert.ok(result.authors.some(author => author.catalog_author === 'Corrected Author'));
  assert.equal(result.candidates.some(candidate => candidate.flagged), false);
});

test('HTML display excerpt always shows at most the first 100 authors and omits missing-list rows', () => {
  const authors = Array.from({ length: 150 }, (_, index) => ({
    catalog_author: `Author ${index + 1}`,
    total_books: 1,
    total_charges: 200 - index,
    last_three_year_checkouts: 18,
    last_year_checkouts: 0
  }));
  const comparisonRows = context.buildStandingOrderComparison(authors, [{ name: 'Missing Author', copies: 1 }], baseRules);

  const excerpt = context.getDisplayedAuthorRows(comparisonRows);
  assert.equal(excerpt.length, 100);
  assert.equal(excerpt[0].authorName, 'Author 1');
  assert.equal(excerpt[99].authorName, 'Author 100');
  assert.equal(excerpt.some(row => row.missingFromResults), false);

  const shorterExcerpt = context.getDisplayedAuthorRows(comparisonRows.slice(0, 20));
  assert.equal(shorterExcerpt.length, 20);
  assert.equal(context.countRecommendedStandingOrderAuthors(comparisonRows), 150);
  assert.deepEqual(
    plain(context.countStandingOrderActions(comparisonRows)),
    { add: 150, remove: 1, addCopies: 450, removeCopies: 1 }
  );
});

test('CSV export includes the complete author dataset beyond the HTML excerpt', () => {
  const authors = Array.from({ length: 150 }, (_, index) => ({
    catalog_author: `Author ${index + 1}`,
    total_books: 1,
    total_charges: 200 - index,
    last_three_year_checkouts: 18,
    last_year_checkouts: 0
  }));
  const rows = context.buildStandingOrderComparison(authors, [{ name: 'Missing Author', copies: 1 }], baseRules);
  const csv = context.tableRowsToCsv(rows, {
    includeStandingOrderList: true,
    includeAdditionalColumns: false
  });

  assert.equal(context.getDisplayedAuthorRows(rows, 100).length, 100);
  assert.equal(csv.split('\r\n').length, 152);
  assert.match(csv, /"Author 150"/);
  assert.match(csv, /"Missing Author","0","1","Remove 1 copy"/);
});

test('table CSV includes optional comparison and metric columns, escapes fields, and blanks missing metrics', () => {
  const rows = [
    {
      author: { total_books: 4, total_charges: 23, available_for_loan: 3, percentage_available: 75, total_annual_turnover: 5.25, avg_annual_turnover: 1.31, avg_price: 12.5 },
      authorName: 'King, "Stephen"',
      recommendedCopies: 2,
      currentCopies: 2,
      band: 'Fine',
      bandLabel: 'Fine',
      missingFromResults: false
    },
    {
      author: { catalog_author: 'Missing Author' },
      authorName: 'Missing Author',
      recommendedCopies: 0,
      currentCopies: 1,
      band: 'Should remove',
      bandLabel: 'Remove 1 copy',
      missingFromResults: true
    },
    {
      author: {},
      authorName: '=HYPERLINK("https://example.invalid","Open")',
      recommendedCopies: 3,
      currentCopies: 0,
      band: 'Should add',
      bandLabel: 'Add 3 copies',
      missingFromResults: false
    }
  ];
  const csv = context.tableRowsToCsv(rows, { includeStandingOrderList: true, includeAdditionalColumns: true });
  const lines = csv.split('\r\n');

  assert.match(lines[0], /"Standing Orders Band"/);
  assert.match(lines[0], /"Recommended Copies","Current Copies"/);
  assert.match(lines[0], /"Avg Price"/);
  assert.match(lines[0], /"Average Checkouts \(Lifetime\)"/);
  assert.match(lines[1], /^"King, ""Stephen""","2","2","Fine","4","23","","5\.75"/);
  assert.match(lines[2], /^"Missing Author","0","1","Remove 1 copy","","","","","","","","",""$/);
  assert.match(lines[3], /^"'=HYPERLINK/);
});

test('table CSV follows visible columns and calculates average checkouts', () => {
  const rows = [{
    author: {
      catalog_author: '=SUM(1,2)',
      total_books: 4,
      total_charges: 23,
      available_for_loan: 3,
      percentage_available: 75,
      total_annual_turnover: 5.25,
      avg_annual_turnover: 1.31,
      avg_price: 12.5
    },
    authorName: '=SUM(1,2)',
    band: '',
    missingFromResults: false
  }];
  const csv = context.tableRowsToCsv(rows, { includeStandingOrderList: false, includeAdditionalColumns: false });
  const lines = csv.split('\r\n');

  assert.equal(lines[0], '"Author","Recommended Copies","Total Books","Total Checkouts","Checkouts in Last 1 Year","Average Checkouts (Lifetime)"');
  assert.match(lines[1], /^"'=SUM\(1,2\)","0","4","23","","5\.75"$/);
  assert.doesNotMatch(lines[0], /Current Copies|Standing Orders Band/);
  assert.doesNotMatch(lines[0], /Available for Loan/);

  const expandedCsv = context.tableRowsToCsv(rows, { includeStandingOrderList: true, includeAdditionalColumns: true });
  assert.match(expandedCsv.split('\r\n')[0], /"Recommended Copies".*"Standing Orders Band".*"Available for Loan".*"Avg Price"/);
});

test('unified table download works with and without standing-orders comparison', () => {
  let downloadedBlob;
  let downloadClicked = false;
  let downloadedFilename = '';
  const status = { classList: { remove() {}, add() {} }, textContent: '' };
  const includeAdditionalColumns = { checked: false };
  const normalizeAuthorNames = { checked: false };
  const localStorage = {
    getItem() { return null; },
    setItem() {}
  };
  const link = {
    click() {
      downloadClicked = true;
    }
  };
  const document = {
    addEventListener() {},
    body: { appendChild() {}, removeChild() {} },
    createElement() {
      return link;
    },
    getElementById(id) {
      if (id === 'tableDownloadStatus') return status;
      if (id === 'includeAdditionalColumns') return includeAdditionalColumns;
      if (id === 'normalizeAuthorNames') return normalizeAuthorNames;
      return null;
    }
  };
  Object.defineProperty(link, 'download', {
    set(value) {
      downloadedFilename = value;
    }
  });
  const downloadContext = vm.createContext({
    document,
    URL: {
      createObjectURL(blob) {
        downloadedBlob = blob;
        return 'blob:test';
      },
      revokeObjectURL() {}
    },
    Blob: class {
      constructor(parts) {
        this.parts = parts;
      }
    },
    URLSearchParams,
    TextDecoder,
    Uint8Array,
    localStorage,
    setTimeout() {},
    console
  });
  downloadContext.window = downloadContext;
  vm.runInContext(normalizationSource, downloadContext);
  vm.runInContext(standingOrdersSource, downloadContext);
  vm.runInContext(source, downloadContext);
  vm.runInContext("averageCheckoutBasis = 'total';", downloadContext);
  vm.runInContext(
    "topAuthorsDataLoaded = true; currentAuthorsData = [{ catalog_author: 'Jane Austen', total_books: 2, total_charges: 42, last_three_year_checkouts: 36, last_year_checkouts: 0 }];",
    downloadContext
  );

  downloadContext.downloadTableCsv();

  assert.equal(downloadClicked, true);
  assert.match(String(downloadedBlob.parts[0]), /^\uFEFF"Author","Recommended Copies","Total Books","Total Checkouts","Checkouts in Last 1 Year","Average Checkouts \(Lifetime\)"/);
  assert.match(String(downloadedBlob.parts[0]), /"Jane Austen","3","2","42","","21\.00"/);
  assert.doesNotMatch(String(downloadedBlob.parts[0]), /Current Copies|Standing Orders Band/);
  assert.match(downloadedFilename, /^top-authors_/);
  assert.match(status.textContent, /Downloaded table for 1 authors/);

  downloadClicked = false;
  vm.runInContext(
    "hasStandingOrderList = true; standingOrderEntries = [{ name: 'Jane Austen', copies: 1 }];",
    downloadContext
  );
  downloadContext.downloadTableCsv();
  assert.equal(downloadClicked, true);
  assert.match(String(downloadedBlob.parts[0]), /"Standing Orders Band"/);
  assert.match(String(downloadedBlob.parts[0]), /"Jane Austen","3","1","Add 2 copies"/);
  assert.match(downloadedFilename, /^top-authors-comparison_/);
  assert.match(String(downloadedBlob.parts[0]), /"Recommended Copies","Current Copies","Standing Orders Band"/);

  normalizeAuthorNames.checked = true;
  vm.runInContext(
    "hasStandingOrderList = false; standingOrderEntries = []; currentAuthorsData = [{ catalog_author: 'Dixon, Berys.', total_books: 2, total_charges: 20, last_three_year_checkouts: 36, last_year_checkouts: 0 }, { catalog_author: 'Dixon, Berys,', total_books: 3, total_charges: 45, last_three_year_checkouts: 54, last_year_checkouts: 0 }];",
    downloadContext
  );
  downloadContext.downloadTableCsv();
  const normalizedCsv = String(downloadedBlob.parts[0]);
  assert.equal(normalizedCsv.split('\r\n').length, 2);
  assert.match(normalizedCsv, /"Dixon, Berys","5","5","65","0","13\.00"/);
});

test('Top Authors page provides compact controls, optional columns, and one table download action', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'top-authors.html'), 'utf8');
  const filterSectionStart = html.indexOf('id="topAuthorsFilterSection"');
  const resultsSectionStart = html.indexOf('<div class="results-section">');
  const topFilterMarkup = html.slice(filterSectionStart, resultsSectionStart);
  assert.match(html, /id="standingOrdersCsvInput"[^>]+accept="\.csv,text\/csv,\.xlsx,application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet"/);
  assert.match(html, /Upload Standing Orders File/);
  assert.match(html, /first worksheet with an Author column is used/);
  assert.doesNotMatch(html, /authorLimitSelect|Show\s*<select/);
  assert.match(html, /Loading top 100 authors/);
  assert.match(html, /id="includeAdditionalColumns"/);
  assert.match(html, /<input id="ignoreNewerTitles" type="checkbox">\s*Ignore titles less than a year old/);
  assert.match(html, /id="topAuthorsFilterToggle"[^>]+aria-expanded="true" aria-controls="topAuthorsFilterContent"/);
  assert.match(html, /class="top-authors-filter-chevron" aria-hidden="true">▼<\/span>/);
  assert.match(source, /filterToggle\.addEventListener\('click'/);
  assert.match(source, /filterContent\.hidden = expanded/);
  assert.ok(topFilterMarkup.includes('id="ignoreNewerTitles"'));
  assert.ok(topFilterMarkup.includes('id="includeAdditionalColumns"'));
  assert.match(html, /id="checkoutHistoryYears" type="number" min="1" step="1" value="1"/);
  assert.match(html, /<input id="onlyItemsAddedWithinWindow" type="checkbox" autocomplete="off">\s*Only include items added in this period/);
  assert.match(html, /When checked, only books added within this period and their checkouts are included/);
  assert.match(html, /<select id="averageCheckoutBasis" autocomplete="off">\s*<option value="total">Lifetime checkouts<\/option>\s*<option value="window" selected>Checkouts in selected window<\/option>/);
  assert.match(html, /Window used for average checkouts: last/);
  assert.match(html, /The window length controls the “Checkouts in Window” values/);
  assert.match(html, /id="averageCheckoutsHeader">Average Checkouts \(Lifetime\)/);
  assert.match(html, /data-sort="window_checkouts"[^>]*>Checkouts in Window/);
  assert.match(html, /class="additional-column"[^>]+hidden/);
  assert.match(html, /id="downloadTableBtn"[^>]+disabled/);
  assert.doesNotMatch(html, /id="downloadTopAuthorsBtn"|id="downloadComparisonBtn"/);
  assert.doesNotMatch(html, /id="authorsEarliestDate"|id="authorsLatestDate"/);
  assert.doesNotMatch(html, /authorSelectionSummary|author-selection-controls|author-selection-summary/);
  assert.match(html, /id="evaluateStandingOrdersBtn"[^>]+aria-expanded="false" aria-controls="standingOrdersEvaluationPanel">Evaluate Standing Orders<\/button>/);
  assert.match(html, /id="standingOrdersEvaluationPanel"[^>]+hidden/);
  assert.ok(html.indexOf('id="includeAdditionalColumns"') < html.indexOf('id="standingOrdersEvaluationPanel"'));
  assert.ok(html.indexOf('id="downloadTableBtn"') < html.indexOf('id="standingOrdersEvaluationPanel"'));
  assert.ok(html.indexOf('id="uploadStandingOrdersBtn"') > html.indexOf('id="standingOrdersEvaluationPanel"'));
  assert.match(html, /id="standingOrdersUploadHeading">1\. Upload standing-orders list<\/h4>/);
  assert.match(html, /id="standingOrdersThresholdHeading">2\. Set standing-order quantities<\/h4>/);
  assert.match(html, /id="minimumHeldItems" type="number" min="1" step="1" value="3"/);
  assert.doesNotMatch(html, /standingOrdersStageTwoHeading|stageThreeCheckoutYears|stageThreeMinimumHeldItems|stageThreeWindowChart|stageThreeThresholdTrack/);
  assert.doesNotMatch(html, /stageTwoLastYearTotalChart|stageTwoLastYearPerItemChart|stageTwoThreeYearPerItemChart/);
  assert.match(html, /id="bandSliderTrack"/);
  assert.match(html, /id="bandSliderChart"/);
  assert.match(html, /id="bandSliderLog" type="checkbox"/);
  assert.match(html, /id="bandSliderLegend"/);
  assert.doesNotMatch(html, /id="quantityRulesList"|id="addQuantityRule"|id="addBand"|id="removeBand"/);
  assert.match(html, /id="resetQuantityRules"/);
  assert.match(html, /id="standingOrdersThresholdStatus"[^>]+role="status" aria-live="polite"/);
  assert.match(html, /Drag the handles to set the minimum average checkouts per held item for 1 through 5 copies/);
  assert.match(html, /id="standingOrdersNormalizationHeading">3\. Normalize author names and combine duplicate rows<\/h4>/);
  assert.match(html, /Turn on normalization to combine rows with the same author name/);
  assert.match(html, /Possible name variants are suggestions only/);
  assert.ok(html.indexOf('id="standingOrdersUploadHeading"') < html.indexOf('id="standingOrdersThresholdHeading"'));
  assert.ok(html.indexOf('id="standingOrdersThresholdHeading"') < html.indexOf('id="standingOrdersNormalizationHeading"'));
  assert.match(html, /id="approveAllNormalizationMatches"[^>]+hidden>Approve All Matches<\/button>/);
  assert.match(html, /id="shouldBeInStandingOrdersHeader" class="comparison-recommendation-column" data-sort="recommended_copies"[^>]+hidden/);
  assert.match(html, /id="normalizeAuthorNames" type="checkbox"/);
  assert.match(html, /id="normalizationReviewPanel" class="normalization-review" hidden/);
  assert.match(html, /src="\/top-authors-normalization\.js"><\/script>[\s\S]*src="\/top-authors\.js"/);
  assert.match(source, /downloadButton\.addEventListener\('click', downloadTableCsv\)/);
  assert.match(source, /limit: 'all'/);
  assert.match(source, /params\.set\('ignoreNewerTitles', 'true'\)/);
  assert.match(source, /ignoreNewerTitlesCheckbox\.addEventListener\('change', loadTopAuthorsWithSort\)/);
  assert.match(source, /params\.set\('checkoutYears', String\(checkoutYears\)\)/);
  assert.match(source, /params\.set\('onlyItemsAddedWithinWindow', 'true'\)/);
  assert.match(source, /onlyItemsAddedWithinWindowCheckbox\.addEventListener\('change', loadTopAuthorsWithSort\)/);
  assert.match(source, /checkoutHistoryYearsInput\.addEventListener\('change', loadTopAuthorsWithSort\)/);
  assert.match(source, /const MAX_DISPLAYED_AUTHORS = 100/);
  assert.match(source, /displayedAuthorRows\.forEach/);
  assert.doesNotMatch(source, /displayAuthorLimit|authorLimitSelect/);
  assert.match(source, /rows\.filter\(row => !row\.missingFromResults\)\.slice\(0, MAX_DISPLAYED_AUTHORS\)/);
  assert.match(html, /id="standingOrdersThresholdScaleHelp" class="filter-help">Defaults: below 2 → 0 copies, 2 to under 3 → 1, 3 to under 6 → 2, 6 to under 7 → 3, 7 to under 8 → 4, and 8 or more → 5\./);
  assert.match(html, /id="recommendedAuthorCount" class="recommended-author-count" role="status" aria-live="polite"/);
  assert.match(html, /id="comparisonActionCounts" class="comparison-action-counts" role="status" aria-live="polite"/);
  assert.match(html, /id="standingOrderDistributionBar" class="standing-order-distribution-bar" aria-hidden="true"/);
  assert.match(html, /id="standingOrderDistributionLegend" class="standing-order-distribution-legend"/);
  assert.match(html, /id="standingOrderDistributionSummary" class="standing-order-distribution-summary" role="status" aria-live="polite"/);
  assert.match(source, /renderStandingOrderDistribution\(comparisonRows, hasStandingOrderList\)/);
  assert.match(html, /class="standing-orders-threshold"/);
  assert.match(html, /id="alreadyInStandingOrdersHeader" class="comparison-list-column" hidden/);
  assert.match(html, /id="standingOrdersBandHeader" class="comparison-list-column" hidden/);
  assert.match(source, /setupQuantityRulesEditor\(\)/);
  assert.match(source, /getRecommendedCopies\(averageCheckouts, rules\)/);
  assert.match(source, /approveAllNormalizationButton\.addEventListener\('click', approveAllNormalizationMatches\)/);
  assert.match(html, /<th id="averageCheckoutsHeader">Average Checkouts \(Lifetime\)<\/th>/);
});

test('top authors sends the added-date filter only when its checkbox is checked', async () => {
  const elements = {
    authorsResultsInfo: { textContent: '' },
    libraryFilterStatus: { textContent: '' },
    collectionFilterStatus: { textContent: '' },
    checkoutHistoryYears: { value: '3' },
    onlyItemsAddedWithinWindow: { checked: true },
    ignoreNewerTitles: { checked: false },
    downloadTableBtn: { disabled: true }
  };
  const requests = [];
  const requestContext = vm.createContext({
    document: {
      addEventListener() {},
      getElementById(id) { return elements[id] || null; }
    },
    URLSearchParams,
    console: { error() {} },
    fetch: async url => {
      requests.push(url);
      return {
        ok: true,
        async json() { return { authors: [], total_authors: 0 }; }
      };
    },
    requestParentFrameResize() {}
  });
  requestContext.window = requestContext;
  requestContext.window.location = { search: '' };
  vm.runInContext(standingOrdersSource, requestContext);
  vm.runInContext(source, requestContext);
  requestContext.displayTopAuthorsData = () => {};
  requestContext.updateSortIndicators = () => {};
  requestContext.updateFilterBadges = () => {};

  await requestContext.loadTopAuthorsWithSort();
  elements.onlyItemsAddedWithinWindow.checked = false;
  await requestContext.loadTopAuthorsWithSort();

  const checkedParams = new URLSearchParams(requests[0].split('?')[1]);
  const uncheckedParams = new URLSearchParams(requests[1].split('?')[1]);
  assert.equal(checkedParams.get('checkoutYears'), '3');
  assert.equal(checkedParams.has('stageThreeCheckoutYears'), false);
  assert.equal(checkedParams.get('onlyItemsAddedWithinWindow'), 'true');
  assert.equal(uncheckedParams.has('onlyItemsAddedWithinWindow'), false);
});

test('standing-orders evaluation toggle controls panel and table columns without losing uploaded list state', () => {
  const recommendationHeader = { hidden: true };
  const membershipHeader = { hidden: true };
  const bandHeader = { hidden: true };
  const recommendationCells = [{ hidden: true }];
  const comparisonCells = [{ hidden: true }, { hidden: true }];
  const panel = { hidden: true };
  const button = {
    textContent: 'Evaluate Standing Orders',
    attributes: {},
    setAttribute(name, value) {
      this.attributes[name] = value;
    }
  };
  const document = {
    addEventListener() {},
    getElementById(id) {
      if (id === 'evaluateStandingOrdersBtn') return button;
      if (id === 'standingOrdersEvaluationPanel') return panel;
      if (id === 'shouldBeInStandingOrdersHeader') return recommendationHeader;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === '#authorsResultsTable .comparison-recommendation-column') return recommendationCells;
      if (selector === '#authorsResultsTable .comparison-list-column') {
        return [membershipHeader, bandHeader, ...comparisonCells];
      }
      return [];
    }
  };
  const toggleContext = vm.createContext({ document, URLSearchParams, console });
  toggleContext.window = toggleContext;
  vm.runInContext(standingOrdersSource, toggleContext);
  vm.runInContext(source, toggleContext);
  toggleContext.syncStandingOrdersEvaluationVisibility();

  assert.equal(panel.hidden, true);
  assert.equal(button.attributes['aria-expanded'], 'false');
  assert.equal(recommendationHeader.hidden, true);

  vm.runInContext('standingOrdersEvaluationEnabled = true; hasStandingOrderList = true;', toggleContext);
  toggleContext.syncStandingOrdersEvaluationVisibility();
  assert.equal(panel.hidden, false);
  assert.equal(button.attributes['aria-expanded'], 'true');
  assert.equal(button.textContent, 'Close Standing Orders Evaluation');
  assert.equal(recommendationHeader.hidden, false);
  assert.equal(membershipHeader.hidden, false);
  assert.equal(bandHeader.hidden, false);
  assert.equal(recommendationCells[0].hidden, false);
  assert.equal(comparisonCells[0].hidden, false);

  vm.runInContext('standingOrdersEvaluationEnabled = false;', toggleContext);
  toggleContext.syncStandingOrdersEvaluationVisibility();
  assert.equal(panel.hidden, true);
  assert.equal(button.attributes['aria-expanded'], 'false');
  assert.equal(recommendationHeader.hidden, true);
  assert.equal(membershipHeader.hidden, true);
  assert.equal(comparisonCells[0].hidden, true);
  assert.equal(vm.runInContext('hasStandingOrderList', toggleContext), true);
});

test('approve all normalization matches approves every pending candidate across pages and persists aliases', () => {
  const storage = {
    value: null,
    getItem() { return this.value; },
    setItem(_key, value) { this.value = value; }
  };
  const authors = [];
  for (let index = 0; index < 51; index += 1) {
    authors.push(
      { catalog_author: `Test, Élise ${index}` },
      { catalog_author: `Test, Elise ${index}` }
    );
  }
  authors.push({ catalog_author: 'Unknown ??? Author' });

  const status = {
    textContent: '',
    classList: {
      classes: new Set(),
      add(value) { this.classes.add(value); },
      remove(value) { this.classes.delete(value); }
    }
  };
  context.document.getElementById = id => id === 'approveAllNormalizationStatus' ? status : null;
  context.window.localStorage = storage;
  context.__testAuthors = authors;
  context.__testStorage = storage;
  vm.runInContext(
    'normalizationAliasState = window.TopAuthorsNormalization.loadAliasState(__testStorage); currentAuthorsData = __testAuthors; hasStandingOrderList = false; standingOrderEntries = [];',
    context
  );
  let refreshed = false;
  context.displayTopAuthorsData = () => { refreshed = true; };

  const pending = context.TopAuthorsNormalization.buildReviewCandidates(authors, [], [], []);
  assert.equal(pending.length, 52);
  assert.ok(pending.some(candidate => candidate.flagged));

  context.approveAllNormalizationMatches();

  const savedState = context.TopAuthorsNormalization.loadAliasState(storage);
  assert.equal(savedState.aliases.length, 52);
  assert.equal(
    context.TopAuthorsNormalization.buildReviewCandidates(
      authors,
      [],
      savedState.aliases,
      savedState.dismissed
    ).length,
    0
  );
  assert.equal(refreshed, true);
  assert.match(status.textContent, /Approved all 52 pending name matches/);
  assert.equal(status.classList.classes.has('is-error'), false);
});

test('approve all normalization matches reports storage failures without applying partial state', () => {
  const storage = {
    getItem() { return null; },
    setItem() { throw new Error('storage unavailable'); }
  };
  const status = {
    textContent: '',
    classList: {
      classes: new Set(),
      add(value) { this.classes.add(value); },
      remove(value) { this.classes.delete(value); }
    }
  };
  context.document.getElementById = id => id === 'approveAllNormalizationStatus' ? status : null;
  context.window.localStorage = storage;
  context.__testAuthors = [
    { catalog_author: 'Treml, Renée' },
    { catalog_author: 'Treml, Renee' }
  ];
  vm.runInContext(
    'normalizationAliasState = { aliases: [], dismissed: [] }; currentAuthorsData = __testAuthors; hasStandingOrderList = false; standingOrderEntries = [];',
    context
  );
  let refreshed = false;
  context.displayTopAuthorsData = () => { refreshed = true; };

  context.approveAllNormalizationMatches();

  assert.deepEqual(
    JSON.parse(JSON.stringify(vm.runInContext('normalizationAliasState', context))),
    { aliases: [], dismissed: [] }
  );
  assert.equal(refreshed, false);
  assert.match(status.textContent, /Unable to approve all name matches: storage unavailable/);
  assert.equal(status.classList.classes.has('is-error'), true);
});
