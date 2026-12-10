const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const express = require('express');

const {
  createPropagationTitlesPageGate,
  getPublicAppConfig,
  isPropagationTitlesEnabled
} = require('../lib/propagation-titles-feature');

function createApp(enabled) {
  const app = express();
  app.get('/api/app-config', (_request, response) => {
    response.json(getPublicAppConfig(enabled));
  });
  app.use(createPropagationTitlesPageGate(enabled));
  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.get('/api/propogation-title', (_request, response) => {
    response.json({ available: true });
  });
  return app;
}

async function request(app, url, method = 'GET') {
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    return await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port: server.address().port,
        path: url,
        method
      }, response => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', chunk => { body += chunk; });
        response.on('end', () => resolve({
          status: response.statusCode,
          body
        }));
      });
      req.on('error', reject);
      req.end();
    });
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
}

test('Propagation Titles feature flag is opt-in and accepts only lowercase true', () => {
  assert.equal(isPropagationTitlesEnabled(''), false);
  assert.equal(isPropagationTitlesEnabled('false'), false);
  assert.equal(isPropagationTitlesEnabled('TRUE'), false);
  assert.equal(isPropagationTitlesEnabled(true), false);
  assert.equal(isPropagationTitlesEnabled(null), false);
  assert.equal(isPropagationTitlesEnabled('true'), true);
  const originalValue = process.env.PROPAGATION_TITLES_ENABLED;
  delete process.env.PROPAGATION_TITLES_ENABLED;
  try {
    assert.equal(isPropagationTitlesEnabled(), false);
  } finally {
    if (originalValue === undefined) delete process.env.PROPAGATION_TITLES_ENABLED;
    else process.env.PROPAGATION_TITLES_ENABLED = originalValue;
  }
});

test('public app config exposes only the feature boolean', async () => {
  const [enabled, disabled] = await Promise.all([
    request(createApp(true), '/api/app-config'),
    request(createApp(false), '/api/app-config')
  ]);
  assert.equal(enabled.status, 200);
  assert.deepEqual(JSON.parse(enabled.body), { propagationTitlesEnabled: true });
  assert.deepEqual(JSON.parse(disabled.body), { propagationTitlesEnabled: false });
});

test('disabled page returns 404 while other pages and the API remain available', async () => {
  const app = createApp(false);
  const [page, embeddedPage, trailingSlash, encodedPage, otherPage, api] = await Promise.all([
    request(app, '/propagation-titles.html'),
    request(app, '/propagation-titles.html?embed=1'),
    request(app, '/propagation-titles.html/'),
    request(app, '/%70ropagation-titles.html'),
    request(app, '/index.html'),
    request(app, '/api/propogation-title')
  ]);
  assert.equal(page.status, 404);
  assert.equal(embeddedPage.status, 404);
  assert.equal(trailingSlash.status, 404);
  assert.equal(encodedPage.status, 404);
  assert.equal(otherPage.status, 200);
  assert.match(otherPage.body, /Collection Paradise Data Management/);
  assert.equal(api.status, 200);
  assert.deepEqual(JSON.parse(api.body), { available: true });
});

test('enabled page is served for standalone, embedded, and HEAD requests', async () => {
  const app = createApp(true);
  const [standalone, embedded, head] = await Promise.all([
    request(app, '/propagation-titles.html'),
    request(app, '/propagation-titles.html?embed=1'),
    request(app, '/propagation-titles.html', 'HEAD')
  ]);
  assert.equal(standalone.status, 200);
  assert.match(standalone.body, /Collection Paradise - Propagation Titles/);
  assert.equal(embedded.status, 200);
  assert.equal(head.status, 200);
});
