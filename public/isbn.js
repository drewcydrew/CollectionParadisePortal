const isbnState = {
  query: '',
  page: 1,
  pageSize: 25,
  total: 0,
  totalPages: 1,
  loading: false,
  uploading: false,
  downloading: false,
  items: [],
  metadata: {
    lastUpdated: null,
    uploadedBy: null,
    recordCount: 0
  }
};

const ISBN_UPLOAD_CHUNK_SIZE = 5000;

function updateIsbnControlState() {
  const loading = isbnState.loading;
  const uploading = isbnState.uploading;
  const downloading = isbnState.downloading;
  const disabled = loading || uploading || downloading;

  const searchBtn = document.getElementById('isbnSearchBtn');
  const clearBtn = document.getElementById('isbnClearBtn');
  const refreshBtn = document.getElementById('isbnRefreshBtn');
  const prevBtn = document.getElementById('isbnPrevBtn');
  const nextBtn = document.getElementById('isbnNextBtn');
  const uploadBtn = document.getElementById('isbnUploadBtn');
  const fileInput = document.getElementById('isbnDataFileInput');
  const downloadVisibleBtn = document.getElementById('isbnDownloadVisibleBtn');
  const downloadFullBtn = document.getElementById('isbnDownloadFullBtn');

  if (searchBtn) searchBtn.disabled = disabled;
  if (clearBtn) clearBtn.disabled = disabled;
  if (refreshBtn) refreshBtn.disabled = disabled;
  if (prevBtn) prevBtn.disabled = disabled || isbnState.page <= 1;
  if (nextBtn) nextBtn.disabled = disabled || isbnState.page >= isbnState.totalPages;
  if (uploadBtn) uploadBtn.disabled = uploading || downloading;
  if (fileInput) fileInput.disabled = uploading || downloading;
  if (downloadVisibleBtn) downloadVisibleBtn.disabled = uploading || downloading;
  if (downloadFullBtn) downloadFullBtn.disabled = uploading || downloading;
}

function setIsbnDownloading(downloading) {
  isbnState.downloading = downloading;
  updateIsbnControlState();
}

function setIsbnLoading(loading) {
  isbnState.loading = loading;
  updateIsbnControlState();
}

function setIsbnUploading(uploading) {
  isbnState.uploading = uploading;
  updateIsbnControlState();
}

function setIsbnUploadProgress(percent, text) {
  const progressContainer = document.getElementById('isbnUploadProgressContainer');
  const progressFill = document.getElementById('isbnUploadProgressFill');
  const progressText = document.getElementById('isbnUploadProgressText');

  if (!progressContainer || !progressFill || !progressText) {
    return;
  }

  progressContainer.style.display = 'block';
  progressFill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  progressText.textContent = text || `${Math.round(percent)}%`;
}

function hideIsbnUploadProgress() {
  const progressContainer = document.getElementById('isbnUploadProgressContainer');
  if (progressContainer) {
    progressContainer.style.display = 'none';
  }
}

function formatIsbnTimestamp(value) {
  if (!value) {
    return 'Never';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'Unknown';
  }

  return date.toLocaleString();
}

function renderIsbnMetadata() {
  const lastUpdatedValue = document.getElementById('isbnLastUpdatedValue');
  if (!lastUpdatedValue) {
    return;
  }

  const { lastUpdated, uploadedBy, recordCount } = isbnState.metadata;
  const stamp = formatIsbnTimestamp(lastUpdated);

  if (uploadedBy) {
    lastUpdatedValue.textContent = `${stamp} by ${uploadedBy} (${recordCount} records)`;
  } else {
    lastUpdatedValue.textContent = stamp;
  }
}

async function loadIsbnMetadata() {
  try {
    const response = await fetch('/isbnLookup/metadata');
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || 'Failed to load ISBN metadata');
    }

    const metadata = payload.metadata || {};
    isbnState.metadata = {
      lastUpdated: metadata.lastUpdated || null,
      uploadedBy: metadata.uploadedBy || null,
      recordCount: Number(metadata.recordCount) || 0
    };

    renderIsbnMetadata();
  } catch (error) {
    console.error('Error loading ISBN metadata:', error);
    isbnState.metadata = {
      lastUpdated: null,
      uploadedBy: null,
      recordCount: 0
    };
    renderIsbnMetadata();
  }
}

function normalizeFieldName(field) {
  return String(field || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function isIsbnFieldName(field) {
  const normalized = normalizeFieldName(field);
  return normalized === 'bib_marc_isbn' || normalized === 'isbn' || normalized.includes('isbn');
}

function normalizeIsbnRecords(records) {
  const normalizedRecords = [];
  let skippedCount = 0;

  records.forEach((record) => {
    const keys = Object.keys(record || {});
    const barcodeKey = keys.find((key) => {
      const normalized = normalizeFieldName(key);
      return normalized === 'item_barcode' || normalized === 'barcode' || normalized.includes('barcode');
    });
    const isbnKey = keys.find(isIsbnFieldName);
    const flexKey = keys.find((key) => {
      const normalized = normalizeFieldName(key);
      return normalized === 'catalog_flex_id' || normalized.includes('flex');
    });

    const item_barcode = String(barcodeKey ? record[barcodeKey] : '').trim();
    const bib_marc_isbn = String(isbnKey ? record[isbnKey] : '').trim();
    const catalog_flex_id = String(flexKey ? record[flexKey] : '').trim();

    if (!item_barcode && !bib_marc_isbn && !catalog_flex_id) {
      skippedCount += 1;
      return;
    }

    normalizedRecords.push({
      item_barcode,
      bib_marc_isbn,
      catalog_flex_id
    });
  });

  return {
    normalizedRecords,
    skippedCount
  };
}

function parseIsbnCSVLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;
  let i = 0;

  while (i < line.length) {
    const char = line[i];
    const nextChar = line[i + 1];

    if (char === '"') {
      if (!inQuotes) {
        inQuotes = true;
      } else if (nextChar === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = false;
      }
    } else if (char === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += char;
    }
    i += 1;
  }

  result.push(current.trim());
  return result;
}

function parseIsbnCSVContent(csvContent) {
  const normalizedContent = String(csvContent || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalizedContent.split('\n').filter((line) => line.trim() !== '');

  if (lines.length < 2) {
    return [];
  }

  let headerRowIndex = -1;
  let headers = [];

  for (let i = 0; i < Math.min(5, lines.length); i += 1) {
    let testHeaders = parseIsbnCSVLine(lines[i]);
    if (testHeaders.length === 1 && testHeaders[0].includes(',')) {
      testHeaders = parseIsbnCSVLine(testHeaders[0]);
    }

    const normalizedHeaders = testHeaders.map((header) => header.replace(/^['"]|['"]$/g, '').trim());
    const hasBarcode = normalizedHeaders.some((header) => header.toLowerCase().includes('barcode'));
    const hasIsbn = normalizedHeaders.some((header) => header.toLowerCase().includes('isbn'));

    if (hasBarcode || hasIsbn) {
      headerRowIndex = i;
      headers = normalizedHeaders;
      break;
    }
  }

  if (headerRowIndex === -1) {
    headerRowIndex = 0;
    headers = parseIsbnCSVLine(lines[0]).map((header) => header.replace(/^['"]|['"]$/g, '').trim());
  }

  const records = [];
  for (let i = headerRowIndex + 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) {
      continue;
    }

    let values = parseIsbnCSVLine(line);
    if (values.length === 1 && values[0].includes(',')) {
      values = parseIsbnCSVLine(values[0]);
    }

    while (values.length < headers.length) {
      values.push('');
    }

    if (values.length !== headers.length) {
      continue;
    }

    const record = {};
    headers.forEach((header, index) => {
      record[header] = (values[index] || '').replace(/^['"]|['"]$/g, '').trim();
    });

    records.push(record);
  }

  return records;
}

function readIsbnFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => resolve(String(event.target.result || ''));
    reader.onerror = () => reject(new Error('Failed to read CSV file.'));
    reader.readAsText(file);
  });
}

function readIsbnFileAsArrayBuffer(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => resolve(event.target.result);
    reader.onerror = () => reject(new Error('Failed to read Excel file.'));
    reader.readAsArrayBuffer(file);
  });
}

function parseIsbnWorksheet(worksheet) {
  const records = XLSX.utils.sheet_to_json(worksheet, { raw: true });
  if (!worksheet || !worksheet['!ref'] || !worksheet['!merges'] || records.length === 0) {
    return records;
  }

  const range = XLSX.utils.decode_range(worksheet['!ref']);
  let isbnColumn = -1;
  for (let column = range.s.c; column <= range.e.c; column += 1) {
    const header = worksheet[XLSX.utils.encode_cell({ r: range.s.r, c: column })];
    if (header && isIsbnFieldName(XLSX.utils.format_cell(header))) {
      isbnColumn = column;
      break;
    }
  }
  if (isbnColumn === -1) return records;

  const recordRows = new Set(records.map((record) => record.__rowNum__));
  let filled = false;
  worksheet['!merges'].forEach((merge) => {
    // Any value merged down one column: an ISBN, or an item's barcode and
    // flex ID shown once beside each of its ISBNs.
    if (merge.s.c !== merge.e.c || merge.s.r <= range.s.r || merge.e.r <= merge.s.r) return;

    const anchor = worksheet[XLSX.utils.encode_cell(merge.s)];
    if (!anchor || anchor.t === 'e' || anchor.v == null || String(anchor.v).trim() === '') return;

    for (let row = merge.s.r + 1; row <= Math.min(merge.e.r, range.e.r); row += 1) {
      if (!recordRows.has(row)) continue;
      const address = XLSX.utils.encode_cell({ r: row, c: merge.s.c });
      const cell = worksheet[address];
      if (cell && cell.v != null && String(cell.v).trim() !== '') continue;
      worksheet[address] = { ...anchor };
      delete worksheet[address].f;
      delete worksheet[address].F;
      filled = true;
    }
  });

  return filled ? XLSX.utils.sheet_to_json(worksheet, { raw: true }) : records;
}

async function parseIsbnFile(file) {
  const fileExt = String(file.name || '').split('.').pop().toLowerCase();

  if (fileExt === 'csv') {
    const csvContent = await readIsbnFileAsText(file);
    return parseIsbnCSVContent(csvContent);
  }

  if (fileExt === 'xlsx' || fileExt === 'xls') {
    const data = await readIsbnFileAsArrayBuffer(file);
    const workbook = XLSX.read(data, { type: 'array' });
    const firstSheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[firstSheetName];
    return parseIsbnWorksheet(worksheet);
  }

  throw new Error('Unsupported file format. Use .csv, .xlsx, or .xls');
}

async function readJsonResponse(response) {
  const text = await response.text();
  if (!text) {
    return {};
  }

  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error('Server returned an unexpected response format.');
  }
}

async function uploadIsbnChunk(chunkPayload) {
  const response = await fetch('/isbnLookup/upload-csv', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(chunkPayload)
  });

  const payload = await readJsonResponse(response);
  if (!response.ok) {
    throw new Error(payload.error || 'Failed to upload ISBN data');
  }

  return payload;
}

async function uploadIsbnRecordsChunked(records) {
  const chunks = [];
  for (let i = 0; i < records.length; i += ISBN_UPLOAD_CHUNK_SIZE) {
    chunks.push(records.slice(i, i + ISBN_UPLOAD_CHUNK_SIZE));
  }

  const uploadStatus = document.getElementById('isbnUploadStatus');
  let uploadSessionId = null;
  let finalPayload = null;

  for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
    const isFirstChunk = chunkIndex === 0;
    const isLastChunk = chunkIndex === chunks.length - 1;
    const currentChunk = chunks[chunkIndex];

    if (uploadStatus) {
      uploadStatus.textContent = `Uploading chunk ${chunkIndex + 1} of ${chunks.length}...`;
    }

    const payload = await uploadIsbnChunk({
      records: currentChunk,
      uploadSessionId,
      isFirstChunk,
      isLastChunk,
      chunkIndex,
      totalChunks: chunks.length
    });

    uploadSessionId = payload.uploadSessionId || uploadSessionId;
    finalPayload = payload;

    const percent = Math.round(((chunkIndex + 1) / chunks.length) * 100);
    setIsbnUploadProgress(percent, `${percent}%`);
  }

  return finalPayload;
}

async function handleIsbnUploadFileSelection(event) {
  const file = event.target.files && event.target.files[0];
  const uploadStatus = document.getElementById('isbnUploadStatus');

  if (!file) {
    return;
  }

  setIsbnUploading(true);
  setIsbnUploadProgress(5, '5%');
  if (uploadStatus) {
    uploadStatus.textContent = 'Reading file...';
  }

  try {
    const parsedRecords = await parseIsbnFile(file);
    setIsbnUploadProgress(35, '35%');

    const { normalizedRecords, skippedCount } = normalizeIsbnRecords(parsedRecords);
    if (normalizedRecords.length === 0) {
      throw new Error('No valid records found. Required columns include item_barcode, bib_marc_isbn, or catalog_flex_id.');
    }

    if (uploadStatus) {
      const skippedLabel = skippedCount > 0 ? ` (${skippedCount} skipped)` : '';
      uploadStatus.textContent = `Preparing ${normalizedRecords.length} records for upload${skippedLabel}...`;
    }
    setIsbnUploadProgress(45, '45%');

    const payload = await uploadIsbnRecordsChunked(normalizedRecords);
    setIsbnUploadProgress(100, '100%');

    if (uploadStatus) {
      uploadStatus.textContent = payload.message || 'ISBN data updated successfully.';
    }

    isbnState.page = 1;
    await loadIsbnDataLightweight();
    await loadIsbnMetadata();

    setTimeout(() => {
      hideIsbnUploadProgress();
    }, 3000);
  } catch (error) {
    console.error('ISBN upload failed:', error);
    if (uploadStatus) {
      uploadStatus.textContent = `Error: ${error.message}`;
    }
    setIsbnUploadProgress(100, 'Error');
  } finally {
    setIsbnUploading(false);
    event.target.value = '';
  }
}

function initializeIsbnUpload() {
  const uploadBtn = document.getElementById('isbnUploadBtn');
  const fileInput = document.getElementById('isbnDataFileInput');

  if (!uploadBtn || !fileInput) {
    return;
  }

  uploadBtn.addEventListener('click', () => {
    fileInput.click();
  });

  fileInput.addEventListener('change', handleIsbnUploadFileSelection);
}

function renderIsbnRows(items) {
  const body = document.getElementById('isbnResultsBody');
  if (!body) {
    return;
  }

  body.innerHTML = '';

  if (!items || items.length === 0) {
    const row = body.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 3;
    cell.style.textAlign = 'center';
    cell.style.padding = '1.25rem';
    cell.textContent = 'No records found';
    return;
  }

  items.forEach((item) => {
    const row = body.insertRow();
    const barcodeCell = row.insertCell();
    const flexCell = row.insertCell();
    const isbnCell = row.insertCell();

    barcodeCell.textContent = item.item_barcode || '';
    barcodeCell.style.fontFamily = 'monospace';
    flexCell.textContent = item.catalog_flex_id || '';
    isbnCell.textContent = item.bib_marc_isbn || '';
  });
}

function renderIsbnSummary() {
  const resultsInfo = document.getElementById('isbnResultsInfo');
  const pageInfo = document.getElementById('isbnPageInfo');

  if (resultsInfo) {
    if (isbnState.total === 0) {
      resultsInfo.textContent = 'No records match the current search.';
    } else {
      const start = ((isbnState.page - 1) * isbnState.pageSize) + 1;
      const end = Math.min(isbnState.page * isbnState.pageSize, isbnState.total);
      resultsInfo.textContent = `Showing ${start}-${end} of ${isbnState.total} records`;
    }
  }

  if (pageInfo) {
    pageInfo.textContent = `Page ${isbnState.page} of ${isbnState.totalPages}`;
  }

  setIsbnLoading(false);
}

async function loadIsbnDataLightweight() {
  const resultsInfo = document.getElementById('isbnResultsInfo');
  setIsbnLoading(true);

  if (resultsInfo) {
    resultsInfo.textContent = 'Loading...';
  }

  try {
    const params = new URLSearchParams({
      page: String(isbnState.page),
      pageSize: String(isbnState.pageSize),
      sortBy: 'barcode',
      sortOrder: 'ASC'
    });

    if (isbnState.query) {
      params.set('q', isbnState.query);
    }

    const response = await fetch(`/isbnLookup/items?${params.toString()}`);
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || 'Failed to load ISBN data');
    }

    const pagination = payload.pagination || {};
    isbnState.page = Number(pagination.page) || 1;
    isbnState.pageSize = Number(pagination.pageSize) || isbnState.pageSize;
    isbnState.total = Number(pagination.total) || 0;
    isbnState.totalPages = Number(pagination.totalPages) || 1;

    isbnState.items = Array.isArray(payload.items) ? payload.items : [];
    renderIsbnRows(isbnState.items);
    renderIsbnSummary();
  } catch (error) {
    console.error('Error loading ISBN data:', error);
    if (resultsInfo) {
      resultsInfo.textContent = `Error: ${error.message}`;
    }
    isbnState.items = [];
    renderIsbnRows([]);
    setIsbnLoading(false);
  }
}

function escapeIsbnCsvValue(value) {
  if (value === null || value === undefined || value === '') {
    return '';
  }

  const str = String(value).trim().replace(/"/g, '""');
  return /[,"\n]/.test(str) ? `"${str}"` : str;
}

function formatIsbnBarcodeForCsv(value) {
  const str = String(value || '').trim();
  return str ? `="${str}"` : '';
}

function buildIsbnCsv(items) {
  const headers = ['item_barcode', 'catalog_flex_id', 'bib_marc_isbn'];
  let csv = headers.join(',') + '\n';

  items.forEach((item) => {
    const row = [
      formatIsbnBarcodeForCsv(item.item_barcode),
      escapeIsbnCsvValue(item.catalog_flex_id),
      escapeIsbnCsvValue(item.bib_marc_isbn)
    ];
    csv += row.join(',') + '\n';
  });

  return csv;
}

function triggerIsbnCsvDownload(csvContent, filename) {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });

  if (navigator.msSaveBlob) {
    navigator.msSaveBlob(blob, filename);
    return;
  }

  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function downloadIsbnVisibleCsv() {
  if (!isbnState.items.length) {
    alert('No data to download');
    return;
  }

  const csv = buildIsbnCsv(isbnState.items);
  const timestamp = new Date().toISOString().slice(0, 10);
  triggerIsbnCsvDownload(csv, `isbn_data_visible_${timestamp}.csv`);
}

async function downloadIsbnFullCsv() {
  const filterMessage = isbnState.query
    ? `\n\nActive search filter: "${isbnState.query}"`
    : '\n\nNo search filter applied - downloading ALL records.';
  const confirmMessage = `This will download ${isbnState.total.toLocaleString()} records as CSV.${filterMessage}\n\nDo you want to continue?`;

  if (!confirm(confirmMessage)) {
    return;
  }

  setIsbnDownloading(true);

  const downloadFullBtn = document.getElementById('isbnDownloadFullBtn');
  const originalText = downloadFullBtn ? downloadFullBtn.textContent : '';
  if (downloadFullBtn) {
    downloadFullBtn.textContent = 'Downloading...';
  }

  try {
    const params = new URLSearchParams({ sortBy: 'barcode', sortOrder: 'ASC' });
    if (isbnState.query) {
      params.set('q', isbnState.query);
    }

    const response = await fetch(`/isbnLookup/export?${params.toString()}`);
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || 'Failed to export ISBN data');
    }

    const items = Array.isArray(payload.items) ? payload.items : [];
    if (!items.length) {
      alert('No data available to download');
      return;
    }

    const csv = buildIsbnCsv(items);
    const timestamp = new Date().toISOString().slice(0, 10);
    triggerIsbnCsvDownload(csv, `isbn_data_full_${timestamp}.csv`);
  } catch (error) {
    console.error('Error downloading full ISBN data:', error);
    alert(`Failed to download data: ${error.message}`);
  } finally {
    if (downloadFullBtn) {
      downloadFullBtn.textContent = originalText;
    }
    setIsbnDownloading(false);
  }
}

function submitIsbnSearch() {
  const input = document.getElementById('isbnSearchInput');
  isbnState.query = input ? input.value.trim() : '';
  isbnState.page = 1;
  loadIsbnDataLightweight();
}

function clearIsbnSearch() {
  const input = document.getElementById('isbnSearchInput');
  if (input) {
    input.value = '';
  }

  isbnState.query = '';
  isbnState.page = 1;
  loadIsbnDataLightweight();
}

function goToPreviousIsbnPage() {
  if (isbnState.page <= 1) {
    return;
  }

  isbnState.page -= 1;
  loadIsbnDataLightweight();
}

function goToNextIsbnPage() {
  if (isbnState.page >= isbnState.totalPages) {
    return;
  }

  isbnState.page += 1;
  loadIsbnDataLightweight();
}

function initializeIsbnSection() {
  const searchInput = document.getElementById('isbnSearchInput');
  const searchBtn = document.getElementById('isbnSearchBtn');
  const clearBtn = document.getElementById('isbnClearBtn');
  const refreshBtn = document.getElementById('isbnRefreshBtn');
  const prevBtn = document.getElementById('isbnPrevBtn');
  const nextBtn = document.getElementById('isbnNextBtn');
  const pageSizeSelect = document.getElementById('isbnPageSizeSelect');
  const downloadVisibleBtn = document.getElementById('isbnDownloadVisibleBtn');
  const downloadFullBtn = document.getElementById('isbnDownloadFullBtn');

  if (!searchInput || !searchBtn || !clearBtn || !refreshBtn || !prevBtn || !nextBtn || !pageSizeSelect) {
    return;
  }

  searchBtn.addEventListener('click', submitIsbnSearch);
  clearBtn.addEventListener('click', clearIsbnSearch);
  refreshBtn.addEventListener('click', loadIsbnDataLightweight);
  prevBtn.addEventListener('click', goToPreviousIsbnPage);
  nextBtn.addEventListener('click', goToNextIsbnPage);
  if (downloadVisibleBtn) downloadVisibleBtn.addEventListener('click', downloadIsbnVisibleCsv);
  if (downloadFullBtn) downloadFullBtn.addEventListener('click', downloadIsbnFullCsv);

  pageSizeSelect.addEventListener('change', (event) => {
    isbnState.pageSize = Number(event.target.value) || 25;
    isbnState.page = 1;
    loadIsbnDataLightweight();
  });

  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      submitIsbnSearch();
    }
  });

  initializeIsbnUpload();
  loadIsbnDataLightweight();
  loadIsbnMetadata();
}

document.addEventListener('DOMContentLoaded', initializeIsbnSection);
