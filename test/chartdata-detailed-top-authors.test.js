const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const chartdataDetailedFactory = require('../routes/chartdata-detailed');

test('chartdata-detailed returns standing-order estimates from shared thresholds for filtered top authors', { concurrency: false }, async () => {
  const app = express();
  const queries = [];
  let minimumHeldItems = 3;
  const mockPool = {
    query: async (sql, params = []) => {
      queries.push({ sql, params });

      if (sql.includes('FROM standing_orders_thresholds')) {
        return {
          rows: [
            { checkout_threshold: '2', order_quantity: '1' },
            { checkout_threshold: '3', order_quantity: '2' },
            { checkout_threshold: '6', order_quantity: '3' },
            { checkout_threshold: '7', order_quantity: '4' },
            { checkout_threshold: '8', order_quantity: '5' }
          ]
        };
      }
      if (sql.includes('FROM standing_orders_settings')) {
        return { rows: [{ setting_value: minimumHeldItems }] };
      }

      if (sql.includes('WITH filtered_items AS') && sql.includes('TO_CHAR(th.trans_stat_date')) {
        return {
          rows: [{ author: 'Top Author', month: '2025-01', count: '4' }]
        };
      }

      if (sql.includes('WITH filtered_items AS')) {
        return {
          rows: [{
            author: 'Top Author',
            count: '10',
            checkouts_historic: '40',
            checkouts_in_window: '100',
            total_charges: '60',
            standing_order_held_items: '20',
            standing_order_total_charges: '40'
          }, {
            author: 'Second Author',
            count: '5',
            checkouts_historic: '20',
            checkouts_in_window: '45',
            total_charges: '45'
          }, {
            author: 'Third Author',
            count: '2',
            checkouts_historic: '10',
            checkouts_in_window: '20',
            total_charges: '20'
          }, {
            author: 'Fourth Author',
            count: '1',
            checkouts_historic: '1',
            checkouts_in_window: '1',
            total_charges: '1'
          }, {
            author: 'Fifth Author',
            count: '4',
            checkouts_historic: '14',
            checkouts_in_window: '14',
            total_charges: '14'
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
    const res = await fetch(`http://127.0.0.1:${port}/api/chartdata-detailed?charts=top_authors&collectionCode=YTH&subject=history`);
    assert.equal(res.status, 200);

    const data = await res.json();
    assert.deepEqual(Object.keys(data.charts), ['top_authors']);
    assert.deepEqual(data.charts.top_authors.itemsByCategory.map(item => item.category), [
      'Top Author',
      'Second Author',
      'Third Author',
      'Fourth Author',
      'Fifth Author'
    ]);
    assert.equal(data.charts.top_authors.itemsByCategory[0].checkoutsHistoric, 40);
    assert.equal(data.charts.top_authors.itemsByCategory[0].standingOrderCopies, 2);
    assert.equal(data.charts.top_authors.itemsByCategory[1].standingOrderCopies, 5);
    assert.equal(data.charts.top_authors.itemsByCategory[2].standingOrderCopies, 3);
    assert.equal(data.charts.top_authors.itemsByCategory[3].standingOrderCopies, 0);
    assert.equal(data.charts.top_authors.itemsByCategory[4].standingOrderCopies, 2);
    assert.deepEqual(data.charts.top_authors.itemsByCategory[0].checkoutsHistoricByMonth, [
      { month: '2025-01', count: 4 }
    ]);
    assert.equal(data.charts.top_authors.itemsByCategory[0].available.count, 10);

    const authorQueries = queries.filter(({ sql }) => sql.includes('WITH filtered_items AS'));
    assert.equal(authorQueries.length, 2);
    for (const { sql, params } of authorQueries) {
      assert.match(sql, /bs\.subject ILIKE \$1/i);
      assert.match(sql, /LOWER\(bd\.item_collection\) IN \(\$2\)/i);
      assert.deepEqual(params.slice(0, 2), ['%history%', 'yth']);
    }

    const rankingQuery = authorQueries.find(({ sql }) => sql.includes('LIMIT 100'));
    assert.ok(rankingQuery);
    assert.match(rankingQuery.sql, /ORDER BY SUM\(COALESCE\(item_legacy_total_charges, 0\)\) DESC, LOWER\(filtered_items\.author\) ASC, filtered_items\.author ASC/i);
    assert.match(rankingQuery.sql, /trans_stat_desc = 'Charge Item Part B'/);
    assert.doesNotMatch(rankingQuery.sql, /Discharge Item/);
    assert.match(rankingQuery.sql, /AS checkouts_in_window/);
    assert.match(rankingQuery.sql, /CURRENT_DATE - \(\$3::integer \* INTERVAL '1 year'\)/);
    assert.match(rankingQuery.sql, /DISTINCT ON \(bd\.catalog_author, bd\.item_barcode\)/i);
    assert.match(rankingQuery.sql, /COUNT\(\*\) AS standing_order_held_items/);
    assert.match(rankingQuery.sql, /SUM\(COALESCE\(bd\.item_legacy_total_charges, 0\)\) AS standing_order_total_charges/);
    assert.doesNotMatch(rankingQuery.sql, /bd\.item_created_date >= CASE|bd\.item_created_date IS NULL OR/);
    assert.deepEqual(rankingQuery.params, ['%history%', 'yth', 1]);

    const monthlyQuery = authorQueries.find(({ sql }) => sql.includes('TO_CHAR(th.trans_stat_date'));
    assert.ok(monthlyQuery);
    assert.match(monthlyQuery.sql, /filtered_items\.author = ANY\(\$3\)/i);
    assert.deepEqual(monthlyQuery.params, [
      '%history%',
      'yth',
      ['Top Author', 'Second Author', 'Third Author', 'Fourth Author', 'Fifth Author']
    ]);
    assert.ok(queries.some(({ sql }) => sql.includes('FROM standing_orders_thresholds')));
    assert.ok(!queries.some(({ sql }) => sql.includes('FROM standing_orders_stage_three_thresholds')));

    const noSubjectRes = await fetch(`http://127.0.0.1:${port}/api/chartdata-detailed?charts=top_authors&collectionCode=YTH`);
    assert.equal(noSubjectRes.status, 200);
    const noSubjectData = await noSubjectRes.json();
    assert.equal(noSubjectData.charts.top_authors.itemsByCategory.length, 5);

    const noSubjectAuthorQueries = queries.filter(({ sql }) => sql.includes('WITH filtered_items AS') && sql.includes('bookdatadev.item_barcode'));
    assert.equal(noSubjectAuthorQueries.length, 2);
    assert.match(noSubjectAuthorQueries[0].sql, /SELECT DISTINCT ON \(bookdatadev\.catalog_author, bookdatadev\.item_barcode\)\s+bookdatadev\.item_barcode AS item_barcode/i);
    assert.match(noSubjectAuthorQueries[0].sql, /LEFT JOIN \(SELECT item_barcode, COUNT\(\*\) AS checkouts_historic/i);
    assert.match(noSubjectAuthorQueries[1].sql, /SELECT DISTINCT ON \(bookdatadev\.catalog_author, bookdatadev\.item_barcode\)\s+bookdatadev\.item_barcode AS item_barcode/i);

    const lifetimeRes = await fetch(
      `http://127.0.0.1:${port}/api/chartdata-detailed?charts=top_authors&collectionCode=YTH&subject=history&averageCheckoutBasis=total&checkoutYears=2&onlyItemsAddedWithinWindow=true&ignoreNewerTitles=true`
    );
    assert.equal(lifetimeRes.status, 200);
    const lifetimeData = await lifetimeRes.json();
    assert.equal(lifetimeData.charts.top_authors.itemsByCategory[0].standingOrderCopies, 1);
    assert.equal(lifetimeData.charts.top_authors.itemsByCategory[0].checkoutsHistoric, 40);
    const lifetimeAuthorQuery = queries
      .filter(({ sql }) => sql.includes('WITH filtered_items AS') && !sql.includes('TO_CHAR(th.trans_stat_date'))
      .at(-1);
    assert.match(lifetimeAuthorQuery.sql, /item_created_date >= CASE[\s\S]*CURRENT_DATE - \(\$3::integer \* INTERVAL '1 year'\)/);
    assert.match(lifetimeAuthorQuery.sql, /item_created_date IS NULL OR [a-z]+\.item_created_date <= CURRENT_DATE - INTERVAL '1 year'/);
    assert.match(lifetimeAuthorQuery.sql, /COUNT\(\*\) AS standing_order_held_items/);
    assert.match(lifetimeAuthorQuery.sql, /SUM\(COALESCE\(bd\.item_legacy_total_charges, 0\)\) AS standing_order_total_charges/);
    assert.deepEqual(lifetimeAuthorQuery.params, ['%history%', 'yth', 2, 2]);

    minimumHeldItems = 2;
    const changedMinimumRes = await fetch(
      `http://127.0.0.1:${port}/api/chartdata-detailed?charts=top_authors&collectionCode=YTH`
    );
    assert.equal(changedMinimumRes.status, 200);
    const changedMinimumData = await changedMinimumRes.json();
    assert.equal(changedMinimumData.charts.top_authors.itemsByCategory[2].standingOrderCopies, 5);
  } finally {
    server.close();
  }
});
