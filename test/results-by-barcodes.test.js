const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const resultsByBarcodesFactory = require('../routes/results-by-barcodes');

function startRoute(mockPool) {
  const app = express();
  app.use('/api/results-by-barcodes', resultsByBarcodesFactory(
    mockPool,
    { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' },
    { get: () => null, set: () => {} }
  ));

  const server = http.createServer(app);
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

const barcodeRows = [
  {
    item_barcode: '1001',
    catalog_title: 'Dune',
    catalog_author: 'Frank Herbert',
    item_status: 'AVAILABLE',
    item_created_date: '2020-01-01',
    item_legacy_total_charges: 5
  },
  {
    item_barcode: '1002',
    catalog_title: ' DUNE ',
    catalog_author: 'frank herbert',
    item_status: 'ON-LOAN',
    item_created_date: '2021-01-01',
    item_legacy_total_charges: 3
  },
  {
    item_barcode: '1003',
    catalog_title: 'Dune',
    catalog_author: 'Other Author',
    item_status: 'AVAILABLE',
    item_created_date: '2022-01-01',
    item_legacy_total_charges: 1
  }
];

test('results-by-barcodes only includes compact title presence when requested', async () => {
  const queries = [];
  const mockPool = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('FROM bookdatadev') && sql.includes('WHERE item_barcode IN')) {
        return { rows: barcodeRows };
      }
      if (sql.includes('FROM bookdatadev book') && sql.includes('AS available')) {
        return {
          rows: [
            {
              normalized_title: 'dune',
              normalized_author: 'frank herbert',
              library_code: 'Broadmeadows',
              available: '4',
              on_loan: '2'
            },
            {
              normalized_title: 'dune',
              normalized_author: 'other author',
              library_code: 'Coburg',
              available: '1',
              on_loan: '0'
            }
          ]
        };
      }
      if (sql.includes('transaction_history history')) {
        return {
          rows: [
            {
              normalized_title: 'dune',
              normalized_author: 'frank herbert',
              location: 'Broadmeadows',
              count: '7',
              charges: '5',
              renewals: '2'
            },
            {
              normalized_title: 'dune',
              normalized_author: 'other author',
              location: 'Coburg',
              count: '2',
              charges: '2',
              renewals: '0'
            }
          ]
        };
      }
      return { rows: [] };
    }
  };
  const server = await startRoute(mockPool);

  try {
    const baseResponse = await fetch(
      `http://127.0.0.1:${server.address().port}/api/results-by-barcodes?barcodes=1001`
    );
    assert.equal(baseResponse.status, 200);
    const baseData = await baseResponse.json();
    assert.equal(Object.hasOwn(baseData.availableItems.items[0], 'titlePresence'), false);
    assert.equal(queries.some(({ sql }) => sql.includes('UNNEST($1::text[], $2::text[])')), false);

    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/results-by-barcodes?barcodes=1001,1002,1003&includeTitlePresence=true`
    );
    assert.equal(response.status, 200);
    const data = await response.json();
    const items = [
      ...data.availableItems.items,
      ...data.onLoanItems.items
    ];
    const byBarcode = Object.fromEntries(items.map(item => [item.item_barcode, item]));
    const presenceQueries = queries.filter(({ sql }) => sql.includes('UNNEST($1::text[], $2::text[])'));
    assert.equal(presenceQueries.length, 2, JSON.stringify(queries.map(({ sql }) => sql)));

    assert.deepEqual(byBarcode['1001'].titlePresence, {
      availability: [{ libraryCode: 'Broadmeadows', available: 4, onLoan: 2 }],
      checkoutHistory: [{ location: 'Broadmeadows', count: 7, charges: 5, renewals: 2 }]
    });
    assert.deepEqual(byBarcode['1002'].titlePresence, byBarcode['1001'].titlePresence);
    assert.deepEqual(byBarcode['1003'].titlePresence, {
      availability: [{ libraryCode: 'Coburg', available: 1, onLoan: 0 }],
      checkoutHistory: [{ location: 'Coburg', count: 2, charges: 2, renewals: 0 }]
    });

    for (const query of presenceQueries) {
      assert.deepEqual(query.params, [['Dune', 'Dune'], ['Frank Herbert', 'Other Author']]);
    }
    assert.ok(presenceQueries.some(({ sql }) => sql.includes("history.trans_stat_desc IN ('Charge Item Part B', 'Renew Item')")));
    assert.ok(presenceQueries.some(({ sql }) => sql.includes("COUNT(*) FILTER (WHERE history.trans_stat_desc = 'Renew Item')")));
    assert.ok(presenceQueries.some(({ sql }) => sql.includes("item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM')")));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('results-by-barcodes detailed mode reports charges and renewals per month', async () => {
  const queries = [];
  const mockPool = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('FROM bookdatadev') && sql.includes('WHERE item_barcode IN')) {
        return { rows: [barcodeRows[0]] };
      }
      if (sql.includes('TO_CHAR(trans_stat_date, \'YYYY-MM\') AS month')) {
        return {
          rows: [
            { item_barcode: '1001', month: '2024-01', location: 'Broadmeadows', count: '3', charges: '2', renewals: '1' }
          ]
        };
      }
      return { rows: [] };
    }
  };
  const server = await startRoute(mockPool);

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/results-by-barcodes?barcodes=1001&detailed=true`
    );
    assert.equal(response.status, 200);
    const data = await response.json();
    const item = data.availableItems.items[0];

    assert.deepEqual(item.checkoutsHistoricByMonth, [
      { month: '2024-01', count: 3, charges: 2, renewals: 1, location: 'Broadmeadows' }
    ]);
    assert.equal(item.checkoutsHistoric, 3);

    const historyQuery = queries.find(({ sql }) => sql.includes('TO_CHAR(trans_stat_date, \'YYYY-MM\') AS month'));
    assert.match(historyQuery.sql, /trans_stat_desc IN \('Charge Item Part B', 'Renew Item'\)/);
    assert.doesNotMatch(historyQuery.sql, /!= 'Discharge Item'/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
