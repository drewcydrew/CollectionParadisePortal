const excludedTitlesApiUrl = '/api/exclusion-list';
let excludedTitleRows = [];
let lastReportedFrameHeight = 0;

function isExcludedTitlesEmbedded() {
  return new URLSearchParams(window.location.search).get('embed') === '1' &&
    window.parent !== window;
}

function notifyExcludedTitlesFrameHeight() {
  if (!isExcludedTitlesEmbedded()) return;

  const height = Math.max(
    document.body.scrollHeight,
    document.documentElement.scrollHeight,
    document.body.offsetHeight,
    document.documentElement.offsetHeight
  );
  const nextHeight = Math.ceil(height + 24);
  if (!nextHeight || Math.abs(nextHeight - lastReportedFrameHeight) < 10) return;

  lastReportedFrameHeight = nextHeight;
  window.parent.postMessage({
    type: 'resize-embedded-frame',
    frameId: 'appDataExcludedTitlesFrame',
    height: nextHeight,
  }, '*');
}

function setExcludedTitlesStatus(message, isError = false) {
  const status = document.getElementById('excludedTitlesStatus');
  status.textContent = message;
  status.style.color = isError
    ? 'var(--error-color, #ef4444)'
    : 'var(--text-secondary)';
}

async function readApiResponse(response) {
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || 'The request failed.');
  }
  return data;
}

async function loadExcludedTitles() {
  const tbody = document.getElementById('excludedTitlesBody');
  tbody.replaceChildren();
  const loadingRow = tbody.insertRow();
  const loadingCell = loadingRow.insertCell();
  loadingCell.colSpan = 7;
  loadingCell.textContent = 'Loading...';
  loadingCell.style.textAlign = 'center';

  try {
    const data = await readApiResponse(await fetch(excludedTitlesApiUrl));
    excludedTitleRows = data.rows;
    renderExcludedTitles();
    window.setTimeout(notifyExcludedTitlesFrameHeight, 50);
  } catch (error) {
    setExcludedTitlesStatus(`Failed to load excluded titles: ${error.message}`, true);
    loadingCell.textContent = 'Unable to load excluded titles.';
    window.setTimeout(notifyExcludedTitlesFrameHeight, 50);
  }
}

function formatExcludedTitleExpiry(entry) {
  if (!entry.expires_at) return { text: 'Permanent', muted: false };
  const date = new Date(entry.expires_at);
  const formatted = Number.isNaN(date.getTime())
    ? String(entry.expires_at)
    : date.toLocaleDateString();
  return entry.expired
    ? { text: `Expired ${formatted}`, muted: true }
    : { text: formatted, muted: false };
}

function renderExcludedTitles() {
  const tbody = document.getElementById('excludedTitlesBody');
  tbody.replaceChildren();

  const count = excludedTitleRows.length;
  const expiredCount = excludedTitleRows.filter(entry => entry.expired).length;
  setExcludedTitlesStatus(
    `${count} excluded ${count === 1 ? 'title' : 'titles'}${expiredCount ? ` (${expiredCount} expired)` : ''}`
  );

  if (count === 0) {
    const row = tbody.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 7;
    cell.textContent = 'No excluded titles yet. Add a barcode above or upload a CSV.';
    cell.style.textAlign = 'center';
    cell.style.padding = '1.5rem';
    cell.style.color = 'var(--text-secondary)';
    return;
  }

  for (const entry of excludedTitleRows) {
    const row = tbody.insertRow();
    const idCell = row.insertCell();
    idCell.textContent = String(entry.id);

    const barcodeCell = row.insertCell();
    const barcodeInput = document.createElement('input');
    barcodeInput.type = 'text';
    barcodeInput.maxLength = 50;
    barcodeInput.required = true;
    barcodeInput.value = entry.barcode;
    barcodeInput.className = 'excluded-title-barcode';
    barcodeInput.setAttribute('aria-label', `Barcode for row ${entry.id}`);
    barcodeCell.appendChild(barcodeInput);

    const hasBookDetails = Boolean(
      entry.catalog_title || entry.catalog_author || entry.item_library_code
    );
    for (const value of [entry.catalog_title, entry.catalog_author, entry.item_library_code]) {
      const detailCell = row.insertCell();
      if (value) {
        detailCell.textContent = value;
      } else {
        detailCell.textContent = hasBookDetails ? '—' : 'Not found';
        detailCell.style.color = 'var(--text-secondary)';
        detailCell.style.fontStyle = hasBookDetails ? 'normal' : 'italic';
      }
    }

    const expiry = formatExcludedTitleExpiry(entry);
    const expiryCell = row.insertCell();
    expiryCell.textContent = expiry.text;
    if (expiry.muted) {
      expiryCell.style.color = 'var(--text-secondary)';
      expiryCell.style.fontStyle = 'italic';
    }

    const actionsCell = row.insertCell();
    actionsCell.className = 'excluded-title-actions';
    const saveButton = document.createElement('button');
    saveButton.type = 'button';
    saveButton.textContent = 'Save';
    saveButton.className = 'action-btn';
    saveButton.style.cssText = 'padding:0.25rem 0.55rem; font-size:0.8rem;';
    saveButton.addEventListener('click', () => updateExcludedTitle(entry.id, barcodeInput, saveButton));
    actionsCell.appendChild(saveButton);

    const deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.textContent = 'Delete';
    deleteButton.className = 'action-btn';
    deleteButton.style.cssText =
      'padding:0.25rem 0.55rem; margin-left:0.35rem; font-size:0.8rem; background:var(--error-color,#ef4444); border-color:var(--error-color,#ef4444);';
    deleteButton.addEventListener('click', () => deleteExcludedTitle(entry.id, deleteButton));
    actionsCell.appendChild(deleteButton);
  }

}

async function addExcludedTitle(event) {
  event.preventDefault();
  const input = document.getElementById('newExcludedTitleBarcode');
  const button = document.getElementById('addExcludedTitleBtn');
  const barcode = input.value.trim();
  if (!barcode) {
    setExcludedTitlesStatus('Enter a barcode to add.', true);
    input.focus();
    return;
  }

  button.disabled = true;
  try {
    await readApiResponse(await fetch(excludedTitlesApiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        barcode,
        duration: document.getElementById('newExcludedTitleDuration').value,
      }),
    }));
    input.value = '';
    await loadExcludedTitles();
  } catch (error) {
    setExcludedTitlesStatus(`Failed to add barcode: ${error.message}`, true);
  } finally {
    button.disabled = false;
  }
}

async function updateExcludedTitle(id, input, button) {
  const barcode = input.value.trim();
  if (!barcode) {
    setExcludedTitlesStatus('Barcode is required.', true);
    input.focus();
    return;
  }

  button.disabled = true;
  try {
    await readApiResponse(await fetch(`${excludedTitlesApiUrl}/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ barcode }),
    }));
    await loadExcludedTitles();
  } catch (error) {
    setExcludedTitlesStatus(`Failed to save barcode: ${error.message}`, true);
  } finally {
    button.disabled = false;
  }
}

async function deleteExcludedTitle(id, button) {
  if (!window.confirm(`Delete excluded title row ${id}?`)) return;

  button.disabled = true;
  try {
    await readApiResponse(await fetch(`${excludedTitlesApiUrl}/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }));
    await loadExcludedTitles();
  } catch (error) {
    setExcludedTitlesStatus(`Failed to delete barcode: ${error.message}`, true);
    button.disabled = false;
  }
}

function escapeCsvField(value) {
  const text = String(value == null ? '' : value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function downloadExcludedTitlesCsv() {
  const lines = [
    ['barcode'],
    ...excludedTitleRows.map(entry => [entry.barcode]),
  ].map(row => row.map(escapeCsvField).join(','));
  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'excluded-titles.csv';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function parseExcludedTitlesCsv(text) {
  const input = String(text).replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let afterQuote = false;

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    const next = input[index + 1];

    if (inQuotes) {
      if (character === '"' && next === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        inQuotes = false;
        afterQuote = true;
      } else {
        field += character;
      }
      continue;
    }

    if (afterQuote && character !== ',' && character !== '\n' && character !== '\r') {
      throw new Error('Unexpected text after a quoted CSV value.');
    }

    if (character === '"') {
      if (field.length !== 0 || afterQuote) throw new Error('Invalid CSV quoting.');
      inQuotes = true;
    } else if (character === ',') {
      row.push(field.trim());
      field = '';
      afterQuote = false;
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && next === '\n') index += 1;
      row.push(field.trim());
      if (row.some(value => value !== '')) rows.push(row);
      row = [];
      field = '';
      afterQuote = false;
    } else {
      field += character;
    }
  }

  if (inQuotes) throw new Error('CSV contains an unterminated quoted value.');
  row.push(field.trim());
  if (row.some(value => value !== '')) rows.push(row);

  if (!rows.length || rows[0].length !== 1 || rows[0][0].toLowerCase() !== 'barcode') {
    throw new Error('CSV must start with a single "barcode" column header.');
  }
  rows.shift();
  return rows.map((csvRow, index) => {
    if (csvRow.length !== 1 || !csvRow[0]) {
      throw new Error(`CSV row ${index + 1} must contain one non-empty barcode.`);
    }
    if (csvRow[0].length > 50) {
      throw new Error(`CSV row ${index + 1} barcode exceeds 50 characters.`);
    }
    return csvRow[0];
  });
}

async function uploadExcludedTitlesCsv(file) {
  const mode = document.getElementById('excludedTitlesUploadMode').value;
  if (mode === 'replace' &&
      !window.confirm('Replace all existing excluded titles with the contents of this CSV?')) {
    return;
  }

  const uploadButton = document.getElementById('uploadExcludedTitlesBtn');
  uploadButton.disabled = true;
  setExcludedTitlesStatus('Reading CSV...');

  try {
    const barcodes = parseExcludedTitlesCsv(await file.text());
    if (barcodes.length === 0 && mode === 'append') {
      throw new Error('The CSV contains no barcodes to append.');
    }
    setExcludedTitlesStatus(`Uploading ${barcodes.length} barcode${barcodes.length === 1 ? '' : 's'}...`);
    const duration = document.getElementById('excludedTitlesUploadDuration').value;
    const data = await readApiResponse(await fetch(`${excludedTitlesApiUrl}/upload-csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, barcodes, duration }),
    }));
    setExcludedTitlesStatus(
      `${mode === 'replace' ? 'Replaced' : 'Appended'} ${data.inserted} excluded title${data.inserted === 1 ? '' : 's'}.`
    );
    await loadExcludedTitles();
  } catch (error) {
    setExcludedTitlesStatus(`CSV upload failed: ${error.message}`, true);
  } finally {
    uploadButton.disabled = false;
    document.getElementById('excludedTitlesCsvInput').value = '';
  }
}

async function handleExcludedTitlesLogout() {
  try {
    const response = await fetch('/api/logout', { method: 'POST' });
    if (response.ok) {
      window.location.href = '/login.html';
      return;
    }
    setExcludedTitlesStatus('Logout failed. Please try again.', true);
  } catch (error) {
    setExcludedTitlesStatus(`Logout failed: ${error.message}`, true);
  }
}

function navigateFromExcludedTitles() {
  if (isExcludedTitlesEmbedded()) {
    window.parent.postMessage({
      type: 'embedded-tab-navigation',
      interfaceName: 'appdata',
      tabId: 'appDataExcludedTitlesBtn',
    }, window.location.origin);
    return;
  }
  window.location.href = '/';
}

document.getElementById('addExcludedTitleForm').addEventListener('submit', addExcludedTitle);
document.getElementById('refreshExcludedTitlesBtn').addEventListener('click', loadExcludedTitles);
document.getElementById('downloadExcludedTitlesBtn').addEventListener('click', downloadExcludedTitlesCsv);
document.getElementById('uploadExcludedTitlesBtn').addEventListener('click', () => {
  document.getElementById('excludedTitlesCsvInput').click();
});
document.getElementById('excludedTitlesCsvInput').addEventListener('change', event => {
  const [file] = event.target.files;
  if (file) uploadExcludedTitlesCsv(file);
});
document.getElementById('logoutBtn').addEventListener('click', handleExcludedTitlesLogout);
document.getElementById('mainMenuBtn').addEventListener('click', navigateFromExcludedTitles);
loadExcludedTitles();
