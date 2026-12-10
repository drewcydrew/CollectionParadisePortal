// Geographic Locations page — location list
// Loads all entries from /api/geographic/locations and renders a clickable
// table that navigates to geo-keywords.html?location=...

// --- State ---
let allLocations = [];
let currentSortField = 'location';
let currentSortDirection = 'asc';
let searchText = '';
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
    frameId: 'geoLocationsFrame',
    height: nextHeight,
  }, '*');
}

const isEmbedded = (() => {
  const params = new URLSearchParams(window.location.search);
  return params.get('embed') === '1' && window.parent !== window;
})();

function navigateToGeoKeywords(location) {
  const href = `/geo-keywords.html?location=${encodeURIComponent(location)}`;
  if (isEmbedded) {
    window.parent.postMessage(
      {
        type: 'embedded-tab-navigation',
        sectionId: 'geoKeywordsSection',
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
async function loadLocationsData() {
  document.getElementById('geoTotalCount').textContent = 'Loading...';
  document.getElementById('geoLocationCount').textContent = 'Loading...';
  document.getElementById('geoShowingCount').textContent = 'Loading...';
  document.getElementById('geoResultsInfo').textContent = 'Loading...';
  document.getElementById('geoLocationsBody').innerHTML =
    '<tr><td colspan="3" style="text-align:center;color:var(--text-secondary)">Loading…</td></tr>';

  try {
    const res = await fetch('/api/geographic/locations');
    const data = await res.json();

    if (!res.ok) {
      document.getElementById('geoResultsInfo').textContent =
        `Error: ${data.error || 'Failed to load'}`;
      return;
    }

    allLocations = data.locations || [];

    document.getElementById('geoTotalCount').textContent = data.total;
    document.getElementById('geoLocationCount').textContent = allLocations.length;

    displayLocationsTable();
    window.setTimeout(notifyParentFrameHeight, 50);
  } catch (err) {
    document.getElementById('geoResultsInfo').textContent =
      `Network error: ${err.message}`;
  }
}

// --- Display ---
function displayLocationsTable() {
  let filtered = allLocations;

  if (searchText) {
    const lower = searchText.toLowerCase();
    filtered = filtered.filter(r => r.location.toLowerCase().includes(lower));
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

  document.getElementById('geoShowingCount').textContent = filtered.length;
  document.getElementById('geoResultsInfo').textContent =
    `Showing ${filtered.length} of ${allLocations.length} locations`;

  updateSortIndicators();

  const tbody = document.getElementById('geoLocationsBody');
  tbody.innerHTML = '';

  if (filtered.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="3" style="text-align:center;color:var(--text-secondary)">No locations found.</td></tr>';
    return;
  }

  filtered.forEach(row => {
    const tr = tbody.insertRow();
    tr.style.cursor = 'pointer';
    tr.title = 'Click to view and edit keywords for this location';

    tr.addEventListener('click', () => {
      navigateToGeoKeywords(row.location);
    });

    const locCell = tr.insertCell();
    locCell.textContent = row.location;
    locCell.style.fontWeight = '500';

    const countCell = tr.insertCell();
    countCell.textContent = row.keyword_count;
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
      handleDeleteLocation(row.location, row.keyword_count);
    });
    actionsCell.appendChild(delBtn);
  });
}

// --- Add location ---
async function handleAddLocation() {
  const nameInput = document.getElementById('newLocationName');
  const errorEl   = document.getElementById('addLocationError');
  const addBtn    = document.getElementById('addLocationBtn');

  errorEl.style.display = 'none';
  errorEl.textContent = '';

  const location = nameInput.value.trim();

  if (!location) {
    errorEl.textContent = 'Location name is required.';
    errorEl.style.display = 'block';
    nameInput.focus();
    return;
  }

  addBtn.disabled = true;
  addBtn.textContent = 'Saving…';

  try {
    const res = await fetch('/api/geographic/locations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ location }),
    });
    const data = await res.json();
    if (!res.ok) {
      errorEl.textContent = data.error || 'An error occurred.';
      errorEl.style.display = 'block';
      return;
    }
    nameInput.value = '';
    await loadLocationsData();
  } catch (err) {
    errorEl.textContent = `Network error: ${err.message}`;
    errorEl.style.display = 'block';
  } finally {
    addBtn.disabled = false;
    addBtn.textContent = 'Add Location';
  }
}

// --- Delete location ---
async function handleDeleteLocation(location, keywordCount) {
  const warnText = keywordCount > 0
    ? `\n\nNote: this location has ${keywordCount} keyword ${keywordCount === 1 ? 'entry' : 'entries'} — the server will block the delete until they are removed.`
    : '';
  if (!confirm(`Delete location "${location}"?${warnText}\n\nThis cannot be undone.`)) return;

  try {
    const res = await fetch(
      `/api/geographic/locations/${encodeURIComponent(location)}`,
      { method: 'DELETE' }
    );
    const data = await res.json();
    if (!res.ok) {
      alert(`Delete failed: ${data.error || 'Unknown error'}`);
      return;
    }
    await loadLocationsData();
  } catch (err) {
    alert(`Network error: ${err.message}`);
  }
}

// --- Sorting ---
function setupSorting() {
  document.querySelectorAll('#geoLocationsTable th.sortable').forEach(th => {
    th.style.cursor = 'pointer';
    th.addEventListener('click', () => {
      const field = th.dataset.sort;
      if (currentSortField === field) {
        currentSortDirection = currentSortDirection === 'asc' ? 'desc' : 'asc';
      } else {
        currentSortField = field;
        currentSortDirection = 'asc';
      }
      displayLocationsTable();
    });
  });
}

function updateSortIndicators() {
  document.querySelectorAll('#geoLocationsTable th.sortable').forEach(th => {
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
  const btn = document.getElementById('reloadGeoBtn');
  const panel = document.getElementById('geoReloadStatus');
  const resultDiv = document.getElementById('geoReloadResult');

  btn.disabled = true;
  btn.innerHTML = '<span class="btn-icon">⏳</span> Reloading…';
  panel.style.display = 'block';
  resultDiv.innerHTML = '<p style="color:var(--text-secondary)">Clearing server cache and reloading…</p>';

  try {
    const r = await fetch('/api/geographic/reload', { method: 'POST' });
    const d = await r.json();
    if (!r.ok) {
      resultDiv.innerHTML =
        `<p style="color:var(--error-color,#ef4444)">⚠️ ${d.error || 'Error'}</p>`;
    } else {
      resultDiv.innerHTML = `<p><strong>✅ Reloaded</strong> — cache cleared successfully.</p>`;
      await loadLocationsData();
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
  if (typeof ResizeObserver !== 'undefined') {
    const frameResizeObserver = new ResizeObserver(() => {
      notifyParentFrameHeight();
    });
    frameResizeObserver.observe(document.body);
  }

  const backToMainBtn = document.getElementById('backToMainBtn');
  if (backToMainBtn) {
    backToMainBtn.addEventListener('click', () => {
      window.location.href = '/';
    });
  }

  document.getElementById('logoutBtn').addEventListener('click', handleLogout);

  document.getElementById('refreshGeoBtn').addEventListener('click', loadLocationsData);

  document.getElementById('reloadGeoBtn').addEventListener('click', handleReloadClick);

  document.getElementById('geoSearchInput').addEventListener('input', e => {
    searchText = e.target.value.trim();
    displayLocationsTable();
  });

  // Add location panel toggle
  document.getElementById('toggleAddLocationBtn').addEventListener('click', () => {
    const body  = document.getElementById('addLocationBody');
    const arrow = document.getElementById('toggleAddLocationArrow');
    const open  = body.style.display === 'none';
    body.style.display = open ? 'block' : 'none';
    arrow.textContent  = open ? '▼' : '▶';
  });

  document.getElementById('addLocationBtn').addEventListener('click', handleAddLocation);

  // Allow Enter to submit from the location name input
  document.getElementById('newLocationName').addEventListener('keydown', e => {
    if (e.key === 'Enter') handleAddLocation();
  });

  document.getElementById('clearAddLocationBtn').addEventListener('click', () => {
    document.getElementById('newLocationName').value = '';
    const err = document.getElementById('addLocationError');
    err.style.display = 'none';
    err.textContent = '';
  });

  setupSorting();
  loadLocationsData();
});
