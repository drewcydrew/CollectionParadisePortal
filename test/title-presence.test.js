const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeTitlePresence,
  parseTitlePresence,
  buildTitlePresenceUpdate
} = require('../lib/title-presence');

test('normalizeTitlePresence leaves the stored value alone when omitted or null', () => {
  assert.deepEqual(normalizeTitlePresence(undefined), { provided: false });
  assert.deepEqual(normalizeTitlePresence(null), { provided: false });
});

test('normalizeTitlePresence serializes objects for the jsonb write', () => {
  const value = { status: 'present', source: 'shelf' };
  assert.deepEqual(normalizeTitlePresence(value), { provided: true, value: JSON.stringify(value) });
});

test('parseTitlePresence passes pg-decoded jsonb values through without re-parsing', () => {
  assert.deepEqual(parseTitlePresence({ status: 'present' }), { status: 'present' });
  assert.deepEqual(parseTitlePresence(['a']), ['a']);
  assert.equal(parseTitlePresence('present'), 'present');
  assert.equal(parseTitlePresence(null), null);
  assert.equal(parseTitlePresence(undefined), null);
});

test('buildTitlePresenceUpdate returns null when there is nothing to write', () => {
  assert.equal(buildTitlePresenceUpdate([]), null);
});

test('buildTitlePresenceUpdate builds one parameterised UPDATE for many rows', () => {
  const update = buildTitlePresenceUpdate([
    { crop_id: 'c1', item_barcode: 'b1', value: '{"status":"present"}' },
    { crop_id: 'c1', item_barcode: 'b2', value: '{"status":"absent"}' }
  ]);
  assert.deepEqual(update.params, [
    'c1', 'b1', '{"status":"present"}',
    'c1', 'b2', '{"status":"absent"}'
  ]);
  assert.match(update.text, /UPDATE cropdata/);
  assert.match(update.text, /SET title_presence = v\.title_presence/);
  assert.match(update.text, /\$3::text::jsonb/);
});
