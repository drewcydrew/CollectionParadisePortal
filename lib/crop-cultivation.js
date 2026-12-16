// Helpers for the opaque crop "cultivation" criteria stored on crops.cultivation (JSONB).
// Unrelated to the saved_cultivations table.

const MAX_CULTIVATION_BYTES = 16 * 1024;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// undefined/null => not provided (callers leave the stored value untouched).
// Otherwise returns { provided: true, value: <JSON string> } or { error }.
function normalizeCultivationInput(value, fieldPath) {
  if (value === undefined || value === null) {
    return { provided: false, value: undefined };
  }

  if (!isPlainObject(value)) {
    return { error: `${fieldPath} must be a JSON object` };
  }
  if (value.kind === 'target') {
    if (!isPlainObject(value.targetQuery)) {
      return { error: `${fieldPath}.targetQuery must be an object` };
    }
  } else if (value.kind === 'weeding-any') {
    // Deliberately has no "query": app versions that don't know this kind would otherwise
    // refresh the crop by requiring every filter, and remove most of its books.
    if (!isPlainObject(value.anyQuery)) {
      return { error: `${fieldPath}.anyQuery must be an object` };
    }
  } else if (!isPlainObject(value.query)) {
    return { error: `${fieldPath}.query must be an object` };
  }

  let serialized;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return { error: `${fieldPath} could not be serialized to JSON` };
  }
  if (Buffer.byteLength(serialized, 'utf8') > MAX_CULTIVATION_BYTES) {
    return { error: `${fieldPath} exceeds maximum size of ${MAX_CULTIVATION_BYTES} bytes` };
  }

  return { provided: true, value: serialized };
}

// pg returns JSONB as an object but expects a string/JSON-serializable param on write.
function serializeStoredCultivation(stored) {
  if (stored === undefined || stored === null) return null;
  return typeof stored === 'string' ? stored : JSON.stringify(stored);
}

// Incoming cultivation is only written when the crop is new, or its edited_date is
// newer than or equal to the stored one. Without an incoming edited_date it is not written.
function shouldWriteCultivation(existingRow, incomingEditedDate) {
  if (!existingRow) return true;
  if (!existingRow.edited_date) return true;
  if (!incomingEditedDate) return false;
  return new Date(incomingEditedDate).getTime() >= new Date(existingRow.edited_date).getTime();
}

// Value (JSON string or null) to persist for crops.cultivation.
function resolveCultivationToStore(normalized, existingRow, incomingEditedDate) {
  if (normalized.provided && shouldWriteCultivation(existingRow, incomingEditedDate)) {
    return normalized.value;
  }
  return serializeStoredCultivation(existingRow ? existingRow.cultivation : null);
}

module.exports = {
  MAX_CULTIVATION_BYTES,
  normalizeCultivationInput,
  serializeStoredCultivation,
  shouldWriteCultivation,
  resolveCultivationToStore
};
