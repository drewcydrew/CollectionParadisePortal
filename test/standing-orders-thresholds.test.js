const assert = require('node:assert/strict');
const express = require('express');
const test = require('node:test');

const createStandingOrdersThresholdsRouter = require('../routes/standing-orders-thresholds');

function createTestDatabase(initialRows = []) {
  let rows = initialRows.map(row => ({ ...row }));
  let stageTwoRows = [
    { id: 1, condition_key: 'five_copy_last_year_total', checkout_threshold: '700' },
    { id: 2, condition_key: 'five_copy_last_year_per_item', checkout_threshold: '8' },
    { id: 3, condition_key: 'four_copy_last_year_total', checkout_threshold: '300' },
    { id: 4, condition_key: 'four_copy_three_year_per_item', checkout_threshold: '7' }
  ];
  let stageThreeRows = [
    { id: 1, condition_key: 'four_copy_window_per_item', checkout_threshold: '7' },
    { id: 2, condition_key: 'five_copy_window_per_item', checkout_threshold: '8' }
  ];
  let minimumHeldItems = 3;
  let nextId = rows.reduce((max, row) => Math.max(max, row.id), 0) + 1;
  let nextStageTwoId = stageTwoRows.length + 1;
  let nextStageThreeId = stageThreeRows.length + 1;
  let connectionCount = 0;

  const pool = {
    async query(sql) {
      if (sql.includes('FROM standing_orders_settings')) {
        return { rows: [{ setting_value: minimumHeldItems }] };
      }
      if (sql.includes('FROM standing_orders_stage_two_thresholds')) {
        return { rows: [...stageTwoRows].sort((a, b) => a.condition_key.localeCompare(b.condition_key)) };
      }
      if (sql.includes('FROM standing_orders_stage_three_thresholds')) {
        return { rows: [...stageThreeRows].sort((a, b) => a.condition_key.localeCompare(b.condition_key)) };
      }
      return {
        rows: [...rows].sort((a, b) =>
          Number(a.checkout_threshold) - Number(b.checkout_threshold) ||
          Number(a.order_quantity) - Number(b.order_quantity) ||
          a.id - b.id)
      };
    },
    async connect() {
      connectionCount += 1;
      let snapshot;
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN') {
            snapshot = {
              rows: rows.map(row => ({ ...row })),
              stageTwoRows: stageTwoRows.map(row => ({ ...row })),
              stageThreeRows: stageThreeRows.map(row => ({ ...row })),
              minimumHeldItems
            };
          }
          if (sql.startsWith('DELETE FROM standing_orders_thresholds')) rows = [];
          if (sql.startsWith('DELETE FROM standing_orders_stage_two_thresholds')) stageTwoRows = [];
          if (sql.startsWith('DELETE FROM standing_orders_stage_three_thresholds')) stageThreeRows = [];
          if (sql.startsWith('INSERT INTO standing_orders_stage_two_thresholds')) {
            stageTwoRows.push({
              id: nextStageTwoId++,
              condition_key: params[0],
              checkout_threshold: String(params[1])
            });
            return { rows: [] };
          }
          if (sql.startsWith('INSERT INTO standing_orders_stage_three_thresholds')) {
            stageThreeRows.push({
              id: nextStageThreeId++,
              condition_key: params[0],
              checkout_threshold: String(params[1])
            });
            return { rows: [] };
          }
          if (sql.startsWith('INSERT INTO standing_orders_settings')) {
            minimumHeldItems = Number(params[0]);
            return { rows: [] };
          }
          if (sql.startsWith('INSERT INTO standing_orders_thresholds')) {
            const row = {
              id: nextId++,
              checkout_threshold: String(params[0]),
              order_quantity: String(params[1])
            };
            rows.push(row);
            return { rows: [row] };
          }
          if (sql === 'ROLLBACK') {
            rows = snapshot.rows;
            stageTwoRows = snapshot.stageTwoRows;
            stageThreeRows = snapshot.stageThreeRows;
            minimumHeldItems = snapshot.minimumHeldItems;
          }
          if (sql.startsWith('INSERT INTO')) return { rows: [rows[rows.length - 1]] };
          return { rows: [] };
        },
        release() {}
      };
    }
  };

  return {
    pool,
    get rows() { return rows; },
    get stageThreeRows() { return stageThreeRows; },
    get minimumHeldItems() { return minimumHeldItems; },
    get connectionCount() { return connectionCount; }
  };
}

async function createApi(database, t) {
  const app = express();
  app.use(express.json());
  app.use('/api/standing-orders-thresholds', createStandingOrdersThresholdsRouter(database.pool));
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));
  return `http://127.0.0.1:${server.address().port}/api/standing-orders-thresholds`;
}

test('public GET returns shared thresholds ordered by checkout threshold', async t => {
  const database = createTestDatabase([
    { id: 2, checkout_threshold: '7', order_quantity: '2' },
    { id: 1, checkout_threshold: '4', order_quantity: '1' },
    { id: 3, checkout_threshold: '10', order_quantity: '3' }
  ]);
  const response = await fetch(await createApi(database, t));

  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.thresholds.map(row => row.checkout_threshold), ['4', '7', '10']);
  assert.equal(result.stageTwoThresholds.length, 4);
  assert.equal(result.stageThreeThresholds.length, 2);
  assert.equal(result.minimumHeldItems, 3);
});

test('public PUT replaces both stages while preserving flat legacy thresholds', async t => {
  const database = createTestDatabase([
    { id: 1, checkout_threshold: '4', order_quantity: '1' },
    { id: 2, checkout_threshold: '7', order_quantity: '2' },
    { id: 3, checkout_threshold: '10', order_quantity: '3' }
  ]);
  const response = await fetch(await createApi(database, t), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      thresholds: [
        { checkout_threshold: 2, order_quantity: 1 },
        { checkout_threshold: 3, order_quantity: 2 },
        { checkout_threshold: 6, order_quantity: 3 }
      ],
      stageTwoThresholds: [
        { condition_key: 'five_copy_last_year_total', checkout_threshold: 800 },
        { condition_key: 'five_copy_last_year_per_item', checkout_threshold: 9 },
        { condition_key: 'four_copy_last_year_total', checkout_threshold: 350 },
        { condition_key: 'four_copy_three_year_per_item', checkout_threshold: 7.5 }
      ],
      stageThreeThresholds: [
        { condition_key: 'four_copy_window_per_item', checkout_threshold: 7.5 },
        { condition_key: 'five_copy_window_per_item', checkout_threshold: 9 }
      ],
      minimumHeldItems: 5
    })
  });

  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.thresholds.map(row => row.checkout_threshold), ['2', '3', '6']);
  assert.equal(result.stageTwoThresholds.length, 4);
  assert.deepEqual(
    result.stageThreeThresholds.map(row => [row.condition_key, row.checkout_threshold]),
    [
      ['four_copy_window_per_item', 7.5],
      ['five_copy_window_per_item', 9]
    ]
  );
  assert.deepEqual(
    database.stageThreeRows.map(row => [row.condition_key, row.checkout_threshold]),
    [
      ['four_copy_window_per_item', '7.5'],
      ['five_copy_window_per_item', '9']
    ]
  );
  assert.equal(result.minimumHeldItems, 5);
  assert.equal(database.minimumHeldItems, 5);

  const invalidResponse = await fetch(await createApi(database, t), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      thresholds: [
        { checkout_threshold: 2, order_quantity: 1 },
        { checkout_threshold: 3, order_quantity: 2 },
        { checkout_threshold: 6, order_quantity: 3 }
      ],
      stageTwoThresholds: [
        { condition_key: 'five_copy_last_year_total', checkout_threshold: 800 }
      ],
      stageThreeThresholds: [
        { condition_key: 'four_copy_window_per_item', checkout_threshold: 7 }
      ]
    })
  });

  assert.equal(invalidResponse.status, 400);
});

test('public PUT rejects invalid Step 3 threshold sets before connecting to the database', async t => {
  const database = createTestDatabase();
  const url = await createApi(database, t);
  for (const stageThreeThresholds of [
    [
      { condition_key: 'four_copy_window_per_item', checkout_threshold: -1 },
      { condition_key: 'five_copy_window_per_item', checkout_threshold: 8 }
    ],
    [
      { condition_key: 'four_copy_window_per_item', checkout_threshold: 9 },
      { condition_key: 'five_copy_window_per_item', checkout_threshold: 8 }
    ]
  ]) {
    const response = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
      thresholds: [
        { checkout_threshold: 2, order_quantity: 1 },
        { checkout_threshold: 3, order_quantity: 2 },
        { checkout_threshold: 6, order_quantity: 3 }
      ],
        stageThreeThresholds
      })
    });

    assert.equal(response.status, 400);
  }
  assert.equal(database.connectionCount, 0);
});

test('public PUT rejects invalid minimum-held-items values before connecting to the database', async t => {
  const database = createTestDatabase();
  const url = await createApi(database, t);
  for (const minimumHeldItems of [0, 1.5, 'not-a-number']) {
    const response = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        thresholds: [
          { checkout_threshold: 2, order_quantity: 1 },
          { checkout_threshold: 3, order_quantity: 2 },
          { checkout_threshold: 6, order_quantity: 3 }
        ],
        minimumHeldItems
      })
    });
    assert.equal(response.status, 400);
  }
  assert.equal(database.connectionCount, 0);
});

test('public PUT atomically replaces all tiers and returns saved rows', async t => {
  const database = createTestDatabase([
    { id: 1, checkout_threshold: '1', order_quantity: '1' },
    { id: 2, checkout_threshold: '2', order_quantity: '2' },
    { id: 3, checkout_threshold: '3', order_quantity: '3' }
  ]);
  const response = await fetch(await createApi(database, t), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      thresholds: [
        { checkout_threshold: 2.5, order_quantity: 1 },
        { checkout_threshold: 8, order_quantity: 2 },
        { checkout_threshold: 15, order_quantity: 3 },
        { checkout_threshold: 24, order_quantity: 4 }
      ]
    })
  });

  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.success, true);
  assert.deepEqual(result.thresholds.map(row => row.order_quantity), ['1', '2', '3', '4']);
  assert.deepEqual(database.rows.map(row => row.checkout_threshold), ['2.5', '8', '15', '24']);
});

test('public PUT rejects malformed tiers without changing the saved list', async t => {
  const database = createTestDatabase([
    { id: 1, checkout_threshold: '4', order_quantity: '1' },
    { id: 2, checkout_threshold: '7', order_quantity: '2' },
    { id: 3, checkout_threshold: '10', order_quantity: '3' }
  ]);
  const originalRows = database.rows.map(row => ({ ...row }));
  const url = await createApi(database, t);

  for (const thresholds of [
    [{ checkout_threshold: 4, order_quantity: 1 }],
    [
      { checkout_threshold: 4, order_quantity: 1 },
      { checkout_threshold: 7, order_quantity: 3 },
      { checkout_threshold: 10, order_quantity: 3 }
    ],
    [
      { checkout_threshold: 4, order_quantity: 1 },
      { checkout_threshold: 10, order_quantity: 2 },
      { checkout_threshold: 8, order_quantity: 3 }
    ],
    [
      { checkout_threshold: -1, order_quantity: 1 },
      { checkout_threshold: 7, order_quantity: 2 },
      { checkout_threshold: 10, order_quantity: 3 }
    ]
  ]) {
    const response = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ thresholds })
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).success, false);
  }

  assert.equal(database.connectionCount, 0);
  assert.deepEqual(database.rows, originalRows);
});
