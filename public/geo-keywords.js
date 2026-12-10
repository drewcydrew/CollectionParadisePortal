// Geographic Keywords page — keyword list for a single location
// Reads ?location= from the URL, loads /api/geographic/keywords, and lets
// the user add or delete individual keyword entries.

// --- State ---
let currentLocation = '';
let currentKeywords = []; // array of keyword strings
let lastReportedFrameHeight = 0;

function notifyParentFrameHeight() {
  if (window === window.parent) return;

  const height = Math.max(
    document.body ? document.body.scrollHeight : 0,
    document.documentElement ? document.documentElement.scrollHeight : 0,
    document.body ? document.body.offsetHeight : 0,
    document.documentElement ? document.documentElement.offsetHeight : 0
  );

  if (!height) return;

  const nextHeight = Math.ceil(height + 24);
  if (Math.abs(nextHeight - lastReportedFrameHeight) < 10) return;

  lastReportedFrameHeight = nextHeight;
  window.parent.postMessage({
    type: 'resize-embedded-frame',
    frameId: 'geoKeywordsFrame',
    height: nextHeight,
  }, '*');
}

const isEmbedded = (() => {
  const params = new URLSearchParams(window.location.search);
  return params.get('embed') === '1' && window.parent !== window;
})();

function navigateToGeoLocations() {
  if (isEmbedded) {
    window.parent.postMessage(
      {
        type: 'embedded-tab-navigation',
        tabId: 'geoLocationsBtn',
        src: '/geo-locations.html?embed=1',
      },
      window.location.origin
    );
  } else {
    window.location.href = '/geo-locations.html';
  }
}

function navigateToMainMenu() {
  window.location.href = '/';
}

// --- Logout ---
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

// --- Load data ---
async function loadKeywordsData() {
  if (!currentLocation) return;

  document.getElementById('geoKeywordsResultsInfo').textContent = 'Loading…';
  document.getElementById('geoKeywordsBody').innerHTML =
    '<tr><td colspan="2" style="text-align:center;color:var(--text-secondary)">Loading…</td></tr>';

  try {
    const res = await fetch(
      `/api/geographic/keywords?location=${encodeURIComponent(currentLocation)}`
    );
    const data = await res.json();

    if (!res.ok) {
      document.getElementById('geoKeywordsResultsInfo').textContent =
        `Error: ${data.error || 'Failed to load'}`;
      return;
    }

    currentKeywords = data.keywords || [];
    displayKeywordsTable();
    window.setTimeout(notifyParentFrameHeight, 50);
  } catch (err) {
    document.getElementById('geoKeywordsResultsInfo').textContent =
      `Network error: ${err.message}`;
  }
}

// --- Display ---
function displayKeywordsTable() {
  const count = currentKeywords.length;
  document.getElementById('geoKeywordsResultsInfo').textContent =
    `${count} keyword ${count === 1 ? 'entry' : 'entries'} for this location`;

  const tbody = document.getElementById('geoKeywordsBody');
  tbody.innerHTML = '';

  if (count === 0) {
    const tr = tbody.insertRow();
    const td = tr.insertCell();
    td.colSpan = 2;
    td.textContent = 'No keywords yet. Use the form above to add the first one.';
    td.style.textAlign = 'center';
    td.style.padding = '2rem';
    td.style.color = 'var(--text-secondary)';
    return;
  }

  currentKeywords.forEach(keyword => {
    const tr = tbody.insertRow();

    const kwCell = tr.insertCell();
    kwCell.textContent = keyword;

    const actionsCell = tr.insertCell();
    actionsCell.style.textAlign = 'center';

    const delBtn = document.createElement('button');
    delBtn.textContent = 'Delete';
    delBtn.className = 'action-btn';
    delBtn.style.cssText =
      'padding:0.2rem 0.6rem; font-size:0.8rem; background:var(--error-color,#ef4444); border-color:var(--error-color,#ef4444);';
    delBtn.addEventListener('click', () => handleDeleteKeyword(keyword));
    actionsCell.appendChild(delBtn);
  });
}

// --- Add keyword ---
async function handleAddKeyword() {
  const input   = document.getElementById('newKeywordInput');
  const errorEl = document.getElementById('addKeywordError');
  const addBtn  = document.getElementById('addKeywordBtn');

  const keyword = input.value.trim();

  errorEl.style.display = 'none';
  errorEl.textContent = '';

  if (!keyword) {
    errorEl.textContent = 'Please enter a keyword.';
    errorEl.style.display = 'block';
    input.focus();
    return;
  }
  if (keyword.length > 50) {
    errorEl.textContent = 'Keyword must be 50 characters or fewer.';
    errorEl.style.display = 'block';
    return;
  }

  addBtn.disabled = true;
  addBtn.textContent = 'Saving…';

  try {
    const res = await fetch('/api/geographic/keywords', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ location: currentLocation, keyword }),
    });
    const data = await res.json();

    if (!res.ok) {
      errorEl.textContent = data.error || 'An error occurred. Please try again.';
      errorEl.style.display = 'block';
      return;
    }

    input.value = '';
    await loadKeywordsData();
  } catch (err) {
    errorEl.textContent = `Network error: ${err.message}`;
    errorEl.style.display = 'block';
  } finally {
    addBtn.disabled = false;
    addBtn.textContent = '+ Add Keyword';
  }
}

// --- Batch import ---

/**
 * Parse raw pasted text into an array of cleaned keyword strings.
 * - Splits on newlines (handles CRLF and LF)
 * - Takes only the first tab-delimited column (handles Excel multi-column pastes)
 * - Strips trailing punctuation (periods, commas, semicolons, colons, etc.)
 * - Filters blank lines and lines exceeding 50 chars
 * - Deduplicates (case-insensitive)
 */
function parseBatchText(text) {
  const seen = new Set();
  return text
    .split(/\r?\n/)
    .map(line => line.split('\t')[0].trim())
    .map(line => line.replace(/[.,;:!?]+$/, '').trim())
    .filter(line => {
      if (line.length === 0 || line.length > 50) return false;
      const key = line.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function updateBatchPreview() {
  const text      = document.getElementById('batchKeywordsInput').value;
  const preview   = document.getElementById('batchPreview');
  const importBtn = document.getElementById('importBatchBtn');
  const items     = parseBatchText(text);

  if (text.trim().length === 0) {
    preview.textContent = '';
    importBtn.disabled = true;
  } else if (items.length === 0) {
    preview.textContent = 'No valid keywords detected.';
    importBtn.disabled = true;
  } else {
    preview.textContent = `${items.length} keyword${items.length === 1 ? '' : 's'} ready to import.`;
    importBtn.disabled = false;
  }
}

async function handleBatchImport() {
  const text      = document.getElementById('batchKeywordsInput').value;
  const errorEl   = document.getElementById('batchImportError');
  const importBtn = document.getElementById('importBatchBtn');

  errorEl.style.display = 'none';
  errorEl.textContent = '';

  const items = parseBatchText(text);
  if (items.length === 0) {
    errorEl.textContent = 'No valid keywords to import.';
    errorEl.style.display = 'block';
    return;
  }

  importBtn.disabled = true;
  importBtn.textContent = `Importing ${items.length}…`;

  try {
    const res = await fetch('/api/geographic/keywords/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ location: currentLocation, keywords: items }),
    });
    const data = await res.json();

    if (!res.ok) {
      errorEl.textContent = data.error || 'An error occurred. Please try again.';
      errorEl.style.display = 'block';
      return;
    }

    document.getElementById('batchKeywordsInput').value = '';
    document.getElementById('batchPreview').textContent = '';

    alert(`Imported ${data.inserted} keyword${data.inserted !== 1 ? 's' : ''} successfully.`);
    await loadKeywordsData();
  } catch (err) {
    errorEl.textContent = `Network error: ${err.message}`;
    errorEl.style.display = 'block';
  } finally {
    importBtn.disabled = false;
    importBtn.textContent = '⬆ Import Keywords';
  }
}

// --- Delete keyword ---
async function handleDeleteKeyword(keyword) {
  if (!confirm(`Delete keyword "${keyword}"?\n\nThis cannot be undone.`)) return;

  try {
    const res = await fetch('/api/geographic/keywords', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ location: currentLocation, keyword }),
    });
    const data = await res.json();

    if (!res.ok) {
      alert(`Delete failed: ${data.error || 'Unknown error'}`);
      return;
    }

    await loadKeywordsData();
  } catch (err) {
    alert(`Network error: ${err.message}`);
  }
}

// --- Delete all keywords for this location ---
async function handleDeleteAll() {
  if (currentKeywords.length === 0) return;

  const count = currentKeywords.length;
  const confirmed = confirm(
    `Delete all ${count} keyword ${count === 1 ? 'entry' : 'entries'} for "${currentLocation}"?\n\nThis cannot be undone.`
  );
  if (!confirmed) return;

  const btn = document.getElementById('deleteAllKeywordsBtn');
  btn.disabled = true;
  btn.textContent = 'Deleting\u2026';

  try {
    const res = await fetch(
      `/api/geographic/keywords/all?location=${encodeURIComponent(currentLocation)}`,
      { method: 'DELETE' }
    );
    const data = await res.json();

    if (!res.ok) {
      alert(`Delete failed: ${data.error || 'Unknown error'}`);
      return;
    }

    await loadKeywordsData();
  } catch (err) {
    alert(`Network error: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '\uD83D\uDDD1 Delete All';
  }
}

// --- Init ---
document.addEventListener('DOMContentLoaded', () => {
  if (typeof ResizeObserver !== 'undefined') {
    const frameResizeObserver = new ResizeObserver(() => {
      notifyParentFrameHeight();
    });
    frameResizeObserver.observe(document.body);
  }

  const backToLocationsHeaderBtn = document.getElementById('backToLocationsHeaderBtn');
  if (backToLocationsHeaderBtn) {
    backToLocationsHeaderBtn.addEventListener('click', navigateToGeoLocations);
  }

  const backToLocationsBtn = document.getElementById('backToLocationsBtn');
  if (backToLocationsBtn) {
    backToLocationsBtn.addEventListener('click', navigateToGeoLocations);
  }

  const goToLocationsBtn = document.getElementById('goToLocationsBtn');
  if (goToLocationsBtn) {
    goToLocationsBtn.addEventListener('click', navigateToGeoLocations);
  }

  const mainMenuBtn = document.getElementById('mainMenuBtn');
  if (mainMenuBtn) {
    mainMenuBtn.addEventListener('click', navigateToMainMenu);
  }

  document.getElementById('logoutBtn').addEventListener('click', handleLogout);
  document.getElementById('refreshKeywordsBtn').addEventListener('click', loadKeywordsData);
  document.getElementById('addKeywordBtn').addEventListener('click', handleAddKeyword);
  document.getElementById('deleteAllKeywordsBtn').addEventListener('click', handleDeleteAll);

  // Allow Enter key to submit the add form
  document.getElementById('newKeywordInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') handleAddKeyword();
  });

  // Batch import toggle
  document.getElementById('toggleBatchBtn').addEventListener('click', () => {
    const body  = document.getElementById('batchImportBody');
    const arrow = document.getElementById('toggleBatchArrow');
    const open  = body.style.display === 'none';
    body.style.display = open ? 'block' : 'none';
    arrow.textContent  = open ? '▼' : '▶';
  });

  document.getElementById('batchKeywordsInput').addEventListener('input', updateBatchPreview);
  document.getElementById('batchKeywordsInput').addEventListener('paste', () => {
    setTimeout(updateBatchPreview, 0);
  });

  document.getElementById('importBatchBtn').addEventListener('click', handleBatchImport);

  document.getElementById('clearBatchBtn').addEventListener('click', () => {
    document.getElementById('batchKeywordsInput').value = '';
    document.getElementById('batchPreview').textContent = '';
    document.getElementById('batchImportError').style.display = 'none';
    document.getElementById('importBatchBtn').disabled = true;
  });

  // Read location from URL
  const urlParams = new URLSearchParams(window.location.search);
  currentLocation = urlParams.get('location') || '';

  if (currentLocation) {
    document.getElementById('geoKeywordsLocationTitle').textContent = currentLocation;
    document.getElementById('geoKeywordsContent').style.display = 'none';
    document.getElementById('geoKeywordsData').style.display = 'block';
    loadKeywordsData();
  } else {
    document.getElementById('geoKeywordsContent').style.display = 'block';
    document.getElementById('geoKeywordsData').style.display = 'none';
  }
});
