const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeHealthReasons,
  parseHealthReasons,
  buildHealthReasonsUpdate
} = require('../lib/health-reasons');

test('normalizeHealthReasons leaves the stored value alone when omitted or null', () => {
  assert.deepEqual(normalizeHealthReasons(undefined), { provided: false });
  assert.deepEqual(normalizeHealthReasons(null), { provided: false });
});

test('normalizeHealthReasons clears the stored value for an empty array', () => {
  assert.deepEqual(normalizeHealthReasons([]), { provided: true, value: null });
});

test('normalizeHealthReasons rejects non-array input', () => {
  assert.ok(normalizeHealthReasons('dead').error);
});

test('normalizeHealthReasons drops unknown values, dedupes, lowercases and orders', () => {
  const result = normalizeHealthReasons(['Age', 'bogus', 'DOA', 'age', 'grubby']);
  assert.deepEqual(result, { provided: true, value: '["doa","grubby","age"]' });
});

test('normalizeHealthReasons caps the stored list at 4 in canonical order', () => {
  const result = normalizeHealthReasons(['age', 'grubby', 'dead', 'doa']);
  assert.equal(result.value, '["doa","dead","grubby","age"]');
});

test('normalizeHealthReasons treats all-unknown input as a clear', () => {
  assert.deepEqual(normalizeHealthReasons(['nope']), { provided: true, value: null });
});

test('parseHealthReasons returns an array or null', () => {
  assert.equal(parseHealthReasons(null), null);
  assert.equal(parseHealthReasons('not json'), null);
  assert.equal(parseHealthReasons('[]'), null);
  assert.deepEqual(parseHealthReasons('["dead","age"]'), ['dead', 'age']);
});

test('buildHealthReasonsUpdate returns null when there is nothing to write', () => {
  assert.equal(buildHealthReasonsUpdate([]), null);
});

test('buildHealthReasonsUpdate builds one parameterised UPDATE for many rows', () => {
  const update = buildHealthReasonsUpdate([
    { crop_id: 'c1', item_barcode: 'b1', value: '["dead"]' },
    { crop_id: 'c1', item_barcode: 'b2', value: null }
  ]);
  assert.deepEqual(update.params, ['c1', 'b1', '["dead"]', 'c1', 'b2', null]);
  assert.match(update.text, /UPDATE cropdata/);
});
