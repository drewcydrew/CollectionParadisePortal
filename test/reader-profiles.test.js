const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');

const createReaderProfilesRouter = require('../routes/reader-profiles');

const validDetails = {
  summary: 'Readers interested in history.',
  libraryCodes: ['MAIN', 'EAST'],
  collectionCodes: ['FIC'],
  subtopics: [{ name: 'Local history', percent: 100, description: 'Regional titles' }],
  readerCharacteristics: ['Adult readers'],
  circulationInsights: ['Strong demand'],
  collectionGaps: ['Recent titles']
};

function createPool(initialRows = []) {
  const rows = initialRows.map(row => ({ ...row }));
  let nextId = rows.reduce((max, row) => Math.max(max, row.id), 0) + 1;

  async function query(sql, params = []) {
    if (sql.includes('WHERE id = $1')) {
      return { rows: rows.filter(row => row.id === params[0]).map(row => ({ ...row })) };
    }
    if (sql.includes('ORDER BY LOWER(name)')) {
      return {
        rows: rows
          .slice()
          .sort((left, right) => left.name.localeCompare(right.name))
          .map(({ id, name }) => ({ id, name }))
      };
    }
    throw new Error(`Unexpected pool query: ${sql}`);
  }

  return {
    rows,
    async query(sql, params) {
      return query(sql, params);
    },
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.startsWith('SELECT pg_advisory_xact_lock')) {
            return { rows: [] };
          }
          if (sql.includes('WHERE LOWER(BTRIM(name))')) {
            const [name, excludedId] = params;
            return {
              rows: rows.filter(row => row.name.trim().toLowerCase() === name.toLowerCase() &&
                row.id !== excludedId).map(row => ({ id: row.id }))
            };
          }
          if (sql.startsWith('INSERT INTO reader_profiles')) {
            const row = { id: nextId++, name: params[0], details: JSON.parse(params[1]) };
            rows.push(row);
            return { rows: [{ ...row }] };
          }
          if (sql.startsWith('UPDATE reader_profiles')) {
            const row = rows.find(entry => entry.id === params[2]);
            if (!row) return { rows: [] };
            row.name = params[0];
            row.details = JSON.parse(params[1]);
            return { rows: [{ ...row }] };
          }
          throw new Error(`Unexpected client query: ${sql}`);
        },
        release() {}
      };
    }
  };
}

async function requestRoute({ pool, method = 'GET', path = '/', body }) {
  const app = express();
  app.use(express.json());
  app.use('/api/reader-profiles', createReaderProfilesRouter(pool));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const payload = body === undefined ? null : JSON.stringify(body);
    return await new Promise((resolve, reject) => {
      const request = http.request({
        hostname: '127.0.0.1',
        port: server.address().port,
        path: `/api/reader-profiles${path}`,
        method,
        headers: payload ? {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        } : undefined
      }, response => {
        let responseBody = '';
        response.setEncoding('utf8');
        response.on('data', chunk => { responseBody += chunk; });
        response.on('end', () => resolve({
          status: response.statusCode,
          body: JSON.parse(responseBody)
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

test('reader profiles can be listed, loaded, created, and updated', async () => {
  const pool = createPool();
  const create = await requestRoute({
    pool,
    method: 'POST',
    body: { name: 'History Readers', details: validDetails }
  });
  const list = await requestRoute({ pool });
  const load = await requestRoute({ pool, path: `/${create.body.profile.id}` });
  const update = await requestRoute({
    pool,
    method: 'PUT',
    path: `/${create.body.profile.id}`,
    body: { name: 'Regional History Readers', details: { ...validDetails, summary: 'Updated summary.' } }
  });

  assert.equal(create.status, 201);
  assert.equal(create.body.profile.name, 'History Readers');
  assert.deepEqual(create.body.profile.details, validDetails);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.profiles, [{ id: create.body.profile.id, name: 'History Readers' }]);
  assert.equal(load.status, 200);
  assert.deepEqual(load.body.profile.details, validDetails);
  assert.equal(update.status, 200);
  assert.equal(update.body.profile.name, 'Regional History Readers');
  assert.equal(update.body.profile.details.summary, 'Updated summary.');
});

test('reader profiles reject duplicate names and invalid data', async () => {
  const pool = createPool([{ id: 4, name: 'History Readers', details: validDetails }]);
  const duplicate = await requestRoute({
    pool,
    method: 'POST',
    body: { name: ' history readers ', details: validDetails }
  });
  const invalidDetails = await requestRoute({
    pool,
    method: 'POST',
    body: { name: 'Empty Profile', details: { ...validDetails, subtopics: [] } }
  });
  const missingScope = await requestRoute({
    pool,
    method: 'POST',
    body: { name: 'Unscoped Profile', details: { ...validDetails, collectionCodes: [] } }
  });
  const omittedScope = await requestRoute({
    pool,
    method: 'POST',
    body: {
      name: 'Omitted Scope Profile',
      details: { ...validDetails, collectionCodes: undefined }
    }
  });
  const missingScopeUpdate = await requestRoute({
    pool,
    method: 'PUT',
    path: '/4',
    body: { name: 'Unscoped Update', details: { ...validDetails, collectionCodes: undefined } }
  });
  const invalidId = await requestRoute({ pool, path: '/0' });
  const missing = await requestRoute({ pool, path: '/40' });

  assert.equal(duplicate.status, 409);
  assert.equal(invalidDetails.status, 400);
  assert.equal(missingScope.status, 400);
  assert.match(missingScope.body.error, /collectionCodes must contain at least one/);
  assert.equal(omittedScope.status, 400);
  assert.match(omittedScope.body.error, /collectionCodes must contain at least one/);
  assert.equal(missingScopeUpdate.status, 400);
  assert.match(missingScopeUpdate.body.error, /collectionCodes must contain at least one/);
  assert.equal(invalidId.status, 400);
  assert.equal(missing.status, 404);
  assert.equal(pool.rows.length, 1);
});

test('legacy reader-profile details without scope remain loadable', async () => {
  const legacyDetails = { ...validDetails };
  delete legacyDetails.libraryCodes;
  delete legacyDetails.collectionCodes;
  const pool = createPool([{ id: 12, name: 'Legacy Profile', details: legacyDetails }]);
  const loaded = await requestRoute({ pool, path: '/12' });
  assert.equal(loaded.status, 200);
  assert.equal(Object.hasOwn(loaded.body.profile.details, 'collectionCodes'), false);
});

test('updating a profile cannot take another profile name', async () => {
  const pool = createPool([
    { id: 4, name: 'History Readers', details: validDetails },
    { id: 5, name: 'Mystery Readers', details: validDetails }
  ]);
  const duplicateRename = await requestRoute({
    pool,
    method: 'PUT',
    path: '/5',
    body: { name: ' history readers ', details: validDetails }
  });
  const updateSameName = await requestRoute({
    pool,
    method: 'PUT',
    path: '/5',
    body: { name: 'Mystery Readers', details: { ...validDetails, summary: 'Edited details.' } }
  });

  assert.equal(duplicateRename.status, 409);
  assert.equal(pool.rows[1].name, 'Mystery Readers');
  assert.equal(updateSameName.status, 200);
  assert.equal(updateSameName.body.profile.details.summary, 'Edited details.');
});
