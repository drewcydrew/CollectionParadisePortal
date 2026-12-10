const assert = require('node:assert/strict');
const http = require('node:http');
const { describe, it } = require('node:test');
const express = require('express');

const createCropSyncRouter = require('../routes/crop-sync');
const createGardenSyncRouter = require('../routes/garden-sync');
const createCropTransferRouter = require('../routes/crop-transfer');
const createCropsRouter = require('../routes/crops');

const CULTIVATION = {
  version: 1,
  mode: 'weeding',
  query: { library: 'X', minCheckouts: 30 },
  fetchMode: 'lite',
  clientFilters: { hiddenStatuses: ['lost'], copyFilters: [1] },
  fetchCheckoutHistory: false,
  summary: 'books with more than 30 checkouts at library X',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastRefreshedAt: '2026-01-01T00:00:00.000Z',
  futureField: { kept: true }
};

// Minimal stateful stand-in for the crops table; JSONB params must arrive as JSON text (or null).
function createFakePool(initialCrops = []) {
  const crops = new Map(initialCrops.map(c => [c.crop_id, { ...c }]));

  function parseInsert(text, params) {
    const columns = text.match(/^INSERT INTO crops \(([^)]*)\)/)[1].split(',').map(c => c.trim());
    const valuesSql = text.slice(text.indexOf('VALUES') + 6, text.indexOf('ON CONFLICT')).replace(/NOW\(\)/g, 'NOW');
    const tuples = [...valuesSql.matchAll(/\(([^()]*)\)/g)].map(m => m[1].split(',').map(t => t.trim()));
    return tuples.map(tokens => {
      const row = {};
      columns.forEach((col, i) => {
        const token = tokens[i];
        const param = token.match(/^\$(\d+)/);
        let value;
        if (param) value = params[Number(param[1]) - 1];
        else if (token === 'NOW' || token === 'CURRENT_TIMESTAMP') value = new Date();
        else if (token === 'false') value = false;
        else value = token;
        if (col === 'cultivation') {
          assert.ok(value === null || typeof value === 'string', 'cultivation param must be JSON text or null');
          value = value === null ? null : JSON.parse(value);
        }
        row[col] = value;
      });
      return row;
    });
  }

  return {
    crops,
    async query(sql, params = []) {
      const text = sql.replace(/\s+/g, ' ').trim();
      if (/^(BEGIN|COMMIT|ROLLBACK)/.test(text)) return { rows: [], rowCount: 0 };
      if (/^INSERT INTO gardens/.test(text)) return { rows: [], rowCount: 0 };
      if (/^UPDATE gardens/.test(text)) return { rows: [], rowCount: 1 };
      if (/^SELECT created_by_firebase_id FROM gardens/.test(text)) {
        return { rows: [{ created_by_firebase_id: 'owner-1' }], rowCount: 1 };
      }
      if (/^INSERT INTO cropdata/.test(text)) return { rows: [], rowCount: 0 };
      if (/FROM cropdata/.test(text)) return { rows: [], rowCount: 0 };
      if (/FROM gardens g/.test(text)) {
        return { rows: [{ garden_id: params[0] }], rowCount: 1 };
      }
      if (/FROM saved_cultivations|FROM tile_templates/.test(text)) return { rows: [], rowCount: 0 };

      if (/^INSERT INTO crops/.test(text)) {
        const written = [];
        for (const incoming of parseInsert(text, params)) {
          const existing = crops.get(incoming.crop_id);
          const row = existing
            ? {
                ...incoming,
                created_date: existing.created_date,
                edited_date: incoming.edited_date ?? existing.edited_date,
                created_by: existing.created_by ?? incoming.created_by
              }
            : incoming;
          crops.set(row.crop_id, row);
          written.push({ ...row });
        }
        return { rows: written, rowCount: written.length };
      }

      if (/FROM crops c .*WHERE c\.garden_id = \$1/.test(text)) {
        const rows = [...crops.values()].filter(r => r.garden_id === params[0]).map(r => ({ ...r }));
        return { rows, rowCount: rows.length };
      }

      if (/FROM crops/.test(text)) {
        const ids = Array.isArray(params[0]) ? params[0] : [params[0]];
        const rows = ids.map(id => crops.get(id)).filter(Boolean).map(r => ({ ...r }));
        return { rows, rowCount: rows.length };
      }

      throw new Error(`Unexpected query: ${text}`);
    }
  };
}

async function request(mountPath, router, { method = 'GET', path = '', body }) {
  const app = express();
  app.use(express.json());
  app.use(mountPath, router);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const payload = body === undefined ? null : JSON.stringify(body);
    return await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port: server.address().port,
        path: `${mountPath}${path}`,
        method,
        headers: payload ? {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        } : undefined
      }, response => {
        let raw = '';
        response.setEncoding('utf8');
        response.on('data', chunk => { raw += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(raw) }));
      });
      req.on('error', reject);
      req.end(payload || undefined);
    });
  } finally {
    await new Promise((resolve, reject) => server.close(e => (e ? reject(e) : resolve())));
  }
}

function cropSync(pool, opts) {
  return request('/api/crop-sync', createCropSyncRouter(pool, {}, null), opts);
}

function gardenSync(pool, opts) {
  return request('/api/garden-sync', createGardenSyncRouter(pool, {}, null), opts);
}

const T1 = '2026-02-01T00:00:00.000Z';
const T2 = '2026-03-01T00:00:00.000Z';

describe('crop-sync cultivation', () => {
  it('stores cultivation unchanged and returns it on GET', async () => {
    const pool = createFakePool();
    const post = await cropSync(pool, {
      method: 'POST', path: '/crop-1',
      body: { crop: { name: 'A', created_by: 'owner-1', edited_date: T1, cultivation: CULTIVATION } }
    });
    assert.equal(post.status, 200);
    assert.deepEqual(post.body.crop.data.cultivation, CULTIVATION);

    const get = await cropSync(pool, { path: '/crop-1' });
    assert.equal(get.status, 200);
    assert.deepEqual(get.body.crop.cultivation, CULTIVATION);
  });

  it('keeps the stored value when cultivation is absent or null', async () => {
    const pool = createFakePool();
    await cropSync(pool, {
      method: 'POST', path: '/crop-1',
      body: { crop: { name: 'A', created_by: 'owner-1', edited_date: T1, cultivation: CULTIVATION } }
    });
    await cropSync(pool, { method: 'POST', path: '/crop-1', body: { crop: { name: 'B', edited_date: T2 } } });
    assert.deepEqual(pool.crops.get('crop-1').cultivation, CULTIVATION);

    await cropSync(pool, {
      method: 'POST', path: '/crop-1', body: { crop: { name: 'C', edited_date: T2, cultivation: null } }
    });
    assert.deepEqual(pool.crops.get('crop-1').cultivation, CULTIVATION);
  });

  it('only overwrites when the incoming edited_date is newer than or equal to the stored one', async () => {
    const pool = createFakePool();
    await cropSync(pool, {
      method: 'POST', path: '/crop-1',
      body: { crop: { created_by: 'owner-1', edited_date: T2, cultivation: CULTIVATION } }
    });

    const next = { ...CULTIVATION, summary: 'newer' };
    await cropSync(pool, { method: 'POST', path: '/crop-1', body: { crop: { edited_date: T1, cultivation: next } } });
    assert.deepEqual(pool.crops.get('crop-1').cultivation, CULTIVATION);

    await cropSync(pool, { method: 'POST', path: '/crop-1', body: { crop: { cultivation: next } } });
    assert.deepEqual(pool.crops.get('crop-1').cultivation, CULTIVATION);

    await cropSync(pool, { method: 'POST', path: '/crop-1', body: { crop: { edited_date: T2, cultivation: next } } });
    assert.deepEqual(pool.crops.get('crop-1').cultivation, next);
  });

  it('accepts target cultivation with an object targetQuery and stores it unchanged', async () => {
    const pool = createFakePool();
    const target = { version: 1, kind: 'target', targetQuery: { barcode: '123', library: 'X' }, summary: 'target' };
    const res = await cropSync(pool, {
      method: 'POST', path: '/crop-1',
      body: { crop: { name: 'T', created_by: 'owner-1', edited_date: T1, cultivation: target } }
    });
    assert.equal(res.status, 200);
    assert.deepEqual(pool.crops.get('crop-1').cultivation, target);
  });

  it('rejects invalid cultivation payloads with 400', async () => {
    const pool = createFakePool();
    const invalid = [
      'text',
      ['query'],
      42,
      { version: 1 },
      { query: 'nope' },
      { query: [] },
      { query: {}, padding: 'x'.repeat(16 * 1024) },
      { kind: 'target' },
      { kind: 'target', targetQuery: 'nope' }
    ];
    for (const cultivation of invalid) {
      const res = await cropSync(pool, {
        method: 'POST', path: '/crop-1', body: { crop: { created_by: 'owner-1', cultivation } }
      });
      assert.equal(res.status, 400, JSON.stringify(cultivation).slice(0, 40));
    }
    assert.equal(pool.crops.size, 0);
  });
});

describe('garden-sync cultivation', () => {
  it('round-trips cultivation for each crop and preserves it when omitted', async () => {
    const pool = createFakePool();
    const second = { ...CULTIVATION, mode: 'find', query: { author: 'Y' } };
    const post = await gardenSync(pool, {
      method: 'POST', path: '/garden-1',
      body: {
        crops: [
          { crop_id: 'c1', created_by: 'owner-1', edited_date: T1, cultivation: CULTIVATION },
          { crop_id: 'c2', created_by: 'owner-1', edited_date: T1, cultivation: second },
          { crop_id: 'c3', created_by: 'owner-1', edited_date: T1 }
        ]
      }
    });
    assert.equal(post.status, 200);

    // c1 resent without cultivation (older app) must not be wiped
    await gardenSync(pool, {
      method: 'POST', path: '/garden-1',
      body: { crops: [{ crop_id: 'c1', name: 'renamed', edited_date: T2 }] }
    });

    const get = await gardenSync(pool, { path: '/garden-1' });
    assert.equal(get.status, 200);
    const byId = Object.fromEntries(get.body.crops.map(c => [c.crop_id, c.cultivation]));
    assert.deepEqual(byId.c1, CULTIVATION);
    assert.deepEqual(byId.c2, second);
    assert.equal(byId.c3, null);
  });

  it('does not overwrite with an older edited_date and rejects invalid payloads', async () => {
    const pool = createFakePool();
    await gardenSync(pool, {
      method: 'POST', path: '/garden-1',
      body: { crops: [{ crop_id: 'c1', created_by: 'owner-1', edited_date: T2, cultivation: CULTIVATION }] }
    });
    await gardenSync(pool, {
      method: 'POST', path: '/garden-1',
      body: { crops: [{ crop_id: 'c1', edited_date: T1, cultivation: { ...CULTIVATION, summary: 'old' } }] }
    });
    assert.deepEqual(pool.crops.get('c1').cultivation, CULTIVATION);

    const bad = await gardenSync(pool, {
      method: 'POST', path: '/garden-1',
      body: { crops: [{ crop_id: 'c2', created_by: 'owner-1', cultivation: { version: 1 } }] }
    });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /crops\[0\]\.cultivation/);
  });
});

describe('crop copy cultivation', () => {
  const source = {
    crop_id: 'src', name: 'S', type: null, image_url: null, notes: null, notifytarget: null,
    tileconfig: null, created_date: new Date(T1), edited_date: new Date(T1), deleted: false,
    garden_id: 'garden-1', created_by: 'owner-1', cultivation: CULTIVATION
  };

  it('crop-transfer copy duplicates cultivation onto the new crop', async () => {
    const pool = createFakePool([source]);
    const res = await request('/api/crop-transfer', createCropTransferRouter(pool, {}, null), {
      method: 'POST',
      body: { crop_ids: ['src'], target_garden_id: 'garden-2', operation: 'copy' }
    });
    assert.equal(res.status, 200);
    const copy = pool.crops.get(res.body.crops[0].new_crop_id);
    assert.equal(copy.garden_id, 'garden-2');
    assert.deepEqual(copy.cultivation, CULTIVATION);
  });

  it('POST /api/crops/copy duplicates cultivation onto the new crop', async () => {
    const pool = createFakePool([source]);
    const res = await request('/api/crops', createCropsRouter(pool, {}, null), {
      method: 'POST', path: '/copy',
      body: { crop_id: 'src', new_garden_id: 'garden-2', new_crop_id: 'dst' }
    });
    assert.equal(res.status, 200);
    assert.deepEqual(pool.crops.get('dst').cultivation, CULTIVATION);
    assert.deepEqual(res.body.data.cultivation, CULTIVATION);
  });
});
