const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const cors = require('cors');
const { MemoryStore } = require('express-rate-limit');
const createSupportRouter = require('../routes/support-tickets');

const session = {
  authenticated: true,
  firebase: { uid: 'firebase-user', email: 'session@example.test', name: 'Session User' },
  tenancy: { id: 'TestTenant', role: 'standard' }
};
const validBody = { subject: ' Help ', description: ' Something is broken. ' };

async function withSupportServer(options, run) {
  const calls = [];
  const queries = [];
  let downstreamRequests = 0;
  const app = express();
  app.set('trust proxy', options.trustProxy ?? 1);
  const anonymousOrigin = 'https://external.example.test';
  const routeOptions = {
    tenantId: 'TestTenant',
    webhookUrl: 'https://example.test/webhook?secret=private',
    ...options,
    fetch: async (url, settings) => {
      calls.push({ url, settings });
      return options.fetch ? options.fetch(url, settings) : { ok: true, status: 202 };
    }
  };
  app.use('/api/support-tickets/anonymous', createSupportRouter.createAnonymousRouter({
    ...routeOptions,
    enabled: options.anonymousEnabled ?? true
  }));
  app.use(cors());
  app.use('/api/support-tickets', createSupportRouter.supportJsonParser());
  app.use(express.json({ limit: '150mb' }));
  app.use((req, res, next) => {
    downstreamRequests += 1;
    req.session = options.session === undefined ? session : options.session;
    next();
  });
  const pool = { async query(sql, values) {
    queries.push({ sql, values });
    if (options.queryError) throw new Error('database secret');
    return { rows: options.rows ?? [{ display_name: 'Profile User', email: 'profile@example.test', is_active: true, deleted_at: null }] };
  } };
  app.use('/api/support-tickets', createSupportRouter(pool, routeOptions));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  const request = (body = validBody, headers = {}, requestOptions = {}) => new Promise((resolve, reject) => {
    const payload = requestOptions.method && requestOptions.method !== 'POST'
      ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const { omitOrigin, ...httpRequestOptions } = requestOptions;
    const requestHeaders = { 'Content-Type': 'application/json', Origin: origin, ...headers };
    if (omitOrigin) delete requestHeaders.Origin;
    const outgoing = http.request({
      hostname: '127.0.0.1', port, path: '/api/support-tickets', method: 'POST', ...httpRequestOptions,
      headers: requestHeaders
    }, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: text ? JSON.parse(text) : null }));
    });
    outgoing.on('error', reject);
    outgoing.end(payload || undefined);
  });
  const anonymousRequest = (body = validBody, headers = {}, requestOptions = {}) => request(
    body, { Origin: anonymousOrigin, ...headers }, { path: '/api/support-tickets/anonymous', ...requestOptions }
  );
  try {
    await run({ request, anonymousRequest, calls, queries, origin, anonymousOrigin, downstreamRequests: () => downstreamRequests });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('standard and admin users send a basic card without contact details or IDs and accept empty webhook responses', async () => {
  for (const role of ['standard', 'admin']) {
    for (const status of [200, 202, 204]) {
      await withSupportServer({ session: { ...session, tenancy: { id: 'TestTenant', role } }, fetch: async () => ({ ok: true, status }) }, async ({ request, calls, queries }) => {
        const result = await request();
        assert.equal(result.status, 202);
        assert.equal(result.body.deliveryStatus, 'accepted');
        assert.deepEqual(result.body, { success: true, deliveryStatus: 'accepted' });
        assert.equal(calls.length, 1);
        assert.deepEqual(queries[0].values, ['firebase-user']);
        const settings = calls[0].settings;
        assert.deepEqual(settings.headers, { 'Content-Type': 'application/json' });
        assert.equal(settings.redirect, 'error');
        const card = JSON.parse(settings.body);
        assert.equal(card.type, 'message');
        assert.equal(card.attachments[0].contentType, 'application/vnd.microsoft.card.adaptive');
        assert.equal(card.attachments[0].contentUrl, null);
        assert.equal(card.attachments[0].content.body.length, 3);
        assert.equal(card.attachments[0].content.body[0].text, 'Help');
        assert.equal(card.attachments[0].content.body[1].text, 'Something is broken\\.');
        const facts = card.attachments[0].content.body[2].facts;
        assert.deepEqual(facts.map(fact => fact.title), ['Time (UTC)']);
        assert.ok(!Number.isNaN(Date.parse(facts[0].value.replace(/\\/g, ''))));
        assert.doesNotMatch(settings.body, /Reference|Reporter|Firebase UID|firebase-user|Profile User|Email|Tenant|example.test/);
      });
    }
  }
});

test('contact details are controlled by an explicit boolean and never include IDs or reporter names', async () => {
  for (const includeContactDetails of [false, true]) {
    const timestamp = Date.parse('2026-10-04T12:00:00.000Z');
    await withSupportServer({ now: () => timestamp }, async ({ request, calls }) => {
      assert.equal((await request({ ...validBody, includeContactDetails })).status, 202);
      const facts = JSON.parse(calls[0].settings.body).attachments[0].content.body[2].facts;
      assert.equal(facts[0].value.replace(/\\/g, ''), '2026-10-04T12:00:00.000Z');
      assert.deepEqual(facts.map(fact => fact.title), includeContactDetails ? ['Time (UTC)', 'Email', 'Tenant'] : ['Time (UTC)']);
      if (includeContactDetails) {
        assert.equal(facts[1].value.replace(/\\/g, ''), 'profile@example.test');
        assert.equal(facts[2].value, 'TestTenant');
      }
      assert.doesNotMatch(calls[0].settings.body, /Reference|Reporter|Firebase UID|firebase-user|Profile User|Session User/);
    });
  }
});

test('malformed contact flag or client-supplied contact fields are rejected without delivery', async () => {
  await withSupportServer({}, async ({ request, calls }) => {
    for (const includeContactDetails of ['true', 'false', 1, 0, null, [], {}]) {
      assert.equal((await request({ ...validBody, includeContactDetails })).status, 400);
    }
    for (const spoofed of [{ email: 'spoof@example.test' }, { tenant: 'OtherTenant' }, { reference: 'spoof' }]) {
      assert.equal((await request({ ...validBody, includeContactDetails: true, ...spoofed })).status, 400);
    }
    assert.equal(calls.length, 0);
  });
});

test('email falls back to the session when requested, and missing email is omitted', async () => {
  for (const rows of [[], [{ email: ' ' }]]) {
    await withSupportServer({ rows }, async ({ request, calls }) => {
      assert.equal((await request({ ...validBody, includeContactDetails: true })).status, 202);
      const facts = JSON.parse(calls[0].settings.body).attachments[0].content.body[2].facts;
      assert.equal(facts.find(fact => fact.title === 'Email').value.replace(/\\/g, ''), 'session@example.test');
    });
  }
  await withSupportServer({ rows: [], session: { ...session, firebase: { uid: 'firebase-user' } } }, async ({ request, calls }) => {
    assert.equal((await request({ ...validBody, includeContactDetails: true })).status, 202);
    const facts = JSON.parse(calls[0].settings.body).attachments[0].content.body[2].facts;
    assert.deepEqual(facts.map(fact => fact.title), ['Time (UTC)', 'Tenant']);
    assert.doesNotMatch(calls[0].settings.body, /Not available|firebase-user|Email/);
  });
});

test('correlation IDs remain in sanitized server logs only', async () => {
  const originalLog = console.log;
  const originalWarn = console.warn;
  const logs = [];
  console.log = (...args) => logs.push(args);
  console.warn = (...args) => logs.push(args);
  try {
    for (const ok of [true, false]) {
      await withSupportServer({ fetch: async () => ({ ok, status: ok ? 202 : 500 }) }, async ({ request, calls }) => {
        const result = await request();
        assert.equal(Object.hasOwn(result.body, 'reference'), false);
        const reference = logs.at(-1)[1].reference;
        assert.match(reference, /^[\da-f-]{36}$/);
        assert.ok(!calls[0].settings.body.includes(reference));
        assert.doesNotMatch(JSON.stringify(logs), /private|Something is broken|example.test/);
      });
    }
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
});

test('missing authentication, Firebase identity, wrong tenant and invalid role never send', async () => {
  for (const invalidSession of [null, {}, { ...session, authenticated: false }, { ...session, firebase: {} },
    { ...session, tenancy: { id: 'OtherTenant', role: 'admin' } }, { ...session, tenancy: { id: 'TestTenant', role: 'unknown' } }]) {
    await withSupportServer({ session: invalidSession }, async ({ request, calls }) => {
      assert.equal((await request()).status, 401);
      assert.equal(calls.length, 0);
    });
  }
});

test('rejects invalid text, spoofed fields, malformed JSON and oversize bodies', async () => {
  await withSupportServer({}, async ({ request, calls }) => {
    for (const body of [null, [], {}, { subject: 123, description: 'text' }, { subject: ' ', description: 'text' },
      { subject: 'text', description: null }, { subject: 'text', description: ' ' },
      { ...validBody, subject: 'a'.repeat(161) }, { ...validBody, description: 'a'.repeat(3001) },
      { ...validBody, user_id: 'spoofed' }, { ...validBody, webhookUrl: 'https://other.test' }, '{invalid']) {
      assert.equal((await request(body)).status, 400);
    }
    assert.equal((await request({ ...validBody, description: 'a'.repeat(20000) })).status, 413);
    assert.equal(calls.length, 0);
  });
});

test('cross-site and non-JSON requests are denied, trusted proxy HTTPS origin is accepted', async () => {
  await withSupportServer({}, async ({ request, calls, origin }) => {
    assert.equal((await request(validBody, { Origin: 'https://other.test' })).status, 403);
    assert.equal((await request(validBody, { Origin: 'null' })).status, 403);
    assert.equal((await request(validBody, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal(calls.length, 0);
    assert.equal((await request(validBody, { Origin: origin.replace('http:', 'https:'), 'X-Forwarded-Proto': 'https' })).status, 202);
  });
});

test('missing/invalid webhook URL or timeout returns unavailable without delivery', async () => {
  for (const options of [{ webhookUrl: '' }, { webhookUrl: 'http://example.test' }, { webhookUrl: 'invalid' },
    { webhookUrl: 'https://user:password@example.test' }, { timeoutMs: 0 }, { timeoutMs: 30001 }, { timeoutMs: 'bad' }]) {
    await withSupportServer(options, async ({ request, calls }) => {
      const result = await request();
      assert.equal(result.status, 503);
      assert.equal(calls.length, 0);
      assert.doesNotMatch(JSON.stringify(result.body), /private|password/);
    });
  }
});

test('inactive profiles cannot send, absent profile falls back to session and DB failure does not send', async () => {
  for (const row of [{ is_active: false }, { deleted_at: '2026-01-01' }]) {
    await withSupportServer({ rows: [row] }, async ({ request, calls }) => {
      assert.equal((await request()).status, 403);
      assert.equal(calls.length, 0);
    });
  }
  await withSupportServer({ rows: [] }, async ({ request, calls }) => {
    assert.equal((await request({ ...validBody, includeContactDetails: true })).status, 202);
    const facts = JSON.parse(calls[0].settings.body).attachments[0].content.body[2].facts;
    assert.equal(facts.find(fact => fact.title === 'Email').value.replace(/\\/g, ''), 'session@example.test');
  });
  await withSupportServer({ queryError: true }, async ({ request, calls }) => {
    const result = await request();
    assert.equal(result.status, 500);
    assert.equal(Object.hasOwn(result.body, 'reference'), false);
    assert.equal(calls.length, 0);
    assert.doesNotMatch(JSON.stringify(result.body), /database secret/);
  });
});

test('webhook rejections and network failures are sanitized and never retried', async () => {
  for (const status of [302, 400, 401, 429, 500]) {
    await withSupportServer({ fetch: async () => ({ ok: false, status }) }, async ({ request, calls }) => {
      const result = await request();
      assert.equal(result.status, 502);
      assert.equal(Object.hasOwn(result.body, 'reference'), false);
      assert.equal(calls.length, 1);
    });
  }
  await withSupportServer({ fetch: async () => { throw new Error('https://example.test/private description'); } }, async ({ request, calls }) => {
    const result = await request();
    assert.equal(result.status, 502);
    assert.equal(result.body.deliveryStatus, 'unknown');
    assert.equal(Object.hasOwn(result.body, 'reference'), false);
    assert.doesNotMatch(JSON.stringify(result.body), /example.test|private description/);
    assert.equal(calls.length, 1);
  });
});

test('timeout aborts delivery and reports uncertainty without reference', async () => {
  await withSupportServer({ timeoutMs: 1000, fetch: async (url, settings) => new Promise((resolve, reject) => {
    settings.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }) }, async ({ request, calls }) => {
    const result = await request();
    assert.equal(result.status, 504);
    assert.equal(result.body.deliveryStatus, 'unknown');
    assert.equal(Object.hasOwn(result.body, 'reference'), false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].settings.signal.aborted, true);
  });
});

test('cooldown prevents repeat attempts and expires without global cache dependence', async () => {
  let timestamp = Date.now();
  await withSupportServer({ now: () => timestamp }, async ({ request, calls }) => {
    assert.equal((await request()).status, 202);
    const repeated = await request();
    assert.equal(repeated.status, 429);
    assert.equal(repeated.headers['retry-after'], '60');
    assert.equal(calls.length, 1);
    timestamp += 60000;
    assert.equal((await request()).status, 202);
    assert.equal(calls.length, 2);
  });
});

test('in-flight submissions are rejected even after cooldown elapsed', async () => {
  let timestamp = Date.now();
  let releaseDelivery;
  let markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });
  await withSupportServer({ now: () => timestamp, fetch: async () => {
    markStarted();
    return new Promise(resolve => { releaseDelivery = () => resolve({ ok: true }); });
  } }, async ({ request, calls }) => {
    const first = request();
    await started;
    timestamp += 61000;
    try {
      assert.equal((await request()).status, 429);
      assert.equal(calls.length, 1);
    } finally {
      releaseDelivery();
    }
    assert.equal((await first).status, 202);
  });
});

test('maximum lengths and Unicode work; Markdown and HTML are escaped', async () => {
  await withSupportServer({}, async ({ request, calls }) => {
    assert.equal((await request({ subject: 'a'.repeat(160), description: '\u00e9'.repeat(3000) })).status, 202);
    assert.ok(Buffer.byteLength(calls[0].settings.body) <= 24 * 1024);
  });
  await withSupportServer({}, async ({ request, calls }) => {
    assert.equal((await request({ subject: '[link](https://example.test)', description: '<at>everyone</at> **bold**' })).status, 202);
    const card = JSON.parse(calls[0].settings.body).attachments[0].content;
    assert.match(card.body[0].text, /\\\[link\\\]/);
    assert.equal(card.body[1].text, '&lt;at&gt;everyone&lt;/at&gt; \\*\\*bold\\*\\*');
  });
  await withSupportServer({ rows: [{ email: '&'.repeat(6000) }] }, async ({ request, calls }) => {
    assert.equal((await request({ subject: 'Help', description: '&'.repeat(3000), includeContactDetails: true })).status, 400);
    assert.equal(calls.length, 0);
  });
});

test('anonymous requests need no login and allow wildcard CORS before sessions, SQL and global CORS', async () => {
  await withSupportServer({ session: null }, async ({ anonymousRequest, request, calls, queries, anonymousOrigin, downstreamRequests }) => {
    const result = await anonymousRequest();
    assert.equal(result.status, 202);
    assert.deepEqual(result.body, { success: true, deliveryStatus: 'accepted' });
    assert.equal(result.headers['access-control-allow-origin'], '*');
    assert.equal(result.headers['access-control-allow-credentials'], undefined);
    assert.equal(result.headers['set-cookie'], undefined);
    assert.equal(result.headers['access-control-expose-headers'], 'Retry-After');
    assert.equal(downstreamRequests(), 0);
    assert.equal(queries.length, 0);
    assert.equal(calls.length, 1);
    assert.equal((await request()).status, 401);
    assert.equal(calls.length, 1);
  });
});

test('anonymous contact details use only explicit body email, never cookies or account metadata', async () => {
  await withSupportServer({}, async ({ anonymousRequest, calls, queries, downstreamRequests }) => {
    for (const body of [
      { ...validBody, email: 'visitor@example.test', includeContactDetails: false },
      { ...validBody, email: 'visitor@example.test' },
      { ...validBody, email: ' visitor@example.test ', includeContactDetails: true },
      { ...validBody, includeContactDetails: true },
      { ...validBody, email: ' ', includeContactDetails: true }
    ]) {
      assert.equal((await anonymousRequest(body, { Cookie: 'connect.sid=existing-session' })).status, 202);
      const payload = calls.at(-1).settings.body;
      const facts = JSON.parse(payload).attachments[0].content.body[2].facts;
      assert.deepEqual(facts.map(fact => fact.title), body.includeContactDetails
        ? (body.email?.trim() ? ['Time (UTC)', 'Email', 'Tenant'] : ['Time (UTC)', 'Tenant']) : ['Time (UTC)']);
      if (body.includeContactDetails && body.email?.trim()) {
        assert.equal(facts[1].value.replace(/\\/g, ''), 'visitor@example.test');
      }
      assert.doesNotMatch(payload, /session@example|profile@example|firebase-user|Reporter|Reference|Firebase UID|127\\.0\\.0\\.1/);
    }
    assert.equal(queries.length, 0);
    assert.equal(downstreamRequests(), 0);
  });
});

test('anonymous preflights allow wildcard origin, are credential-free and do not use quotas', async () => {
  await withSupportServer({}, async ({ anonymousRequest, anonymousOrigin, calls, downstreamRequests }) => {
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const result = await anonymousRequest(validBody, { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' }, { method: 'OPTIONS' });
      assert.equal(result.status, 204);
      assert.equal(result.headers['access-control-allow-origin'], '*');
      assert.equal(result.headers['access-control-allow-methods'], 'POST,OPTIONS');
      assert.equal(result.headers['access-control-allow-headers'], 'Content-Type');
      assert.equal(result.headers['access-control-allow-credentials'], undefined);
    }
    assert.equal(calls.length, 0);
    assert.equal(downstreamRequests(), 0);
    assert.equal((await anonymousRequest()).status, 202);
  });
});

test('anonymous submissions accept arbitrary, null and missing origins while methods and paths stay restricted', async () => {
  await withSupportServer({}, async ({ anonymousRequest, calls, downstreamRequests }) => {
    for (const Origin of ['https://other.test', 'null', 'https://external.example.test.attacker.test']) {
      const result = await anonymousRequest(validBody, { Origin });
      assert.equal(result.status, 202);
      assert.equal(result.headers['access-control-allow-origin'], '*');
    }
    const missingOrigin = await anonymousRequest(validBody, {}, { omitOrigin: true });
    assert.equal(missingOrigin.status, 202);
    assert.equal(missingOrigin.headers['access-control-allow-origin'], '*');
    const missingOriginPreflight = await anonymousRequest(validBody, {}, { method: 'OPTIONS', omitOrigin: true });
    assert.equal(missingOriginPreflight.status, 204);
    assert.equal(missingOriginPreflight.headers['access-control-allow-origin'], '*');
    for (const method of ['OPTIONS']) {
      const result = await anonymousRequest(validBody, { Origin: 'https://other.test', 'Access-Control-Request-Method': 'POST' }, { method });
      assert.equal(result.status, 204);
      assert.equal(result.headers['access-control-allow-origin'], '*');
    }
    for (const method of ['GET', 'PUT', 'DELETE']) {
      const result = await anonymousRequest(validBody, {}, { method });
      assert.equal(result.status, 405);
      assert.equal(result.headers.allow, 'POST, OPTIONS');
    }
    assert.equal((await anonymousRequest(validBody, { 'Access-Control-Request-Method': 'DELETE' }, { method: 'OPTIONS' })).status, 405);
    assert.equal((await anonymousRequest(validBody, {}, { path: '/api/support-tickets/anonymous/extra' })).status, 404);
    assert.equal(calls.length, 4);
    assert.equal(downstreamRequests(), 0);
  });
});

test('anonymous submissions fail closed when disabled or support configuration is invalid', async () => {
  for (const options of [
    { anonymousEnabled: false }, { anonymousEnabled: 'false' }, { anonymousEnabled: 'TRUE' },
    { webhookUrl: '' }, { webhookUrl: 'http://example.test' }, { timeoutMs: 0 }, { tenantId: '' }
  ]) {
    await withSupportServer(options, async ({ anonymousRequest, calls, downstreamRequests }) => {
      assert.equal((await anonymousRequest()).status, 503);
      assert.equal(calls.length, 0);
      assert.equal(downstreamRequests(), 0);
    });
  }
});

test('anonymous validation rejects spoofed metadata and invalid email/flag values before delivery', async () => {
  await withSupportServer({}, async ({ anonymousRequest, calls, queries, anonymousOrigin }) => {
    const invalidBodies = [null, [], {}, { ...validBody, email: null }, { ...validBody, email: 123 },
      { ...validBody, email: 'invalid' }, { ...validBody, email: 'a'.repeat(255) + '@example.test' },
      { ...validBody, includeContactDetails: 'true' }, { ...validBody, tenant: 'spoof' },
      { ...validBody, user_id: 'spoof' }, { ...validBody, webhookUrl: 'https://other.test' },
      { ...validBody, subject: 'a'.repeat(161) }, { ...validBody, description: 'a'.repeat(3001) }, '{bad-json'];
    for (const [index, body] of invalidBodies.entries()) {
      const result = await anonymousRequest(body, { 'X-Forwarded-For': `192.0.2.${index + 1}` });
      assert.equal(result.status, 400);
      assert.equal(result.headers['access-control-allow-origin'], '*');
    }
    assert.equal((await anonymousRequest(validBody, { 'Content-Type': 'text/plain', 'X-Forwarded-For': '192.0.2.100' })).status, 415);
    assert.equal((await anonymousRequest({ ...validBody, description: 'a'.repeat(20000) }, { 'X-Forwarded-For': '192.0.2.101' })).status, 413);
    assert.equal(calls.length, 0);
    assert.equal(queries.length, 0);
  });
});

test('anonymous per-IP limit counts failures, exposes Retry-After and keeps separate IP buckets', async () => {
  await withSupportServer({}, async ({ anonymousRequest, calls, anonymousOrigin }) => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      assert.equal((await anonymousRequest({ ...validBody, email: 'invalid' }, { 'X-Forwarded-For': '192.0.2.1' })).status, 400);
    }
    const blocked = await anonymousRequest(validBody, { 'X-Forwarded-For': '192.0.2.1' });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers['retry-after']) > 0);
    assert.equal(blocked.headers['access-control-allow-origin'], '*');
    assert.equal(blocked.headers['access-control-expose-headers'], 'Retry-After');
    assert.equal((await anonymousRequest(validBody, { 'X-Forwarded-For': '192.0.2.2' })).status, 202);
    assert.equal(calls.length, 1);
  });
});

test('anonymous global limit caps attempts across IPs and both stores can roll over independently', async () => {
  const globalRateLimitStore = new MemoryStore();
  const ipRateLimitStore = new MemoryStore();
  await withSupportServer({ globalRateLimitStore, ipRateLimitStore, fetch: async () => ({ ok: false, status: 500 }) }, async ({ anonymousRequest, calls }) => {
    assert.equal(globalRateLimitStore.windowMs, 600000);
    assert.equal(ipRateLimitStore.windowMs, 600000);
    for (let attempt = 1; attempt <= 20; attempt += 1) {
      assert.equal((await anonymousRequest(validBody, { 'X-Forwarded-For': `192.0.2.${attempt}` })).status, 502);
    }
    assert.equal((await anonymousRequest(validBody, { 'X-Forwarded-For': '192.0.2.21' })).status, 429);
    assert.equal(calls.length, 20);
    await globalRateLimitStore.resetAll();
    await ipRateLimitStore.resetAll();
    assert.equal((await anonymousRequest()).status, 502);
    assert.equal(calls.length, 21);
  });
});

test('anonymous IPv6 addresses share subnet quotas and unrelated IP hints are ignored', async () => {
  await withSupportServer({}, async ({ anonymousRequest }) => {
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      assert.equal((await anonymousRequest(validBody, { 'X-Forwarded-For': `2001:db8:abcd:1200::${attempt}` })).status, 202);
    }
    assert.equal((await anonymousRequest(validBody, { 'X-Forwarded-For': '2001:db8:abcd:1200::6' })).status, 429);
  });
  await withSupportServer({ trustProxy: false }, async ({ anonymousRequest }) => {
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      assert.equal((await anonymousRequest(validBody, { 'X-Client-IP': `192.0.2.${attempt}` })).status, 202);
    }
    assert.equal((await anonymousRequest(validBody, { 'X-Client-IP': '192.0.2.6' })).status, 429);
  });
});

test('anonymous webhook errors/timeouts remain sanitized and card size is bounded', async () => {
  await withSupportServer({ fetch: async () => { throw new Error('https://secret.test/email@example.test'); } }, async ({ anonymousRequest, calls }) => {
    const result = await anonymousRequest();
    assert.equal(result.status, 502);
    assert.equal(result.body.deliveryStatus, 'unknown');
    assert.doesNotMatch(JSON.stringify(result.body), /secret.test|email@example|reference/);
    assert.equal(calls.length, 1);
  });
  await withSupportServer({ timeoutMs: 1000, fetch: async (url, settings) => new Promise((resolve, reject) => {
    settings.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }) }, async ({ anonymousRequest, calls }) => {
    assert.equal((await anonymousRequest()).status, 504);
    assert.equal(calls.length, 1);
  });
  await withSupportServer({ tenantId: '&'.repeat(6000) }, async ({ anonymousRequest, calls }) => {
    assert.equal((await anonymousRequest({ ...validBody, includeContactDetails: true })).status, 400);
    assert.equal(calls.length, 0);
  });
});