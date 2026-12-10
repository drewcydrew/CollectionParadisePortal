// BISAC Map page — category list
// Loads all entries from /api/bisac/map, groups by category, and renders
// a clickable table that navigates to bisac-keywords.html?category=...

// --- State ---
let allRows = [];
let categoryRows = []; // derived: [{ category, code, count }]
let currentSortField = 'category';
let currentSortDirection = 'asc';
let searchText = '';
let lastReportedFrameHeight = 0;

function notifyParentFrameHeight() {
  if (window === window.parent) return;

  const height = Math.max(
    document.body ? document.body.scrollHeight : 0,
    document.documentElement ? document.documentElement.scrollHeight : 0,
    document.body ? document.body.offsetHeight : 0,
    document.documentElement ? document.documentElement.offsetHeight : 0,
    document.body ? document.body.clientHeight : 0,
    document.documentElement ? document.documentElement.clientHeight : 0
  );

  if (!height) return;

  const nextHeight = Math.ceil(height + 24);
  if (Math.abs(nextHeight - lastReportedFrameHeight) < 10) return;

  lastReportedFrameHeight = nextHeight;
  window.parent.postMessage({
    type: 'resize-embedded-frame',
    frameId: 'bisacMapFrame',
    height: nextHeight,
  }, '*');
}

const isEmbedded = (() => {
  const params = new URLSearchParams(window.location.search);
  return params.get('embed') === '1' && window.parent !== window;
})();

function navigateToBisacKeywords(category) {
  const href = `/bisac-keywords.html?category=${encodeURIComponent(category)}`;
  if (isEmbedded) {
    window.parent.postMessage(
      {
        type: 'embedded-tab-navigation',
        sectionId: 'bisacKeywordsSection',
        interfaceName: 'classification',
        src: `${href}&embed=1`,
      },
      window.location.origin
    );
  } else {
    window.location.href = href;
  }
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
async function loadBisacMapData() {
  document.getElementById('bisacMapTotalCount').textContent = 'Loading...';
  document.getElementById('bisacMapCategoryCount').textContent = 'Loading...';
  document.getElementById('bisacMapShowingCount').textContent = 'Loading...';
  document.getElementById('bisacMapResultsInfo').textContent = 'Loading...';
  document.getElementById('bisacMapBody').innerHTML =
    '<tr><td colspan="6" style="text-align:center;color:var(--text-secondary)">Loading…</td></tr>';

  try {
    const res = await fetch('/api/bisac/map');
    const data = await res.json();

    if (!res.ok) {
      document.getElementById('bisacMapResultsInfo').textContent =
        `Error: ${data.error || 'Failed to load'}`;
      return;
    }

    allRows = data.rows || [];

    // Group into category summary rows.
    // Stub rows (keywords === null) represent categories with no keyword entries
    // yet; they ensure the category appears with count 0 but don't increment count.
    const map = {};
    allRows.forEach(row => {
      if (!map[row.category]) {
        map[row.category] = {
          category: row.category,
          code: row.code || '',
          type: row.type || '',
          age:  row.age  || '',
          count: 0,
        };
      }
      if (row.keywords !== null) {
        map[row.category].count++;
      }
    });
    categoryRows = Object.values(map);

    document.getElementById('bisacMapTotalCount').textContent = data.total;
    document.getElementById('bisacMapCategoryCount').textContent = categoryRows.length;

    displayCategoryTable();
    window.setTimeout(notifyParentFrameHeight, 50);
  } catch (err) {
    document.getElementById('bisacMapResultsInfo').textContent =
      `Network error: ${err.message}`;
  }
}

// --- Display ---
function displayCategoryTable() {
  let filtered = categoryRows;

  if (searchText) {
    const lower = searchText.toLowerCase();
    filtered = filtered.filter(r =>
      r.category.toLowerCase().includes(lower) ||
      r.code.toLowerCase().includes(lower)
    );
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

  document.getElementById('bisacMapShowingCount').textContent = filtered.length;
  document.getElementById('bisacMapResultsInfo').textContent =
    `Showing ${filtered.length} of ${categoryRows.length} categories`;

  updateSortIndicators();

  const tbody = document.getElementById('bisacMapBody');
  tbody.innerHTML = '';

  if (filtered.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="6" style="text-align:center;color:var(--text-secondary)">No categories found.</td></tr>';
    return;
  }

  filtered.forEach(row => {
    const tr = tbody.insertRow();
    tr.style.cursor = 'pointer';
    tr.title = 'Click to view and edit keywords for this category';

    tr.addEventListener('click', () => {
      navigateToBisacKeywords(row.category);
    });

    const catCell = tr.insertCell();
    catCell.textContent = row.category;
    catCell.style.fontWeight = '500';

    const codeCell = tr.insertCell();
    codeCell.textContent = row.code || '—';
    codeCell.style.fontFamily = 'monospace';
    codeCell.style.color = 'var(--text-secondary)';

    const typeCell = tr.insertCell();
    typeCell.textContent = row.type || '—';
    typeCell.style.color = 'var(--text-secondary)';

    const ageCell = tr.insertCell();
    ageCell.textContent = row.age || '—';
    ageCell.style.color = 'var(--text-secondary)';

    const countCell = tr.insertCell();
    countCell.textContent = row.count;
    countCell.style.textAlign = 'center';

    const actionsCell = tr.insertCell();
    actionsCell.style.textAlign = 'center';
    const delBtn = document.createElement('button');
    delBtn.textContent = 'Delete';
    delBtn.className = 'action-btn';
    delBtn.style.cssText =
      'padding:0.2rem 0.6rem; font-size:0.8rem; background:var(--error-color,#ef4444); border-color:var(--error-color,#ef4444);';
    delBtn.addEventListener('click', e => {
      e.stopPropagation();
      handleDeleteCategory(row.code, row.category, row.count);
    });
    actionsCell.appendChild(delBtn);
  });
}

// --- Add category ---
async function handleAddCategory() {
  const codeInput = document.getElementById('newCategoryCode');
  const nameInput = document.getElementById('newCategoryName');
  const typeInput = document.getElementById('newCategoryType');
  const ageInput  = document.getElementById('newCategoryAge');
  const errorEl   = document.getElementById('addCategoryError');
  const addBtn    = document.getElementById('addCategoryBtn');

  errorEl.style.display = 'none';
  errorEl.textContent = '';

  const code     = codeInput.value.trim();
  const category = nameInput.value.trim();
  const type     = typeInput.value.trim();
  const age      = ageInput.value.trim();

  if (!code) {
    errorEl.textContent = 'Code is required.';
    errorEl.style.display = 'block';
    codeInput.focus();
    return;
  }
  if (!category) {
    errorEl.textContent = 'Category name is required.';
    errorEl.style.display = 'block';
    nameInput.focus();
    return;
  }

  addBtn.disabled = true;
  addBtn.textContent = 'Saving…';

  try {
    const res = await fetch('/api/bisac/categories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, category, type: type || undefined, age: age || undefined }),
    });
    const data = await res.json();
    if (!res.ok) {
      errorEl.textContent = data.error || 'An error occurred.';
      errorEl.style.display = 'block';
      return;
    }
    codeInput.value = '';
    nameInput.value = '';
    typeInput.value = '';
    ageInput.value  = '';
    await loadBisacMapData();
  } catch (err) {
    errorEl.textContent = `Network error: ${err.message}`;
    errorEl.style.display = 'block';
  } finally {
    addBtn.disabled = false;
    addBtn.textContent = 'Add Category';
  }
}

// --- Delete category ---
async function handleDeleteCategory(code, categoryName, keywordCount) {
  const warnText = keywordCount > 0
    ? `\n\nNote: this category has ${keywordCount} keyword ${keywordCount === 1 ? 'entry' : 'entries'} — the server will block the delete until they are removed.`
    : '';
  if (!confirm(`Delete category "${categoryName}" (${code})?${warnText}\n\nThis cannot be undone.`)) return;

  try {
    const res = await fetch(`/api/bisac/categories/${encodeURIComponent(code)}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) {
      alert(`Delete failed: ${data.error || 'Unknown error'}`);
      return;
    }
    await loadBisacMapData();
  } catch (err) {
    alert(`Network error: ${err.message}`);
  }
}

// --- Sorting ---
function setupSorting() {
  document.querySelectorAll('#bisacMapTable th.sortable').forEach(th => {
    th.style.cursor = 'pointer';
    th.addEventListener('click', () => {
      const field = th.dataset.sort;
      if (currentSortField === field) {
        currentSortDirection = currentSortDirection === 'asc' ? 'desc' : 'asc';
      } else {
        currentSortField = field;
        currentSortDirection = 'asc';
      }
      displayCategoryTable();
    });
  });
}

function updateSortIndicators() {
  document.querySelectorAll('#bisacMapTable th.sortable').forEach(th => {
    const arrow = th.querySelector('.sort-arrow');
    if (!arrow) return;
    if (th.dataset.sort === currentSortField) {
      arrow.textContent = currentSortDirection === 'asc' ? ' ↑' : ' ↓';
    } else {
      arrow.textContent = '';
    }
  });
}

// --- Reload cache ---
async function handleReloadClick() {
  const btn = document.getElementById('reloadBisacMapBtn');
  const panel = document.getElementById('bisacMapReloadStatus');
  const resultDiv = document.getElementById('bisacMapReloadResult');

  btn.disabled = true;
  btn.innerHTML = '<span class="btn-icon">⏳</span> Reloading…';
  panel.style.display = 'block';
  resultDiv.innerHTML = '<p style="color:var(--text-secondary)">Clearing server cache and reloading…</p>';

  try {
    const r = await fetch('/api/bisac/reload-map', { method: 'POST' });
    const d = await r.json();
    if (!r.ok) {
      resultDiv.innerHTML =
        `<p style="color:var(--error-color,#ef4444)">⚠️ ${d.error || 'Error'}</p>`;
    } else {
      resultDiv.innerHTML =
        `<p><strong>✅ Reloaded</strong> — ${d.entries} entries in map.</p>`;
      await loadBisacMapData();
    }
  } catch (err) {
    resultDiv.innerHTML =
      `<p style="color:var(--error-color,#ef4444)">⚠️ Network error: ${err.message}</p>`;
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<span class="btn-icon">🔄</span> Reload from Database';
  }
}

// --- Init ---
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('logoutBtn').addEventListener('click', handleLogout);

  document.getElementById('refreshBisacMapBtn').addEventListener('click', loadBisacMapData);

  document.getElementById('reloadBisacMapBtn').addEventListener('click', handleReloadClick);

  document.getElementById('bisacCategorySearchInput').addEventListener('input', e => {
    searchText = e.target.value.trim();
    displayCategoryTable();
  });

  // Add category panel
  document.getElementById('toggleAddCategoryBtn').addEventListener('click', () => {
    const body  = document.getElementById('addCategoryBody');
    const arrow = document.getElementById('toggleAddCategoryArrow');
    const open  = body.style.display === 'none';
    body.style.display  = open ? 'block' : 'none';
    arrow.textContent   = open ? '▼' : '▶';
  });

  document.getElementById('addCategoryBtn').addEventListener('click', handleAddCategory);

  document.getElementById('clearAddCategoryBtn').addEventListener('click', () => {
    document.getElementById('newCategoryCode').value = '';
    document.getElementById('newCategoryName').value = '';
    document.getElementById('newCategoryType').value = '';
    document.getElementById('newCategoryAge').value  = '';
    const err = document.getElementById('addCategoryError');
    err.style.display = 'none';
    err.textContent   = '';
  });

  setupSorting();
  window.addEventListener('load', notifyParentFrameHeight);
  loadBisacMapData();
});
