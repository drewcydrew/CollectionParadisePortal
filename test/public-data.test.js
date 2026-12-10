const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizePublicData,
  parsePublicData,
  buildPublicDataUpdate,
  buildPublicDataFillUpdate
} = require('../lib/public-data');

const ROWS = [
  { crop_id: 'c1', item_barcode: 'b1', value: '{"summary":"Popular title"}' },
  { crop_id: 'c1', item_barcode: 'b2', value: '{"summary":""}' }
];

test('normalizePublicData leaves the stored value alone when omitted or null', () => {
  assert.deepEqual(normalizePublicData(undefined), { provided: false });
  assert.deepEqual(normalizePublicData(null), { provided: false });
});

test('normalizePublicData serializes objects for the jsonb write', () => {
  const value = { summary: 'Popular title' };
  assert.deepEqual(normalizePublicData(value), { provided: true, value: JSON.stringify(value) });
});

test('parsePublicData passes pg-decoded jsonb values through without re-parsing', () => {
  assert.deepEqual(parsePublicData({ summary: 'x' }), { summary: 'x' });
  assert.equal(parsePublicData(null), null);
  assert.equal(parsePublicData(undefined), null);
});

test('buildPublicDataUpdate returns null when there is nothing to write', () => {
  assert.equal(buildPublicDataUpdate([]), null);
  assert.equal(buildPublicDataFillUpdate([]), null);
});

test('buildPublicDataUpdate builds one parameterised UPDATE for many rows', () => {
  const update = buildPublicDataUpdate(ROWS);
  assert.deepEqual(update.params, ['c1', 'b1', ROWS[0].value, 'c1', 'b2', ROWS[1].value]);
  assert.match(update.text, /UPDATE cropdata/);
  assert.match(update.text, /SET public_data = v\.public_data/);
  assert.match(update.text, /\$3::text::jsonb/);
  assert.doesNotMatch(update.text, /IS NULL/);
});

test('buildPublicDataFillUpdate only writes where the stored value is empty', () => {
  const update = buildPublicDataFillUpdate(ROWS);
  assert.deepEqual(update.params, ['c1', 'b1', ROWS[0].value, 'c1', 'b2', ROWS[1].value]);
  assert.match(update.text, /AND c\.public_data IS NULL/);
});
