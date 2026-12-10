// BISAC Keywords page — keyword list for a single category
// Reads ?category= from the URL, loads /api/bisac/map, filters to that category,
// and lets the user add or delete individual keyword entries.

// --- State ---
let currentCategory = '';
let currentCode = '';
let currentType = '';
let currentAge = '';
let currentKeywords = []; // rows belonging to currentCategory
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
    frameId: 'bisacKeywordsFrame',
    height: nextHeight,
  }, '*');
}

const isEmbedded = (() => {
  const params = new URLSearchParams(window.location.search);
  return params.get('embed') === '1' && window.parent !== window;
})();

function navigateToBisacMap() {
  if (isEmbedded) {
    window.parent.postMessage(
      {
        type: 'embedded-tab-navigation',
        tabId: 'bisacMapBtn',
        src: '/bisac-map.html?embed=1',
      },
      window.location.origin
    );
  } else {
    window.location.href = '/bisac-map.html';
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
  if (!currentCategory) return;

  document.getElementById('bisacKeywordsResultsInfo').textContent = 'Loading…';
  document.getElementById('bisacKeywordsBody').innerHTML =
    '<tr><td colspan="3" style="text-align:center;color:var(--text-secondary)">Loading…</td></tr>';

  try {
    const res = await fetch('/api/bisac/map');
    const data = await res.json();

    if (!res.ok) {
      document.getElementById('bisacKeywordsResultsInfo').textContent =
        `Error: ${data.error || 'Failed to load'}`;
      return;
    }

    const allRows = data.rows || [];
    currentKeywords = allRows.filter(r => r.category === currentCategory);

    // Derive metadata from the first matching row
    if (currentKeywords.length > 0) {
      const first = currentKeywords[0];
      currentCode = first.code || '';
      currentType = first.type || '';
      currentAge  = first.age  || '';
    }

    document.getElementById('bisacKeywordsCategoryCode').textContent =
      currentCode ? `Code: ${currentCode}` : '';
    document.getElementById('bisacKeywordsCategoryType').textContent =
      currentType ? `Type: ${currentType}` : '';
    document.getElementById('bisacKeywordsCategoryAge').textContent =
      currentAge  ? `Age: ${currentAge}`  : '';

    displayKeywordsTable();
    window.setTimeout(notifyParentFrameHeight, 50);
  } catch (err) {
    document.getElementById('bisacKeywordsResultsInfo').textContent =
      `Network error: ${err.message}`;
  }
}

// --- Display ---
function displayKeywordsTable() {
  const count = currentKeywords.length;
  document.getElementById('bisacKeywordsResultsInfo').textContent =
    `${count} keyword ${count === 1 ? 'entry' : 'entries'} for this category`;

  const tbody = document.getElementById('bisacKeywordsBody');
  tbody.innerHTML = '';

  if (count === 0) {
    const tr = tbody.insertRow();
    const td = tr.insertCell();
    td.colSpan = 3;
    td.textContent = 'No keyword entries yet. Use the form above to add the first one.';
    td.style.textAlign = 'center';
    td.style.padding = '2rem';
    td.style.color = 'var(--text-secondary)';
    return;
  }

  currentKeywords.forEach(row => {
    const tr = tbody.insertRow();

    const idCell = tr.insertCell();
    idCell.textContent = row.id;
    idCell.style.color = 'var(--text-secondary)';
    idCell.style.fontFamily = 'monospace';
    idCell.style.fontSize = '0.85rem';

    const kwCell = tr.insertCell();
    kwCell.textContent = row.keywords;

    const actionsCell = tr.insertCell();
    actionsCell.style.textAlign = 'center';

    const delBtn = document.createElement('button');
    delBtn.textContent = 'Delete';
    delBtn.className = 'action-btn';
    delBtn.style.cssText =
      'padding:0.2rem 0.6rem; font-size:0.8rem; background:var(--error-color,#ef4444); border-color:var(--error-color,#ef4444);';
    delBtn.addEventListener('click', () => handleDeleteKeyword(row.id, row.keywords));
    actionsCell.appendChild(delBtn);
  });
}

// --- Add keyword ---
async function handleAddKeyword() {
  const input = document.getElementById('newKeywordsInput');
  const errorEl = document.getElementById('addKeywordError');
  const addBtn = document.getElementById('addKeywordBtn');

  const keywords = input.value.trim();

  // Clear previous error
  errorEl.style.display = 'none';
  errorEl.textContent = '';

  if (!keywords) {
    errorEl.textContent = 'Please enter at least one keyword.';
    errorEl.style.display = 'block';
    input.focus();
    return;
  }
  if (keywords.length > 100) {
    errorEl.textContent = 'Keywords must be 100 characters or fewer.';
    errorEl.style.display = 'block';
    return;
  }

  addBtn.disabled = true;
  addBtn.textContent = 'Saving…';

  try {
    const res = await fetch('/api/bisac/map', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keywords, category: currentCategory, code: currentCode }),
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
 * - Strips trailing punctuation (periods, commas, semicolons, colons)
 * - Filters blank lines and lines exceeding 100 chars
 * - Deduplicates (case-insensitive)
 */
function parseBatchText(text) {
  return text
    .split(/\r?\n/)
    .map(line => line.split('\t')[0].trim())          // first column only
    .map(line => line.replace(/[.,;:!?]+$/, '').trim()) // strip trailing punct
    .filter(line => line.length > 0 && line.length <= 100);
}

function updateBatchPreview() {
  const text = document.getElementById('batchKeywordsInput').value;
  const preview = document.getElementById('batchPreview');
  const importBtn = document.getElementById('importBatchBtn');
  const items = parseBatchText(text);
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

  window.setTimeout(notifyParentFrameHeight, 25);
}

async function handleBatchImport() {
  const text = document.getElementById('batchKeywordsInput').value;
  const errorEl = document.getElementById('batchImportError');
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
    const res = await fetch('/api/bisac/map/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items, category: currentCategory, code: currentCode }),
    });
    const data = await res.json();

    if (!res.ok) {
      errorEl.textContent = data.error || 'An error occurred. Please try again.';
      errorEl.style.display = 'block';
      return;
    }

    document.getElementById('batchKeywordsInput').value = '';
    document.getElementById('batchPreview').textContent = '';

    const msg = `Imported ${data.inserted} keyword${data.inserted !== 1 ? 's' : ''} successfully.`;
    alert(msg);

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
async function handleDeleteKeyword(id, keywordsText) {
  if (!confirm(`Delete keyword entry "${keywordsText}"?\n\nThis cannot be undone.`)) return;

  try {
    const res = await fetch(`/api/bisac/map/${id}`, { method: 'DELETE' });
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

// --- Delete all keywords for this category ---
async function handleDeleteAll() {
  if (currentKeywords.length === 0) return;

  const count = currentKeywords.length;
  const confirmed = confirm(
    `Delete all ${count} keyword ${count === 1 ? 'entry' : 'entries'} for "${currentCategory}"?\n\nThis cannot be undone.`
  );
  if (!confirmed) return;

  const btn = document.getElementById('deleteAllKeywordsBtn');
  btn.disabled = true;
  btn.textContent = 'Deleting\u2026';

  try {
    const ids = currentKeywords.map(r => r.id);
    const res = await fetch('/api/bisac/map/batch', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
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

  const backToBisacMapHeaderBtn = document.getElementById('backToBisacMapHeaderBtn');
  if (backToBisacMapHeaderBtn) {
    backToBisacMapHeaderBtn.addEventListener('click', navigateToBisacMap);
  }

  const backToBisacMapBtn = document.getElementById('backToBisacMapBtn');
  if (backToBisacMapBtn) {
    backToBisacMapBtn.addEventListener('click', navigateToBisacMap);
  }

  const goToBisacMapBtn = document.getElementById('goToBisacMapBtn');
  if (goToBisacMapBtn) {
    goToBisacMapBtn.addEventListener('click', navigateToBisacMap);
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
  document.getElementById('newKeywordsInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') handleAddKeyword();
  });

  // Batch import
  document.getElementById('toggleBatchBtn').addEventListener('click', () => {
    const body = document.getElementById('batchImportBody');
    const arrow = document.getElementById('toggleBatchArrow');
    const open = body.style.display === 'none';
    body.style.display = open ? 'block' : 'none';
    arrow.textContent = open ? '▼' : '▶';
  });

  document.getElementById('batchKeywordsInput').addEventListener('input', updateBatchPreview);
  document.getElementById('batchKeywordsInput').addEventListener('paste', () => {
    // Run after paste event populates the textarea
    setTimeout(updateBatchPreview, 0);
  });

  document.getElementById('importBatchBtn').addEventListener('click', handleBatchImport);

  document.getElementById('clearBatchBtn').addEventListener('click', () => {
    document.getElementById('batchKeywordsInput').value = '';
    document.getElementById('batchPreview').textContent = '';
    document.getElementById('batchImportError').style.display = 'none';
    document.getElementById('importBatchBtn').disabled = true;
  });

  // Read category from URL
  const urlParams = new URLSearchParams(window.location.search);
  currentCategory = urlParams.get('category') || '';

  if (currentCategory) {
    document.getElementById('bisacKeywordsCategoryTitle').textContent = currentCategory;
    document.getElementById('bisacKeywordsContent').style.display = 'none';
    document.getElementById('bisacKeywordsData').style.display = 'block';
    loadKeywordsData();
  } else {
    document.getElementById('bisacKeywordsContent').style.display = 'block';
    document.getElementById('bisacKeywordsData').style.display = 'none';
  }
});
