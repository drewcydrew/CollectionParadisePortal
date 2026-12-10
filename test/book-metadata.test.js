const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');

const createBookMetadataRouter = require('../routes/book-metadata');

process.env.ISBNDB_API_KEY = 'test-isbndb-key';

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return data; },
  };
}

function booktopiaResponse({
  isbn,
  title = 'Booktopia title',
  author = 'Booktopia author',
  price = 16,
} = {}) {
  return {
    ok: true,
    status: 200,
    async text() {
      return `<script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org',
        '@type': ['Product', 'Book'],
        productID: isbn,
        name: title,
        author: [{ '@type': 'Person', name: author }],
        offers: [{
          '@type': 'Offer',
          price,
          priceCurrency: 'AUD',
          seller: { '@type': 'Organization', name: 'Booktopia' },
          url: `https://www.booktopia.com.au/${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${author.toLowerCase().replace(/[^a-z0-9]+/g, '-')}/book/${isbn}.html`,
        }],
      })}</script>`;
    },
  };
}

function createCache() {
  const values = new Map();
  return {
    get(key) { return values.get(key); },
    set(key, value) { values.set(key, value); },
  };
}

async function requestRoute({ path = '/', method = 'GET', body, fetchHandler, cache = createCache() }) {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url, options) => {
    fetchCalls.push({ url: String(url), options });
    return fetchHandler(String(url), options, fetchCalls.length - 1);
  };

  const app = express();
  app.use(express.json());
  app.use('/api/book-metadata', createBookMetadataRouter(null, null, cache));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const payload = body === undefined ? null : JSON.stringify(body);
    const address = server.address();
    const response = await new Promise((resolve, reject) => {
      const request = http.request({
        hostname: '127.0.0.1',
        port: address.port,
        path: `/api/book-metadata${path}`,
        method,
        headers: payload ? {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        } : undefined,
      }, result => {
        let responseBody = '';
        result.setEncoding('utf8');
        result.on('data', chunk => { responseBody += chunk; });
        result.on('end', () => resolve({
          status: result.statusCode,
          body: JSON.parse(responseBody),
        }));
      });
      request.on('error', reject);
      request.end(payload || undefined);
    });

    return { ...response, fetchCalls, cache };
  } finally {
    global.fetch = originalFetch;
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
}

test('ISBN lookup uses ISBNdb first and returns the normalized metadata structure', async () => {
  const response = await requestRoute({
    path: '/?isbn=978-0-14-103614-4&title=Ignored&author=Ignored',
    fetchHandler: async (url, options) => {
      assert.equal(url, 'https://api2.isbndb.com/book/9780141036144');
      assert.equal(options.headers.Authorization, 'test-isbndb-key');
      return jsonResponse({
        book: {
          title: 'Nineteen Eighty-Four',
          authors: ['George Orwell'],
          publisher: 'Penguin',
          date_published: '2008',
          synopsis: 'Description',
          pages: 336,
          subjects: ['Fiction'],
          language: 'en',
          image: 'https://example.test/cover.jpg',
          url: 'https://example.test/preview',
          prices: [{ price: 19.99, currency: 'USD' }],
        },
      });
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.fetchCalls.length, 1);
  assert.deepEqual(Object.keys(response.body), [
    'isbn', 'title', 'subtitle', 'authors', 'publisher', 'publishedDate',
    'description', 'pageCount', 'categories', 'language', 'coverUrl',
    'previewLink', '_source',
  ]);
  assert.equal(response.body.isbn, '9780141036144');
  assert.equal(response.body._source, 'isbndb');
  assert.equal(response.body.title, 'Nineteen Eighty-Four');
  assert.equal(response.body.prices, undefined);
});

test('ISBNdb miss falls back to Open Library but never uses supplied title', async () => {
  const response = await requestRoute({
    path: '/?isbn=9780000000002&title=Do+Not+Search',
    fetchHandler: async (url, _options, index) => {
      if (index === 0) {
        assert.equal(url, 'https://api2.isbndb.com/book/9780000000002');
        return jsonResponse({ error: 'not found' }, 404);
      }
      assert.match(url, /openlibrary\.org\/api\/books/);
      assert.doesNotMatch(url, /Do.Not.Search|search\.json/);
      return jsonResponse({});
    },
  });

  assert.equal(response.status, 404);
  assert.equal(response.fetchCalls.length, 2);
  assert.equal(response.body.isbn, '9780000000002');
});

test('ISBNdb miss uses the selected Open Library fallback', async () => {
  const response = await requestRoute({
    path: '/?isbn=9780000000003&source=openlibrary',
    fetchHandler: async (url, _options, index) => {
      if (index === 0) {
        assert.match(url, /api2\.isbndb\.com/);
        return jsonResponse({ error: 'unavailable' }, 503);
      }
      assert.match(url, /openlibrary\.org\/api\/books/);
      return jsonResponse({
        'ISBN:9780000000003': { title: 'Open Library fallback title' },
      });
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.fetchCalls.length, 2);
  assert.equal(response.body.title, 'Open Library fallback title');
  assert.equal(response.body._source, 'open_library');
});

test('ISBNdb miss uses the existing Open Library then Google fallback sequence', async () => {
  const response = await requestRoute({
    path: '/?isbn=9780000000004',
    fetchHandler: async (url, _options, index) => {
      if (index === 0) {
        assert.match(url, /api2\.isbndb\.com/);
        return jsonResponse({ error: 'not found' }, 404);
      }
      if (index === 1) {
        assert.match(url, /openlibrary\.org\/api\/books/);
        return jsonResponse({
          'ISBN:9780000000004': { title: 'Fallback Title' },
        });
      }
      assert.equal(new URL(url).searchParams.get('q'), 'Fallback Title');
      return jsonResponse({
        totalItems: 1,
        items: [{ volumeInfo: { title: 'Fallback Title', authors: ['Fallback Author'] } }],
      });
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.fetchCalls.length, 3);
  assert.equal(response.body.title, 'Fallback Title');
  assert.equal(response.body._source, 'google_books');
});

test('includePrice requests and returns ISBNdb prices for ISBN lookups', async () => {
  const prices = [
    {
      condition: 'Used',
      merchant: 'Alibris.com',
      currency: 'AUD',
      shipping: '4.49',
      price: '14.97',
      total: '19.46',
      link: 'https://www.alibris.com/booksearch.detail?invid=17934904204',
    },
    {
      condition: 'New',
      merchant: 'Alibris.com',
      currency: 'AUD',
      shipping: '4.49',
      price: '57.60',
      total: '62.09',
      link: 'https://www.alibris.com/booksearch.detail?invid=19092225344',
    },
  ];
  const response = await requestRoute({
    path: '/?isbn=9780141036144&includePrice=true',
    fetchHandler: async (url, _options, index) => {
      if (index === 1) {
        assert.equal(url, 'https://www.booktopia.com.au/isbndb-price-title-george-orwell/book/9780141036144.html');
        return booktopiaResponse({
          isbn: '9780141036144',
          title: 'ISBNdb price title',
          author: 'George Orwell',
          price: 31.95,
        });
      }
      const isbnDbUrl = new URL(url);
      assert.equal(isbnDbUrl.origin, 'https://api2.isbndb.com');
      assert.equal(isbnDbUrl.pathname, '/book/9780141036144');
      assert.equal(isbnDbUrl.searchParams.get('with_prices'), 'true');
      return jsonResponse({
        book: {
          title: 'ISBNdb price title',
          authors: ['George Orwell'],
          prices,
        },
      });
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.fetchCalls.length, 2);
  assert.equal(response.body._source, 'isbndb');
  assert.deepEqual(response.body.supplier, {
    currency: 'AUD',
    price: 31.95,
    priceAUD: 31.95,
    purchaseLink: 'https://www.booktopia.com.au/isbndb-price-title-george-orwell/book/9780141036144.html',
    condition: 'New',
    merchant: 'Booktopia',
  });
  assert.deepEqual(response.body.alternatesuppliers, [
    {
      currency: 'AUD',
      price: 57.6,
      priceAUD: 57.6,
      purchaseLink: prices[1].link,
      condition: 'New',
      merchant: 'Alibris.com',
    },
    {
      currency: 'AUD',
      price: 14.97,
      priceAUD: 14.97,
      purchaseLink: prices[0].link,
      condition: 'Used',
      merchant: 'Alibris.com',
    },
  ]);
  assert.equal(response.body.prices, undefined);
});

test('includePrice prefers a New AUD listing over earlier New foreign-currency and used listings', async () => {
  const prices = [
    {
      condition: 'Used',
      currency: 'AUD',
      merchant: 'Australian Used Books',
      price: 9.5,
      link: 'https://used.example/book',
    },
    {
      condition: 'New',
      currency: 'USD',
      merchant: 'US Books',
      price: 14,
      link: 'https://us.example/book',
    },
    {
      condition: 'New',
      currency: 'aud',
      merchant: 'Australian Books',
      price: 24.95,
      link: 'https://au.example/book',
    },
    {
      condition: 'New',
      currency: 'GBP',
      merchant: 'UK Books',
      price: 18,
      link: 'https://uk.example/book',
    },
  ];
  const response = await requestRoute({
    path: '/?isbn=9780000000012&includePrice=true',
    fetchHandler: async () => jsonResponse({ book: { title: 'Currency priority', prices } }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(response.body.supplier, {
    currency: 'AUD',
    price: 24.95,
    priceAUD: 24.95,
    purchaseLink: 'https://au.example/book',
    condition: 'New',
    merchant: 'Australian Books',
  });
  assert.deepEqual(response.body.alternatesuppliers.map(price => price.currency), ['AUD', 'USD', 'GBP']);
  assert.deepEqual(response.body.alternatesuppliers.map(price => price.price), [9.5, 14, 18]);
});

test('includePrice prefers a New foreign-currency listing to a Used AUD listing when no New AUD exists', async () => {
  const response = await requestRoute({
    path: '/?isbn=9780000000013&includePrice=true',
    fetchHandler: async () => jsonResponse({
      book: {
        title: 'New foreign listing',
        prices: [
          {
            condition: 'Used',
            currency: 'AUD',
            price: 10,
            link: 'https://used-au.example/book',
          },
          {
            condition: 'New',
            currency: 'USD',
            price: 15,
            link: 'https://new-us.example/book',
          },
        ],
      },
    }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(response.body.supplier, {
    currency: 'USD',
    price: 15,
    priceAUD: 15,
    purchaseLink: 'https://new-us.example/book',
    condition: 'New',
    merchant: null,
  });
  assert.deepEqual(response.body.alternatesuppliers.map(price => price.currency), ['AUD']);
});

test('includePrice selects the first valid listing when there is no New listing', async () => {
  const response = await requestRoute({
    path: '/?isbn=9780000000008&includePrice=true',
    fetchHandler: async () => jsonResponse({
      book: {
        title: 'Used listings only',
        prices: [
          {
            condition: 'Used',
            merchant: 'Merchant One',
            currency: 'USD',
            price: '14.97',
            link: 'https://merchant-one.example/book',
          },
          {
            condition: 'Used - Good',
            merchant: 'Merchant Two',
            currency: 'EUR',
            price: 17,
            link: 'https://merchant-two.example/book',
          },
        ],
      },
    }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(response.body.supplier, {
    currency: 'USD',
    price: 14.97,
    priceAUD: 14.97,
    purchaseLink: 'https://merchant-one.example/book',
    condition: 'Used',
    merchant: 'Merchant One',
  });
  assert.deepEqual(response.body.alternatesuppliers, [{
    currency: 'EUR',
    price: 17,
    priceAUD: 17,
    purchaseLink: 'https://merchant-two.example/book',
    condition: 'Used - Good',
    merchant: 'Merchant Two',
  }]);
});

test('includePrice returns empty legacy supplier fields when ISBNdb prices are invalid', async () => {
  const response = await requestRoute({
    path: '/?isbn=9780000000009&includePrice=true',
    fetchHandler: async () => jsonResponse({
      book: {
        title: 'Invalid price listing',
        prices: [
          { condition: 'New', currency: 'AUD', price: 'not-a-price', link: 'https://merchant.example/book' },
          { condition: 'Used', currency: 'AUD', price: '12.50', link: '/relative/book' },
          { condition: 'Used', price: 8.25 },
          { condition: 'New', currency: 'unknown', price: 11.25, link: 'https://merchant.example/unknown-currency' },
        ],
      },
    }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(response.body.supplier, {
    currency: null,
    price: null,
    priceAUD: null,
    purchaseLink: null,
  });
  assert.deepEqual(response.body.alternatesuppliers, []);
});

test('includePrice preserves ISBNdb prices in raw mode', async () => {
  const payload = {
    book: {
      title: 'Raw ISBNdb price title',
      prices: [{ price: 24.95, currency: 'USD' }],
    },
  };
  const response = await requestRoute({
    path: '/?isbn=9780000000006&includePrice=1&raw=true',
    fetchHandler: async url => {
      assert.equal(new URL(url).searchParams.get('with_prices'), 'true');
      return jsonResponse(payload);
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.fetchCalls.length, 1);
  assert.deepEqual(response.body, { ...payload, _source: 'isbndb' });
});

test('includePrice requests full ISBNdb details and prices after title search', async () => {
  const response = await requestRoute({
    path: '/?title=Title+Only&includePrice=true',
    fetchHandler: async (url, _options, index) => {
      if (index === 0) {
        assert.match(url, /api2\.isbndb\.com\/books\//);
        assert.equal(new URL(url).searchParams.get('with_prices'), null);
        return jsonResponse({ books: [{ title: 'Title Only', isbn13: '9780007525492' }] });
      }
      if (index === 2) {
        assert.equal(
          url,
          'https://www.booktopia.com.au/title-only-full-record-test-author/book/9780007525492.html'
        );
        return booktopiaResponse({
          isbn: '9780007525492',
          title: 'Title Only Full Record',
          author: 'Test Author',
          price: 15.25,
        });
      }
      const detailUrl = new URL(url);
      assert.equal(detailUrl.pathname, '/book/9780007525492');
      assert.equal(detailUrl.searchParams.get('with_prices'), 'true');
      return jsonResponse({
        book: {
          title: 'Title Only Full Record',
          authors: ['Test Author'],
          prices: [{
            condition: 'New',
            currency: 'AUD',
            price: 12.5,
            link: 'https://merchant.example/title-only',
          }],
        },
      });
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.fetchCalls.length, 3);
  assert.equal(response.body.title, 'Title Only Full Record');
  assert.equal(response.body.isbn, '9780007525492');
  assert.deepEqual(response.body.supplier, {
    currency: 'AUD',
    price: 15.25,
    priceAUD: 15.25,
    purchaseLink: 'https://www.booktopia.com.au/title-only-full-record-test-author/book/9780007525492.html',
    condition: 'New',
    merchant: 'Booktopia',
  });
  assert.equal(response.body.alternatesuppliers[0].price, 12.5);
});

test('bulk ISBN lookups pass includePrice through to ISBNdb', async () => {
  const response = await requestRoute({
    method: 'POST',
    path: '/bulk',
    body: {
      includePrice: true,
      entries: [{ isbn: '9780007525492' }],
    },
    fetchHandler: async (url, _options, index) => {
      if (index === 1) {
        assert.equal(
          url,
          'https://www.booktopia.com.au/bulk-isbndb-price-title-test-author/book/9780007525492.html'
        );
        return booktopiaResponse({
          isbn: '9780007525492',
          title: 'Bulk ISBNdb price title',
          author: 'Test Author',
          price: 22.75,
        });
      }
      assert.equal(new URL(url).searchParams.get('with_prices'), 'true');
      return jsonResponse({
        book: {
          title: 'Bulk ISBNdb price title',
          authors: ['Test Author'],
          prices: [{
            condition: 'New',
            currency: 'AUD',
            price: 18.5,
            link: 'https://bulk-merchant.example/book',
          }],
        },
      });
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.found, 1);
  assert.equal(response.fetchCalls.length, 2);
  assert.deepEqual(response.body.results[0].data.supplier, {
    currency: 'AUD',
    price: 22.75,
    priceAUD: 22.75,
    purchaseLink: 'https://www.booktopia.com.au/bulk-isbndb-price-title-test-author/book/9780007525492.html',
    condition: 'New',
    merchant: 'Booktopia',
  });
  assert.equal(response.body.results[0].data.alternatesuppliers[0].price, 18.5);
});

test('title and optional author use the highest-ranked ISBNdb result first', async () => {
  const response = await requestRoute({
    path: '/?title=The+Hobbit&author=J.R.R.+Tolkien&includePrice=1&source=google',
    fetchHandler: async (url, options, index) => {
      if (index === 2) {
        assert.equal(
          url,
          'https://www.booktopia.com.au/the-hobbit-full-record-j-r-r-tolkien/book/9780007525492.html'
        );
        return booktopiaResponse({
          isbn: '9780007525492',
          title: 'The Hobbit Full Record',
          author: 'J. R. R. Tolkien',
          price: 19.95,
        });
      }
      const isbnDbUrl = new URL(url);
      assert.equal(isbnDbUrl.origin, 'https://api2.isbndb.com');
      assert.equal(options.headers.Authorization, 'test-isbndb-key');
      if (isbnDbUrl.pathname === '/books/The%20Hobbit') {
        assert.equal(isbnDbUrl.searchParams.get('column'), 'title');
        assert.equal(isbnDbUrl.searchParams.get('pageSize'), '10');
        assert.equal(isbnDbUrl.searchParams.get('with_prices'), null);
        return jsonResponse({
          books: [
            {
              title: 'The Hobbit',
              authors: ['Someone Else'],
              isbn13: '9780000000001',
            },
            {
              title: 'The Hobbit',
              authors: ['J. R. R. Tolkien'],
              isbn13: '9780007525492',
            },
          ],
        });
      }
      assert.equal(isbnDbUrl.pathname, '/book/9780007525492');
      assert.equal(isbnDbUrl.searchParams.get('with_prices'), 'true');
      return jsonResponse({
        book: {
          title: 'The Hobbit Full Record',
          isbn13: '9780007525492',
          authors: ['J. R. R. Tolkien'],
          prices: [{
            condition: 'New',
            currency: 'AUD',
            price: '21.50',
            merchant: 'ISBNdb Merchant',
            link: 'https://merchant.example/hobbit',
          }],
        },
      });
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.fetchCalls.length, 3);
  assert.equal(response.body._source, 'isbndb');
  assert.equal(response.body.title, 'The Hobbit Full Record');
  assert.equal(response.body.isbn, '9780007525492');
  assert.deepEqual(response.body.supplier, {
    currency: 'AUD',
    price: 19.95,
    priceAUD: 19.95,
    purchaseLink: 'https://www.booktopia.com.au/the-hobbit-full-record-j-r-r-tolkien/book/9780007525492.html',
    condition: 'New',
    merchant: 'Booktopia',
  });
  assert.equal(response.body.alternatesuppliers[0].price, 21.5);
});

test('title and optional author fall back to Google when ISBNdb has no result', async () => {
  const response = await requestRoute({
    path: '/?title=The+Hobbit&author=J.R.R.+Tolkien',
    fetchHandler: async (url, _options, index) => {
      if (index === 0) {
        assert.match(url, /api2\.isbndb\.com\/books\//);
        return jsonResponse({ books: [] });
      }
      assert.equal(new URL(url).searchParams.get('q'), 'The Hobbit');
      return jsonResponse({
        totalItems: 2,
        items: [
          { volumeInfo: { title: 'A Hobbit Companion', authors: ['Someone Else'] } },
          {
            volumeInfo: {
              title: 'The Hobbit',
              authors: ['J. R. R. Tolkien'],
              industryIdentifiers: [{ type: 'ISBN_13', identifier: '9780007525492' }],
            },
          },
        ],
      });
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.title, 'The Hobbit');
  assert.equal(response.body.isbn, '9780007525492');
  assert.equal(response.body.relevance_score, undefined);
});

test('title search ignores ISBNdb candidates without an ISBN and falls back', async () => {
  const response = await requestRoute({
    path: '/?title=Book+Without+ISBN&source=google',
    fetchHandler: async (url, _options, index) => {
      if (index === 0) {
        return jsonResponse({ books: [{ title: 'Book Without ISBN', authors: ['Author'] }] });
      }
      assert.match(url, /googleapis\.com\/books\/v1\/volumes/);
      return jsonResponse({ items: [{ volumeInfo: { title: 'Book Without ISBN' } }] });
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.fetchCalls.length, 2);
  assert.equal(response.body._source, 'google_books');
});

test('title search falls back when the selected ISBNdb detail request fails', async () => {
  const response = await requestRoute({
    path: '/?title=Detail+Failure&source=google',
    fetchHandler: async (url, _options, index) => {
      if (index === 0) {
        return jsonResponse({ books: [{ title: 'Detail Failure', isbn13: '9780000000012' }] });
      }
      if (index === 1) {
        assert.equal(new URL(url).pathname, '/book/9780000000012');
        return jsonResponse({ error: 'unavailable' }, 503);
      }
      return jsonResponse({
        items: [{ volumeInfo: { title: 'Detail Failure fallback' } }],
      });
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.fetchCalls.length, 3);
  assert.equal(response.body.title, 'Detail Failure fallback');
  assert.equal(response.body._source, 'google_books');
});

test('title search falls back to the configured provider when ISBNdb is unavailable', async () => {
  const response = await requestRoute({
    path: '/?title=Parable+of+the+Sower&source=google',
    fetchHandler: async (url, _options, index) => {
      if (index === 0) {
        assert.match(url, /api2\.isbndb\.com\/books\//);
        throw new Error('ISBNdb unavailable');
      }
      assert.equal(new URL(url).searchParams.get('q'), 'Parable of the Sower');
      return jsonResponse({
        items: [{ volumeInfo: { title: 'Parable of the Sower', authors: ['Octavia E. Butler'] } }],
      });
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.fetchCalls.length, 2);
  assert.equal(response.body.title, 'Parable of the Sower');
  assert.equal(response.body._source, 'google_books');
});

test('raw title lookup returns the selected ISBNdb record without normalization', async () => {
  const book = { title: 'Raw ISBNdb result', isbn13: '9780000000010' };
  const details = {
    title: 'Raw ISBNdb full result',
    isbn13: '9780000000010',
    authors: ['Test Author'],
    prices: [{ condition: 'New', price: '12.50', link: 'https://merchant.example/raw' }],
  };
  const response = await requestRoute({
    path: '/?title=Raw+ISBNdb+result&includePrice=true&raw=true',
    fetchHandler: async (url, _options, index) => {
      const isbnDbUrl = new URL(url);
      if (index === 0) return jsonResponse({ books: [book] });
      assert.equal(isbnDbUrl.pathname, '/book/9780000000010');
      assert.equal(isbnDbUrl.searchParams.get('with_prices'), 'true');
      return jsonResponse({ book: details });
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.fetchCalls.length, 2);
  assert.deepEqual(response.body, { book: details, _source: 'isbndb' });
});

test('title lookup falls back to Open Library and selects one result', async () => {
  const response = await requestRoute({
    path: '/?title=Kindred&author=Octavia+Butler',
    fetchHandler: async (url, _options, index) => {
      if (index === 0) return jsonResponse({ books: [] });
      if (index === 1) return jsonResponse({ totalItems: 0, items: [] });
      assert.match(url, /openlibrary\.org\/search\.json/);
      return jsonResponse({ docs: [{
        title: 'Kindred',
        author_name: ['Octavia E. Butler'],
        isbn: ['9780807083697'],
        first_publish_year: 1979,
      }] });
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.title, 'Kindred');
  assert.equal(response.body._source, 'open_library');
});

test('Google failures fall back to Open Library', async () => {
  const response = await requestRoute({
    path: '/?title=Parable+of+the+Sower',
    fetchHandler: async (url, _options, index) => {
      if (index === 0) {
        assert.match(url, /api2\.isbndb\.com\/books\//);
        return jsonResponse({ books: [] });
      }
      if (index === 1) {
        assert.equal(new URL(url).searchParams.get('q'), 'Parable of the Sower');
        throw new Error('Google unavailable');
      }
      assert.match(url, /openlibrary\.org\/search\.json/);
      return jsonResponse({ docs: [{ title: 'Parable of the Sower', author_name: ['Octavia E. Butler'] }] });
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.body._source, 'open_library');
});

test('forced Open Library raw mode returns the selected provider record', async () => {
  const response = await requestRoute({
    path: '/?title=Kindred&source=openlibrary&raw=true',
    fetchHandler: async (url, _options, index) => {
      if (index === 0) return jsonResponse({ books: [] });
      assert.match(url, /openlibrary\.org\/search\.json/);
      return jsonResponse({ docs: [{ key: '/works/OL123W', title: 'Kindred', author_name: ['Octavia Butler'] }] });
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.fetchCalls.length, 2);
  assert.equal(response.body.key, '/works/OL123W');
  assert.equal(response.body._source, 'open_library');
});

test('bulk supports mixed entries, preserves order, and reports invalid entries', async () => {
  const response = await requestRoute({
    path: '/bulk',
    method: 'POST',
    body: {
      source: 'google',
      entries: [
        { isbn: '9780141036144', title: 'Ignored' },
        { title: 'Dune', author: 'Frank Herbert' },
        { author: 'Author Only' },
      ],
    },
    fetchHandler: async url => {
      if (url.includes('api2.isbndb.com')) {
        return jsonResponse({ error: 'not found' }, 404);
      }
      const query = new URL(url).searchParams.get('q');
      if (query === 'isbn:9780141036144') {
        return jsonResponse({ items: [{ volumeInfo: { title: 'Nineteen Eighty-Four' } }] });
      }
      assert.equal(query, 'Dune');
      return jsonResponse({ items: [{ volumeInfo: { title: 'Dune', authors: ['Frank Herbert'] } }] });
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.total, 3);
  assert.equal(response.body.found, 2);
  assert.equal(response.body.notFound, 1);
  assert.equal(response.body.results[0].lookupType, 'isbn');
  assert.equal(response.body.results[1].lookupType, 'title');
  assert.equal(response.body.results[2].found, false);
  assert.match(response.body.results[2].error, /isbn or title is required/);
});

test('GET bulk supports repeated aligned query parameters and lookup options', async () => {
  const response = await requestRoute({
    path: '/bulk?title=Dune&title=Kindred&author=&author=Octavia+Butler&source=google',
    fetchHandler: async url => {
      if (url.includes('api2.isbndb.com')) return jsonResponse({ books: [] });
      const query = new URL(url).searchParams.get('q');
      assert.ok(['Dune', 'Kindred'].includes(query));
      const title = query;
      return jsonResponse({ items: [{ volumeInfo: { title, authors: [] } }] });
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.total, 2);
  assert.equal(response.body.found, 2);
  assert.equal(response.body.notFound, 0);
  assert.deepEqual(response.body.results.map(result => result.data.title), ['Dune', 'Kindred']);
  assert.equal(response.body.results[0].data._source, 'google_books');
  assert.equal(response.body.results[1].author, 'Octavia Butler');
});

test('GET bulk rejects missing, mismatched, and over-limit query entries', async () => {
  const unusedFetch = async () => { throw new Error('fetch should not be called'); };
  const missing = await requestRoute({ path: '/bulk', fetchHandler: unusedFetch });
  const mismatched = await requestRoute({
    path: '/bulk?title=Dune&title=Kindred&author=Frank+Herbert',
    fetchHandler: unusedFetch,
  });
  const params = new URLSearchParams();
  for (let index = 0; index < 51; index += 1) params.append('title', `Book ${index}`);
  const overLimit = await requestRoute({ path: `/bulk?${params}`, fetchHandler: unusedFetch });

  assert.equal(missing.status, 400);
  assert.equal(mismatched.status, 400);
  assert.match(mismatched.body.error, /matching lengths/);
  assert.equal(overLimit.status, 400);
  assert.equal(overLimit.body.received, 51);
  assert.equal(missing.fetchCalls.length + mismatched.fetchCalls.length + overLimit.fetchCalls.length, 0);
});

test('successful GET and bulk lookups share canonical cache entries', async () => {
  const cache = createCache();
  let fetchCount = 0;
  const fetchHandler = async url => {
    fetchCount += 1;
    if (url.includes('api2.isbndb.com')) return jsonResponse({ books: [] });
    return jsonResponse({ items: [{ volumeInfo: { title: 'Dune', authors: ['Frank Herbert'] } }] });
  };

  const first = await requestRoute({
    path: '/?title=Dune&author=Frank+Herbert&source=google',
    cache,
    fetchHandler,
  });
  const second = await requestRoute({
    path: '/bulk',
    method: 'POST',
    body: { source: 'google', entries: [{ title: 'Dune', author: 'Frank Herbert' }] },
    cache,
    fetchHandler,
  });

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(fetchCount, 2);
  assert.equal(second.body.results[0].data.title, 'Dune');
});

test('rejects author-only GET requests and invalid sources', async () => {
  const unusedFetch = async () => { throw new Error('fetch should not be called'); };
  const authorOnly = await requestRoute({ path: '/?author=Tolkien', fetchHandler: unusedFetch });
  const invalidSource = await requestRoute({ path: '/?title=The+Hobbit&source=other', fetchHandler: unusedFetch });

  assert.equal(authorOnly.status, 400);
  assert.equal(invalidSource.status, 400);
});

test('rejects bulk requests over 50 entries before calling a provider', async () => {
  const response = await requestRoute({
    path: '/bulk',
    method: 'POST',
    body: { entries: Array.from({ length: 51 }, (_, index) => ({ title: `Book ${index}` })) },
    fetchHandler: async () => { throw new Error('fetch should not be called'); },
  });

  assert.equal(response.status, 400);
  assert.equal(response.fetchCalls.length, 0);
  assert.equal(response.body.received, 51);
});