const assert = require('node:assert/strict');
const http = require('node:http');
const { describe, it } = require('node:test');
const express = require('express');

const createSupplierEstimateRouter = require('../routes/supplier-estimate');

async function requestRoute({ method = 'POST', path = '/', body, fetchImpl }) {
  const app = express();
  app.use(express.json());
  app.use('/api/supplier-estimate', createSupplierEstimateRouter(null, null, null, fetchImpl));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const payload = body === undefined ? null : JSON.stringify(body);
    return await new Promise((resolve, reject) => {
      const request = http.request({
        hostname: '127.0.0.1',
        port: server.address().port,
        path: `/api/supplier-estimate${path}`,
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

function supplierResponse(products) {
  return {
    ok: true,
    json: async () => ({ resources: { results: { products } } }),
  };
}

describe('supplier estimate route', () => {
  it('maps the first supplier result for each title and preserves no-result items', async () => {
    const searchUrls = [];
    const response = await requestRoute({
      body: { titles: ['War and Peace', 'No Match'] },
      fetchImpl: async input => {
        const url = new URL(input);
        searchUrls.push(url);
        if (url.searchParams.get('q') === 'War and Peace') {
          return supplierResponse([
            {
              title: 'War And Peace',
              price_max: '26.99',
              url: '/products/war-and-peace-9780140447934?_pos=1',
            },
            {
              title: 'War and Peace (alternate listing)',
              price_max: '32.00',
              url: '/products/alternate',
            },
          ]);
        }
        return supplierResponse([]);
      },
    });

    assert.equal(response.status, 200);
    assert.equal(searchUrls.length, 2);
    for (const url of searchUrls) {
      assert.equal(url.origin, 'https://www.harryhartog.com.au');
      assert.equal(url.pathname, '/search/suggest.json');
      assert.equal(url.searchParams.get('resources[type]'), 'product');
      assert.equal(url.searchParams.get('resources[options][unavailable_products]'), 'show');
    }
    assert.deepEqual(response.body.items, [
      {
        queryTitle: 'War and Peace',
        title: 'War And Peace',
        priceAUD: 26.99,
        purchaseLink: 'https://www.harryhartog.com.au/products/war-and-peace-9780140447934?_pos=1',
      },
      {
        queryTitle: 'No Match',
        title: null,
        priceAUD: null,
        purchaseLink: null,
      },
    ]);
    assert.equal(response.body.currency, 'AUD');
    assert.ok(Number.isSafeInteger(response.body.executionTimeMs));
  });

  it('supports GET title search and encodes title query parameters', async () => {
    let requestedUrl;
    const response = await requestRoute({
      method: 'GET',
      path: '/?title=War%20%26%20Peace',
      fetchImpl: async input => {
        requestedUrl = new URL(input);
        return supplierResponse([{
          title: 'War & Peace',
          price_max: '29.50',
          url: '/products/war-and-peace',
        }]);
      },
    });

    assert.equal(response.status, 200);
    assert.equal(requestedUrl.searchParams.get('q'), 'War & Peace');
    assert.equal(response.body.items[0].queryTitle, 'War & Peace');
    assert.equal(response.body.items[0].priceAUD, 29.5);
    assert.equal(response.body.items[0].purchaseLink, 'https://www.harryhartog.com.au/products/war-and-peace');
  });

  it('rejects invalid requests and returns supplier failures as gateway errors', async () => {
    const noTitles = await requestRoute({
      body: { titles: [] },
      fetchImpl: async () => { throw new Error('Should not be called'); },
    });
    const invalidTitle = await requestRoute({
      body: { titles: ['   '] },
      fetchImpl: async () => { throw new Error('Should not be called'); },
    });
    const supplierError = await requestRoute({
      body: { titles: ['Dune'] },
      fetchImpl: async () => ({ ok: false, status: 503 }),
    });
    const invalidPayload = await requestRoute({
      body: { titles: ['Dune'] },
      fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
    });

    assert.equal(noTitles.status, 400);
    assert.equal(invalidTitle.status, 400);
    assert.equal(supplierError.status, 502);
    assert.equal(invalidPayload.status, 502);
  });

  it('rejects invalid price and off-site purchase URLs', async () => {
    const invalidPrice = await requestRoute({
      body: { titles: ['Dune'] },
      fetchImpl: async () => supplierResponse([{
        title: 'Dune',
        price_max: 'not-a-price',
        url: '/products/dune',
      }]),
    });
    const offSiteUrl = await requestRoute({
      body: { titles: ['Dune'] },
      fetchImpl: async () => supplierResponse([{
        title: 'Dune',
        price_max: '29.99',
        url: 'https://example.com/products/dune',
      }]),
    });

    assert.equal(invalidPrice.status, 502);
    assert.equal(offSiteUrl.status, 502);
  });
});
