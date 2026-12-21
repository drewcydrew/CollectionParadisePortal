const assert = require('node:assert/strict');
const http = require('node:http');
const { describe, it } = require('node:test');
const express = require('express');

const createUsersRouter = require('../routes/users');

const TENANT_ID = 'Demo';

// In-memory users table that answers the SQL the list route sends.
function createFakePool(initialRows, { insertThrows = false } = {}) {
  const rows = initialRows.map((row) => ({ is_active: true, deleted_at: null, ...row }));
  const queries = [];

  const label = (row) => (row.display_name || '').trim() || (row.email || '').trim() || row.firebase_id;

  return {
    rows,
    queries,
    async query(sql, params) {
      queries.push({ sql, params });
      const trimmed = sql.trim();

      if (trimmed.startsWith('SELECT')) {
        const ids = params[0];
        return {
          rows: rows
            .filter((row) => ids.includes(row.firebase_id))
            .map((row) => ({
              id: row.id,
              firebase_id: row.firebase_id,
              email: row.email,
              display_name: row.display_name,
              display_label: label(row),
              is_listed: row.is_active !== false && row.deleted_at === null
            }))
            .sort((a, b) => a.display_label.localeCompare(b.display_label))
        };
      }

      if (trimmed.startsWith('INSERT INTO users')) {
        if (insertThrows) {
          throw new Error('insert failed');
        }
        const [ids, emails, names] = params;
        const inserted = [];
        ids.forEach((firebaseId, index) => {
          if (rows.some((row) => row.firebase_id === firebaseId)) return;
          rows.push({
            id: `row-${firebaseId}`,
            firebase_id: firebaseId,
            email: emails[index],
            display_name: names[index],
            is_active: true,
            deleted_at: null
          });
          inserted.push({ firebase_id: firebaseId });
        });
        return { rows: inserted, rowCount: inserted.length };
      }

      throw new Error(`Unexpected query: ${sql}`);
    }
  };
}

// Firestore with tenant memberships and users/{uid} profiles.
function createFakeFirestore({ memberIds, profiles }) {
  return {
    collectionGroup(name) {
      assert.equal(name, 'tenants');
      return {
        where(field, op, value) {
          assert.deepEqual([field, op, value], ['tenantId', '==', TENANT_ID]);
          return {
            async get() {
              return {
                docs: memberIds.map((uid) => ({
                  data: () => ({ tenantId: TENANT_ID }),
                  ref: { parent: { parent: { id: uid } } }
                }))
              };
            }
          };
        }
      };
    },
    collection(name) {
      assert.equal(name, 'users');
      return { doc: (id) => ({ id }) };
    },
    async getAll(...refs) {
      return refs.map((ref) => {
        const profile = profiles[ref.id];
        return profile
          ? { id: ref.id, exists: true, data: () => profile }
          : { id: ref.id, exists: false, data: () => undefined };
      });
    }
  };
}

async function requestUsers({ pool, firestore, signedIn = true }) {
  const app = express();
  app.use((req, _res, next) => {
    req.session = signedIn
      ? { authenticated: true, firebase: { uid: 'me' }, tenancy: { id: TENANT_ID } }
      : {};
    next();
  });
  app.use('/api/users', createUsersRouter(pool, {}, null, firestore));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    return await new Promise((resolve, reject) => {
      const request = http.request({
        hostname: '127.0.0.1',
        port: server.address().port,
        path: '/api/users',
        method: 'GET'
      }, (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => { body += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(body) }));
      });
      request.on('error', reject);
      request.end();
    });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

const hasInsert = (pool) => pool.queries.some((q) => q.sql.trim().startsWith('INSERT'));
const listedIds = (body) => body.map((user) => user.firebase_id);

describe('GET /api/users', () => {
  it('lists members who all have rows without inserting', async () => {
    const pool = createFakePool([
      { id: '1', firebase_id: 'alice', email: 'alice@example.com', display_name: 'Alice' },
      { id: '2', firebase_id: 'bob', email: 'bob@example.com', display_name: 'Bob' }
    ]);
    const firestore = createFakeFirestore({ memberIds: ['alice', 'bob'], profiles: {} });

    const response = await requestUsers({ pool, firestore });

    assert.equal(response.status, 200);
    assert.deepEqual(listedIds(response.body), ['alice', 'bob']);
    assert.equal(response.body[0].is_listed, undefined);
    assert.equal(hasInsert(pool), false);
  });

  it('adds a missing member from their Firestore profile and lists them', async () => {
    const pool = createFakePool([
      { id: '1', firebase_id: 'alice', email: 'alice@example.com', display_name: 'Alice' }
    ]);
    const firestore = createFakeFirestore({
      memberIds: ['alice', 'carol'],
      profiles: { carol: { userId: 'carol', email: '  Carol@Example.COM ', displayName: '  Carol  ' } }
    });

    const response = await requestUsers({ pool, firestore });

    assert.equal(response.status, 200);
    assert.deepEqual(listedIds(response.body), ['alice', 'carol']);
    const insert = pool.queries.find((q) => q.sql.trim().startsWith('INSERT'));
    assert.match(insert.sql, /ON CONFLICT \(firebase_id\) DO NOTHING/);
    assert.deepEqual(insert.params, [['carol'], ['carol@example.com'], ['Carol']]);
    assert.equal(pool.queries.filter((q) => q.sql.trim().startsWith('SELECT')).length, 2);
  });

  it('drops an invalid email and shortens a long display name', async () => {
    const pool = createFakePool([]);
    const firestore = createFakeFirestore({
      memberIds: ['dave'],
      profiles: { dave: { email: 'not-an-email', displayName: 'D'.repeat(200) } }
    });

    const response = await requestUsers({ pool, firestore });

    assert.equal(response.status, 200);
    const insert = pool.queries.find((q) => q.sql.trim().startsWith('INSERT'));
    assert.deepEqual(insert.params[1], [null]);
    assert.equal(insert.params[2][0].length, 120);
  });

  it('skips members with no profile or a mismatched profile', async () => {
    const pool = createFakePool([
      { id: '1', firebase_id: 'alice', email: 'alice@example.com', display_name: 'Alice' }
    ]);
    const firestore = createFakeFirestore({
      memberIds: ['alice', 'ghost', 'impostor'],
      profiles: { impostor: { userId: 'someone-else', email: 'x@example.com' } }
    });

    const response = await requestUsers({ pool, firestore });

    assert.equal(response.status, 200);
    assert.deepEqual(listedIds(response.body), ['alice']);
    assert.equal(hasInsert(pool), false);
  });

  it('leaves deactivated members out without reactivating them', async () => {
    const pool = createFakePool([
      { id: '1', firebase_id: 'alice', email: 'alice@example.com', display_name: 'Alice' },
      { id: '2', firebase_id: 'erin', email: 'erin@example.com', display_name: 'Erin', is_active: false },
      { id: '3', firebase_id: 'frank', email: 'frank@example.com', display_name: 'Frank', deleted_at: '2026-01-01' }
    ]);
    const firestore = createFakeFirestore({
      memberIds: ['alice', 'erin', 'frank'],
      profiles: { erin: { userId: 'erin' }, frank: { userId: 'frank' } }
    });

    const response = await requestUsers({ pool, firestore });

    assert.equal(response.status, 200);
    assert.deepEqual(listedIds(response.body), ['alice']);
    assert.equal(hasInsert(pool), false);
  });

  it('still lists existing members when adding fails', async () => {
    const pool = createFakePool(
      [{ id: '1', firebase_id: 'alice', email: 'alice@example.com', display_name: 'Alice' }],
      { insertThrows: true }
    );
    const firestore = createFakeFirestore({
      memberIds: ['alice', 'carol'],
      profiles: { carol: { userId: 'carol', email: 'carol@example.com' } }
    });

    const response = await requestUsers({ pool, firestore });

    assert.equal(response.status, 200);
    assert.deepEqual(listedIds(response.body), ['alice']);
  });

  it('still requires sign-in', async () => {
    const pool = createFakePool([]);
    const firestore = createFakeFirestore({ memberIds: [], profiles: {} });

    const response = await requestUsers({ pool, firestore, signedIn: false });

    assert.equal(response.status, 401);
    assert.equal(pool.queries.length, 0);
  });
});
