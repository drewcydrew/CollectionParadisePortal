// Acquisition detail page — ISBNs for a single named list
// Reads ?list= from the URL, loads /api/shopping-lists/list/:name,
// and lets the user add, edit, delete, batch-import, and CSV up/download ISBNs.

// --- State ---
let currentList = '';
let currentItems = []; // rows: { id, name, isbn }
let currentSortField = 'id';
let currentSortDirection = 'asc';
let searchText = '';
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
    frameId: 'appDataShoppingListDetailFrame',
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

function isEmbedded() {
  try {
    return window.self !== window.top && new URLSearchParams(window.location.search).get('embed') === '1';
  } catch (_error) {
    return false;
  }
}

function navigateToShoppingLists() {
  if (isEmbedded()) {
    window.parent.postMessage({
      type: 'embedded-tab-navigation',
      interfaceName: 'appdata',
      tabId: 'appDataShoppingListsBtn'
    }, '*');
    return;
  }

  window.location.href = '/shopping-lists.html';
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
async function loadListDetail() {
  if (!currentList) return;

  document.getElementById('sldItemCount').textContent = 'Loading...';
  document.getElementById('sldShowingCount').textContent = '-';
  document.getElementById('sldResultsInfo').textContent = 'Loading…';
  document.getElementById('sldBody').innerHTML =
    '<tr><td colspan="3" style="text-align:center;color:var(--text-secondary)">Loading…</td></tr>';

  try {
    const res = await fetch(`/api/shopping-lists/list/${encodeURIComponent(currentList)}`);
    const data = await res.json();

    if (!res.ok) {
      document.getElementById('sldResultsInfo').textContent =
        `Error: ${data.error || 'Failed to load'}`;
      return;
    }

    currentItems = data.rows || [];
    document.getElementById('sldItemCount').textContent = currentItems.length;

    displayItemsTable();
    requestNotifyParentFrameHeight();
  } catch (err) {
    document.getElementById('sldResultsInfo').textContent =
      `Network error: ${err.message}`;
  }
}

// --- Display ---
function displayItemsTable() {
  let filtered = currentItems;

  if (searchText) {
    const lower = searchText.toLowerCase();
    filtered = filtered.filter(r =>
      (r.isbn || '').toLowerCase().includes(lower) ||
      (r.author || '').toLowerCase().includes(lower) ||
      (r.title || '').toLowerCase().includes(lower) ||
      String(r.id).includes(lower)
    );
  }

  filtered = [...filtered].sort((a, b) => {
    let aVal = a[currentSortField] ?? '';
    let bVal = b[currentSortField] ?? '';
    if (currentSortField === 'id') {
      aVal = currentItems.indexOf(a);
      bVal = currentItems.indexOf(b);
    } else {
      if (typeof aVal === 'string') aVal = aVal.toLowerCase();
      if (typeof bVal === 'string') bVal = bVal.toLowerCase();
    }
    if (aVal < bVal) return currentSortDirection === 'asc' ? -1 : 1;
    if (aVal > bVal) return currentSortDirection === 'asc' ? 1 : -1;
    return 0;
  });

  document.getElementById('sldShowingCount').textContent = filtered.length;
  document.getElementById('sldResultsInfo').textContent =
    `Showing ${filtered.length} of ${currentItems.length} ISBNs`;

  updateSortIndicators();

  const tbody = document.getElementById('sldBody');
  tbody.innerHTML = '';

  if (filtered.length === 0) {
    const tr = tbody.insertRow();
    const td = tr.insertCell();
    td.colSpan = 6;
    td.textContent = currentItems.length === 0
      ? 'No ISBNs in this list yet. Use the form below to add the first one.'
      : 'No ISBNs match the current search.';
    td.style.textAlign = 'center';
    td.style.padding = '2rem';
    td.style.color = 'var(--text-secondary)';
    return;
  }

  filtered.forEach((row, idx) => {
    const tr = tbody.insertRow();
    tr.dataset.id = row.id;

    const idCell = tr.insertCell();
    idCell.textContent = idx + 1;
    idCell.style.color = 'var(--text-secondary)';
    idCell.style.fontFamily = 'monospace';
    idCell.style.fontSize = '0.85rem';

    const isbnCell = tr.insertCell();
    renderTextCell(isbnCell, row.isbn, 'isbn');

    const authorCell = tr.insertCell();
    renderTextCell(authorCell, row.author, 'text');

    const titleCell = tr.insertCell();
    renderTextCell(titleCell, row.title, 'text');

    const qtyCell = tr.insertCell();
    renderQtyCell(qtyCell, row.qty);

    const statusCell = tr.insertCell();
    renderMatchStatusCell(statusCell, row);

    const actionsCell = tr.insertCell();
    actionsCell.style.textAlign = 'center';
    renderActionsCell(actionsCell, row, { isbn: isbnCell, author: authorCell, title: titleCell, qty: qtyCell });
  });

  requestNotifyParentFrameHeight();
}

function normalizeSearchMatchValue(value) {
  return String(value || '').trim().toUpperCase();
}

function getMatchStatusLabel(status, count = null) {
  if (status === 'isbn') return count !== null ? `Found by ISBN (${count})` : 'Found by ISBN';
  if (status === 'title') return count !== null ? `Found by title (${count})` : 'Found by title';
  if (status === 'not_found') return 'Not found';
  return 'Unsearched';
}

function getMatchStatusStyles(status) {
  if (status === 'isbn') {
    return 'display:inline-block; padding:0.22rem 0.55rem; border-radius:999px; font-size:0.76rem; font-weight:600; background:rgba(16,185,129,0.12); color:var(--success-color, #059669); border:1px solid rgba(16,185,129,0.35);';
  }
  if (status === 'title') {
    return 'display:inline-block; padding:0.22rem 0.55rem; border-radius:999px; font-size:0.76rem; font-weight:600; background:rgba(59,130,246,0.12); color:var(--accent-color, #2563eb); border:1px solid rgba(59,130,246,0.35);';
  }
  if (status === 'not_found') {
    return 'display:inline-block; padding:0.22rem 0.55rem; border-radius:999px; font-size:0.76rem; font-weight:600; background:rgba(239,68,68,0.10); color:var(--error-color, #ef4444); border:1px solid rgba(239,68,68,0.32);';
  }
  return 'display:inline-block; padding:0.22rem 0.55rem; border-radius:999px; font-size:0.76rem; font-weight:600; background:var(--bg-tertiary); color:var(--text-secondary); border:1px solid var(--border-primary);';
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function dedupeTitles(values) {
  const seen = new Set();
  const titles = [];

  for (const value of values || []) {
    const cleaned = String(value || '').trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    titles.push(cleaned);
  }

  return titles;
}

function getMatchDetailTitles(row) {
  const values = Array.isArray(row?.searchMatchDetails) ? row.searchMatchDetails : [];
  return dedupeTitles(values);
}

function hideMatchDetailsPopup() {
  const popup = document.getElementById('sldMatchDetailsPopup');
  if (popup) popup.remove();
}

function showMatchDetailsPopup(row, triggerEl) {
  hideMatchDetailsPopup();

  const titles = getMatchDetailTitles(row);
  if (titles.length === 0) return;

  const popup = document.createElement('div');
  popup.id = 'sldMatchDetailsPopup';
  popup.style.position = 'fixed';
  popup.style.zIndex = '2000';
  popup.style.width = '280px';
  popup.style.maxWidth = 'calc(100vw - 24px)';
  popup.style.maxHeight = '280px';
  popup.style.overflow = 'auto';
  popup.style.padding = '0.75rem 0.8rem';
  popup.style.borderRadius = '10px';
  popup.style.background = 'var(--bg-primary)';
  popup.style.border = '1px solid var(--border-primary)';
  popup.style.boxShadow = '0 10px 28px rgba(15, 23, 42, 0.18)';
  popup.style.color = 'var(--text-primary)';
  popup.style.fontSize = '0.82rem';
  popup.style.lineHeight = '1.4';

  const title = row?.searchMatchStatus === 'isbn' ? 'Matched titles for this ISBN' : 'Matched titles for this entry';
  const previewTitles = titles.slice(0, 10);
  const remainder = titles.length - previewTitles.length;

  popup.innerHTML = `
    <div style="display:flex; align-items:center; justify-content:space-between; gap:0.5rem; margin-bottom:0.5rem;">
      <strong style="font-size:0.8rem; color:var(--text-primary);">${escapeHtml(title)}</strong>
      <button type="button" aria-label="Close match details" style="border:1px solid var(--border-primary); background:var(--bg-tertiary); color:var(--text-secondary); border-radius:4px; padding:0.18rem 0.45rem; cursor:pointer; font-size:0.75rem;">Close</button>
    </div>
    <ul style="margin:0; padding-left:1.1rem; display:grid; gap:0.35rem;">
      ${previewTitles.map(item => `<li>${escapeHtml(item)}</li>`).join('')}
      ${remainder > 0 ? `<li style="color:var(--text-secondary);">...and ${remainder} more</li>` : ''}
    </ul>
  `;

  const closeBtn = popup.querySelector('button');
  closeBtn.addEventListener('click', hideMatchDetailsPopup);

  document.body.appendChild(popup);

  const popupRect = popup.getBoundingClientRect();
  const triggerRect = triggerEl.getBoundingClientRect();
  const left = Math.min(triggerRect.left + 10, window.innerWidth - popupRect.width - 12);
  const top = Math.min(triggerRect.bottom + 10, window.innerHeight - popupRect.height - 12);

  popup.style.left = `${Math.max(12, left)}px`;
  popup.style.top = `${Math.max(12, top)}px`;

  document.addEventListener('click', function handleDocumentClick(event) {
    if (!event.target.closest('[data-match-badge]') && !event.target.closest('#sldMatchDetailsPopup')) {
      hideMatchDetailsPopup();
      document.removeEventListener('click', handleDocumentClick);
    }
  }, { once: true });
}

function renderMatchStatusCell(cell, row) {
  const status = row?.searchMatchStatus || 'unsearched';
  const count = Number.isFinite(Number(row?.searchMatchCount)) ? Number(row.searchMatchCount) : null;
  const label = status === 'isbn' || status === 'title' ? getMatchStatusLabel(status, count || 0) : getMatchStatusLabel(status);
  const hasDetail = (status === 'isbn' || status === 'title') && getMatchDetailTitles(row).length > 0;

  const badge = document.createElement('button');
  badge.type = 'button';
  badge.textContent = label;
  badge.style.cssText = getMatchStatusStyles(status);
  badge.style.cursor = hasDetail ? 'pointer' : 'default';
  badge.disabled = !hasDetail;
  badge.setAttribute('data-match-badge', hasDetail ? 'true' : 'false');

  if (hasDetail) {
    badge.addEventListener('click', (event) => {
      event.stopPropagation();
      showMatchDetailsPopup(row, badge);
    });
  }

  cell.innerHTML = '';
  cell.appendChild(badge);
  cell.style.textAlign = 'center';
}

function renderTextCell(cell, value, type = 'text') {
  cell.textContent = value || '';
  cell.style.fontFamily = type === 'isbn' ? 'monospace' : 'inherit';
  cell.style.whiteSpace = 'normal';
}

function renderQtyCell(cell, value) {
  const normalized = value === null || value === undefined || value === '' ? '' : Number(value);
  cell.textContent = Number.isInteger(normalized) && normalized > 0 ? String(normalized) : '';
  cell.style.textAlign = 'center';
  cell.style.fontWeight = '500';
}

function renderActionsCell(actionsCell, row, cells) {
  actionsCell.innerHTML = '';

  const editBtn = document.createElement('button');
  editBtn.textContent = 'Edit';
  editBtn.className = 'action-btn';
  editBtn.style.cssText = 'padding:0.2rem 0.5rem; font-size:0.8rem; margin-right:0.35rem;';
  editBtn.addEventListener('click', () => startInlineEdit(row, cells, actionsCell));

  const delBtn = document.createElement('button');
  delBtn.textContent = 'Delete';
  delBtn.className = 'action-btn';
  delBtn.style.cssText =
    'padding:0.2rem 0.5rem; font-size:0.8rem; background:var(--error-color,#ef4444); border-color:var(--error-color,#ef4444);';
  delBtn.addEventListener('click', () => handleDeleteIsbn(row.id, row.isbn));

  actionsCell.appendChild(editBtn);
  actionsCell.appendChild(delBtn);
}

// --- Inline edit ---
function startInlineEdit(row, cells, actionsCell) {
  const inputs = {};
  Object.entries(cells).forEach(([field, cell]) => {
    const input = document.createElement('input');
    const value = field === 'isbn' ? row.isbn || '' : field === 'qty' ? (row.qty === null || row.qty === undefined ? '' : String(row.qty)) : (row[field] || '');
    input.type = field === 'qty' ? 'number' : 'text';
    input.value = value;
    if (field === 'qty') {
      input.min = '1';
      input.step = '1';
      input.placeholder = '1';
      input.style.cssText =
        'width:100%; padding:0.25rem 0.4rem; border:1px solid var(--border-primary); border-radius:3px; background:var(--bg-secondary); color:var(--text-primary); font-size:0.9rem; box-sizing:border-box;';
    } else {
      input.maxLength = field === 'isbn' ? 50 : 255;
      input.style.cssText =
        'width:100%; padding:0.25rem 0.4rem; border:1px solid var(--border-primary); border-radius:3px; background:var(--bg-secondary); color:var(--text-primary); font-family:monospace; font-size:0.9rem; box-sizing:border-box;';
      if (field !== 'isbn') {
        input.style.fontFamily = 'inherit';
      }
    }
    cell.innerHTML = '';
    cell.appendChild(input);
    inputs[field] = input;
  });

  actionsCell.innerHTML = '';

  const saveBtn = document.createElement('button');
  saveBtn.textContent = 'Save';
  saveBtn.className = 'action-btn';
  saveBtn.style.cssText = 'padding:0.2rem 0.5rem; font-size:0.8rem; margin-right:0.35rem;';

  const cancelBtn = document.createElement('button');
  cancelBtn.textContent = 'Cancel';
  cancelBtn.style.cssText =
    'padding:0.2rem 0.5rem; font-size:0.8rem; cursor:pointer; background:var(--bg-tertiary); border:1px solid var(--border-primary); border-radius:4px; color:var(--text-secondary);';

  const commit = () => saveIsbnEdit(row, inputs, cells, actionsCell);
  const cancel = () => {
    renderTextCell(cells.isbn, row.isbn, 'isbn');
    renderTextCell(cells.author, row.author, 'text');
    renderTextCell(cells.title, row.title, 'text');
    renderQtyCell(cells.qty, row.qty);
    renderActionsCell(actionsCell, row, cells);
  };

  saveBtn.addEventListener('click', commit);
  cancelBtn.addEventListener('click', cancel);
  Object.values(inputs).forEach(input => {
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') commit();
      if (e.key === 'Escape') cancel();
    });
  });

  actionsCell.appendChild(saveBtn);
  actionsCell.appendChild(cancelBtn);

  const firstInput = inputs.isbn || Object.values(inputs)[0];
  firstInput?.focus();
  firstInput?.select();
}

async function saveIsbnEdit(row, inputs, cells, actionsCell) {
  const newIsbn = (inputs.isbn?.value || '').trim();
  const newAuthor = (inputs.author?.value || '').trim();
  const newTitle = (inputs.title?.value || '').trim();
  const rawQty = inputs.qty?.value ?? '';
  const newQtyText = String(rawQty).trim();
  let newQty = null;

  if (newQtyText !== '') {
    const parsedQty = Number.parseInt(newQtyText, 10);
    if (!Number.isInteger(parsedQty) || parsedQty < 1) {
      alert('Qty must be a whole number of 1 or more, or left blank.');
      return;
    }
    newQty = parsedQty;
  }

  if (newIsbn && newIsbn.length > 50) { alert('ISBN must be 50 characters or fewer.'); return; }
  if (newAuthor.length > 255) { alert('Author must be 255 characters or fewer.'); return; }
  if (newTitle.length > 255) { alert('Title must be 255 characters or fewer.'); return; }
  if (!newIsbn && !newAuthor && !newTitle) {
    alert('Please provide an ISBN, author, or title before saving.');
    return;
  }

  const changed = newIsbn !== (row.isbn || '') || newAuthor !== (row.author || '') || newTitle !== (row.title || '') || newQty !== (row.qty === null || row.qty === undefined ? null : Number(row.qty));
  if (!changed) {
    renderTextCell(cells.isbn, row.isbn, 'isbn');
    renderTextCell(cells.author, row.author, 'text');
    renderTextCell(cells.title, row.title, 'text');
    renderActionsCell(actionsCell, row, cells);
    return;
  }

  try {
    const res = await fetch(`/api/shopping-lists/${encodeURIComponent(row.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isbn: newIsbn, author: newAuthor, title: newTitle, qty: newQty }),
    });
    const data = await res.json();
    if (!res.ok) {
      alert(`Save failed: ${data.error || 'Unknown error'}`);
      return;
    }
    row.isbn = newIsbn;
    row.author = newAuthor;
    row.title = newTitle;
    row.qty = data.row?.qty ?? newQty;

    const idx = currentItems.findIndex(r => r.id === row.id);
    if (idx !== -1) {
      currentItems[idx].isbn = newIsbn;
      currentItems[idx].author = newAuthor;
      currentItems[idx].title = newTitle;
      currentItems[idx].qty = data.row?.qty ?? newQty;
    }
    renderTextCell(cells.isbn, row.isbn, 'isbn');
    renderTextCell(cells.author, row.author, 'text');
    renderTextCell(cells.title, row.title, 'text');
    renderQtyCell(cells.qty, row.qty);
    renderActionsCell(actionsCell, row, cells);
  } catch (err) {
    alert(`Network error: ${err.message}`);
  }
}

// --- Add ISBN ---
async function handleAddIsbn() {
  const isbnInput = document.getElementById('newIsbnInput');
  const authorInput = document.getElementById('newAuthorInput');
  const titleInput = document.getElementById('newTitleInput');
  const errorEl = document.getElementById('addIsbnError');
  const addBtn = document.getElementById('addIsbnBtn');

  errorEl.style.display = 'none';
  errorEl.textContent = '';

  const isbn = isbnInput.value.trim();
  const author = authorInput.value.trim();
  const title = titleInput.value.trim();
  const qtyText = document.getElementById('newQtyInput').value.trim();
  let qty = null;

  if (qtyText !== '') {
    const parsedQty = Number.parseInt(qtyText, 10);
    if (!Number.isInteger(parsedQty) || parsedQty < 1) {
      errorEl.textContent = 'Qty must be a whole number of 1 or more, or left blank.';
      errorEl.style.display = 'block';
      return;
    }
    qty = parsedQty;
  }

  if (!isbn && !author && !title) {
    errorEl.textContent = 'Please enter an ISBN, author, or title.';
    errorEl.style.display = 'block';
    isbnInput.focus();
    return;
  }
  if (isbn.length > 50) {
    errorEl.textContent = 'ISBN must be 50 characters or fewer.';
    errorEl.style.display = 'block';
    return;
  }
  if (author.length > 255) {
    errorEl.textContent = 'Author must be 255 characters or fewer.';
    errorEl.style.display = 'block';
    return;
  }
  if (title.length > 255) {
    errorEl.textContent = 'Title must be 255 characters or fewer.';
    errorEl.style.display = 'block';
    return;
  }

  addBtn.disabled = true;
  addBtn.textContent = 'Saving…';

  try {
    const res = await fetch('/api/shopping-lists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: currentList, isbn, author, title, qty }),
    });
    const data = await res.json();
    if (!res.ok) {
      errorEl.textContent = data.error || 'An error occurred.';
      errorEl.style.display = 'block';
      return;
    }
    isbnInput.value = '';
    authorInput.value = '';
    titleInput.value = '';
    document.getElementById('newQtyInput').value = '';
    await loadListDetail();
  } catch (err) {
    errorEl.textContent = `Network error: ${err.message}`;
    errorEl.style.display = 'block';
  } finally {
    addBtn.disabled = false;
    addBtn.textContent = '+ Add ISBN';
  }
}

// --- Batch import ---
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

function parseBatchItems(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length === 0) return [];

  return lines
    .map(line => {
      const parts = line.includes('\t') ? line.split('\t') : (line.includes(',') ? parseCsvLine(line) : [line]);
      if (parts.length === 0) return null;
      const first = (parts[0] || '').trim().toLowerCase();
      if (first === 'id' || first === 'isbn' || first === 'qty') return null;
      const id = '';
      const isbn = (parts[0] || '').trim();
      const author = parts[1] ? parts[1].trim() : '';
      const title = parts[2] ? parts[2].trim() : '';
      let qty = null;
      if (parts.length > 3) {
        const rawQty = (parts[3] || '').trim();
        if (rawQty !== '') {
          const parsedQty = Number.parseInt(rawQty, 10);
          if (Number.isInteger(parsedQty) && parsedQty >= 1) qty = parsedQty;
        }
      }
      if (!isbn && !author && !title && qty === null) return null;
      return { id, isbn, author, title, qty };
    })
    .filter(item => item && (item.isbn === '' || item.isbn.length <= 50));
}

function updateBatchPreview() {
  const text = document.getElementById('batchIsbnInput').value;
  const preview = document.getElementById('batchPreview');
  const importBtn = document.getElementById('importBatchBtn');
  const items = parseBatchItems(text);

  if (text.trim().length === 0) {
    preview.textContent = '';
    importBtn.disabled = true;
  } else if (items.length === 0) {
    preview.textContent = 'No valid ISBNs detected.';
    importBtn.disabled = true;
  } else {
    preview.textContent = `${items.length} item${items.length === 1 ? '' : 's'} ready to import.`;
    importBtn.disabled = false;
  }
}

async function handleBatchImport() {
  const text = document.getElementById('batchIsbnInput').value;
  const errorEl = document.getElementById('batchImportError');
  const importBtn = document.getElementById('importBatchBtn');

  errorEl.style.display = 'none';
  errorEl.textContent = '';

  const items = parseBatchItems(text);
  if (items.length === 0) {
    errorEl.textContent = 'No valid ISBNs to import.';
    errorEl.style.display = 'block';
    return;
  }

  importBtn.disabled = true;
  importBtn.textContent = `Importing ${items.length}…`;

  try {
    const res = await fetch('/api/shopping-lists/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: currentList, items }),
    });
    const data = await res.json();
    if (!res.ok) {
      errorEl.textContent = data.error || 'An error occurred.';
      errorEl.style.display = 'block';
      return;
    }
    document.getElementById('batchIsbnInput').value = '';
    document.getElementById('batchPreview').textContent = '';
    await loadListDetail();
  } catch (err) {
    errorEl.textContent = `Network error: ${err.message}`;
    errorEl.style.display = 'block';
  } finally {
    importBtn.disabled = false;
    importBtn.textContent = '⬆ Import ISBNs';
  }
}

// --- Delete single ISBN ---
async function handleDeleteIsbn(id, isbn) {
  if (!confirm(`Delete ISBN "${isbn}"?\n\nThis cannot be undone.`)) return;

  try {
    const res = await fetch(`/api/shopping-lists/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) {
      alert(`Delete failed: ${data.error || 'Unknown error'}`);
      return;
    }
    await loadListDetail();
  } catch (err) {
    alert(`Network error: ${err.message}`);
  }
}

// --- Delete all ISBNs ---
async function handleDeleteAll() {
  if (currentItems.length === 0) return;
  const count = currentItems.length;
  if (!confirm(`Delete all ${count} ISBN ${count === 1 ? 'entry' : 'entries'} from "${currentList}"?\n\nThis cannot be undone.`)) return;

  const btn = document.getElementById('sldDeleteAllBtn');
  btn.disabled = true;
  btn.textContent = 'Deleting…';

  try {
    const res = await fetch(`/api/shopping-lists/list/${encodeURIComponent(currentList)}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) {
      alert(`Delete failed: ${data.error || 'Unknown error'}`);
      return;
    }
    await loadListDetail();
  } catch (err) {
    alert(`Network error: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '🗑 Delete All ISBNs';
  }
}

// --- Search list against bookdatadev ---
function renderSearchSummary(summaryData) {
  const summaryEl = document.getElementById('sldSearchSummary');
  if (!summaryData) {
    summaryEl.innerHTML = '';
    return;
  }

  const cards = [
    { label: 'List entries', value: summaryData.totalEntries ?? 0 },
    { label: 'Matched by ISBN', value: summaryData.isbnMatches ?? 0 },
    { label: 'Matched by author/title', value: summaryData.authorTitleMatches ?? 0 },
    { label: 'Missing', value: summaryData.missingEntries ?? 0 },
  ];

  summaryEl.innerHTML = cards.map(card => `
    <div style="border:1px solid var(--border-primary); border-radius:6px; padding:0.7rem; background:var(--bg-tertiary);">
      <div style="font-size:0.75rem; color:var(--text-secondary); text-transform:uppercase; letter-spacing:0.04em; margin-bottom:0.2rem;">${card.label}</div>
      <div style="font-size:1.2rem; font-weight:600; color:var(--text-primary);">${card.value}</div>
    </div>
  `).join('');
}

function renderSearchResultsTable(title, items, emptyMessage) {
  const container = document.createElement('div');
  container.style.marginTop = '1rem';

  const header = document.createElement('h4');
  header.textContent = title;
  header.style.margin = '0 0 0.5rem';
  container.appendChild(header);

  if (!items || items.length === 0) {
    const empty = document.createElement('div');
    empty.style.padding = '0.75rem';
    empty.style.border = '1px solid var(--border-primary)';
    empty.style.borderRadius = '6px';
    empty.style.color = 'var(--text-secondary)';
    empty.textContent = emptyMessage;
    container.appendChild(empty);
    return container;
  }

  const table = document.createElement('table');
  table.style.width = '100%';
  table.style.borderCollapse = 'collapse';
  table.style.fontSize = '0.9rem';
  table.style.tableLayout = 'fixed';

  const thead = document.createElement('thead');
  thead.innerHTML = `
    <tr>
      <th style="padding:0.5rem 0.4rem; border:1px solid var(--border-primary); text-align:left; width:12%;">Match type</th>
      <th style="padding:0.5rem 0.4rem; border:1px solid var(--border-primary); text-align:left; width:18%;">Barcode</th>
      <th style="padding:0.5rem 0.4rem; border:1px solid var(--border-primary); text-align:left; width:18%;">Status</th>
      <th style="padding:0.5rem 0.4rem; border:1px solid var(--border-primary); text-align:left; width:18%;">Library</th>
      <th style="padding:0.5rem 0.4rem; border:1px solid var(--border-primary); text-align:left; width:18%;">Collection</th>
      <th style="padding:0.5rem 0.4rem; border:1px solid var(--border-primary); text-align:left; width:16%;">Matched ISBNs</th>
    </tr>
  `;
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  items.slice(0, 100).forEach(item => {
    const matchType = item.matchType === 'isbn' ? 'ISBN' : item.matchType === 'author_title' ? 'Author/title' : '—';
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td style="padding:0.5rem 0.4rem; border:1px solid var(--border-primary); word-break:break-word;">${matchType}</td>
      <td style="padding:0.5rem 0.4rem; border:1px solid var(--border-primary); word-break:break-word;">${(item.item_barcode || '').toString() || '—'}</td>
      <td style="padding:0.5rem 0.4rem; border:1px solid var(--border-primary); word-break:break-word;">${item.item_status || '—'}</td>
      <td style="padding:0.5rem 0.4rem; border:1px solid var(--border-primary); word-break:break-word;">${item.item_library_code || '—'}</td>
      <td style="padding:0.5rem 0.4rem; border:1px solid var(--border-primary); word-break:break-word;">${item.item_collection || '—'}</td>
      <td style="padding:0.5rem 0.4rem; border:1px solid var(--border-primary); word-break:break-word;">${(item.matchedIsbns || []).join(', ') || '—'}</td>
    `;
    tbody.appendChild(tr);
  });

  table.appendChild(tbody);
  container.appendChild(table);

  if (items.length > 100) {
    const note = document.createElement('div');
    note.style.marginTop = '0.5rem';
    note.style.color = 'var(--text-secondary)';
    note.style.fontSize = '0.8rem';
    note.textContent = `Showing first 100 matches; ${items.length} total rows returned.`;
    container.appendChild(note);
  }

  return container;
}

function applySearchStatusToRows(data) {
  if (!Array.isArray(currentItems)) return;

  currentItems = currentItems.map(row => ({
    ...row,
    searchMatchStatus: null,
    searchMatchCount: 0,
    searchMatchDetails: [],
  }));

  const results = Array.isArray(data?.results) ? data.results : [];
  const missingEntries = Array.isArray(data?.missingEntries) ? data.missingEntries : [];

  const setRowStatus = (row, status, matchedTitle) => {
    if (!row) return;
    const match = currentItems.find(item => item.id === row.id);
    if (!match) return;

    match.searchMatchStatus = status;
    match.searchMatchCount = (match.searchMatchCount || 0) + 1;

    if (matchedTitle) {
      const nextDetails = Array.isArray(match.searchMatchDetails) ? match.searchMatchDetails : [];
      const cleanTitle = String(matchedTitle).trim();
      if (cleanTitle && !nextDetails.some(item => String(item).trim().toLowerCase() === cleanTitle.toLowerCase())) {
        nextDetails.push(cleanTitle);
        match.searchMatchDetails = nextDetails;
      }
    }
  };

  results.forEach(result => {
    const input = result?.input || {};
    const normalizedIsbn = normalizeSearchMatchValue(input.isbn);
    const normalizedAuthor = normalizeSearchMatchValue(input.author);
    const normalizedTitle = normalizeSearchMatchValue(input.title);
    const matchStatus = result?.matchType === 'isbn' ? 'isbn' : (result?.matchType === 'author_title' ? 'title' : null);
    const matchedTitle = result?.catalog_title || result?.title || result?.item_title || input.title || '';

    let matchedRow = null;

    if (normalizedIsbn) {
      matchedRow = currentItems.find(row => normalizeSearchMatchValue(row.isbn) === normalizedIsbn);
    }

    if (!matchedRow && normalizedTitle) {
      matchedRow = currentItems.find(row => {
        const rowTitle = normalizeSearchMatchValue(row.title);
        return Boolean(rowTitle) && rowTitle.includes(normalizedTitle);
      });
    }

    if (!matchedRow && !normalizedTitle && normalizedAuthor) {
      matchedRow = currentItems.find(row =>
        normalizeSearchMatchValue(row.author) === normalizedAuthor
      );
    }

    if (matchedRow && matchStatus) {
      setRowStatus(matchedRow, matchStatus, matchedTitle);
    }
  });

  missingEntries.forEach(entry => {
    const entryIsbn = normalizeSearchMatchValue(entry.isbn);
    const entryAuthor = normalizeSearchMatchValue(entry.author);
    const entryTitle = normalizeSearchMatchValue(entry.title);

    const matchedRow = currentItems.find(row => {
      const rowIsbn = normalizeSearchMatchValue(row.isbn);
      if (entryIsbn && rowIsbn && rowIsbn === entryIsbn) return true;
      if (!entryIsbn && (!rowIsbn || rowIsbn === '')) {
        const rowAuthor = normalizeSearchMatchValue(row.author);
        const rowTitle = normalizeSearchMatchValue(row.title);
        if (entryAuthor && rowAuthor && entryAuthor !== rowAuthor) return false;
        if (entryTitle && rowTitle && entryTitle !== rowTitle) return false;
        return Boolean(entryAuthor || entryTitle);
      }
      return false;
    });

    if (matchedRow) {
      const match = currentItems.find(item => item.id === matchedRow.id);
      if (match && !match.searchMatchStatus) {
        match.searchMatchStatus = 'not_found';
        match.searchMatchCount = 0;
      }
    }
  });

  currentItems.forEach(row => {
    if (!row.searchMatchStatus && (row.isbn || row.author || row.title)) {
      row.searchMatchStatus = 'not_found';
      row.searchMatchCount = 0;
    }
  });
}

function renderSearchResults(data) {
  const section = document.getElementById('sldSearchResultsSection');
  const body = document.getElementById('sldSearchResultsBody');
  const statusEl = document.getElementById('sldSearchStatus');

  if (!data) {
    body.innerHTML = '';
    statusEl.textContent = 'No search run yet.';
    section.style.display = 'none';
    return;
  }

  const summary = data.matchSummary || {};
  const total = data.totalSearched || 0;
  const matchedByIsbn = summary.isbn || 0;
  const matchedByAuthorTitle = summary.author_title || 0;
  const missing = data.totalMissing || 0;

  renderSearchSummary({
    totalEntries: total,
    isbnMatches: matchedByIsbn,
    authorTitleMatches: matchedByAuthorTitle,
    missingEntries: missing,
  });

  body.innerHTML = '';
  statusEl.textContent = `Search completed for ${total} entry${total === 1 ? '' : 's'}: ${matchedByIsbn} matched by ISBN, ${matchedByAuthorTitle} by author/title, and ${missing} missing.`;
  applySearchStatusToRows(data);
  displayItemsTable();
  section.style.display = 'block';
  requestNotifyParentFrameHeight();
}

async function handleSearchList() {
  const entries = (currentItems || [])
    .map(row => ({
      isbn: (row.isbn || '').trim(),
      author: (row.author || '').trim(),
      title: (row.title || '').trim(),
    }))
    .filter(entry => entry.isbn || entry.author || entry.title);

  const statusEl = document.getElementById('sldSearchStatus');
  const summaryEl = document.getElementById('sldSearchSummary');
  const bodyEl = document.getElementById('sldSearchResultsBody');
  const section = document.getElementById('sldSearchResultsSection');

  if (entries.length === 0) {
    statusEl.textContent = 'This acquisition list has no ISBNs, authors, or titles to search.';
    summaryEl.innerHTML = '';
    bodyEl.innerHTML = '';
    section.style.display = 'block';
    return;
  }

  section.style.display = 'block';
  statusEl.textContent = 'Searching this list against book data…';
  summaryEl.innerHTML = '';
  bodyEl.innerHTML = '<div style="color: var(--text-secondary);">Loading search results…</div>';

  try {
    const res = await fetch('/api/acquisitions-search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries }),
    });
    const data = await res.json();

    if (!res.ok) {
      throw new Error(data.error || 'Search failed');
    }

    renderSearchResults(data);
  } catch (err) {
    statusEl.textContent = `Search failed: ${err.message}`;
    summaryEl.innerHTML = '';
    bodyEl.innerHTML = '';
    section.style.display = 'block';
  }
}

// --- CSV Download ---
function handleCsvDownload() {
  window.location.href = `/api/shopping-lists/export/${encodeURIComponent(currentList)}`;
}

// --- CSV Upload ---
function parseCsvImportRows(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length === 0) return [];

  const rows = lines.map(parseCsvLine);
  if (rows.length === 0) return [];

  const first = rows[0].map(v => (v || '').toLowerCase().trim());
  const hasHeader = first.some(value => value === 'id' || value === 'isbn' || value.includes('isbn'));
  const header = hasHeader ? rows.shift().map(v => (v || '').toLowerCase().trim()) : null;

  return rows
    .map(values => {
      if (!values || values.length === 0) return null;

      if (header) {
        const item = {};
        header.forEach((key, index) => {
          item[key] = (values[index] || '').trim();
        });
        const id = item.id || '';
        const isbn = item.isbn || '';
        const author = item.author || '';
        const title = item.title || '';
        let qty = null;
        const rawQty = item.qty ?? '';
        if (rawQty !== '') {
          const parsedQty = Number.parseInt(rawQty, 10);
          if (Number.isInteger(parsedQty) && parsedQty >= 1) qty = parsedQty;
        }
        if (!id && !isbn && !author && !title && qty === null) return null;
        return { id, isbn, author, title, qty };
      }

      const isbn = (values[0] || '').trim();
      const author = (values[1] || '').trim();
      const title = (values[2] || '').trim();
      let qty = null;
      if (values.length > 3) {
        const rawQty = (values[3] || '').trim();
        if (rawQty !== '') {
          const parsedQty = Number.parseInt(rawQty, 10);
          if (Number.isInteger(parsedQty) && parsedQty >= 1) qty = parsedQty;
        }
      }
      if (!isbn && !author && !title && qty === null) return null;
      return { id: '', isbn, author, title, qty };
    })
    .filter(item => item && (item.isbn === '' || item.isbn.length <= 50));
}

async function handleCsvUpload() {
  const fileInput    = document.getElementById('sldCsvInput');
  const statusEl     = document.getElementById('sldUploadStatus');
  const uploadBtn    = document.getElementById('sldUploadBtn');
  const modeReplace  = document.getElementById('csvModeReplace').checked;
  const mode         = modeReplace ? 'replace' : 'append';

  if (!fileInput.files || fileInput.files.length === 0) {
    statusEl.textContent = 'Please select a CSV file first.';
    return;
  }

  const file = fileInput.files[0];
  statusEl.textContent = 'Reading file…';
  uploadBtn.disabled   = true;

  try {
    const text = await file.text();
    const rows = parseCsvImportRows(text);

    if (rows.length === 0) {
      statusEl.textContent = 'No valid ISBNs found in file.';
      return;
    }

    statusEl.textContent = `Uploading ${rows.length} item${rows.length === 1 ? '' : 's'}…`;

    const res = await fetch(
      `/api/shopping-lists/import/${encodeURIComponent(currentList)}?mode=${mode}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isbns: rows }),
      }
    );
    const data = await res.json();

    if (!res.ok) {
      statusEl.textContent = `Error: ${data.error || 'Upload failed'}`;
      return;
    }

    statusEl.textContent =
      `✅ Imported ${data.inserted} item${data.inserted !== 1 ? 's' : ''} (mode: ${data.mode}).`;
    fileInput.value = '';
    uploadBtn.disabled = true;
    await loadListDetail();
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
  } finally {
    uploadBtn.disabled = false;
  }
}

// --- Sorting ---
function setupSorting() {
  document.querySelectorAll('#sldTable th.sortable').forEach(th => {
    th.style.cursor = 'pointer';
    th.addEventListener('click', () => {
      const field = th.dataset.sort;
      if (currentSortField === field) {
        currentSortDirection = currentSortDirection === 'asc' ? 'desc' : 'asc';
      } else {
        currentSortField = field;
        currentSortDirection = 'asc';
      }
      displayItemsTable();
    });
  });
}

function updateSortIndicators() {
  document.querySelectorAll('#sldTable th.sortable').forEach(th => {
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
  document.getElementById('backToShoppingListsHeaderBtn')?.addEventListener('click', navigateToShoppingLists);
  document.getElementById('goToShoppingListsBtn')?.addEventListener('click', navigateToShoppingLists);

  const urlParams = new URLSearchParams(window.location.search);
  currentList = (urlParams.get('list') || '').trim();

  if (!currentList) {
    // No list param — show the no-list message
    return;
  }

  document.title = `${currentList} — Acquisition Detail`;
  document.getElementById('sldListTitle').textContent = currentList;
  document.getElementById('sldNoList').style.display = 'none';
  document.getElementById('sldContent').style.display = 'block';

  document.getElementById('backToShoppingListsBtn')?.addEventListener('click', navigateToShoppingLists);
  document.getElementById('sldRefreshBtn').addEventListener('click', loadListDetail);
  document.getElementById('sldSearchListBtn').addEventListener('click', handleSearchList);
  document.getElementById('sldCloseSearchResultsBtn').addEventListener('click', () => {
    document.getElementById('sldSearchResultsSection').style.display = 'none';
  });

  // Search
  document.getElementById('sldSearchInput').addEventListener('input', e => {
    searchText = e.target.value.trim();
    displayItemsTable();
    requestNotifyParentFrameHeight(50);
  });

  window.addEventListener('resize', () => requestNotifyParentFrameHeight(50));

  // Delete all
  document.getElementById('sldDeleteAllBtn').addEventListener('click', handleDeleteAll);

  // Add ISBN panel
  document.getElementById('toggleAddIsbnBtn').addEventListener('click', () => {
    const body  = document.getElementById('addIsbnBody');
    const arrow = document.getElementById('toggleAddIsbnArrow');
    const open  = body.style.display === 'none';
    body.style.display = open ? 'block' : 'none';
    arrow.textContent  = open ? '▼' : '▶';
    if (open) document.getElementById('newIsbnInput').focus();
    requestNotifyParentFrameHeight();
  });

  document.getElementById('addIsbnBtn').addEventListener('click', handleAddIsbn);
  document.getElementById('newIsbnInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') handleAddIsbn();
  });
  document.getElementById('newAuthorInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') handleAddIsbn();
  });
  document.getElementById('newTitleInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') handleAddIsbn();
  });

  // Batch import panel
  document.getElementById('toggleBatchBtn').addEventListener('click', () => {
    const body  = document.getElementById('batchImportBody');
    const arrow = document.getElementById('toggleBatchArrow');
    const open  = body.style.display === 'none';
    body.style.display = open ? 'block' : 'none';
    arrow.textContent  = open ? '▼' : '▶';
    requestNotifyParentFrameHeight();
  });

  document.getElementById('batchIsbnInput').addEventListener('input', updateBatchPreview);
  document.getElementById('importBatchBtn').addEventListener('click', handleBatchImport);
  document.getElementById('clearBatchBtn').addEventListener('click', () => {
    document.getElementById('batchIsbnInput').value = '';
    document.getElementById('batchPreview').textContent = '';
    document.getElementById('batchImportError').style.display = 'none';
    document.getElementById('importBatchBtn').disabled = true;
  });

  // CSV
  document.getElementById('sldDownloadBtn').addEventListener('click', handleCsvDownload);

  document.getElementById('sldCsvInput').addEventListener('change', e => {
    document.getElementById('sldUploadBtn').disabled = !(e.target.files && e.target.files.length > 0);
    document.getElementById('sldUploadStatus').textContent = '';
  });

  document.getElementById('sldUploadBtn').addEventListener('click', handleCsvUpload);

  setupSorting();
  loadListDetail();
  requestNotifyParentFrameHeight(150);
});
