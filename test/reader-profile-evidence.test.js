const assert = require('node:assert/strict');
const test = require('node:test');

const { buildReaderProfileEvidence, summariseEvidence } = require('../lib/reader-profile-evidence');
const { ENDPOINTS } = require('../routes/agent-gateway');

const TABLES = { SEARCHTABLE: 'bookdatadev' };

function createPool(calls = []) {
  return {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('COUNT(*) FILTER (WHERE COALESCE')) {
        return { rows: [{ copies: 100, titles: 60, checkouts: 1000, low_circulation_copies: 20, on_loan_copies: 10 }] };
      }
      if (sql.includes('author_key')) {
        return { rows: [{ author_key: 'lee, b', recent_checkouts: 11 }] };
      }
      if (sql.includes('JOIN transaction_history') && sql.includes('recent_checkouts')) {
        return {
          rows: [
            { title: 'Hot Book', author: 'Ng, A', recent_checkouts: 30, total_checkouts: 40, copies: 3 },
            { title: 'Old Book', author: 'Lee, B', recent_checkouts: 2, total_checkouts: 200, copies: 3 }
          ]
        };
      }
      if (sql.includes('JOIN transaction_history')) {
        return { rows: [{ month: '2026-01', checkouts: 10 }] };
      }
      if (sql.includes('MAX(b.catalog_title) AS title')) {
        return { rows: [{ title: 'Old Book', author: 'Lee, B', total_checkouts: 200, copies: 3 }] };
      }
      if (sql.includes('MAX(b.catalog_author) AS value')) {
        return { rows: [{ value: 'Lee, B', titles: 2, copies: 6, checkouts: 300 }] };
      }
      if (sql.includes('b.bisac')) {
        return {
          rows: [
            { value: 'Cooking', titles: 5, copies: 10, checkouts: 500 },
            { value: 'History', titles: 20, copies: 60, checkouts: 200 },
            { value: 'Tiny', titles: 1, copies: 1, checkouts: 100 }
          ]
        };
      }
      if (sql.includes('dei_books')) throw new Error('relation "dei_books" does not exist');
      return { rows: [] };
    }
  };
}

test('evidence bundle computes shares, demand/supply gaps and tolerates optional failures', async () => {
  const calls = [];
  const evidence = await buildReaderProfileEvidence(createPool(calls), TABLES, {
    collectionCodes: ['FIC'], libraryCodes: ['main'], topTitleCount: 50, topAuthorCount: 12, recentMonths: 12
  });

  assert.equal(evidence.totals.copies, 100);
  assert.equal(evidence.totals.lowCirculationCopyPercent, 20);
  assert.equal(evidence.scope.recentMonths, 12);
  assert.equal(evidence.scope.topTitleCount, 50);
  assert.equal(evidence.scope.topAuthorCount, 12);
  assert.equal(evidence.topByLifetime.length, 1);

  assert.equal(evidence.topRecent[0].recentRank, 1);
  assert.equal(evidence.topRecent[0].lifetimeRank, null);
  assert.equal(evidence.topRecent[1].lifetimeRank, 1);
  assert.equal(evidence.risingTitles[0].title, 'Hot Book');
  assert.equal(evidence.risingTitles.length, 1);

  const cooking = evidence.distributions.bisac.find(entry => entry.value === 'Cooking');
  assert.equal(cooking.checkoutShare, 50);
  assert.equal(cooking.copyShare, 10);
  assert.equal(cooking.demandSupplyRatio, 5);

  assert.deepEqual(evidence.demandVsSupply.underSupplied.map(entry => entry.value), ['Cooking']);
  assert.deepEqual(evidence.demandVsSupply.overSupplied.map(entry => entry.value), ['History']);
  assert.ok(evidence.warnings.some(warning => /deiCategory/.test(warning)));
  assert.equal(evidence.topAuthors[0].author, 'Lee, B');
  assert.equal(evidence.topAuthors[0].recentCheckouts, 11);
  assert.equal(calls.find(call => call.sql.includes('MAX(b.catalog_author) AS value')).params.at(-1), 12);
  assert.equal(calls.find(call => call.sql.includes('author_key')).params.at(-1), 12);
  assert.deepEqual(evidence.monthlyTrend, [{ month: '2026-01', checkouts: 10 }]);

  assert.deepEqual(calls[0].params[0], ['fic']);
  assert.deepEqual(calls[0].params[1], ['main']);
  assert.deepEqual(summariseEvidence(evidence).distributionsUsed.includes('bisac'), true);
  assert.equal(summariseEvidence(evidence).authorsAnalysed, 1);
});

test('zero title and author counts omit both evidence lists', async () => {
  const calls = [];
  const evidence = await buildReaderProfileEvidence(createPool(calls), TABLES, {
    collectionCodes: ['FIC'], topTitleCount: 0, topAuthorCount: 0, recentMonths: 6
  });

  assert.equal(evidence.scope.topTitleCount, 0);
  assert.equal(evidence.scope.topAuthorCount, 0);
  assert.deepEqual(evidence.topByLifetime, []);
  assert.deepEqual(evidence.topRecent, []);
  assert.deepEqual(evidence.topAuthors, []);
  assert.equal(calls.some(call => call.sql.includes('MAX(b.catalog_title) AS title')), false);
  assert.equal(calls.some(call => call.sql.includes('MAX(b.catalog_author) AS value')), false);
});

test('evidence builder requires a collection code', async () => {
  await assert.rejects(() => buildReaderProfileEvidence(createPool(), TABLES, {}), /collectionCodes is required/);
});

test('reader profile evidence is published as an MCP tool', () => {
  const config = ENDPOINTS['/api/reader-profile-evidence'];
  assert.equal(config.mcp.toolName, 'get_reader_profile_evidence');
  assert.equal(config.params.collectionCode.required, true);
  assert.equal(config.params.topTitleCount.min, 0);
  assert.equal(config.params.topAuthorCount.min, 0);
  assert.equal(config.params.topAuthorCount.max, 50);
  assert.ok(ENDPOINTS['/api/chartdata-detailed'].params.charts.enumList.includes('top_authors'));
  assert.ok(ENDPOINTS['/api/chartdata-detailed'].params.charts.enumList.includes('top_titles'));
  assert.match(ENDPOINTS['/api/chartdata-detailed'].params.excludedLibraries.description, /available copy/i);
  assert.match(ENDPOINTS['/api/chartdata-detailed'].params.excludedPreviousLibraries.description, /Charge Item Part B/i);
});
