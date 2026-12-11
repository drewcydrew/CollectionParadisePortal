const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const chartdataTopAuthorsFactory = require('../routes/chartdata-top-authors');

function createMockPool(queries) {
  return {
    query: async (sql, params = []) => {
      queries.push({ sql, params });

      if (sql.includes('TO_CHAR(th.trans_stat_date')) {
        return { rows: [{ author: 'Shared Author', month: '2025-01', count: '5' }] };
      }

      if (sql.includes('LIMIT 100')) {
        return {
          rows: [{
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
  app.use('/api/chartdata-top-authors', chartdataTopAuthorsFactory(
    pool,
    { SEARCHTABLE: 'bookdatadev' },
    { get: () => null, set: () => {} }
  ));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    return await run(`http://127.0.0.1:${server.address().port}/api/chartdata-top-authors`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('chartdata-top-authors returns only the top_authors chart with author categories', { concurrency: false }, async () => {
  const queries = [];
  await withServer(createMockPool(queries), async (baseUrl) => {
    const res = await fetch(`${baseUrl}?libraryCode=ABC`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(Object.keys(data.charts), ['top_authors']);

    const chart = data.charts.top_authors;
    assert.equal(chart.months, 12);
    const [author] = chart.itemsByCategory;
    assert.equal(author.category, 'Shared Author');
    assert.equal(author.title, undefined);
    assert.equal(author.checkoutsInPeriod, 4);
    assert.deepEqual(author.checkoutsByMonth, [{ month: '2025-01', count: 5 }]);
    assert.equal(author.checkoutsHistoric, 9);
    assert.deepEqual(author.barcodes, ['A1001', 'A1002']);

    const rankingQuery = queries.find(({ sql }) => sql.includes('LIMIT 100'));
    assert.ok(rankingQuery);
    assert.match(rankingQuery.sql, /GROUP BY author/);
    assert.match(rankingQuery.sql, /NULLIF\(BTRIM\(author\), ''\) IS NOT NULL/);
    assert.match(rankingQuery.sql, /INTERVAL '12 months'/i);
    assert.match(rankingQuery.sql, /ORDER BY SUM\(COALESCE\(period_checkouts\.checkouts, 0\)\) DESC/i);
    assert.doesNotMatch(rankingQuery.sql, /MODE\(\)/);
  });
});

test('chartdata-top-authors months=all ranks by legacy total charges', { concurrency: false }, async () => {
  const queries = [];
  await withServer(createMockPool(queries), async (baseUrl) => {
    const res = await fetch(`${baseUrl}?months=all`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).charts.top_authors.months, 'all');

    const rankingQuery = queries.find(({ sql }) => sql.includes('LIMIT 100'));
    assert.doesNotMatch(rankingQuery.sql, /INTERVAL '\d+ months?'/i);
    assert.match(rankingQuery.sql, /ORDER BY SUM\(COALESCE\(item_legacy_total_charges, 0\)\) DESC/i);
    assert.match(rankingQuery.sql, /HAVING SUM\(COALESCE\(item_legacy_total_charges, 0\)\) > 0/i);
    // The checkout column stays on monthly checkout events, not legacy charges
    assert.match(rankingQuery.sql, /SUM\(checkouts_historic\) AS checkouts_in_period/);
    assert.match(rankingQuery.sql, /trans_stat_desc = 'Charge Item Part B'/);
    assert.doesNotMatch(rankingQuery.sql, /Discharge Item/);
  });
});

test('chartdata-top-authors rejects an invalid months value', { concurrency: false }, async () => {
  const queries = [];
  await withServer(createMockPool(queries), async (baseUrl) => {
    for (const months of ['0', '-3', 'abc', '2.5']) {
      const res = await fetch(`${baseUrl}?months=${months}`);
      assert.equal(res.status, 400, `months=${months}`);
    }
    assert.equal(queries.length, 0);
  });
});
