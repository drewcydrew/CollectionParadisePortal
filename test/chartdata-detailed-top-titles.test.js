const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const chartdataDetailedFactory = require('../routes/chartdata-detailed');

test('chartdata-detailed returns up to 100 top titles grouped and ranked by legacy total charges', { concurrency: false }, async () => {
  const app = express();
  const queries = [];
  const mockPool = {
    query: async (sql, params = []) => {
      queries.push({ sql, params });

      if (sql.includes('WITH filtered_items AS') && sql.includes('TO_CHAR(th.trans_stat_date')) {
        return {
          rows: [
            { title: 'Shared Catalog Title', month: '2025-01', count: '6' },
            { title: 'Shared Catalog Title', month: '2025-02', count: '3' },
            { title: 'Another Title', month: '2025-01', count: '4' }
          ]
        };
      }

      if (sql.includes('WITH filtered_items AS') && sql.includes('GROUP BY title')) {
        return {
          rows: [{
            title: 'Shared Catalog Title',
            count: '2',
            checkouts_historic: '9',
            on_loan_count: '1',
            missing_count: '0',
            lost_assumed_count: '0',
            not_available_count: '0',
            available_price: '12.5',
            on_loan_price: '8.5',
            total_charges: '9',
            total_price: '21',
            total_turnover: '2',
            earliest_date: '2020-01-01',
            latest_date: '2022-01-01'
          }, {
            title: 'Another Title',
            count: '1',
            checkouts_historic: '4',
            on_loan_count: '0',
            missing_count: '0',
            lost_assumed_count: '0',
            not_available_count: '0',
            available_price: '10',
            total_charges: '4',
            total_price: '10',
            total_turnover: '1',
            earliest_date: '2021-01-01',
            latest_date: '2021-01-01'
          }]
        };
      }

      if (sql.includes('AS unfiltered_total_count')) {
        return { rows: [{ unfiltered_total_count: '2' }] };
      }

      if (sql.includes('AS total_count')) {
        return {
          rows: [{
            total_count: '2',
            total_charges: '7',
            total_price: '21.5',
            total_turnover: '0',
            on_loan_count: '0',
            missing_count: '0',
            lost_assumed_count: '0',
            not_available_count: '0',
            available_count: '2',
            earliest_date: '2020-01-01',
            latest_date: '2021-01-01'
          }]
        };
      }

      return { rows: [] };
    }
  };

  app.use('/api/chartdata-detailed', chartdataDetailedFactory(
    mockPool,
    { SEARCHTABLE: 'bookdatadev' },
    { get: () => null, set: () => {} }
  ));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/chartdata-detailed?charts=top_titles&collectionCode=YTH&subject=history`);
    assert.equal(res.status, 200);

    const data = await res.json();
    assert.deepEqual(Object.keys(data.charts), ['top_titles']);
    const titles = data.charts.top_titles.itemsByCategory;
    assert.deepEqual(titles.map(item => item.category), ['Shared Catalog Title', 'Another Title']);
    assert.equal(titles[0].count, 2);
    assert.equal(titles[0].checkoutsHistoric, 9);
    assert.deepEqual(titles[0].checkoutsHistoricByMonth, [
      { month: '2025-01', count: 6 },
      { month: '2025-02', count: 3 }
    ]);
    assert.equal(titles[0].onLoan.count, 1);
    assert.equal(titles[0].available.count, 1);

    const titleQueries = queries.filter(({ sql }) => sql.includes('WITH filtered_items AS'));
    assert.equal(titleQueries.length, 2);
    const rankingQuery = titleQueries.find(({ sql }) => sql.includes('LIMIT 100'));
    assert.ok(rankingQuery);
    assert.match(rankingQuery.sql, /SELECT DISTINCT ON \(bd\.item_barcode\)/i);
    assert.match(rankingQuery.sql, /GROUP BY title/i);
    assert.match(rankingQuery.sql, /ORDER BY SUM\(COALESCE\(item_legacy_total_charges, 0\)\) DESC, LOWER\(title\) ASC, title ASC/i);
    assert.match(rankingQuery.sql, /trans_stat_desc = 'Charge Item Part B'/);
    assert.doesNotMatch(rankingQuery.sql, /Discharge Item/);
    assert.match(rankingQuery.sql, /NULLIF\(BTRIM\(title\), ''\) IS NOT NULL/i);
    assert.match(rankingQuery.sql, /bs\.subject ILIKE \$1/i);
    assert.match(rankingQuery.sql, /LOWER\(bd\.item_collection\) IN \(\$2\)/i);
    assert.deepEqual(rankingQuery.params, ['%history%', 'yth']);

    const monthlyQuery = titleQueries.find(({ sql }) => sql.includes('TO_CHAR(th.trans_stat_date'));
    assert.ok(monthlyQuery);
    assert.match(monthlyQuery.sql, /filtered_items\.title = ANY\(\$3\)/i);
    assert.match(monthlyQuery.sql, /GROUP BY filtered_items\.title/i);
    assert.deepEqual(monthlyQuery.params, ['%history%', 'yth', ['Shared Catalog Title', 'Another Title']]);

    const noSubjectRes = await fetch(`http://127.0.0.1:${port}/api/chartdata-detailed?charts=top_titles&collectionCode=YTH`);
    assert.equal(noSubjectRes.status, 200);
    const noSubjectData = await noSubjectRes.json();
    assert.equal(noSubjectData.charts.top_titles.itemsByCategory.length, 2);

    const noSubjectTitleQueries = queries.filter(({ sql }) => sql.includes('WITH filtered_items AS') && sql.includes('bookdatadev.item_barcode'));
    assert.equal(noSubjectTitleQueries.length, 2);
    assert.match(noSubjectTitleQueries[0].sql, /SELECT DISTINCT ON \(bookdatadev\.item_barcode\)\s+bookdatadev\.item_barcode AS item_barcode/i);
    assert.match(noSubjectTitleQueries[1].sql, /SELECT DISTINCT ON \(bookdatadev\.item_barcode\)\s+bookdatadev\.item_barcode AS item_barcode/i);

    const oneEntryListRes = await fetch(
      `http://127.0.0.1:${port}/api/chartdata-detailed?charts=top_titles&collectionCode=YTH%2C&subject=history`
    );
    assert.equal(oneEntryListRes.status, 200);
    const oneEntryListQuery = queries
      .filter(({ sql }) => sql.includes('WITH filtered_items AS') && sql.includes('LIMIT 100'))
      .at(-1);
    assert.equal(oneEntryListQuery.sql, rankingQuery.sql);
    assert.deepEqual(oneEntryListQuery.params, rankingQuery.params);

    const multiCodeRes = await fetch(
      `http://127.0.0.1:${port}/api/chartdata-detailed?charts=top_titles&collectionCode=YTH%2CSCI&subject=history`
    );
    assert.equal(multiCodeRes.status, 200);
    const multiCodeQuery = queries
      .filter(({ sql }) => sql.includes('WITH filtered_items AS') && sql.includes('LIMIT 100'))
      .at(-1);
    assert.match(multiCodeQuery.sql, /LOWER\(bd\.item_collection\) IN \(\$2, \$3\)/i);
    assert.deepEqual(multiCodeQuery.params, ['%history%', 'yth', 'sci']);
  } finally {
    server.close();
  }
});

test('chartdata-detailed top_titles_recent ranks by checkouts in the last year and keeps lifetime chart separate', { concurrency: false }, async () => {
  const app = express();
  const queries = [];
  const mockPool = {
    query: async (sql, params = []) => {
      queries.push({ sql, params });

      if (sql.includes('WITH filtered_items AS') && sql.includes('TO_CHAR(th.trans_stat_date')) {
        return { rows: [{ title: 'Recent Title', month: '2025-06', count: '4' }] };
      }

      if (sql.includes('WITH filtered_items AS') && sql.includes('GROUP BY title')) {
        return {
          rows: [{
            title: 'Recent Title',
            count: '1',
            checkouts_historic: '20',
            checkouts_in_window: '4',
            on_loan_count: '0',
            missing_count: '0',
            lost_assumed_count: '0',
            not_available_count: '0',
            available_price: '5',
            total_charges: '20',
            total_price: '5',
            total_turnover: '0',
            earliest_date: '2020-01-01',
            latest_date: '2025-01-01'
          }]
        };
      }

      if (sql.includes('AS unfiltered_total_count')) {
        return { rows: [{ unfiltered_total_count: '1' }] };
      }

      if (sql.includes('AS total_count')) {
        return { rows: [{ total_count: '1', total_charges: '20', total_price: '5', total_turnover: '0', on_loan_count: '0', missing_count: '0', lost_assumed_count: '0', not_available_count: '0', available_count: '1', earliest_date: '2020-01-01', latest_date: '2025-01-01' }] };
      }

      return { rows: [] };
    }
  };

  app.use('/api/chartdata-detailed', chartdataDetailedFactory(
    mockPool,
    { SEARCHTABLE: 'bookdatadev' },
    { get: () => null, set: () => {} }
  ));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/chartdata-detailed?charts=top_titles,top_titles_recent&collectionCode=YTH&subject=history`);
    assert.equal(res.status, 200);

    const data = await res.json();
    assert.deepEqual(Object.keys(data.charts).sort(), ['top_titles', 'top_titles_recent']);

    const [recentRow] = data.charts.top_titles_recent.itemsByCategory;
    assert.equal(recentRow.category, 'Recent Title');
    assert.equal(recentRow.checkoutsRecent, 4);
    assert.deepEqual(recentRow.checkoutsRecentByMonth, [{ month: '2025-06', count: 4 }]);
    assert.equal('checkoutsHistoric' in recentRow, false);

    const [lifetimeRow] = data.charts.top_titles.itemsByCategory;
    assert.equal(lifetimeRow.checkoutsHistoric, 20);
    assert.equal('checkoutsRecent' in lifetimeRow, false);

    const recentRanking = queries.find(({ sql }) => sql.includes('recent_checkouts_by_item') && sql.includes('LIMIT 100'));
    assert.ok(recentRanking);
    assert.match(recentRanking.sql, /th\.trans_stat_date >= CURRENT_DATE - INTERVAL '1 year'/);
    assert.match(recentRanking.sql, /HAVING SUM\(COALESCE\(recent_checkouts_by_item\.checkouts_in_window, 0\)\) > 0/);
    assert.match(recentRanking.sql, /ORDER BY SUM\(COALESCE\(recent_checkouts_by_item\.checkouts_in_window, 0\)\) DESC, LOWER\(title\) ASC, title ASC/);

    const lifetimeRanking = queries.find(({ sql }) => sql.includes('WITH filtered_items AS') && sql.includes('LIMIT 100') && !sql.includes('recent_checkouts_by_item'));
    assert.ok(lifetimeRanking);
    assert.doesNotMatch(lifetimeRanking.sql, /HAVING/);
    assert.doesNotMatch(lifetimeRanking.sql, /INTERVAL '1 year'/);

    const recentMonthly = queries.find(({ sql }) => sql.includes('TO_CHAR(th.trans_stat_date') && sql.includes("INTERVAL '3 years'"));
    assert.ok(recentMonthly);
    assert.doesNotMatch(recentMonthly.sql, /INTERVAL '1 year'/);
    const lifetimeMonthly = queries.find(({ sql }) => sql.includes('TO_CHAR(th.trans_stat_date') && !sql.includes("INTERVAL '3 years'"));
    assert.ok(lifetimeMonthly);
  } finally {
    server.close();
  }
});

