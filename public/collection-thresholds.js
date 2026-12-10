let allRows = [];
let metrics = [];
let libraries = [];
let collections = [];

let currentMetric = '';
let selectedLibraries = null;
let selectedCollections = null;

const FIELD_THRESHOLD = 'threshold_value';
const FIELD_METRIC_VALUE = 'metric_value';
let currentField = FIELD_THRESHOLD;

let activeCell = null;
let visibleCellGrid = [];
let isSaving = false;
let isLoading = false;
let isManagingCollections = false;
let isCsvBusy = false;

const CSV_FIELDS = ['id', 'metric', 'collection', 'library', 'threshold_value', 'metric_value'];

const dirty = new Map();

function isBusy() {
  return isSaving || isLoading || isManagingCollections || isCsvBusy;
}

function isEmbedded() {
  try {
    return window.self !== window.top && new URLSearchParams(window.location.search).get('embed') === '1';
  } catch (_error) {
    return false;
  }
}

function navigateToMainMenu() {
  if (isEmbedded()) {
    window.parent.postMessage({
      type: 'embedded-tab-navigation',
      interfaceName: 'appdata',
      tabId: 'appDataLibraryCapacityBtn'
    }, '*');
    return;
  }

  window.location.href = '/';
}

function rowKey(metric, collection, library) {
  return JSON.stringify([metric, collection, library]);
}

function dirtyKey(metric, collection, library, field) {
  return JSON.stringify([metric, collection, library, field]);
}

function parseDirtyKey(value) {
  const [metric, collection, library, field] = JSON.parse(value);
  return { metric, collection, library, field };
}

let lastReportedFrameHeight = 0;

function notifyParentFrameHeight() {
  if (window === window.parent) return;

  const root = document.documentElement || document.body;
  const body = document.body;
  const height = Math.max(
    root ? root.scrollHeight : 0,
    body ? body.scrollHeight : 0,
    root ? root.offsetHeight : 0,
    body ? body.offsetHeight : 0
  );

  if (!height) return;

  const nextHeight = Math.ceil(height);
  if (Math.abs(nextHeight - lastReportedFrameHeight) < 12) return;

  lastReportedFrameHeight = nextHeight;
  window.parent.postMessage({
    type: 'resize-embedded-frame',
    frameId: 'appDataCollectionThresholdsFrame',
    height: nextHeight,
  }, '*');
}

function setStatus(message) {
  const statusEl = document.getElementById('statusMsg');
  statusEl.textContent = message;
}

async function handleLogout() {
  try {
    const response = await fetch('/api/logout', { method: 'POST' });
    if (response.ok) {
      window.location.href = '/login.html';
    }
  } catch (error) {
    console.error('Error logging out:', error);
    alert('Error logging out. Please try again.');
  }
}

function getRow(metric, collection, library) {
  return allRows.find((r) => r.metric === metric && r.collection === collection && r.library === library);
}

function buildLookups() {
  metrics = [...new Set(allRows.map((r) => r.metric))].sort();
  libraries = [...new Set(allRows.map((r) => r.library))].sort();
  collections = [...new Set(allRows.map((r) => r.collection))].sort();
}

function getBaseValue(metric, collection, library, field) {
  const row = getRow(metric, collection, library);
  if (!row) {
    return null;
  }

  if (field === FIELD_METRIC_VALUE) {
    return row.metric_value === null || row.metric_value === undefined
      ? null
      : Number(row.metric_value);
  }

  return Number(row.threshold_value);
}

function getCurrentValue(metric, collection, library, field) {
  const key = dirtyKey(metric, collection, library, field);
  return dirty.has(key) ? dirty.get(key) : getBaseValue(metric, collection, library, field);
}

function syncMetricSelect() {
  const select = document.getElementById('metricSelect');
  select.innerHTML = '';

  for (const metric of metrics) {
    const option = document.createElement('option');
    option.value = metric;
    option.textContent = metric;
    select.appendChild(option);
  }

  if (!metrics.includes(currentMetric)) {
    currentMetric = metrics.length > 0 ? metrics[0] : '';
  }

  select.value = currentMetric;
}

function getSelectedValues(values, selection) {
  return selection === null ? values : values.filter((value) => selection.has(value));
}

function populateFilterMenu(prefix, values, allLabel) {
  const container = document.getElementById(prefix + 'Options');
  container.innerHTML = '';

  for (const value of [null, ...values]) {
    const label = document.createElement('label');
    label.className = 'threshold-filter-option';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    if (value === null) {
      checkbox.dataset.filterAll = 'true';
    } else {
      checkbox.value = value;
    }
    const text = document.createElement('span');
    text.textContent = value === null ? allLabel : value;
    label.appendChild(checkbox);
    label.appendChild(text);
    container.appendChild(label);
  }
}

function syncFilterMenu(prefix, values, selection) {
  const selected = getSelectedValues(values, selection);
  const allSelected = values.length > 0 && selected.length === values.length;
  const summary = selected.length === 0 ? 'None'
    : allSelected ? 'All'
      : selected.length === 1 ? selected[0] : selected.length + ' selected';
  document.getElementById(prefix + 'Summary').textContent = summary;

  document.getElementById(prefix + 'Options').querySelectorAll('input[type="checkbox"]').forEach((checkbox) => {
    const isAll = checkbox.dataset.filterAll === 'true';
    checkbox.checked = isAll ? allSelected : selection === null || selection.has(checkbox.value);
    checkbox.indeterminate = isAll && selected.length > 0 && !allSelected;
    checkbox.disabled = isBusy() || values.length === 0;
  });
}

function syncFilters() {
  syncFilterMenu('libraryFilter', libraries, selectedLibraries);
  syncFilterMenu('collectionFilter', collections, selectedCollections);
  syncCollectionControls();
}

function syncCollectionControls() {
  const busy = isBusy();
  const selected = getSelectedValues(libraries, selectedLibraries);
  document.getElementById('newCollectionMetric').textContent = currentMetric || '-';
  const libraryContext = document.getElementById('newCollectionLibraries');
  libraryContext.textContent = selected.length === 0 ? 'None'
    : selected.length <= 3 ? selected.join(', ') : selected.length + ' selected';
  libraryContext.title = selected.join(', ');

  for (const id of ['newCollectionName', 'newCollectionTarget', 'newCollectionMetricValue', 'deleteCollectionSelect']) {
    document.getElementById(id).disabled = busy;
  }
  document.getElementById('addCollectionBtn').disabled = busy || !currentMetric || selected.length === 0;
  document.getElementById('deleteCollectionBtn').disabled = busy || collections.length <= 1 || !document.getElementById('deleteCollectionSelect').value;
  const notice = document.getElementById('collectionDeleteNotice');
  notice.hidden = collections.length !== 1;
  notice.textContent = collections.length === 1 ? 'The last collection cannot be deleted. Add a replacement collection first.' : '';
}

function refreshDataView() {
  buildLookups();
  syncMetricSelect();
  if (selectedLibraries !== null) {
    selectedLibraries = new Set(libraries.filter((library) => selectedLibraries.has(library)));
  }
  if (selectedCollections !== null) {
    selectedCollections = new Set(collections.filter((collection) => selectedCollections.has(collection)));
  }
  populateFilterMenu('libraryFilter', libraries, 'All libraries');
  populateFilterMenu('collectionFilter', collections, 'All collections');

  const deleteSelect = document.getElementById('deleteCollectionSelect');
  const previous = deleteSelect.value;
  deleteSelect.innerHTML = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = 'Select a collection';
  deleteSelect.appendChild(placeholder);
  for (const collection of collections) {
    const option = document.createElement('option');
    option.value = collection;
    option.textContent = collection;
    deleteSelect.appendChild(option);
  }
  deleteSelect.value = collections.includes(previous) ? previous : '';
  syncFilters();
  renderTable();
  window.setTimeout(notifyParentFrameHeight, 50);
}

function commitActiveCell() {
  if (!activeCell) return true;
  if (activeCell.dataset.invalid === 'true') {
    setStatus('Invalid value. Correct the active cell before continuing.');
    return false;
  }
  const { metric, collection, library, field } = activeCell.dataset;
  const result = applyCellValue(activeCell, metric, collection, library, field, activeCell.textContent);
  if (!result.ok) {
    setStatus('Invalid value. Correct the active cell before continuing.');
  }
  return result.ok;
}

function handleFilterChange(dimension, event) {
  const checkbox = event.target;
  if (!checkbox.matches('input[type="checkbox"]')) return;
  if (isBusy() || !commitActiveCell()) {
    syncFilters();
    return;
  }

  const values = dimension === 'library' ? libraries : collections;
  const selection = dimension === 'library' ? selectedLibraries : selectedCollections;
  let nextSelection;
  if (checkbox.dataset.filterAll === 'true') {
    nextSelection = checkbox.checked ? null : new Set();
  } else {
    nextSelection = new Set(getSelectedValues(values, selection));
    if (checkbox.checked) {
      nextSelection.add(checkbox.value);
    } else {
      nextSelection.delete(checkbox.value);
    }
    if (nextSelection.size === values.length) nextSelection = null;
  }

  if (dimension === 'library') {
    selectedLibraries = nextSelection;
  } else {
    selectedCollections = nextSelection;
  }
  syncFilters();
  renderTable();
  window.setTimeout(notifyParentFrameHeight, 50);
}

function setActiveCell(cell) {
  if (activeCell) {
    activeCell.style.outline = '';
    activeCell.style.outlineOffset = '';
  }

  activeCell = cell;

  if (activeCell) {
    activeCell.style.outline = '2px solid #2563eb';
    activeCell.style.outlineOffset = '-2px';
  }
}

function updateCellDirtyStyle(cell, isDirty) {
  if (isDirty) {
    cell.style.background = 'rgba(245, 158, 11, 0.12)';
    cell.style.boxShadow = 'inset 0 0 0 2px #f59e0b';
    return;
  }

  cell.style.background = '';
  cell.style.boxShadow = '';
}

function updateCellDisplay(cell, value) {
  cell.textContent = value === null ? '' : String(value);
}

function applyCellValue(cell, metric, collection, library, field, rawValue, options = {}) {
  const baseValue = getBaseValue(metric, collection, library, field);
  const key = dirtyKey(metric, collection, library, field);
  const value = String(rawValue ?? '').trim();
  let nextValue;

  if (value === '' && !getRow(metric, collection, library)) {
    cell.dataset.invalid = 'false';
    dirty.delete(key);
    updateCellDisplay(cell, null);
    updateCellDirtyStyle(cell, false);
    return { ok: true };
  }

  if (field === FIELD_METRIC_VALUE && value === '') {
    nextValue = null;
  } else {
    if (value === '') {
      cell.dataset.invalid = 'true';
      if (!options.silent) {
        alert('Target value must be an integer.');
      }
      updateCellDisplay(cell, getCurrentValue(metric, collection, library, field));
      return { ok: false };
    }

    nextValue = Number(value);
    const fieldLabel = field === FIELD_METRIC_VALUE ? 'Metric value' : 'Target value';

    if (!Number.isInteger(nextValue) || nextValue < -2147483648 || nextValue > 2147483647) {
      cell.dataset.invalid = 'true';
      if (!options.silent) {
        alert(fieldLabel + ' must be a 32-bit integer' + (field === FIELD_METRIC_VALUE ? ' or blank for null.' : '.'));
      }
      updateCellDisplay(cell, getCurrentValue(metric, collection, library, field));
      return { ok: false };
    }
  }

  cell.dataset.invalid = 'false';
  if (nextValue === baseValue) {
    dirty.delete(key);
  } else {
    dirty.set(key, nextValue);
  }

  updateCellDisplay(cell, nextValue);
  updateCellDirtyStyle(cell, dirty.has(key));
  return { ok: true };
}

function handleGridPaste(event) {
  if (isBusy()) {
    event.preventDefault();
    return;
  }
  if (!event.clipboardData) {
    return;
  }

  const source = event.currentTarget;
  const startRow = Number(source.dataset.rowIndex);
  const startCol = Number(source.dataset.colIndex);
  const field = source.dataset.field;
  const metric = source.dataset.metric;
  const text = event.clipboardData.getData('text/plain');

  if (!text) {
    return;
  }

  event.preventDefault();

  const matrix = text
    .replace(/\r/g, '')
    .split('\n')
    .filter((line, index, all) => !(index === all.length - 1 && line === ''))
    .map((line) => line.split('\t'));

  let appliedCount = 0;
  let invalidCount = 0;

  for (let r = 0; r < matrix.length; r += 1) {
    for (let c = 0; c < matrix[r].length; c += 1) {
      const targetRow = startRow + r;
      const targetCol = startCol + c;
      const targetCell = visibleCellGrid[targetRow] && visibleCellGrid[targetRow][targetCol];

      if (!targetCell || targetCell.dataset.disabled === 'true') {
        continue;
      }

      const result = applyCellValue(
        targetCell,
        metric,
        targetCell.dataset.collection,
        targetCell.dataset.library,
        field,
        matrix[r][c],
        { silent: true }
      );

      if (result.ok) {
        appliedCount += 1;
      } else {
        invalidCount += 1;
      }
    }
  }

  updateStatus();

  if (invalidCount > 0) {
    setStatus('Applied ' + appliedCount + ' pasted value(s). ' + invalidCount + ' value(s) were invalid.');
  }
}

function makeGridCell(metric, collection, library, field, rowIndex, colIndex) {
  const td = document.createElement('td');
  td.dataset.metric = metric;
  td.dataset.collection = collection;
  td.dataset.library = library;
  td.dataset.field = field;
  td.dataset.rowIndex = String(rowIndex);
  td.dataset.colIndex = String(colIndex);
  td.style.minWidth = '90px';
  td.style.cursor = 'text';
  td.style.verticalAlign = 'middle';

  const row = getRow(metric, collection, library);
  const currentValue = getCurrentValue(metric, collection, library, field);

  td.contentEditable = String(!isBusy());
  td.spellcheck = false;
  td.dataset.disabled = String(isBusy());
  td.dataset.missing = String(!row);
  td.title = field === FIELD_METRIC_VALUE
    ? (row ? 'Metric value (blank saves NULL)' : 'New metric value (target defaults to 0)')
    : (row ? 'Target value (integer required)' : 'New target value (metric value defaults to NULL)');

  updateCellDisplay(td, currentValue);
  updateCellDirtyStyle(td, dirty.has(dirtyKey(metric, collection, library, field)));

  td.addEventListener('focus', () => setActiveCell(td));
  td.addEventListener('click', () => setActiveCell(td));
  td.addEventListener('input', () => { td.dataset.invalid = 'false'; });
  td.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      td.blur();
    }
  });
  td.addEventListener('blur', () => {
    if (isBusy()) return;
    applyCellValue(td, metric, collection, library, field, td.textContent, { silent: false });
    updateStatus();
  });
  td.addEventListener('paste', handleGridPaste);

  return td;
}

function getHiddenDirtyCount() {
  const visibleLibraries = new Set(getSelectedValues(libraries, selectedLibraries));
  const visibleCollections = new Set(getSelectedValues(collections, selectedCollections));
  let count = 0;
  for (const key of dirty.keys()) {
    const parsed = parseDirtyKey(key);
    if (parsed.metric !== currentMetric || parsed.field !== currentField ||
        !visibleLibraries.has(parsed.library) || !visibleCollections.has(parsed.collection)) {
      count += 1;
    }
  }
  return count;
}

function updateStatus() {
  const fieldLabel = currentField === FIELD_THRESHOLD ? 'Target value' : 'Metric value';
  const libraryCount = getSelectedValues(libraries, selectedLibraries).length;
  const collectionCount = getSelectedValues(collections, selectedCollections).length;
  const hiddenCount = getHiddenDirtyCount();
  const baseMessage =
    'Metric: ' + currentMetric +
    ' | Field: ' + fieldLabel +
    ' | Collections: ' + collectionCount + '/' + collections.length +
    ' | Libraries: ' + libraryCount + '/' + libraries.length +
    ' | Unsaved field changes: ' + dirty.size +
    (hiddenCount > 0 ? (' (' + hiddenCount + ' outside this view; included in Save Changes)') : '');

  const helpMessage = ' | Collections are rows, libraries are columns. Paste tab/newline blocks from the active cell.';
  const emptyMessage = libraryCount === 0 || collectionCount === 0 ? 'No cells match the selected filters. ' : '';
  setStatus(emptyMessage + baseMessage + helpMessage);
}

function renderTable() {
  const head = document.getElementById('thresholdHead');
  const body = document.getElementById('thresholdBody');
  const fieldSelect = document.getElementById('fieldSelect');

  head.innerHTML = '';
  body.innerHTML = '';
  visibleCellGrid = [];
  activeCell = null;

  if (fieldSelect && fieldSelect.value !== currentField) {
    fieldSelect.value = currentField;
  }

  if (!currentMetric) {
    setStatus('No metrics found.');
    return;
  }

  const visibleLibraries = getSelectedValues(libraries, selectedLibraries);
  const visibleCollections = getSelectedValues(collections, selectedCollections);
  if (visibleLibraries.length === 0 || visibleCollections.length === 0) {
    updateStatus();
    return;
  }

  const headerRow = document.createElement('tr');
  const firstHeader = document.createElement('th');
  firstHeader.textContent = 'Collection';
  headerRow.appendChild(firstHeader);

  for (const library of visibleLibraries) {
    const th = document.createElement('th');
    th.textContent = library;
    headerRow.appendChild(th);
  }

  head.appendChild(headerRow);

  for (let rowIndex = 0; rowIndex < visibleCollections.length; rowIndex += 1) {
    const collection = visibleCollections[rowIndex];
    const tr = document.createElement('tr');

    const firstCell = document.createElement('td');
    firstCell.textContent = collection;
    firstCell.style.fontWeight = '600';
    tr.appendChild(firstCell);

    const rowCells = [];

    for (let colIndex = 0; colIndex < visibleLibraries.length; colIndex += 1) {
      const library = visibleLibraries[colIndex];
      const td = makeGridCell(currentMetric, collection, library, currentField, rowIndex, colIndex);
      tr.appendChild(td);
      rowCells.push(td);
    }

    body.appendChild(tr);
    visibleCellGrid.push(rowCells);
  }

  updateStatus();
}

function syncBusyControls() {
  const busy = isBusy();
  for (const id of ['saveBtn', 'refreshBtn', 'fieldSelect', 'metricSelect', 'downloadCsvBtn', 'thresholdCsvFileInput']) {
    document.getElementById(id).disabled = busy;
  }
  document.getElementById('uploadCsvBtn').disabled = busy || metrics.length === 0;
  syncFilters();
  for (const rowCells of visibleCellGrid) {
    for (const cell of rowCells) {
      cell.contentEditable = String(!busy);
      cell.dataset.disabled = String(busy);
    }
  }
  document.getElementById('thresholdTable').setAttribute('aria-busy', String(busy));
}

async function loadData() {
  if (isBusy()) return;
  isLoading = true;
  syncBusyControls();
  setStatus('Loading...');

  try {
    const response = await fetch('/api/collection-thresholds');
    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data?.error || 'Failed to load target values');
    }

    allRows = (data.rows || []).map((row) => ({
      ...row,
      metric_value: row.metric_value === undefined ? null : row.metric_value
    }));

    refreshDataView();
    return true;
  } catch (error) {
    console.error('Error loading thresholds:', error);
    setStatus('Error: ' + error.message);
    return false;
  } finally {
    isLoading = false;
    syncBusyControls();
  }
}

async function saveChanges() {
  if (isBusy()) return;
  if (!commitActiveCell()) return;

  if (dirty.size === 0) {
    setStatus('No unsaved changes.');
    return;
  }

  const submitted = new Map(dirty);
  const updatesByRow = new Map();

  for (const [key, value] of submitted.entries()) {
    const parsed = parseDirtyKey(key);
    const groupedKey = rowKey(parsed.metric, parsed.collection, parsed.library);

    if (!updatesByRow.has(groupedKey)) {
      updatesByRow.set(groupedKey, {
        metric: parsed.metric,
        collection: parsed.collection,
        library: parsed.library
      });
    }

    updatesByRow.get(groupedKey)[parsed.field] = value;
  }

  const updates = Array.from(updatesByRow.values());
  const hiddenCount = getHiddenDirtyCount();
  isSaving = true;
  syncBusyControls();
  setStatus('Saving ' + updates.length + ' row(s), ' + dirty.size + ' field change(s)' +
    (hiddenCount > 0 ? (' including ' + hiddenCount + ' outside this view') : '') + '...');

  try {
    const response = await fetch('/api/collection-thresholds/batch', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updates })
    });

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data?.error || 'Save failed');
    }

    if (!Array.isArray(data.rows)) {
      throw new Error('Save response did not confirm persisted rows. Refresh or retry before discarding edits.');
    }

    const confirmed = new Map();
    for (const savedRow of data.rows) {
      const row = getRow(savedRow.metric, savedRow.collection, savedRow.library);
      if (row) {
        Object.assign(row, savedRow);
      } else {
        allRows.push(savedRow);
      }
      confirmed.set(rowKey(savedRow.metric, savedRow.collection, savedRow.library), savedRow);
    }

    for (const [key, value] of submitted) {
      const parsed = parseDirtyKey(key);
      const savedRow = confirmed.get(rowKey(parsed.metric, parsed.collection, parsed.library));
      if (savedRow && savedRow[parsed.field] === value && dirty.get(key) === value) {
        dirty.delete(key);
      }
    }

    renderTable();
    window.setTimeout(notifyParentFrameHeight, 50);
    setStatus(
      'Saved ' + confirmed.size + ' row(s).' +
      (hiddenCount > 0 ? (' Included changes outside this view.') : '') +
      (dirty.size > 0 ? (' ' + dirty.size + ' field change(s) remain unsaved.') : '')
    );
  } catch (error) {
    console.error('Error saving thresholds:', error);
    setStatus('Error: ' + error.message);
  } finally {
    isSaving = false;
    syncBusyControls();
  }
}

function prepareCollectionMutation(operation = 'adding or deleting a collection') {
  if (isBusy() || !commitActiveCell()) return false;
  if (dirty.size > 0) {
    setStatus('Save Changes before ' + operation + '. Unsaved edits have been kept.');
    return false;
  }
  return true;
}

function getCsvParser() {
  if (!window.Papa) throw new Error('CSV parser could not load. Refresh the page and try again.');
  return window.Papa;
}

function parseThresholdCsv(text) {
  const parsed = getCsvParser().parse(text.replace(/^\uFEFF/, ''), {
    delimiter: ',',
    header: false,
    dynamicTyping: false,
    skipEmptyLines: false
  });
  if (parsed.errors.length) {
    const error = parsed.errors[0];
    throw new Error('Invalid CSV' + (Number.isInteger(error.row) ? ' at record ' + (error.row + 1) : '') + ': ' + error.message);
  }
  const records = parsed.data.filter(record => !(record.length === 1 && record[0] === ''));
  if (records.length < 2) throw new Error('CSV must contain a header and at least one data row.');
  const headers = records[0].map(header => header.trim());
  const required = CSV_FIELDS.slice(1);
  if (new Set(headers).size !== headers.length || headers.some(header => !CSV_FIELDS.includes(header)) ||
      required.some(field => !headers.includes(field))) {
    throw new Error('CSV headers must be metric, collection, library, threshold_value, metric_value, with optional id. Duplicate or unknown headers are not allowed.');
  }

  const keys = new Set();
  const uploadedMetrics = new Set();
  const rows = records.slice(1).map((record, index) => {
    const fail = message => { throw new Error('Data row ' + (index + 1) + ': ' + message); };
    if (record.length !== headers.length) fail('Column count does not match the header.');
    const row = Object.fromEntries(headers.map((header, column) => [header, record[column]]));
    delete row.id;
    for (const [field, limit] of [['metric', 50], ['collection', 100], ['library', 100]]) {
      row[field] = row[field].trim();
      if (!row[field] || row[field].length > limit || row[field].includes('\u0000')) {
        fail(field + ' must be non-empty text of up to ' + limit + ' characters without null characters.');
      }
    }
    for (const field of ['threshold_value', 'metric_value']) {
      const value = row[field].trim();
      if (field === 'metric_value' && value === '') {
        row[field] = null;
      } else {
        const number = Number(value);
        if (!/^[+-]?\d+$/.test(value) || !Number.isInteger(number) || number < -2147483648 || number > 2147483647) {
          fail(field + ' must be a 32-bit integer' + (field === 'metric_value' ? ' or blank.' : '.'));
        }
        row[field] = number;
      }
    }
    const key = rowKey(row.metric, row.collection, row.library);
    if (keys.has(key)) fail('Duplicate metric, collection, and library combination.');
    keys.add(key);
    uploadedMetrics.add(row.metric);
    return row;
  });
  const added = [...uploadedMetrics].filter(metric => !metrics.includes(metric));
  const missing = metrics.filter(metric => !uploadedMetrics.has(metric));
  if (added.length || missing.length) {
    throw new Error('CSV must retain every existing metric name.' +
      (added.length ? ' Unknown metrics: ' + added.join(', ') + '.' : '') +
      (missing.length ? ' Missing metrics: ' + missing.join(', ') + '.' : ''));
  }
  return rows;
}

async function downloadThresholdCsv() {
  if (isBusy() || !commitActiveCell()) return;
  isCsvBusy = true;
  syncBusyControls();
  setStatus('Downloading all saved rows...');
  try {
    const parser = getCsvParser();
    const response = await fetch('/api/collection-thresholds', { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok || !data.success || !Array.isArray(data.rows)) {
      throw new Error(data?.error || 'Failed to download collection thresholds.');
    }
    const csv = parser.unparse({
      fields: CSV_FIELDS,
      data: data.rows.map(row => CSV_FIELDS.map(field => row[field] ?? ''))
    }, { newline: '\r\n' });
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = 'collection_thresholds_' + new Date().toISOString().slice(0, 10) + '.csv';
      document.body.appendChild(link);
      link.click();
      link.remove();
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    setStatus('Downloaded ' + data.rows.length + ' saved row(s) across all metrics, collections, and libraries.' +
      (dirty.size ? ' Unsaved grid edits were not included.' : ''));
  } catch (error) {
    console.error('Error downloading thresholds CSV:', error);
    setStatus('Error: ' + error.message);
  } finally {
    isCsvBusy = false;
    syncBusyControls();
  }
}

async function uploadThresholdCsv(event) {
  const input = event.target;
  const file = input.files[0];
  if (!file) return;
  if (!prepareCollectionMutation('uploading a CSV')) {
    input.value = '';
    return;
  }
  let committed = false;
  try {
    if (!/\.csv$/i.test(file.name)) throw new Error('Select a .csv file.');
    isCsvBusy = true;
    syncBusyControls();
    setStatus('Reading CSV...');
    const rows = parseThresholdCsv(await file.text());
    if (!confirm('Replace ALL collection thresholds with "' + file.name + '" (' + rows.length + ' rows)?\n\nAll existing entries across every metric, collection, and library will be removed, regardless of filters. Uploaded IDs are ignored and new IDs will be generated.')) {
      setStatus('CSV upload cancelled. No saved data was changed.');
      return;
    }
    setStatus('Replacing all collection thresholds...');
    const response = await fetch('/api/collection-thresholds/upload-csv', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rows })
    });
    const data = await response.json();
    if (!response.ok || !data.success) {
      const details = (data.addedMetrics?.length ? ' Unknown metrics: ' + data.addedMetrics.join(', ') + '.' : '') +
        (data.missingMetrics?.length ? ' Missing metrics: ' + data.missingMetrics.join(', ') + '.' : '');
      throw new Error((data?.error || 'Failed to upload CSV.') + details);
    }
    committed = true;
    allRows = [];
    dirty.clear();
    activeCell = null;
    visibleCellGrid = [];
    selectedLibraries = null;
    selectedCollections = null;
    document.getElementById('thresholdHead').innerHTML = '';
    document.getElementById('thresholdBody').innerHTML = '';
    const previousMetric = currentMetric;
    refreshDataView();
    currentMetric = previousMetric;
    isCsvBusy = false;
    const refreshed = await loadData();
    setStatus('Replaced all collection thresholds with ' + data.inserted + ' row(s).' +
      (refreshed ? '' : ' Upload committed, but refreshing failed. Use Refresh before editing.'));
    window.setTimeout(notifyParentFrameHeight, 50);
  } catch (error) {
    console.error('Error uploading thresholds CSV:', error);
    setStatus((committed ? 'Upload committed, but refreshing failed: ' : 'CSV upload error: ') + error.message);
  } finally {
    input.value = '';
    isCsvBusy = false;
    syncBusyControls();
  }
}

async function addCollection(event) {
  event.preventDefault();
  if (!prepareCollectionMutation()) return;

  const collection = document.getElementById('newCollectionName').value.trim();
  const selected = getSelectedValues(libraries, selectedLibraries);
  const rawTarget = document.getElementById('newCollectionTarget').value.trim();
  const rawMetric = document.getElementById('newCollectionMetricValue').value.trim();
  const thresholdValue = Number(rawTarget);
  const metricValue = rawMetric === '' ? null : Number(rawMetric);
  const validInteger = value => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;

  if (!collection || collection.length > 100) {
    setStatus('Enter a collection name of up to 100 characters.');
    return;
  }
  if (collections.includes(collection)) {
    setStatus('That collection already exists. Edit its values in the table instead.');
    return;
  }
  if (!currentMetric || selected.length === 0) {
    setStatus('Select a metric and at least one library before adding a collection.');
    return;
  }
  if (rawTarget === '' || !validInteger(thresholdValue) || (metricValue !== null && !validInteger(metricValue))) {
    setStatus('Target value must be a 32-bit integer; metric value must be a 32-bit integer or blank.');
    return;
  }

  const payload = { collection, metric: currentMetric, libraries: selected, threshold_value: thresholdValue, metric_value: metricValue };
  isManagingCollections = true;
  syncBusyControls();
  setStatus('Adding collection "' + collection + '"...');
  try {
    const response = await fetch('/api/collection-thresholds/collections', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error(data?.error || 'Failed to add collection');
    if (!Array.isArray(data.rows) || data.rows.length === 0) {
      throw new Error('Creation was not confirmed. Refresh before retrying.');
    }

    for (const savedRow of data.rows) {
      const row = getRow(savedRow.metric, savedRow.collection, savedRow.library);
      if (row) Object.assign(row, savedRow);
      else allRows.push(savedRow);
    }
    if (selectedCollections !== null) selectedCollections.add(collection);
    document.getElementById('addCollectionForm').reset();
    refreshDataView();
    setStatus('Added collection "' + collection + '". Created ' + data.rows.length + ' row(s).');
  } catch (error) {
    console.error('Error adding collection:', error);
    setStatus('Error: ' + error.message);
  } finally {
    isManagingCollections = false;
    syncBusyControls();
  }
}

async function deleteCollection(event) {
  event.preventDefault();
  if (!prepareCollectionMutation()) return;
  const collection = document.getElementById('deleteCollectionSelect').value;
  if (!collection || !collections.includes(collection)) {
    setStatus('Select a collection to delete.');
    return;
  }
  if (collections.length <= 1) {
    setStatus('The last collection cannot be deleted. Add a replacement collection first.');
    return;
  }

  const count = allRows.filter(row => row.collection === collection).length;
  if (!confirm('Delete collection "' + collection + '"?\n\nThis removes all its target and metric values across ALL metrics and libraries (' + count + ' saved rows currently loaded), regardless of the active filters.')) return;
  if (!prepareCollectionMutation()) return;

  isManagingCollections = true;
  syncBusyControls();
  setStatus('Deleting collection "' + collection + '"...');
  try {
    const response = await fetch('/api/collection-thresholds/collections', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ collection })
    });
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error(data?.error || 'Failed to delete collection');

    allRows = allRows.filter(row => row.collection !== collection);
    if (selectedCollections !== null) selectedCollections.delete(collection);
    refreshDataView();
    setStatus('Deleted collection "' + collection + '". Removed ' + data.deleted + ' row(s) across all metrics and libraries.');
  } catch (error) {
    console.error('Error deleting collection:', error);
    setStatus('Error: ' + error.message);
  } finally {
    isManagingCollections = false;
    syncBusyControls();
  }
}

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('fieldSelect').value = currentField;

  document.getElementById('mainMenuBtn')?.addEventListener('click', navigateToMainMenu);
  document.getElementById('logoutBtn').addEventListener('click', handleLogout);
  document.getElementById('refreshBtn').addEventListener('click', loadData);
  document.getElementById('saveBtn').addEventListener('click', saveChanges);
  document.getElementById('downloadCsvBtn').addEventListener('click', downloadThresholdCsv);
  document.getElementById('uploadCsvBtn').addEventListener('click', () => {
    if (prepareCollectionMutation('uploading a CSV')) document.getElementById('thresholdCsvFileInput').click();
  });
  document.getElementById('thresholdCsvFileInput').addEventListener('change', uploadThresholdCsv);
  document.getElementById('addCollectionForm').addEventListener('submit', addCollection);
  document.getElementById('deleteCollectionForm').addEventListener('submit', deleteCollection);
  document.getElementById('deleteCollectionSelect').addEventListener('change', syncCollectionControls);
  document.getElementById('collectionManagement').addEventListener('toggle', () => {
    window.setTimeout(notifyParentFrameHeight, 50);
  });

  document.getElementById('fieldSelect').addEventListener('change', (event) => {
    if (isBusy() || !commitActiveCell()) {
      event.target.value = currentField;
      return;
    }
    currentField = event.target.value;
    renderTable();
    window.setTimeout(notifyParentFrameHeight, 50);
  });

  document.getElementById('metricSelect').addEventListener('change', (event) => {
    if (isBusy() || !commitActiveCell()) {
      event.target.value = currentMetric;
      return;
    }
    currentMetric = event.target.value;
    syncCollectionControls();
    renderTable();
    window.setTimeout(notifyParentFrameHeight, 50);
  });

  for (const dimension of ['library', 'collection']) {
    document.getElementById(dimension + 'FilterOptions').addEventListener('change', (event) => {
      handleFilterChange(dimension, event);
    });
    document.getElementById(dimension + 'FilterMenu').addEventListener('toggle', () => {
      window.setTimeout(notifyParentFrameHeight, 50);
    });
  }

  window.addEventListener('resize', notifyParentFrameHeight);

  loadData();
  window.setTimeout(notifyParentFrameHeight, 150);
});
