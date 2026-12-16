const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const weedingSearchFactory = require('../routes/weeding-search');
const { normalizeCultivationInput } = require('../lib/crop-cultivation');

const MONTH_MS = 30 * 24 * 60 * 60 * 1000;

/** Sends one request to the route and returns the response with the queries it ran. */
async function get(pathAndQuery, rows = [{ total: '0' }]) {
  const queries = [];
  const app = express();
  app.use('/api/weeding-search', weedingSearchFactory(
    { query: async (sql, params) => { queries.push({ sql, params }); return { rows }; } },
    { SEARCHTABLE: 'bookdatadev' }
  ));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/weeding-search${pathAndQuery}`);
    return { status: response.status, body: await response.json(), queries };
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

const squash = sql => sql.replace(/\s+/g, ' ').trim();

/** Every $n in the SQL has a value, and every value is used. */
function assertParamsMatch({ sql, params }) {
  const used = new Set([...sql.matchAll(/\$(\d+)/g)].map(match => Number(match[1])));
  assert.deepEqual([...used].sort((a, b) => a - b), params.map((_, index) => index + 1));
}

function assertMonthsAgo(value, months) {
  assert.ok(Math.abs(Date.now() - months * MONTH_MS - new Date(value).getTime()) < 60 * 1000, `${value} is not ${months} months ago`);
}

test('count joins the filters with OR and keeps the scope outside the brackets', async () => {
  const { status, body, queries } = await get(
    '/count?match=any&filters=grubby:20:,tooold:60:&libraryCode=SUNBURY&status=on-loan',
    [{ total: '1204' }]
  );
  assert.equal(status, 200);
  assert.deepEqual(body, { total: 1204 });

  assertParamsMatch(queries[0]);
  const sql = squash(queries[0].sql);
  assert.match(sql, /^SELECT COUNT\(\*\) AS total FROM bookdatadev WHERE/);
  assert.match(sql, /item_status = \$1 AND LOWER\(item_library_code\) = LOWER\(\$2\) AND/);
  assert.match(sql, /AND \(\(item_legacy_total_charges >= \$3\) OR \(item_created_date <= \$4\)\)$/);
  assert.match(sql, /active_exclusion_list/);
  assert.deepEqual(queries[0].params.slice(0, 3), ['ON-LOAN', 'SUNBURY', 20]);
  assertMonthsAgo(queries[0].params[3], 60);
});

test('match=all joins the filters with AND', async () => {
  const { queries } = await get('/count?match=all&filters=grubby:20:,tooold:60:');
  assert.match(squash(queries[0].sql), /\(\(item_legacy_total_charges >= \$1\) AND \(item_created_date <= \$2\)\)$/);
});

test('each filter uses the same limits as results-lite', async () => {
  const { queries } = await get('/count?match=any&filters=grubby:5:20,dead:12:36,tooold:24:120,doa:1:18');
  const [{ sql, params }] = queries;
  assertParamsMatch(queries[0]);
  assert.match(squash(sql), /item_legacy_total_charges >= \$1 AND item_legacy_total_charges <= \$2\) OR \(COALESCE\(.*\) <= \$3 AND COALESCE\(.*\) >= \$4\) OR \(item_created_date <= \$5 AND item_created_date >= \$6\) OR \(item_legacy_total_charges < 2 AND item_created_date <= \$7 AND item_created_date >= \$8\)\)$/);
  assert.deepEqual(params.slice(0, 2), [5, 20]);
  // Only the activity maximum includes the whole last month
  [12, 37, 24, 120, 1, 18].forEach((months, index) => assertMonthsAgo(params[index + 2], months));
});

test('dead on arrival needs no range', async () => {
  const { status, queries } = await get('/count?match=any&filters=doa::,grubby:20:');
  assert.equal(status, 200);
  assert.match(squash(queries[0].sql), /\(\(item_legacy_total_charges < 2\) OR \(item_legacy_total_charges >= \$1\)\)$/);
});

test('a subject search counts and lists each item once', async () => {
  const query = 'match=any&filters=dead:12:,grubby:20:&subject=cooking';
  const count = await get(`/count?${query}`);
  assert.match(count.queries[0].sql, /COUNT\(DISTINCT bd\.item_barcode\)/);
  assert.match(count.queries[0].sql, /bd\.item_legacy_total_charges >= \$/);
  assertParamsMatch(count.queries[0]);

  const results = await get(`/results?${query}`, []);
  assert.match(squash(results.queries[0].sql), /^SELECT DISTINCT bd\.item_barcode/);

  const top = await get(`/top-items?${query}`, []);
  assert.match(top.queries[0].sql, /DISTINCT ON \(bd\.item_barcode\)/);
});

test('range parameters outside filters are ignored', async () => {
  const { queries } = await get('/count?match=any&filters=grubby:20:&minCharges=99&createdMonths=99&doa=true');
  assert.deepEqual(queries[0].params, [20]);
});

test('results list the filters that each item matched', async () => {
  const row = { item_barcode: 'A-1', catalog_author: 'A', catalog_title: 'T', item_status: 'AVAILABLE', item_last_activity_date: '2024-04-01', quantity: 1 };
  const { status, body, queries } = await get('/results?match=any&filters=grubby:20:,tooold:60:', [
    { ...row, match_grubby: true, match_tooold: true },
    { ...row, item_barcode: 'A-2', match_grubby: false, match_tooold: true }
  ]);
  assert.equal(status, 200);
  assert.match(queries[0].sql, /COALESCE\(\(item_legacy_total_charges >= \$1\), FALSE\) AS match_grubby/);
  assert.match(queries[0].sql, /LIMIT 10000/);
  assert.deepEqual(body, {
    totalItems: 2,
    isLimited: false,
    limitMessage: null,
    items: [
      { ...row, matched: ['grubby', 'tooold'] },
      { ...row, item_barcode: 'A-2', matched: ['tooold'] }
    ]
  });
});

test('top items return merged titles by status', async () => {
  const row = { item_barcode: 'A-1', catalog_title: 'T', catalog_author: 'A', item_status: 'ON-LOAN', copy_count: '3', time_frame: '900.5', average_annual_turnover: '4.2', match_grubby: true, match_doa: false };
  const { body, queries } = await get('/top-items?match=any&filters=grubby:20:,doa::&top=10', [row, { ...row, item_status: 'MIXED' }]);
  assert.match(squash(queries[0].sql), /BOOL_OR\(match_grubby\) AS match_grubby/);
  assert.match(queries[0].sql, /LIMIT 10\b/);
  assert.equal(body.totalItems, 2);
  assert.equal(body.onLoanItems.count, 1);
  assert.equal(body.availableItems.count, 1);
  assert.equal(body.onLoanItems.items[0].copy_count, 3);
  assert.equal(body.onLoanItems.items[0].time_frame, 900.5);
  assert.deepEqual(body.onLoanItems.items[0].matched, ['grubby']);
});

test('verbose top items return every copy, grouped by title', async () => {
  const row = { catalog_title: 'T', catalog_author: 'A', title_total_charges: '50', match_grubby: true, match_doa: false };
  const { body } = await get('/top-items?match=any&filters=grubby:20:,doa::&verbose=true', [
    { ...row, item_barcode: 'A-1' }, { ...row, item_barcode: 'A-2' }, { ...row, item_barcode: 'B-1', catalog_title: 'U' }
  ]);
  assert.equal(body.totalTitles, 2);
  assert.equal(body.totalItems, 3);
  assert.deepEqual(body.titles.map(title => [title.catalog_title, title.copy_count]), [['T', 2], ['U', 1]]);
  assert.equal(body.titles[0].title_total_charges, 50);
});

test('bad requests are refused before any query', async () => {
  const bad = [
    '/count?filters=grubby:20:',
    '/count?match=some&filters=grubby:20:',
    '/count?match=toString&filters=grubby:20:',
    '/count?match=any',
    '/count?match=any&filters=',
    '/count?match=any&filters=dusty:20:',
    '/count?match=any&filters=grubby:20',
    '/count?match=any&filters=grubby:abc:',
    '/count?match=any&filters=grubby:-5:',
    '/count?match=any&filters=grubby::',
    '/count?match=any&filters=grubby:20:,grubby:30:',
    '/count?match=any&filters=grubby:20:&status=nonsense',
    '/top-items?match=any&filters=grubby:20:&top=15'
  ];
  for (const url of bad) {
    const { status, body, queries } = await get(url);
    assert.equal(status, 400, url);
    assert.ok(body.error, url);
    assert.equal(queries.length, 0, url);
  }
});

test('server.js mounts the route and allows it without a login', () => {
  const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  assert.match(source, /app\.use\('\/api\/weeding-search', weedingSearchRoutes\)/);
  assert.match(source, /req\.path\.startsWith\('\/api\/weeding-search\/'\)/);
});

test('a weeding-any crop stores anyQuery without a query', () => {
  const cultivation = { version: 1, kind: 'weeding-any', anyQuery: { match: 'any', filters: 'grubby:20:,tooold:60:' } };
  assert.equal(normalizeCultivationInput(cultivation, 'cultivation').error, undefined);
  for (const anyQuery of [undefined, 'text', []]) {
    assert.match(normalizeCultivationInput({ ...cultivation, anyQuery }, 'cultivation').error, /anyQuery/);
  }
});
