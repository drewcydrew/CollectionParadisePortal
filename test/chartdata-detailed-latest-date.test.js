const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const chartdataDetailedFactory = require('../routes/chartdata-detailed');

test('chartdata-detailed latest dates use the later creation or activity date across chart types', { concurrency: false }, async () => {
  const app = express();
  const queries = [];
  const categoryRows = [
    { field_value: '1', item_status: 'ON-LOAN', created_date: '2020-01-01', latest_activity_date: '2024-07-01' },
    { field_value: '1', item_status: 'ON-LOAN', created_date: '2025-04-01', latest_activity_date: '2025-04-01' },
    { field_value: '1', item_status: 'MISSING', created_date: null, latest_activity_date: '2025-06-01' },
    { field_value: '1', item_status: 'AVAIL_SOON', created_date: null, latest_activity_date: null },
    { field_value: '1', item_status: 'AVAILABLE', created_date: '2025-02-01', latest_activity_date: '2025-03-01' }
  ].map(row => ({
    item_barcode: 'barcode',
    charges: '0',
    price: '0',
    turnover: '0',
    checkouts_historic: '0',
    ...row
  }));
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

      if (sql.includes('AS unfiltered_total_count')) {
        return { rows: [{ unfiltered_total_count: '0' }] };
      }

      if (sql.includes('AS total_count') && sql.includes('AS latest_date')) {
        return {
          rows: [{
            total_count: '5',
            total_charges: '0',
            total_price: '0',
            total_turnover: '0',
            earliest_date: '2020-01-01',
            latest_date: '2025-06-01',
            on_loan_count: '2',
            missing_count: '1',
            lost_assumed_count: '0',
            not_available_count: '1',
            available_count: '1'
          }]
        };
      }

      if (sql.includes('AS latest_activity_date')) {
        return { rows: categoryRows };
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
    const charts = 'collection,library,status,age,inactivity,charges,bisac,geography,dei,itemtype,top_authors,top_titles,transaction_location_history';
    const res = await fetch(`http://127.0.0.1:${port}/api/chartdata-detailed?charts=${charts}`);
    assert.equal(res.status, 200);

    const data = await res.json();
    assert.equal(data.latestDate, '2025-06-01');

    const ageItems = data.charts.age.itemsByCategory;
    const ageBucket = ageItems.find(item => item.category === '0-2 years');
    assert.ok(ageBucket);
    assert.equal(ageBucket.latestDate, '2025-06-01');
    assert.equal(ageBucket.onLoan.latestDate, '2025-04-01');
    assert.equal(ageBucket.missing.latestDate, '2025-06-01');
    assert.equal(ageBucket.notAvailable.latestDate, null);
    assert.equal(ageBucket.available.latestDate, '2025-03-01');

    const latestDateQueries = queries.filter(({ sql }) =>
      sql.includes('AS latest_date') || sql.includes('_latest_date') || sql.includes('AS latest_activity_date')
    );
    assert.ok(latestDateQueries.length > 0);
    for (const { sql } of latestDateQueries) {
      assert.match(sql, /GREATEST\(|latest_item_date|latest_activity_date/i);
    }
  } finally {
    server.close();
  }
});
