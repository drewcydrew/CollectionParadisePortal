const HEALTH_REASON_ORDER = ['doa', 'dead', 'grubby', 'age'];
const MAX_HEALTH_REASONS = 4;

// Returns { provided: false } when the field is absent (stored value stays unchanged),
// { provided: true, value: null } to clear, { provided: true, value: '<json array>' } to store,
// or { error } when the input is not an array.
function normalizeHealthReasons(value, fieldPath = 'health_reasons') {
  if (value === undefined || value === null) {
    return { provided: false };
  }
  if (!Array.isArray(value)) {
    return { error: `${fieldPath} must be an array of strings` };
  }

  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const reason = item.trim().toLowerCase();
    if (HEALTH_REASON_ORDER.includes(reason)) {
      seen.add(reason);
    }
  }

  const ordered = HEALTH_REASON_ORDER.filter(reason => seen.has(reason)).slice(0, MAX_HEALTH_REASONS);
  return {
    provided: true,
    value: ordered.length > 0 ? JSON.stringify(ordered) : null
  };
}

// Converts the stored JSON text back to an array, or null when empty or unreadable.
function parseHealthReasons(stored) {
  if (!stored) return null;
  try {
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

// Builds a single UPDATE for books whose health_reasons were provided.
// rows: [{ crop_id, item_barcode, value }] where value is the normalized JSON text or null.
// Returns null when there is nothing to update.
function buildHealthReasonsUpdate(rows) {
  if (rows.length === 0) return null;

  const params = [];
  const tuples = rows.map((row, i) => {
    params.push(row.crop_id, row.item_barcode, row.value);
    const base = i * 3;
    return `($${base + 1}::text, $${base + 2}::text, $${base + 3}::text)`;
  });

  return {
    text: `UPDATE cropdata AS c
           SET health_reasons = v.health_reasons
           FROM (VALUES ${tuples.join(', ')}) AS v(crop_id, item_barcode, health_reasons)
           WHERE c.crop_id = v.crop_id AND c.item_barcode = v.item_barcode`,
    params
  };
}

module.exports = {
  normalizeHealthReasons,
  parseHealthReasons,
  buildHealthReasonsUpdate
};
