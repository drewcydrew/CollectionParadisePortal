const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const { describe, it } = require('node:test');
const express = require('express');

const createExclusionListRouter = require('../routes/exclusion-list');

async function requestRoute({ pool, method = 'GET', path = '/', body }) {
  const app = express();
  app.use(express.json());
  app.use('/api/exclusion-list', createExclusionListRouter(pool, { SEARCHTABLE: 'bookdatadev' }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const payload = body === undefined ? null : JSON.stringify(body);
    return await new Promise((resolve, reject) => {
      const request = http.request({
        hostname: '127.0.0.1',
        port: server.address().port,
        path: `/api/exclusion-list${path}`,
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

describe('exclusion list route', () => {
  it('lists rows and supports adding, editing, and deleting a row', async () => {
    const queries = [];
    const pool = {
      async query(sql, params) {
        queries.push({ sql, params });
        if (sql.startsWith('SELECT')) {
          assert.match(sql, /LEFT JOIN bookdatadev b ON b\.item_barcode = e\.barcode/);
          return {
            rows: [
              { id: 1, barcode: '123', catalog_title: 'A Title', catalog_author: 'An Author', item_library_code: 'MAIN' },
              { id: 3, barcode: '999', catalog_title: null, catalog_author: null, item_library_code: null }
            ]
          };
        }
        if (sql.startsWith('INSERT')) return { rows: [{ id: 2, barcode: params[0] }] };
        if (sql.startsWith('UPDATE')) return { rowCount: 1, rows: [{ id: 2, barcode: params[0] }] };
        if (sql.startsWith('DELETE')) return { rowCount: 1, rows: [{ id: 2 }] };
        throw new Error(`Unexpected query: ${sql}`);
      },
    };

    const list = await requestRoute({ pool });
    const add = await requestRoute({ pool, method: 'POST', body: { barcode: '  12345  ' } });
    const update = await requestRoute({
      pool, method: 'PUT', path: '/2', body: { barcode: '54321' },
    });
    const remove = await requestRoute({ pool, method: 'DELETE', path: '/2' });

    assert.equal(list.status, 200);
    assert.deepEqual(list.body.rows, [
      { id: 1, barcode: '123', catalog_title: 'A Title', catalog_author: 'An Author', item_library_code: 'MAIN' },
      { id: 3, barcode: '999', catalog_title: null, catalog_author: null, item_library_code: null }
    ]);
    assert.equal(add.status, 201);
    assert.deepEqual(add.body.row, { id: 2, barcode: '12345' });
    assert.equal(update.status, 200);
    assert.deepEqual(update.body.row, { id: 2, barcode: '54321' });
    assert.equal(remove.status, 200);
    assert.equal(queries.length, 4);
    assert.deepEqual(queries[1].params, ['12345', null]);
  });

  it('resets the expiry when an update supplies a duration', async () => {
    const queries = [];
    const pool = {
      async query(sql, params) {
        queries.push({ sql, params });
        return { rowCount: 1, rows: [{ id: 2, barcode: params[0], expires_at: null }] };
      },
    };

    const timed = await requestRoute({
      pool, method: 'PUT', path: '/2', body: { barcode: '123', duration: 'month' },
    });
    const permanent = await requestRoute({
      pool, method: 'PUT', path: '/2', body: { barcode: '123', duration: 'permanent' },
    });
    const unchanged = await requestRoute({
      pool, method: 'PUT', path: '/2', body: { barcode: '123' },
    });
    const invalid = await requestRoute({
      pool, method: 'PUT', path: '/2', body: { barcode: '123', duration: 'decade' },
    });

    assert.equal(timed.status, 200);
    assert.equal(permanent.status, 200);
    assert.equal(unchanged.status, 200);
    assert.equal(invalid.status, 400);
    assert.equal(queries.length, 3);
    assert.match(queries[0].sql, /CASE WHEN \$3::boolean THEN now\(\) \+ \$2::interval ELSE expires_at END/);
    assert.deepEqual(queries[0].params, ['123', '1 month', true, 2]);
    assert.deepEqual(queries[1].params, ['123', null, true, 2]);
    assert.deepEqual(queries[2].params, ['123', null, false, 2]);
  });

  it('rejects invalid barcodes and missing rows without running unsafe queries', async () => {
    let queryCount = 0;
    const pool = {
      async query() {
        queryCount += 1;
        return { rowCount: 0, rows: [] };
      },
    };

    const empty = await requestRoute({ pool, method: 'POST', body: { barcode: '  ' } });
    const tooLong = await requestRoute({
      pool, method: 'POST', body: { barcode: 'x'.repeat(51) },
    });
    const invalidId = await requestRoute({ pool, method: 'DELETE', path: '/0' });
    const missing = await requestRoute({
      pool, method: 'PUT', path: '/10', body: { barcode: '123' },
    });

    assert.equal(empty.status, 400);
    assert.equal(tooLong.status, 400);
    assert.equal(invalidId.status, 400);
    assert.equal(missing.status, 404);
    assert.equal(queryCount, 1);
  });

  it('appends or atomically replaces validated CSV barcode rows', async () => {
    const poolQueries = [];
    const clientQueries = [];
    const pool = {
      async query(sql, params) {
        poolQueries.push({ sql, params });
        return { rowCount: 2, rows: [] };
      },
      async connect() {
        return {
          async query(sql, params) {
            clientQueries.push({ sql, params });
            return { rows: [], rowCount: 0 };
          },
          release() {
            clientQueries.push({ sql: 'RELEASE' });
          },
        };
      },
    };

    const append = await requestRoute({
      pool, method: 'POST', path: '/upload-csv',
      body: { mode: 'append', barcodes: ['123', '456'] },
    });
    const replace = await requestRoute({
      pool, method: 'POST', path: '/upload-csv',
      body: { mode: 'replace', barcodes: ['789'] },
    });
    const invalid = await requestRoute({
      pool, method: 'POST', path: '/upload-csv',
      body: { mode: 'replace', barcodes: ['valid', ''] },
    });

    assert.equal(append.status, 200);
    assert.deepEqual(append.body, { success: true, inserted: 2 });
    assert.equal(replace.status, 200);
    assert.deepEqual(replace.body, { success: true, inserted: 1 });
    assert.equal(invalid.status, 400);
    assert.equal(poolQueries.length, 1);
    assert.deepEqual(clientQueries.map(query => query.sql), [
      'BEGIN',
      'LOCK TABLE exclusion_list IN SHARE ROW EXCLUSIVE MODE',
      'DELETE FROM exclusion_list',
      'INSERT INTO exclusion_list (barcode, expires_at) SELECT barcode, now() + $2::interval FROM unnest($1::varchar[]) AS uploaded(barcode)',
      'COMMIT',
      'RELEASE',
    ]);
    assert.deepEqual(clientQueries[3].params, [['789'], null]);
  });

  it('maps timed durations to intervals and keeps expiry on edit unless a duration is sent', async () => {
    const calls = [];
    const pool = {
      async query(sql, params) {
        calls.push({ sql, params });
        return { rowCount: 1, rows: [{ id: 2, barcode: '123' }] };
      },
    };

    const timed = await requestRoute({
      pool, method: 'POST', body: { barcode: '123', duration: 'month' },
    });
    const untimed = await requestRoute({
      pool, method: 'PUT', path: '/2', body: { barcode: '456' },
    });
    const invalid = await requestRoute({
      pool, method: 'POST', body: { barcode: '123', duration: 'decade' },
    });

    assert.equal(timed.status, 201);
    assert.deepEqual(calls[0].params, ['123', '1 month']);
    assert.equal(untimed.status, 200);
    assert.deepEqual(calls[1].params, ['456', null, false, 2]);
    assert.equal(invalid.status, 400);
    assert.equal(calls.length, 2);
  });

  it('rolls back a failed replacement and releases the database client', async () => {
    const statements = [];
    const pool = {
      async connect() {
        return {
          async query(sql) {
            statements.push(sql);
            if (sql.startsWith('INSERT')) throw new Error('database failure');
            return { rows: [] };
          },
          release() {
            statements.push('RELEASE');
          },
        };
      },
    };

    const response = await requestRoute({
      pool, method: 'POST', path: '/upload-csv',
      body: { mode: 'replace', barcodes: ['123'] },
    });

    assert.equal(response.status, 500);
    assert.deepEqual(statements.slice(-2), ['ROLLBACK', 'RELEASE']);
  });
});

describe('exclusion list admin gating in server.js', () => {
  function loadIsAdminOnlyMutation() {
    const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
    const start = source.indexOf('function requireAuthenticatedTenant(');
    const end = source.indexOf('// Login endpoint handler', start);
    assert.ok(start >= 0 && end > start);
    return vm.runInNewContext(
      `${source.slice(start, end)}; ({ isAdminOnlyMutation })`,
      { CURRENT_TENANT_ID: 'test' }
    ).isAdminOnlyMutation;
  }

  it('lets standard users add, edit and delete rows but keeps CSV upload admin-only', () => {
    const isAdminOnlyMutation = loadIsAdminOnlyMutation();
    const req = (method, path) => ({ method, path });
    assert.equal(isAdminOnlyMutation(req('POST', '/api/exclusion-list')), false);
    assert.equal(isAdminOnlyMutation(req('PUT', '/api/exclusion-list/12')), false);
    assert.equal(isAdminOnlyMutation(req('DELETE', '/api/exclusion-list/12')), false);
    assert.equal(isAdminOnlyMutation(req('POST', '/api/exclusion-list/upload-csv')), true);
  });
});
