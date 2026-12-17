const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const resultsByTargetFactory = require('../routes/results-by-target');

async function startResultsByTarget(mockPool) {
  const app = express();
  app.use('/api/results-by-target', resultsByTargetFactory(
    mockPool,
    { SEARCHTABLE: 'bookdatadev' }
  ));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

test('results-by-target returns barcodes classified under one healthy-items reason', async () => {
  const queries = [];
  const pool = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.includes('FROM collection_groupings')) {
        return {
          rows: [
            { collection_name: 'adult fiction' },
            { collection_name: 'juvenile fiction' }
          ]
        };
      }
      return {
        rows: [
          { item_barcode: 'A-100', is_grubby: true, is_age: true },
          { item_barcode: 'A-200', is_grubby: true }
        ]
      };
    }
  };
  const server = await startResultsByTarget(pool);

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/results-by-target?metricType=Grubby&libraryCode=LIB1,LIB2&collectionGroup=Fiction&collectionCode=A-FICTION&status=missing`
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      metricType: 'Grubby',
      barcodes: ['A-100', 'A-200'],
      items: [
        { barcode: 'A-100', metrics: ['age', 'grubby'] },
        { barcode: 'A-200', metrics: ['grubby'] }
      ],
      totalItems: 2,
      isLimited: false,
      limitMessage: null
    });

    assert.equal(queries.length, 2);
    assert.deepEqual(queries[0].params, [['Fiction']]);
    const { sql, params } = queries[1];
    assert.match(sql, /WITH\s+collection_metrics AS/);
    assert.match(sql, /LOWER\(bd\.item_library_code\) = ANY\(\$1::text\[\]\)/);
    assert.match(sql, /LOWER\(bd\.item_collection\) = ANY\(\$2::text\[\]\)/);
    assert.match(sql, /bd\.item_status IN \('MISSING'\)/);
    assert.deepEqual(params, [
      ['lib1', 'lib2'],
      ['a-fiction', 'adult fiction', 'juvenile fiction'],
      'Dead On Arrival',
      'Dead',
      'Age',
      'Grubby',
      ['grubby'],
      5001
    ]);

    const precedence = [
      "WHEN BOOL_OR(is_doa) THEN 'doa'",
      "WHEN BOOL_OR(is_dead) THEN 'dead'",
      "WHEN BOOL_OR(is_grubby) THEN 'grubby'",
      "WHEN BOOL_OR(is_age) THEN 'age'"
    ].map(condition => sql.indexOf(condition));
    assert.ok(precedence.every(index => index >= 0));
    assert.deepEqual(precedence, [...precedence].sort((a, b) => a - b));
    assert.match(sql, /GROUP BY item_barcode/);
    assert.match(sql, /HAVING BOOL_OR\(invalid_reason = ANY\(\$7::text\[\]\)\)/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('results-by-target unions and canonicalizes comma-separated metrics', async () => {
  const queries = [];
  const server = await startResultsByTarget({
    async query(sql, params) {
      queries.push({ sql, params });
      return {
        rows: [
          { item_barcode: 'A-100', is_doa: true, is_age: true },
          { item_barcode: 'A-200', is_grubby: true }
        ]
      };
    }
  });

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/results-by-target?metricType=%20Age%20,%20doa,GRUBBY,DoA`
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      metricType: 'DOA,Grubby,Age',
      barcodes: ['A-100', 'A-200'],
      items: [
        { barcode: 'A-100', metrics: ['doa', 'age'] },
        { barcode: 'A-200', metrics: ['grubby'] }
      ],
      totalItems: 2,
      isLimited: false,
      limitMessage: null
    });

    const [{ sql, params }] = queries;
    assert.deepEqual(params, [
      'Dead On Arrival',
      'Dead',
      'Age',
      'Grubby',
      ['doa', 'grubby', 'age'],
      5001
    ]);
    assert.match(sql, /HAVING BOOL_OR\(invalid_reason = ANY\(\$5::text\[\]\)\)/);
    assert.match(sql, /GROUP BY item_barcode/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('results-by-target includes lost-assumed items by default but honors explicit statuses', async () => {
  const queries = [];
  const server = await startResultsByTarget({
    async query(sql) {
      queries.push(sql);
      return { rows: [] };
    }
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/results-by-target?metricType=DOA`;
    for (const [suffix, expected] of [
      ['', "bd.item_status NOT IN ('MISSING', 'LOST-CLAIM', 'AVAIL_SOON')"],
      ['&status=lost', "bd.item_status IN ('LOST-ASSUM')"],
      ['&status=available', "bd.item_status NOT IN ('MISSING', 'LOST-ASSUM', 'LOST-CLAIM', 'INTRANSIT', 'ON-LOAN', 'HOLDS', 'AVAIL_SOON')"]
    ]) {
      const response = await fetch(`${base}${suffix}`);
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json()).items, []);
      assert.ok(queries.at(-1).includes(expected), suffix);
    }
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('results-by-target applies bisac and dei filters and rejects repeated values', async () => {
  const queries = [];
  const server = await startResultsByTarget({
    async query(sql, params) {
      queries.push({ sql, params });
      return { rows: [] };
    }
  });

  try {
    const base = `http://127.0.0.1:${server.address().port}/api/results-by-target`;
    let response = await fetch(`${base}?${new URLSearchParams({
      metricType: 'Dead',
      libraryCode: 'LIB1',
      bisac: 'FAMILY & RELATIONSHIPS',
      dei: 'A,B'
    })}`);
    assert.equal(response.status, 200);
    const { sql, params } = queries.at(-1);
    assert.match(sql, /bd\.bisac ILIKE \$2\b/);
    assert.match(sql, /db_filter\.dei_category IN \(\$3, \$4\)/);
    assert.deepEqual(params.slice(0, 4), [['lib1'], '%FAMILY & RELATIONSHIPS%', 'A', 'B']);

    const queryCount = queries.length;
    response = await fetch(`${base}?metricType=Dead&dei=A&dei=B`);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'bisac and dei must be comma-separated strings' });
    assert.equal(queries.length, queryCount);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('results-by-target rejects an unsupported metric before querying collections', async () => {
  let queryCount = 0;
  const server = await startResultsByTarget({
    async query() {
      queryCount++;
      return { rows: [] };
    }
  });

  try {
    for (const invalidProvided of ['Turnover', 'DOA,Turnover']) {
      const response = await fetch(
        `http://127.0.0.1:${server.address().port}/api/results-by-target?metricType=${encodeURIComponent(invalidProvided)}`
      );
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), {
        error: 'A valid metricType parameter is required',
        validOptions: ['DOA', 'Dead', 'Grubby', 'Age'],
        invalidProvided,
        examples: [
          '/api/results-by-target?libraryCode=Broadmeadows%20Library&collectionGroup=Adult&metricType=Grubby',
          '/api/results-by-target?libraryCode=Broadmeadows%20Library&collectionGroup=Adult&metricType=DOA,Grubby'
        ]
      });
    }
    assert.equal(queryCount, 0);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('results-by-target excludes barcodes present in exclusion_list', async () => {
  const queries = [];
  const server = await startResultsByTarget({
    async query(sql) {
      queries.push(sql);
      return { rows: [] };
    }
  });
  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/results-by-target?metricType=Dead`
    );
    assert.equal(response.status, 200);
    assert.ok(queries.length > 0);
    for (const sql of queries) {
      assert.match(sql, /NOT EXISTS \(SELECT 1 FROM active_exclusion_list ex WHERE ex\.barcode = bd\.item_barcode\)/);
    }
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('results-by-target represents barcode values as strings in both arrays', async () => {
  const server = await startResultsByTarget({
    async query() {
      return { rows: [{ item_barcode: 42, is_dead: true }] };
    }
  });
  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/results-by-target?metricType=Dead`
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.barcodes, ['42']);
    assert.deepEqual(body.items, [{ barcode: '42', metrics: ['dead'] }]);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('results-by-target keeps items aligned with barcodes at the 5,000-barcode cap', async () => {
  const rows = Array.from({ length: 5001 }, (_, index) => ({
    item_barcode: `A-${index + 1}`,
    is_age: true
  }));
  let rowCount = 5000;
  const server = await startResultsByTarget({
    async query() {
      return { rows: rows.slice(0, rowCount) };
    }
  });

  try {
    for (rowCount of [5000, 5001]) {
      const response = await fetch(
        `http://127.0.0.1:${server.address().port}/api/results-by-target?metricType=Age`
      );
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.metricType, 'Age');
      assert.equal(body.totalItems, 5000);
      assert.equal(body.barcodes.length, 5000);
      assert.equal(body.items.length, 5000);
      assert.deepEqual(body.items.map(item => item.barcode), body.barcodes);
      assert.ok(body.items.every(item => item.metrics.length === 1 && item.metrics[0] === 'age'));
      assert.equal(body.isLimited, rowCount === 5001);
      if (rowCount === 5001) assert.match(body.limitMessage, /limited to 5000 items/);
      else assert.equal(body.limitMessage, null);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('results-by-target honours an export limit up to 50,000 and clamps beyond it', async () => {
  const limits = [];
  const server = await startResultsByTarget({
    async query(_sql, params) {
      const limit = params.at(-1);
      limits.push(limit);
      return {
        rows: Array.from({ length: limit }, (_, index) => ({ item_barcode: `A-${index + 1}`, is_dead: true }))
      };
    }
  });

  try {
    const base = `http://127.0.0.1:${server.address().port}/api/results-by-target?metricType=Dead`;
    const raised = await (await fetch(`${base}&limit=12000`)).json();
    assert.equal(raised.totalItems, 12000);
    assert.equal(raised.isLimited, true);
    assert.match(raised.limitMessage, /limited to 12000 items/);

    await (await fetch(`${base}&limit=999999`)).json();
    await (await fetch(`${base}&limit=nonsense`)).json();
    assert.deepEqual(limits, [12001, 50001, 5001]);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
