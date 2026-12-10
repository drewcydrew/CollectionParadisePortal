const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');

const TABLES = { SEARCHTABLE: 'bookdatadev' };

async function getSearch(path, queryHandler) {
  const routePath = require.resolve('../routes/simple-search');
  delete require.cache[routePath];
  const createSimpleSearchRouter = require(routePath);
  const calls = [];
  const pool = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      return queryHandler(sql, params, calls.length - 1);
    },
  };

  const app = express();
  app.use('/api/simple-search', createSimpleSearchRouter(pool, TABLES));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const { port } = server.address();
    const response = await new Promise((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port, path }, res => {
        let raw = '';
        res.on('data', chunk => { raw += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
      }).on('error', reject);
    });
    return { ...response, calls };
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

const ROW = {
  item_barcode: '4156850533',
  catalog_title: 'Love match /',
  catalog_author: 'Fletcher, Clare,',
  item_status: 'ROMANCE',
  item_library_code: 'MAIN',
  item_collection: 'AF',
  copy_count: 3,
  library_count: 2,
  match_score: 12,
};

test('title and author search titles and authors separately, grouped per work', async () => {
  const { status, body, calls } = await getSearch(
    '/api/simple-search?title=Love%20Match&author=Clare%20Fletcher',
    () => ({ rows: [ROW] }),
  );

  assert.equal(status, 200);
  assert.equal(calls.length, 1);
  const { sql, params } = calls[0];

  // Title words must be whole words in the title; the surname must be in the author.
  assert.ok(params.includes('% love %'));
  assert.ok(params.includes('% match %'));
  assert.ok(params.includes('% fletcher %'));
  assert.ok(params.includes('% clare %'), 'first name is used as a score boost');
  assert.match(sql, /PARTITION BY title_key, author_key/);
  assert.match(sql, /ranked\.rn = 1/);
  assert.match(sql, /COUNT\(DISTINCT item_library_code\)/);

  assert.equal(body.matchQuality, 'title_author');
  assert.equal(body.results[0].match_quality, 'title_author');
  assert.equal(body.results[0].copy_count, 3);
  assert.deepEqual(body.parsed.tokens, ['love', 'match']);
  assert.equal(body.parsed.surname, 'fletcher');
});

test('catalogue-order author uses the part before the comma as surname', async () => {
  const { body } = await getSearch(
    '/api/simple-search?title=Love%20Match&author=Fletcher%2C%20Clare',
    () => ({ rows: [ROW] }),
  );
  assert.equal(body.parsed.surname, 'fletcher');
});

test('falls back through title_author, title and partial tiers', async () => {
  const { status, body, calls } = await getSearch(
    '/api/simple-search?title=Love%20Match&author=Clare%20Fletcher',
    (_sql, _params, index) => ({ rows: index === 2 ? [ROW] : [] }),
  );

  assert.equal(status, 200);
  assert.equal(calls.length, 3);
  assert.ok(calls[0].params.includes('% fletcher %'));
  assert.ok(calls[1].params.includes('% love %'));
  assert.ok(calls[2].params.includes('%love%'), 'partial tier uses substring matches');
  assert.equal(body.matchQuality, 'partial');
});

test('without an author the title_author tier is skipped', async () => {
  const { calls, body } = await getSearch(
    '/api/simple-search?title=Never',
    () => ({ rows: [ROW] }),
  );
  assert.equal(calls.length, 1);
  assert.equal(body.matchQuality, 'title');
});

test('legacy query "Title - Author" is still supported', async () => {
  const { status, body } = await getSearch(
    '/api/simple-search?query=Love%20Match%20-%20Clare%20Fletcher',
    () => ({ rows: [ROW] }),
  );
  assert.equal(status, 200);
  assert.equal(body.parsed.title, 'Love Match');
  assert.equal(body.parsed.author, 'Clare Fletcher');
  assert.ok(Array.isArray(body.results));
  assert.equal(body.results[0].item_barcode, '4156850533');
});

test('limit defaults to 8 and is clamped to 20', async () => {
  const lastParam = calls => calls[0].params[calls[0].params.length - 1];

  const defaulted = await getSearch('/api/simple-search?title=Never', () => ({ rows: [ROW] }));
  assert.equal(lastParam(defaulted.calls), 8);

  const clamped = await getSearch('/api/simple-search?title=Never&limit=500', () => ({ rows: [ROW] }));
  assert.equal(lastParam(clamped.calls), 20);
});

test('library and collection filters are applied', async () => {
  const { calls } = await getSearch(
    '/api/simple-search?title=Never&libraryCode=MAIN,BRANCH&collectionCode=AF',
    () => ({ rows: [ROW] }),
  );
  assert.match(calls[0].sql, /item_library_code IN \(\$1, \$2\)/);
  assert.deepEqual(calls[0].params.slice(0, 3), ['MAIN', 'BRANCH', '%AF%']);
});

test('returns 404 when no tier matches and 400 without a title', async () => {
  const missing = await getSearch('/api/simple-search?title=Nothing%20Here', () => ({ rows: [] }));
  assert.equal(missing.status, 404);

  const noTitle = await getSearch('/api/simple-search?author=Clare%20Fletcher', () => ({ rows: [] }));
  assert.equal(noTitle.status, 400);
  assert.equal(noTitle.calls.length, 0);
});

test('falls back to plain ILIKE when unaccent is unavailable', async () => {
  const { status, calls } = await getSearch(
    '/api/simple-search?title=Never',
    (sql) => {
      if (sql.includes('unaccent(')) {
        const err = new Error('function unaccent(text) does not exist');
        err.code = '42883';
        throw err;
      }
      return { rows: [ROW] };
    },
  );
  assert.equal(status, 200);
  assert.equal(calls.length, 2);
  assert.ok(!calls[1].sql.includes('unaccent('));
});

test('filler words such as a leading "The" are not required title matches', async () => {
  const { body, calls } = await getSearch(
    '/api/simple-search?title=The%20Halfway%20House&author=Helen%20Fitzgerald',
    () => ({ rows: [ROW] }),
  );
  assert.deepEqual(body.parsed.tokens, ['halfway', 'house']);
  assert.ok(!calls[0].params.includes('% the %'));
  // The full title is still used for the exact-match score.
  assert.ok(calls[0].params.includes('the halfway house'));
});

test('a title made only of filler words still searches', async () => {
  const { body } = await getSearch('/api/simple-search?title=It', () => ({ rows: [ROW] }));
  assert.deepEqual(body.parsed.tokens, ['it']);
});
