// Returns { provided: false } when the field is absent or null (stored value stays unchanged),
// { provided: true, value: '<json>' } to store, or { error } when the value cannot be serialized.
function normalizeTitlePresence(value, fieldPath = 'title_presence') {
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
function parseTitlePresence(stored) {
  return stored === undefined ? null : stored;
}

// Builds a single UPDATE for books whose title_presence was provided.
// rows: [{ crop_id, item_barcode, value }] where value is the serialized JSON text.
// Returns null when there is nothing to update.
function buildTitlePresenceUpdate(rows) {
  if (rows.length === 0) return null;

  const params = [];
  const tuples = rows.map((row, i) => {
    params.push(row.crop_id, row.item_barcode, row.value);
    const base = i * 3;
    return `($${base + 1}::text, $${base + 2}::text, $${base + 3}::text::jsonb)`;
  });

  return {
    text: `UPDATE cropdata AS c
           SET title_presence = v.title_presence
           FROM (VALUES ${tuples.join(', ')}) AS v(crop_id, item_barcode, title_presence)
           WHERE c.crop_id = v.crop_id AND c.item_barcode = v.item_barcode`,
    params
  };
}

module.exports = {
  normalizeTitlePresence,
  parseTitlePresence,
  buildTitlePresenceUpdate
};
