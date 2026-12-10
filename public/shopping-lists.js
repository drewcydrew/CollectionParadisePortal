// Acquisitions overview page
// Loads all list summaries from /api/shopping-lists, renders a clickable table
// that navigates to shopping-list-detail.html?list=...

// --- State ---
let allLists = [];
let currentSortField = 'name';
let currentSortDirection = 'asc';
let searchText = '';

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

let lastReportedFrameHeight = 0;
let resizeNotifyTimer = null;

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
    frameId: 'appDataShoppingListsFrame',
    height: nextHeight,
  }, '*');
}

function requestNotifyParentFrameHeight(delay = 50) {
  if (resizeNotifyTimer) {
    window.clearTimeout(resizeNotifyTimer);
  }

  resizeNotifyTimer = window.setTimeout(() => {
    notifyParentFrameHeight();
  }, delay);
}

function navigateToShoppingListDetail(listName) {
  const targetUrl = `/shopping-list-detail.html?list=${encodeURIComponent(listName)}`;
  if (isEmbedded()) {
    window.parent.postMessage({
      type: 'embedded-tab-navigation',
      interfaceName: 'appdata',
      sectionId: 'appDataShoppingListDetailSection',
      src: `${targetUrl}&embed=1`
    }, '*');
    return;
  }

  window.location.href = targetUrl;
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
async function loadShoppingLists() {
  document.getElementById('slTotalCount').textContent = 'Loading...';
  document.getElementById('slListCount').textContent = 'Loading...';
  document.getElementById('slShowingCount').textContent = '-';
  document.getElementById('slResultsInfo').textContent = 'Loading...';
  document.getElementById('slBody').innerHTML =
    '<tr><td colspan="3" style="text-align:center;color:var(--text-secondary)">Loading…</td></tr>';

  try {
    const res = await fetch('/api/shopping-lists');
    const data = await res.json();

    if (!res.ok) {
      document.getElementById('slResultsInfo').textContent =
        `Error: ${data.error || 'Failed to load'}`;
      return;
    }

    allLists = data.rows || [];

    document.getElementById('slTotalCount').textContent = data.total ?? 0;
    document.getElementById('slListCount').textContent = allLists.length;

    displayListsTable();
    requestNotifyParentFrameHeight();
  } catch (err) {
    document.getElementById('slResultsInfo').textContent =
      `Network error: ${err.message}`;
  }
}

// --- Display ---
function displayListsTable() {
  let filtered = allLists;

  if (searchText) {
    const lower = searchText.toLowerCase();
    filtered = filtered.filter(r => r.name.toLowerCase().includes(lower));
  }

  // Sort
  filtered = [...filtered].sort((a, b) => {
    let aVal = a[currentSortField];
    let bVal = b[currentSortField];
    if (typeof aVal === 'string') aVal = aVal.toLowerCase();
    if (typeof bVal === 'string') bVal = bVal.toLowerCase();
    if (aVal < bVal) return currentSortDirection === 'asc' ? -1 : 1;
    if (aVal > bVal) return currentSortDirection === 'asc' ? 1 : -1;
    return 0;
  });

  document.getElementById('slShowingCount').textContent = filtered.length;
  document.getElementById('slResultsInfo').textContent =
    `Showing ${filtered.length} of ${allLists.length} lists`;

  updateSortIndicators();

  const tbody = document.getElementById('slBody');
  tbody.innerHTML = '';

  if (filtered.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="3" style="text-align:center;color:var(--text-secondary)">No lists found.</td></tr>';
    return;
  }

  filtered.forEach(row => {
    const tr = tbody.insertRow();
    tr.style.cursor = 'pointer';
    tr.title = 'Click to view and edit this acquisition';

    tr.addEventListener('click', () => {
      navigateToShoppingListDetail(row.name);
    });

    const nameCell = tr.insertCell();
    nameCell.textContent = row.name;
    nameCell.style.fontWeight = '500';

    const countCell = tr.insertCell();
    countCell.textContent = row.count;
    countCell.style.textAlign = 'center';

    const actionsCell = tr.insertCell();
    actionsCell.style.textAlign = 'center';

    const viewBtn = document.createElement('button');
    viewBtn.textContent = 'View';
    viewBtn.className = 'action-btn';
    viewBtn.style.cssText = 'padding:0.2rem 0.6rem; font-size:0.8rem; margin-right: 0.4rem;';
    viewBtn.addEventListener('click', e => {
      e.stopPropagation();
      navigateToShoppingListDetail(row.name);
    });

    const delBtn = document.createElement('button');
    delBtn.textContent = 'Delete';
    delBtn.className = 'action-btn';
    delBtn.style.cssText =
      'padding:0.2rem 0.6rem; font-size:0.8rem; background:var(--error-color,#ef4444); border-color:var(--error-color,#ef4444);';
    delBtn.addEventListener('click', e => {
      e.stopPropagation();
      handleDeleteList(row.name, row.count);
    });

    actionsCell.appendChild(viewBtn);
    actionsCell.appendChild(delBtn);
  });
}

// --- Create list ---
function parseCsvLine(line) {
  const values = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      values.push(current);
      current = '';
    } else {
      current += char;
    }
  }

  values.push(current);
  return values.map(value => value.trim());
}

function parseListItems(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length === 0) return [];

  return lines
    .map(line => {
      const parts = line.includes('\t') ? line.split('\t') : (line.includes(',') ? parseCsvLine(line) : [line]);
      if (parts.length === 0) return null;
      const first = (parts[0] || '').trim().toLowerCase();
      if (first === 'id' || first === 'isbn') return null; // skip header row
      const isbn = (parts[0] || '').trim();
      const author = parts[1] ? parts[1].trim() : '';
      const title = parts[2] ? parts[2].trim() : '';
      if (!isbn && !author && !title) return null;
      return { isbn, author, title };
    })
    .filter(item => item && (item.isbn === '' || item.isbn.length <= 50));
}

function updateAddListPreview() {
  const text    = document.getElementById('newListIsbnArea').value;
  const preview = document.getElementById('addListIsbnPreview');
  const addBtn  = document.getElementById('addListBtn');
  const items   = parseListItems(text);

  if (text.trim().length === 0) {
    preview.textContent = '';
    addBtn.disabled = false;
  } else if (items.length === 0) {
    preview.textContent = 'No valid items found.';
    preview.style.color = 'var(--error-color, #ef4444)';
  } else {
    preview.textContent = `${items.length} valid item${items.length !== 1 ? 's' : ''}`;
    preview.style.color = 'var(--text-secondary)';
  }

  requestNotifyParentFrameHeight();
}

async function handleCreateList() {
  const nameInput = document.getElementById('newListName');
  const isbnArea  = document.getElementById('newListIsbnArea');
  const errorEl   = document.getElementById('addListError');
  const addBtn    = document.getElementById('addListBtn');

  errorEl.style.display = 'none';
  errorEl.textContent = '';

  const name  = nameInput.value.trim();
  const items = parseListItems(isbnArea.value);

  if (!name) {
    errorEl.textContent = 'Acquisition name is required.';
    errorEl.style.display = 'block';
    nameInput.focus();
    requestNotifyParentFrameHeight();
    return;
  }
  if (items.length === 0) {
    errorEl.textContent = 'At least one valid item (ISBN, author, or title) is required to create a list.';
    errorEl.style.display = 'block';
    isbnArea.focus();
    requestNotifyParentFrameHeight();
    return;
  }

  addBtn.disabled = true;
  addBtn.textContent = 'Saving…';

  try {
    let ok = false;
    let errorMsg = '';

    if (items.length === 1) {
      const res = await fetch('/api/shopping-lists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, isbn: items[0].isbn, author: items[0].author, title: items[0].title }),
      });
      const data = await res.json();
      if (!res.ok) { errorMsg = data.error || 'An error occurred.'; } else { ok = true; }
    } else {
      const res = await fetch('/api/shopping-lists/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, items }),
      });
      const data = await res.json();
      if (!res.ok) { errorMsg = data.error || 'An error occurred.'; } else { ok = true; }
    }

    if (!ok) {
      errorEl.textContent = errorMsg;
      errorEl.style.display = 'block';
      requestNotifyParentFrameHeight();
      return;
    }

    nameInput.value = '';
    isbnArea.value  = '';
    document.getElementById('addListIsbnPreview').textContent = '';
    // Navigate directly to the new list
    navigateToShoppingListDetail(name);
  } catch (err) {
    errorEl.textContent = `Network error: ${err.message}`;
    errorEl.style.display = 'block';
    requestNotifyParentFrameHeight();
  } finally {
    addBtn.disabled = false;
    addBtn.textContent = 'Create Acquisition';
  }
}

// --- Delete list ---
async function handleDeleteList(name, count) {
  const warnText = count > 0
    ? `\n\nThis will permanently delete all ${count} ISBN ${count === 1 ? 'entry' : 'entries'} in the list.`
    : '';
  if (!confirm(`Delete acquisition "${name}"?${warnText}\n\nThis cannot be undone.`)) return;

  try {
    const res = await fetch(`/api/shopping-lists/list/${encodeURIComponent(name)}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) {
      alert(`Delete failed: ${data.error || 'Unknown error'}`);
      return;
    }
    await loadShoppingLists();
  } catch (err) {
    alert(`Network error: ${err.message}`);
  }
}

// --- Sorting ---
function setupSorting() {
  document.querySelectorAll('#slTable th.sortable').forEach(th => {
    th.style.cursor = 'pointer';
    th.addEventListener('click', () => {
      const field = th.dataset.sort;
      if (currentSortField === field) {
        currentSortDirection = currentSortDirection === 'asc' ? 'desc' : 'asc';
      } else {
        currentSortField = field;
        currentSortDirection = 'asc';
      }
      displayListsTable();
    });
  });
}

function updateSortIndicators() {
  document.querySelectorAll('#slTable th.sortable').forEach(th => {
    const arrow = th.querySelector('.sort-arrow');
    if (!arrow) return;
    if (th.dataset.sort === currentSortField) {
      arrow.textContent = currentSortDirection === 'asc' ? ' ↑' : ' ↓';
    } else {
      arrow.textContent = '';
    }
  });
}

// --- Init ---
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('logoutBtn').addEventListener('click', handleLogout);
  document.getElementById('mainMenuBtn')?.addEventListener('click', navigateToMainMenu);

  document.getElementById('refreshSlBtn').addEventListener('click', loadShoppingLists);

  document.getElementById('slSearchInput').addEventListener('input', e => {
    searchText = e.target.value.trim();
    displayListsTable();
    requestNotifyParentFrameHeight();
  });

  window.addEventListener('resize', () => requestNotifyParentFrameHeight());
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.type !== 'request-frame-resize') return;
    requestNotifyParentFrameHeight();
  });

  // Add list panel
  document.getElementById('toggleAddListBtn').addEventListener('click', () => {
    const body  = document.getElementById('addListBody');
    const arrow = document.getElementById('toggleAddListArrow');
    const open  = body.style.display === 'none';
    body.style.display = open ? 'block' : 'none';
    arrow.textContent  = open ? '▼' : '▶';
    requestNotifyParentFrameHeight();
  });

  document.getElementById('addListBtn').addEventListener('click', handleCreateList);

  document.getElementById('newListIsbnArea').addEventListener('input', updateAddListPreview);

  document.getElementById('clearAddListBtn').addEventListener('click', () => {
    document.getElementById('newListName').value = '';
    document.getElementById('newListIsbnArea').value = '';
    document.getElementById('addListIsbnPreview').textContent = '';
    const err = document.getElementById('addListError');
    err.style.display = 'none';
    err.textContent   = '';
    requestNotifyParentFrameHeight();
  });

  setupSorting();
  loadShoppingLists();
  requestNotifyParentFrameHeight(200);
});
