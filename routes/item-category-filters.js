// BISAC and DEI filters for queries that alias the item table as `bd`.
// Matching follows the Cultivate endpoints (resultsaggregated, allstatistics):
// one value is a partial, case-insensitive match; several values are exact matches.

function parseCategoryList(value) {
  if (value === undefined) return [];
  if (typeof value !== 'string') return null;
  return value.split(',').map((code) => code.trim()).filter(Boolean);
}

/**
 * Adds BISAC and DEI conditions for `{ bisac, dei }` query values, pushing their values onto `params`.
 * Returns `{ conditions }`, or `{ error }` when a value is not a comma-separated string.
 */
function buildCategoryFilters({ bisac, dei } = {}, params) {
  const bisacValues = parseCategoryList(bisac);
  const deiValues = parseCategoryList(dei);
  if (bisacValues === null || deiValues === null) {
    return { error: { error: 'bisac and dei must be comma-separated strings' } };
  }

  const conditions = [];
  const placeholders = (values) => {
    const start = params.length + 1;
    params.push(...values);
    return values.map((_, index) => `$${start + index}`).join(', ');
  };

  if (bisacValues.length === 1) {
    params.push(`%${bisacValues[0]}%`);
    conditions.push(`bd.bisac ILIKE $${params.length}`);
  } else if (bisacValues.length > 1) {
    conditions.push(`bd.bisac IN (${placeholders(bisacValues)})`);
  }

  if (deiValues.length === 1) {
    params.push(`%${deiValues[0]}%`);
    conditions.push(`EXISTS (SELECT 1 FROM dei_books db_filter WHERE db_filter.barcode = bd.item_barcode AND db_filter.dei_category ILIKE $${params.length})`);
  } else if (deiValues.length > 1) {
    conditions.push(`EXISTS (SELECT 1 FROM dei_books db_filter WHERE db_filter.barcode = bd.item_barcode AND db_filter.dei_category IN (${placeholders(deiValues)}))`);
  }

  return { conditions };
}

module.exports = { buildCategoryFilters };
