const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const checkoutHistoryByTitleFactory = require('../routes/checkout-history-by-title');

test('checkout-history-by-title returns 400 when title is missing', async () => {
  const app = express();
  const mockPool = { query: async () => ({ rows: [] }) };
  const mockCache = { get: () => null, set: () => {} };
  const TABLES = { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' };

  app.use('/api/checkout-history-by-title', checkoutHistoryByTitleFactory(mockPool, TABLES, mockCache));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/checkout-history-by-title`);
    assert.strictEqual(res.status, 400);
    const data = await res.json();
    assert.strictEqual(data.error, 'Missing required title parameter');
  } finally {
    server.close();
  }
});

test('checkout-history-by-title returns empty response when no items match', async () => {
  const app = express();
  const mockPool = {
    query: async (sql) => {
      if (sql.includes('FROM bookdatadev')) {
        return { rows: [] };
      }
      return { rows: [] };
    }
  };
  const mockCache = { get: () => null, set: () => {} };
  const TABLES = { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' };

  app.use('/api/checkout-history-by-title', checkoutHistoryByTitleFactory(mockPool, TABLES, mockCache));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/checkout-history-by-title?title=Nonexistent+Book`);
    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.title, 'Nonexistent Book');
    assert.strictEqual(data.totalItems, 0);
    assert.strictEqual(data.totalCheckouts, 0);
    assert.deepStrictEqual(data.checkoutHistory, []);
    assert.deepStrictEqual(data.items, []);
  } finally {
    server.close();
  }
});

test('checkout-history-by-title queries matching copies and aggregates checkout history', async () => {
  const app = express();
  const queries = [];
  const mockPool = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('FROM bookdatadev')) {
        return {
          rows: [
            {
              item_barcode: '1001',
              catalog_title: 'Dune',
              catalog_author: 'Frank Herbert',
              item_created_date: '2020-01-01',
              item_legacy_total_charges: 15,
              item_status: 'AVAILABLE'
            },
            {
              item_barcode: '1002',
              catalog_title: 'Dune',
              catalog_author: 'Frank Herbert',
              item_created_date: '2021-01-01',
              item_legacy_total_charges: 10,
              item_status: 'ON-LOAN'
            }
          ]
        };
      }
      if (sql.includes('FROM isbndata')) {
        return {
          rows: [
            { item_barcode: '1001', bib_marc_isbn: '9780441013593' },
            { item_barcode: '1002', bib_marc_isbn: '9780441013593' }
          ]
        };
      }
      if (sql.includes('FROM transaction_history')) {
        return {
          rows: [
            { month: '2023-01', location: 'Craigieburn Library', count: '5', charges: '3', renewals: '2' },
            { month: '2023-02', location: 'Sunbury Library', count: '8', charges: '5', renewals: '3' }
          ]
        };
      }
      return { rows: [] };
    }
  };
  const mockCache = { get: () => null, set: () => {} };
  const TABLES = { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' };

  app.use('/api/checkout-history-by-title', checkoutHistoryByTitleFactory(mockPool, TABLES, mockCache));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/checkout-history-by-title?title=Dune&author=Herbert&libraryCode=SUNBURY`);
    assert.strictEqual(res.status, 200);
    const data = await res.json();

    assert.strictEqual(data.title, 'Dune');
    assert.strictEqual(data.totalItems, 2);
    assert.strictEqual(data.totalCheckouts, 13);
    assert.deepStrictEqual(data.checkoutHistory, [
      { month: '2023-01', count: 5, charges: 3, renewals: 2, location: 'Craigieburn Library' },
      { month: '2023-02', count: 8, charges: 5, renewals: 3, location: 'Sunbury Library' }
    ]);
    assert.strictEqual(data.items.length, 2);
    assert.strictEqual(data.items[0].isbn, '9780441013593');

    // Verify SQL parameters
    const bookQuery = queries.find(q => q.sql.includes('FROM bookdatadev'));
    assert.ok(bookQuery);
    assert.strictEqual(bookQuery.params[0], 'Dune');
  } finally {
    server.close();
  }
});

test('checkout-history-by-title supports detailed=true and returns loan periods', async () => {
  const app = express();
  const mockPool = {
    query: async (sql) => {
      if (sql.includes('FROM bookdatadev')) {
        return {
          rows: [
            {
              item_barcode: '2001',
              catalog_title: '1984',
              catalog_author: 'George Orwell',
              item_created_date: '2022-01-01',
              item_legacy_total_charges: 3,
              item_status: 'AVAILABLE'
            }
          ]
        };
      }
      if (sql.includes('FROM isbndata')) {
        return { rows: [{ item_barcode: '2001', bib_marc_isbn: '9780451524935' }] };
      }
      if (sql.includes('GROUP BY TO_CHAR(trans_stat_date')) {
        return {
          rows: [{ month: '2024-01', location: 'Broadmeadows Library', count: '3', charges: '2', renewals: '1' }]
        };
      }
      if (sql.includes('GROUP BY item_barcode, TO_CHAR')) {
        return {
          rows: [{ item_barcode: '2001', month: '2024-01', location: 'Broadmeadows Library', count: '3', charges: '2', renewals: '1' }]
        };
      }
      if (sql.includes('trans_stat_desc IN (\'Charge Item Part B\', \'Discharge Item\')')) {
        return {
          rows: [
            { item_barcode: '2001', trans_stat_desc: 'Charge Item Part B', trans_stat_date: '2024-01-05' },
            { item_barcode: '2001', trans_stat_desc: 'Discharge Item', trans_stat_date: '2024-01-20' }
          ]
        };
      }
      return { rows: [] };
    }
  };
  const mockCache = { get: () => null, set: () => {} };
  const TABLES = { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' };

  app.use('/api/checkout-history-by-title', checkoutHistoryByTitleFactory(mockPool, TABLES, mockCache));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/checkout-history-by-title?title=1984&detailed=true`);
    assert.strictEqual(res.status, 200);
    const data = await res.json();

    assert.strictEqual(data.title, '1984');
    assert.strictEqual(data.totalItems, 1);
    assert.strictEqual(data.totalCheckouts, 3);
    assert.deepStrictEqual(data.checkoutHistory, [
      { month: '2024-01', count: 3, charges: 2, renewals: 1, location: 'Broadmeadows Library' }
    ]);
    assert.strictEqual(data.items.length, 1);
    const item = data.items[0];
    assert.strictEqual(item.checkoutsHistoric, 3);
    assert.deepStrictEqual(item.checkoutsHistoricByMonth, [
      { month: '2024-01', count: 3, charges: 2, renewals: 1, location: 'Broadmeadows Library' }
    ]);
    assert.deepStrictEqual(item.loanPeriods, [
      { start: '2024-01-05', end: '2024-01-20' }
    ]);
  } finally {
    server.close();
  }
});

test('checkout-history-by-title supports auto-detected author mode (?author=...)', async () => {
  const app = express();
  const queries = [];
  const mockPool = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('FROM bookdatadev')) {
        return {
          rows: [
            {
              item_barcode: '3001',
              catalog_title: 'Dune',
              catalog_author: 'Frank Herbert',
              item_created_date: '2020-01-01',
              item_legacy_total_charges: 10,
              item_status: 'AVAILABLE'
            },
            {
              item_barcode: '3002',
              catalog_title: 'Dune Messiah',
              catalog_author: 'Frank Herbert',
              item_created_date: '2021-01-01',
              item_legacy_total_charges: 7,
              item_status: 'AVAILABLE'
            }
          ]
        };
      }
      if (sql.includes('FROM isbndata')) {
        return { rows: [] };
      }
      if (sql.includes('FROM transaction_history')) {
        return {
          rows: [
            { month: '2024-02', location: 'Craigieburn Library', count: '17', charges: '12', renewals: '5' }
          ]
        };
      }
      return { rows: [] };
    }
  };
  const mockCache = { get: () => null, set: () => {} };
  const TABLES = { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' };

  app.use('/api/checkout-history-by-title', checkoutHistoryByTitleFactory(mockPool, TABLES, mockCache));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/checkout-history-by-title?author=Frank+Herbert`);
    assert.strictEqual(res.status, 200);
    const data = await res.json();

    assert.strictEqual(data.mode, 'author');
    assert.strictEqual(data.author, 'Frank Herbert');
    assert.strictEqual(data.title, null);
    assert.strictEqual(data.totalItems, 2);
    assert.strictEqual(data.totalCheckouts, 17);
    assert.deepStrictEqual(data.checkoutHistory, [
      { month: '2024-02', count: 17, charges: 12, renewals: 5, location: 'Craigieburn Library' }
    ]);

    const bookQuery = queries.find(q => q.sql.includes('FROM bookdatadev'));
    assert.ok(bookQuery);
    assert.ok(bookQuery.sql.includes('catalog_author ILIKE $1'));
    const historyQuery = queries.find(q => q.sql.includes('FROM transaction_history'));
    assert.ok(historyQuery.sql.includes("trans_stat_desc IN ('Charge Item Part B', 'Renew Item')"));
    assert.strictEqual(bookQuery.params[0], 'Frank Herbert');
  } finally {
    server.close();
  }
});

test('checkout-history-by-title supports explicit mode=author with secondary title filter', async () => {
  const app = express();
  const queries = [];
  const mockPool = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('FROM bookdatadev')) {
        return {
          rows: [
            {
              item_barcode: '3001',
              catalog_title: 'Dune',
              catalog_author: 'Frank Herbert',
              item_created_date: '2020-01-01',
              item_legacy_total_charges: 10,
              item_status: 'AVAILABLE'
            }
          ]
        };
      }
      if (sql.includes('FROM isbndata')) {
        return { rows: [] };
      }
      if (sql.includes('FROM transaction_history')) {
        return {
          rows: [
            { month: '2024-03', location: 'Sunbury Library', count: '10' }
          ]
        };
      }
      return { rows: [] };
    }
  };
  const mockCache = { get: () => null, set: () => {} };
  const TABLES = { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' };

  app.use('/api/checkout-history-by-title', checkoutHistoryByTitleFactory(mockPool, TABLES, mockCache));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/checkout-history-by-title?mode=author&author=Frank+Herbert&title=Dune`);
    assert.strictEqual(res.status, 200);
    const data = await res.json();

    assert.strictEqual(data.mode, 'author');
    assert.strictEqual(data.author, 'Frank Herbert');
    assert.strictEqual(data.title, 'Dune');
    assert.strictEqual(data.totalItems, 1);
    assert.strictEqual(data.totalCheckouts, 10);

    const bookQuery = queries.find(q => q.sql.includes('FROM bookdatadev'));
    assert.ok(bookQuery);
    assert.ok(bookQuery.sql.includes('catalog_author ILIKE $1'));
    assert.ok(bookQuery.sql.includes('catalog_title ILIKE $2'));
    assert.strictEqual(bookQuery.params[0], 'Frank Herbert');
    assert.strictEqual(bookQuery.params[1], 'Dune');
  } finally {
    server.close();
  }
});

test('checkout-history-by-title returns 400 when author is missing in explicit author mode', async () => {
  const app = express();
  const mockPool = { query: async () => ({ rows: [] }) };
  const mockCache = { get: () => null, set: () => {} };
  const TABLES = { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' };

  app.use('/api/checkout-history-by-title', checkoutHistoryByTitleFactory(mockPool, TABLES, mockCache));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/checkout-history-by-title?mode=author`);
    assert.strictEqual(res.status, 400);
    const data = await res.json();
    assert.strictEqual(data.error, 'Missing required author parameter in author mode');
  } finally {
    server.close();
  }
});

test('checkout-history-by-title supports batch titles via GET (?titles=Dune,1984)', async () => {
  const app = express();
  const mockPool = {
    query: async (sql) => {
      if (sql.includes('FROM bookdatadev')) {
        return {
          rows: [
            {
              item_barcode: '1001',
              catalog_title: 'Dune',
              catalog_author: 'Frank Herbert',
              item_created_date: '2020-01-01',
              item_legacy_total_charges: 10,
              item_status: 'AVAILABLE'
            },
            {
              item_barcode: '2001',
              catalog_title: '1984',
              catalog_author: 'George Orwell',
              item_created_date: '2021-01-01',
              item_legacy_total_charges: 5,
              item_status: 'AVAILABLE'
            }
          ]
        };
      }
      if (sql.includes('FROM isbndata')) {
        return {
          rows: [
            { item_barcode: '1001', bib_marc_isbn: '9780441013593' },
            { item_barcode: '2001', bib_marc_isbn: '9780451524935' }
          ]
        };
      }
      if (sql.includes('FROM transaction_history')) {
        return {
          rows: [
            { item_barcode: '1001', month: '2023-01', location: 'Craigieburn Library', count: '4', charges: '3', renewals: '1' },
            { item_barcode: '1001', month: '2023-02', location: 'Sunbury Library', count: '6', charges: '4', renewals: '2' },
            { item_barcode: '2001', month: '2023-03', location: 'Broadmeadows Library', count: '3', charges: '2', renewals: '1' }
          ]
        };
      }
      return { rows: [] };
    }
  };
  const mockCache = { get: () => null, set: () => {} };
  const TABLES = { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' };

  app.use('/api/checkout-history-by-title', checkoutHistoryByTitleFactory(mockPool, TABLES, mockCache));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/checkout-history-by-title?titles=Dune,1984`);
    assert.strictEqual(res.status, 200);
    const data = await res.json();

    assert.strictEqual(data.mode, 'title');
    assert.strictEqual(data.totalSearches, 2);
    assert.strictEqual(data.results.length, 2);

    const duneResult = data.results.find(r => r.title === 'Dune');
    assert.ok(duneResult);
    assert.strictEqual(duneResult.totalItems, 1);
    assert.strictEqual(duneResult.totalCheckouts, 10);
    assert.deepStrictEqual(duneResult.checkoutHistory, [
      { month: '2023-01', count: 4, charges: 3, renewals: 1, location: 'Craigieburn Library' },
      { month: '2023-02', count: 6, charges: 4, renewals: 2, location: 'Sunbury Library' }
    ]);

    const orwellResult = data.results.find(r => r.title === '1984');
    assert.ok(orwellResult);
    assert.strictEqual(orwellResult.totalItems, 1);
    assert.strictEqual(orwellResult.totalCheckouts, 3);
    assert.deepStrictEqual(orwellResult.checkoutHistory, [
      { month: '2023-03', count: 3, charges: 2, renewals: 1, location: 'Broadmeadows Library' }
    ]);
  } finally {
    server.close();
  }
});

test('checkout-history-by-title supports batch authors via POST ({ authors: [...] })', async () => {
  const app = express();
  app.use(express.json());
  const mockPool = {
    query: async (sql) => {
      if (sql.includes('FROM bookdatadev')) {
        return {
          rows: [
            {
              item_barcode: '3001',
              catalog_title: 'Dune',
              catalog_author: 'Frank Herbert',
              item_created_date: '2020-01-01',
              item_legacy_total_charges: 10,
              item_status: 'AVAILABLE'
            },
            {
              item_barcode: '4001',
              catalog_title: 'Animal Farm',
              catalog_author: 'George Orwell',
              item_created_date: '2021-01-01',
              item_legacy_total_charges: 5,
              item_status: 'AVAILABLE'
            }
          ]
        };
      }
      if (sql.includes('FROM isbndata')) {
        return { rows: [] };
      }
      if (sql.includes('FROM transaction_history')) {
        return {
          rows: [
            { item_barcode: '3001', month: '2023-05', location: 'Craigieburn Library', count: '10' },
            { item_barcode: '4001', month: '2023-06', location: 'Sunbury Library', count: '5' }
          ]
        };
      }
      return { rows: [] };
    }
  };
  const mockCache = { get: () => null, set: () => {} };
  const TABLES = { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' };

  app.use('/api/checkout-history-by-title', checkoutHistoryByTitleFactory(mockPool, TABLES, mockCache));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/checkout-history-by-title`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ authors: ['Frank Herbert', 'George Orwell'] })
    });
    assert.strictEqual(res.status, 200);
    const data = await res.json();

    assert.strictEqual(data.mode, 'author');
    assert.strictEqual(data.totalSearches, 2);
    assert.strictEqual(data.results.length, 2);

    const herbert = data.results.find(r => r.author === 'Frank Herbert');
    assert.ok(herbert);
    assert.strictEqual(herbert.totalItems, 1);
    assert.strictEqual(herbert.totalCheckouts, 10);

    const orwell = data.results.find(r => r.author === 'George Orwell');
    assert.ok(orwell);
    assert.strictEqual(orwell.totalItems, 1);
    assert.strictEqual(orwell.totalCheckouts, 5);
  } finally {
    server.close();
  }
});

test('checkout-history-by-title batch mode handles missing targets with empty entries', async () => {
  const app = express();
  const mockPool = {
    query: async (sql) => {
      if (sql.includes('FROM bookdatadev')) {
        return {
          rows: [
            {
              item_barcode: '1001',
              catalog_title: 'Dune',
              catalog_author: 'Frank Herbert',
              item_created_date: '2020-01-01',
              item_legacy_total_charges: 10,
              item_status: 'AVAILABLE'
            }
          ]
        };
      }
      if (sql.includes('FROM isbndata')) {
        return { rows: [] };
      }
      if (sql.includes('FROM transaction_history')) {
        return {
          rows: [
            { item_barcode: '1001', month: '2023-01', location: 'Craigieburn Library', count: '10' }
          ]
        };
      }
      return { rows: [] };
    }
  };
  const mockCache = { get: () => null, set: () => {} };
  const TABLES = { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' };

  app.use('/api/checkout-history-by-title', checkoutHistoryByTitleFactory(mockPool, TABLES, mockCache));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/checkout-history-by-title?titles=Dune,MissingBook`);
    assert.strictEqual(res.status, 200);
    const data = await res.json();

    assert.strictEqual(data.mode, 'title');
    assert.strictEqual(data.totalSearches, 2);
    assert.strictEqual(data.results.length, 2);

    const dune = data.results.find(r => r.title === 'Dune');
    assert.ok(dune);
    assert.strictEqual(dune.totalItems, 1);
    assert.strictEqual(dune.totalCheckouts, 10);

    const missing = data.results.find(r => r.title === 'MissingBook');
    assert.ok(missing);
    assert.strictEqual(missing.totalItems, 0);
    assert.strictEqual(missing.totalCheckouts, 0);
    assert.deepStrictEqual(missing.checkoutHistory, []);
    assert.deepStrictEqual(missing.items, []);
  } finally {
    server.close();
  }
});

test('checkout-history-by-title preserves author names with commas in single lookup (?author=Suleyman, Chimene,)', async () => {
  const app = express();
  const queries = [];
  const mockPool = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('FROM bookdatadev')) {
        return {
          rows: [
            {
              item_barcode: '3041446455',
              catalog_title: 'The chain /',
              catalog_author: 'Suleyman, Chimene,',
              item_created_date: '2024-02-02',
              item_legacy_total_charges: 2,
              item_status: 'CULT-SOC'
            },
            {
              item_barcode: '3041444807',
              catalog_title: 'The chain /',
              catalog_author: 'Suleyman, Chimene,',
              item_created_date: '2024-02-02',
              item_legacy_total_charges: 7,
              item_status: 'CULT-SOC'
            }
          ]
        };
      }
      if (sql.includes('FROM isbndata')) {
        return { rows: [] };
      }
      if (sql.includes('FROM transaction_history')) {
        return {
          rows: [
            { month: '2024-07', location: 'SUNBURY', count: '1' },
            { month: '2024-11', location: 'SUNBURY', count: '8' }
          ]
        };
      }
      return { rows: [] };
    }
  };
  const mockCache = { get: () => null, set: () => {} };
  const TABLES = { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' };

  app.use('/api/checkout-history-by-title', checkoutHistoryByTitleFactory(mockPool, TABLES, mockCache));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/checkout-history-by-title?author=Suleyman,%20Chimene,`);
    assert.strictEqual(res.status, 200);
    const data = await res.json();

    // Must be single-item response format, not batch format
    assert.strictEqual(data.mode, 'author');
    assert.strictEqual(data.author, 'Suleyman, Chimene,');
    assert.strictEqual(data.title, null);
    assert.strictEqual(data.totalItems, 2);
    assert.strictEqual(data.totalCheckouts, 9);
    assert.strictEqual(Array.isArray(data.items), true);
    assert.strictEqual(data.items.length, 2);
    assert.strictEqual(data.totalSearches, undefined); // should NOT be in batch format

    const bookQuery = queries.find(q => q.sql.includes('FROM bookdatadev'));
    assert.ok(bookQuery);
    assert.ok(bookQuery.sql.includes('catalog_author ILIKE $1'));
    assert.strictEqual(bookQuery.params[0], 'Suleyman, Chimene,');
  } finally {
    server.close();
  }
});
