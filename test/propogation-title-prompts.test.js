const assert = require('node:assert/strict');
const http = require('node:http');
const Module = require('node:module');
const test = require('node:test');
const express = require('express');

const TABLES = { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' };
const modelCalls = [];
const readerProfile = {
  summary: 'Readers enjoy history.',
  libraryCodes: ['MAIN'],
  collectionCodes: ['FIC'],
  subtopics: [{ name: 'History', percent: 100, description: 'Historical titles' }],
  readerCharacteristics: [],
  circulationInsights: [],
  collectionGaps: []
};

class FakeOpenAI {
  constructor() {
    this.responses = {
      create: async request => {
        modelCalls.push(request);
        const promptText = request.input?.[0]?.content?.[0]?.text || '';
        return {
          output_text: promptText.includes('Custom recommendation prompt')
            ? JSON.stringify({ titles: [{ title: 'New Book', author: 'Smith, Jane', category: 'recent' }] })
            : JSON.stringify(readerProfile)
        };
      }
    };
  }
}

function loadRouteWithMockOpenAI() {
  const routePath = require.resolve('../routes/propogation-title');
  delete require.cache[routePath];
  const originalLoad = Module._load;
  Module._load = function(request, parent, isMain) {
    if (request === 'openai') return FakeOpenAI;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return require(routePath);
  } finally {
    Module._load = originalLoad;
  }
}

function createPool() {
  return {
    async query(sql) {
      if (sql.includes('COUNT(*) FILTER (WHERE COALESCE')) {
        return {
          rows: [{ copies: 4, titles: 1, checkouts: 42, low_circulation_copies: 0, on_loan_copies: 0 }]
        };
      }
      if (sql.includes('SELECT MAX(b.catalog_title)')) {
        return {
          rows: [{ title: 'Popular Book', author: 'Smith, Jane', total_checkouts: 42, copies: 4 }]
        };
      }
      return { rows: [] };
    }
  };
}

async function requestRoute({ router, method = 'GET', path, body }) {
  const app = express();
  app.use(express.json());
  app.use('/api/propogation-title', router);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const payload = body === undefined ? null : JSON.stringify(body);
    return await new Promise((resolve, reject) => {
      const request = http.request({
        hostname: '127.0.0.1',
        port: server.address().port,
        path: `/api/propogation-title${path}`,
        method,
        headers: payload ? {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        } : undefined
      }, response => {
        let responseBody = '';
        response.setEncoding('utf8');
        response.on('data', chunk => { responseBody += chunk; });
        response.on('end', () => resolve({
          status: response.statusCode,
          body: JSON.parse(responseBody)
        }));
      });
      request.on('error', reject);
      request.end(payload || undefined);
    });
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
}

test('prompt defaults endpoint returns both current prompts', async () => {
  modelCalls.length = 0;
  const createRoute = loadRouteWithMockOpenAI();
  const response = await requestRoute({
    router: createRoute(createPool(), TABLES),
    path: '/prompts'
  });

  assert.equal(response.status, 200);
  assert.match(response.body.profilePrompt, /expert collection development librarian/);
  assert.match(response.body.profilePrompt, /"readerCharacteristics": string\[\]/);
  assert.match(response.body.recommendationPrompt, /search the web for titles/);
  assert.match(response.body.recommendationPrompt, /Do not repeat a title/);
  assert.equal(modelCalls.length, 0);
});

test('profile requests use custom prompts and retain the route default when omitted', async () => {
  modelCalls.length = 0;
  const createRoute = loadRouteWithMockOpenAI();
  const router = createRoute(createPool(), TABLES);
  const originalApiKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-key';
  try {
    const custom = await requestRoute({
      router,
      method: 'POST',
      path: '/',
      body: {
        action: 'profile',
        collectionCode: ['FIC'],
        libraryCode: ['MAIN'],
        topTitleCount: 0,
        topAuthorCount: 8,
        recentMonths: 12,
        profileModel: 'gpt-4.1',
        profilePrompt: 'Custom profile prompt.'
      }
    });
    const customPrompt = modelCalls[0].input[0].content[0].text;
    const evidencePayload = JSON.parse(modelCalls[0].input[0].content[1].text.replace(/^DATA:\n/, ''));

    const defaults = await requestRoute({
      router,
      method: 'GET',
      path: '/prompts'
    });
    const omitted = await requestRoute({
      router,
      method: 'POST',
      path: '/',
      body: { action: 'profile', collectionCode: ['FIC'], profileModel: 'gpt-4.1' }
    });
    const defaultPrompt = modelCalls[1].input[0].content[0].text;

    assert.equal(custom.status, 200);
    assert.deepEqual(custom.body.readerProfile.libraryCodes, ['main']);
    assert.deepEqual(custom.body.readerProfile.collectionCodes, ['fic']);
    assert.equal(custom.body.topTitlesAnalysed, 0);
    assert.equal(custom.body.topAuthorsAnalysed, 0);
    assert.equal(customPrompt, 'Custom profile prompt.');
    assert.equal(evidencePayload.scope.topTitleCount, 0);
    assert.equal(evidencePayload.scope.topAuthorCount, 8);
    assert.equal(evidencePayload.scope.recentMonths, 12);
    assert.deepEqual(evidencePayload.topByLifetime, []);
    assert.match(defaults.body.profilePrompt, /Treat author popularity across multiple titles as corroborating evidence/);
    assert.equal(omitted.status, 200);
    assert.deepEqual(omitted.body.readerProfile.libraryCodes, []);
    assert.deepEqual(omitted.body.readerProfile.collectionCodes, ['fic']);
    assert.equal(defaultPrompt, defaults.body.profilePrompt);
  } finally {
    if (originalApiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalApiKey;
  }
});

test('recommendation request uses its independent custom prompt and rejects empty overrides', async () => {
  modelCalls.length = 0;
  const createRoute = loadRouteWithMockOpenAI();
  const router = createRoute(createPool(), TABLES);
  const originalApiKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-key';
  try {
    const custom = await requestRoute({
      router,
      method: 'POST',
      path: '/',
      body: {
        action: 'recommendations',
        collectionCode: ['WRONG-COLLECTION'],
        libraryCode: ['WRONG-LIBRARY'],
        recommendationModel: 'gpt-4.1',
        recommendationPrompt: 'Custom recommendation prompt.',
        topTitleCount: 0,
        readerProfile
      }
    });
    const customPrompt = modelCalls[0].input[0].content[0].text;
    const recommendationData = JSON.parse(modelCalls[0].input[0].content[1].text.replace(/^DATA:\n/, ''));
    const empty = await requestRoute({
      router,
      method: 'POST',
      path: '/',
      body: {
        action: 'recommendations',
        recommendationPrompt: '   ',
        readerProfile
      }
    });

    assert.equal(custom.status, 200);
    assert.equal(custom.body.collectionCode, 'fic');
    assert.equal(custom.body.libraryCode, 'main');
    assert.equal(customPrompt, 'Custom recommendation prompt.');
    assert.deepEqual(recommendationData.collectionCodes, ['fic']);
    assert.deepEqual(recommendationData.libraryCodes, ['main']);
    assert.equal(custom.body.topTitlesAnalysed, 0);
    assert.ok(recommendationData.topTitles.some(title =>
      title.title === 'Popular Book' && title.author === 'Smith, Jane'
    ));
    assert.equal(empty.status, 400);
    assert.match(empty.body.detail, /recommendationPrompt cannot be empty/);
    assert.equal(modelCalls.length, 1);

    const legacyProfile = await requestRoute({
      router,
      method: 'POST',
      path: '/',
      body: {
        action: 'recommendations',
        readerProfile: { ...readerProfile, collectionCodes: undefined }
      }
    });
    assert.equal(legacyProfile.status, 400);
    assert.match(legacyProfile.body.detail, /readerProfile.collectionCodes/);
    assert.equal(modelCalls.length, 1);
  } finally {
    if (originalApiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalApiKey;
  }
});
