const assert = require('node:assert/strict');
const http = require('node:http');
const { describe, it } = require('node:test');
const express = require('express');

const createIsbnPriceEstimateRouter = require('../routes/isbn-price-estimate');

async function requestRoute({ method = 'POST', path = '/', body, fetchPage }) {
  const app = express();
  app.use(express.json());
  app.use('/api/isbn-price-estimate', createIsbnPriceEstimateRouter(null, null, null, fetchPage));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const payload = body === undefined ? null : JSON.stringify(body);
    return await new Promise((resolve, reject) => {
      const request = http.request({
        hostname: '127.0.0.1',
        port: server.address().port,
        path: `/api/isbn-price-estimate${path}`,
        method,
        headers: payload ? {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        } : undefined,
      }, response => {
        let responseBody = '';
        response.setEncoding('utf8');
        response.on('data', chunk => { responseBody += chunk; });
        response.on('end', () => resolve({
          status: response.statusCode,
          body: JSON.parse(responseBody),
        }));
      });
      request.on('error', reject);
      request.end(payload || undefined);
    });
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
}

function productHtml({
  productID = '9780141036144',
  name = 'Nineteen Eighty-Four',
  author = 'George Orwell',
  offers = [{ price: 16, priceCurrency: 'AUD', seller: { name: 'Booktopia' } }],
} = {}) {
  return `<html><head><script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': ['Product', 'Book'],
    productID,
    name,
    author: [{ '@type': 'Person', name: author }],
    offers,
  })}</script></head><body></body></html>`;
}

function response({ status = 200, html = productHtml(), location = null } = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get(name) {
        if (name.toLowerCase() === 'location') return location;
        return null;
      },
    },
    async text() { return html; },
  };
}

describe('ISBN price estimate route', () => {
  it('looks up structured ISBN/title/author items on Booktopia and sums verified prices', async () => {
    const captured = [];
    const result = await requestRoute({
      body: {
        items: [{
          isbn: '978-0-14-103614-4',
          title: 'Nineteen Eighty-Four',
          author: 'George Orwell',
        }],
      },
      fetchPage: async (url, options) => {
        captured.push({ url, options });
        return response();
      },
    });

    assert.equal(result.status, 200);
    assert.equal(captured.length, 1);
    assert.equal(
      captured[0].url,
      'https://www.booktopia.com.au/nineteen-eighty-four-george-orwell/book/9780141036144.html'
    );
    assert.equal(captured[0].options.redirect, 'manual');
    assert.equal(captured[0].options.headers.accept, 'text/html,application/xhtml+xml');
    assert.deepEqual(result.body, {
      currency: 'AUD',
      items: [{
        isbn: '9780141036144',
        title: 'Nineteen Eighty-Four',
        author: 'George Orwell',
        lookupStatus: 'verified',
        estimatedPriceAUD: 16,
        purchaseLinks: [captured[0].url],
        confidence: 1,
        justification: 'Current AUD price verified on the Booktopia product page for the exact ISBN.',
      }],
      pricedItemCount: 1,
      totalItemCount: 1,
      totalEstimatedPriceAUD: 16,
      partialTotal: false,
      disclaimer: 'Prices are listed by Booktopia for ISBN-verified editions and may change.',
      executionTimeMs: result.body.executionTimeMs,
    });
    assert.ok(Number.isSafeInteger(result.body.executionTimeMs));
  });

  it('keeps unpriced or mismatched items and omits their prices from a clearly partial total', async () => {
    const result = await requestRoute({
      body: {
        items: [
          { isbn: '9780141036144', title: 'Nineteen Eighty-Four', author: 'George Orwell' },
          { isbn: '9780007525492', title: 'The Hobbit', author: 'J. R. R. Tolkien' },
        ],
      },
      fetchPage: async url => url.includes('9780141036144')
        ? response()
        : response({ html: productHtml({ productID: '9780007525492', offers: [] }) }),
    });

    assert.equal(result.status, 200);
    assert.deepEqual(result.body.items.map(item => item.lookupStatus), ['verified', 'price_unavailable']);
    assert.equal(result.body.items[0].estimatedPriceAUD, 16);
    assert.equal(Object.hasOwn(result.body.items[1], 'estimatedPriceAUD'), false);
    assert.deepEqual(result.body.items[1].purchaseLinks, [
      'https://www.booktopia.com.au/the-hobbit-j-r-r-tolkien/book/9780007525492.html',
    ]);
    assert.equal(result.body.pricedItemCount, 1);
    assert.equal(result.body.totalItemCount, 2);
    assert.equal(result.body.totalEstimatedPriceAUD, 16);
    assert.equal(result.body.partialTotal, true);
    assert.match(result.body.disclaimer, /Partial total/);

    const mismatch = await requestRoute({
      body: { items: [{ isbn: '9780007525492', title: 'The Hobbit', author: 'J. R. R. Tolkien' }] },
      fetchPage: async () => response({ html: productHtml({ productID: '9780141036144' }) }),
    });
    assert.equal(mismatch.body.items[0].lookupStatus, 'not_found');
    assert.equal(Object.hasOwn(mismatch.body.items[0], 'estimatedPriceAUD'), false);
    assert.equal(mismatch.body.totalEstimatedPriceAUD, 0);
  });

  it('uses exact ISBN-only Booktopia lookup for legacy GET requests', async () => {
    const captured = [];
    const result = await requestRoute({
      method: 'GET',
      path: '/?isbn=0-14-103614-1',
      fetchPage: async url => {
        captured.push(url);
        return response();
      },
    });

    assert.equal(result.status, 200);
    assert.deepEqual(captured, ['https://www.booktopia.com.au/book/0141036141.html']);
    assert.equal(result.body.items[0].isbn, '0141036141');
    assert.equal(result.body.items[0].estimatedPriceAUD, 16);
    assert.equal(result.body.items[0].lookupStatus, 'verified');
  });

  it('accepts the equivalent ISBN-10 identifier when the supplied ISBN-13 is verified', async () => {
    const result = await requestRoute({
      body: {
        items: [{ isbn: '9780141036144', title: 'Nineteen Eighty-Four', author: 'George Orwell' }],
      },
      fetchPage: async () => response({
        html: productHtml({
          productID: '0141036141',
          offers: [{
            price: 16,
            priceCurrency: 'AUD',
            seller: { name: 'Booktopia' },
            url: 'https://www.booktopia.com.au/nineteen-eighty-four-george-orwell/book/0141036141.html',
          }],
        }),
      }),
    });

    assert.equal(result.status, 200);
    assert.equal(result.body.items[0].lookupStatus, 'verified');
    assert.equal(result.body.items[0].estimatedPriceAUD, 16);
  });

  it('keeps duplicate item order while avoiding duplicate Booktopia requests', async () => {
    let calls = 0;
    const result = await requestRoute({
      body: {
        isbns: [
          { isbn: '9780141036144', title: 'Nineteen Eighty-Four', author: 'George Orwell' },
          { isbn: '9780141036144', title: 'Nineteen Eighty-Four', author: 'George Orwell' },
        ],
      },
      fetchPage: async () => {
        calls += 1;
        return response();
      },
    });

    assert.equal(result.status, 200);
    assert.equal(calls, 1);
    assert.deepEqual(result.body.items.map(item => item.isbn), ['9780141036144', '9780141036144']);
    assert.equal(result.body.totalEstimatedPriceAUD, 32);
  });

  it('reports a missing Booktopia product without inventing a price', async () => {
    const result = await requestRoute({
      body: { items: [{ isbn: '9780141036144', title: 'Nineteen Eighty-Four', author: 'George Orwell' }] },
      fetchPage: async () => response({ status: 404 }),
    });

    assert.equal(result.status, 200);
    assert.equal(result.body.items[0].lookupStatus, 'not_found');
    assert.equal(Object.hasOwn(result.body.items[0], 'estimatedPriceAUD'), false);
    assert.deepEqual(result.body.items[0].purchaseLinks, []);
    assert.equal(result.body.totalEstimatedPriceAUD, 0);
  });

  it('surfaces per-item upstream lookup failures and continues other items', async () => {
    const originalError = console.error;
    const errors = [];
    console.error = (...args) => errors.push(args);
    try {
      const result = await requestRoute({
        body: {
          items: [
            { isbn: '9780141036144', title: 'Nineteen Eighty-Four', author: 'George Orwell' },
            { isbn: '9780007525492', title: 'The Hobbit', author: 'J. R. R. Tolkien' },
          ],
        },
        fetchPage: async url => {
          if (url.includes('9780141036144')) throw new Error('connection refused');
          return response({ status: 404 });
        },
      });

      assert.equal(result.status, 200);
      assert.equal(result.body.items[0].lookupStatus, 'error');
      assert.equal(Object.hasOwn(result.body.items[0], 'estimatedPriceAUD'), false);
      assert.match(result.body.items[0].lookupMessage, /no price was returned/);
      assert.equal(result.body.items[1].lookupStatus, 'not_found');
      assert.equal(errors.length, 1);
    } finally {
      console.error = originalError;
    }
  });

  it('rejects invalid ISBNs, incomplete structured items, empty lists and over-limit batches', async () => {
    let calls = 0;
    const fetchPage = async () => {
      calls += 1;
      return response();
    };
    const invalid = await requestRoute({
      body: { items: [{ isbn: '9780141036145', title: 'Bad ISBN', author: 'Someone' }] },
      fetchPage,
    });
    const incomplete = await requestRoute({
      body: { items: [{ isbn: '9780141036144', title: 'A title' }] },
      fetchPage,
    });
    const empty = await requestRoute({ body: { items: [] }, fetchPage });
    const oversized = await requestRoute({
      body: { items: Array(51).fill({ isbn: '9780141036144', title: 'Title', author: 'Author' }) },
      fetchPage,
    });

    assert.equal(invalid.status, 400);
    assert.deepEqual(invalid.body.invalidIndexes, [0]);
    assert.equal(incomplete.status, 400);
    assert.equal(empty.status, 400);
    assert.equal(oversized.status, 400);
    assert.equal(calls, 0);
  });

  it('rejects mixed GET parameter styles and mixed POST item fields', async () => {
    const mixedGet = await requestRoute({
      method: 'GET',
      path: '/?isbn=9780141036144&isbns=9780007525492',
      fetchPage: async () => response(),
    });
    const mixedPost = await requestRoute({
      body: { items: [], isbns: [] },
      fetchPage: async () => response(),
    });
    assert.equal(mixedGet.status, 400);
    assert.equal(mixedPost.status, 400);
  });

  it('does not follow redirects away from Booktopia', async () => {
    let calls = 0;
    const originalError = console.error;
    console.error = () => {};
    try {
      const result = await requestRoute({
        body: { items: [{ isbn: '9780141036144', title: 'Nineteen Eighty-Four', author: 'George Orwell' }] },
        fetchPage: async () => {
          calls += 1;
          return response({ status: 302, location: 'https://example.com/product' });
        },
      });
      assert.equal(calls, 1);
      assert.equal(result.body.items[0].lookupStatus, 'error');
      assert.equal(Object.hasOwn(result.body.items[0], 'estimatedPriceAUD'), false);
    } finally {
      console.error = originalError;
    }
  });

  it('preserves supported format annotations for legacy inputs', async () => {
    const result = await requestRoute({
      body: { isbns: ['9780141036144 (paperback)'] },
      fetchPage: async () => response(),
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.items[0].format, 'paperback');
  });
});
