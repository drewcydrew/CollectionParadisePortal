const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeTitleCheckoutHistory,
  parseTitleCheckoutHistory,
  buildTitleCheckoutHistoryUpdate,
  buildTitleCheckoutHistoryFillUpdate
} = require('../lib/title-checkout-history');

const ROWS = [
  { crop_id: 'c1', item_barcode: 'b1', value: '{"checkoutHistory":[{"location":"Jasmine Library","count":3}]}' },
  { crop_id: 'c1', item_barcode: 'b2', value: '{"checkoutHistory":[]}' }
];

test('normalizeTitleCheckoutHistory leaves the stored value alone when omitted or null', () => {
  assert.deepEqual(normalizeTitleCheckoutHistory(undefined), { provided: false });
  assert.deepEqual(normalizeTitleCheckoutHistory(null), { provided: false });
});

test('normalizeTitleCheckoutHistory serializes objects for the jsonb write', () => {
  const value = { checkoutHistory: [{ location: 'Tulip Library', count: 1 }] };
  assert.deepEqual(normalizeTitleCheckoutHistory(value), { provided: true, value: JSON.stringify(value) });
});

test('parseTitleCheckoutHistory passes pg-decoded jsonb values through without re-parsing', () => {
  assert.deepEqual(parseTitleCheckoutHistory({ checkoutHistory: [] }), { checkoutHistory: [] });
  assert.equal(parseTitleCheckoutHistory(null), null);
  assert.equal(parseTitleCheckoutHistory(undefined), null);
});

test('buildTitleCheckoutHistoryUpdate returns null when there is nothing to write', () => {
  assert.equal(buildTitleCheckoutHistoryUpdate([]), null);
  assert.equal(buildTitleCheckoutHistoryFillUpdate([]), null);
});

test('buildTitleCheckoutHistoryUpdate builds one parameterised UPDATE for many rows', () => {
  const update = buildTitleCheckoutHistoryUpdate(ROWS);
  assert.deepEqual(update.params, ['c1', 'b1', ROWS[0].value, 'c1', 'b2', ROWS[1].value]);
  assert.match(update.text, /UPDATE cropdata/);
  assert.match(update.text, /SET title_checkout_history = v\.title_checkout_history/);
  assert.match(update.text, /\$3::text::jsonb/);
  assert.doesNotMatch(update.text, /IS NULL/);
});

test('buildTitleCheckoutHistoryFillUpdate only writes where the stored value is empty', () => {
  const update = buildTitleCheckoutHistoryFillUpdate(ROWS);
  assert.deepEqual(update.params, ['c1', 'b1', ROWS[0].value, 'c1', 'b2', ROWS[1].value]);
  assert.match(update.text, /AND c\.title_checkout_history IS NULL/);
});
