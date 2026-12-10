const PAGE_SIZE = 50;
const pageTokens = [null];
let currentPageIndex = 0;
let nextPageToken = null;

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

function formatRole(role) {
  if (role === 'admin') {
    return 'Admin';
  }
  if (role === 'standard') {
    return 'Standard';
  }
  return '-';
}

function notifyParentFrameHeight() {
  if (window === window.parent) {
    return;
  }

  const main = document.querySelector('main');
  const height = main ? Math.ceil(main.getBoundingClientRect().bottom + 24) : 0;
  if (!height) {
    return;
  }

  window.parent.postMessage({
    type: 'resize-embedded-frame',
    frameId: 'firebaseUsersFrame',
    height
  }, '*');
}

function setStatus(message, isError = false) {
  const status = document.getElementById('firebaseUsersStatus');
  if (!status) {
    return;
  }
  status.textContent = message;
  status.style.color = isError ? 'var(--danger-color, #e74c3c)' : 'var(--text-secondary)';
}

function setLoading(isLoading) {
  document.getElementById('firebaseUsersRefreshBtn').disabled = isLoading;
  document.getElementById('firebaseUsersPreviousBtn').disabled = isLoading || currentPageIndex === 0;
  document.getElementById('firebaseUsersNextBtn').disabled = isLoading || !nextPageToken;
}

function renderUsers(users) {
  const body = document.getElementById('firebaseUsersBody');
  body.innerHTML = '';

  if (!users.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 5;
    cell.textContent = 'No users have access to this tenancy.';
    row.appendChild(cell);
    body.appendChild(row);
    return;
  }

  users.forEach((user) => {
    const row = document.createElement('tr');
    const cells = [
      user.displayName,
      user.email,
      formatDate(user.createdAt),
      formatDate(user.updatedAt),
      formatRole(user.role)
    ];

    cells.forEach((value) => {
      const cell = document.createElement('td');
      cell.textContent = value === null || value === undefined ? '' : String(value);
      row.appendChild(cell);
    });

    body.appendChild(row);
  });
}

function updatePagination() {
  document.getElementById('firebaseUsersPageInfo').textContent = `Page ${currentPageIndex + 1}`;
  setLoading(false);
}

async function loadUsers() {
  setLoading(true);
  setStatus('Loading users...');

  try {
    const query = new URLSearchParams({
      pageSize: String(PAGE_SIZE)
    });
    const pageToken = pageTokens[currentPageIndex];
    if (pageToken) {
      query.set('nextPageToken', pageToken);
    }

    const response = await fetch(`/api/firebase-users?${query.toString()}`);
    const payload = await response.json();

    if (response.status === 401) {
      window.location.href = '/login.html';
      return;
    }
    if (response.status === 403) {
      renderUsers([]);
      setStatus('Administrator access is required.', true);
      return;
    }
    if (!response.ok || !Array.isArray(payload.users)) {
      throw new Error(payload.error || 'Failed to load Firebase users.');
    }

    nextPageToken = payload.nextPageToken || null;
    renderUsers(payload.users);
    setStatus(`${payload.users.length} user${payload.users.length === 1 ? '' : 's'} loaded.`);
  } catch (error) {
    console.error('Failed to load Firebase users:', error);
    renderUsers([]);
    setStatus(error.message || 'Failed to load Firebase users.', true);
  } finally {
    updatePagination();
    notifyParentFrameHeight();
  }
}

async function verifyAdminAccess() {
  try {
    const response = await fetch('/api/auth-status');
    if (!response.ok) {
      throw new Error(`/api/auth-status responded ${response.status} ${response.statusText}`);
    }

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw new Error(`/api/auth-status returned non-JSON content-type "${contentType}"`);
    }

    const session = await response.json();
    if (!session.authenticated) {
      window.location.href = '/login.html';
      return false;
    }
    if (session.tenancy?.role !== 'admin') {
      renderUsers([]);
      setStatus('Administrator access is required.', true);
      notifyParentFrameHeight();
      return false;
    }
    return true;
  } catch (error) {
    console.error('Failed to verify administrator access:', error);
    setStatus('Unable to verify administrator access.', true);
    notifyParentFrameHeight();
    return false;
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  document.getElementById('firebaseUsersRefreshBtn').addEventListener('click', loadUsers);
  document.getElementById('firebaseUsersPreviousBtn').addEventListener('click', async () => {
    if (currentPageIndex === 0) {
      return;
    }
    currentPageIndex -= 1;
    await loadUsers();
  });
  document.getElementById('firebaseUsersNextBtn').addEventListener('click', async () => {
    if (!nextPageToken) {
      return;
    }
    currentPageIndex += 1;
    pageTokens[currentPageIndex] = nextPageToken;
    await loadUsers();
  });

  if (await verifyAdminAccess()) {
    await loadUsers();
  }
});

window.addEventListener('message', (event) => {
  if (event.data?.type === 'request-frame-resize') {
    notifyParentFrameHeight();
  }
});
