let currentAuthorSort = {
  sortBy: 'total_charges',
  sortOrder: 'DESC',
  libraries: ['all'],
  collections: ['all'],
  checkoutYears: StandingOrders.DEFAULT_RECOMMENDATION_INPUTS.checkoutYears
};
let standingOrderQuantitySortOrder = null;

const MAX_DISPLAYED_AUTHORS = 100;
const QUANTITY_RULES_STORAGE_KEY = 'topAuthorsStandingOrderQuantityRules';
const STAGE_TWO_THRESHOLDS_STORAGE_KEY = 'topAuthorsStandingOrderStageTwoThresholds';
const STAGE_THREE_THRESHOLDS_STORAGE_KEY = 'topAuthorsStandingOrderStageThreeThresholds';
const MINIMUM_HELD_ITEMS_STORAGE_KEY = 'topAuthorsStandingOrderMinimumHeldItems';
const STANDING_ORDERS_THRESHOLDS_ENDPOINT = '/api/standing-orders-thresholds';
const QUANTITY_RULES_SAVE_DELAY_MS = 500;
const DEFAULT_QUANTITY_RULES = [
  { min: 2, copies: 1 },
  { min: 3, copies: 2 },
  { min: 6, copies: 3 },
  { min: 7, copies: 4 },
  { min: 8, copies: 5 }
];
const DEFAULT_STAGE_TWO_THRESHOLDS = {
  five_copy_last_year_total: 700,
  five_copy_last_year_per_item: 8,
  four_copy_last_year_total: 300,
  four_copy_three_year_per_item: 7
};
const DEFAULT_STAGE_THREE_THRESHOLDS = {
  four_copy_window_per_item: 7,
  five_copy_window_per_item: 8
};
const DEFAULT_STAGE_THREE_MINIMUM_HELD_ITEMS = 3;
let quantityRulesSaveTimer = null;
let quantityRulesSaveQueue = Promise.resolve();
let quantityRulesSaveVersion = 0;
let standingOrderEntries = [];
let hasStandingOrderList = false;
let currentAuthorsData = [];
let currentAuthorStats = { totalAuthors: 0 };
let topAuthorsDataLoaded = false;
let quantityRules = DEFAULT_QUANTITY_RULES.map(rule => ({ ...rule }));
let stageTwoThresholds = { ...DEFAULT_STAGE_TWO_THRESHOLDS };
let stageThreeThresholds = { ...DEFAULT_STAGE_THREE_THRESHOLDS };
let minimumHeldItems = DEFAULT_STAGE_THREE_MINIMUM_HELD_ITEMS;
let averageCheckoutBasis = StandingOrders.DEFAULT_RECOMMENDATION_INPUTS.averageCheckoutBasis;
let lastReportedFrameHeight = 0;
let normalizationAliasState = null;
let normalizationReviewOffset = 0;
let normalizationSnapshotCache = null;
let standingOrdersEvaluationEnabled = false;
let xlsxParserLoadPromise = null;

function sanitizeQuantityRules(rules) {
  if (!Array.isArray(rules)) return null;
  const cleaned = [];
  for (const rule of rules) {
    const min = Number(rule && rule.min);
    const copies = Number(rule && rule.copies);
    if (!Number.isFinite(min) || min < 0 || !Number.isInteger(copies) || copies < 1) return null;
    cleaned.push({ min, copies });
  }
  return cleaned.sort((a, b) => a.min - b.min || a.copies - b.copies);
}

function loadQuantityRules(storage) {
  try {
    const stored = storage && storage.getItem(QUANTITY_RULES_STORAGE_KEY);
    const rules = stored ? sanitizeQuantityRules(JSON.parse(stored)) : null;
    if (rules) return rules;
  } catch {
    // Fall back to defaults when stored rules are unreadable.
  }
  return DEFAULT_QUANTITY_RULES.map(rule => ({ ...rule }));
}

function saveQuantityRules(storage, rules) {
  try {
    storage.setItem(QUANTITY_RULES_STORAGE_KEY, JSON.stringify(rules));
  } catch (error) {
    console.error('Unable to save standing-order quantity rules:', error);
  }
}

function sanitizeStageTwoThresholds(thresholds) {
  if (!thresholds || typeof thresholds !== 'object' || Array.isArray(thresholds)) return null;
  const cleaned = {};
  for (const key of Object.keys(DEFAULT_STAGE_TWO_THRESHOLDS)) {
    const value = Number(thresholds[key]);
    if (!Number.isFinite(value) || value < 0) return null;
    cleaned[key] = value;
  }
  if (Object.keys(thresholds).some(key => !Object.prototype.hasOwnProperty.call(DEFAULT_STAGE_TWO_THRESHOLDS, key))) {
    return null;
  }
  return cleaned;
}

function loadStageTwoThresholds(storage) {
  try {
    const stored = storage && storage.getItem(STAGE_TWO_THRESHOLDS_STORAGE_KEY);
    const parsed = stored ? sanitizeStageTwoThresholds(JSON.parse(stored)) : null;
    if (parsed) return parsed;
  } catch {
    // Fall back to the shared defaults when browser storage is unreadable.
  }
  return { ...DEFAULT_STAGE_TWO_THRESHOLDS };
}

function saveStageTwoThresholds(storage, thresholds) {
  try {
    storage.setItem(STAGE_TWO_THRESHOLDS_STORAGE_KEY, JSON.stringify(thresholds));
  } catch (error) {
    console.error('Unable to save Stage 2 standing-order thresholds:', error);
  }
}

function sanitizeStageThreeThresholds(thresholds) {
  if (!thresholds || typeof thresholds !== 'object' || Array.isArray(thresholds) ||
      Object.keys(thresholds).length !== Object.keys(DEFAULT_STAGE_THREE_THRESHOLDS).length) return null;
  const cleaned = {};
  for (const key of Object.keys(DEFAULT_STAGE_THREE_THRESHOLDS)) {
    const value = Number(thresholds[key]);
    if (!Number.isFinite(value) || value < 0) return null;
    cleaned[key] = value;
  }
  if (Object.keys(thresholds).some(key => !Object.prototype.hasOwnProperty.call(DEFAULT_STAGE_THREE_THRESHOLDS, key)) ||
      cleaned.four_copy_window_per_item >= cleaned.five_copy_window_per_item) {
    return null;
  }
  return cleaned;
}

function loadStageThreeThresholds(storage) {
  try {
    const stored = storage && storage.getItem(STAGE_THREE_THRESHOLDS_STORAGE_KEY);
    const parsed = stored ? sanitizeStageThreeThresholds(JSON.parse(stored)) : null;
    if (parsed) return parsed;
  } catch {
    // Fall back to the shared defaults when browser storage is unreadable.
  }
  return { ...DEFAULT_STAGE_THREE_THRESHOLDS };
}

function saveStageThreeThresholds(storage, thresholds) {
  try {
    storage.setItem(STAGE_THREE_THRESHOLDS_STORAGE_KEY, JSON.stringify(thresholds));
  } catch (error) {
    console.error('Unable to save Step 3 standing-order thresholds:', error);
  }
}

function loadMinimumHeldItems(storage) {
  try {
    const stored = storage && storage.getItem(MINIMUM_HELD_ITEMS_STORAGE_KEY);
    const value = stored === null || stored === undefined ? DEFAULT_STAGE_THREE_MINIMUM_HELD_ITEMS : Number(stored);
    if (Number.isSafeInteger(value) && value > 0) return value;
  } catch {
    // Fall back to the shared default when browser storage is unreadable.
  }
  return DEFAULT_STAGE_THREE_MINIMUM_HELD_ITEMS;
}

function saveMinimumHeldItems(storage, value) {
  try {
    storage.setItem(MINIMUM_HELD_ITEMS_STORAGE_KEY, String(value));
  } catch (error) {
    console.error('Unable to save the minimum held-items setting:', error);
  }
}

// A rule applies when the average is at least its minimum; the highest matching copies value wins.
function getRecommendedCopies(averageCheckouts, rules = quantityRules) {
  if (averageCheckouts === null || averageCheckouts === undefined || !Number.isFinite(averageCheckouts)) {
    return 0;
  }
  return rules.reduce(
    (best, rule) => averageCheckouts >= rule.min ? Math.max(best, rule.copies) : best,
    0
  );
}

function formatCheckoutThreshold(value) {
  return Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function formatCopies(count) {
  return `${count} ${count === 1 ? 'copy' : 'copies'}`;
}

function getStandingOrderNameList() {
  return standingOrderEntries.map(entry => entry.name);
}

function normalizeStandingOrderName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

const standingOrderAuthorHeaders = new Set([
  'author',
  'author name',
  'catalog_author',
  'catalog author'
]);

function findStandingOrderAuthorHeader(rows) {
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const columnIndex = rows[rowIndex].findIndex(value =>
      standingOrderAuthorHeaders.has(normalizeStandingOrderName(value))
    );
    if (columnIndex !== -1) {
      // The copies header may be prefixed, e.g. "26/26 copies".
      const copiesColumnIndex = rows[rowIndex].findIndex(value =>
        /\bcopies\b/.test(normalizeStandingOrderName(value))
      );
      return { rowIndex, columnIndex, copiesColumnIndex };
    }
  }
  return null;
}

// Reads the number of copies currently on order; for "26/26" the first number is used.
function parseStandingOrderCopies(value) {
  if (value === null || value === undefined) return 1;
  const text = String(value).trim();
  if (!text) return 1;
  const match = text.match(/^(\d+)\s*(?:\/\s*\d+)?$/);
  if (!match) throw new Error(`Unrecognized copies value "${text}". Use a number such as 2 or 2/2.`);
  return Number.parseInt(match[1], 10);
}

function getStandingOrderEntries(rows, startRowIndex, authorColumnIndex, copiesColumnIndex = -1) {
  const entries = new Map();
  let sawAuthor = false;
  rows.slice(startRowIndex).forEach(row => {
    const value = row[authorColumnIndex];
    if (value === null || value === undefined) return;
    const displayName = String(value).trim().replace(/\s+/g, ' ');
    const normalizedName = normalizeStandingOrderName(displayName);
    if (!normalizedName) return;
    sawAuthor = true;
    const copies = copiesColumnIndex >= 0 ? parseStandingOrderCopies(row[copiesColumnIndex]) : 1;
    if (copies <= 0) return;
    const existing = entries.get(normalizedName);
    if (existing) {
      existing.copies += copies;
    } else {
      entries.set(normalizedName, { name: displayName, copies });
    }
  });

  if (!sawAuthor) {
    throw new Error('No author names were found in the selected file.');
  }
  if (entries.size === 0) {
    throw new Error('Every author in the selected file has 0 copies.');
  }
  return Array.from(entries.values());
}

function parseStandingOrdersCsv(text) {
  const input = String(text || '').replace(/^\uFEFF/, '');
  if (!input.trim()) {
    throw new Error('The CSV file is empty.');
  }

  const rows = [];
  let row = [];
  let value = '';
  let inQuotes = false;
  let afterQuote = false;

  const finishField = () => {
    row.push(value.trim());
    value = '';
    afterQuote = false;
  };

  const finishRow = () => {
    finishField();
    if (row.some(field => field !== '')) rows.push(row);
    row = [];
  };

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    const nextCharacter = input[index + 1];

    if (inQuotes) {
      if (character === '"' && nextCharacter === '"') {
        value += '"';
        index += 1;
      } else if (character === '"') {
        inQuotes = false;
        afterQuote = true;
      } else {
        value += character;
      }
      continue;
    }

    if (afterQuote) {
      if (character === ',') {
        finishField();
      } else if (character === '\n' || character === '\r') {
        finishRow();
        if (character === '\r' && nextCharacter === '\n') index += 1;
      } else if (!/\s/.test(character)) {
        throw new Error('The CSV contains unexpected characters after a quoted author name.');
      }
      continue;
    }

    if (character === '"') {
      if (value.trim()) {
        throw new Error('Quote characters must enclose an entire CSV field.');
      }
      inQuotes = true;
    } else if (character === ',') {
      finishField();
    } else if (character === '\n' || character === '\r') {
      finishRow();
      if (character === '\r' && nextCharacter === '\n') index += 1;
    } else {
      value += character;
    }
  }

  if (inQuotes) {
    throw new Error('The CSV contains an unterminated quoted author name.');
  }
  if (value !== '' || row.length > 0 || afterQuote) {
    finishRow();
  }

  const header = findStandingOrderAuthorHeader(rows);
  if (header) {
    return getStandingOrderEntries(rows, header.rowIndex + 1, header.columnIndex, header.copiesColumnIndex);
  }

  if (rows.some(fields => fields.length !== 1)) {
    throw new Error('No supported author column was found in the CSV header.');
  }
  return getStandingOrderEntries(rows, 0, 0);
}

function parseStandingOrdersXlsx(arrayBuffer, xlsx = window.XLSX) {
  if (!xlsx || typeof xlsx.read !== 'function' || !xlsx.utils ||
      typeof xlsx.utils.sheet_to_json !== 'function') {
    throw new Error('The Excel workbook reader is unavailable. Please reload the page and try again.');
  }

  let workbook;
  try {
    workbook = xlsx.read(arrayBuffer, { type: 'array', raw: false });
  } catch {
    throw new Error('The Excel workbook could not be read. Check that it is a valid .xlsx file.');
  }
  if (!workbook || !Array.isArray(workbook.SheetNames) || workbook.SheetNames.length === 0) {
    throw new Error('The Excel workbook is empty or invalid.');
  }

  for (const sheetName of workbook.SheetNames) {
    const worksheet = workbook.Sheets[sheetName];
    if (!worksheet) continue;
    const rows = xlsx.utils.sheet_to_json(worksheet, {
      header: 1,
      defval: '',
      raw: false,
      blankrows: false
    });
    const header = findStandingOrderAuthorHeader(rows);
    if (header) {
      return getStandingOrderEntries(rows, header.rowIndex + 1, header.columnIndex, header.copiesColumnIndex);
    }
  }

  throw new Error('No worksheet contains a supported author column (Author, Author Name, or catalog_author).');
}

function loadXlsxParser() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (xlsxParserLoadPromise) return xlsxParserLoadPromise;

  xlsxParserLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/vendor/xlsx/xlsx.full.min.js';
    script.onload = () => {
      if (window.XLSX) {
        resolve(window.XLSX);
      } else {
        xlsxParserLoadPromise = null;
        reject(new Error('The Excel workbook reader did not initialize.'));
      }
    };
    script.onerror = () => {
      xlsxParserLoadPromise = null;
      reject(new Error('The Excel workbook reader could not be loaded.'));
    };
    document.head.appendChild(script);
  });
  return xlsxParserLoadPromise;
}

function readStandingOrderFile(file, readAs) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('Failed to read the selected file.'));
    reader[readAs](file);
  });
}

async function parseStandingOrdersFile(file) {
  const fileName = String(file && file.name || '').toLowerCase();
  const fileType = String(file && file.type || '').toLowerCase();
  if (fileName.endsWith('.csv') || fileType === 'text/csv') {
    const text = await readStandingOrderFile(file, 'readAsText');
    return parseStandingOrdersCsv(text);
  }
  if (fileName.endsWith('.xlsx') ||
      fileType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
    const [xlsx, arrayBuffer] = await Promise.all([
      loadXlsxParser(),
      readStandingOrderFile(file, 'readAsArrayBuffer')
    ]);
    return parseStandingOrdersXlsx(arrayBuffer, xlsx);
  }
  throw new Error('Choose a CSV or .xlsx file.');
}

function getAverageCheckouts(author) {
  const totalBooks = Number(author.total_books);
  const checkoutCount = Number(
    averageCheckoutBasis === 'window' ? author.window_checkouts : author.total_charges
  );
  if (!Number.isFinite(totalBooks) || totalBooks <= 0 || !Number.isFinite(checkoutCount)) {
    return null;
  }
  return checkoutCount / totalBooks;
}

function getBaseStandingOrderCopies(author, rules = quantityRules) {
  const averageCheckouts = getAverageCheckouts(author);
  if (averageCheckouts === null || averageCheckouts <= 0) {
    return 0;
  }
  return getRecommendedCopies(averageCheckouts, rules);
}

function getStandingOrderCopies(author, rules = quantityRules, minimumItems = minimumHeldItems) {
  const heldItems = Number(author.total_books);
  const averageCheckouts = getAverageCheckouts(author);
  return window.StandingOrders.assignCopies(averageCheckouts, heldItems, rules, minimumItems);
}

function getAverageCheckoutsLabel() {
  return averageCheckoutBasis === 'window'
    ? `Average Checkouts (Last ${currentAuthorSort.checkoutYears} ${currentAuthorSort.checkoutYears === 1 ? 'Year' : 'Years'})`
    : 'Average Checkouts (Lifetime)';
}

function buildStandingOrderComparison(
  authors,
  standingEntries,
  rules = quantityRules,
  normalizationOptions = null
) {
  const normalization = normalizationOptions && window.TopAuthorsNormalization;
  const aliasGroups = normalizationOptions ? normalizationOptions.aliasGroups : [];
  const aliasIndex = normalization ? normalization.createAliasIndex(aliasGroups) : [];
  const getIdentityKey = name => normalization
    ? normalization.getMatchIdentityKey(name, aliasIndex)
    : normalizeStandingOrderName(name);
  const getDisplayName = name => {
    if (!normalization) return name;
    const profile = normalization.getNameProfile(name);
    return normalization.getIdentity(profile, aliasIndex).canonicalName || profile.displayName;
  };
  const standingNameMap = new Map();
  standingEntries.forEach(entry => {
    const name = typeof entry === 'string' ? entry : entry.name;
    const copies = typeof entry === 'string' ? 1 : Number(entry.copies);
    if (!(copies > 0)) return;
    const key = getIdentityKey(name);
    if (!key) return;
    const existing = standingNameMap.get(key);
    if (existing) {
      existing.copies += copies;
    } else {
      standingNameMap.set(key, { name: getDisplayName(name), copies });
    }
  });
  const hasList = standingNameMap.size > 0;
  const matchedNames = new Set();
  const rows = authors.map(author => {
    const authorName = String(author.catalog_author || 'Unknown Author');
    const normalizedName = author.normalization_identity_key || getIdentityKey(authorName);
    const standingEntry = standingNameMap.get(normalizedName);
    if (standingEntry) matchedNames.add(normalizedName);
    const currentCopies = standingEntry ? standingEntry.copies : 0;
    const averageCheckouts = getAverageCheckouts(author);
    const heldItems = Number(author.total_books);
    const baseCopies = getBaseStandingOrderCopies(author, rules);
    const recommendedCopies = getStandingOrderCopies(author, rules);
    const copiesChange = recommendedCopies - currentCopies;

    return {
      author,
      authorName,
      averageCheckouts,
      heldItems: Number.isFinite(heldItems) ? heldItems : 0,
      baseCopies,
      recommendedCopies,
      currentCopies,
      copiesChange,
      shouldBeInStandingOrders: recommendedCopies > 0,
      alreadyInStandingOrders: currentCopies > 0,
      band: hasList ? getStandingOrderBand(copiesChange) : '',
      bandLabel: hasList ? getStandingOrderBandLabel(copiesChange) : '',
      missingFromResults: false
    };
  });

  standingNameMap.forEach((entry, normalizedName) => {
    if (!matchedNames.has(normalizedName)) {
      rows.push({
        author: { catalog_author: entry.name, normalization_identity_key: normalizedName },
        authorName: entry.name,
        averageCheckouts: null,
        heldItems: 0,
        baseCopies: 0,
        recommendedCopies: 0,
        currentCopies: entry.copies,
        copiesChange: -entry.copies,
        shouldBeInStandingOrders: false,
        alreadyInStandingOrders: true,
        band: 'Should remove',
        bandLabel: getStandingOrderBandLabel(-entry.copies),
        missingFromResults: true
      });
    }
  });

  return rows;
}

function getStandingOrderBand(copiesChange) {
  if (copiesChange > 0) return 'Should add';
  if (copiesChange < 0) return 'Should remove';
  return 'Fine';
}

function getStandingOrderBandLabel(copiesChange) {
  if (copiesChange > 0) return `Add ${formatCopies(copiesChange)}`;
  if (copiesChange < 0) return `Remove ${formatCopies(-copiesChange)}`;
  return 'Fine';
}

function countRecommendedStandingOrderAuthors(rows) {
  return rows.filter(row => !row.missingFromResults && row.shouldBeInStandingOrders).length;
}

function countStandingOrderActions(rows) {
  return rows.reduce((counts, row) => {
    if (row.band === 'Should add') {
      counts.add += 1;
      counts.addCopies += row.copiesChange;
    }
    if (row.band === 'Should remove') {
      counts.remove += 1;
      counts.removeCopies -= row.copiesChange;
    }
    return counts;
  }, { add: 0, remove: 0, addCopies: 0, removeCopies: 0 });
}

function getStandingOrderDistribution(rows, includeStandingOrderList) {
  const categories = includeStandingOrderList
    ? [
      { key: 'add', label: 'Should add', count: 0 },
      { key: 'fine', label: 'Fine', count: 0 },
      { key: 'remove', label: 'Should remove', count: 0 }
    ]
    : [
      { key: 'recommended', label: 'Should be in standing orders', count: 0 },
      { key: 'not-recommended', label: 'Not recommended', count: 0 }
    ];
  const categoryByKey = new Map(categories.map(category => [category.label, category]));

  rows.forEach(row => {
    if (includeStandingOrderList) {
      const category = categoryByKey.get(row.band);
      if (category) category.count += 1;
    } else {
      categories[row.shouldBeInStandingOrders ? 0 : 1].count += 1;
    }
  });

  return {
    categories,
    total: rows.length
  };
}

function renderStandingOrderDistribution(rows, includeStandingOrderList) {
  const bar = document.getElementById('standingOrderDistributionBar');
  const legend = document.getElementById('standingOrderDistributionLegend');
  const summary = document.getElementById('standingOrderDistributionSummary');
  if (!bar || !legend || !summary) return;

  const distribution = getStandingOrderDistribution(rows, includeStandingOrderList);
  const accessibleCategories = distribution.categories.map(category =>
    `${category.label}: ${category.count.toLocaleString()}`
  );
  const modeDescription = includeStandingOrderList
    ? 'standing-orders band distribution'
    : 'recommendation distribution';
  summary.textContent = distribution.total
    ? `${modeDescription} across ${distribution.total.toLocaleString()} authors: ${accessibleCategories.join('; ')}.`
    : 'No authors are currently included in the distribution.';

  bar.replaceChildren();
  legend.replaceChildren();
  distribution.categories.forEach(category => {
    const percentage = distribution.total
      ? (category.count / distribution.total) * 100
      : 0;
    const segment = document.createElement('span');
    segment.className = `standing-order-distribution-segment standing-order-distribution-segment--${category.key}`;
    segment.style.flexBasis = `${percentage}%`;
    segment.title = `${category.label}: ${category.count.toLocaleString()} (${percentage.toFixed(1)}%)`;
    bar.appendChild(segment);

    const legendItem = document.createElement('li');
    const swatch = document.createElement('span');
    swatch.className = `standing-order-distribution-swatch standing-order-distribution-segment--${category.key}`;
    swatch.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.textContent = `${category.label}: ${category.count.toLocaleString()}`;
    legendItem.append(swatch, label);
    legend.appendChild(legendItem);
  });
}

function getDisplayedAuthorRows(rows) {
  return rows.filter(row => !row.missingFromResults).slice(0, MAX_DISPLAYED_AUTHORS);
}

function sortStandingOrderRows(rows, sortOrder) {
  const direction = sortOrder === 'ASC' ? 1 : -1;
  return rows.slice().sort((left, right) =>
    direction * (Number(left.recommendedCopies || 0) - Number(right.recommendedCopies || 0))
  );
}

function syncStandingOrdersEvaluationVisibility() {
  const toggle = document.getElementById('evaluateStandingOrdersBtn');
  const panel = document.getElementById('standingOrdersEvaluationPanel');
  if (toggle) {
    toggle.setAttribute('aria-expanded', String(standingOrdersEvaluationEnabled));
    toggle.textContent = standingOrdersEvaluationEnabled
      ? 'Close Standing Orders Evaluation'
      : 'Evaluate Standing Orders';
  }
  if (panel) panel.hidden = !standingOrdersEvaluationEnabled;

  const recommendationHeader = document.getElementById('shouldBeInStandingOrdersHeader');
  if (recommendationHeader) recommendationHeader.hidden = !standingOrdersEvaluationEnabled;
  document.querySelectorAll('#authorsResultsTable .comparison-recommendation-column').forEach(column => {
    column.hidden = !standingOrdersEvaluationEnabled;
  });
  document.querySelectorAll('#authorsResultsTable .comparison-list-column').forEach(column => {
    column.hidden = !standingOrdersEvaluationEnabled || !hasStandingOrderList;
  });
}

function getNormalizationSnapshot() {
  const checkbox = document.getElementById('normalizeAuthorNames');
  if (!checkbox || !checkbox.checked) {
    return {
      enabled: false,
      authors: currentAuthorsData,
      candidates: [],
      candidateCount: 0,
      candidateOffset: 0,
      autoMergedCount: 0,
      normalizationOptions: null
    };
  }

  if (normalizationSnapshotCache) return normalizationSnapshotCache;

  if (!normalizationAliasState) {
    normalizationAliasState = window.TopAuthorsNormalization.loadAliasState(window.localStorage);
  }
  const result = window.TopAuthorsNormalization.normalizeAuthors(
    currentAuthorsData,
    normalizationAliasState.aliases,
    hasStandingOrderList ? getStandingOrderNameList() : [],
    normalizationAliasState.dismissed,
    currentAuthorSort.sortBy,
    currentAuthorSort.sortOrder,
    normalizationReviewOffset
  );
  normalizationSnapshotCache = {
    ...result,
    enabled: true,
    normalizationOptions: { aliasGroups: normalizationAliasState.aliases }
  };
  return normalizationSnapshotCache;
}

function renderNormalizationReview(snapshot) {
  const panel = document.getElementById('normalizationReviewPanel');
  const status = document.getElementById('normalizationStatus');
  const summary = document.getElementById('normalizationReviewSummary');
  const help = document.getElementById('normalizationReviewHelp');
  const list = document.getElementById('normalizationReviewList');
  const previousButton = document.getElementById('normalizationReviewPrevious');
  const nextButton = document.getElementById('normalizationReviewNext');
  const pageOutput = document.getElementById('normalizationReviewPage');
  const approveAllButton = document.getElementById('approveAllNormalizationMatches');
  const approveAllStatus = document.getElementById('approveAllNormalizationStatus');
  if (!panel || !status || !summary || !help || !list || !previousButton || !nextButton || !pageOutput) return;

  panel.hidden = !snapshot.enabled;
  if (!standingOrdersEvaluationEnabled) panel.hidden = true;
  list.replaceChildren();
  if (approveAllButton) {
    approveAllButton.hidden = !snapshot.enabled || snapshot.candidateCount === 0;
    const matchLabel = snapshot.candidateCount === 1 ? 'Match' : 'Matches';
    approveAllButton.textContent = `Approve All ${snapshot.candidateCount.toLocaleString()} ${matchLabel}`;
  }
  if (approveAllStatus) {
    approveAllStatus.textContent = '';
    approveAllStatus.classList.remove('is-error');
  }
  if (!snapshot.enabled) {
    status.textContent = 'Names are currently shown as supplied by the catalog.';
    status.classList.remove('is-error');
    return;
  }

  status.classList.remove('is-error');
  status.textContent =
    `Combined ${snapshot.autoMergedCount.toLocaleString()} duplicate rows; ${snapshot.candidateCount.toLocaleString()} possible matches need review.`;
  summary.textContent = `Review suggested name matches (${snapshot.candidateCount.toLocaleString()})`;
  help.textContent = 'Suggestions are not merged until approved. Dates are shown as evidence; verify identity before approving.';
  const pageStart = snapshot.candidateCount === 0 ? 0 : snapshot.candidateOffset + 1;
  const pageEnd = Math.min(snapshot.candidateOffset + snapshot.candidates.length, snapshot.candidateCount);
  pageOutput.textContent = snapshot.candidateCount
    ? `Showing ${pageStart.toLocaleString()}\u2013${pageEnd.toLocaleString()} of ${snapshot.candidateCount.toLocaleString()}`
    : 'No possible matches need review.';
  previousButton.hidden = snapshot.candidateOffset === 0;
  nextButton.hidden = snapshot.candidateOffset + snapshot.candidates.length >= snapshot.candidateCount;

  snapshot.candidates.forEach(candidate => {
    const item = document.createElement('li');
    item.className = 'normalization-review-item';
    const description = document.createElement('span');
    description.textContent = candidate.flagged
      ? `${candidate.firstDisplayName || candidate.firstName} \u2014 ${candidate.reason}`
      : `${candidate.firstDisplayName}  \u2194  ${candidate.secondDisplayName} \u2014 ${candidate.reason}${candidate.dates.length ? ` (dates: ${candidate.dates.join(', ')})` : ''}`;
    item.appendChild(description);

    const label = document.createElement('label');
    label.textContent = 'Preferred display name';
    const canonicalInput = document.createElement('input');
    canonicalInput.type = 'text';
    canonicalInput.value = candidate.preferredName;
    canonicalInput.setAttribute('aria-label', `Preferred display name for ${candidate.firstDisplayName}`);
    label.appendChild(canonicalInput);
    item.appendChild(label);

    const actions = document.createElement('div');
    actions.className = 'normalization-review-actions';
    const approveButton = document.createElement('button');
    approveButton.type = 'button';
    approveButton.className = 'action-btn secondary';
    approveButton.textContent = candidate.flagged ? 'Save corrected name' : 'Approve match';
    approveButton.addEventListener('click', () => {
      try {
        const updatedAliasState = window.TopAuthorsNormalization.approveAlias(
          normalizationAliasState,
          candidate.firstName,
          candidate.secondName,
          canonicalInput.value
        );
        window.TopAuthorsNormalization.saveAliasState(updatedAliasState, window.localStorage);
        normalizationAliasState = updatedAliasState;
        normalizationReviewOffset = 0;
        normalizationSnapshotCache = null;
        displayTopAuthorsData(
          currentAuthorsData,
          currentAuthorSort.libraries,
          currentAuthorSort.collections,
          currentAuthorStats.totalAuthors
        );
      } catch (error) {
        status.textContent = `Unable to save this normalization decision: ${error.message}`;
        status.classList.add('is-error');
      }
    });
    actions.appendChild(approveButton);

    const dismissButton = document.createElement('button');
    dismissButton.type = 'button';
    dismissButton.className = 'action-btn secondary';
    dismissButton.textContent = 'Not a match';
    dismissButton.addEventListener('click', () => {
      try {
        const updatedAliasState = window.TopAuthorsNormalization.dismissCandidate(
          normalizationAliasState,
          candidate.key
        );
        window.TopAuthorsNormalization.saveAliasState(updatedAliasState, window.localStorage);
        normalizationAliasState = updatedAliasState;
        normalizationReviewOffset = 0;
        normalizationSnapshotCache = null;
        displayTopAuthorsData(
          currentAuthorsData,
          currentAuthorSort.libraries,
          currentAuthorSort.collections,
          currentAuthorStats.totalAuthors
        );
      } catch (error) {
        status.textContent = `Unable to save this review decision: ${error.message}`;
        status.classList.add('is-error');
      }
    });
    actions.appendChild(dismissButton);
    item.appendChild(actions);
    list.appendChild(item);
  });
}

function approveAllNormalizationMatches() {
  const status = document.getElementById('approveAllNormalizationStatus');
  if (!status || !normalizationAliasState) return;

  try {
    const candidates = window.TopAuthorsNormalization.buildReviewCandidates(
      currentAuthorsData,
      hasStandingOrderList ? getStandingOrderNameList() : [],
      normalizationAliasState.aliases,
      normalizationAliasState.dismissed
    );
    if (candidates.length === 0) {
      status.classList.remove('is-error');
      status.textContent = 'There are no pending matches to approve.';
      return;
    }

    const updatedAliasState = {
      aliases: normalizationAliasState.aliases.map(group => ({
        names: [...group.names],
        canonicalName: group.canonicalName
      })),
      dismissed: [...normalizationAliasState.dismissed]
    };
    candidates.forEach(candidate => {
      window.TopAuthorsNormalization.approveAlias(
        updatedAliasState,
        candidate.firstName,
        candidate.secondName,
        candidate.preferredName
      );
    });
    window.TopAuthorsNormalization.saveAliasState(updatedAliasState, window.localStorage);
    normalizationAliasState = updatedAliasState;
    normalizationReviewOffset = 0;
    normalizationSnapshotCache = null;
    displayTopAuthorsData(
      currentAuthorsData,
      currentAuthorSort.libraries,
      currentAuthorSort.collections,
      currentAuthorStats.totalAuthors
    );
    status.classList.remove('is-error');
    status.textContent = `Approved all ${candidates.length.toLocaleString()} pending name matches.`;
  } catch (error) {
    status.textContent = `Unable to approve all name matches: ${error.message}`;
    status.classList.add('is-error');
  }
}

function tableRowsToCsv(rows, { includeStandingOrderList, includeAdditionalColumns }) {
  const headers = ['Author', 'Recommended Copies'];
  if (includeStandingOrderList) {
    headers.push('Current Copies', 'Standing Orders Band');
  }
  headers.push(
    'Total Books',
    'Total Checkouts',
    `Checkouts in Last ${currentAuthorSort.checkoutYears} ${currentAuthorSort.checkoutYears === 1 ? 'Year' : 'Years'}`,
    getAverageCheckoutsLabel()
  );
  if (includeAdditionalColumns) {
    headers.push(
      'Available for Loan',
      'Percentage Available',
      'Total Annual Turnover (charges/year)',
      'Avg Annual Turnover (charges/year)',
      'Avg Price'
    );
  }

  const escapeCell = (value, protectFormula = false) => {
    let text = value === null || value === undefined ? '' : String(value);
    if (protectFormula && /^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  const numberValue = (value, digits = 0) => {
    if (value === null || value === undefined || value === '') return '';
    const number = Number(value);
    return Number.isFinite(number) ? number.toFixed(digits) : '';
  };

  const csvRows = [headers, ...rows.map(({
    author,
    authorName,
    band,
    bandLabel,
    recommendedCopies,
    currentCopies,
    averageCheckouts,
    missingFromResults
  }) => {
    const cells = [authorName || author.catalog_author || 'Unknown Author'];
    cells.push(recommendedCopies || 0);
    if (includeStandingOrderList) {
      cells.push(
        currentCopies || 0,
        bandLabel || band || ''
      );
    }
    if (missingFromResults) {
      cells.push('', '', '', '');
      if (includeAdditionalColumns) cells.push('', '', '', '', '');
      return cells;
    }

    const totalBooks = numberValue(author.total_books);
    const totalCheckouts = numberValue(author.total_charges);
    const windowCheckouts = numberValue(author.window_checkouts);
    const average = typeof averageCheckouts === 'undefined'
      ? getAverageCheckouts(author)
      : averageCheckouts;
    cells.push(totalBooks, totalCheckouts, windowCheckouts, average === null ? '' : average.toFixed(2));

    if (!includeAdditionalColumns) return cells;

    const percentage = numberValue(author.percentage_available, 1);
    const price = numberValue(author.avg_price, 2);
    cells.push(
      numberValue(author.available_for_loan),
      percentage === '' ? '' : `${percentage}%`,
      numberValue(author.total_annual_turnover, 1),
      numberValue(author.avg_annual_turnover, 1),
      price === '' ? '' : `$${price}`
    );
    return cells;
  })];

  return csvRows
    .map((cells, rowIndex) => cells
      .map((cell, columnIndex) => escapeCell(cell, rowIndex > 0 && columnIndex === 0))
      .join(','))
    .join('\r\n');
}

function isEmbedded() {
  return new URLSearchParams(window.location.search).get('embed') === '1' && window.parent !== window;
}

function requestParentFrameResize() {
  if (!isEmbedded()) return;

  requestAnimationFrame(() => {
    const height = Math.ceil(Math.max(
      document.body ? document.body.scrollHeight : 0,
      document.documentElement ? document.documentElement.scrollHeight : 0,
      document.body ? document.body.offsetHeight : 0,
      document.documentElement ? document.documentElement.offsetHeight : 0
    ));

    if (!height || Math.abs(height - lastReportedFrameHeight) < 12) return;

    lastReportedFrameHeight = height;
    window.parent.postMessage({
      type: 'resize-embedded-frame',
      frameId: 'topAuthorsFrame',
      height
    }, window.location.origin);
  });
}

function applyTheme(theme) {
  const isDark = theme === 'dark';
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');

  const toggle = document.getElementById('themeToggleBtn');
  if (!toggle) return;

  toggle.setAttribute('aria-pressed', String(isDark));
  toggle.setAttribute('aria-label', isDark ? 'Switch to light mode' : 'Switch to dark mode');
  const label = toggle.querySelector('.theme-toggle-label');
  if (label) label.textContent = isDark ? 'Light' : 'Dark';
}

function setFilterBadges(containerSelector, values, attribute, labelForAll) {
  const container = document.querySelector(containerSelector);
  const allBadge = container.querySelector(`[data-${attribute}="all"]`);
  container.replaceChildren(allBadge);

  values.forEach(value => {
    const badge = document.createElement('div');
    badge.className = attribute === 'library' ? 'library-badge' : 'collection-badge';
    badge.setAttribute(`data-${attribute}`, value);
    badge.textContent = value;
    container.appendChild(badge);
  });

  allBadge.textContent = labelForAll;
}

function updateFilterBadges(containerSelector, attribute, selectedValues) {
  const selected = new Set(selectedValues);
  document.querySelectorAll(`${containerSelector} [data-${attribute}]`).forEach(badge => {
    badge.classList.toggle('active', selected.has(badge.getAttribute(`data-${attribute}`)));
  });
}

async function loadFilterOptions() {
  const [librariesResponse, collectionsResponse] = await Promise.all([
    fetch('/libraryData/libraries'),
    fetch('/libraryData/collections')
  ]);

  if (!librariesResponse.ok) {
    throw new Error(`Failed to load libraries (${librariesResponse.status})`);
  }
  if (!collectionsResponse.ok) {
    throw new Error(`Failed to load collections (${collectionsResponse.status})`);
  }

  const [libraries, collections] = await Promise.all([
    librariesResponse.json(),
    collectionsResponse.json()
  ]);

  setFilterBadges('.library-badges-container', libraries, 'library', 'All Libraries');
  setFilterBadges('.collection-badges-container', collections, 'collection', 'All Collections');

  document.querySelectorAll('.library-badges-container [data-library]').forEach(badge => {
    badge.addEventListener('click', event => handleFilterBadgeClick(event, 'libraries', 'library'));
  });
  document.querySelectorAll('.collection-badges-container [data-collection]').forEach(badge => {
    badge.addEventListener('click', event => handleFilterBadgeClick(event, 'collections', 'collection'));
  });
}

function handleFilterBadgeClick(event, filterName, attribute) {
  const badge = event.currentTarget;
  const value = badge.getAttribute(`data-${attribute}`);
  const isMultiSelect = event.ctrlKey || event.metaKey;
  let selectedValues = currentAuthorSort[filterName];

  if (!isMultiSelect || value === 'all') {
    selectedValues = [value];
  } else if (selectedValues.includes(value)) {
    selectedValues = selectedValues.filter(selected => selected !== value);
    if (selectedValues.length === 0) selectedValues = ['all'];
  } else {
    selectedValues = selectedValues.filter(selected => selected !== 'all');
    selectedValues.push(value);
  }

  currentAuthorSort[filterName] = selectedValues;
  const containerSelector = attribute === 'library' ? '.library-badges-container' : '.collection-badges-container';
  updateFilterBadges(containerSelector, attribute, selectedValues);
  loadTopAuthorsWithSort();
}

async function loadTopAuthorsWithSort() {
  normalizationReviewOffset = 0;
  const libraryStatus = document.getElementById('libraryFilterStatus');
  const collectionStatus = document.getElementById('collectionFilterStatus');

  const params = new URLSearchParams({
    limit: 'all',
    sortBy: currentAuthorSort.sortBy,
    sortOrder: currentAuthorSort.sortOrder
  });
  if (!currentAuthorSort.libraries.includes('all')) {
    params.set('libraries', currentAuthorSort.libraries.join(','));
  }
  if (!currentAuthorSort.collections.includes('all')) {
    params.set('collections', currentAuthorSort.collections.join(','));
  }
  const checkoutYearsInput = document.getElementById('checkoutHistoryYears');
  const checkoutYearsValue = checkoutYearsInput ? checkoutYearsInput.value : String(currentAuthorSort.checkoutYears);
  if (!/^[1-9]\d*$/.test(checkoutYearsValue) || !Number.isSafeInteger(Number(checkoutYearsValue)) ||
      Number(checkoutYearsValue) > 2147483647) {
    const status = document.getElementById('authorsResultsInfo');
    status.textContent = 'Checkout history period must be a positive whole number of years.';
    libraryStatus.textContent = 'Invalid checkout history period';
    return;
  }
  const checkoutYears = Number(checkoutYearsValue);
  libraryStatus.textContent = 'Loading...';
  collectionStatus.textContent = '';
  currentAuthorSort.checkoutYears = checkoutYears;
  params.set('checkoutYears', String(checkoutYears));
  const ignoreNewerTitlesCheckbox = document.getElementById('ignoreNewerTitles');
  if (ignoreNewerTitlesCheckbox && ignoreNewerTitlesCheckbox.checked) {
    params.set('ignoreNewerTitles', 'true');
  }
  const onlyItemsAddedWithinWindowCheckbox = document.getElementById('onlyItemsAddedWithinWindow');
  if (onlyItemsAddedWithinWindowCheckbox && onlyItemsAddedWithinWindowCheckbox.checked) {
    params.set('onlyItemsAddedWithinWindow', 'true');
  }

  try {
    const response = await fetch(`/libraryData/top-authors?${params.toString()}`);
    if (!response.ok) {
      throw new Error(`Top authors request failed (${response.status})`);
    }

    const data = await response.json();
    const authors = data.authors || data;
    topAuthorsDataLoaded = true;
    const downloadTableButton = document.getElementById('downloadTableBtn');
    if (downloadTableButton) downloadTableButton.disabled = false;
    currentAuthorSort.sortBy = data.sortBy || currentAuthorSort.sortBy;
    currentAuthorSort.sortOrder = data.sortOrder || currentAuthorSort.sortOrder;
    currentAuthorSort.libraries = data.libraries || currentAuthorSort.libraries;
    currentAuthorSort.collections = data.collections || currentAuthorSort.collections;
    currentAuthorSort.checkoutYears = data.checkout_years || currentAuthorSort.checkoutYears;
    currentAuthorStats = {
      totalAuthors: data.total_authors
    };

    displayTopAuthorsData(
      authors,
      currentAuthorSort.libraries,
      currentAuthorSort.collections,
      data.total_authors
    );
    updateSortIndicators();
    updateFilterBadges('.library-badges-container', 'library', currentAuthorSort.libraries);
    updateFilterBadges('.collection-badges-container', 'collection', currentAuthorSort.collections);
  } catch (error) {
    console.error('Error loading filtered authors:', error);
    document.getElementById('authorsResultsInfo').textContent = 'Error loading top authors data. See console for details.';
    libraryStatus.textContent = 'Error loading data';
  } finally {
    requestParentFrameResize();
  }
}

function setupAuthorTableSorting() {
  document.querySelectorAll('#authorsResultsTable th[data-sort]').forEach(header => {
    const sortBy = header.dataset.sort;
    header.style.cursor = 'pointer';
    header.style.userSelect = 'none';
    header.classList.add('sortable-header');
    header.addEventListener('click', () => {
      if (sortBy === 'recommended_copies') {
        standingOrderQuantitySortOrder = standingOrderQuantitySortOrder === 'DESC' ? 'ASC' : 'DESC';
        if (topAuthorsDataLoaded) {
          displayTopAuthorsData(
            currentAuthorsData,
            currentAuthorSort.libraries,
            currentAuthorSort.collections,
            currentAuthorStats.totalAuthors
          );
        }
        updateSortIndicators();
        return;
      }

      const activeSortBy = standingOrderQuantitySortOrder
        ? 'recommended_copies'
        : currentAuthorSort.sortBy;
      const activeSortOrder = standingOrderQuantitySortOrder || currentAuthorSort.sortOrder;
      standingOrderQuantitySortOrder = null;
      currentAuthorSort.sortOrder = activeSortBy === sortBy && activeSortOrder === 'DESC'
        ? 'ASC'
        : 'DESC';
      currentAuthorSort.sortBy = sortBy;
      loadTopAuthorsWithSort();
    });
  });
}

function updateSortIndicators() {
  document.querySelectorAll('#authorsResultsTable .sort-indicator').forEach(indicator => indicator.remove());
  const sortBy = standingOrderQuantitySortOrder ? 'recommended_copies' : currentAuthorSort.sortBy;
  const sortOrder = standingOrderQuantitySortOrder || currentAuthorSort.sortOrder;
  const header = document.querySelector(`#authorsResultsTable [data-sort="${sortBy}"]`);
  if (!header) return;

  const indicator = document.createElement('span');
  indicator.className = 'sort-indicator';
  indicator.textContent = sortOrder === 'DESC' ? ' \u2193' : ' \u2191';
  header.appendChild(indicator);
}

function getSortDisplayText() {
  if (standingOrderQuantitySortOrder) return 'by recommended standing-order quantity';
  const sortDisplayNames = {
    total_books: 'by total books',
    total_charges: 'by total checkouts',
    available_for_loan: 'by available for loan',
    window_checkouts: `by checkouts in the last ${currentAuthorSort.checkoutYears} ${currentAuthorSort.checkoutYears === 1 ? 'year' : 'years'}`,
    percentage_available: 'by percentage available',
    total_annual_turnover: 'by total annual turnover',
    avg_annual_turnover: 'by average annual turnover',
    avg_price: 'by average price'
  };

  return sortDisplayNames[currentAuthorSort.sortBy] || 'by total checkouts';
}

function addAuthorBooksLink(cell, author, label, libraries, collections, className, title) {
  const params = new URLSearchParams({ author });
  if (!libraries.includes('all')) params.set('libraries', libraries.join(','));
  if (!collections.includes('all')) params.set('collections', collections.join(','));

  const link = document.createElement('a');
  link.href = `/author-books.html?${params.toString()}`;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.className = className;
  link.title = title;
  link.textContent = label;
  cell.appendChild(link);
}

function addBookCountLink(cell, author, totalBooks, libraries, collections) {
  addAuthorBooksLink(
    cell,
    author,
    totalBooks,
    libraries,
    collections,
    'book-count-link',
    `View all books by ${author}`
  );
}

function navigateToAuthorDetails(authorName) {
  if (isEmbedded()) {
    window.parent.postMessage({
      type: 'embedded-author-navigation',
      authorName
    }, window.location.origin);
    return;
  }

  window.location.href = `/?author=${encodeURIComponent(authorName)}`;
}

function addPercentageBar(cell, percentage) {
  const percent = Number.parseFloat(percentage) || 0;
  const barClass = percent >= 75 ? 'high' : percent >= 50 ? 'medium' : percent >= 25 ? 'low' : 'very-low';
  const container = document.createElement('div');
  container.className = 'percentage-container';

  const bar = document.createElement('div');
  bar.className = `percentage-bar ${barClass}`;
  bar.style.width = `${percent}%`;

  const label = document.createElement('span');
  label.className = 'percentage-text';
  label.textContent = `${percent.toFixed(1)}%`;

  container.append(bar, label);
  cell.appendChild(container);
  cell.className = 'percentage-cell';
}

function displayTopAuthorsData(data, selectedLibraries, selectedCollections) {
  const resultsBody = document.getElementById('authorsResultsBody');
  const resultsInfo = document.getElementById('authorsResultsInfo');
  const averageCheckoutsHeader = document.getElementById('averageCheckoutsHeader');
  if (averageCheckoutsHeader) averageCheckoutsHeader.textContent = getAverageCheckoutsLabel();
  const includeAdditionalColumns = document.getElementById('includeAdditionalColumns').checked;
  const dataChanged = data !== currentAuthorsData;
  currentAuthorsData = Array.isArray(data) ? data : [];
  if (dataChanged) normalizationSnapshotCache = null;
  let analysisSnapshot;
  try {
    analysisSnapshot = getNormalizationSnapshot();
  } catch (error) {
    const status = document.getElementById('normalizationStatus');
    if (status) {
      status.textContent = `Name normalization could not be loaded: ${error.message}`;
      status.classList.add('is-error');
    }
    resultsBody.replaceChildren();
    resultsInfo.textContent = 'Unable to display results with the selected name-normalization settings.';
    console.error('Unable to prepare normalized author data:', error);
    return;
  }
  updateBandSlider(analysisSnapshot.authors);
  const comparisonRows = buildStandingOrderComparison(
    analysisSnapshot.authors,
    hasStandingOrderList ? standingOrderEntries : [],
    quantityRules,
    analysisSnapshot.normalizationOptions
  );
  renderStandingOrderDistribution(comparisonRows, hasStandingOrderList);
  const sortedComparisonRows = standingOrderQuantitySortOrder
    ? sortStandingOrderRows(comparisonRows, standingOrderQuantitySortOrder)
    : comparisonRows;
  const displayedAuthorRows = getDisplayedAuthorRows(sortedComparisonRows);
  renderNormalizationReview(analysisSnapshot);

  resultsBody.replaceChildren();

  if (analysisSnapshot.authors.length === 0) {
    const libraryText = selectedLibraries.includes('all')
      ? 'all libraries'
      : selectedLibraries.length === 1 ? `library: ${selectedLibraries[0]}` : `libraries: ${selectedLibraries.join(', ')}`;
    const collectionText = selectedCollections.includes('all')
      ? 'any collection'
      : selectedCollections.length === 1 ? `collection: ${selectedCollections[0]}` : `collections: ${selectedCollections.join(', ')}`;
    resultsInfo.textContent = `No author data available with at least 1 year of tracking data for ${libraryText}, ${collectionText}.`;
    if (standingOrdersEvaluationEnabled && hasStandingOrderList && standingOrderEntries.length > 0) {
      resultsInfo.textContent += ' Showing standing-order authors to remove below.';
    }
  } else {
    const libraryText = selectedLibraries.includes('all')
      ? 'all libraries'
      : selectedLibraries.length === 1 ? `library: ${selectedLibraries[0]}` : `libraries: ${selectedLibraries.join(', ')}`;
    const collectionText = selectedCollections.includes('all')
      ? 'all collections'
      : selectedCollections.length === 1 ? `collection: ${selectedCollections[0]}` : `collections: ${selectedCollections.join(', ')}`;
    resultsInfo.textContent = `Showing top ${displayedAuthorRows.length} of ${analysisSnapshot.authors.length} ${analysisSnapshot.enabled ? 'normalized author groups' : 'authors'} ${getSortDisplayText()} (min 1 year data per book) for ${libraryText}, ${collectionText}`;
  }

  const recommendedAuthorCount = countRecommendedStandingOrderAuthors(comparisonRows);
  const recommendedAuthorCountOutput = document.getElementById('recommendedAuthorCount');
  const recommendedCopiesTotal = comparisonRows.reduce(
    (sum, row) => row.missingFromResults ? sum : sum + row.recommendedCopies,
    0
  );
  recommendedAuthorCountOutput.textContent =
    `${recommendedAuthorCount.toLocaleString()} ${recommendedAuthorCount === 1 ? 'author' : 'authors'} should be in standing orders (${formatCopies(recommendedCopiesTotal)} in total)`;
  const comparisonActionCountsOutput = document.getElementById('comparisonActionCounts');
  if (hasStandingOrderList) {
    const actionCounts = countStandingOrderActions(comparisonRows);
    comparisonActionCountsOutput.textContent =
      `Should add: ${actionCounts.add.toLocaleString()} authors (${formatCopies(actionCounts.addCopies)}) \u00b7 Should remove: ${actionCounts.remove.toLocaleString()} authors (${formatCopies(actionCounts.removeCopies)})`;
  } else {
    comparisonActionCountsOutput.textContent = 'Upload a standing-orders list to count authors to add or remove.';
  }
  syncStandingOrdersEvaluationVisibility();

  displayedAuthorRows.forEach(({
    author,
    authorName,
    band,
    bandLabel,
    recommendedCopies,
    currentCopies,
    averageCheckouts,
    missingFromResults
  }) => {
    const row = resultsBody.insertRow();
    if (standingOrdersEvaluationEnabled && band) {
      const bandClass = band === 'Fine' ? 'fine' : band === 'Should add' ? 'add' : 'remove';
      row.classList.add(`standing-order-row--${bandClass}`);
    }

    const authorCell = row.insertCell();
    if (missingFromResults) {
      authorCell.textContent = authorName;
    } else {
      if (analysisSnapshot.enabled &&
          (author.normalization_group_size > 1 || !author.catalog_author)) {
        authorCell.textContent = authorName;
      } else {
        const sourceAuthor = author.source_catalog_author || author.catalog_author;
        addAuthorBooksLink(
          authorCell,
          sourceAuthor,
          authorName,
          selectedLibraries,
          selectedCollections,
          'book-author-link',
          `View books by ${sourceAuthor}`
        );
      }
    }

    const recommendationCell = row.insertCell();
    recommendationCell.className = 'comparison-recommendation-column';
    recommendationCell.hidden = !standingOrdersEvaluationEnabled;
    recommendationCell.textContent = String(recommendedCopies);

    const membershipCell = row.insertCell();
    membershipCell.className = 'comparison-list-column';
    membershipCell.hidden = !standingOrdersEvaluationEnabled || !hasStandingOrderList;
    membershipCell.textContent = String(currentCopies);

    const bandCell = row.insertCell();
    bandCell.className = 'comparison-list-column';
    bandCell.hidden = !standingOrdersEvaluationEnabled || !hasStandingOrderList;
    if (hasStandingOrderList) {
      const bandBadge = document.createElement('span');
      const bandClass = band === 'Fine' ? 'fine' : band === 'Should add' ? 'add' : 'remove';
      bandBadge.className = `standing-order-band standing-order-band--${bandClass}`;
      bandBadge.textContent = bandLabel || band;
      bandCell.appendChild(bandBadge);
    } else {
      bandCell.textContent = '\u2014';
    }

    if (missingFromResults) {
      for (let index = 0; index < 4; index += 1) {
        row.insertCell();
      }
      for (let index = 0; index < 5; index += 1) {
        const cell = row.insertCell();
        cell.className = 'additional-column';
        cell.hidden = !includeAdditionalColumns;
      }
      return;
    }

    const bookCountCell = row.insertCell();
    if (analysisSnapshot.enabled &&
        (author.normalization_group_size > 1 || !author.catalog_author)) {
      bookCountCell.textContent = String(Number.parseInt(author.total_books, 10) || 0);
    } else {
      addBookCountLink(bookCountCell, author.source_catalog_author || author.catalog_author || '', String(Number.parseInt(author.total_books, 10) || 0), selectedLibraries, selectedCollections);
    }
    const totalBooks = Number(author.total_books);
    const totalCheckouts = Number(author.total_charges);
    row.insertCell().textContent = Number.isFinite(totalCheckouts) ? String(totalCheckouts) : '0';
    const windowCheckouts = Number(author.window_checkouts);
    row.insertCell().textContent = Number.isFinite(windowCheckouts) ? String(windowCheckouts) : '0';
    row.insertCell().textContent = averageCheckouts === null ? '\u2014' : averageCheckouts.toFixed(2);

    const createAdditionalCell = () => {
      const cell = row.insertCell();
      cell.className = 'additional-column';
      cell.hidden = !includeAdditionalColumns;
      return cell;
    };
    createAdditionalCell().textContent = String(Number.parseInt(author.available_for_loan, 10) || 0);
    addPercentageBar(createAdditionalCell(), author.percentage_available);

    const totalTurnover = Number.parseFloat(author.total_annual_turnover) || 0;
    createAdditionalCell().textContent = `${totalTurnover.toFixed(1)} charges/year`;

    const averageTurnover = Number.parseFloat(author.avg_annual_turnover) || 0;
    createAdditionalCell().textContent = `${averageTurnover.toFixed(1)} charges/year`;

    const averagePrice = Number.parseFloat(author.avg_price) || 0;
    createAdditionalCell().textContent = `$${averagePrice.toFixed(2)}`;
  });

  updateStandingOrdersStatus(comparisonRows);
  requestParentFrameResize();
}

function updateStandingOrdersStatus(rows) {
  if (!hasStandingOrderList || !standingOrdersEvaluationEnabled) return;

  const counts = rows.reduce((totals, row) => {
    if (row.band === 'Fine') totals.fine += 1;
    if (row.band === 'Should add') totals.add += 1;
    if (row.band === 'Should remove') totals.remove += 1;
    return totals;
  }, { fine: 0, add: 0, remove: 0 });

  const status = document.getElementById('standingOrdersStatus');
  status.classList.remove('is-error');
  const baseRuleSummary = quantityRules
    .map(rule => `${formatCheckoutThreshold(rule.min)}+ \u2192 ${formatCopies(rule.copies)}`)
    .join(', ');
  status.textContent =
    `Standing-order thresholds for ${getAverageCheckoutsLabel()} per held item: ${baseRuleSummary || 'none'}. ` +
    `Minimum ${minimumHeldItems} held items for 4 or 5 copies. Fine: ${counts.fine}; ` +
    `Should add: ${counts.add}; Should remove: ${counts.remove}.`;
}

async function handleStandingOrdersUpload(file) {
  try {
    const entries = await parseStandingOrdersFile(file);
    standingOrderEntries = entries;
    hasStandingOrderList = true;
    normalizationReviewOffset = 0;
    normalizationSnapshotCache = null;

    if (topAuthorsDataLoaded) {
      displayTopAuthorsData(
        currentAuthorsData,
        currentAuthorSort.libraries,
        currentAuthorSort.collections,
        currentAuthorStats.totalAuthors
      );
    } else {
      const status = document.getElementById('standingOrdersStatus');
      status.classList.remove('is-error');
      const totalCopies = entries.reduce((sum, entry) => sum + entry.copies, 0);
      status.textContent = `Loaded ${entries.length} unique standing-order authors (${totalCopies} copies). Waiting for top-author results.`;
    }
  } catch (error) {
    console.error('Error loading standing-orders file:', error);
    const status = document.getElementById('standingOrdersStatus');
    status.classList.add('is-error');
    status.textContent = `File upload failed: ${error.message}`;
  }
}

function downloadTableCsv() {
  if (!topAuthorsDataLoaded) return;

  try {
    const analysisSnapshot = getNormalizationSnapshot();
    const rows = buildStandingOrderComparison(
      analysisSnapshot.authors,
      hasStandingOrderList ? standingOrderEntries : [],
      quantityRules,
      analysisSnapshot.normalizationOptions
    );
    const includeAdditionalColumns = document.getElementById('includeAdditionalColumns').checked;
    const blob = new Blob([`\uFEFF${tableRowsToCsv(rows, {
      includeStandingOrderList: hasStandingOrderList,
      includeAdditionalColumns
    })}`], {
      type: 'text/csv;charset=utf-8;'
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `top-authors${hasStandingOrderList ? '-comparison' : ''}_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    const status = document.getElementById('tableDownloadStatus');
    status.classList.remove('is-error');
    status.textContent = `Downloaded table for ${rows.length} authors.`;
  } catch (error) {
    console.error('Error downloading top-authors table:', error);
    const status = document.getElementById('tableDownloadStatus');
    status.classList.add('is-error');
    status.textContent = `Download failed: ${error.message}`;
  }
}

const BAND_MIN_THRESHOLDS = 3;
const MAX_BAND_THRESHOLDS = 8;
const BAND_MIN_GAP = 0.1;
const DEFAULT_BAND_SCALE_MAX = 20;
let bandSliderMax = DEFAULT_BAND_SCALE_MAX;
let bandSliderAverages = [];
let bandSliderEntries = [];
let bandRefreshTimer = null;

// The slider edits one threshold per non-zero copies value: threshold i is the minimum for i + 1 copies.
function isBandRuleShape(rules) {
  return Array.isArray(rules) &&
    rules.length >= BAND_MIN_THRESHOLDS && rules.length <= MAX_BAND_THRESHOLDS &&
    rules.every((rule, index) => rule.copies === index + 1 &&
      Number.isFinite(rule.min) && rule.min >= 0 &&
      (index === 0 || rule.min > rules[index - 1].min));
}

function normalizeBandRules(rules) {
  const source = isBandRuleShape(rules) ? rules : DEFAULT_QUANTITY_RULES;
  return source.slice(0, 5).map((rule, index) => ({ min: rule.min, copies: index + 1 }));
}

function completeBandRules(rules, legacyThresholds = DEFAULT_STAGE_THREE_THRESHOLDS) {
  const completed = normalizeBandRules(rules);
  while (completed.length < 5) {
    const copies = completed.length + 1;
    const legacyValue = copies === 4
      ? Number(legacyThresholds.four_copy_window_per_item)
      : Number(legacyThresholds.five_copy_window_per_item);
    const defaultValue = DEFAULT_QUANTITY_RULES[copies - 1].min;
    const min = Math.max(
      Number.isFinite(legacyValue) ? legacyValue : defaultValue,
      completed[completed.length - 1].min + BAND_MIN_GAP
    );
    completed.push({ min: Math.round(min * 10) / 10, copies });
  }
  return completed;
}

function getBandThresholds(rules = quantityRules) {
  return normalizeBandRules(rules).map(rule => rule.min);
}

function getBandCopiesList(thresholds = getBandThresholds()) {
  return Array.from({ length: thresholds.length + 1 }, (_, index) => index);
}

// Returns the thresholds with one more band appended midway between the last threshold and the scale max.
function getAverageCheckoutsScaleMax(authors) {
  let highest = 0;
  authors.forEach(author => {
    const average = getAverageCheckouts(author);
    if (average !== null && average > highest) highest = average;
  });
  return highest > 0 ? Math.max(1, Math.ceil(highest)) : DEFAULT_BAND_SCALE_MAX;
}

function getBandCounts(averages, thresholds) {
  const counts = new Array(thresholds.length + 1).fill(0);
  averages.forEach(entry => {
    const average = typeof entry === 'number' ? entry : entry.average;
    const heldItems = typeof entry === 'number' ? Number.MAX_SAFE_INTEGER : entry.heldItems;
    const rules = thresholds.map((min, index) => ({ min, copies: index + 1 }));
    const copies = window.StandingOrders.assignCopies(average, heldItems, rules, minimumHeldItems);
    counts[copies] += 1;
  });
  return counts;
}

function clampBandThreshold(thresholds, index, value, max) {
  const lower = index === 0 ? 0 : Math.min(thresholds[index - 1], max) + BAND_MIN_GAP;
  const upper = index === thresholds.length - 1
    ? max
    : Math.min(thresholds[index + 1], max) - BAND_MIN_GAP;
  const clamped = Math.min(Math.max(value, lower), Math.max(lower, upper));
  return Math.round(clamped * 10) / 10;
}

function refreshStandingOrderResults() {
  if (!topAuthorsDataLoaded) return;
  displayTopAuthorsData(
    currentAuthorsData,
    currentAuthorSort.libraries,
    currentAuthorSort.collections,
    currentAuthorStats.totalAuthors
  );
}

// Bin n counts authors with an average in [n, n+1); the last bin also holds averages equal to max.
function getAverageHistogram(averages, max) {
  const binCount = Math.max(1, Math.ceil(max));
  const bins = new Array(binCount).fill(0);
  averages.forEach(average => {
    if (!Number.isFinite(average) || average < 0) return;
    bins[Math.min(binCount - 1, Math.floor(average))] += 1;
  });
  return bins;
}

function getAxisTickStep(max) {
  if (max <= 20) return 5;
  if (max <= 60) return 10;
  if (max <= 150) return 20;
  return 50;
}

function getBandForValue(value, thresholds) {
  return thresholds.reduce((band, threshold, index) => value >= threshold ? index + 1 : band, 0);
}

function getBarHeightFraction(count, peak, useLog) {
  if (!count || !peak) return 0;
  return useLog ? Math.log1p(count) / Math.log1p(peak) : count / peak;
}

let bandChartBars = [];

function renderBandHistogram(thresholds, rebuild) {
  const chart = document.getElementById('bandSliderChart');
  if (!chart) return;
  const bins = getAverageHistogram(bandSliderAverages, bandSliderMax);
  const peak = Math.max(...bins);
  const logToggle = document.getElementById('bandSliderLog');
  const useLog = Boolean(logToggle && logToggle.checked);

  if (rebuild || bandChartBars.length !== bins.length || bandChartBars[0].parent !== chart) {
    chart.replaceChildren();
    bandChartBars = bins.map((count, index) => {
      const bar = document.createElement('span');
      bar.style.height = `${getBarHeightFraction(count, peak, useLog) * 100}%`;
      bar.title = `${count.toLocaleString()} ${count === 1 ? 'author' : 'authors'} with average checkouts per held item ${index} to under ${index + 1}`;
      chart.appendChild(bar);
      return { element: bar, parent: chart };
    });
  }
  bandChartBars.forEach(({ element }, index) => {
    element.className = `band-slider-bar band-slider-segment--${getBandForValue(index, thresholds)}`;
  });

  const peakLabel = document.getElementById('bandSliderPeak');
  if (peakLabel) peakLabel.textContent = peak > 0 ? peak.toLocaleString() : '';
  const ticks = document.getElementById('bandSliderTicks');
  if (ticks) {
    const step = getAxisTickStep(bandSliderMax);
    const values = [];
    for (let value = 0; value <= bandSliderMax; value += step) values.push(value);
    ticks.replaceChildren(...values.map(value => {
      const tick = document.createElement('span');
      tick.style.left = `${value / bandSliderMax * 100}%`;
      tick.textContent = String(value);
      return tick;
    }));
  }
}

function updateBandSlider(authors) {
  if (authors) {
    bandSliderEntries = authors
      .map(author => ({ average: getAverageCheckouts(author), heldItems: Number(author.total_books) }))
      .filter(entry => entry.average !== null);
    bandSliderAverages = bandSliderEntries.map(entry => entry.average);
    bandSliderMax = Math.max(
      10,
      bandSliderAverages.length ? Math.ceil(Math.max(...bandSliderAverages)) : 20,
      ...getBandThresholds()
    );
  }
  const track = document.getElementById('bandSliderTrack');
  if (!track) return;
  const thresholds = getBandThresholds();
  const bandCopies = getBandCopiesList(thresholds);
  const basisLabel = document.getElementById('standingOrdersBaseRateBasis');
  if (basisLabel) basisLabel.textContent = getAverageCheckoutsLabel();
  const scaleHelpBasis = document.getElementById('standingOrdersThresholdBasis');
  if (scaleHelpBasis) scaleHelpBasis.textContent = getAverageCheckoutsLabel();
  syncBandSliderElements(track, thresholds.length);
  renderBandHistogram(thresholds, Boolean(authors));

  const max = bandSliderMax;
  const positions = thresholds.map(value => Math.min(value, max) / max * 100);
  const edges = [0, ...positions, 100];
  const counts = getBandCounts(bandSliderEntries, thresholds);
  const legend = document.getElementById('bandSliderLegend');
  const legendItems = [];

  bandCopies.forEach((copies, index) => {
    const segment = track.querySelector(`[data-band="${index}"]`);
    if (segment) {
      segment.style.left = `${edges[index]}%`;
      segment.style.width = `${edges[index + 1] - edges[index]}%`;
      segment.textContent = counts[index].toLocaleString();
      segment.title = `${formatCopies(copies)}: ${counts[index].toLocaleString()} authors`;
    }
    const from = index === 0 ? 0 : thresholds[index - 1];
    const to = index === thresholds.length ? null : thresholds[index];
    const range = to === null
      ? `${formatCheckoutThreshold(from)}+`
      : `${formatCheckoutThreshold(from)} to under ${formatCheckoutThreshold(to)}`;
    legendItems.push(
      `${formatCopies(copies)} (average checkouts per held item ${range}): ${counts[index].toLocaleString()} ${counts[index] === 1 ? 'author' : 'authors'}` +
      (copies > 0 ? `, ${(counts[index] * copies).toLocaleString()} copies` : '')
    );
  });

  thresholds.forEach((value, index) => {
    const handle = track.querySelector(`[data-handle="${index}"]`);
    if (!handle) return;
    handle.style.left = `${positions[index]}%`;
    handle.setAttribute('aria-valuemin', '0');
    handle.setAttribute('aria-valuemax', String(max));
    handle.setAttribute('aria-valuenow', String(value));
    handle.setAttribute('aria-valuetext', `${formatCheckoutThreshold(value)} average checkouts per held item for ${formatCopies(index + 1)}`);
    handle.querySelector('.band-slider-bubble').textContent = formatCheckoutThreshold(value);
  });

  const maxLabel = document.getElementById('bandSliderMax');
  if (maxLabel) maxLabel.textContent = formatCheckoutThreshold(max);
  if (legend) {
    legend.replaceChildren(...legendItems.map((text, index) => {
      const item = document.createElement('li');
      const swatch = document.createElement('span');
      swatch.className = `band-slider-swatch band-slider-segment--${index}`;
      swatch.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.textContent = text;
      item.append(swatch, label);
      return item;
    }));
  }
}

const STAGE_THREE_HISTOGRAM_BIN_COUNT = 60;
let stageThreeHistogramValues = [];
let stageThreeHistogramMax = 20;
let stageThreeSliderBuilt = false;

function getStageThreeThresholdValues() {
  return [
    stageThreeThresholds.four_copy_window_per_item,
    stageThreeThresholds.five_copy_window_per_item
  ];
}

function getStageThreeBand(value, thresholds = getStageThreeThresholdValues()) {
  if (value >= thresholds[1]) return 2;
  if (value >= thresholds[0]) return 1;
  return 0;
}

function getStageThreeBandCounts(values, thresholds = getStageThreeThresholdValues()) {
  const counts = [0, 0, 0];
  values.forEach(value => {
    counts[getStageThreeBand(value, thresholds)] += 1;
  });
  return counts;
}

function formatStageThreeThreshold(value) {
  return Number(value).toLocaleString(undefined, { maximumFractionDigits: 1 });
}

function buildStageThreeSlider(track) {
  track.replaceChildren();
  for (let index = 0; index < 3; index += 1) {
    const segment = document.createElement('div');
    segment.className = `band-slider-segment band-slider-segment--${index}`;
    segment.dataset.band = String(index);
    track.appendChild(segment);
  }

  const handleLabels = [
    'Minimum average checkouts per held item for 4 copies',
    'Minimum average checkouts per held item for 5 copies'
  ];
  for (let index = 0; index < 2; index += 1) {
    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'band-slider-handle';
    handle.dataset.handle = String(index);
    handle.setAttribute('role', 'slider');
    handle.setAttribute('aria-label', handleLabels[index]);
    const bubble = document.createElement('span');
    bubble.className = 'band-slider-bubble';
    handle.appendChild(bubble);
    handle.addEventListener('pointerdown', event => {
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      handle.classList.add('is-dragging');
      handle.focus();
    });
    handle.addEventListener('pointermove', event => {
      if (!handle.classList.contains('is-dragging')) return;
      const rect = track.getBoundingClientRect();
      const value = rect.width > 0
        ? (event.clientX - rect.left) / rect.width * stageThreeHistogramMax
        : 0;
      setStageThreeThreshold(index, value);
    });
    const endDrag = () => handle.classList.remove('is-dragging');
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
    handle.addEventListener('keydown', event => {
      const current = getStageThreeThresholdValues()[index];
      const step = event.shiftKey ? 1 : 0.1;
      let next = null;
      if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = current + step;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = current - step;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = stageThreeHistogramMax;
      if (next === null) return;
      event.preventDefault();
      setStageThreeThreshold(index, next);
    });
    track.appendChild(handle);
  }
  stageThreeSliderBuilt = true;
}

function updateStageThreeHistogram(rows) {
  if (rows) {
    stageThreeHistogramValues = rows
      .filter(row => !row.missingFromResults &&
        row.baseCopies > 0 && row.heldItems >= minimumHeldItems)
      .map(row => row.stageThreeAverage)
      .filter(value => Number.isFinite(value) && value >= 0);
  }

  const thresholds = getStageThreeThresholdValues();
  const highest = stageThreeHistogramValues.length ? Math.max(...stageThreeHistogramValues) : 0;
  stageThreeHistogramMax = Math.max(20, Math.ceil(highest), Math.ceil(thresholds[1] + 1));

  const chart = document.getElementById('stageThreeWindowChart');
  if (chart) {
    const bins = new Array(STAGE_THREE_HISTOGRAM_BIN_COUNT).fill(0);
    stageThreeHistogramValues.forEach(value => {
      const bin = Math.min(
        STAGE_THREE_HISTOGRAM_BIN_COUNT - 1,
        Math.floor(value / stageThreeHistogramMax * STAGE_THREE_HISTOGRAM_BIN_COUNT)
      );
      bins[bin] += 1;
    });
    const peak = Math.max(0, ...bins);
    chart.replaceChildren(...bins.map((count, index) => {
      const bar = document.createElement('span');
      const minimumValue = index / STAGE_THREE_HISTOGRAM_BIN_COUNT * stageThreeHistogramMax;
      const maximumValue = (index + 1) / STAGE_THREE_HISTOGRAM_BIN_COUNT * stageThreeHistogramMax;
      bar.className = `band-slider-bar band-slider-segment--${getStageThreeBand(minimumValue, thresholds)}`;
      bar.style.height = `${getBarHeightFraction(count, peak, false) * 100}%`;
      bar.title = `${count.toLocaleString()} ${count === 1 ? 'author' : 'authors'} from Step 2 in ${formatStageThreeThreshold(minimumValue)} to under ${formatStageThreeThreshold(maximumValue)} checkouts per held item`;
      return bar;
    }));
    const peakLabel = document.getElementById('stageThreeWindowPeak');
    if (peakLabel) peakLabel.textContent = peak > 0 ? `${peak.toLocaleString()} ${peak === 1 ? 'author' : 'authors'}` : '';
  }

  const track = document.getElementById('stageThreeThresholdTrack');
  if (!track) return;
  if (!stageThreeSliderBuilt) buildStageThreeSlider(track);

  const positions = thresholds.map(value =>
    Math.min(value, stageThreeHistogramMax) / stageThreeHistogramMax * 100
  );
  const edges = [0, ...positions, 100];
  const counts = getStageThreeBandCounts(stageThreeHistogramValues, thresholds);
  for (let index = 0; index < 3; index += 1) {
    const segment = track.querySelector(`[data-band="${index}"]`);
    if (segment) {
      segment.style.left = `${edges[index]}%`;
      segment.style.width = `${edges[index + 1] - edges[index]}%`;
      segment.textContent = counts[index].toLocaleString();
    }
  }
  thresholds.forEach((value, index) => {
    const handle = track.querySelector(`[data-handle="${index}"]`);
    if (!handle) return;
    handle.style.left = `${positions[index]}%`;
    handle.setAttribute('aria-valuemin', '0');
    handle.setAttribute('aria-valuemax', String(stageThreeHistogramMax));
    handle.setAttribute('aria-valuenow', String(value));
    handle.setAttribute('aria-valuetext',
      `${formatStageThreeThreshold(value)} checkouts per held item for ${index === 0 ? '4' : '5'} copies using ${getAverageCheckoutsLabel()}`);
    handle.querySelector('.band-slider-bubble').textContent = formatStageThreeThreshold(value);
  });

  const maxLabel = document.getElementById('stageThreeWindowMax');
  if (maxLabel) maxLabel.textContent = formatStageThreeThreshold(stageThreeHistogramMax);
  const ticks = document.getElementById('stageThreeWindowTicks');
  if (ticks) {
    const step = getAxisTickStep(stageThreeHistogramMax);
    const values = [];
    for (let value = 0; value <= stageThreeHistogramMax; value += step) values.push(value);
    ticks.replaceChildren(...values.map(value => {
      const tick = document.createElement('span');
      tick.style.left = `${value / stageThreeHistogramMax * 100}%`;
      tick.textContent = String(value);
      return tick;
    }));
  }
  const legend = document.getElementById('stageThreeThresholdLegend');
  if (legend) {
    const labels = [
      `Keep Step 2 quantity: ${counts[0].toLocaleString()} authors`,
      `4 copies at ${formatStageThreeThreshold(thresholds[0])}+: ${counts[1].toLocaleString()} authors`,
      `5 copies at ${formatStageThreeThreshold(thresholds[1])}+: ${counts[2].toLocaleString()} authors`
    ];
    legend.replaceChildren(...labels.map((text, index) => {
      const item = document.createElement('li');
      const swatch = document.createElement('span');
      swatch.className = `band-slider-swatch band-slider-segment--${index}`;
      swatch.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.textContent = text;
      item.append(swatch, label);
      return item;
    }));
  }
}

function applyStageThreeThresholds(thresholds) {
  stageThreeThresholds = {
    four_copy_window_per_item: thresholds[0],
    five_copy_window_per_item: thresholds[1]
  };
  saveStageThreeThresholds(window.localStorage, stageThreeThresholds);
  scheduleQuantityRulesSave();
  updateStageThreeHistogram();
  clearTimeout(bandRefreshTimer);
  bandRefreshTimer = setTimeout(refreshStandingOrderResults, 150);
}

function setStageThreeThreshold(index, value) {
  const thresholds = getStageThreeThresholdValues();
  const next = clampBandThreshold(thresholds, index, value, stageThreeHistogramMax);
  if (next === thresholds[index]) return;
  thresholds[index] = next;
  applyStageThreeThresholds(thresholds);
}

function setupStageThreeThresholdControls() {
  const resetButton = document.getElementById('resetStageThreeThresholds');
  if (resetButton) {
    resetButton.addEventListener('click', () => {
      applyStageThreeThresholds([
        DEFAULT_STAGE_THREE_THRESHOLDS.four_copy_window_per_item,
        DEFAULT_STAGE_THREE_THRESHOLDS.five_copy_window_per_item
      ]);
    });
  }
}

function setupMinimumHeldItemsInput() {
  const minimumInput = document.getElementById('minimumHeldItems');
  if (minimumInput) {
    minimumInput.value = String(minimumHeldItems);
    minimumInput.addEventListener('change', () => {
      const value = Number(minimumInput.value);
      if (!Number.isSafeInteger(value) || value < 1) {
        minimumInput.value = String(minimumHeldItems);
        const status = document.getElementById('minimumHeldItemsStatus');
        if (status) status.textContent = 'Minimum held items must be a positive whole number.';
        return;
      }
      minimumHeldItems = value;
      saveMinimumHeldItems(window.localStorage, value);
      scheduleQuantityRulesSave();
      const status = document.getElementById('minimumHeldItemsStatus');
      if (status) status.textContent = `Authors need at least ${value} held ${value === 1 ? 'item' : 'items'} to receive 4 or 5 copies.`;
      if (topAuthorsDataLoaded) {
        displayTopAuthorsData(
          currentAuthorsData,
          currentAuthorSort.libraries,
          currentAuthorSort.collections,
          currentAuthorStats.totalAuthors
        );
      }
    });
  }
}

function applyBandThresholds(thresholds) {
  quantityRules = thresholds.map((min, index) => ({ min, copies: index + 1 }));
  saveQuantityRules(window.localStorage, quantityRules);
  scheduleQuantityRulesSave();
  updateBandSlider();
  clearTimeout(bandRefreshTimer);
  bandRefreshTimer = setTimeout(refreshStandingOrderResults, 150);
}

function setQuantityRulesSyncStatus(message, isError = false) {
  const status = document.getElementById('standingOrdersThresholdStatus');
  if (!status) return;
  status.textContent = message;
  if (status.classList) {
    status.classList.toggle('is-error', isError);
  }
}

async function loadQuantityRulesFromEndpoint() {
  const response = await fetch(STANDING_ORDERS_THRESHOLDS_ENDPOINT, { cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`Threshold request failed (${response.status})`);
  }

  const payload = await response.json();
  if (!payload || payload.success !== true || !Array.isArray(payload.thresholds)) {
    throw new Error('Threshold response has an invalid format');
  }
  const rules = sanitizeQuantityRules(payload.thresholds.map(tier => ({
    min: Number(tier && tier.checkout_threshold),
    copies: Number(tier && tier.order_quantity)
  })));
  if (!isBandRuleShape(rules) || rules.length < 3) {
    throw new Error('Shared base thresholds do not contain valid, sequential tiers');
  }
  const parsedStageTwo = Array.isArray(payload.stageTwoThresholds)
    ? Object.fromEntries(payload.stageTwoThresholds.map(row => [row.condition_key, row.checkout_threshold]))
    : null;
  const stageTwo = parsedStageTwo ? sanitizeStageTwoThresholds(parsedStageTwo) : null;
  if (parsedStageTwo && !stageTwo) {
    throw new Error('Shared Stage 2 thresholds are invalid');
  }
  const parsedStageThree = Array.isArray(payload.stageThreeThresholds)
    ? Object.fromEntries(payload.stageThreeThresholds.map(row => [row.condition_key, row.checkout_threshold]))
    : null;
  const stageThree = parsedStageThree ? sanitizeStageThreeThresholds(parsedStageThree) : null;
  if (parsedStageThree && !stageThree) {
    throw new Error('Shared Step 3 thresholds are invalid');
  }
  let minimumItems = null;
  if (payload.minimumHeldItems !== undefined) {
    minimumItems = Number(payload.minimumHeldItems);
    if (!Number.isSafeInteger(minimumItems) || minimumItems < 1) {
      throw new Error('Shared minimum held-items setting is invalid');
    }
  }
  return {
    rules: completeBandRules(rules, stageThree || DEFAULT_STAGE_THREE_THRESHOLDS),
    stageTwo,
    stageThree,
    minimumItems
  };
}

function scheduleQuantityRulesSave() {
  const saveVersion = ++quantityRulesSaveVersion;
  setQuantityRulesSyncStatus('Saving shared thresholds...');
  clearTimeout(quantityRulesSaveTimer);
  quantityRulesSaveTimer = setTimeout(() => {
    const thresholds = quantityRules.map(rule => ({
      checkout_threshold: rule.min,
      order_quantity: rule.copies
    }));
    const stageTwoThresholdRows = Object.entries(stageTwoThresholds).map(([condition_key, checkout_threshold]) => ({
      condition_key,
      checkout_threshold
    }));
    const stageThreeThresholdRows = Object.entries(stageThreeThresholds).map(([condition_key, checkout_threshold]) => ({
      condition_key,
      checkout_threshold
    }));
    quantityRulesSaveQueue = quantityRulesSaveQueue.then(async () => {
        try {
          const response = await fetch(STANDING_ORDERS_THRESHOLDS_ENDPOINT, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              thresholds,
              stageTwoThresholds: stageTwoThresholdRows,
              stageThreeThresholds: stageThreeThresholdRows,
              minimumHeldItems
            })
          });
          if (!response.ok) {
            throw new Error(`Threshold save failed (${response.status})`);
          }
          const payload = await response.json();
          if (!payload || payload.success !== true) {
            throw new Error('Threshold save returned an invalid response');
          }
          if (saveVersion === quantityRulesSaveVersion) {
            setQuantityRulesSyncStatus('Shared thresholds saved.');
          }
        } catch (error) {
          console.error('Unable to save shared standing-order thresholds:', error);
          if (saveVersion === quantityRulesSaveVersion) {
            setQuantityRulesSyncStatus(`Unable to save shared thresholds: ${error.message}`, true);
          }
        }
      });
  }, QUANTITY_RULES_SAVE_DELAY_MS);
}

function setBandThreshold(index, value) {
  const thresholds = getBandThresholds().map(threshold => Math.min(threshold, bandSliderMax));
  const next = clampBandThreshold(thresholds, index, value, bandSliderMax);
  if (next === thresholds[index] && thresholds[index] === getBandThresholds()[index]) return;
  thresholds[index] = next;
  applyBandThresholds(thresholds);
}

let bandBuiltThresholdCount = 0;

function buildBandSliderElements(track, thresholdCount) {
  track.replaceChildren();
  for (let index = 0; index <= thresholdCount; index += 1) {
    const segment = document.createElement('div');
    segment.className = `band-slider-segment band-slider-segment--${index}`;
    segment.dataset.band = String(index);
    track.appendChild(segment);
  }

  const valueFromPointer = event => {
    const rect = track.getBoundingClientRect();
    return rect.width > 0 ? (event.clientX - rect.left) / rect.width * bandSliderMax : 0;
  };

  for (let index = 0; index < thresholdCount; index += 1) {
    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'band-slider-handle';
    handle.dataset.handle = String(index);
    handle.setAttribute('role', 'slider');
    handle.setAttribute('aria-label', `Average checkouts per held item needed for ${formatCopies(index + 1)}`);
    const bubble = document.createElement('span');
    bubble.className = 'band-slider-bubble';
    handle.appendChild(bubble);

    handle.addEventListener('pointerdown', event => {
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      handle.classList.add('is-dragging');
      handle.focus();
    });
    handle.addEventListener('pointermove', event => {
      if (!handle.classList.contains('is-dragging')) return;
      setBandThreshold(index, valueFromPointer(event));
    });
    const endDrag = () => handle.classList.remove('is-dragging');
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
    handle.addEventListener('keydown', event => {
      const current = Math.min(getBandThresholds()[index], bandSliderMax);
      const step = event.shiftKey ? 1 : 0.1;
      let next = null;
      if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = current + step;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = current - step;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = bandSliderMax;
      if (next === null) return;
      event.preventDefault();
      setBandThreshold(index, next);
    });
    track.appendChild(handle);
  }
  bandBuiltThresholdCount = thresholdCount;
}

function syncBandSliderElements(track, thresholdCount) {
  if (bandBuiltThresholdCount !== thresholdCount) buildBandSliderElements(track, thresholdCount);
}

async function setupQuantityRulesEditor() {
  stageTwoThresholds = loadStageTwoThresholds(window.localStorage);
  stageThreeThresholds = loadStageThreeThresholds(window.localStorage);
  minimumHeldItems = loadMinimumHeldItems(window.localStorage);
  quantityRules = completeBandRules(loadQuantityRules(window.localStorage), stageThreeThresholds);
  setQuantityRulesSyncStatus('Loading shared thresholds...');
  try {
    const sharedRules = await loadQuantityRulesFromEndpoint();
    if (sharedRules.stageTwo) stageTwoThresholds = sharedRules.stageTwo;
    if (sharedRules.stageThree) stageThreeThresholds = sharedRules.stageThree;
    if (sharedRules.minimumItems !== null) minimumHeldItems = sharedRules.minimumItems;
    quantityRules = completeBandRules(sharedRules.rules, stageThreeThresholds);
    saveQuantityRules(window.localStorage, quantityRules);
    saveStageTwoThresholds(window.localStorage, stageTwoThresholds);
    saveStageThreeThresholds(window.localStorage, stageThreeThresholds);
    saveMinimumHeldItems(window.localStorage, minimumHeldItems);
    setQuantityRulesSyncStatus('Shared thresholds loaded.');
  } catch (error) {
    console.error('Unable to load shared standing-order thresholds:', error);
    setQuantityRulesSyncStatus(`Unable to load shared thresholds. Using this browser's saved tiers: ${error.message}`, true);
  }

  const track = document.getElementById('bandSliderTrack');
  if (!track) return;
  updateBandSlider();

  const logToggle = document.getElementById('bandSliderLog');
  if (logToggle) {
    logToggle.addEventListener('change', () => renderBandHistogram(getBandThresholds(), true));
  }

  const resetButton = document.getElementById('resetQuantityRules');
  if (resetButton) {
    resetButton.addEventListener('click', () => {
      applyBandThresholds(getBandThresholds(DEFAULT_QUANTITY_RULES));
    });
  }

  setupMinimumHeldItemsInput();
}

async function handleLogout() {
  try {
    const response = await fetch('/api/logout', { method: 'POST' });
    if (response.ok) {
      window.location.href = '/login.html';
      return;
    }
    throw new Error(`Logout request failed (${response.status})`);
  } catch (error) {
    console.error('Error logging out:', error);
    alert('Error logging out. Please try again.');
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  const params = new URLSearchParams(window.location.search);
  const initialBasisSelect = document.getElementById('averageCheckoutBasis');
  if (initialBasisSelect) {
    initialBasisSelect.value = averageCheckoutBasis;
  }
  const initialYearsInput = document.getElementById('checkoutHistoryYears');
  if (initialYearsInput) {
    initialYearsInput.value = String(currentAuthorSort.checkoutYears);
  }
  const initialIgnoreNewerTitles = document.getElementById('ignoreNewerTitles');
  if (initialIgnoreNewerTitles) {
    initialIgnoreNewerTitles.checked = StandingOrders.DEFAULT_RECOMMENDATION_INPUTS.ignoreNewerTitles;
  }
  const initialOnlyItemsAddedWithinWindow = document.getElementById('onlyItemsAddedWithinWindow');
  if (initialOnlyItemsAddedWithinWindow) {
    initialOnlyItemsAddedWithinWindow.checked =
      StandingOrders.DEFAULT_RECOMMENDATION_INPUTS.onlyItemsAddedWithinWindow;
  }
  syncStandingOrdersEvaluationVisibility();

  const filterToggle = document.getElementById('topAuthorsFilterToggle');
  const filterContent = document.getElementById('topAuthorsFilterContent');
  if (filterToggle && filterContent) {
    const chevron = filterToggle.querySelector('.top-authors-filter-chevron');
    const label = filterToggle.querySelector('span:last-child');
    filterToggle.addEventListener('click', () => {
      const expanded = filterToggle.getAttribute('aria-expanded') === 'true';
      filterToggle.setAttribute('aria-expanded', String(!expanded));
      filterContent.hidden = expanded;
      if (chevron) chevron.textContent = expanded ? '\u25b6' : '\u25bc';
      if (label) label.textContent = expanded ? 'Show filters' : 'Hide filters';
      requestParentFrameResize();
    });
  }

  const backButton = document.getElementById('backToMainBtn');
  if (backButton) backButton.addEventListener('click', () => { window.location.href = '/'; });

  const evaluateStandingOrdersButton = document.getElementById('evaluateStandingOrdersBtn');
  if (evaluateStandingOrdersButton) {
    evaluateStandingOrdersButton.addEventListener('click', () => {
      standingOrdersEvaluationEnabled = !standingOrdersEvaluationEnabled;
      syncStandingOrdersEvaluationVisibility();
      if (topAuthorsDataLoaded) {
        displayTopAuthorsData(
          currentAuthorsData,
          currentAuthorSort.libraries,
          currentAuthorSort.collections,
          currentAuthorStats.totalAuthors
        );
      } else {
        requestParentFrameResize();
      }
    });
  }

  const logoutButton = document.getElementById('logoutBtn');
  if (logoutButton) logoutButton.addEventListener('click', handleLogout);

  const uploadButton = document.getElementById('uploadStandingOrdersBtn');
  const csvInput = document.getElementById('standingOrdersCsvInput');
  if (uploadButton && csvInput) {
    uploadButton.addEventListener('click', () => csvInput.click());
    csvInput.addEventListener('change', async event => {
      const input = event.currentTarget;
      const file = input.files && input.files[0];
      if (!file) return;
      await handleStandingOrdersUpload(file);
      input.value = '';
      requestParentFrameResize();
    });
  }

  const downloadButton = document.getElementById('downloadTableBtn');
  if (downloadButton) downloadButton.addEventListener('click', downloadTableCsv);

  await setupQuantityRulesEditor();

  const normalizeAuthorNamesCheckbox = document.getElementById('normalizeAuthorNames');
  if (normalizeAuthorNamesCheckbox) {
    normalizeAuthorNamesCheckbox.addEventListener('change', () => {
      normalizationReviewOffset = 0;
      normalizationSnapshotCache = null;
      if (topAuthorsDataLoaded) {
        displayTopAuthorsData(
          currentAuthorsData,
          currentAuthorSort.libraries,
          currentAuthorSort.collections,
          currentAuthorStats.totalAuthors
        );
      } else if (normalizeAuthorNamesCheckbox.checked) {
        try {
          normalizationAliasState = window.TopAuthorsNormalization.loadAliasState(window.localStorage);
        } catch (error) {
          const status = document.getElementById('normalizationStatus');
          status.textContent = `Name normalization settings could not be loaded: ${error.message}`;
          status.classList.add('is-error');
          normalizeAuthorNamesCheckbox.checked = false;
        }
      }
    });
  }

  const previousNormalizationCandidates = document.getElementById('normalizationReviewPrevious');
  const nextNormalizationCandidates = document.getElementById('normalizationReviewNext');
  const approveAllNormalizationButton = document.getElementById('approveAllNormalizationMatches');
  if (approveAllNormalizationButton) {
    approveAllNormalizationButton.addEventListener('click', approveAllNormalizationMatches);
  }
  if (previousNormalizationCandidates && nextNormalizationCandidates) {
    previousNormalizationCandidates.addEventListener('click', () => {
      normalizationReviewOffset = Math.max(
        0,
        normalizationReviewOffset - window.TopAuthorsNormalization.MAX_REVIEW_CANDIDATES
      );
      normalizationSnapshotCache = null;
      if (topAuthorsDataLoaded) {
        displayTopAuthorsData(
          currentAuthorsData,
          currentAuthorSort.libraries,
          currentAuthorSort.collections,
          currentAuthorStats.totalAuthors
        );
      }
    });
    nextNormalizationCandidates.addEventListener('click', () => {
      normalizationReviewOffset += window.TopAuthorsNormalization.MAX_REVIEW_CANDIDATES;
      normalizationSnapshotCache = null;
      if (topAuthorsDataLoaded) {
        displayTopAuthorsData(
          currentAuthorsData,
          currentAuthorSort.libraries,
          currentAuthorSort.collections,
          currentAuthorStats.totalAuthors
        );
      }
    });
  }

  const additionalColumnsCheckbox = document.getElementById('includeAdditionalColumns');
  if (additionalColumnsCheckbox) {
    additionalColumnsCheckbox.addEventListener('change', () => {
      document.querySelectorAll('#authorsResultsTable .additional-column').forEach(column => {
        column.hidden = !additionalColumnsCheckbox.checked;
      });
      requestParentFrameResize();
    });
  }

  const ignoreNewerTitlesCheckbox = document.getElementById('ignoreNewerTitles');
  if (ignoreNewerTitlesCheckbox) {
    ignoreNewerTitlesCheckbox.addEventListener('change', loadTopAuthorsWithSort);
  }
  const onlyItemsAddedWithinWindowCheckbox = document.getElementById('onlyItemsAddedWithinWindow');
  if (onlyItemsAddedWithinWindowCheckbox) {
    onlyItemsAddedWithinWindowCheckbox.addEventListener('change', loadTopAuthorsWithSort);
  }
  const checkoutHistoryYearsInput = document.getElementById('checkoutHistoryYears');
  if (checkoutHistoryYearsInput) {
    checkoutHistoryYearsInput.addEventListener('change', loadTopAuthorsWithSort);
  }
  const averageCheckoutBasisSelect = document.getElementById('averageCheckoutBasis');
  if (averageCheckoutBasisSelect) {
    averageCheckoutBasisSelect.addEventListener('change', () => {
      averageCheckoutBasis = averageCheckoutBasisSelect.value === 'window' ? 'window' : 'total';
      if (topAuthorsDataLoaded) {
        displayTopAuthorsData(
          currentAuthorsData,
          currentAuthorSort.libraries,
          currentAuthorSort.collections,
          currentAuthorStats.totalAuthors
        );
      }
    });
  }

  const themeButton = document.getElementById('themeToggleBtn');
  if (themeButton) {
    applyTheme(document.documentElement.getAttribute('data-theme'));
    themeButton.addEventListener('click', () => {
      const nextTheme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(nextTheme);
      try {
        localStorage.setItem('collection-paradise-theme', nextTheme);
      } catch (error) {
        console.warn('Unable to save theme preference:', error);
      }
    });
  }

  try {
    await loadFilterOptions();
    setupAuthorTableSorting();
    await loadTopAuthorsWithSort();
  } catch (error) {
    console.error('Error loading top authors data:', error);
    document.getElementById('authorsResultsInfo').textContent = 'Error loading top authors data. See console for details.';
  }

  window.addEventListener('resize', requestParentFrameResize);
  window.addEventListener('load', requestParentFrameResize);
  window.addEventListener('message', event => {
    if (event.data && event.data.type === 'request-frame-resize') {
      requestParentFrameResize();
    }
  });

  if (params.get('embed') === '1') {
    requestParentFrameResize();
    setTimeout(requestParentFrameResize, 100);
  }
});
