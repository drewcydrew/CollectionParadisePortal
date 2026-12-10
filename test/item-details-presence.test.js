const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const itemDetailsScript = fs.readFileSync(
  path.join(__dirname, '..', 'public', 'item-details.js'),
  'utf8'
);

function createElement() {
  return {
    innerHTML: '',
    textContent: '',
    style: {},
    rows: [],
    insertRow() {
      const row = {
        cells: [],
        insertCell() {
          const cell = { textContent: '' };
          this.cells.push(cell);
          return cell;
        }
      };
      this.rows.push(row);
      return row;
    }
  };
}

function createPage(fetch) {
  const elements = new Map();
  const document = {
    documentElement: {},
    addEventListener() {},
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, createElement());
      return elements.get(id);
    }
  };
  const context = vm.createContext({
    document,
    fetch,
    console: { error() {} },
    MutationObserver: class {
      observe() {}
    }
  });
  vm.runInContext(itemDetailsScript, context);
  return { context, elements };
}

test('item details loads and displays title presence without depending on other page data', async () => {
  let requestedUrl;
  const { context, elements } = createPage(async url => {
    requestedUrl = url;
    return {
      ok: true,
      json: async () => ({
        availableItems: {
          items: [{
            item_barcode: '123',
            titlePresence: {
              availability: [{ libraryCode: 'Central', available: 4, onLoan: 2 }],
              checkoutHistory: [{ location: 'North', count: 9 }]
            }
          }]
        }
      })
    };
  });

  await context.loadTitlePresence('123');

  assert.equal(
    requestedUrl,
    '/api/results-by-barcodes?barcodes=123&includeTitlePresence=true'
  );
  assert.equal(elements.get('titleAvailabilityBody').rows[0].cells[0].textContent, 'Central');
  assert.equal(elements.get('titleAvailabilityBody').rows[0].cells[1].textContent, 4);
  assert.equal(elements.get('titleAvailabilityBody').rows[0].cells[2].textContent, 2);
  assert.equal(elements.get('titleCheckoutHistoryBody').rows[0].cells[0].textContent, 'North');
  assert.equal(elements.get('titleCheckoutHistoryBody').rows[0].cells[1].textContent, 9);
  assert.equal(elements.get('titleAvailabilityTableWrapper').style.display, 'block');
  assert.equal(elements.get('titleCheckoutHistoryTableWrapper').style.display, 'block');
});

test('item details shows empty/error states when title presence is unavailable', async t => {
  await t.test('no matching presence', async () => {
    const { context, elements } = createPage(async () => ({
      ok: true,
      json: async () => ({ availableItems: { items: [] } })
    }));

    await context.loadTitlePresence('123');

    assert.match(elements.get('titleAvailabilityInfo').textContent, /No current availability/);
    assert.match(elements.get('titleCheckoutHistoryInfo').textContent, /No historic checkout locations/);
  });

  await t.test('request failure', async () => {
    const { context, elements } = createPage(async () => ({ ok: false, status: 503 }));

    await context.loadTitlePresence('123');

    assert.match(elements.get('titleAvailabilityInfo').textContent, /Could not load title presence/);
    assert.match(elements.get('titleCheckoutHistoryInfo').textContent, /Could not load title presence/);
  });
});

test('item details loads metadata subjects once per distinct ISBN and separates each result', async () => {
  const requestedUrls = [];
  const { context, elements } = createPage(async url => {
    requestedUrls.push(url);
    const metadata = url.includes('9780000000001')
      ? { categories: ['History', '<script>alert(1)</script>'] }
      : { categories: ['Science'] };
    return { ok: true, json: async () => metadata };
  });

  await context.loadMetadataSubjects([
    { bib_marc_isbn: '978-0-000-00000-1' },
    { bib_marc_isbn: '9780000000001' },
    { bib_marc_isbn: '9780000000002' },
    { bib_marc_isbn: 'invalid' }
  ]);

  assert.deepEqual(requestedUrls.sort(), [
    '/api/book-metadata?isbn=9780000000001',
    '/api/book-metadata?isbn=9780000000002'
  ]);
  const html = elements.get('detailsMetadataSubjects').innerHTML;
  assert.match(html, /ISBN: 9780000000001/);
  assert.match(html, /ISBN: 9780000000002/);
  assert.match(html, /History/);
  assert.match(html, /Science/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.equal(elements.get('detailsMetadataSubjectsInfo').textContent, '');
});

test('item details shows empty ISBN, empty subjects, and per-ISBN lookup failures', async t => {
  await t.test('no valid ISBNs', async () => {
    const { context, elements } = createPage(async () => {
      throw new Error('No lookup should be made');
    });

    await context.loadMetadataSubjects([{ bib_marc_isbn: 'not-an-isbn' }]);

    assert.match(elements.get('detailsMetadataSubjectsInfo').textContent, /No valid ISBN/);
    assert.equal(elements.get('detailsMetadataSubjects').innerHTML, '');
  });

  await t.test('empty categories', async () => {
    const { context, elements } = createPage(async () => ({
      ok: true,
      json: async () => ({ categories: [] })
    }));

    await context.loadMetadataSubjects([{ bib_marc_isbn: '9780000000001' }]);

    assert.match(elements.get('detailsMetadataSubjects').innerHTML, /No metadata subjects found/);
  });

  await t.test('one lookup fails while another succeeds', async () => {
    const { context, elements } = createPage(async url => {
      if (url.includes('9780000000001')) return { ok: false, status: 503 };
      return { ok: true, json: async () => ({ categories: ['Art'] }) };
    });

    await context.loadMetadataSubjects([
      { bib_marc_isbn: '9780000000001' },
      { bib_marc_isbn: '9780000000002' }
    ]);

    const html = elements.get('detailsMetadataSubjects').innerHTML;
    assert.match(html, /Metadata lookup failed \(HTTP 503\)/);
    assert.match(html, /Art/);
  });
});
