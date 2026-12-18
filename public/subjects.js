const subjectsState = {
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

const SUBJECTS_UPLOAD_CHUNK_SIZE = 5000;

function setSubjectsLoading(loading) {
  subjectsState.loading = loading;

  const searchBtn = document.getElementById('subjectsSearchBtn');
  const clearBtn = document.getElementById('subjectsClearBtn');
  const refreshBtn = document.getElementById('subjectsRefreshBtn');
  const prevBtn = document.getElementById('subjectsPrevBtn');
  const nextBtn = document.getElementById('subjectsNextBtn');

  if (searchBtn) searchBtn.disabled = loading;
  if (clearBtn) clearBtn.disabled = loading;
  if (refreshBtn) refreshBtn.disabled = loading;
  if (prevBtn) prevBtn.disabled = loading || subjectsState.page <= 1;
  if (nextBtn) nextBtn.disabled = loading || subjectsState.page >= subjectsState.totalPages;
}

function setSubjectsUploading(uploading) {
  subjectsState.uploading = uploading;

  const uploadBtn = document.getElementById('subjectsUploadBtn');
  const fileInput = document.getElementById('subjectsDataFileInput');
  const downloadVisibleBtn = document.getElementById('subjectsDownloadVisibleBtn');
  const downloadFullBtn = document.getElementById('subjectsDownloadFullBtn');

  if (uploadBtn) uploadBtn.disabled = uploading || subjectsState.downloading;
  if (fileInput) fileInput.disabled = uploading || subjectsState.downloading;
  if (downloadVisibleBtn) downloadVisibleBtn.disabled = uploading || subjectsState.downloading;
  if (downloadFullBtn) downloadFullBtn.disabled = uploading || subjectsState.downloading;
}

function setSubjectsDownloading(downloading) {
  subjectsState.downloading = downloading;
  setSubjectsUploading(subjectsState.uploading);
}

function setSubjectsUploadProgress(percent, text) {
  const progressContainer = document.getElementById('subjectsUploadProgressContainer');
  const progressFill = document.getElementById('subjectsUploadProgressFill');
  const progressText = document.getElementById('subjectsUploadProgressText');

  if (!progressContainer || !progressFill || !progressText) {
    return;
  }

  progressContainer.style.display = 'block';
  progressFill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  progressText.textContent = text || `${Math.round(percent)}%`;
}

function hideSubjectsUploadProgress() {
  const progressContainer = document.getElementById('subjectsUploadProgressContainer');
  if (progressContainer) {
    progressContainer.style.display = 'none';
  }
}

function formatSubjectsTimestamp(value) {
  if (!value) {
    return 'Never';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'Unknown';
  }

  return date.toLocaleString();
}

function renderSubjectsMetadata() {
  const lastUpdatedValue = document.getElementById('subjectsLastUpdatedValue');
  if (!lastUpdatedValue) {
    return;
  }

  const { lastUpdated, uploadedBy, recordCount } = subjectsState.metadata;
  const stamp = formatSubjectsTimestamp(lastUpdated);

  if (uploadedBy) {
    lastUpdatedValue.textContent = `${stamp} by ${uploadedBy} (${recordCount} records)`;
  } else {
    lastUpdatedValue.textContent = stamp;
  }
}

async function loadSubjectsMetadata() {
  try {
    const response = await fetch('/api/barcodesearch/metadata');
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || 'Failed to load subjects metadata');
    }

    const metadata = payload.metadata || {};
    subjectsState.metadata = {
      lastUpdated: metadata.lastUpdated || null,
      uploadedBy: metadata.uploadedBy || null,
      recordCount: Number(metadata.recordCount) || 0
    };

    renderSubjectsMetadata();
  } catch (error) {
    console.error('Error loading subjects metadata:', error);
    subjectsState.metadata = {
      lastUpdated: null,
      uploadedBy: null,
      recordCount: 0
    };
    renderSubjectsMetadata();
  }
}

function parseSubjectsCSVLine(line) {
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

function parseSubjectsCSVContent(csvContent) {
  const normalizedContent = String(csvContent || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalizedContent.split('\n').filter((line) => line.trim() !== '');

  if (lines.length < 2) {
    return [];
  }

  let headerRowIndex = -1;
  let headers = [];

  for (let i = 0; i < Math.min(5, lines.length); i += 1) {
    let testHeaders = parseSubjectsCSVLine(lines[i]);
    if (testHeaders.length === 1 && testHeaders[0].includes(',')) {
      testHeaders = parseSubjectsCSVLine(testHeaders[0]);
    }

    const normalizedHeaders = testHeaders.map((header) => header.replace(/^['"]|['"]$/g, '').trim());
    const hasBarcode = normalizedHeaders.some((header) => header.toLowerCase().includes('barcode'));
    const hasSubject = normalizedHeaders.some((header) => header.toLowerCase().includes('subject'));

    if (hasBarcode && hasSubject) {
      headerRowIndex = i;
      headers = normalizedHeaders;
      break;
    }
  }

  if (headerRowIndex === -1) {
    headerRowIndex = 0;
    headers = parseSubjectsCSVLine(lines[0]).map((header) => header.replace(/^['"]|['"]$/g, '').trim());
  }

  const records = [];
  for (let i = headerRowIndex + 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) {
      continue;
    }

    let values = parseSubjectsCSVLine(line);
    if (values.length === 1 && values[0].includes(',')) {
      values = parseSubjectsCSVLine(values[0]);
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

function normalizeSubjectsRecords(records) {
  return records
    .map((record) => {
      const keys = Object.keys(record || {});
      const barcodeKey = keys.find((key) => key.toLowerCase().includes('barcode'));
      const subjectKey = keys.find((key) => key.toLowerCase().includes('subject'));

      if (!barcodeKey || !subjectKey) {
        return null;
      }

      const item_barcode = String(record[barcodeKey] || '').trim();
      const subject = String(record[subjectKey] || '').trim();

      if (!item_barcode && !subject) {
        return null;
      }

      return { item_barcode, subject };
    })
    .filter((record) => record !== null);
}

function readSubjectsFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => resolve(String(event.target.result || ''));
    reader.onerror = () => reject(new Error('Failed to read CSV file.'));
    reader.readAsText(file);
  });
}

function readSubjectsFileAsArrayBuffer(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => resolve(event.target.result);
    reader.onerror = () => reject(new Error('Failed to read Excel file.'));
    reader.readAsArrayBuffer(file);
  });
}

async function parseSubjectsFile(file) {
  const fileExt = String(file.name || '').split('.').pop().toLowerCase();

  if (fileExt === 'csv') {
    const csvContent = await readSubjectsFileAsText(file);
    return parseSubjectsCSVContent(csvContent);
  }

  if (fileExt === 'xlsx' || fileExt === 'xls') {
    const data = await readSubjectsFileAsArrayBuffer(file);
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

async function uploadSubjectsChunk(chunkPayload) {
  const response = await fetch('/api/barcodesearch/upload-csv', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(chunkPayload)
  });

  const payload = await readJsonResponse(response);
  if (!response.ok) {
    throw new Error(payload.error || 'Failed to upload Subjects data');
  }

  return payload;
}

async function uploadSubjectsRecordsChunked(records) {
  const chunks = [];
  for (let i = 0; i < records.length; i += SUBJECTS_UPLOAD_CHUNK_SIZE) {
    chunks.push(records.slice(i, i + SUBJECTS_UPLOAD_CHUNK_SIZE));
  }

  const uploadStatus = document.getElementById('subjectsUploadStatus');
  let uploadSessionId = null;
  let finalPayload = null;

  for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
    const isFirstChunk = chunkIndex === 0;
    const isLastChunk = chunkIndex === chunks.length - 1;
    const currentChunk = chunks[chunkIndex];

    if (uploadStatus) {
      uploadStatus.textContent = `Uploading chunk ${chunkIndex + 1} of ${chunks.length}...`;
    }

    const payload = await uploadSubjectsChunk({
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
    setSubjectsUploadProgress(percent, `${percent}%`);
  }

  return finalPayload;
}

async function handleSubjectsUploadFileSelection(event) {
  const file = event.target.files && event.target.files[0];
  const uploadStatus = document.getElementById('subjectsUploadStatus');

  if (!file) {
    return;
  }

  setSubjectsUploading(true);
  setSubjectsUploadProgress(5, '5%');
  if (uploadStatus) {
    uploadStatus.textContent = 'Reading file...';
  }

  try {
    const parsedRecords = await parseSubjectsFile(file);
    setSubjectsUploadProgress(35, '35%');

    const normalizedRecords = normalizeSubjectsRecords(parsedRecords);
    if (normalizedRecords.length === 0) {
      throw new Error('No valid records found. Required columns: item_barcode and subject.');
    }

    if (uploadStatus) {
      uploadStatus.textContent = `Preparing ${normalizedRecords.length} records for upload...`;
    }
    setSubjectsUploadProgress(45, '45%');

    const payload = await uploadSubjectsRecordsChunked(normalizedRecords);
    setSubjectsUploadProgress(100, '100%');

    if (uploadStatus) {
      uploadStatus.textContent = payload.message || 'Subjects updated successfully.';
    }

    subjectsState.page = 1;
    await loadSubjectsData();
    await loadSubjectsMetadata();

    setTimeout(() => {
      hideSubjectsUploadProgress();
    }, 3000);
  } catch (error) {
    console.error('Subjects upload failed:', error);
    if (uploadStatus) {
      uploadStatus.textContent = `Error: ${error.message}`;
    }
    setSubjectsUploadProgress(100, 'Error');
  } finally {
    setSubjectsUploading(false);
    event.target.value = '';
  }
}

function initializeSubjectsUpload() {
  const uploadBtn = document.getElementById('subjectsUploadBtn');
  const fileInput = document.getElementById('subjectsDataFileInput');

  if (!uploadBtn || !fileInput) {
    return;
  }

  uploadBtn.addEventListener('click', () => {
    fileInput.click();
  });

  fileInput.addEventListener('change', handleSubjectsUploadFileSelection);
}

function renderSubjectsRows(items) {
  const body = document.getElementById('subjectsResultsBody');
  if (!body) {
    return;
  }

  body.innerHTML = '';

  if (!items || items.length === 0) {
    const row = body.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 2;
    cell.style.textAlign = 'center';
    cell.style.padding = '1.25rem';
    cell.textContent = 'No records found';
    return;
  }

  items.forEach((item) => {
    const row = body.insertRow();
    const barcodeCell = row.insertCell();
    const subjectCell = row.insertCell();

    barcodeCell.textContent = item.item_barcode || '';
    barcodeCell.style.fontFamily = 'monospace';
    subjectCell.textContent = item.subject || '';
  });
}

function renderSubjectsSummary() {
  const resultsInfo = document.getElementById('subjectsResultsInfo');
  const pageInfo = document.getElementById('subjectsPageInfo');

  if (resultsInfo) {
    if (subjectsState.total === 0) {
      resultsInfo.textContent = 'No records match the current search.';
    } else {
      const start = ((subjectsState.page - 1) * subjectsState.pageSize) + 1;
      const end = Math.min(subjectsState.page * subjectsState.pageSize, subjectsState.total);
      resultsInfo.textContent = `Showing ${start}-${end} of ${subjectsState.total} records`;
    }
  }

  if (pageInfo) {
    pageInfo.textContent = `Page ${subjectsState.page} of ${subjectsState.totalPages}`;
  }

  setSubjectsLoading(false);
}

async function loadSubjectsData() {
  const resultsInfo = document.getElementById('subjectsResultsInfo');
  setSubjectsLoading(true);
  if (resultsInfo) {
    resultsInfo.textContent = 'Loading...';
  }

  try {
    const params = new URLSearchParams({
      page: String(subjectsState.page),
      pageSize: String(subjectsState.pageSize),
      sortBy: 'barcode',
      sortOrder: 'ASC'
    });

    if (subjectsState.query) {
      params.set('q', subjectsState.query);
    }

    const response = await fetch(`/api/barcodesearch/items?${params.toString()}`);
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || 'Failed to load Subjects data');
    }

    const pagination = payload.pagination || {};
    subjectsState.page = Number(pagination.page) || 1;
    subjectsState.pageSize = Number(pagination.pageSize) || subjectsState.pageSize;
    subjectsState.total = Number(pagination.total) || 0;
    subjectsState.totalPages = Number(pagination.totalPages) || 1;

    renderSubjectsRows(Array.isArray(payload.items) ? payload.items : []);
    subjectsState.items = Array.isArray(payload.items) ? payload.items : [];
    renderSubjectsSummary();
  } catch (error) {
    console.error('Error loading Subjects data:', error);
    if (resultsInfo) {
      resultsInfo.textContent = `Error: ${error.message}`;
    }
    subjectsState.items = [];
    renderSubjectsRows([]);
    setSubjectsLoading(false);
  }
}

function escapeSubjectsCsvValue(value) {
  if (value === null || value === undefined || value === '') {
    return '';
  }

  const str = String(value).trim().replace(/"/g, '""');
  return /[,"\n]/.test(str) ? `"${str}"` : str;
}

function formatSubjectsBarcodeForCsv(value) {
  const str = String(value || '').trim();
  return str ? `="${str}"` : '';
}

function buildSubjectsCsv(items) {
  const headers = ['item_barcode', 'subject'];
  let csv = headers.join(',') + '\n';

  items.forEach((item) => {
    const row = [
      formatSubjectsBarcodeForCsv(item.item_barcode),
      escapeSubjectsCsvValue(item.subject)
    ];
    csv += row.join(',') + '\n';
  });

  return csv;
}

function triggerSubjectsCsvDownload(csvContent, filename) {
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

function downloadSubjectsVisibleCsv() {
  if (!subjectsState.items.length) {
    alert('No data to download');
    return;
  }

  const csv = buildSubjectsCsv(subjectsState.items);
  const timestamp = new Date().toISOString().slice(0, 10);
  triggerSubjectsCsvDownload(csv, `subjects_data_visible_${timestamp}.csv`);
}

// Reads a failed export response, which may be JSON from the app or an HTML
// error page from the hosting proxy, and returns a readable message.
async function readSubjectsExportError(response) {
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

async function downloadSubjectsFullCsv() {
  if (!subjectsState.total) {
    alert('No data available to download');
    return;
  }

  const filterMessage = subjectsState.query
    ? `\n\nActive search filter: "${subjectsState.query}"`
    : '\n\nNo search filter applied - downloading ALL records.';
  const confirmMessage = `This will download ${subjectsState.total.toLocaleString()} records as CSV.${filterMessage}\n\nDo you want to continue?`;

  if (!confirm(confirmMessage)) {
    return;
  }

  setSubjectsDownloading(true);

  const downloadFullBtn = document.getElementById('subjectsDownloadFullBtn');
  const originalText = downloadFullBtn ? downloadFullBtn.textContent : '';
  if (downloadFullBtn) {
    downloadFullBtn.textContent = 'Downloading...';
  }

  try {
    const params = new URLSearchParams({ sortBy: 'barcode', sortOrder: 'ASC' });
    if (subjectsState.query) {
      params.set('q', subjectsState.query);
    }

    // The server streams the CSV ready-made, so large exports never have to be
    // held as one JSON payload on either side.
    const response = await fetch(`/api/barcodesearch/export?${params.toString()}`);
    const contentType = response.headers.get('content-type') || '';

    if (!response.ok || !contentType.includes('text/csv')) {
      throw new Error(await readSubjectsExportError(response));
    }

    const blob = await response.blob();
    const timestamp = new Date().toISOString().slice(0, 10);
    triggerSubjectsCsvDownload(blob, `subjects_data_full_${timestamp}.csv`);
  } catch (error) {
    console.error('Error downloading full Subjects data:', error);
    alert(`Failed to download data: ${error.message}`);
  } finally {
    if (downloadFullBtn) {
      downloadFullBtn.textContent = originalText;
    }
    setSubjectsDownloading(false);
  }
}

function submitSubjectsSearch() {
  const input = document.getElementById('subjectsSearchInput');
  subjectsState.query = input ? input.value.trim() : '';
  subjectsState.page = 1;
  loadSubjectsData();
}

function clearSubjectsSearch() {
  const input = document.getElementById('subjectsSearchInput');
  if (input) {
    input.value = '';
  }
  subjectsState.query = '';
  subjectsState.page = 1;
  loadSubjectsData();
}

function goToPreviousSubjectsPage() {
  if (subjectsState.page <= 1) {
    return;
  }

  subjectsState.page -= 1;
  loadSubjectsData();
}

function goToNextSubjectsPage() {
  if (subjectsState.page >= subjectsState.totalPages) {
    return;
  }

  subjectsState.page += 1;
  loadSubjectsData();
}

function initializeSubjectsSection() {
  const searchInput = document.getElementById('subjectsSearchInput');
  const searchBtn = document.getElementById('subjectsSearchBtn');
  const clearBtn = document.getElementById('subjectsClearBtn');
  const refreshBtn = document.getElementById('subjectsRefreshBtn');
  const prevBtn = document.getElementById('subjectsPrevBtn');
  const nextBtn = document.getElementById('subjectsNextBtn');
  const pageSizeSelect = document.getElementById('subjectsPageSizeSelect');
  const downloadVisibleBtn = document.getElementById('subjectsDownloadVisibleBtn');
  const downloadFullBtn = document.getElementById('subjectsDownloadFullBtn');

  if (!searchInput || !searchBtn || !clearBtn || !refreshBtn || !prevBtn || !nextBtn || !pageSizeSelect) {
    return;
  }

  searchBtn.addEventListener('click', submitSubjectsSearch);
  clearBtn.addEventListener('click', clearSubjectsSearch);
  refreshBtn.addEventListener('click', loadSubjectsData);
  prevBtn.addEventListener('click', goToPreviousSubjectsPage);
  nextBtn.addEventListener('click', goToNextSubjectsPage);
  if (downloadVisibleBtn) downloadVisibleBtn.addEventListener('click', downloadSubjectsVisibleCsv);
  if (downloadFullBtn) downloadFullBtn.addEventListener('click', downloadSubjectsFullCsv);

  pageSizeSelect.addEventListener('change', (event) => {
    subjectsState.pageSize = Number(event.target.value) || 25;
    subjectsState.page = 1;
    loadSubjectsData();
  });

  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      submitSubjectsSearch();
    }
  });

  initializeSubjectsUpload();
  loadSubjectsData();
  loadSubjectsMetadata();
}

document.addEventListener('DOMContentLoaded', initializeSubjectsSection);
