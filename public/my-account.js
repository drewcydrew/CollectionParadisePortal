const THEME_STORAGE_KEY = 'collection-paradise-theme';

function isEmbedded() {
  try {
    return window.self !== window.top && new URLSearchParams(window.location.search).get('embed') === '1';
  } catch (_error) {
    return false;
  }
}

function applyThemePreference(theme) {
  const normalizedTheme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', normalizedTheme);

  const themeToggleBtn = document.getElementById('themeToggleBtn');
  if (!themeToggleBtn) {
    return;
  }

  const icon = themeToggleBtn.querySelector('.theme-toggle-icon');
  const label = themeToggleBtn.querySelector('.theme-toggle-label');
  const isDark = normalizedTheme === 'dark';

  themeToggleBtn.setAttribute('aria-pressed', String(isDark));
  themeToggleBtn.setAttribute('aria-label', isDark ? 'Switch to light mode' : 'Switch to dark mode');

  if (icon) {
    icon.textContent = isDark ? '☀️' : '🌙';
  }

  if (label) {
    label.textContent = isDark ? 'Light' : 'Dark';
  }
}

function syncThemePreference() {
  try {
    const storedTheme = localStorage.getItem(THEME_STORAGE_KEY);
    if (storedTheme === 'light' || storedTheme === 'dark') {
      applyThemePreference(storedTheme);
      return;
    }
  } catch (_error) {
    // Ignore storage access errors and fall back to system preference.
  }

  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyThemePreference(prefersDark ? 'dark' : 'light');
}

function navigateToMainMenu() {
  if (isEmbedded()) {
    window.parent.postMessage({
      type: 'embedded-tab-navigation',
      interfaceName: 'lms',
      tabId: 'libraryDataBtn'
    }, '*');
    return;
  }

  window.location.href = '/';
}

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

function formatDate(value) {
  if (!value) {
    return '';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  return date.toLocaleString('en-AU', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

async function fetchJson(url) {
  const response = await fetch(url);
  let payload = null;
  try {
    payload = await response.json();
  } catch (_error) {
    payload = null;
  }

  return {
    ok: response.ok,
    status: response.status,
    payload
  };
}

function extractArrayPayload(result) {
  if (!result || !result.payload) {
    return [];
  }
  if (Array.isArray(result.payload)) {
    return result.payload;
  }
  if (Array.isArray(result.payload.data)) {
    return result.payload.data;
  }
  return [];
}

function createLinkButton(text, onClick, ariaLabel) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'my-account-link-btn';
  button.textContent = text;
  if (ariaLabel) {
    button.setAttribute('aria-label', ariaLabel);
  }
  button.addEventListener('click', onClick);
  return button;
}

function navigateToGardenCrops(gardenId) {
  if (!gardenId) {
    return;
  }
  const source = 'myaccount';
  const embedSuffix = isEmbedded() ? '&embed=1' : '';
  window.location.href = `/crops.html?garden=${encodeURIComponent(gardenId)}&source=${encodeURIComponent(source)}${embedSuffix}`;
}

function navigateToCropBooks(gardenId, cropId) {
  if (!gardenId || !cropId) {
    return;
  }
  const source = 'myaccount';
  const embedSuffix = isEmbedded() ? '&embed=1' : '';
  window.location.href = `/cropdata.html?garden=${encodeURIComponent(gardenId)}&crop=${encodeURIComponent(cropId)}&source=${encodeURIComponent(source)}${embedSuffix}`;
}

function buildCropAppUrl(gardenId, cropId) {
  if (!gardenId || !cropId) {
    return null;
  }
  return `https://collectionparadise.com.au/share/${encodeURIComponent(gardenId)}/${encodeURIComponent(cropId)}`;
}

let currentProfileData = null;
let isEditingDisplayName = false;
let includeDeletedGardens = false;
let includeDeletedCrops = false;
let currentGardenRows = [];
let currentCropRows = [];
let currentSharedGardenRows = [];
let currentShareGardenId = null;
let lastReportedFrameHeight = 0;
let frameResizeTimer = null;

function requestParentFrameHeight() {
  window.clearTimeout(frameResizeTimer);
  frameResizeTimer = window.setTimeout(notifyParentFrameHeight, 50);
}

function notifyParentFrameHeight() {
  if (!isEmbedded()) return;
  const main = document.querySelector('main');
  if (!main) return;
  const bounds = main.getBoundingClientRect();
  const height = bounds.top + window.scrollY + Math.max(bounds.height, main.scrollHeight);

  if (!height) return;

  const nextHeight = Math.ceil(height + 24);
  if (Math.abs(nextHeight - lastReportedFrameHeight) < 10) return;

  lastReportedFrameHeight = nextHeight;
  window.parent.postMessage({
    type: 'resize-embedded-frame',
    frameId: 'myAccountFrame',
    height: nextHeight,
  }, window.location.origin);
}

function setDisplayNameEditMode(editing) {
  isEditingDisplayName = editing;
  const inputEl = document.getElementById('myAccountDisplayNameInput');
  const editBtn = document.getElementById('editDisplayNameBtn');
  const saveBtn = document.getElementById('saveDisplayNameBtn');
  const cancelBtn = document.getElementById('cancelDisplayNameBtn');

  if (!inputEl || !editBtn || !saveBtn || !cancelBtn) {
    return;
  }

  inputEl.style.display = editing ? 'inline-block' : 'none';
  editBtn.style.display = editing ? 'none' : 'inline-block';
  saveBtn.style.display = editing ? 'inline-block' : 'none';
  cancelBtn.style.display = editing ? 'inline-block' : 'none';

  if (editing) {
    inputEl.focus();
    inputEl.select();
  }
}

function setDisplayNameBusy(isBusy) {
  const editBtn = document.getElementById('editDisplayNameBtn');
  const saveBtn = document.getElementById('saveDisplayNameBtn');
  const cancelBtn = document.getElementById('cancelDisplayNameBtn');
  const inputEl = document.getElementById('myAccountDisplayNameInput');

  [editBtn, saveBtn, cancelBtn, inputEl].forEach((el) => {
    if (el) {
      el.disabled = isBusy;
    }
  });
}

function setDisplayNameStatus(message, isError) {
  const statusEl = document.getElementById('myAccountDisplayNameEditStatus');
  if (!statusEl) {
    return;
  }
  statusEl.textContent = message || '';
  statusEl.style.color = isError ? 'var(--danger-color, #e74c3c)' : 'var(--text-secondary, #666)';
}

function normalizeIdentity(value) {
  if (value === undefined || value === null) {
    return '';
  }
  return String(value).trim();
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
  if (!select) {
    return;
  }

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

function renderCurrentShares(shares, gardenId) {
  const list = document.getElementById('currentSharesList');
  if (!list) {
    return;
  }

  list.innerHTML = '';
  if (!Array.isArray(shares) || shares.length === 0) {
    const li = document.createElement('li');
    li.style.color = 'var(--text-muted,#888)';
    li.style.fontSize = '0.9rem';
    li.textContent = 'Not shared with anyone yet.';
    list.appendChild(li);
    return;
  }

  shares.forEach((share) => {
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

async function reloadShareModalData(gardenId) {
  const [usersRes, sharesRes] = await Promise.all([
    fetch('/api/users'),
    fetch(`/api/user-gardens?garden_id=${encodeURIComponent(gardenId)}`)
  ]);

  if (usersRes.status === 401 || sharesRes.status === 401) {
    window.location.href = '/login.html';
    return;
  }

  if (!usersRes.ok) {
    throw new Error(`Failed to load users (HTTP ${usersRes.status})`);
  }
  if (!sharesRes.ok) {
    throw new Error(`Failed to load current shares (HTTP ${sharesRes.status})`);
  }

  const users = await usersRes.json();
  const shares = await sharesRes.json();

  populateShareUserSelect(users, shares);
  renderCurrentShares(shares, gardenId);
}

function closeShareModal() {
  const modal = document.getElementById('shareGardenModal');
  if (modal) {
    modal.style.display = 'none';
  }
  currentShareGardenId = null;
}

async function openShareModal(gardenId, gardenName) {
  currentShareGardenId = gardenId;

  const modal = document.getElementById('shareGardenModal');
  const titleEl = document.getElementById('shareGardenName');
  const errorEl = document.getElementById('shareErrorMsg');
  const sharesEl = document.getElementById('currentSharesList');
  const select = document.getElementById('shareUserSelect');
  const addBtn = document.getElementById('addShareBtn');

  if (!modal || !titleEl || !errorEl || !sharesEl || !select || !addBtn) {
    return;
  }

  titleEl.textContent = gardenName || gardenId;
  errorEl.style.display = 'none';
  select.value = '';
  sharesEl.innerHTML = '<li id="sharesLoadingMsg" style="color:var(--text-muted,#888);font-size:0.9rem;">Loading...</li>';
  modal.style.display = 'flex';

  addBtn.onclick = () => handleAddShare(gardenId);

  try {
    await reloadShareModalData(gardenId);
  } catch (error) {
    console.error('Error loading share modal data:', error);
    sharesEl.innerHTML = '<li style="color:var(--danger-color,#e74c3c);font-size:0.9rem;">Error loading data.</li>';
  }
}

async function handleAddShare(gardenId) {
  const errorEl = document.getElementById('shareErrorMsg');
  const select = document.getElementById('shareUserSelect');
  if (!errorEl || !select) {
    return;
  }

  errorEl.style.display = 'none';
  const userId = select.value;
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

    if (res.status === 401) {
      window.location.href = '/login.html';
      return;
    }

    if (!res.ok || !result.success) {
      throw new Error(result.error || `HTTP ${res.status}`);
    }

    await reloadShareModalData(gardenId);
  } catch (error) {
    console.error('Error sharing garden:', error);
    errorEl.textContent = 'Error sharing garden: ' + error.message;
    errorEl.style.display = 'block';
  }
}

async function handleRemoveShare(shareId, gardenId) {
  const errorEl = document.getElementById('shareErrorMsg');
  if (!errorEl) {
    return;
  }

  errorEl.style.display = 'none';

  try {
    const res = await fetch(`/api/user-gardens/${shareId}`, {
      method: 'DELETE'
    });
    const result = await res.json();

    if (res.status === 401) {
      window.location.href = '/login.html';
      return;
    }

    if (!res.ok || !result.success) {
      throw new Error(result.error || `HTTP ${res.status}`);
    }

    await reloadShareModalData(gardenId);
  } catch (error) {
    console.error('Error removing share:', error);
    errorEl.textContent = 'Error removing share: ' + error.message;
    errorEl.style.display = 'block';
  }
}

async function handleRenameGarden(gardenId, currentName) {
  const newName = prompt(`Enter new name for garden "${currentName}":`, currentName);

  if (newName === null || newName.trim() === '') {
    return;
  }

  if (newName.trim() === currentName) {
    return;
  }

  try {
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
    if (response.status === 401) {
      window.location.href = '/login.html';
      return;
    }

    if (!response.ok || !result.success) {
      throw new Error(result.error || result.message || `HTTP ${response.status}`);
    }

    await loadMyAccountData();
    alert('Garden renamed successfully!');
  } catch (error) {
    console.error('Error renaming garden:', error);
    alert('Error renaming garden: ' + error.message);
  }
}

async function handleDeleteGarden(gardenId) {
  if (!confirm(`Are you sure you want to delete garden "${gardenId}"?`)) {
    return;
  }

  try {
    const response = await fetch('/api/gardens', {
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
    if (response.status === 401) {
      window.location.href = '/login.html';
      return;
    }

    if (!response.ok || !result.success) {
      throw new Error(result.error || result.message || `HTTP ${response.status}`);
    }

    await loadMyAccountData();
    alert('Garden deleted successfully!');
  } catch (error) {
    console.error('Error deleting garden:', error);
    alert('Error deleting garden: ' + error.message);
  }
}

async function handleRestoreGarden(gardenId) {
  if (!confirm(`Restore garden "${gardenId}"?`)) {
    return;
  }

  try {
    const response = await fetch('/api/gardens', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        garden_id: gardenId,
        deleted: false
      })
    });

    const result = await response.json();
    if (response.status === 401) {
      window.location.href = '/login.html';
      return;
    }

    if (!response.ok || !result.success) {
      throw new Error(result.error || result.message || `HTTP ${response.status}`);
    }

    await loadMyAccountData();
    alert('Garden restored successfully!');
  } catch (error) {
    console.error('Error restoring garden:', error);
    alert('Error restoring garden: ' + error.message);
  }
}

async function handleRenameCrop(cropId, currentName) {
  const newName = prompt(`Enter new name for crop "${currentName}":`, currentName);

  if (newName === null || newName.trim() === '') {
    return;
  }

  if (newName.trim() === currentName) {
    return;
  }

  try {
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
    if (response.status === 401) {
      window.location.href = '/login.html';
      return;
    }

    if (!response.ok || !result.success) {
      throw new Error(result.error || result.message || `HTTP ${response.status}`);
    }

    await loadMyAccountData();
    alert('Crop renamed successfully!');
  } catch (error) {
    console.error('Error renaming crop:', error);
    alert('Error renaming crop: ' + error.message);
  }
}

async function handleDeleteCrop(cropId) {
  if (!confirm(`Are you sure you want to delete crop "${cropId}"?`)) {
    return;
  }

  try {
    const response = await fetch(`/api/crops/${encodeURIComponent(cropId)}`, {
      method: 'DELETE'
    });

    const result = await response.json();
    if (response.status === 401) {
      window.location.href = '/login.html';
      return;
    }

    if (!response.ok || !result.success) {
      throw new Error(result.error || result.message || `HTTP ${response.status}`);
    }

    await loadMyAccountData();
    alert('Crop deleted successfully!');
  } catch (error) {
    console.error('Error deleting crop:', error);
    alert('Error deleting crop: ' + error.message);
  }
}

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
    if (response.status === 401) {
      window.location.href = '/login.html';
      return;
    }

    if (!response.ok || !result.success) {
      throw new Error(result.error || result.message || `HTTP ${response.status}`);
    }

    await loadMyAccountData();
    alert(`Crop revived successfully. Restored ${result.books_restored || 0} book(s).`);
  } catch (error) {
    console.error('Error reviving crop:', error);
    alert('Error reviving crop: ' + error.message);
  }
}

function renderProfile(result) {
  const displayNameEl = document.getElementById('myAccountDisplayName');
  const emailEl = document.getElementById('myAccountEmail');

  const profile = result?.payload?.data || null;
  const fallbackData = !result?.ok ? (result?.payload?.data || null) : null;
  const source = profile || fallbackData;
  currentProfileData = source;

  const inputEl = document.getElementById('myAccountDisplayNameInput');
  if (inputEl && !isEditingDisplayName) {
    inputEl.value = source?.display_name || '';
  }

  displayNameEl.textContent = source?.display_name || source?.display_label || 'Not set';
  emailEl.textContent = source?.email || 'Not set';
}

async function saveDisplayName() {
  const inputEl = document.getElementById('myAccountDisplayNameInput');
  if (!inputEl) {
    return;
  }

  const requestedDisplayName = inputEl.value;
  setDisplayNameBusy(true);
  setDisplayNameStatus('Saving...', false);

  try {
    const response = await fetch('/api/users/me', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ display_name: requestedDisplayName })
    });

    let payload = null;
    try {
      payload = await response.json();
    } catch (_error) {
      payload = null;
    }

    if (response.status === 401) {
      window.location.href = '/login.html';
      return;
    }

    if (!response.ok || !payload?.success) {
      throw new Error(payload?.error || payload?.message || `HTTP ${response.status}`);
    }

    currentProfileData = payload.data || currentProfileData;
    renderProfile({ ok: true, payload: { data: currentProfileData } });
    setDisplayNameEditMode(false);
    setDisplayNameStatus('Display name updated.', false);
  } catch (error) {
    console.error('Error updating display name:', error);
    setDisplayNameStatus(`Error: ${error.message}`, true);
  } finally {
    setDisplayNameBusy(false);
  }
}

function startDisplayNameEdit() {
  const inputEl = document.getElementById('myAccountDisplayNameInput');
  if (!inputEl) {
    return;
  }

  inputEl.value = currentProfileData?.display_name || '';
  setDisplayNameStatus('', false);
  setDisplayNameEditMode(true);
}

function cancelDisplayNameEdit() {
  const inputEl = document.getElementById('myAccountDisplayNameInput');
  if (inputEl) {
    inputEl.value = currentProfileData?.display_name || '';
  }
  setDisplayNameStatus('', false);
  setDisplayNameEditMode(false);
}

function renderGardensTable(gardens) {
  const infoEl = document.getElementById('myGardensInfo');
  const body = document.querySelector('#myGardensTable tbody');
  body.innerHTML = '';
  currentGardenRows = Array.isArray(gardens) ? gardens : [];

  infoEl.textContent = `Found ${gardens.length} garden(s).`;

  if (gardens.length === 0) {
    const row = body.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 7;
    cell.style.textAlign = 'center';
    cell.style.padding = '1rem';
    cell.textContent = 'No gardens created by this account.';
    return;
  }

  gardens.forEach((garden) => {
    const row = body.insertRow();
    if (garden.deleted) {
      row.classList.add('my-account-row-deleted');
    }

    const nameCell = row.insertCell();
    nameCell.textContent = garden.name || '';

    const visibilityCell = row.insertCell();
    visibilityCell.style.textAlign = 'center';
    const isPrivate = garden.private === true || garden.private === 'true';
    const visibilityBadge = document.createElement('span');
    visibilityBadge.className = `status-badge ${isPrivate ? 'privacy-private' : 'privacy-public'}`;
    visibilityBadge.textContent = isPrivate ? 'Private' : 'Public';
    visibilityCell.appendChild(visibilityBadge);

    const cropsCell = row.insertCell();
    cropsCell.style.textAlign = 'center';
    const cropCount = Number.parseInt(garden.crop_count, 10) || 0;
    if (cropCount > 0) {
      const cropLink = createLinkButton(
        String(cropCount),
        () => navigateToGardenCrops(garden.garden_id),
        `Open crops for ${garden.name || garden.garden_id}`
      );
      cropsCell.appendChild(cropLink);
    } else {
      cropsCell.textContent = '0';
    }

    row.insertCell().textContent = formatDate(garden.created_date);
    row.insertCell().textContent = formatDate(garden.edited_date);
    row.insertCell().textContent = garden.deleted ? 'Yes' : 'No';

    const actionsCell = row.insertCell();
    actionsCell.style.textAlign = 'center';
    actionsCell.style.display = 'flex';
    actionsCell.style.gap = '0.35rem';
    actionsCell.style.justifyContent = 'center';
    actionsCell.style.flexWrap = 'wrap';

    if (garden.deleted) {
      const restoreBtn = document.createElement('button');
      restoreBtn.className = 'action-btn';
      restoreBtn.textContent = 'Restore';
      restoreBtn.style.padding = '0.25rem 0.5rem';
      restoreBtn.style.fontSize = '0.85rem';
      restoreBtn.addEventListener('click', () => handleRestoreGarden(garden.garden_id));
      actionsCell.appendChild(restoreBtn);
    } else {
      const renameBtn = document.createElement('button');
      renameBtn.className = 'action-btn';
      renameBtn.textContent = 'Rename';
      renameBtn.style.padding = '0.25rem 0.5rem';
      renameBtn.style.fontSize = '0.85rem';
      renameBtn.addEventListener('click', () => handleRenameGarden(garden.garden_id, garden.name));
      actionsCell.appendChild(renameBtn);

      const shareBtn = document.createElement('button');
      shareBtn.className = 'action-btn';
      shareBtn.textContent = 'Share';
      shareBtn.style.padding = '0.25rem 0.5rem';
      shareBtn.style.fontSize = '0.85rem';
      shareBtn.addEventListener('click', () => openShareModal(garden.garden_id, garden.name));
      actionsCell.appendChild(shareBtn);

      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'delete-btn';
      deleteBtn.textContent = 'Delete';
      deleteBtn.addEventListener('click', () => handleDeleteGarden(garden.garden_id));
      actionsCell.appendChild(deleteBtn);
    }
  });
}

function renderCropsTable(crops) {
  const infoEl = document.getElementById('myCropsInfo');
  const body = document.querySelector('#myCropsTable tbody');
  body.innerHTML = '';
  currentCropRows = Array.isArray(crops) ? crops : [];

  infoEl.textContent = `Found ${crops.length} crop(s).`;

  if (crops.length === 0) {
    const row = body.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 8;
    cell.style.textAlign = 'center';
    cell.style.padding = '1rem';
    cell.textContent = 'No crops created by this account.';
    return;
  }

  crops.forEach((crop) => {
    const row = body.insertRow();
    if (crop.deleted) {
      row.classList.add('my-account-row-deleted');
    }

    const nameCell = row.insertCell();
    if (crop.crop_id && crop.garden_id) {
      const cropLink = createLinkButton(
        crop.name || crop.crop_id,
        () => navigateToCropBooks(crop.garden_id, crop.crop_id),
        `Open books for crop ${crop.name || crop.crop_id}`
      );
      nameCell.appendChild(cropLink);
    } else {
      nameCell.textContent = crop.name || crop.crop_id || '';
    }

    row.insertCell().textContent = crop.type || '';

    const booksCell = row.insertCell();
    booksCell.style.textAlign = 'center';
    booksCell.textContent = String(crop.book_count || 0);

    const imageCell = row.insertCell();
    imageCell.style.textAlign = 'center';
    if (crop.image_url) {
      const img = document.createElement('img');
      img.src = crop.image_url;
      img.className = 'thumbnail-img';
      img.alt = crop.name || 'Crop image';
      img.loading = 'lazy';
      img.addEventListener('click', () => window.open(crop.image_url, '_blank'));
      imageCell.appendChild(img);
    } else {
      imageCell.textContent = 'No image';
      imageCell.classList.add('my-account-muted-cell');
    }

    row.insertCell().textContent = formatDate(crop.created_date);
    row.insertCell().textContent = formatDate(crop.edited_date);
    row.insertCell().textContent = crop.deleted ? 'Yes' : 'No';

    const actionsCell = row.insertCell();
    actionsCell.style.textAlign = 'center';
    actionsCell.style.display = 'flex';
    actionsCell.style.gap = '0.35rem';
    actionsCell.style.justifyContent = 'center';
    actionsCell.style.flexWrap = 'wrap';

    const appUrl = buildCropAppUrl(crop.garden_id, crop.crop_id);
    if (appUrl) {
      const openInAppBtn = document.createElement('button');
      openInAppBtn.className = 'action-btn open-in-app-btn';
      openInAppBtn.textContent = 'Open in App';
      openInAppBtn.style.padding = '0.25rem 0.5rem';
      openInAppBtn.style.fontSize = '0.85rem';
      openInAppBtn.addEventListener('click', () => {
        window.open(appUrl, '_blank', 'noopener,noreferrer');
      });
      actionsCell.appendChild(openInAppBtn);
    }

    if (crop.deleted) {
      const reviveBtn = document.createElement('button');
      reviveBtn.className = 'action-btn';
      reviveBtn.textContent = 'Revive';
      reviveBtn.style.padding = '0.25rem 0.5rem';
      reviveBtn.style.fontSize = '0.85rem';
      reviveBtn.addEventListener('click', () => handleReviveCrop(crop.crop_id));
      actionsCell.appendChild(reviveBtn);
    } else {
      const renameBtn = document.createElement('button');
      renameBtn.className = 'action-btn';
      renameBtn.textContent = 'Rename';
      renameBtn.style.padding = '0.25rem 0.5rem';
      renameBtn.style.fontSize = '0.85rem';
      renameBtn.addEventListener('click', () => handleRenameCrop(crop.crop_id, crop.name));
      actionsCell.appendChild(renameBtn);

      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'delete-btn';
      deleteBtn.textContent = 'Delete';
      deleteBtn.addEventListener('click', () => handleDeleteCrop(crop.crop_id));
      actionsCell.appendChild(deleteBtn);
    }
  });
}

function renderSharedGardensTable(gardens) {
  const infoEl = document.getElementById('mySharedGardensInfo');
  const body = document.querySelector('#mySharedGardensTable tbody');
  if (!infoEl || !body) {
    return;
  }

  body.innerHTML = '';
  currentSharedGardenRows = Array.isArray(gardens) ? gardens : [];

  infoEl.textContent = `Found ${gardens.length} shared garden(s).`;

  if (gardens.length === 0) {
    const row = body.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 8;
    cell.style.textAlign = 'center';
    cell.style.padding = '1rem';
    cell.textContent = 'No gardens are currently shared with this account.';
    return;
  }

  gardens.forEach((garden) => {
    const row = body.insertRow();
    row.insertCell().textContent = garden.garden_id || '';
    row.insertCell().textContent = garden.name || '';

    const createdByValue =
      (garden.created_by_display_name && String(garden.created_by_display_name).trim())
      || (garden.created_by_firebase_id && String(garden.created_by_firebase_id).trim())
      || (garden.created_by && String(garden.created_by).trim())
      || 'Unknown';
    row.insertCell().textContent = createdByValue;

    row.insertCell().textContent = (garden.private === true || garden.private === 'true') ? 'Private' : 'Public';
    row.insertCell().textContent = String(garden.crop_count || 0);
    row.insertCell().textContent = formatDate(garden.created_date);
    row.insertCell().textContent = formatDate(garden.edited_date);
    row.insertCell().textContent = garden.deleted ? 'Yes' : 'No';
  });
}

async function loadMyAccountData() {
  const statusEl = document.getElementById('myAccountStatus');
  statusEl.textContent = 'Loading...';

  try {
    const gardensParams = includeDeletedGardens ? '?includeDeleted=true' : '';
    const cropsParams = includeDeletedCrops ? '?includeDeleted=true' : '';

    const [profileResult, myGardensResult, myCropsResult, sharedGardensResult] = await Promise.all([
      fetchJson('/api/users/me'),
      fetchJson(`/api/gardens/my-gardens${gardensParams}`),
      fetchJson(`/api/crops/my-crops${cropsParams}`),
      fetchJson('/api/gardens/shared-with-me')
    ]);

    if (profileResult.status === 401 || myGardensResult.status === 401 || myCropsResult.status === 401 || sharedGardensResult.status === 401) {
      statusEl.textContent = 'Session expired. Redirecting to login...';
      window.location.href = '/login.html';
      return;
    }

    if (!profileResult.ok && !profileResult.payload?.data) {
      throw new Error(profileResult.payload?.error || 'Failed to load user profile');
    }

    if (!myGardensResult.ok) {
      throw new Error(myGardensResult.payload?.error || 'Failed to load gardens');
    }

    if (!myCropsResult.ok) {
      throw new Error(myCropsResult.payload?.error || 'Failed to load crops');
    }

    if (!sharedGardensResult.ok) {
      throw new Error(sharedGardensResult.payload?.error || 'Failed to load shared gardens');
    }

    renderProfile(profileResult);
    renderGardensTable(extractArrayPayload(myGardensResult));
    renderCropsTable(extractArrayPayload(myCropsResult));
    renderSharedGardensTable(extractArrayPayload(sharedGardensResult));

    statusEl.textContent = 'Updated just now.';
  } catch (error) {
    console.error('Error loading my account data:', error);
    statusEl.textContent = `Error: ${error.message}`;
    document.getElementById('myGardensInfo').textContent = 'Error loading gardens.';
    document.getElementById('myCropsInfo').textContent = 'Error loading crops.';
    const sharedInfoEl = document.getElementById('mySharedGardensInfo');
    if (sharedInfoEl) {
      sharedInfoEl.textContent = 'Error loading shared gardens.';
    }
  }
}

document.addEventListener('DOMContentLoaded', function() {
  syncThemePreference();
  window.addEventListener('storage', (event) => {
    if (event.key === THEME_STORAGE_KEY) {
      syncThemePreference();
    }
  });

  if (typeof ResizeObserver !== 'undefined') {
    const frameResizeObserver = new ResizeObserver(() => {
      requestParentFrameHeight();
    });
    const main = document.querySelector('main');
    if (main) frameResizeObserver.observe(main);
  }

  window.addEventListener('message', (event) => {
    if (event.source === window.parent && event.origin === window.location.origin &&
        event.data?.type === 'request-frame-resize') {
      requestParentFrameHeight();
    }
  });
  window.addEventListener('resize', requestParentFrameHeight);

  const themeToggleBtn = document.getElementById('themeToggleBtn');
  if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', function() {
      const currentTheme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      const nextTheme = currentTheme === 'dark' ? 'light' : 'dark';

      try {
        localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
      } catch (_error) {
        console.warn('Unable to save theme preference:', _error);
      }

      applyThemePreference(nextTheme);
    });
  }

  const logoutBtn = document.getElementById('logoutBtn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', handleLogout);
  }

  const mainMenuBtn = document.getElementById('mainMenuBtn');
  if (mainMenuBtn) {
    mainMenuBtn.addEventListener('click', navigateToMainMenu);
  }

  const refreshBtn = document.getElementById('refreshMyAccountBtn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', loadMyAccountData);
  }

  const includeDeletedGardensCheckbox = document.getElementById('myAccountIncludeDeletedGardensCheckbox');
  if (includeDeletedGardensCheckbox) {
    includeDeletedGardensCheckbox.addEventListener('change', () => {
      includeDeletedGardens = includeDeletedGardensCheckbox.checked;
      loadMyAccountData();
    });
  }

  const includeDeletedCropsCheckbox = document.getElementById('myAccountIncludeDeletedCropsCheckbox');
  if (includeDeletedCropsCheckbox) {
    includeDeletedCropsCheckbox.addEventListener('change', () => {
      includeDeletedCrops = includeDeletedCropsCheckbox.checked;
      loadMyAccountData();
    });
  }

  const editDisplayNameBtn = document.getElementById('editDisplayNameBtn');
  if (editDisplayNameBtn) {
    editDisplayNameBtn.addEventListener('click', startDisplayNameEdit);
  }

  const saveDisplayNameBtn = document.getElementById('saveDisplayNameBtn');
  if (saveDisplayNameBtn) {
    saveDisplayNameBtn.addEventListener('click', saveDisplayName);
  }

  const cancelDisplayNameBtn = document.getElementById('cancelDisplayNameBtn');
  if (cancelDisplayNameBtn) {
    cancelDisplayNameBtn.addEventListener('click', cancelDisplayNameEdit);
  }

  const displayNameInput = document.getElementById('myAccountDisplayNameInput');
  if (displayNameInput) {
    displayNameInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        saveDisplayName();
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelDisplayNameEdit();
      }
    });
  }

  const closeShareModalBtn = document.getElementById('closeShareModalBtn');
  if (closeShareModalBtn) {
    closeShareModalBtn.addEventListener('click', closeShareModal);
  }

  const shareGardenModal = document.getElementById('shareGardenModal');
  if (shareGardenModal) {
    shareGardenModal.addEventListener('click', (event) => {
      if (event.target === shareGardenModal) {
        closeShareModal();
      }
    });
  }

  window.setTimeout(notifyParentFrameHeight, 100);
  loadMyAccountData();
});
