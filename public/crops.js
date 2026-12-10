// Crops page JavaScript

// State
let currentGardenId = '';
let currentSortField = 'edited_date';
let currentSortDirection = 'desc';
let currentSource = 'gardens';
let currentEmbedMode = false;

function isEmbedded() {
  try {
    return window.self !== window.top;
  } catch (_error) {
    return false;
  }
}

function resolveSource(value) {
  return value === 'myaccount' ? 'myaccount' : 'gardens';
}

function navigateBackFromCrops() {
  if (currentSource === 'myaccount') {
    if (isEmbedded()) {
      window.parent.postMessage({
        type: 'embedded-tab-navigation',
        interfaceName: 'myaccount',
        tabId: 'myAccountBtn',
        src: '/my-account.html?embed=1'
      }, '*');
      return;
    }
    window.location.href = '/my-account.html';
    return;
  }

  if (isEmbedded()) {
    window.parent.postMessage({
      type: 'embedded-tab-navigation',
      interfaceName: 'appdata',
      tabId: 'appDataGardensBtn',
      src: '/gardens.html?embed=1'
    }, '*');
    return;
  }

  window.location.href = '/gardens.html';
}

function navigateToMainMenu() {
  if (isEmbedded()) {
    window.parent.postMessage({
      type: 'embedded-tab-navigation',
      interfaceName: 'myaccount',
      tabId: 'myAccountBtn',
      src: '/my-account.html?embed=1'
    }, '*');
    return;
  }

  window.location.href = '/';
}

let lastReportedFrameHeight = 0;
let resizeDebounceTimer = null;

function notifyParentFrameHeight(force = false) {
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
  if (!force && Math.abs(nextHeight - lastReportedFrameHeight) < 12) return;

  lastReportedFrameHeight = nextHeight;
  window.parent.postMessage({
    type: 'resize-embedded-frame',
    frameId: 'appDataGardensFrame',
    height: nextHeight,
  }, '*');
}

function requestNotifyParentFrameHeight(force = false, delay = 0) {
  if (resizeDebounceTimer) {
    clearTimeout(resizeDebounceTimer);
  }

  if (delay > 0) {
    resizeDebounceTimer = setTimeout(() => {
      notifyParentFrameHeight(force);
    }, delay);
    return;
  }

  notifyParentFrameHeight(force);
}

// Handle logout
async function handleLogout() {
  try {
    const response = await fetch('/api/logout', {
      method: 'POST'
    });
    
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
  // Add logout functionality
  const logoutBtn = document.getElementById('logoutBtn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', handleLogout);
  }

  // Set up refresh button
  const refreshBtn = document.getElementById('refreshCropsBtn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', refreshCropsTable);
  }

  const backFromCropsBtn = document.getElementById('backFromCropsBtn');
  if (backFromCropsBtn) {
    backFromCropsBtn.addEventListener('click', navigateBackFromCrops);
  }

  const cropsMainMenuBtn = document.getElementById('cropsMainMenuBtn');
  if (cropsMainMenuBtn) {
    cropsMainMenuBtn.addEventListener('click', navigateToMainMenu);
  }

  const backFromCropsDataBtn = document.getElementById('backFromCropsDataBtn');
  if (backFromCropsDataBtn) {
    backFromCropsDataBtn.addEventListener('click', navigateBackFromCrops);
  }

  const goFromCropsEmptyStateBtn = document.getElementById('goFromCropsEmptyStateBtn');
  if (goFromCropsEmptyStateBtn) {
    goFromCropsEmptyStateBtn.addEventListener('click', navigateBackFromCrops);
  }

  // Set up include deleted checkbox
  const includeDeletedCheckbox = document.getElementById('cropsDetailsIncludeDeletedCheckbox');
  if (includeDeletedCheckbox) {
    includeDeletedCheckbox.addEventListener('change', loadCropsData);
  }

  // Set up type filter
  const typeFilter = document.getElementById('cropsDetailsTypeFilter');
  if (typeFilter) {
    typeFilter.addEventListener('change', loadCropsData);
  }

  // Set up select all checkbox
  const selectAllCheckbox = document.getElementById('cropsDetailsSelectAllCheckbox');
  if (selectAllCheckbox) {
    selectAllCheckbox.addEventListener('change', handleSelectAllCrops);
  }

  // Set up batch delete button
  const batchDeleteBtn = document.getElementById('cropsDetailsBatchDeleteBtn');
  if (batchDeleteBtn) {
    batchDeleteBtn.addEventListener('click', handleBatchDeleteCrops);
  }

  // Get garden from URL parameters
  const urlParams = new URLSearchParams(window.location.search);
  currentGardenId = urlParams.get('garden');
  currentSource = resolveSource(urlParams.get('source'));
  currentEmbedMode = urlParams.get('embed') === '1';

  if (currentGardenId) {
    // Load crops data
    loadCropsData();
  } else {
    // No garden specified, show message
    document.getElementById('cropsDetailsContent').style.display = 'block';
    document.getElementById('cropsDetailsData').style.display = 'none';
  }
});

// Load crops data from API
async function loadCropsData() {
  if (!currentGardenId) {
    console.error('No garden specified');
    return;
  }

  try {
    console.log(`Loading crops for garden: ${currentGardenId}`);

    // Update display
    document.getElementById('gardenIdDisplay').textContent = currentGardenId;

    // Check if we should include deleted records
    const includeDeleted = document.getElementById('cropsDetailsIncludeDeletedCheckbox')?.checked || false;
    const typeFilter = document.getElementById('cropsDetailsTypeFilter')?.value || '';
    
    let queryParams = `?garden=${encodeURIComponent(currentGardenId)}`;
    if (includeDeleted) {
      queryParams += '&includeDeleted=true';
    }

    // Fetch crops data filtered by garden from the server
    const response = await fetch(`/api/crops${queryParams}`);
    let cropsData = await response.json();

    // Apply type filter if set
    if (typeFilter) {
      cropsData = cropsData.filter(c => c.type === typeFilter);
    }

    // Show data section
    document.getElementById('cropsDetailsContent').style.display = 'none';
    document.getElementById('cropsDetailsData').style.display = 'block';

    // Update info text
    document.getElementById('cropsDetailsResultsInfo').textContent = 
      `Showing ${cropsData.length} crop(s) for garden: ${currentGardenId}`;

    // Populate crop type filter if empty
    const types = [...new Set(cropsData.map(c => c.type).filter(t => t))];
    const typeFilterEl = document.getElementById('cropsDetailsTypeFilter');
    if (typeFilterEl.options.length <= 1) {
      types.forEach(type => {
        const option = document.createElement('option');
        option.value = type;
        option.textContent = type;
        typeFilterEl.appendChild(option);
      });
    }

    // Display crops data
    displayCropsDetailsData(cropsData);
    requestNotifyParentFrameHeight(true, 50);

  } catch (error) {
    console.error('Error loading crops details:', error);
    document.getElementById('cropsDetailsResultsInfo').textContent = 
      'Error loading crops data. See console for details.';
  }
}

// Display crops in the details table
function displayCropsDetailsData(cropsData) {
  const resultsTable = document.getElementById('cropsDetailsResultsTable');
  const resultsBody = resultsTable.querySelector('tbody');
  
  // Clear existing rows
  resultsBody.innerHTML = '';
  
  // If no data, show a message
  if (!cropsData || cropsData.length === 0) {
    const row = resultsBody.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 12;
    cell.textContent = 'No crops available for this garden';
    cell.style.textAlign = 'center';
    cell.style.padding = '2rem';
    return;
  }
  
  // Populate table rows
  cropsData.forEach(record => {
    const row = resultsTable.querySelector('tbody').insertRow();
    
    // Checkbox
    const checkboxCell = row.insertCell();
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'crop-details-checkbox';
    checkbox.dataset.cropId = record.crop_id;
    checkbox.addEventListener('change', updateSelectedCropsCount);
    checkboxCell.appendChild(checkbox);
    
    // Crop ID (clickable)
    const cropIdCell = row.insertCell();
    const cropIdLink = document.createElement('button');
    cropIdLink.textContent = record.crop_id || '';
    cropIdLink.style.background = 'none';
    cropIdLink.style.border = 'none';
    cropIdLink.style.color = 'var(--accent-primary)';
    cropIdLink.style.textDecoration = 'underline';
    cropIdLink.style.cursor = 'pointer';
    cropIdLink.style.padding = '0';
    cropIdLink.addEventListener('click', () => {
      // Navigate to crop data page
      const embedSuffix = currentEmbedMode ? '&embed=1' : '';
      window.location.href = `/cropdata.html?garden=${encodeURIComponent(currentGardenId)}&crop=${encodeURIComponent(record.crop_id)}&source=${encodeURIComponent(currentSource)}${embedSuffix}`;
    });
    cropIdCell.appendChild(cropIdLink);
    
    // Name
    const nameCell = row.insertCell();
    nameCell.textContent = record.name || '';
    
    // Type
    const typeCell = row.insertCell();
    typeCell.textContent = record.type || '';
    
    // Notes (inline editable)
    const notesCell = row.insertCell();
    notesCell.textContent = record.notes || '';
    notesCell.contentEditable = 'true';
    notesCell.style.cursor = 'text';
    notesCell.style.minWidth = '120px';
    notesCell.style.maxWidth = '300px';
    notesCell.style.whiteSpace = 'pre-wrap';
    notesCell.title = 'Click to edit notes';
    notesCell.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        notesCell.blur();
      }
      if (e.key === 'Escape') {
        notesCell.textContent = record.notes || '';
        notesCell.blur();
      }
    });
    notesCell.addEventListener('blur', async () => {
      const newValue = notesCell.textContent.trim();
      const oldValue = (record.notes || '').trim();
      if (newValue === oldValue) return;
      try {
        const response = await fetch(`/api/crops/${encodeURIComponent(record.crop_id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ notes: newValue || null })
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        record.notes = newValue || null;
        notesCell.style.transition = 'background-color 0.5s';
        notesCell.style.backgroundColor = 'var(--accent-success, #2d6a2d)';
        setTimeout(() => { notesCell.style.backgroundColor = ''; }, 800);
      } catch (err) {
        console.error('Failed to save notes:', err);
        notesCell.textContent = record.notes || '';
        alert('Failed to save notes. Please try again.');
      }
    });
    
    // Book Count
    const bookCountCell = row.insertCell();
    bookCountCell.textContent = record.book_count || 0;
    bookCountCell.style.textAlign = 'center';
    bookCountCell.style.fontWeight = 'bold';
    if (parseInt(record.book_count) > 0) {
      bookCountCell.style.color = 'var(--accent-primary)';
    }
    
    // Image URL (thumbnail)
    const imageCell = row.insertCell();
    if (record.image_url) {
      const img = document.createElement('img');
      img.src = record.image_url;
      img.className = 'thumbnail-img';
      img.alt = record.name || 'Crop';
      img.style.maxWidth = '50px';
      img.style.maxHeight = '50px';
      img.style.cursor = 'pointer';
      img.addEventListener('click', () => window.open(record.image_url, '_blank'));
      imageCell.appendChild(img);
    } else {
      imageCell.textContent = '';
    }
    
    // Created Date
    const createdDateCell = row.insertCell();
    if (record.created_date) {
      const date = new Date(record.created_date);
      createdDateCell.textContent = date.toLocaleDateString('en-AU', {
        year: '2-digit',
        month: 'short',
        day: 'numeric'
      });
    } else {
      createdDateCell.textContent = '';
    }
    
    // Edited Date
    const editedDateCell = row.insertCell();
    if (record.edited_date) {
      const date = new Date(record.edited_date);
      editedDateCell.textContent = date.toLocaleString('en-AU', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      });
    } else {
      editedDateCell.textContent = '';
    }

    // Created By
    const createdByCell = row.insertCell();
    const createdByValue =
      (record.created_by_display_name && String(record.created_by_display_name).trim())
      || (record.created_by && String(record.created_by).trim())
      || 'Unassigned';
    createdByCell.textContent = createdByValue;
    createdByCell.style.fontFamily = 'monospace';
    createdByCell.style.fontSize = '0.85rem';
    if (createdByValue === 'Unassigned') {
      createdByCell.style.color = 'var(--text-secondary)';
      createdByCell.style.fontStyle = 'italic';
    }
    
    // Deleted
    const deletedCell = row.insertCell();
    deletedCell.textContent = record.deleted ? '✓' : '';
    deletedCell.style.textAlign = 'center';
    if (record.deleted) {
      deletedCell.style.color = 'var(--text-tertiary)';
      deletedCell.style.fontWeight = 'bold';
      row.style.opacity = '0.6';
    }
    
    // Actions (Rename, Move, Copy, and Delete buttons)
    const actionsCell = row.insertCell();
    actionsCell.style.textAlign = 'center';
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
      reviveBtn.addEventListener('click', () => handleReviveCrop(record.crop_id));
      actionsCell.appendChild(reviveBtn);
    } else {
      const renameBtn = document.createElement('button');
      renameBtn.className = 'action-btn';
      renameBtn.textContent = 'Rename';
      renameBtn.style.padding = '0.25rem 0.5rem';
      renameBtn.style.fontSize = '0.85rem';
      renameBtn.addEventListener('click', () => handleRenameCrop(record.crop_id, record.name));
      actionsCell.appendChild(renameBtn);
      
      const moveBtn = document.createElement('button');
      moveBtn.className = 'action-btn';
      moveBtn.textContent = 'Move';
      moveBtn.style.padding = '0.25rem 0.5rem';
      moveBtn.style.fontSize = '0.85rem';
      moveBtn.addEventListener('click', () => handleMoveCrop(record.crop_id, record.garden_id));
      actionsCell.appendChild(moveBtn);
      
      const copyBtn = document.createElement('button');
      copyBtn.className = 'action-btn secondary';
      copyBtn.textContent = 'Copy';
      copyBtn.style.padding = '0.25rem 0.5rem';
      copyBtn.style.fontSize = '0.85rem';
      copyBtn.addEventListener('click', () => handleCopyCrop(record.crop_id, record.name));
      actionsCell.appendChild(copyBtn);
      
      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'delete-btn';
      deleteBtn.textContent = 'Delete';
      deleteBtn.style.padding = '0.25rem 0.5rem';
      deleteBtn.style.fontSize = '0.85rem';
      deleteBtn.addEventListener('click', () => handleDeleteCropsRow(record.crop_id));
      actionsCell.appendChild(deleteBtn);
    }
  });
  
  // Initialize selection count display
  updateSelectedCropsCount();
  requestNotifyParentFrameHeight(true, 50);
}

// Handle select all checkbox
function handleSelectAllCrops(e) {
  const checkboxes = document.querySelectorAll('.crop-details-checkbox');
  checkboxes.forEach(cb => {
    cb.checked = e.target.checked;
  });
  updateSelectedCropsCount();
}

// Update selected crops count display
function updateSelectedCropsCount() {
  const checkboxes = document.querySelectorAll('.crop-details-checkbox:checked');
  const count = checkboxes.length;
  const countDisplay = document.getElementById('cropsDetailsSelectedCount');
  const batchDeleteBtn = document.getElementById('cropsDetailsBatchDeleteBtn');
  
  if (count > 0) {
    countDisplay.textContent = `${count} crop(s) selected`;
    batchDeleteBtn.style.display = 'inline-block';
  } else {
    countDisplay.textContent = '';
    batchDeleteBtn.style.display = 'none';
  }
}

// Handle batch delete crops
async function handleBatchDeleteCrops() {
  const checkboxes = document.querySelectorAll('.crop-details-checkbox:checked');
  const cropIds = Array.from(checkboxes).map(cb => cb.dataset.cropId);
  
  if (cropIds.length === 0) {
    return;
  }
  
  if (!confirm(`Are you sure you want to delete ${cropIds.length} crop(s)? This will:\n- Mark the crop(s) as deleted\n- Delete all associated book records from cropdata`)) {
    return;
  }
  
  try {
    const response = await fetch('/api/crops/batch-delete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ crop_ids: cropIds })
    });
    
    const result = await response.json();
    
    if (result.success) {
      // Reload data
      await loadCropsData();
      
      // Show success message
      alert(`Successfully deleted ${result.crops_deleted} crop(s) and ${result.cropdata_deleted} book record(s)`);
    } else {
      throw new Error(result.error || 'Failed to delete crops');
    }
    
  } catch (error) {
    console.error('Error batch deleting crops:', error);
    alert('Error deleting crops: ' + error.message);
  }
}

// Handle renaming a crop
async function handleRenameCrop(cropId, currentName) {
  const newName = prompt(`Enter new name for crop "${currentName}":`, currentName);
  
  if (newName === null || newName.trim() === '') {
    return; // User cancelled or entered empty name
  }
  
  if (newName === currentName) {
    return; // No change
  }
  
  try {
    // Send POST request with only crop_id and new name
    // The endpoint will preserve all other fields
    const response = await fetch('/api/crops', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        crop_id: cropId,
        name: newName.trim()
      })
    });
    
    const result = await response.json();
    
    if (result.success) {
      // Reload data
      await loadCropsData();
      
      // Show success message
      alert(`Crop renamed to "${newName.trim()}" successfully!`);
    } else {
      throw new Error(result.error || 'Failed to rename crop');
    }
    
  } catch (error) {
    console.error('Error renaming crop:', error);
    alert('Error renaming crop: ' + error.message);
  }
}

// Handle moving a crop to a different garden
async function handleMoveCrop(cropId, currentGardenId) {
  try {
    // Fetch available gardens
    const response = await fetch('/api/gardens');
    const gardens = await response.json();
    
    // Filter out deleted gardens and current garden
    const availableGardens = gardens.filter(g => !g.deleted && g.garden_id !== currentGardenId);
    
    if (availableGardens.length === 0) {
      alert('No other gardens available to move this crop to.');
      return;
    }
    
    // Create selection dialog
    let message = `Select destination garden to move crop "${cropId}" to:\n\n`;
    availableGardens.forEach((g, idx) => {
      message += `${idx + 1}. ${g.name || g.garden_id} (ID: ${g.garden_id})\n`;
    });
    message += `\nEnter the number (1-${availableGardens.length}):`;
    
    const selection = prompt(message);
    
    if (selection === null) {
      return; // User cancelled
    }
    
    const selectionNum = parseInt(selection);
    if (isNaN(selectionNum) || selectionNum < 1 || selectionNum > availableGardens.length) {
      alert('Invalid selection. Please enter a valid number.');
      return;
    }
    
    const targetGarden = availableGardens[selectionNum - 1];
    
    // Confirm move
    if (!confirm(`Move crop "${cropId}" to garden "${targetGarden.name || targetGarden.garden_id}"?`)) {
      return;
    }
    
    // Send move request
    const moveResponse = await fetch('/api/crops/move', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        crop_id: cropId,
        new_garden_id: targetGarden.garden_id
      })
    });
    
    const result = await moveResponse.json();
    
    if (result.success) {
      // Reload data
      await loadCropsData();
      
      // Show success message
      alert(`Crop moved to garden "${targetGarden.name || targetGarden.garden_id}" successfully!`);
    } else {
      throw new Error(result.error || 'Failed to move crop');
    }
    
  } catch (error) {
    console.error('Error moving crop:', error);
    alert('Error moving crop: ' + error.message);
  }
}

// Handle copying a crop to a different garden
async function handleCopyCrop(cropId, cropName) {
  try {
    // Fetch available gardens
    const response = await fetch('/api/gardens');
    const gardens = await response.json();
    
    // Filter out deleted gardens
    const availableGardens = gardens.filter(g => !g.deleted);
    
    if (availableGardens.length === 0) {
      alert('No gardens available to copy this crop to.');
      return;
    }
    
    // Create selection dialog
    let message = `Select destination garden to copy crop "${cropName}" (${cropId}) to:\n\n`;
    availableGardens.forEach((g, idx) => {
      message += `${idx + 1}. ${g.name || g.garden_id} (ID: ${g.garden_id})\n`;
    });
    message += `\nEnter the number (1-${availableGardens.length}):`;
    
    const selection = prompt(message);
    
    if (selection === null) {
      return; // User cancelled
    }
    
    const selectionNum = parseInt(selection);
    if (isNaN(selectionNum) || selectionNum < 1 || selectionNum > availableGardens.length) {
      alert('Invalid selection. Please enter a valid number.');
      return;
    }
    
    const targetGarden = availableGardens[selectionNum - 1];
    
    // Ask for new crop ID (optional)
    const newCropId = prompt(
      `Enter new crop ID for the copy (leave blank to auto-generate):\n\nSuggestion: ${cropId}_copy`,
      ''
    );
    
    if (newCropId === null) {
      return; // User cancelled
    }
    
    // Confirm copy
    const confirmMsg = `Copy crop "${cropName}" to garden "${targetGarden.name || targetGarden.garden_id}"?\n\nThis will create a new crop${newCropId ? ` with ID "${newCropId}"` : ''} and duplicate all associated book data.`;
    if (!confirm(confirmMsg)) {
      return;
    }
    
    // Send copy request
    const copyResponse = await fetch('/api/crops/copy', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        crop_id: cropId,
        new_garden_id: targetGarden.garden_id,
        new_crop_id: newCropId.trim() || undefined
      })
    });
    
    const result = await copyResponse.json();
    
    if (result.success) {
      // Reload data
      await loadCropsData();
      
      // Show success message
      alert(`Crop copied to garden "${targetGarden.name || targetGarden.garden_id}" successfully!\n\nNew crop ID: ${result.new_crop_id}\nItems copied: ${result.items_copied}`);
    } else {
      throw new Error(result.error || 'Failed to copy crop');
    }
    
  } catch (error) {
    console.error('Error copying crop:', error);
    alert('Error copying crop: ' + error.message);
  }
}

// Handle deleting a crop
async function handleDeleteCropsRow(cropId) {
  if (!confirm(`Are you sure you want to delete crop "${cropId}"?`)) {
    return;
  }
  
  try {
    // Send DELETE request
    const response = await fetch(`/api/crops/${encodeURIComponent(cropId)}`, {
      method: 'DELETE'
    });
    
    const result = await response.json();
    
    if (result.success) {
      // Reload data
      await loadCropsData();
      
      // Show success message
      alert('Crop deleted successfully!');
    } else {
      throw new Error(result.error || 'Failed to delete crop');
    }
    
  } catch (error) {
    console.error('Error deleting crop:', error);
    alert('Error deleting crop: ' + error.message);
  }
}

// Handle reviving a deleted crop and all its books
async function handleReviveCrop(cropId) {
  if (!confirm(`Are you sure you want to revive crop "${cropId}"? This will also restore any deleted books in this crop.`)) {
    return;
  }

  try {
    const response = await fetch(`/api/crops/${encodeURIComponent(cropId)}/revive`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      }
    });

    const result = await response.json();

    if (result.success) {
      await loadCropsData();
      alert(`Crop revived successfully. Restored ${result.books_restored || 0} book(s).`);
    } else {
      throw new Error(result.error || 'Failed to revive crop');
    }

  } catch (error) {
    console.error('Error reviving crop:', error);
    alert('Error reviving crop: ' + error.message);
  }
}

// Refresh crops table without reloading the page
async function refreshCropsTable() {
  try {
    document.getElementById('refreshCropsBtn').disabled = true;
    document.getElementById('refreshCropsBtn').textContent = '⏳ Refreshing...';
    
    await loadCropsData();
    
    document.getElementById('refreshCropsBtn').textContent = '🔄 Refresh';
    document.getElementById('refreshCropsBtn').disabled = false;
  } catch (error) {
    console.error('Error refreshing crops:', error);
    document.getElementById('refreshCropsBtn').textContent = '🔄 Refresh';
    document.getElementById('refreshCropsBtn').disabled = false;
  }
}
