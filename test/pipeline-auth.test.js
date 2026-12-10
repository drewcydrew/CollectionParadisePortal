const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');

test('internal pipeline token authenticates requests through admin-mutation middleware', async () => {
  const CURRENT_TENANT_ID = 'TestTenant';
  const INTERNAL_PIPELINE_TOKEN = 'test-token-12345';

  const app = express();
  app.use(express.json());

  // Dummy session middleware
  app.use((req, res, next) => {
    req.session = req.session || {};
    next();
  });

  // Internal loopback auth bridge
  app.use((req, res, next) => {
    const internalToken = req.headers['x-internal-pipeline-token'];
    if (internalToken && internalToken === INTERNAL_PIPELINE_TOKEN) {
      req.session.authenticated = true;
      req.session.username = 'internal-pipeline';
      req.session.tenancy = {
        id: CURRENT_TENANT_ID,
        role: 'admin'
      };
    }
    next();
  });

  // requireTenantAdmin middleware
  function requireTenantAdmin(req, res, next) {
    if (!req.session?.authenticated || req.session?.tenancy?.id !== CURRENT_TENANT_ID ||
        !['admin', 'standard'].includes(req.session?.tenancy?.role)) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (req.session.tenancy.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator access required' });
    }
    next();
  }

  // Admin-mutation gate
  app.use((req, res, next) => {
    if (['/api/bisac', '/api/update-library-data'].some(p => req.path.startsWith(p)) && req.method === 'POST') {
      return requireTenantAdmin(req, res, next);
    }
    next();
  });

  app.post('/api/bisac/calculate-all', (req, res) => {
    res.json({ success: true, user: req.session.username });
  });

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const { port } = server.address();

    // 1. Request WITHOUT token should fail with 401
    const unauthRes = await new Promise((resolve) => {
      http.request({
        hostname: '127.0.0.1',
        port,
        path: '/api/bisac/calculate-all',
        method: 'POST',
      }, (res) => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
      }).end();
    });

    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.body.error, 'Authentication required');

    // 2. Request WITH token should succeed with 200
    const authRes = await new Promise((resolve) => {
      http.request({
        hostname: '127.0.0.1',
        port,
        path: '/api/bisac/calculate-all',
        method: 'POST',
        headers: {
          'x-internal-pipeline-token': INTERNAL_PIPELINE_TOKEN,
        },
      }, (res) => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
      }).end();
    });

    assert.equal(authRes.status, 200);
    assert.equal(authRes.body.success, true);
    assert.equal(authRes.body.user, 'internal-pipeline');

  } finally {
    server.close();
  }
});
