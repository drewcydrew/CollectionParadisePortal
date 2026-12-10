const assert = require('node:assert/strict');
const http = require('node:http');
const { describe, it } = require('node:test');
const express = require('express');

const createIsbnMetadataRouter = require('../routes/isbn-metadata');

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    async json() { return data; },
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
  app.use('/api/isbn-metadata', createIsbnMetadataRouter(null, null, cache));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const payload = body === undefined ? null : JSON.stringify(body);
    const response = await new Promise((resolve, reject) => {
      const request = http.request({
        hostname: '127.0.0.1',
        port: server.address().port,
        path: `/api/isbn-metadata${path}`,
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

describe('ISBN metadata route', { concurrency: false }, () => {
  it('uses ISBNdb for a single lookup even when a legacy Google source is requested', async () => {
    const originalApiKey = process.env.ISBNDB_API_KEY;
    process.env.ISBNDB_API_KEY = 'test-isbndb-key';

    try {
      const response = await requestRoute({
        path: '/?isbn=978-0-14-103614-4&source=google',
        fetchHandler: async (url, options) => {
          assert.equal(url, 'https://api2.isbndb.com/book/9780141036144');
          assert.equal(options.headers.Authorization, 'test-isbndb-key');
          return jsonResponse({
            book: {
              title: 'Nineteen Eighty-Four',
              authors: ['George Orwell'],
              publisher: 'Penguin',
              synopsis: 'ISBNdb description',
            },
          });
        },
      });

      assert.equal(response.status, 200);
      assert.equal(response.fetchCalls.length, 1);
      assert.equal(response.body.isbn, '9780141036144');
      assert.equal(response.body._source, 'isbndb');
      assert.equal(response.body.title, 'Nineteen Eighty-Four');
      assert.equal(response.body.description, 'ISBNdb description');
    } finally {
      if (originalApiKey === undefined) delete process.env.ISBNDB_API_KEY;
      else process.env.ISBNDB_API_KEY = originalApiKey;
    }
  });

  it('preserves the raw ISBNdb response when requested', async () => {
    const originalApiKey = process.env.ISBNDB_API_KEY;
    process.env.ISBNDB_API_KEY = 'test-isbndb-key';
    const rawBook = { book: { title: 'Raw title', authors: ['Author'] } };

    try {
      const response = await requestRoute({
        path: '/?isbn=9780141036144&source=openlibrary&raw=true',
        fetchHandler: async url => {
          assert.equal(url, 'https://api2.isbndb.com/book/9780141036144');
          return jsonResponse(rawBook);
        },
      });

      assert.equal(response.status, 200);
      assert.equal(response.fetchCalls.length, 1);
      assert.deepEqual(response.body, { ...rawBook, _source: 'isbndb' });
    } finally {
      if (originalApiKey === undefined) delete process.env.ISBNDB_API_KEY;
      else process.env.ISBNDB_API_KEY = originalApiKey;
    }
  });

  it('uses ISBNdb for bulk lookups even when a legacy Open Library source is requested', async () => {
    const originalApiKey = process.env.ISBNDB_API_KEY;
    process.env.ISBNDB_API_KEY = 'test-isbndb-key';

    try {
      const response = await requestRoute({
        method: 'POST',
        path: '/bulk',
        body: { isbns: ['9780141036144'], source: 'openlibrary' },
        fetchHandler: async (url, options) => {
          assert.equal(url, 'https://api2.isbndb.com/book/9780141036144');
          assert.equal(options.headers.Authorization, 'test-isbndb-key');
          return jsonResponse({ book: { title: 'Bulk ISBNdb title' } });
        },
      });

      assert.equal(response.status, 200);
      assert.equal(response.fetchCalls.length, 1);
      assert.equal(response.body.found, 1);
      assert.equal(response.body.results[0].data._source, 'isbndb');
      assert.equal(response.body.results[0].data.title, 'Bulk ISBNdb title');
    } finally {
      if (originalApiKey === undefined) delete process.env.ISBNDB_API_KEY;
      else process.env.ISBNDB_API_KEY = originalApiKey;
    }
  });

  it('returns a bulk not-found result when ISBNdb has no matching book', async () => {
    const originalApiKey = process.env.ISBNDB_API_KEY;
    process.env.ISBNDB_API_KEY = 'test-isbndb-key';

    try {
      const response = await requestRoute({
        method: 'POST',
        path: '/bulk',
        body: { isbns: ['9780141036144'] },
        fetchHandler: async url => {
          assert.equal(url, 'https://api2.isbndb.com/book/9780141036144');
          return jsonResponse({ error: 'not found' }, 404);
        },
      });

      assert.equal(response.status, 200);
      assert.equal(response.fetchCalls.length, 1);
      assert.equal(response.body.found, 0);
      assert.equal(response.body.notFound, 1);
      assert.equal(response.body.results[0].data, null);
    } finally {
      if (originalApiKey === undefined) delete process.env.ISBNDB_API_KEY;
      else process.env.ISBNDB_API_KEY = originalApiKey;
    }
  });
});
