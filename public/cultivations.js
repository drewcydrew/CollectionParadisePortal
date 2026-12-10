// Cultivations page JavaScript

// State
let currentGardenId = '';
let currentSortField = 'edited_date';
let currentSortDirection = 'desc';
let currentCultivationsData = [];

// Handle logout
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

// Wait for DOM to be fully loaded
document.addEventListener('DOMContentLoaded', function() {
  const logoutBtn = document.getElementById('logoutBtn');
  if (logoutBtn) logoutBtn.addEventListener('click', handleLogout);

  const refreshBtn = document.getElementById('refreshCultivationsBtn');
  if (refreshBtn) refreshBtn.addEventListener('click', refreshCultivationsTable);

  const includeDeletedCheckbox = document.getElementById('cultivationsDetailsIncludeDeletedCheckbox');
  if (includeDeletedCheckbox) includeDeletedCheckbox.addEventListener('change', loadCultivationsData);

  const modeFilter = document.getElementById('cultivationsDetailsModeFilter');
  if (modeFilter) modeFilter.addEventListener('change', applyClientFiltersAndDisplay);

  const selectAllCheckbox = document.getElementById('cultivationsDetailsSelectAllCheckbox');
  if (selectAllCheckbox) selectAllCheckbox.addEventListener('change', handleSelectAllCultivations);

  const batchDeleteBtn = document.getElementById('cultivationsDetailsBatchDeleteBtn');
  if (batchDeleteBtn) batchDeleteBtn.addEventListener('click', handleBatchDeleteCultivations);

  // Set up sortable column headers
  document.querySelectorAll('#cultivationsDetailsResultsTable th.sortable').forEach(th => {
    th.style.cursor = 'pointer';
    th.addEventListener('click', () => handleSortClick(th.dataset.sort));
  });

  // Get garden from URL parameters
  const urlParams = new URLSearchParams(window.location.search);
  currentGardenId = urlParams.get('garden');

  if (currentGardenId) {
    loadCultivationsData();
  } else {
    document.getElementById('cultivationsDetailsContent').style.display = 'block';
    document.getElementById('cultivationsDetailsData').style.display = 'none';
  }
});

// Load cultivations data from API
async function loadCultivationsData() {
  if (!currentGardenId) {
    console.error('No garden specified');
    return;
  }

  try {
    console.log(`Loading cultivations for garden: ${currentGardenId}`);

    document.getElementById('gardenIdDisplay').textContent = currentGardenId;

    const includeDeleted = document.getElementById('cultivationsDetailsIncludeDeletedCheckbox')?.checked || false;

    let queryParams = `?garden=${encodeURIComponent(currentGardenId)}`;
    if (includeDeleted) queryParams += '&includeDeleted=true';

    const response = await fetch(`/api/cultivations${queryParams}`);
    if (!response.ok) throw new Error(`Server returned ${response.status}`);
    currentCultivationsData = await response.json();

    document.getElementById('cultivationsDetailsContent').style.display = 'none';
    document.getElementById('cultivationsDetailsData').style.display = 'block';

    applyClientFiltersAndDisplay();

  } catch (error) {
    console.error('Error loading cultivations:', error);
    document.getElementById('cultivationsDetailsResultsInfo').textContent =
      'Error loading cultivations data. See console for details.';
  }
}

// Apply client-side mode filter + sort and re-render
function applyClientFiltersAndDisplay() {
  const modeFilter = document.getElementById('cultivationsDetailsModeFilter')?.value || '';

  let data = currentCultivationsData.slice();

  if (modeFilter) {
    data = data.filter(c => c.mode === modeFilter);
  }

  // Sort
  data.sort((a, b) => {
    let aVal = a[currentSortField] ?? '';
    let bVal = b[currentSortField] ?? '';

    if (currentSortField === 'created_date' || currentSortField === 'edited_date') {
      aVal = aVal ? new Date(aVal).getTime() : 0;
      bVal = bVal ? new Date(bVal).getTime() : 0;
    } else {
      aVal = String(aVal).toLowerCase();
      bVal = String(bVal).toLowerCase();
    }

    if (aVal < bVal) return currentSortDirection === 'asc' ? -1 : 1;
    if (aVal > bVal) return currentSortDirection === 'asc' ? 1 : -1;
    return 0;
  });

  document.getElementById('cultivationsDetailsResultsInfo').textContent =
    `Showing ${data.length} cultivation(s) for garden: ${currentGardenId}`;

  displayCultivationsTable(data);
  updateSortArrows();
}

// Handle column header sort click
function handleSortClick(field) {
  if (currentSortField === field) {
    currentSortDirection = currentSortDirection === 'asc' ? 'desc' : 'asc';
  } else {
    currentSortField = field;
    currentSortDirection = 'asc';
  }
  applyClientFiltersAndDisplay();
}

// Update sort arrow indicators
function updateSortArrows() {
  document.querySelectorAll('#cultivationsDetailsResultsTable th.sortable').forEach(th => {
    const arrow = th.querySelector('.sort-arrow');
    if (!arrow) return;
    if (th.dataset.sort === currentSortField) {
      arrow.textContent = currentSortDirection === 'asc' ? ' ▲' : ' ▼';
    } else {
      arrow.textContent = '';
    }
  });
}

// Format a JSON string for display in a <details> element
function formatFilterParams(raw) {
  if (!raw) return null;
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const entries = Object.entries(obj);
    if (entries.length === 0) return null;
    const summary = entries.slice(0, 2).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join(' | ');
    const full = JSON.stringify(obj, null, 2);
    return { summary, full };
  } catch (e) {
    return { summary: String(raw).slice(0, 60), full: String(raw) };
  }
}

// Display cultivations in the table
function displayCultivationsTable(data) {
  const resultsTable = document.getElementById('cultivationsDetailsResultsTable');
  const resultsBody = resultsTable.querySelector('tbody');
  resultsBody.innerHTML = '';

  if (!data || data.length === 0) {
    const row = resultsBody.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 15;
    cell.textContent = 'No cultivations available for this garden';
    cell.style.textAlign = 'center';
    cell.style.padding = '2rem';
    updateSelectedCultivationsCount();
    return;
  }

  data.forEach(record => {
    const row = resultsBody.insertRow();

    if (record.deleted) row.style.opacity = '0.6';

    // Checkbox
    const checkboxCell = row.insertCell();
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'cultivation-details-checkbox';
    checkbox.dataset.cultivationId = record.cultivation_id;
    checkbox.addEventListener('change', updateSelectedCultivationsCount);
    checkboxCell.appendChild(checkbox);

    // Cultivation ID
    const idCell = row.insertCell();
    idCell.textContent = record.cultivation_id || '';
    idCell.style.fontFamily = 'monospace';
    idCell.style.fontSize = '0.85rem';

    // Name
    const nameCell = row.insertCell();
    nameCell.textContent = record.name || '';

    // Mode (badge-style)
    const modeCell = row.insertCell();
    const modeColors = { weeding: '#e67e22', find: '#2980b9', transfer: '#27ae60' };
    if (record.mode) {
      const badge = document.createElement('span');
      badge.textContent = record.mode;
      badge.style.padding = '0.2rem 0.5rem';
      badge.style.borderRadius = '3px';
      badge.style.fontSize = '0.8rem';
      badge.style.fontWeight = 'bold';
      badge.style.color = '#fff';
      badge.style.background = modeColors[record.mode] || '#7f8c8d';
      modeCell.appendChild(badge);
    }

    // Libraries
    const libCell = row.insertCell();
    libCell.textContent = record.library_code ? formatCodeList(record.library_code) : '';
    libCell.style.fontSize = '0.85rem';

    // Collections
    const colCell = row.insertCell();
    colCell.textContent = record.collection_code ? formatCodeList(record.collection_code) : '';
    colCell.style.fontSize = '0.85rem';

    // BISAC
    const bisacCell = row.insertCell();
    bisacCell.textContent = record.bisac_code ? formatCodeList(record.bisac_code) : '';
    bisacCell.style.fontSize = '0.85rem';

    // Author
    const authorCell = row.insertCell();
    authorCell.textContent = record.author || '';

    // Title
    const titleCell = row.insertCell();
    titleCell.textContent = record.title || '';

    // Subject
    const subjectCell = row.insertCell();
    subjectCell.textContent = record.subject || '';

    // Filter Params
    const paramsCell = row.insertCell();
    const parsed = formatFilterParams(record.filter_params);
    if (parsed) {
      const details = document.createElement('details');
      details.style.fontSize = '0.8rem';
      const summary = document.createElement('summary');
      summary.textContent = parsed.summary;
      summary.style.cursor = 'pointer';
      const pre = document.createElement('pre');
      pre.textContent = parsed.full;
      pre.style.margin = '0.25rem 0 0 0';
      pre.style.fontSize = '0.75rem';
      pre.style.whiteSpace = 'pre-wrap';
      pre.style.wordBreak = 'break-word';
      pre.style.maxWidth = '300px';
      details.appendChild(summary);
      details.appendChild(pre);
      paramsCell.appendChild(details);
    }

    // Created Date
    const createdCell = row.insertCell();
    if (record.created_date) {
      const date = new Date(record.created_date);
      createdCell.textContent = date.toLocaleDateString('en-AU', {
        year: '2-digit', month: 'short', day: 'numeric'
      });
    }

    // Edited Date
    const editedCell = row.insertCell();
    if (record.edited_date) {
      const date = new Date(record.edited_date);
      editedCell.textContent = date.toLocaleString('en-AU', {
        year: 'numeric', month: 'short', day: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
      });
    }

    // Deleted
    const deletedCell = row.insertCell();
    deletedCell.style.textAlign = 'center';
    if (record.deleted) {
      deletedCell.textContent = '✓';
      deletedCell.style.color = 'var(--danger-color, #e74c3c)';
      deletedCell.style.fontWeight = 'bold';
    }

    // Actions
    const actionsCell = row.insertCell();
    actionsCell.style.display = 'flex';
    actionsCell.style.gap = '0.25rem';
    actionsCell.style.justifyContent = 'center';
    actionsCell.style.flexWrap = 'wrap';

    if (record.deleted) {
      const reviveBtn = document.createElement('button');
      reviveBtn.className = 'action-btn';
      reviveBtn.textContent = 'Revive';
      reviveBtn.style.padding = '0.25rem 0.5rem';
      reviveBtn.style.fontSize = '0.85rem';
      reviveBtn.addEventListener('click', () => handleReviveCultivation(record.cultivation_id));
      actionsCell.appendChild(reviveBtn);
    } else {
      const renameBtn = document.createElement('button');
      renameBtn.className = 'action-btn';
      renameBtn.textContent = 'Rename';
      renameBtn.style.padding = '0.25rem 0.5rem';
      renameBtn.style.fontSize = '0.85rem';
      renameBtn.addEventListener('click', () => handleRenameCultivation(record.cultivation_id, record.name));
      actionsCell.appendChild(renameBtn);

      const bumpBtn = document.createElement('button');
      bumpBtn.className = 'action-btn';
      bumpBtn.textContent = 'Bump';
      bumpBtn.style.padding = '0.25rem 0.5rem';
      bumpBtn.style.fontSize = '0.85rem';
      bumpBtn.addEventListener('click', () => handleBumpCultivation(record.cultivation_id));
      actionsCell.appendChild(bumpBtn);

      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'delete-btn';
      deleteBtn.textContent = 'Delete';
      deleteBtn.style.padding = '0.25rem 0.5rem';
      deleteBtn.style.fontSize = '0.85rem';
      deleteBtn.addEventListener('click', () => handleDeleteCultivation(record.cultivation_id));
      actionsCell.appendChild(deleteBtn);
    }
  });

  // Reset select-all
  const selectAll = document.getElementById('cultivationsDetailsSelectAllCheckbox');
  if (selectAll) selectAll.checked = false;
  updateSelectedCultivationsCount();
}

// Helper: parse JSON array or comma-separated string into display text
function formatCodeList(raw) {
  try {
    const arr = JSON.parse(raw);
    if (Array.isArray(arr)) return arr.join(', ');
    return String(raw);
  } catch (e) {
    return String(raw);
  }
}

// Handle select all checkbox
function handleSelectAllCultivations(e) {
  document.querySelectorAll('.cultivation-details-checkbox').forEach(cb => {
    cb.checked = e.target.checked;
  });
  updateSelectedCultivationsCount();
}

// Update selected cultivations count display
function updateSelectedCultivationsCount() {
  const checked = document.querySelectorAll('.cultivation-details-checkbox:checked');
  const count = checked.length;
  const countDisplay = document.getElementById('cultivationsDetailsSelectedCount');
  const batchDeleteBtn = document.getElementById('cultivationsDetailsBatchDeleteBtn');

  if (count > 0) {
    countDisplay.textContent = `${count} cultivation(s) selected`;
    batchDeleteBtn.style.display = 'inline-block';
  } else {
    countDisplay.textContent = '';
    batchDeleteBtn.style.display = 'none';
  }
}

// Handle batch delete cultivations
async function handleBatchDeleteCultivations() {
  const checkboxes = document.querySelectorAll('.cultivation-details-checkbox:checked');
  const cultivationIds = Array.from(checkboxes).map(cb => cb.dataset.cultivationId);

  if (cultivationIds.length === 0) return;

  if (!confirm(`Are you sure you want to delete ${cultivationIds.length} cultivation(s)?`)) return;

  try {
    const response = await fetch('/api/cultivations/batch-delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cultivation_ids: cultivationIds })
    });

    const result = await response.json();

    if (result.success) {
      await loadCultivationsData();
      alert(`Successfully deleted ${result.cultivations_deleted} cultivation(s).`);
    } else {
      throw new Error(result.error || 'Failed to delete cultivations');
    }

  } catch (error) {
    console.error('Error batch deleting cultivations:', error);
    alert('Error deleting cultivations: ' + error.message);
  }
}

// Handle renaming a cultivation
async function handleRenameCultivation(cultivationId, currentName) {
  const newName = prompt(`Enter new name for cultivation "${currentName}":`, currentName);

  if (newName === null || newName.trim() === '') return;
  if (newName === currentName) return;

  try {
    const response = await fetch(`/api/cultivations/${encodeURIComponent(cultivationId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName.trim() })
    });

    const result = await response.json();

    if (result.success) {
      await loadCultivationsData();
      alert(`Cultivation renamed to "${newName.trim()}" successfully!`);
    } else {
      throw new Error(result.error || 'Failed to rename cultivation');
    }

  } catch (error) {
    console.error('Error renaming cultivation:', error);
    alert('Error renaming cultivation: ' + error.message);
  }
}

// Handle bumping a cultivation's edited_date to force sync
async function handleBumpCultivation(cultivationId) {
  if (!confirm(`Bump edited date to now for cultivation "${cultivationId}"? This will force a sync to other devices.`)) return;

  try {
    const response = await fetch(`/api/cultivations/${encodeURIComponent(cultivationId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });

    const result = await response.json();

    if (result.success) {
      await loadCultivationsData();
      alert('Cultivation datetime bumped successfully!');
    } else {
      throw new Error(result.error || 'Failed to bump cultivation datetime');
    }

  } catch (error) {
    console.error('Error bumping cultivation:', error);
    alert('Error bumping cultivation: ' + error.message);
  }
}

// Handle deleting a cultivation
async function handleDeleteCultivation(cultivationId) {
  if (!confirm(`Are you sure you want to delete cultivation "${cultivationId}"?`)) return;

  try {
    const response = await fetch(`/api/cultivations/${encodeURIComponent(cultivationId)}`, {
      method: 'DELETE'
    });

    const result = await response.json();

    if (result.success) {
      await loadCultivationsData();
      alert('Cultivation deleted successfully!');
    } else {
      throw new Error(result.error || 'Failed to delete cultivation');
    }

  } catch (error) {
    console.error('Error deleting cultivation:', error);
    alert('Error deleting cultivation: ' + error.message);
  }
}

// Handle reviving a deleted cultivation
async function handleReviveCultivation(cultivationId) {
  if (!confirm(`Are you sure you want to revive cultivation "${cultivationId}"?`)) return;

  try {
    const response = await fetch(`/api/cultivations/${encodeURIComponent(cultivationId)}/revive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });

    const result = await response.json();

    if (result.success) {
      await loadCultivationsData();
      alert('Cultivation revived successfully!');
    } else {
      throw new Error(result.error || 'Failed to revive cultivation');
    }

  } catch (error) {
    console.error('Error reviving cultivation:', error);
    alert('Error reviving cultivation: ' + error.message);
  }
}

// Refresh table without full page reload
async function refreshCultivationsTable() {
  try {
    const btn = document.getElementById('refreshCultivationsBtn');
    btn.disabled = true;
    btn.textContent = '⏳ Refreshing...';
    await loadCultivationsData();
    btn.textContent = '🔄 Refresh';
    btn.disabled = false;
  } catch (error) {
    console.error('Error refreshing cultivations:', error);
    const btn = document.getElementById('refreshCultivationsBtn');
    btn.textContent = '🔄 Refresh';
    btn.disabled = false;
  }
}
