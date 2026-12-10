const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const createRoute = require('../routes/book-club-plans');

async function startRoute(options = {}) {
  const calls = [];
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (/INSERT INTO book_club_plans/.test(sql)) {
        return {
          rows: [{
            id: 21,
            last_assignment: JSON.parse(params[8])
          }]
        };
      }
      if (/DELETE FROM book_club_plans/.test(sql)) {
        if (options.failPlanDelete) throw new Error('plan delete failed');
        return { rows: options.planNotFound ? [] : [{ id: Number(params[0]) }] };
      }
      return { rows: [] };
    },
    release() {
      calls.push({ sql: 'RELEASE', params: [] });
    }
  };
  const pool = { connect: async () => client };
  const app = express();
  app.use(express.json());
  app.use('/api/book-club-plans', createRoute(pool, {}, null));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, calls };
}

async function postPlan(route, payload) {
  return fetch(`http://127.0.0.1:${route.server.address().port}/api/book-club-plans`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

test('book club plan saves month and barcode fields while dual-writing week compatibility', { concurrency: false }, async () => {
  const route = await startRoute({});
  const payload = {
    name: 'Monthly plan',
    last_assignment: {
      assignments: {
        Club: [{
          title: 'The Book',
          month_number: 4,
          weekStart: 3,
          dateStart: '2026-04-01'
        }]
      }
    },
    assignments: [{
      club_name: 'Club',
      title: 'The Book',
      assigned_date: '2026-04-01',
      month_number: 4,
      week_number: 3,
      reference_barcode: '000123'
    }]
  };

  try {
    const response = await postPlan(route, payload);
    assert.equal(response.status, 201);
    const saveCall = route.calls.find(call => /INSERT INTO book_club_plans/.test(call.sql));
    const assignmentCall = route.calls.find(call => /INSERT INTO book_club_plan_assignments/.test(call.sql));
    assert.ok(saveCall);
    assert.ok(assignmentCall);
    assert.match(assignmentCall.sql, /month_number, week_number, reference_barcode, notes/);
    assert.deepEqual(assignmentCall.params, [21, 'Club', 'The Book', '2026-04-01', 4, 4, '000123', null]);
    assert.deepEqual(JSON.parse(saveCall.params[8]).assignments.Club[0], {
      title: 'The Book',
      month_number: 4,
      weekStart: 3,
      dateStart: '2026-04-01',
      week_number: 4,
      reference_barcode: '000123'
    });
  } finally {
    await new Promise(resolve => route.server.close(resolve));
  }
});

test('legacy assignments save using week position and remain valid without a barcode', { concurrency: false }, async () => {
  const route = await startRoute({});
  const payload = {
    name: 'Legacy plan',
    last_assignment: {
      assignments: {
        Club: [{
          title: 'Older Book',
          weekStart: 15,
          weekEnd: 15,
          dateStart: '2027-03-01'
        }]
      }
    }
  };

  try {
    const response = await postPlan(route, payload);
    assert.equal(response.status, 201);
    const saveCall = route.calls.find(call => /INSERT INTO book_club_plans/.test(call.sql));
    const assignmentCall = route.calls.find(call => /INSERT INTO book_club_plan_assignments/.test(call.sql));
    assert.deepEqual(assignmentCall.params, [21, 'Club', 'Older Book', '2027-03-01', 15, 15, null, null]);
    assert.deepEqual(JSON.parse(saveCall.params[8]).assignments.Club[0], {
      title: 'Older Book',
      weekStart: 15,
      weekEnd: 15,
      dateStart: '2027-03-01',
      month_number: 15,
      week_number: 15,
      reference_barcode: null
    });
  } finally {
    await new Promise(resolve => route.server.close(resolve));
  }
});

test('deleting a plan transactionally removes assignments before the plan', { concurrency: false }, async () => {
  const route = await startRoute();
  try {
    const response = await fetch(`http://127.0.0.1:${route.server.address().port}/api/book-club-plans/21`, {
      method: 'DELETE'
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { deleted: true, id: 21 });
    assert.deepEqual(route.calls.map(call => call.sql.trim().split(/\s+/).slice(0, 3).join(' ')), [
      'BEGIN',
      'DELETE FROM book_club_plan_assignments',
      'DELETE FROM book_club_plans',
      'COMMIT',
      'RELEASE'
    ]);
    assert.deepEqual(route.calls[1].params, [21]);
    assert.deepEqual(route.calls[2].params, [21]);
  } finally {
    await new Promise(resolve => route.server.close(resolve));
  }
});

test('delete route validates IDs and returns not found without committing cleanup', { concurrency: false }, async () => {
  const route = await startRoute({ planNotFound: true });
  try {
    const invalid = await fetch(`http://127.0.0.1:${route.server.address().port}/api/book-club-plans/nope`, {
      method: 'DELETE'
    });
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: 'id must be a positive integer' });
    assert.equal(route.calls.length, 0);

    const missing = await fetch(`http://127.0.0.1:${route.server.address().port}/api/book-club-plans/21`, {
      method: 'DELETE'
    });
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: 'Plan not found' });
    assert.deepEqual(route.calls.map(call => call.sql.trim()), [
      'BEGIN',
      'DELETE FROM book_club_plan_assignments WHERE plan_id = $1',
      'DELETE FROM book_club_plans WHERE id = $1 RETURNING id',
      'ROLLBACK',
      'RELEASE'
    ]);
  } finally {
    await new Promise(resolve => route.server.close(resolve));
  }
});

test('delete route rolls back assignment cleanup on database failure', { concurrency: false }, async () => {
  const route = await startRoute({ failPlanDelete: true });
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    const response = await fetch(`http://127.0.0.1:${route.server.address().port}/api/book-club-plans/21`, {
      method: 'DELETE'
    });
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'Database error', detail: 'plan delete failed' });
    assert.deepEqual(route.calls.map(call => call.sql.trim()), [
      'BEGIN',
      'DELETE FROM book_club_plan_assignments WHERE plan_id = $1',
      'DELETE FROM book_club_plans WHERE id = $1 RETURNING id',
      'ROLLBACK',
      'RELEASE'
    ]);
  } finally {
    console.error = originalConsoleError;
    await new Promise(resolve => route.server.close(resolve));
  }
});
