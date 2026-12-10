const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const createRouter = require('../routes/collection-thresholds');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createPage(initialRows = []) {
  const elements = new Map();
  function makeElement() {
    return {
      dataset: {}, style: {}, textContent: '', innerHTML: '', value: '', disabled: false,
      children: [], listeners: {}, attributes: {},
      appendChild(child) { this.children.push(child); },
      addEventListener(name, handler) { this.listeners[name] = handler; },
      setAttribute(name, value) { this.attributes[name] = value; }
    };
  }
  const document = {
    activeElement: null, addEventListener() {},
    createElement: makeElement,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeElement());
      return elements.get(id);
    }
  };
  const alerts = [];
  const context = vm.createContext({
    document, console: { error() {} }, alert: message => alerts.push(message),
    window: { setTimeout() {} }, URLSearchParams,
    fetch: async () => { throw new Error('Unexpected fetch'); }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/collection-thresholds.js'), 'utf8'), context);
  context.initialRows = initialRows;
  vm.runInContext('allRows = initialRows; buildLookups(); currentMetric = metrics[0] || ""; renderTable();', context);
  return {
    context, document, alerts,
    run(source) { return vm.runInContext(source, context); },
    cell(library = 'MAIN', field = 'threshold_value') {
      return context.makeGridCell('Turnover', 'Fiction', library, field, 0, library === 'MAIN' ? 0 : 1);
    }
  };
}

async function saveBatch(updates, initialRows = [], failAt = -1) {
  const calls = [];
  const rows = new Map(initialRows.map(row => [JSON.stringify([row.metric, row.collection, row.library]), { ...row }]));
  let writes = 0;
  let released = false;
  let flushed = false;
  let connected = false;
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (!sql.startsWith('INSERT')) return { rows: [], rowCount: 0 };
      if (writes++ === failAt) throw new Error('Simulated database failure');
      const [metric, collection, library, threshold_value, metric_value] = params;
      const key = JSON.stringify([metric, collection, library]);
      const existing = rows.get(key);
      const row = existing ? { ...existing } : { id: rows.size + 1, metric, collection, library, threshold_value, metric_value };
      const conflictSql = sql.split('DO UPDATE')[1];
      if (existing && conflictSql.includes('threshold_value =')) row.threshold_value = threshold_value;
      if (existing && conflictSql.includes('metric_value =')) row.metric_value = metric_value;
      rows.set(key, row);
      return { rows: [{ ...row }], rowCount: 1 };
    },
    release() { released = true; }
  };
  const pool = { async connect() { connected = true; return client; } };
  const cache = { flushAll() { assert.equal(calls.at(-1).sql, 'COMMIT'); flushed = true; } };
  const app = express();
  app.use(express.json());
  app.use('/api/collection-thresholds', createRouter(pool, {}, cache));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/collection-thresholds/batch`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ updates })
    });
    return { status: response.status, body: await response.json(), calls, released, flushed, connected };
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

const identity = { metric: 'Turnover', collection: 'Fiction', library: 'MAIN' };

test('missing rows use insert-only defaults and return persisted rows', async () => {
  const response = await saveBatch([
    { ...identity, metric_value: '12' },
    { ...identity, library: 'BRANCH', threshold_value: 0 },
    { ...identity, library: 'MOBILE', threshold_value: 5, metric_value: 7 }
  ]);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.rows.map(row => [row.threshold_value, row.metric_value]), [[0, 12], [0, null], [5, 7]]);
  assert.equal(response.body.updated, 3);
  assert.deepEqual(response.body.missing, []);
  assert.equal(response.released, true);
  assert.equal(response.flushed, true);
  assert.match(response.calls[1].sql, /ON CONFLICT \(metric, collection, library\) DO UPDATE/);
});

test('existing rows preserve omitted fields and repeated keys return their final state', async () => {
  const response = await saveBatch([
    { ...identity, metric_value: 9 },
    { ...identity, threshold_value: '30' },
    { ...identity, metric_value: null }
  ], [{ ...identity, id: 10, threshold_value: 20, metric_value: null }]);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.rows, [{ ...identity, id: 10, threshold_value: 30, metric_value: null }]);
  assert.equal(response.body.updated, 3);
  assert.doesNotMatch(response.calls[1].sql.split('DO UPDATE')[1], /threshold_value =/);
  assert.doesNotMatch(response.calls[2].sql.split('DO UPDATE')[1], /metric_value =/);
});

test('invalid integers and identity lengths are rejected before opening a transaction', async () => {
  for (const value of [null, '', ' ', true, [], {}, 1.5, 'bad', 2147483648, -2147483649]) {
    const response = await saveBatch([{ ...identity, threshold_value: value }]);
    assert.equal(response.status, 400, JSON.stringify(value));
    assert.equal(response.connected, false);
    if (value !== null) {
      const metricResponse = await saveBatch([{ ...identity, metric_value: value }]);
      assert.equal(metricResponse.status, 400, JSON.stringify(value));
    }
  }
  for (const update of [
    { ...identity },
    { ...identity, metric: '', threshold_value: 1 },
    { ...identity, metric: 'x'.repeat(51), threshold_value: 1 },
    { ...identity, collection: 'x'.repeat(101), threshold_value: 1 },
    { ...identity, library: 'x'.repeat(101), threshold_value: 1 }
  ]) {
    assert.equal((await saveBatch([update])).status, 400);
  }
  assert.equal((await saveBatch([])).status, 400);
});

test('integer boundaries and trimmed keys are accepted', async () => {
  const response = await saveBatch([{ ...identity, metric: ' Turnover ', threshold_value: -2147483648, metric_value: 2147483647 }]);
  assert.equal(response.status, 200);
  assert.equal(response.body.rows[0].metric, 'Turnover');
});

test('database failure rolls back the batch, releases the client and does not flush cache', async () => {
  const response = await saveBatch([
    { ...identity, threshold_value: 5 },
    { ...identity, library: 'BRANCH', metric_value: 10 }
  ], [], 1);
  assert.equal(response.status, 500);
  assert.equal(response.calls.at(-1).sql, 'ROLLBACK');
  assert.equal(response.released, true);
  assert.equal(response.flushed, false);
});

test('missing cells are editable, untouched blanks are no-ops, and clearing a draft undoes it', () => {
  const page = createPage();
  const cell = page.cell();
  assert.equal(cell.contentEditable, 'true');
  assert.equal(cell.dataset.missing, 'true');
  assert.equal(cell.textContent, '');
  cell.listeners.blur();
  assert.equal(page.run('dirty.size'), 0);
  assert.equal(page.alerts.length, 0);
  cell.textContent = '8';
  cell.listeners.blur();
  assert.equal(page.run('dirty.size'), 1);
  page.run('currentField = FIELD_METRIC_VALUE; renderTable(); currentField = FIELD_THRESHOLD; renderTable();');
  assert.equal(page.cell().textContent, '8');
  cell.textContent = '';
  cell.listeners.blur();
  assert.equal(page.run('dirty.size'), 0);
});

test('existing null metrics can be edited and cleared, but thresholds cannot be blank', () => {
  const page = createPage([{ ...identity, threshold_value: 10, metric_value: null }]);
  const cell = page.cell('MAIN', 'metric_value');
  cell.textContent = '4';
  cell.listeners.blur();
  assert.equal(page.run('dirty.size'), 1);
  cell.textContent = '';
  cell.listeners.blur();
  assert.equal(page.run('dirty.size'), 0);
  page.run('allRows[0].metric_value = 4;');
  cell.listeners.blur();
  assert.equal(page.run('dirty.get(dirtyKey("Turnover", "Fiction", "MAIN", FIELD_METRIC_VALUE))'), null);
  const threshold = page.cell();
  threshold.textContent = '';
  threshold.listeners.blur();
  assert.equal(threshold.textContent, '10');
  assert.equal(page.alerts.length, 1);
});

test('paste covers existing and missing cells and rejects invalid integers', () => {
  const page = createPage([{ ...identity, threshold_value: 10, metric_value: null }]);
  const first = page.cell();
  const second = page.cell('BRANCH');
  page.context.cells = [first, second];
  page.run('visibleCellGrid = [cells];');
  let prevented = false;
  page.context.handleGridPaste({ currentTarget: first, clipboardData: { getData: () => '20\t30\n' }, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(first.textContent, '20');
  assert.equal(second.textContent, '30');
  assert.equal(page.run('dirty.size'), 2);
  for (const value of ['bad', '1.5', '2147483648']) {
    assert.equal(page.context.applyCellValue(second, 'Turnover', 'Fiction', 'BRANCH', 'threshold_value', value, { silent: true }).ok, false);
    assert.equal(second.textContent, '30');
  }
});

test('save commits active input, locks controls, merges inserted defaults and prevents duplicate submissions', async () => {
  const page = createPage();
  const cell = page.cell('MAIN', 'metric_value');
  page.document.activeElement = cell;
  page.context.setActiveCell(cell);
  cell.textContent = '12';
  page.context.cells = [cell];
  page.run('visibleCellGrid = [cells];');
  let finish;
  let calls = 0;
  page.context.fetch = async (_url, options) => {
    calls += 1;
    assert.deepEqual(JSON.parse(options.body).updates, [{ ...identity, metric_value: 12 }]);
    return new Promise(resolve => { finish = resolve; });
  };
  const saving = page.context.saveChanges();
  assert.equal(cell.contentEditable, 'false');
  assert.equal(page.document.getElementById('refreshBtn').disabled, true);
  await page.context.saveChanges();
  await page.context.loadData();
  assert.equal(calls, 1);
  finish({ ok: true, json: async () => ({ success: true, rows: [{ ...identity, id: 1, threshold_value: 0, metric_value: 12 }] }) });
  await saving;
  assert.equal(page.context.getRow('Turnover', 'Fiction', 'MAIN').threshold_value, 0);
  assert.equal(page.run('dirty.size'), 0);
  assert.equal(page.document.getElementById('saveBtn').disabled, false);
});

test('failed or unconfirmed saves retain drafts and restore controls', async () => {
  for (const response of [
    { ok: false, json: async () => ({ success: false, error: 'Save failed' }) },
    { ok: true, json: async () => ({ success: true, rows: [] }) },
    { ok: true, json: async () => ({ success: true }) }
  ]) {
    const page = createPage();
    const cell = page.cell();
    cell.textContent = '5';
    cell.listeners.blur();
    page.context.fetch = async () => response;
    await page.context.saveChanges();
    assert.equal(page.run('dirty.size'), 1);
    assert.equal(page.context.getRow('Turnover', 'Fiction', 'MAIN'), undefined);
    assert.equal(page.document.getElementById('saveBtn').disabled, false);
  }
});

test('invalid focused input prevents saving and structured keys preserve separators', async () => {
  const page = createPage();
  const cell = page.cell();
  cell.textContent = 'bad';
  page.document.activeElement = cell;
  page.context.setActiveCell(cell);
  await page.context.saveChanges();
  assert.equal(page.run('dirty.size'), 0);
  assert.match(page.document.getElementById('statusMsg').textContent, /Invalid value/);
  const key = page.context.dirtyKey('A|B', 'C||D', 'E', 'metric_value');
  assert.deepEqual(JSON.parse(JSON.stringify(page.context.parseDirtyKey(key))), { metric: 'A|B', collection: 'C||D', library: 'E', field: 'metric_value' });
});

test('PostgreSQL migration, concurrent inserts and batch rollback', {
  skip: !process.env.COLLECTION_THRESHOLDS_TEST_DATABASE_URL
}, async () => {
  const { Pool } = require('pg');
  const schema = `thresholds_test_${process.pid}_${Date.now()}`;
  const pool = new Pool({
    connectionString: process.env.COLLECTION_THRESHOLDS_TEST_DATABASE_URL,
    options: `-c search_path=${schema}`,
    max: 4
  });
  let server;
  try {
    await pool.query(`CREATE SCHEMA ${schema}`);
    await pool.query(`CREATE TABLE collection_thresholds (
      id SERIAL PRIMARY KEY,
      metric VARCHAR(50) NOT NULL,
      collection VARCHAR(100) NOT NULL,
      library VARCHAR(100) NOT NULL,
      threshold_value INTEGER NOT NULL,
      metric_value INTEGER
    )`);
    const migration = fs.readFileSync(path.join(__dirname, '../collection_thresholds_unique.sql'), 'utf8');
    const client = await pool.connect();
    try {
      await client.query(`INSERT INTO collection_thresholds (metric, collection, library, threshold_value)
        VALUES ('Duplicate', 'Fiction', 'MAIN', 1), ('Duplicate', 'Fiction', 'MAIN', 2)`);
      await assert.rejects(client.query(migration), /Duplicate collection_thresholds/);
      await client.query('ROLLBACK');
      assert.equal((await client.query('SELECT COUNT(*)::integer AS total FROM collection_thresholds')).rows[0].total, 2);
      await client.query('TRUNCATE collection_thresholds RESTART IDENTITY');
      await client.query(migration);
      await client.query(migration);
      assert.equal((await client.query(`SELECT COUNT(*)::integer AS total FROM pg_index
        WHERE indrelid = 'collection_thresholds'::regclass AND indisunique`)).rows[0].total, 2);
      await client.query('DROP INDEX collection_thresholds_metric_collection_library_uidx');
      await client.query('CREATE UNIQUE INDEX equivalent_thresholds_key ON collection_thresholds (library, metric, collection) INCLUDE (threshold_value)');
      await client.query(migration);
      assert.equal((await client.query(`SELECT COUNT(*)::integer AS total FROM pg_index
        WHERE indrelid = 'collection_thresholds'::regclass AND indisunique`)).rows[0].total, 2);
    } finally {
      client.release();
    }

    let flushes = 0;
    const app = express();
    app.use(express.json());
    app.use('/api/collection-thresholds', createRouter(pool, {}, { flushAll() { flushes += 1; } }));
    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}/api/collection-thresholds`;
    const submit = async updates => {
      const response = await fetch(`${url}/batch`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ updates })
      });
      return { status: response.status, body: await response.json() };
    };
    const concurrent = await Promise.all([
      submit([{ ...identity, threshold_value: 25 }]),
      submit([{ ...identity, metric_value: 8 }])
    ]);
    assert.deepEqual(concurrent.map(response => response.status), [200, 200]);
    const persisted = (await pool.query('SELECT * FROM collection_thresholds')).rows;
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].threshold_value, 25);
    assert.equal(persisted[0].metric_value, 8);
    const mixed = await submit([
      { ...identity, metric_value: null },
      { ...identity, library: 'BRANCH', metric_value: 11 },
      { ...identity, library: 'MOBILE', threshold_value: 7 }
    ]);
    assert.equal(mixed.status, 200);
    assert.deepEqual(mixed.body.rows.map(row => [row.threshold_value, row.metric_value]), [[25, null], [0, 11], [7, null]]);
    const loaded = await (await fetch(url)).json();
    assert.equal(loaded.total, 3);
    const flushesBeforeFailure = flushes;
    await pool.query('ALTER TABLE collection_thresholds ADD CHECK (threshold_value <> -999)');
    const failed = await submit([
      { ...identity, library: 'ROLLBACK', threshold_value: 2 },
      { ...identity, threshold_value: -999 }
    ]);
    assert.equal(failed.status, 500);
    assert.equal(flushes, flushesBeforeFailure);
    assert.equal((await pool.query("SELECT COUNT(*)::integer AS total FROM collection_thresholds WHERE library = 'ROLLBACK'")).rows[0].total, 0);
    assert.equal((await pool.query("SELECT threshold_value FROM collection_thresholds WHERE library = 'MAIN'")).rows[0].threshold_value, 25);
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  }
});