const assert = require('node:assert/strict');
const express = require('express');
const test = require('node:test');
const createLibraryDataRouter = require('../routes/libraryData');

test('author-books API supports combined filters, legacy library calls, and author-scoped options', async t => {
  const queries = [];
  const pool = {
    async query(sql, params = []) {
      queries.push({ sql, params: [...params] });
      if (sql.includes('SELECT DISTINCT item_library_code')) {
        return { rows: [{ item_library_code: 'LIB1' }, { item_library_code: 'LIB2' }] };
      }
      if (sql.includes('SELECT DISTINCT item_collection')) {
        return { rows: [{ item_collection: 'COL1' }] };
      }
      if (sql.includes('FROM library_search')) {
        return { rows: [{ item_barcode: '123', recent_checkout_count: '4' }] };
      }
      return { rows: [] };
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
  const baseUrl = `http://127.0.0.1:${server.address().port}/libraryData`;

  const filteredResponse = await fetch(
    `${baseUrl}/author-books/Test%20Author?libraries=LIB1%2CLIB2&collections=COL1`
  );
  assert.equal(filteredResponse.status, 200);
  const filteredData = await filteredResponse.json();
  assert.deepEqual(filteredData.libraries, ['LIB1', 'LIB2']);
  assert.deepEqual(filteredData.collections, ['COL1']);
  assert.equal(filteredData.checkout_years, 1);
  assert.equal(filteredData.books[0].recent_checkout_count, '4');
  assert.deepEqual(queries[0].params, ['Test Author', 'LIB1', 'LIB2', 'COL1', 1]);
  assert.match(queries[0].sql, /item_library_code IN \(\$2, \$3\)/);
  assert.match(queries[0].sql, /item_collection IN \(\$4\)/);
  assert.match(queries[0].sql, /th\.trans_stat_desc != 'Discharge Item'/);
  assert.match(queries[0].sql, /CASE[\s\S]*\$5::numeric >[\s\S]*EXTRACT\(YEAR FROM CURRENT_DATE\)/);
  assert.match(queries[0].sql, /transaction_counts AS \([\s\S]*GROUP BY th\.item_barcode/);

  const legacyResponse = await fetch(`${baseUrl}/author-books/Test%20Author?library=LIB1`);
  assert.equal(legacyResponse.status, 200);
  const legacyData = await legacyResponse.json();
  assert.equal(legacyData.library, 'LIB1');
  assert.deepEqual(legacyData.libraries, ['LIB1']);
  assert.deepEqual(legacyData.collections, ['all']);
  assert.deepEqual(queries[1].params, ['Test Author', 'LIB1', 1]);
  assert.match(queries[1].sql, /item_library_code IN \(\$2\)/);

  const [librariesResponse, collectionsResponse] = await Promise.all([
    fetch(`${baseUrl}/libraries?author=Test%20Author`),
    fetch(`${baseUrl}/collections?author=Test%20Author`)
  ]);
  assert.equal(librariesResponse.status, 200);
  assert.equal(collectionsResponse.status, 200);
  assert.deepEqual(await librariesResponse.json(), ['LIB1', 'LIB2']);
  assert.deepEqual(await collectionsResponse.json(), ['COL1']);
  assert.equal(queries.length, 4);
  assert.ok(queries.slice(2).every(query =>
    query.params.length === 1 &&
    query.params[0] === 'Test Author' &&
    /catalog_author = \$1/.test(query.sql)
  ));

  const ageFilteredResponse = await fetch(
    `${baseUrl}/author-books/Test%20Author?libraries=LIB1&collections=COL1&ignoreNewerTitles=true&checkoutYears=3`
  );
  assert.equal(ageFilteredResponse.status, 200);
  const ageFilteredData = await ageFilteredResponse.json();
  assert.equal(ageFilteredData.checkout_years, 3);
  assert.deepEqual(queries[4].params, ['Test Author', 'LIB1', 'COL1', 3]);
  assert.match(queries[4].sql, /item_created_date IS NULL OR item_created_date <= CURRENT_DATE - INTERVAL '1 year'/);
  assert.match(queries[4].sql, /th\.trans_stat_desc != 'Discharge Item'/);

  const unfilteredResponse = await fetch(`${baseUrl}/author-books/Test%20Author?ignoreNewerTitles=false`);
  assert.equal(unfilteredResponse.status, 200);
  assert.deepEqual(queries[5].params, ['Test Author', 1]);
  assert.doesNotMatch(queries[5].sql, /item_created_date IS NULL OR item_created_date <= CURRENT_DATE - INTERVAL '1 year'/);

  const invalidPeriodResponse = await fetch(`${baseUrl}/author-books/Test%20Author?checkoutYears=1.5`);
  assert.equal(invalidPeriodResponse.status, 400);
  assert.equal(queries.length, 6);
});
