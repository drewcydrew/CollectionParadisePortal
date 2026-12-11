const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const chartdataTopTitlesFactory = require('../routes/chartdata-top-titles');

function createMockPool(queries) {
  return {
    query: async (sql, params = []) => {
      queries.push({ sql, params });

      if (sql.includes('TO_CHAR(th.trans_stat_date')) {
        return { rows: [{ title: 'Shared Catalog Title', month: '2025-01', count: '5' }] };
      }

      if (sql.includes('LIMIT 100')) {
        return {
          rows: [{
            title: 'Shared Catalog Title',
            author: 'Shared Author',
            count: '2',
            barcodes: ['A1001', 'A1002'],
            checkouts_historic: '9',
            checkouts_in_period: '4',
            on_loan_count: '0',
            missing_count: '0',
            lost_assumed_count: '0',
            not_available_count: '0',
            total_charges: '9',
            total_price: '21',
            total_turnover: '2',
            earliest_date: '2020-01-01',
            latest_date: '2022-01-01'
          }]
        };
      }

      return { rows: [] };
    }
  };
}

async function withServer(pool, run) {
  const app = express();
  app.use('/api/chartdata-top-titles', chartdataTopTitlesFactory(
    pool,
    { SEARCHTABLE: 'bookdatadev' },
    { get: () => null, set: () => {} }
  ));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    return await run(`http://127.0.0.1:${server.address().port}/api/chartdata-top-titles`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('chartdata-top-titles returns only the top_titles chart and ignores other chart keys', { concurrency: false }, async () => {
  const queries = [];
  await withServer(createMockPool(queries), async (baseUrl) => {
    const defaultRes = await fetch(baseUrl);
    assert.equal(defaultRes.status, 200);
    const defaultData = await defaultRes.json();
    assert.deepEqual(Object.keys(defaultData).sort(), ['charts']);
    assert.deepEqual(Object.keys(defaultData.charts), ['top_titles']);

    queries.length = 0;
    const mixedRes = await fetch(`${baseUrl}?charts=library,top_titles`);
    assert.equal(mixedRes.status, 200);
    const mixedData = await mixedRes.json();
    assert.deepEqual(Object.keys(mixedData.charts), ['top_titles']);
    assert.equal(queries.length > 0, true);
    assert.equal(queries.every(({ sql }) => !sql.includes('AS unfiltered_total_count')), true);
  });
});

test('chartdata-top-titles defaults to a 12 month window and ranks the top 100 titles', { concurrency: false }, async () => {
  const queries = [];
  await withServer(createMockPool(queries), async (baseUrl) => {
    const res = await fetch(`${baseUrl}?libraryCode=ABC`);
    assert.equal(res.status, 200);

    const data = await res.json();
    const chart = data.charts.top_titles;
    assert.equal(chart.months, 12);
    const [title] = chart.itemsByCategory;
    assert.equal(title.category, 'Shared Catalog Title');
    assert.equal(title.author, 'Shared Author');
    assert.equal(title.checkoutsInPeriod, 4);
    assert.deepEqual(title.checkoutsByMonth, [{ month: '2025-01', count: 5 }]);
    assert.equal(title.checkoutsHistoric, 9);
    assert.deepEqual(title.barcodes, ['A1001', 'A1002']);

    const rankingQuery = queries.find(({ sql }) => sql.includes('LIMIT 100'));
    assert.ok(rankingQuery);
    assert.match(rankingQuery.sql, /ARRAY_AGG\(filtered_items\.item_barcode ORDER BY filtered_items\.item_barcode\) AS barcodes/);
    assert.match(rankingQuery.sql, /MODE\(\) WITHIN GROUP \(ORDER BY author\) FILTER \(WHERE NULLIF\(BTRIM\(author\), ''\) IS NOT NULL\) AS author/);
    assert.match(rankingQuery.sql, /INTERVAL '12 months'/i);
    assert.match(rankingQuery.sql, /ORDER BY SUM\(COALESCE\(period_checkouts\.checkouts, 0\)\) DESC/i);
    assert.match(rankingQuery.sql, /trans_stat_desc = 'Charge Item Part B'/);
    assert.doesNotMatch(rankingQuery.sql, /Discharge Item/);
    const monthlyQuery = queries.find(({ sql }) => sql.includes('TO_CHAR(th.trans_stat_date'));
    assert.match(monthlyQuery.sql, /th\.trans_stat_desc = 'Charge Item Part B'/);
  });
});

test('chartdata-top-titles months=6 uses the window only to select titles, not to limit history', { concurrency: false }, async () => {
  const queries = [];
  await withServer(createMockPool(queries), async (baseUrl) => {
    const res = await fetch(`${baseUrl}?months=6`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.charts.top_titles.months, 6);
    assert.equal(data.charts.top_titles.itemsByCategory[0].checkoutsHistoric, 9);

    const rankingQuery = queries.find(({ sql }) => sql.includes('LIMIT 100'));
    assert.match(rankingQuery.sql, /INTERVAL '6 months'/i);
    const monthlyQuery = queries.find(({ sql }) => sql.includes('TO_CHAR(th.trans_stat_date'));
    assert.doesNotMatch(monthlyQuery.sql, /INTERVAL '\d+ (months?|years?)'/i);
  });
});

test('chartdata-top-titles months=all ranks by legacy total charges with unbounded monthly history', { concurrency: false }, async () => {
  const queries = [];
  await withServer(createMockPool(queries), async (baseUrl) => {
    const res = await fetch(`${baseUrl}?months=all`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).charts.top_titles.months, 'all');

    const rankingQuery = queries.find(({ sql }) => sql.includes('LIMIT 100'));
    assert.doesNotMatch(rankingQuery.sql, /INTERVAL '\d+ months?'/i);
    assert.match(rankingQuery.sql, /ORDER BY SUM\(COALESCE\(item_legacy_total_charges, 0\)\) DESC/i);
    assert.match(rankingQuery.sql, /HAVING SUM\(COALESCE\(item_legacy_total_charges, 0\)\) > 0/i);
    // The checkout column stays on monthly checkout events, not legacy charges
    assert.match(rankingQuery.sql, /SUM\(checkouts_historic\) AS checkouts_in_period/);
    assert.match(rankingQuery.sql, /trans_stat_desc = 'Charge Item Part B'/);
    assert.doesNotMatch(rankingQuery.sql, /Discharge Item/);

    const monthlyQuery = queries.find(({ sql }) => sql.includes('TO_CHAR(th.trans_stat_date'));
    assert.doesNotMatch(monthlyQuery.sql, /INTERVAL '\d+ (months?|years?)'/i);
  });
});

test('chartdata-top-titles rejects an invalid months value', { concurrency: false }, async () => {
  const queries = [];
  await withServer(createMockPool(queries), async (baseUrl) => {
    for (const months of ['0', '-3', 'abc', '2.5']) {
      const res = await fetch(`${baseUrl}?months=${months}`);
      assert.equal(res.status, 400, `months=${months}`);
    }
    assert.equal(queries.length, 0);
  });
});
