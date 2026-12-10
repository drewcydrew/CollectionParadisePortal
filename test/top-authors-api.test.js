const assert = require('node:assert/strict');
const express = require('express');
const test = require('node:test');

const createLibraryDataRouter = require('../routes/libraryData');

test('top-authors limit=all returns all filtered authors and numeric limits remain supported', async t => {
  const queries = [];
  const pool = {
    async query(sql, params) {
      queries.push({ sql, params: [...params] });
      if (sql.includes('COUNT(DISTINCT catalog_author)')) {
        return {
          rows: [{ earliest_date: null, latest_date: null, total_authors: '2' }]
        };
      }
      return {
        rows: [
          { catalog_author: 'Author One' },
          { catalog_author: 'Author Two' }
        ]
      };
    }
  };
  const cache = { get: () => undefined, set() {} };
  const app = express();
  app.use('/libraryData', createLibraryDataRouter(pool, { SEARCHTABLE: 'library_search' }, cache));
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));

  const baseUrl = `http://127.0.0.1:${server.address().port}/libraryData/top-authors`;
  const allResponse = await fetch(`${baseUrl}?limit=all&libraries=LIB1&collections=COL1`);
  assert.equal(allResponse.status, 200);
  const allData = await allResponse.json();
  assert.equal(allData.authors.length, 2);
  assert.deepEqual(queries[0].params, ['LIB1', 'COL1']);
  assert.deepEqual(queries[1].params, ['LIB1', 'COL1', 1, 1, '2']);
  assert.doesNotMatch(queries[0].sql, /item_created_date >= CASE/);
  assert.doesNotMatch(queries[1].sql, /item_created_date >= CASE/);
  assert.match(queries[1].sql, /author_checkout_counts AS/);
  assert.match(queries[1].sql, /th\.trans_stat_desc != 'Discharge Item'/);
  assert.match(queries[1].sql, /CURRENT_DATE - \(\$3::integer \* INTERVAL '1 year'\)/);
  assert.match(queries[1].sql, /AS last_year_checkouts/);
  assert.match(queries[1].sql, /AS last_three_year_checkouts/);
  assert.match(queries[1].sql, /AS stage_three_window_checkouts/);
  assert.match(queries[1].sql, /CURRENT_DATE - \(\$4::integer \* INTERVAL '1 year'\)/);
  assert.match(queries[1].sql, /CURRENT_DATE - INTERVAL '1 year'/);
  assert.match(queries[1].sql, /CURRENT_DATE - INTERVAL '3 years'/);
  assert.match(queries[1].sql, /LIMIT \$5/);
  assert.equal(allData.checkout_years, 1);
  assert.equal(allData.stage_three_checkout_years, 1);

  const numericResponse = await fetch(`${baseUrl}?limit=100`);
  assert.equal(numericResponse.status, 200);
  assert.deepEqual(queries[3].params, [1, 1, 100]);

  const ignoreNewerTitlesResponse = await fetch(`${baseUrl}?limit=all&libraries=LIB1&collections=COL1&ignoreNewerTitles=true`);
  assert.equal(ignoreNewerTitlesResponse.status, 200);
  assert.match(queries[4].sql, /item_created_date IS NULL OR item_created_date <= CURRENT_DATE - INTERVAL '1 year'/);
  assert.match(queries[5].sql, /item_created_date IS NULL OR item_created_date <= CURRENT_DATE - INTERVAL '1 year'/);
  assert.deepEqual(queries[4].params, ['LIB1', 'COL1']);
  assert.deepEqual(queries[5].params, ['LIB1', 'COL1', 1, 1, '2']);

  const unchangedResponse = await fetch(`${baseUrl}?limit=all&ignoreNewerTitles=false`);
  assert.equal(unchangedResponse.status, 200);
  assert.doesNotMatch(queries[6].sql, /item_created_date IS NULL OR item_created_date <= CURRENT_DATE - INTERVAL '1 year'/);
  assert.doesNotMatch(queries[7].sql, /item_created_date IS NULL OR item_created_date <= CURRENT_DATE - INTERVAL '1 year'/);

  const customWindowResponse = await fetch(`${baseUrl}?limit=all&libraries=LIB1&checkoutYears=4`);
  assert.equal(customWindowResponse.status, 200);
  assert.deepEqual(queries[8].params, ['LIB1']);
  assert.deepEqual(queries[9].params, ['LIB1', 4, 1, '2']);
  assert.match(queries[9].sql, /CURRENT_DATE - \(\$2::integer \* INTERVAL '1 year'\)/);

  const addedWithinWindowResponse = await fetch(
    `${baseUrl}?limit=all&libraries=LIB1&collections=COL1&checkoutYears=3&onlyItemsAddedWithinWindow=true`
  );
  assert.equal(addedWithinWindowResponse.status, 200);
  assert.deepEqual(queries[10].params, ['LIB1', 'COL1', 3]);
  assert.deepEqual(queries[11].params, ['LIB1', 'COL1', 3, 1, '2']);
  assert.match(queries[10].sql, /item_created_date >= CASE[\s\S]*CURRENT_DATE - \(\$3::integer \* INTERVAL '1 year'\)/);
  assert.match(queries[10].sql, /item_created_date < CURRENT_DATE \+ INTERVAL '1 day'/);
  assert.doesNotMatch(queries[10].sql, /item_created_date IS NULL OR item_created_date <= CURRENT_DATE - INTERVAL '1 year'/);
  assert.equal((queries[11].sql.match(/item_created_date >= CASE/g) || []).length, 2);

  const combinedDateFiltersResponse = await fetch(
    `${baseUrl}?limit=all&libraries=LIB1&collections=COL1&checkoutYears=3&onlyItemsAddedWithinWindow=true&ignoreNewerTitles=true`
  );
  assert.equal(combinedDateFiltersResponse.status, 200);
  assert.deepEqual(queries[12].params, ['LIB1', 'COL1', 3]);
  assert.deepEqual(queries[13].params, ['LIB1', 'COL1', 3, 1, '2']);
  assert.match(queries[12].sql, /item_created_date >= CASE[\s\S]*CURRENT_DATE - \(\$3::integer \* INTERVAL '1 year'\)/);
  assert.match(queries[12].sql, /item_created_date < CURRENT_DATE \+ INTERVAL '1 day'/);
  assert.match(queries[12].sql, /item_created_date IS NULL OR item_created_date <= CURRENT_DATE - INTERVAL '1 year'/);
  assert.equal((queries[13].sql.match(/item_created_date >= CASE/g) || []).length, 2);
  assert.equal((queries[13].sql.match(/item_created_date IS NULL OR item_created_date <= CURRENT_DATE - INTERVAL '1 year'/g) || []).length, 2);

  const independentWindowResponse = await fetch(
    `${baseUrl}?checkoutYears=4&stageThreeCheckoutYears=2`
  );
  assert.equal(independentWindowResponse.status, 200);
  const independentWindowData = await independentWindowResponse.json();
  assert.equal(independentWindowData.checkout_years, 4);
  assert.equal(independentWindowData.stage_three_checkout_years, 2);
  assert.deepEqual(queries[15].params, [4, 2, 50]);
  assert.match(queries[15].sql, /CURRENT_DATE - \(\$1::integer \* INTERVAL '1 year'\)/);
  assert.match(queries[15].sql, /CURRENT_DATE - \(\$2::integer \* INTERVAL '1 year'\)/);
  assert.match(queries[15].sql, /GREATEST\(\s*\$1::integer,\s*\$2::integer,\s*3\s*\)/);

  const invalidWindowResponse = await fetch(`${baseUrl}?checkoutYears=0`);
  assert.equal(invalidWindowResponse.status, 400);
  const invalidStageThreeWindowResponse = await fetch(`${baseUrl}?stageThreeCheckoutYears=0`);
  assert.equal(invalidStageThreeWindowResponse.status, 400);
  assert.equal(queries.length, 16);
});
