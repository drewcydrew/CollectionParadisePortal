// Tile Templates page JavaScript

// State
let currentGardenId = '';
let currentSortField = 'edited_date';
let currentSortDirection = 'desc';
let currentTileTemplatesData = [];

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

  const refreshBtn = document.getElementById('refreshTemplatesBtn');
  if (refreshBtn) refreshBtn.addEventListener('click', refreshTemplatesTable);

  const includeDeletedCheckbox = document.getElementById('templatesIncludeDeletedCheckbox');
  if (includeDeletedCheckbox) includeDeletedCheckbox.addEventListener('change', loadTileTemplatesData);

  // Set up sortable column headers
  document.querySelectorAll('#templatesResultsTable th.sortable').forEach(th => {
    th.style.cursor = 'pointer';
    th.addEventListener('click', () => handleSortClick(th.dataset.sort));
  });

  // Get garden from URL parameters
  const urlParams = new URLSearchParams(window.location.search);
  currentGardenId = urlParams.get('garden');

  if (currentGardenId) {
    loadTileTemplatesData();
  } else {
    document.getElementById('templatesContent').style.display = 'block';
    document.getElementById('templatesData').style.display = 'none';
  }
});

// Load tile templates data from API
async function loadTileTemplatesData() {
  if (!currentGardenId) {
    console.error('No garden specified');
    return;
  }

  try {
    console.log(`Loading tile templates for garden: ${currentGardenId}`);

    document.getElementById('gardenIdDisplay').textContent = currentGardenId;

    const includeDeleted = document.getElementById('templatesIncludeDeletedCheckbox')?.checked || false;

    let queryParams = `?garden=${encodeURIComponent(currentGardenId)}`;
    if (includeDeleted) queryParams += '&includeDeleted=true';

    const response = await fetch(`/api/tile-templates${queryParams}`);
    if (!response.ok) throw new Error(`Server returned ${response.status}`);
    currentTileTemplatesData = await response.json();

    document.getElementById('templatesContent').style.display = 'none';
    document.getElementById('templatesData').style.display = 'block';

    applySortAndDisplay();

  } catch (error) {
    console.error('Error loading tile templates:', error);
    document.getElementById('templatesResultsInfo').textContent =
      'Error loading tile templates data. See console for details.';
  }
}

// Apply sort and re-render
function applySortAndDisplay() {
  let data = currentTileTemplatesData.slice();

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

  document.getElementById('templatesResultsInfo').textContent =
    `Showing ${data.length} template(s) for garden: ${currentGardenId}`;

  displayTemplatesTable(data);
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
  applySortAndDisplay();
}

// Update sort arrow indicators
function updateSortArrows() {
  document.querySelectorAll('#templatesResultsTable th.sortable').forEach(th => {
    const arrow = th.querySelector('.sort-arrow');
    if (!arrow) return;
    if (th.dataset.sort === currentSortField) {
      arrow.textContent = currentSortDirection === 'asc' ? ' ▲' : ' ▼';
    } else {
      arrow.textContent = '';
    }
  });
}

// Format a settings value for display in a <details> element
function formatSettings(raw) {
  if (!raw) return null;
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const keys = Object.keys(obj);
    if (keys.length === 0) return null;
    const summary = keys.slice(0, 3).join(', ');
    const full = JSON.stringify(obj, null, 2);
    return { summary, full };
  } catch (e) {
    const str = String(raw);
    if (str.length <= 60) return { summary: str, full: str };
    return { summary: str.slice(0, 60) + '…', full: str };
  }
}

// Display tile templates in the table
function displayTemplatesTable(data) {
  const resultsTable = document.getElementById('templatesResultsTable');
  const resultsBody = resultsTable.querySelector('tbody');
  resultsBody.innerHTML = '';

  if (!data || data.length === 0) {
    const row = resultsBody.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 7;
    cell.textContent = 'No tile templates available for this garden';
    cell.style.textAlign = 'center';
    cell.style.padding = '2rem';
    return;
  }

  data.forEach(record => {
    const row = resultsBody.insertRow();

    if (record.deleted) row.style.opacity = '0.6';

    // Tile ID
    const idCell = row.insertCell();
    idCell.textContent = record.tile_id || '';
    idCell.style.fontFamily = 'monospace';
    idCell.style.fontSize = '0.85rem';

    // Name
    const nameCell = row.insertCell();
    nameCell.textContent = record.name || '';

    // Settings (expandable)
    const settingsCell = row.insertCell();
    const parsed = formatSettings(record.settings);
    if (parsed) {
      if (parsed.summary === parsed.full) {
        settingsCell.textContent = parsed.summary;
        settingsCell.style.fontSize = '0.85rem';
      } else {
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
        pre.style.maxWidth = '320px';
        details.appendChild(summary);
        details.appendChild(pre);
        settingsCell.appendChild(details);
      }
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

    const renameBtn = document.createElement('button');
    renameBtn.className = 'action-btn';
    renameBtn.textContent = 'Rename';
    renameBtn.style.padding = '0.25rem 0.5rem';
    renameBtn.style.fontSize = '0.85rem';
    renameBtn.addEventListener('click', () => handleRenameTemplate(record.tile_id, record.name, record.garden_id));
    actionsCell.appendChild(renameBtn);

    if (!record.deleted) {
      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'delete-btn';
      deleteBtn.textContent = 'Delete';
      deleteBtn.style.padding = '0.25rem 0.5rem';
      deleteBtn.style.fontSize = '0.85rem';
      deleteBtn.addEventListener('click', () => handleDeleteTemplate(record.tile_id, record.garden_id));
      actionsCell.appendChild(deleteBtn);
    }
  });
}

// Handle renaming a template
async function handleRenameTemplate(tileId, currentName, gardenId) {
  const newName = prompt(`Enter new name for template "${currentName}":`, currentName);

  if (newName === null || newName.trim() === '') return;
  if (newName === currentName) return;

  try {
    const response = await fetch('/api/tile-templates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tile_id: tileId, garden_id: gardenId, name: newName.trim() })
    });

    const result = await response.json();

    if (result.success) {
      await loadTileTemplatesData();
      alert(`Template renamed to "${newName.trim()}" successfully!`);
    } else {
      throw new Error(result.error || 'Failed to rename template');
    }

  } catch (error) {
    console.error('Error renaming template:', error);
    alert('Error renaming template: ' + error.message);
  }
}

// Handle soft-deleting a template
async function handleDeleteTemplate(tileId, gardenId) {
  if (!confirm(`Are you sure you want to delete template "${tileId}"?`)) return;

  try {
    const response = await fetch('/api/tile-templates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tile_id: tileId, garden_id: gardenId, deleted: true })
    });

    const result = await response.json();

    if (result.success) {
      await loadTileTemplatesData();
      alert('Template deleted successfully!');
    } else {
      throw new Error(result.error || 'Failed to delete template');
    }

  } catch (error) {
    console.error('Error deleting template:', error);
    alert('Error deleting template: ' + error.message);
  }
}

// Refresh table without full page reload
async function refreshTemplatesTable() {
  try {
    const btn = document.getElementById('refreshTemplatesBtn');
    btn.disabled = true;
    btn.textContent = '⏳ Refreshing...';
    await loadTileTemplatesData();
    btn.textContent = '🔄 Refresh';
    btn.disabled = false;
  } catch (error) {
    console.error('Error refreshing templates:', error);
    const btn = document.getElementById('refreshTemplatesBtn');
    btn.textContent = '🔄 Refresh';
    btn.disabled = false;
  }
}
