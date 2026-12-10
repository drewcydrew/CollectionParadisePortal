const assert = require('node:assert/strict');
const test = require('node:test');

const { normalizeShelfOcrPayload } = require('../routes/shelf-ocr');

test('structured books are normalized and legacy titles derived', () => {
  const result = normalizeShelfOcrPayload({
    rawText: 'LOVE MATCH CLARE FLETCHER',
    confidence: 0.8,
    books: [
      { title: '  Love Match ', author: 'Clare Fletcher', confidence: 0.9 },
      { title: 'Never', author: null, confidence: 1.4 },
      { title: '', author: 'Nobody', confidence: 0.5 },
      { title: 'The Hunt', author: 'Unknown Author', confidence: 0.6 },
    ],
    moodSummary: 'Thrillers and romance.',
    conversationStarters: ['Favourite?'],
  });

  assert.deepEqual(result.books, [
    { title: 'Love Match', author: 'Clare Fletcher', confidence: 0.9 },
    { title: 'Never', author: null, confidence: 1 },
    { title: 'The Hunt', author: null, confidence: 0.6 },
  ]);
  assert.deepEqual(result.titles, ['Love Match - Clare Fletcher', 'Never', 'The Hunt']);
  assert.equal(result.confidence, 0.8);
  assert.equal(result.moodSummary, 'Thrillers and romance.');
  assert.deepEqual(result.conversationStarters, ['Favourite?']);
});

test('legacy titles-only payload is split into books', () => {
  const result = normalizeShelfOcrPayload({
    confidence: 0.7,
    titles: ['Love Match - Clare Fletcher', 'Bone Lands', 'Spider-Man - Stan Lee'],
  });

  assert.deepEqual(result.books, [
    { title: 'Love Match', author: 'Clare Fletcher', confidence: 0.7 },
    { title: 'Bone Lands', author: null, confidence: 0.7 },
    { title: 'Spider-Man', author: 'Stan Lee', confidence: 0.7 },
  ]);
});

test('missing or invalid payload yields empty results', () => {
  const result = normalizeShelfOcrPayload(null);
  assert.deepEqual(result.books, []);
  assert.deepEqual(result.titles, []);
  assert.equal(result.confidence, 0);
  assert.equal(result.rawText, '');
});
