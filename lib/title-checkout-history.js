// Returns { provided: false } when the field is absent or null (stored value stays unchanged),
// { provided: true, value: '<json>' } to store, or { error } when the value cannot be serialized.
function normalizeTitleCheckoutHistory(value, fieldPath = 'title_checkout_history') {
  if (value === undefined || value === null) {
    return { provided: false };
  }
  try {
    return { provided: true, value: JSON.stringify(value) };
  } catch {
    return { error: `${fieldPath} could not be serialized to JSON` };
  }
}

// The pg driver decodes jsonb columns already, so the stored value is returned as-is.
function parseTitleCheckoutHistory(stored) {
  return stored === undefined ? null : stored;
}

// Builds the bulk UPDATE SQL for a set of rows.
// rows: [{ crop_id, item_barcode, value }] where value is the serialized JSON text.
// Returns null when there is nothing to update.
function buildUpdate(rows, extraWhere) {
  if (rows.length === 0) return null;

  const params = [];
  const tuples = rows.map((row, i) => {
    params.push(row.crop_id, row.item_barcode, row.value);
    const base = i * 3;
    return `($${base + 1}::text, $${base + 2}::text, $${base + 3}::text::jsonb)`;
  });

  return {
    text: `UPDATE cropdata AS c
           SET title_checkout_history = v.title_checkout_history
           FROM (VALUES ${tuples.join(', ')}) AS v(crop_id, item_barcode, title_checkout_history)
           WHERE c.crop_id = v.crop_id AND c.item_barcode = v.item_barcode${extraWhere}`,
    params
  };
}

// Writes the value for books that won the last_edited check.
function buildTitleCheckoutHistoryUpdate(rows) {
  return buildUpdate(rows, '');
}

// Writes the value only where the stored value is still empty (used for books skipped by last_edited).
function buildTitleCheckoutHistoryFillUpdate(rows) {
  return buildUpdate(rows, ' AND c.title_checkout_history IS NULL');
}

module.exports = {
  normalizeTitleCheckoutHistory,
  parseTitleCheckoutHistory,
  buildTitleCheckoutHistoryUpdate,
  buildTitleCheckoutHistoryFillUpdate
};
