const transactionsState = {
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

const TRANSACTIONS_UPLOAD_CHUNK_SIZE = 5000;

function updateTransactionsControlState() {
  const loading = transactionsState.loading;
  const uploading = transactionsState.uploading;
  const downloading = transactionsState.downloading;
  const disabled = loading || uploading || downloading;

  const searchBtn = document.getElementById('transactionsSearchBtn');

  
  const clearBtn = document.getElementById('transactionsClearBtn');
  const refreshBtn = document.getElementById('transactionsRefreshBtn');
  const prevBtn = document.getElementById('transactionsPrevBtn');
  const nextBtn = document.getElementById('transactionsNextBtn');
  const uploadBtn = document.getElementById('transactionsUploadBtn');
  const fileInput = document.getElementById('transactionsDataFileInput');
  const downloadVisibleBtn = document.getElementById('transactionsDownloadVisibleBtn');
  const downloadFullBtn = document.getElementById('transactionsDownloadFullBtn');

  if (searchBtn) searchBtn.disabled = disabled;
  if (clearBtn) clearBtn.disabled = disabled;
  if (refreshBtn) refreshBtn.disabled = disabled;
  if (prevBtn) prevBtn.disabled = disabled || transactionsState.page <= 1;
  if (nextBtn) nextBtn.disabled = disabled || transactionsState.page >= transactionsState.totalPages;
  if (uploadBtn) uploadBtn.disabled = uploading || downloading;
  if (fileInput) fileInput.disabled = uploading || downloading;
  if (downloadVisibleBtn) downloadVisibleBtn.disabled = uploading || downloading;
  if (downloadFullBtn) downloadFullBtn.disabled = uploading || downloading;
}

function setTransactionsDownloading(downloading) {
  transactionsState.downloading = downloading;
  updateTransactionsControlState();
}

function setTransactionsLoading(loading) {
  transactionsState.loading = loading;
  updateTransactionsControlState();
}

function setTransactionsUploading(uploading) {
  transactionsState.uploading = uploading;
  updateTransactionsControlState();
}

function setTransactionsUploadProgress(percent, text) {
  const progressContainer = document.getElementById('transactionsUploadProgressContainer');
  const progressFill = document.getElementById('transactionsUploadProgressFill');
  const progressText = document.getElementById('transactionsUploadProgressText');

  if (!progressContainer || !progressFill || !progressText) {
    return;
  }

  progressContainer.style.display = 'block';
  progressFill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  progressText.textContent = text || `${Math.round(percent)}%`;
}

function hideTransactionsUploadProgress() {
  const progressContainer = document.getElementById('transactionsUploadProgressContainer');
  if (progressContainer) {
    progressContainer.style.display = 'none';
  }
}

function formatTransactionDate(value) {
  if (!value) {
    return '';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleDateString('en-AU', {
    year: 'numeric',
    month: 'short',
    day: '2-digit'
  });
}

function formatTransactionsTimestamp(value) {
  if (!value) {
    return 'Never';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'Unknown';
  }

  return date.toLocaleString();
}

function renderTransactionsMetadata() {
  const lastUpdatedValue = document.getElementById('transactionsLastUpdatedValue');
  if (!lastUpdatedValue) {
    return;
  }

  const { lastUpdated, uploadedBy, recordCount } = transactionsState.metadata;
  const stamp = formatTransactionsTimestamp(lastUpdated);

  if (uploadedBy) {
    lastUpdatedValue.textContent = `${stamp} by ${uploadedBy} (${recordCount} records)`;
  } else {
    lastUpdatedValue.textContent = stamp;
  }
}

async function loadTransactionsMetadata() {
  try {
    const response = await fetch('/api/transaction-history/metadata');
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || 'Failed to load transactions metadata');
    }

    const metadata = payload.metadata || {};
    transactionsState.metadata = {
      lastUpdated: metadata.lastUpdated || null,
      uploadedBy: metadata.uploadedBy || null,
      recordCount: Number(metadata.recordCount) || 0
    };

    renderTransactionsMetadata();
  } catch (error) {
    console.error('Error loading transactions metadata:', error);
    transactionsState.metadata = {
      lastUpdated: null,
      uploadedBy: null,
      recordCount: 0
    };
    renderTransactionsMetadata();
  }
}

function parseTransactionsCSVLine(line) {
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

function parseTransactionsCSVContent(csvContent) {
  const normalizedContent = String(csvContent || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalizedContent.split('\n').filter((line) => line.trim() !== '');

  if (lines.length < 2) {
    return [];
  }

  let headerRowIndex = -1;
  let headers = [];

  for (let i = 0; i < Math.min(5, lines.length); i += 1) {
    let testHeaders = parseTransactionsCSVLine(lines[i]);
    if (testHeaders.length === 1 && testHeaders[0].includes(',')) {
      testHeaders = parseTransactionsCSVLine(testHeaders[0]);
    }

    const normalizedHeaders = testHeaders.map((header) => header.replace(/^['"]|['"]$/g, '').trim());
    const hasBarcode = normalizedHeaders.some((header) => header.toLowerCase().includes('barcode'));
    const hasStatus = normalizedHeaders.some((header) => {
      const lower = header.toLowerCase();
      return lower === 'trans_stat_desc' || lower.includes('status') || lower.includes('trans_stat_desc');
    });
    const hasDate = normalizedHeaders.some((header) => {
      const lower = header.toLowerCase();
      return lower === 'trans_stat_date' || lower.includes('date') || lower.includes('trans_stat_date');
    });

    if (hasBarcode && hasStatus && hasDate) {
      headerRowIndex = i;
      headers = normalizedHeaders;
      break;
    }
  }

  if (headerRowIndex === -1) {
    headerRowIndex = 0;
    headers = parseTransactionsCSVLine(lines[0]).map((header) => header.replace(/^['"]|['"]$/g, '').trim());
  }

  const records = [];
  for (let i = headerRowIndex + 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) {
      continue;
    }

    let values = parseTransactionsCSVLine(line);
    if (values.length === 1 && values[0].includes(',')) {
      values = parseTransactionsCSVLine(values[0]);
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

function excelSerialToIsoDate(serial) {
  const epoch = Date.UTC(1899, 11, 30);
  const ms = Math.round(Number(serial) * 24 * 60 * 60 * 1000);
  const date = new Date(epoch + ms);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function normalizeFieldName(field) {
  return String(field || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function toIsoDateFromParts(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);

  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) {
    return '';
  }

  if (m < 1 || m > 12 || d < 1 || d > 31) {
    return '';
  }

  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    Number.isNaN(date.getTime())
    || date.getUTCFullYear() !== y
    || date.getUTCMonth() !== m - 1
    || date.getUTCDate() !== d
  ) {
    return '';
  }

  const mm = String(m).padStart(2, '0');
  const dd = String(d).padStart(2, '0');
  return `${y}-${mm}-${dd}`;
}

function normalizeTransactionDateInput(value) {
  if (value === null || value === undefined) {
    return '';
  }

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      return '';
    }
    return toIsoDateFromParts(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return excelSerialToIsoDate(value);
  }

  const text = String(value).trim();
  if (!text) {
    return '';
  }

  if (/^\d+(\.\d+)?$/.test(text)) {
    return excelSerialToIsoDate(Number(text));
  }

  const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    return toIsoDateFromParts(isoMatch[1], isoMatch[2], isoMatch[3]);
  }

  const dayFirstMatch = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (dayFirstMatch) {
    return toIsoDateFromParts(dayFirstMatch[3], dayFirstMatch[2], dayFirstMatch[1]);
  }

  const compactMatch = text.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compactMatch) {
    return toIsoDateFromParts(compactMatch[1], compactMatch[2], compactMatch[3]);
  }

  const isoDatePrefix = text.match(/^(\d{4})-(\d{2})-(\d{2})[T\s].*$/);
  if (isoDatePrefix) {
    return toIsoDateFromParts(isoDatePrefix[1], isoDatePrefix[2], isoDatePrefix[3]);
  }

  const parsedDate = new Date(text);
  if (!Number.isNaN(parsedDate.getTime())) {
    return toIsoDateFromParts(parsedDate.getUTCFullYear(), parsedDate.getUTCMonth() + 1, parsedDate.getUTCDate());
  }

  return '';
}

function normalizeTransactionsRecords(records) {
  const normalizedRecords = [];
  let skippedCount = 0;

  records.forEach((record) => {
      const keys = Object.keys(record || {});
      const barcodeKey = keys.find((key) => {
        const normalized = normalizeFieldName(key);
        return normalized === 'item_barcode' || normalized === 'barcode' || normalized.includes('barcode');
      });
      const statusKey = keys.find((key) => {
        const normalized = normalizeFieldName(key);
        return normalized === 'trans_stat_desc' || normalized === 'status' || normalized.includes('trans_stat_desc') || normalized.includes('status');
      });

      const explicitDateKey = keys.find((key) => {
        const normalized = normalizeFieldName(key);
        return normalized === 'trans_stat_date' || normalized === 'date';
      });

      let dateKey = explicitDateKey;
      if (!dateKey) {
        const dateLikeKeys = keys.filter((key) => {
          const normalized = normalizeFieldName(key);
          return normalized.includes('date') || normalized.includes('trans_stat');
        });

        dateKey = dateLikeKeys.find((key) => normalizeTransactionDateInput(record[key])) || null;
      }

      if (!barcodeKey || !statusKey || !dateKey) {
        skippedCount += 1;
        return;
      }

      const item_barcode = String(record[barcodeKey] || '').trim();
      const trans_stat_desc = String(record[statusKey] || '').trim();
      const trans_stat_date = normalizeTransactionDateInput(record[dateKey]);

      if (!item_barcode || !trans_stat_desc || !trans_stat_date) {
        skippedCount += 1;
        return;
      }

      normalizedRecords.push({
        item_barcode,
        trans_stat_desc,
        trans_stat_date
      });
  });

  return {
    normalizedRecords,
    skippedCount
  };
}

function readTransactionsFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => resolve(String(event.target.result || ''));
    reader.onerror = () => reject(new Error('Failed to read CSV file.'));
    reader.readAsText(file);
  });
}

function readTransactionsFileAsArrayBuffer(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => resolve(event.target.result);
    reader.onerror = () => reject(new Error('Failed to read Excel file.'));
    reader.readAsArrayBuffer(file);
  });
}

async function parseTransactionsFile(file) {
  const fileExt = String(file.name || '').split('.').pop().toLowerCase();

  if (fileExt === 'csv') {
    const csvContent = await readTransactionsFileAsText(file);
    return parseTransactionsCSVContent(csvContent);
  }

  if (fileExt === 'xlsx' || fileExt === 'xls') {
    const data = await readTransactionsFileAsArrayBuffer(file);
    const workbook = XLSX.read(data, { type: 'array' });
    const firstSheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[firstSheetName];
    return XLSX.utils.sheet_to_json(worksheet, { raw: true });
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

async function uploadTransactionsChunk(chunkPayload) {
  const response = await fetch('/api/transaction-history/upload-csv', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(chunkPayload)
  });

  const payload = await readJsonResponse(response);
  if (!response.ok) {
    throw new Error(payload.error || 'Failed to upload transactions data');
  }

  return payload;
}

async function uploadTransactionsRecordsChunked(records, mode) {
  const chunks = [];
  for (let i = 0; i < records.length; i += TRANSACTIONS_UPLOAD_CHUNK_SIZE) {
    chunks.push(records.slice(i, i + TRANSACTIONS_UPLOAD_CHUNK_SIZE));
  }

  const uploadStatus = document.getElementById('transactionsUploadStatus');
  let uploadSessionId = null;
  let finalPayload = null;

  for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
    const isFirstChunk = chunkIndex === 0;
    const isLastChunk = chunkIndex === chunks.length - 1;
    const currentChunk = chunks[chunkIndex];

    if (uploadStatus) {
      uploadStatus.textContent = `Uploading chunk ${chunkIndex + 1} of ${chunks.length}...`;
    }

    const payload = await uploadTransactionsChunk({
      records: currentChunk,
      uploadSessionId,
      isFirstChunk,
      isLastChunk,
      chunkIndex,
      totalChunks: chunks.length,
      mode
    });

    uploadSessionId = payload.uploadSessionId || uploadSessionId;
    finalPayload = payload;

    const percent = Math.round(((chunkIndex + 1) / chunks.length) * 100);
    setTransactionsUploadProgress(percent, `${percent}%`);
  }

  return finalPayload;
}

async function handleTransactionsUploadFileSelection(event) {
  const file = event.target.files && event.target.files[0];
  const uploadStatus = document.getElementById('transactionsUploadStatus');
  const uploadModeSelect = document.getElementById('transactionsUploadModeSelect');
  const uploadMode = uploadModeSelect && uploadModeSelect.value === 'replace' ? 'replace' : 'append';

  if (!file) {
    return;
  }

  setTransactionsUploading(true);
  setTransactionsUploadProgress(5, '5%');
  if (uploadStatus) {
    uploadStatus.textContent = 'Reading file...';
  }

  try {
    const parsedRecords = await parseTransactionsFile(file);
    setTransactionsUploadProgress(35, '35%');

    const { normalizedRecords, skippedCount } = normalizeTransactionsRecords(parsedRecords);
    if (normalizedRecords.length === 0) {
      throw new Error('No valid records found. Required columns: item_barcode, trans_stat_desc, trans_stat_date.');
    }

    if (uploadStatus) {
      const skippedLabel = skippedCount > 0 ? ` (${skippedCount} skipped)` : '';
      uploadStatus.textContent = `Preparing ${normalizedRecords.length} records for upload${skippedLabel}...`;
    }
    setTransactionsUploadProgress(45, '45%');

    const payload = await uploadTransactionsRecordsChunked(normalizedRecords, uploadMode);
    setTransactionsUploadProgress(100, '100%');

    if (uploadStatus) {
      uploadStatus.textContent = payload.message || 'Transactions updated successfully.';
    }

    transactionsState.page = 1;
    await loadTransactionsData();
    await loadTransactionsMetadata();

    setTimeout(() => {
      hideTransactionsUploadProgress();
    }, 3000);
  } catch (error) {
    console.error('Transactions upload failed:', error);
    if (uploadStatus) {
      uploadStatus.textContent = `Error: ${error.message}`;
    }
    setTransactionsUploadProgress(100, 'Error');
  } finally {
    setTransactionsUploading(false);
    event.target.value = '';
  }
}

function initializeTransactionsUpload() {
  const uploadBtn = document.getElementById('transactionsUploadBtn');
  const fileInput = document.getElementById('transactionsDataFileInput');

  if (!uploadBtn || !fileInput) {
    return;
  }

  uploadBtn.addEventListener('click', () => {
    fileInput.click();
  });

  fileInput.addEventListener('change', handleTransactionsUploadFileSelection);
}

function renderTransactionsRows(items) {
  const body = document.getElementById('transactionsResultsBody');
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
    const statusCell = row.insertCell();
    const dateCell = row.insertCell();

    barcodeCell.textContent = item.item_barcode || '';
    barcodeCell.style.fontFamily = 'monospace';
    statusCell.textContent = item.trans_stat_desc || '';
    dateCell.textContent = formatTransactionDate(item.trans_stat_date);
  });
}

function renderTransactionsSummary() {
  const resultsInfo = document.getElementById('transactionsResultsInfo');
  const pageInfo = document.getElementById('transactionsPageInfo');

  if (resultsInfo) {
    if (transactionsState.total === 0) {
      resultsInfo.textContent = 'No records match the current search.';
    } else {
      const start = ((transactionsState.page - 1) * transactionsState.pageSize) + 1;
      const end = Math.min(transactionsState.page * transactionsState.pageSize, transactionsState.total);
      resultsInfo.textContent = `Showing ${start}-${end} of ${transactionsState.total} records`;
    }
  }

  if (pageInfo) {
    pageInfo.textContent = `Page ${transactionsState.page} of ${transactionsState.totalPages}`;
  }

  setTransactionsLoading(false);
}

async function loadTransactionsData() {
  const resultsInfo = document.getElementById('transactionsResultsInfo');
  setTransactionsLoading(true);

  if (resultsInfo) {
    resultsInfo.textContent = 'Loading...';
  }

  try {
    const params = new URLSearchParams({
      page: String(transactionsState.page),
      pageSize: String(transactionsState.pageSize),
      sortBy: 'date',
      sortOrder: 'DESC'
    });

    if (transactionsState.query) {
      params.set('q', transactionsState.query);
    }

    const response = await fetch(`/api/transaction-history/items?${params.toString()}`);
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || 'Failed to load transactions data');
    }

    const pagination = payload.pagination || {};
    transactionsState.page = Number(pagination.page) || 1;
    transactionsState.pageSize = Number(pagination.pageSize) || transactionsState.pageSize;
    transactionsState.total = Number(pagination.total) || 0;
    transactionsState.totalPages = Number(pagination.totalPages) || 1;

    renderTransactionsRows(Array.isArray(payload.items) ? payload.items : []);
    transactionsState.items = Array.isArray(payload.items) ? payload.items : [];
    renderTransactionsSummary();
  } catch (error) {
    console.error('Error loading transactions data:', error);
    if (resultsInfo) {
      resultsInfo.textContent = `Error: ${error.message}`;
    }
    transactionsState.items = [];
    renderTransactionsRows([]);
    setTransactionsLoading(false);
  }
}

function escapeTransactionsCsvValue(value) {
  if (value === null || value === undefined || value === '') {
    return '';
  }

  const str = String(value).trim().replace(/"/g, '""');
  return /[,"\n]/.test(str) ? `"${str}"` : str;
}

function formatTransactionsBarcodeForCsv(value) {
  const str = String(value || '').trim();
  return str ? `="${str}"` : '';
}

function buildTransactionsCsv(items) {
  const headers = ['item_barcode', 'trans_stat_desc', 'trans_stat_date'];
  let csv = headers.join(',') + '\n';

  items.forEach((item) => {
    const row = [
      formatTransactionsBarcodeForCsv(item.item_barcode),
      escapeTransactionsCsvValue(item.trans_stat_desc),
      escapeTransactionsCsvValue(formatTransactionDate(item.trans_stat_date))
    ];
    csv += row.join(',') + '\n';
  });

  return csv;
}

function triggerTransactionsCsvDownload(csvContent, filename) {
  const blob = csvContent instanceof Blob
    ? csvContent
    : new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });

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
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

function downloadTransactionsVisibleCsv() {
  if (!transactionsState.items.length) {
    alert('No data to download');
    return;
  }

  const csv = buildTransactionsCsv(transactionsState.items);
  const timestamp = new Date().toISOString().slice(0, 10);
  triggerTransactionsCsvDownload(csv, `transactions_data_visible_${timestamp}.csv`);
}

// Reads a failed export response, which may be JSON from the app or an HTML
// error page from the hosting proxy, and returns a readable message.
async function readTransactionsExportError(response) {
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      const payload = await response.json();
      return payload.message || payload.error || `Server returned ${response.status}`;
    } catch (error) {
      // fall through to the generic message
    }
  }
  return `Server returned ${response.status} ${response.statusText || ''}`.trim();
}

async function downloadTransactionsFullCsv() {
  if (!transactionsState.total) {
    alert('No data available to download');
    return;
  }

  const filterMessage = transactionsState.query
    ? `\n\nActive search filter: "${transactionsState.query}"`
    : '\n\nNo search filter applied - downloading ALL records.';
  const confirmMessage = `This will download ${transactionsState.total.toLocaleString()} records as CSV.${filterMessage}\n\nDo you want to continue?`;

  if (!confirm(confirmMessage)) {
    return;
  }

  setTransactionsDownloading(true);

  const downloadFullBtn = document.getElementById('transactionsDownloadFullBtn');
  const originalText = downloadFullBtn ? downloadFullBtn.textContent : '';
  if (downloadFullBtn) {
    downloadFullBtn.textContent = 'Downloading...';
  }

  try {
    const params = new URLSearchParams({ sortBy: 'date', sortOrder: 'DESC' });
    if (transactionsState.query) {
      params.set('q', transactionsState.query);
    }

    // The server streams the CSV ready-made, so large exports never have to be
    // held as one JSON payload on either side.
    const response = await fetch(`/api/transaction-history/export?${params.toString()}`);
    const contentType = response.headers.get('content-type') || '';

    if (!response.ok || !contentType.includes('text/csv')) {
      throw new Error(await readTransactionsExportError(response));
    }

    const blob = await response.blob();
    const timestamp = new Date().toISOString().slice(0, 10);
    triggerTransactionsCsvDownload(blob, `transactions_data_full_${timestamp}.csv`);
  } catch (error) {
    console.error('Error downloading full transactions data:', error);
    alert(`Failed to download data: ${error.message}`);
  } finally {
    if (downloadFullBtn) {
      downloadFullBtn.textContent = originalText;
    }
    setTransactionsDownloading(false);
  }
}

function submitTransactionsSearch() {
  const input = document.getElementById('transactionsSearchInput');
  transactionsState.query = input ? input.value.trim() : '';
  transactionsState.page = 1;
  loadTransactionsData();
}

function clearTransactionsSearch() {
  const input = document.getElementById('transactionsSearchInput');
  if (input) {
    input.value = '';
  }

  transactionsState.query = '';
  transactionsState.page = 1;
  loadTransactionsData();
}

function goToPreviousTransactionsPage() {
  if (transactionsState.page <= 1) {
    return;
  }

  transactionsState.page -= 1;
  loadTransactionsData();
}

function goToNextTransactionsPage() {
  if (transactionsState.page >= transactionsState.totalPages) {
    return;
  }

  transactionsState.page += 1;
  loadTransactionsData();
}

function initializeTransactionsSection() {
  const searchInput = document.getElementById('transactionsSearchInput');
  const searchBtn = document.getElementById('transactionsSearchBtn');
  const clearBtn = document.getElementById('transactionsClearBtn');
  const refreshBtn = document.getElementById('transactionsRefreshBtn');
  const prevBtn = document.getElementById('transactionsPrevBtn');
  const nextBtn = document.getElementById('transactionsNextBtn');
  const pageSizeSelect = document.getElementById('transactionsPageSizeSelect');
  const downloadVisibleBtn = document.getElementById('transactionsDownloadVisibleBtn');
  const downloadFullBtn = document.getElementById('transactionsDownloadFullBtn');

  if (!searchInput || !searchBtn || !clearBtn || !refreshBtn || !prevBtn || !nextBtn || !pageSizeSelect) {
    return;
  }

  searchBtn.addEventListener('click', submitTransactionsSearch);
  clearBtn.addEventListener('click', clearTransactionsSearch);
  refreshBtn.addEventListener('click', loadTransactionsData);
  prevBtn.addEventListener('click', goToPreviousTransactionsPage);
  nextBtn.addEventListener('click', goToNextTransactionsPage);
  if (downloadVisibleBtn) downloadVisibleBtn.addEventListener('click', downloadTransactionsVisibleCsv);
  if (downloadFullBtn) downloadFullBtn.addEventListener('click', downloadTransactionsFullCsv);

  pageSizeSelect.addEventListener('change', (event) => {
    transactionsState.pageSize = Number(event.target.value) || 25;
    transactionsState.page = 1;
    loadTransactionsData();
  });

  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      submitTransactionsSearch();
    }
  });

  initializeTransactionsUpload();
  loadTransactionsData();
  loadTransactionsMetadata();
}

document.addEventListener('DOMContentLoaded', initializeTransactionsSection);
