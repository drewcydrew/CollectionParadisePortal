const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');

const TABLES = {
  SEARCHTABLE: 'bookdatadev',
  ISBNTABLE: 'isbndata',
};

async function postSearch(body, queryHandler) {
  const routePath = require.resolve('../routes/acquisitions-search');
  delete require.cache[routePath];
  const createAcquisitionsSearchRouter = require(routePath);
  const calls = [];
  const pool = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      return queryHandler(sql, params, calls.length - 1);
    },
  };

  const app = express();
  app.use(express.json());
  app.use('/api/acquisitions-search', createAcquisitionsSearchRouter(pool, TABLES));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    const payload = JSON.stringify(body);
    const response = await new Promise((resolve, reject) => {
      const request = http.request({
        hostname: '127.0.0.1',
        port: address.port,
        path: '/api/acquisitions-search',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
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
      request.end(payload);
    });

    return { ...response, calls };
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
}

test('title-only fallback uses a normalized exact-or-prefix phrase', async () => {
  const response = await postSearch({ entries: [{ title: '  The  wolf-tree / ' }] }, async () => ({ rows: [] }));

  assert.equal(response.status, 200);
  assert.equal(response.calls.length, 1);
  assert.match(response.calls[0].sql, /TRIM\(REGEXP_REPLACE\(LOWER\(COALESCE\(catalog_title, ''\)\), '\[\^\[:alnum:\]\]\+', ' ', 'g'\)\) = \$1/);
  assert.match(response.calls[0].sql, /LIKE \(\$1 \|\| ' %'\)/);
  assert.doesNotMatch(response.calls[0].sql, /catalog_author/);
  assert.deepEqual(response.calls[0].params, ['the wolf tree']);
});

test('title and comma-formatted author require all meaningful author words', async () => {
  const matchedRow = {
    item_barcode: '1001',
    catalog_title: 'Great Book',
    catalog_author: 'John A. Smith',
    item_status: 'AVAILABLE',
  };
  const response = await postSearch({
    entries: [{ title: 'Great Book', author: 'Smith, John, A.' }],
    libraryCode: 'MAIN',
    collectionCode: 'FIC,NF',
  }, async () => ({ rows: [matchedRow] }));

  assert.equal(response.status, 200);
  assert.equal(response.calls.length, 1);
  assert.match(response.calls[0].sql, /LOWER\(catalog_author\) ILIKE \$2/);
  assert.match(response.calls[0].sql, /LOWER\(catalog_author\) ILIKE \$3/);
  assert.match(response.calls[0].sql, /item_library_code ILIKE \$4/);
  assert.match(response.calls[0].sql, /item_collection IN \(\$5, \$6\)/);
  assert.deepEqual(response.calls[0].params, [
    'great book', '%smith%', '%john%', '%MAIN%', 'FIC', 'NF',
  ]);
  assert.equal(response.body.matchSummary.author_title, 1);
  assert.equal(response.body.results[0].matchType, 'author_title');
});

test('author-only entries use the fallback search', async () => {
  const response = await postSearch({ entries: [{ author: 'Ursula Le Guin' }] }, async () => ({
    rows: [{
      item_barcode: '2002',
      catalog_title: 'A Wizard of Earthsea',
      catalog_author: 'Le Guin, Ursula K.',
      item_status: 'AVAILABLE',
    }],
  }));

  assert.equal(response.status, 200);
  assert.equal(response.calls.length, 1);
  assert.doesNotMatch(response.calls[0].sql, /catalog_title/);
  assert.match(response.calls[0].sql, /LOWER\(catalog_author\) ILIKE \$1/);
  assert.match(response.calls[0].sql, /LOWER\(catalog_author\) ILIKE \$2/);
  assert.match(response.calls[0].sql, /LOWER\(catalog_author\) ILIKE \$3/);
  assert.deepEqual(response.calls[0].params, ['%ursula%', '%le%', '%guin%']);
  assert.equal(response.body.matchSummary.author_title, 1);
});

test('successful ISBN lookup remains authoritative when author is supplied', async () => {
  const response = await postSearch({
    entries: [{ isbn: '978-0-123456-47-2', title: 'Wrong Title', author: 'Wrong Author' }],
  }, async (sql, _params, callIndex) => {
    if (callIndex === 0) {
      assert.match(sql, /FROM isbndata/);
      return { rows: [{ item_barcode: '3003', bib_marc_isbn: '9780123456472' }] };
    }

    assert.match(sql, /item_barcode IN \(\$1\)/);
    assert.doesNotMatch(sql, /catalog_title|catalog_author/);
    return { rows: [{ item_barcode: '3003', item_status: 'AVAILABLE' }] };
  });

  assert.equal(response.status, 200);
  assert.equal(response.calls.length, 2);
  assert.equal(response.body.results[0].matchType, 'isbn');
  assert.equal(response.body.matchSummary.isbn, 1);
});