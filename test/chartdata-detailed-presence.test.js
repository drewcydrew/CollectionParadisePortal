const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const chartdataDetailedFactory = require('../routes/chartdata-detailed');

test('chartdata-detailed applies title presence exclusions to chart queries', { concurrency: false }, async () => {
  const app = express();
  const queries = [];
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
        return { rows: [{ setting_value: 3 }] };
      }

      if (sql.includes('WITH filtered_items AS') && sql.includes('TO_CHAR(th.trans_stat_date')) {
        return { rows: [] };
      }
      if (sql.includes('WITH filtered_items AS')) {
        return { rows: [] };
      }
      if (sql.includes('AS unfiltered_total_count')) {
        return { rows: [{ unfiltered_total_count: '3' }] };
      }
      if (sql.includes('AS total_count')) {
        return {
          rows: [{
            total_count: '2',
            total_charges: '0',
            total_price: '0',
            total_turnover: '0',
            on_loan_count: '0',
            missing_count: '0',
            lost_assumed_count: '0',
            not_available_count: '0',
            available_count: '2',
            earliest_date: null,
            latest_date: null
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
    const baseUrl = `http://127.0.0.1:${server.address().port}/api/chartdata-detailed`;
    const cases = [
      {
        query: 'excludedLibraries=Sunbury%20Library',
        availability: true,
        previous: false
      },
      {
        query: 'excludedPreviousLibraries=Kalkallo',
        availability: false,
        previous: true
      },
      {
        query: 'excludedLibraries=Sunbury%20Library&excludedPreviousLibraries=Kalkallo',
        availability: true,
        previous: true
      },
      {
        query: '',
        availability: false,
        previous: false
      }
    ];

    for (const { query, availability, previous } of cases) {
      queries.length = 0;
      const suffix = query ? `?charts=top_authors&${query}` : '?charts=top_authors';
      const response = await fetch(`${baseUrl}${suffix}`);
      assert.equal(response.status, 200);
      await response.json();

      const baseQuery = queries.find(({ sql }) => sql.includes('AS unfiltered_total_count'));
      const statsQuery = queries.find(({ sql }) => sql.includes('AS total_count'));
      const authorQueries = queries.filter(({ sql }) => sql.includes('WITH filtered_items AS'));
      assert.ok(baseQuery);
      assert.ok(statsQuery);
      assert.ok(authorQueries.length >= 1);

      for (const { sql, params } of [baseQuery, statsQuery, ...authorQueries]) {
        assert.equal(sql.includes('presence_item.item_status NOT IN'), availability);
        assert.equal(sql.includes("presence_history.trans_stat_desc = 'Charge Item Part B'"), previous);
        if (availability || previous) {
          assert.match(sql, /LOWER\(TRIM\(presence_item\.catalog_title\)\) = LOWER\(TRIM\(/i);
          assert.match(sql, /LOWER\(TRIM\(presence_item\.catalog_author\)\) = LOWER\(TRIM\(/i);
          assert.ok(params.length > 0);
        } else if (sql.includes('WITH filtered_items AS')) {
          assert.deepEqual(params, [1]);
        } else {
          assert.deepEqual(params, []);
        }
      }

      if (availability && previous) {
        assert.deepEqual(baseQuery.params.slice(1, 4), ['ON-LOAN', 'MISSING', 'LOST-ASSUM']);
        assert.ok(baseQuery.params[0].includes('sunbury'));
        assert.ok(baseQuery.params[4].includes('kalkallo'));
        assert.match(baseQuery.sql, /ANY\(\$1::text\[\]\)/i);
        assert.match(baseQuery.sql, /ANY\(\$5::text\[\]\)/i);
      }
    }
  } finally {
    server.close();
  }
});
