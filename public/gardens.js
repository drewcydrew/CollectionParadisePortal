// Gardens page JavaScript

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

  const mainMenuBtn = document.getElementById('mainMenuBtn');
  if (mainMenuBtn) {
    mainMenuBtn.addEventListener('click', navigateToMainMenu);
  }

  // Set up refresh button
  const refreshBtn = document.getElementById('refreshGardensBtn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', refreshGardensTable);
  }

  // Set up include deleted checkbox
  const includeDeletedCheckbox = document.getElementById('includeDeletedGardensCheckbox');
  if (includeDeletedCheckbox) {
    includeDeletedCheckbox.addEventListener('change', () => {
      loadGardensData();
      window.setTimeout(() => requestNotifyParentFrameHeight(true, 100), 100);
    });
  }

  window.addEventListener('resize', () => requestNotifyParentFrameHeight(true, 25));
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || (data.type !== 'request-frame-resize' && data.type !== 'theme-change' && data.type !== 'section-activated')) {
      return;
    }
    requestNotifyParentFrameHeight(true, 50);
  });

  // Load initial data
  loadGardensData();
  requestNotifyParentFrameHeight(true, 150);
});

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchJsonWithRetry(url, maxRetries = 0, retryDelayMs = 350) {
  let lastStatus = null;
  let lastMessage = 'Request failed';

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetch(url);
      lastStatus = response.status;

      if (response.ok) {
        const payload = await response.json();
        return { ok: true, status: response.status, data: payload };
      }

      let errorBody = null;
      try {
        errorBody = await response.json();
      } catch (_parseError) {
        errorBody = null;
      }

      const serverMessage = errorBody?.message || errorBody?.error || response.statusText;
      lastMessage = `HTTP ${response.status}${serverMessage ? `: ${serverMessage}` : ''}`;
    } catch (error) {
      lastMessage = error.message || 'Network error';
    }

    if (attempt < maxRetries) {
      await delay(retryDelayMs * (attempt + 1));
    }
  }

  return { ok: false, status: lastStatus, message: lastMessage };
}

// Load gardens data from API
async function loadGardensData(highlightGardenId = null) {
  try {
    console.log("Loading gardens data...");
    
    // Check if we should include deleted records
    const includeDeleted = document.getElementById('includeDeletedGardensCheckbox')?.checked || false;
    const params = new URLSearchParams();
    if (includeDeleted) {
      params.set('includeDeleted', 'true');
    }
    // Authenticated admin page requests private + public gardens for management.
    params.set('includePrivate', 'true');
    const queryParam = `?${params.toString()}`;

    // Fetch list and count independently so table rendering survives count failures.
    const [dataResult, countResult] = await Promise.all([
      fetchJsonWithRetry('/api/gardens' + queryParam, 0),
      fetchJsonWithRetry('/api/gardens/count' + queryParam, 1)
    ]);

    if (!dataResult.ok) {
      throw new Error(dataResult.message || 'Failed to load gardens data');
    }

    const data = Array.isArray(dataResult.data) ? dataResult.data : [];
    const countData = countResult.ok ? countResult.data : null;
    
    // Calculate total crops
    const totalCrops = data.reduce((sum, garden) => sum + parseInt(garden.crop_count || 0), 0);

    // Update info text with graceful fallback when count endpoint is unavailable.
    const infoEl = document.getElementById('gardensResultsInfo');
    if (countData && Number.isFinite(Number(countData.total))) {
      infoEl.textContent = `Showing ${data.length} of ${countData.total} total gardens (${totalCrops} crops total)`;
    } else {
      infoEl.textContent = `Showing ${data.length} gardens (total unavailable) (${totalCrops} crops total)`;
      if (!countResult.ok) {
        console.warn('Gardens count endpoint unavailable:', countResult.message || `HTTP ${countResult.status}`);
      }
    }
    
    // Display the data
    displayGardensData(data, highlightGardenId);
    requestNotifyParentFrameHeight(true, 50);
    
  } catch (error) {
    console.error('Error loading gardens data:', error);
    document.getElementById('gardensResultsInfo').textContent = 
      'Error loading gardens data. See console for details.';
  }
}

// Display gardens data in table
function displayGardensData(data, highlightGardenId = null) {
  const resultsTable = document.getElementById('gardensResultsTable');
  const resultsBody = resultsTable.querySelector('tbody');
  
  // Clear existing rows
  resultsBody.innerHTML = '';
  
  // If no data, show a message
  if (!data || data.length === 0) {
    const row = resultsBody.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 11;
    cell.textContent = 'No gardens available';
    cell.style.textAlign = 'center';
    cell.style.padding = '2rem';
    return;
  }
  
  // Populate table rows
  data.forEach(record => {
    const row = resultsTable.querySelector('tbody').insertRow();
    
    // Garden ID (plain text)
    const gardenIdCell = row.insertCell();
    gardenIdCell.textContent = record.garden_id || '';
    gardenIdCell.style.fontFamily = 'monospace';
    gardenIdCell.style.fontSize = '0.9rem';
    
    // Highlight this row if it matches the highlightGardenId
    if (highlightGardenId && record.garden_id === highlightGardenId) {
      row.style.backgroundColor = 'var(--highlight-color, #ffffcc)';
    }
    
    // Name
    const nameCell = row.insertCell();
    nameCell.textContent = record.name || '';
    
    // Crop Count (clickable to drill through to crops)
    const cropCountCell = row.insertCell();
    cropCountCell.style.textAlign = 'center';
    const cropCount = parseInt(record.crop_count) || 0;
    if (cropCount > 0) {
      const cropLink = document.createElement('button');
      cropLink.textContent = cropCount;
      cropLink.style.background = 'none';
      cropLink.style.border = 'none';
      cropLink.style.color = 'var(--accent-primary)';
      cropLink.style.textDecoration = 'underline';
      cropLink.style.cursor = 'pointer';
      cropLink.style.padding = '0';
      cropLink.style.fontWeight = 'bold';
      cropLink.addEventListener('click', () => {
        window.location.href = `/crops.html?garden=${encodeURIComponent(record.garden_id)}`;
      });
      cropCountCell.appendChild(cropLink);
    } else {
      cropCountCell.textContent = '0';
    }

    // Cultivation Count
    const cultivationCountCell = row.insertCell();
    cultivationCountCell.style.textAlign = 'center';
    const cultivationCount = parseInt(record.cultivation_count) || 0;
    if (cultivationCount > 0) {
      const cultivationLink = document.createElement('button');
      cultivationLink.textContent = cultivationCount;
      cultivationLink.style.background = 'none';
      cultivationLink.style.border = 'none';
      cultivationLink.style.color = 'var(--accent-primary)';
      cultivationLink.style.textDecoration = 'underline';
      cultivationLink.style.cursor = 'pointer';
      cultivationLink.style.padding = '0';
      cultivationLink.style.fontWeight = 'bold';
      cultivationLink.addEventListener('click', () => {
        window.location.href = `/cultivations.html?garden=${encodeURIComponent(record.garden_id)}`;
      });
      cultivationCountCell.appendChild(cultivationLink);
    } else {
      cultivationCountCell.textContent = '0';
    }

    // Template Count
    const templateCountCell = row.insertCell();
    templateCountCell.style.textAlign = 'center';
    const templateCount = parseInt(record.template_count) || 0;
    if (templateCount > 0) {
      const templateLink = document.createElement('button');
      templateLink.textContent = templateCount;
      templateLink.style.background = 'none';
      templateLink.style.border = 'none';
      templateLink.style.color = 'var(--accent-primary)';
      templateLink.style.textDecoration = 'underline';
      templateLink.style.cursor = 'pointer';
      templateLink.style.padding = '0';
      templateLink.style.fontWeight = 'bold';
      templateLink.addEventListener('click', () => {
        window.location.href = `/tile-templates.html?garden=${encodeURIComponent(record.garden_id)}`;
      });
      templateCountCell.appendChild(templateLink);
    } else {
      templateCountCell.textContent = '0';
    }

    // Visibility
    const visibilityCell = row.insertCell();
    visibilityCell.style.textAlign = 'center';
    const isPrivate = record.private === true || record.private === 'true';
    const visibilityBadge = document.createElement('span');
    visibilityBadge.className = `status-badge ${isPrivate ? 'privacy-private' : 'privacy-public'}`;
    visibilityBadge.textContent = isPrivate ? 'Private' : 'Public';
    visibilityCell.appendChild(visibilityBadge);

    // Created By
    const createdByCell = row.insertCell();
    createdByCell.textContent = record.created_by_display_name || record.created_by_firebase_id || record.created_by || '';
    createdByCell.style.fontFamily = 'monospace';
    createdByCell.style.fontSize = '0.85rem';

    // Created Date
    const createdCell = row.insertCell();
    if (record.created_date) {
      const date = new Date(record.created_date);
      createdCell.textContent = date.toLocaleDateString('en-AU', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } else {
      createdCell.textContent = '';
    }
    
    // Edited Date
    const editedCell = row.insertCell();
    if (record.edited_date) {
      const date = new Date(record.edited_date);
      editedCell.textContent = date.toLocaleDateString('en-AU', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } else {
      editedCell.textContent = '';
    }
    
    // Deleted
    const deletedCell = row.insertCell();
    deletedCell.style.textAlign = 'center';
    if (record.deleted) {
      deletedCell.textContent = '✓';
      deletedCell.style.color = 'var(--danger-color, #e74c3c)';
      deletedCell.style.fontWeight = 'bold';
      row.style.opacity = '0.6';
    } else {
      deletedCell.textContent = '';
    }
    
    // Actions (Rename, Share, and Delete buttons)
    const actionsCell = row.insertCell();
    actionsCell.style.textAlign = 'center';
    actionsCell.style.display = 'flex';
    actionsCell.style.gap = '0.5rem';
    actionsCell.style.justifyContent = 'center';
    
    const renameBtn = document.createElement('button');
    renameBtn.className = 'action-btn';
    renameBtn.textContent = 'Rename';
    renameBtn.style.padding = '0.25rem 0.5rem';
    renameBtn.style.fontSize = '0.85rem';
    renameBtn.addEventListener('click', () => handleRenameGarden(record.garden_id, record.name));
    actionsCell.appendChild(renameBtn);

    const shareBtn = document.createElement('button');
    shareBtn.className = 'action-btn';
    shareBtn.textContent = 'Share';
    shareBtn.style.padding = '0.25rem 0.5rem';
    shareBtn.style.fontSize = '0.85rem';
    shareBtn.addEventListener('click', () => openShareModal(record.garden_id, record.name));
    actionsCell.appendChild(shareBtn);
    
    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'delete-btn';
    deleteBtn.textContent = 'Delete';
    deleteBtn.addEventListener('click', () => handleDeleteGardenRow(record.garden_id));
    actionsCell.appendChild(deleteBtn);
  });
}

// Handle renaming a garden
async function handleRenameGarden(gardenId, currentName) {
  const newName = prompt(`Enter new name for garden "${currentName}":`, currentName);
  
  if (newName === null || newName.trim() === '') {
    return; // User cancelled or entered empty name
  }
  
  if (newName === currentName) {
    return; // No change
  }
  
  try {
    // Send POST request with only garden_id and new name
    // The endpoint will preserve all other fields
    const response = await fetch('/api/gardens', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        garden_id: gardenId,
        name: newName.trim()
      })
    });
    
    const result = await response.json();
    
    if (result.success) {
      // Reload data
      await loadGardensData();
      
      // Show success message
      alert(`Garden renamed to "${newName.trim()}" successfully!`);
    } else {
      throw new Error(result.error || 'Failed to rename garden');
    }
    
  } catch (error) {
    console.error('Error renaming garden:', error);
    alert('Error renaming garden: ' + error.message);
  }
}

// Handle deleting a garden
async function handleDeleteGardenRow(gardenId) {
  if (!confirm(`Are you sure you want to delete garden "${gardenId}"?`)) {
    return;
  }
  
  try {
    // Send POST request with deleted: true (tombstone deletion)
    const response = await fetch(`/api/gardens`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        garden_id: gardenId,
        deleted: true
      })
    });
    
    const result = await response.json();
    
    if (result.success) {
      // Reload data
      await loadGardensData();
      
      // Show success message
      alert('Garden marked as deleted successfully!');
    } else {
      throw new Error(result.error || 'Failed to delete garden');
    }
    
  } catch (error) {
    console.error('Error deleting garden:', error);
    alert('Error deleting garden: ' + error.message);
  }
}

// ── Share modal ──────────────────────────────────────────────────────────────

let _shareCurrentGardenId = null;

function normalizeIdentity(value) {
  if (value === undefined || value === null) {
    return '';
  }
  return String(value).trim();
}

function buildSharedIdentitySets(shares) {
  const sharedFirebaseIds = new Set();
  const sharedLegacyIds = new Set();

  (Array.isArray(shares) ? shares : []).forEach((share) => {
    const firebaseId = normalizeIdentity(share?.user_firebase_id || share?.firebase_id);
    const legacyId = normalizeIdentity(share?.user_id || share?.id);

    if (firebaseId) {
      sharedFirebaseIds.add(firebaseId);
    }
    if (legacyId) {
      sharedLegacyIds.add(legacyId);
    }
  });

  return { sharedFirebaseIds, sharedLegacyIds };
}

function populateShareUserSelect(users, shares) {
  const { sharedFirebaseIds, sharedLegacyIds } = buildSharedIdentitySets(shares);
  const select = document.getElementById('shareUserSelect');
  select.innerHTML = '<option value="">- Select a user -</option>';

  (Array.isArray(users) ? users : []).forEach((u) => {
    const firebaseId = normalizeIdentity(u?.firebase_id);
    const legacyId = normalizeIdentity(u?.id);

    const alreadyShared =
      (firebaseId && sharedFirebaseIds.has(firebaseId)) ||
      (legacyId && sharedLegacyIds.has(legacyId));

    if (alreadyShared) {
      return;
    }

    const identityForShare = firebaseId || legacyId;
    if (!identityForShare) {
      return;
    }

    const opt = document.createElement('option');
    opt.value = identityForShare;
    opt.textContent = formatSharedUserLabel(u);
    select.appendChild(opt);
  });
}

function formatSharedUserLabel(user) {
  if (!user) {
    return 'Unknown user';
  }

  if (user.display_label && String(user.display_label).trim() !== '') {
    return String(user.display_label).trim();
  }

  if (user.display_name && String(user.display_name).trim() !== '') {
    return String(user.display_name).trim();
  }

  if (user.email && String(user.email).trim() !== '') {
    return String(user.email).trim();
  }

  if (user.user_id && String(user.user_id).trim() !== '') {
    return String(user.user_id).trim();
  }

  if (user.id && String(user.id).trim() !== '') {
    return String(user.id).trim();
  }

  return 'Unknown user';
}

// Open the share modal for a garden
async function openShareModal(gardenId, gardenName) {
  _shareCurrentGardenId = gardenId;

  document.getElementById('shareGardenName').textContent = gardenName || gardenId;
  document.getElementById('shareErrorMsg').style.display = 'none';
  document.getElementById('shareUserSelect').value = '';

  const modal = document.getElementById('shareGardenModal');
  modal.style.display = 'flex';

  // Attach close / add-share handlers (once)
  const closeBtn = document.getElementById('closeShareModalBtn');
  closeBtn.onclick = closeShareModal;
  modal.onclick = (e) => { if (e.target === modal) closeShareModal(); };

  document.getElementById('addShareBtn').onclick = () => handleAddShare(gardenId);

  // Load users and current shares in parallel
  const sharesEl = document.getElementById('currentSharesList');
  sharesEl.innerHTML = '<li id="sharesLoadingMsg" style="color:var(--text-muted,#888);font-size:0.9rem;">Loading…</li>';

  try {
    const [usersRes, sharesRes] = await Promise.all([
      fetch('/api/users'),
      fetch(`/api/user-gardens?garden_id=${encodeURIComponent(gardenId)}`)
    ]);

    if (!usersRes.ok) throw new Error('Failed to load users');
    if (!sharesRes.ok) throw new Error('Failed to load shares');

    const users = await usersRes.json();
    const shares = await sharesRes.json();

    // Populate user dropdown (exclude already-shared users).
    // Send Firebase ID when available; backend supports UUID fallback during transition.
    populateShareUserSelect(users, shares);

    renderCurrentShares(shares, gardenId);
  } catch (err) {
    console.error('Error loading share modal data:', err);
    sharesEl.innerHTML = '<li style="color:var(--danger-color,#e74c3c);font-size:0.9rem;">Error loading data.</li>';
  }
}

// Close the share modal
function closeShareModal() {
  document.getElementById('shareGardenModal').style.display = 'none';
  _shareCurrentGardenId = null;
}

// Render the current shares list inside the modal
function renderCurrentShares(shares, gardenId) {
  const list = document.getElementById('currentSharesList');
  list.innerHTML = '';

  if (!shares || shares.length === 0) {
    const li = document.createElement('li');
    li.style.color = 'var(--text-muted,#888)';
    li.style.fontSize = '0.9rem';
    li.textContent = 'Not shared with anyone yet.';
    list.appendChild(li);
    return;
  }

  shares.forEach(share => {
    const li = document.createElement('li');
    li.style.cssText = 'display:flex;justify-content:space-between;align-items:center;padding:0.3rem 0;border-bottom:1px solid var(--border-primary,#eee);';

    const nameSpan = document.createElement('span');
    nameSpan.style.fontSize = '0.9rem';
    nameSpan.textContent = formatSharedUserLabel(share);

    const removeBtn = document.createElement('button');
    removeBtn.textContent = 'Remove';
    removeBtn.style.cssText = 'padding:0.2rem 0.5rem;font-size:0.8rem;cursor:pointer;background:none;border:1px solid var(--danger-color,#e74c3c);color:var(--danger-color,#e74c3c);border-radius:4px;';
    removeBtn.addEventListener('click', () => handleRemoveShare(share.id, gardenId));

    li.appendChild(nameSpan);
    li.appendChild(removeBtn);
    list.appendChild(li);
  });
}

// Add a share
async function handleAddShare(gardenId) {
  const errorEl = document.getElementById('shareErrorMsg');
  errorEl.style.display = 'none';

  const userId = document.getElementById('shareUserSelect').value;
  if (!userId) {
    errorEl.textContent = 'Please select a user to share with.';
    errorEl.style.display = 'block';
    return;
  }

  try {
    const res = await fetch('/api/user-gardens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ garden_id: gardenId, user_id: userId })
    });
    const result = await res.json();
    if (!result.success) throw new Error(result.error || 'Failed to share garden');

    // Reload shares and users so dropdown reflects change
    await _reloadShareModalData(gardenId);
  } catch (err) {
    console.error('Error sharing garden:', err);
    errorEl.textContent = 'Error sharing garden: ' + err.message;
    errorEl.style.display = 'block';
  }
}

// Remove a share
async function handleRemoveShare(shareId, gardenId) {
  const errorEl = document.getElementById('shareErrorMsg');
  errorEl.style.display = 'none';

  try {
    const res = await fetch(`/api/user-gardens/${shareId}`, { method: 'DELETE' });
    const result = await res.json();
    if (!result.success) throw new Error(result.error || 'Failed to remove share');

    await _reloadShareModalData(gardenId);
  } catch (err) {
    console.error('Error removing share:', err);
    errorEl.textContent = 'Error removing share: ' + err.message;
    errorEl.style.display = 'block';
  }
}

// Reload users + shares inside the modal after an add/remove action
async function _reloadShareModalData(gardenId) {
  const [usersRes, sharesRes] = await Promise.all([
    fetch('/api/users'),
    fetch(`/api/user-gardens?garden_id=${encodeURIComponent(gardenId)}`)
  ]);

  const users = await usersRes.json();
  const shares = await sharesRes.json();

  populateShareUserSelect(users, shares);

  renderCurrentShares(shares, gardenId);
}

// Refresh gardens table without reloading the page
async function refreshGardensTable() {
  try {
    document.getElementById('refreshGardensBtn').disabled = true;
    document.getElementById('refreshGardensBtn').textContent = '⏳ Refreshing...';
    
    await loadGardensData();
    
    document.getElementById('refreshGardensBtn').textContent = '🔄 Refresh';
    document.getElementById('refreshGardensBtn').disabled = false;
  } catch (error) {
    console.error('Error refreshing gardens:', error);
    document.getElementById('refreshGardensBtn').textContent = '🔄 Refresh';
    document.getElementById('refreshGardensBtn').disabled = false;
  }
}
