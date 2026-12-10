// DEI Categories page - category list and drilldown to keyword editor

let allCategories = [];
let currentSortField = 'name';
let currentSortDirection = 'asc';
let searchText = '';
let editingCategoryId = null;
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
    frameId: 'deiCategoriesFrame',
    height: nextHeight,
  }, '*');
}

const isEmbedded = (() => {
  const params = new URLSearchParams(window.location.search);
  return params.get('embed') === '1' && window.parent !== window;
})();

function navigateToDeiKeywords(categoryId) {
  const href = `/dei-keywords.html?categoryId=${encodeURIComponent(categoryId)}`;
  if (isEmbedded) {
    window.parent.postMessage(
      {
        type: 'embedded-tab-navigation',
        sectionId: 'deiKeywordsSection',
        interfaceName: 'classification',
        src: `${href}&embed=1`,
      },
      window.location.origin
    );
  } else {
    window.location.href = href;
  }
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

async function loadCategoriesData() {
  document.getElementById('deiTotalKeywords').textContent = 'Loading...';
  document.getElementById('deiCategoryCount').textContent = 'Loading...';
  document.getElementById('deiShowingCount').textContent = 'Loading...';
  document.getElementById('deiResultsInfo').textContent = 'Loading...';
  document.getElementById('deiCategoriesBody').innerHTML =
    '<tr><td colspan="3" style="text-align:center;color:var(--text-secondary)">Loading...</td></tr>';

  try {
    const res = await fetch('/api/dei/categories');
    const data = await res.json();

    if (!res.ok) {
      document.getElementById('deiResultsInfo').textContent =
        `Error: ${data.error || 'Failed to load'}`;
      return;
    }

    allCategories = data.categories || [];

    document.getElementById('deiTotalKeywords').textContent = data.totalKeywords || 0;
    document.getElementById('deiCategoryCount').textContent = data.totalCategories || allCategories.length;

    displayCategoriesTable();
    window.setTimeout(notifyParentFrameHeight, 50);
  } catch (err) {
    document.getElementById('deiResultsInfo').textContent = `Network error: ${err.message}`;
  }
}

function displayCategoriesTable() {
  let filtered = allCategories;

  if (searchText) {
    const lower = searchText.toLowerCase();
    filtered = filtered.filter(r => r.name.toLowerCase().includes(lower));
  }

  filtered = [...filtered].sort((a, b) => {
    let aVal = a[currentSortField];
    let bVal = b[currentSortField];
    if (typeof aVal === 'string') aVal = aVal.toLowerCase();
    if (typeof bVal === 'string') bVal = bVal.toLowerCase();
    if (aVal < bVal) return currentSortDirection === 'asc' ? -1 : 1;
    if (aVal > bVal) return currentSortDirection === 'asc' ? 1 : -1;
    return 0;
  });

  document.getElementById('deiShowingCount').textContent = filtered.length;
  document.getElementById('deiResultsInfo').textContent =
    `Showing ${filtered.length} of ${allCategories.length} categories`;

  updateSortIndicators();

  const tbody = document.getElementById('deiCategoriesBody');
  tbody.innerHTML = '';

  if (filtered.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="3" style="text-align:center;color:var(--text-secondary)">No categories found.</td></tr>';
    return;
  }

  filtered.forEach(row => {
    const tr = tbody.insertRow();
    tr.style.cursor = 'pointer';
    tr.title = 'Click to view and edit keywords for this category';

    tr.addEventListener('click', () => {
      navigateToDeiKeywords(row.id);
    });

    const categoryCell = tr.insertCell();

    if (editingCategoryId === row.id) {
      const editInput = document.createElement('input');
      editInput.type = 'text';
      editInput.value = row.name;
      editInput.maxLength = 255;
      editInput.style.width = '95%';
      editInput.style.padding = '0.3rem 0.5rem';
      editInput.style.border = '1px solid var(--border-primary)';
      editInput.style.borderRadius = '4px';
      editInput.style.background = 'var(--bg-secondary)';
      editInput.style.color = 'var(--text-primary)';

      editInput.addEventListener('click', e => e.stopPropagation());
      editInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          saveCategoryEdit(row.id, editInput.value);
        }
      });

      categoryCell.appendChild(editInput);
      setTimeout(() => editInput.focus(), 0);
    } else {
      categoryCell.textContent = row.name;
      categoryCell.style.fontWeight = '500';
    }

    const countCell = tr.insertCell();
    countCell.textContent = row.keyword_count;
    countCell.style.textAlign = 'center';

    const actionsCell = tr.insertCell();
    actionsCell.style.textAlign = 'center';

    if (editingCategoryId === row.id) {
      const saveBtn = document.createElement('button');
      saveBtn.textContent = 'Save';
      saveBtn.className = 'action-btn';
      saveBtn.style.cssText = 'padding:0.2rem 0.6rem; font-size:0.8rem;';
      saveBtn.addEventListener('click', e => {
        e.stopPropagation();
        const input = categoryCell.querySelector('input');
        saveCategoryEdit(row.id, input ? input.value : row.name);
      });

      const cancelBtn = document.createElement('button');
      cancelBtn.textContent = 'Cancel';
      cancelBtn.className = 'action-btn secondary';
      cancelBtn.style.cssText = 'padding:0.2rem 0.6rem; margin-left:0.3rem; font-size:0.8rem;';
      cancelBtn.addEventListener('click', e => {
        e.stopPropagation();
        editingCategoryId = null;
        displayCategoriesTable();
      });

      actionsCell.appendChild(saveBtn);
      actionsCell.appendChild(cancelBtn);
    } else {
      const editBtn = document.createElement('button');
      editBtn.textContent = 'Edit';
      editBtn.className = 'action-btn';
      editBtn.style.cssText = 'padding:0.2rem 0.6rem; font-size:0.8rem;';
      editBtn.addEventListener('click', e => {
        e.stopPropagation();
        editingCategoryId = row.id;
        displayCategoriesTable();
      });

      const delBtn = document.createElement('button');
      delBtn.textContent = 'Delete';
      delBtn.className = 'action-btn';
      delBtn.style.cssText =
        'padding:0.2rem 0.6rem; margin-left:0.3rem; font-size:0.8rem; background:var(--error-color,#ef4444); border-color:var(--error-color,#ef4444);';
      delBtn.addEventListener('click', e => {
        e.stopPropagation();
        handleDeleteCategory(row.id, row.name, row.keyword_count);
      });

      actionsCell.appendChild(editBtn);
      actionsCell.appendChild(delBtn);
    }
  });
}

async function saveCategoryEdit(categoryId, rawName) {
  const name = String(rawName || '').trim();
  if (!name) {
    alert('Category name is required.');
    return;
  }
  if (name.length > 255) {
    alert('Category name must be 255 characters or fewer.');
    return;
  }

  try {
    const res = await fetch(`/api/dei/categories/${categoryId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const data = await res.json();

    if (!res.ok) {
      alert(`Update failed: ${data.error || 'Unknown error'}`);
      return;
    }

    editingCategoryId = null;
    await loadCategoriesData();
  } catch (err) {
    alert(`Network error: ${err.message}`);
  }
}

async function handleAddCategory() {
  const nameInput = document.getElementById('newCategoryName');
  const errorEl = document.getElementById('addCategoryError');
  const addBtn = document.getElementById('addCategoryBtn');

  errorEl.style.display = 'none';
  errorEl.textContent = '';

  const name = nameInput.value.trim();

  if (!name) {
    errorEl.textContent = 'Category name is required.';
    errorEl.style.display = 'block';
    nameInput.focus();
    return;
  }

  if (name.length > 255) {
    errorEl.textContent = 'Category name must be 255 characters or fewer.';
    errorEl.style.display = 'block';
    return;
  }

  addBtn.disabled = true;
  addBtn.textContent = 'Saving...';

  try {
    const res = await fetch('/api/dei/categories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const data = await res.json();

    if (!res.ok) {
      errorEl.textContent = data.error || 'An error occurred.';
      errorEl.style.display = 'block';
      return;
    }

    nameInput.value = '';
    await loadCategoriesData();
  } catch (err) {
    errorEl.textContent = `Network error: ${err.message}`;
    errorEl.style.display = 'block';
  } finally {
    addBtn.disabled = false;
    addBtn.textContent = 'Add Category';
  }
}

async function handleDeleteCategory(categoryId, categoryName, keywordCount) {
  const warnText = keywordCount > 0
    ? `\n\nNote: this category has ${keywordCount} keyword ${keywordCount === 1 ? 'entry' : 'entries'} and cannot be deleted until they are removed.`
    : '';
  if (!confirm(`Delete category "${categoryName}"?${warnText}\n\nThis cannot be undone.`)) return;

  try {
    const res = await fetch(`/api/dei/categories/${categoryId}`, {
      method: 'DELETE',
    });
    const data = await res.json();

    if (!res.ok) {
      alert(`Delete failed: ${data.error || 'Unknown error'}`);
      return;
    }

    await loadCategoriesData();
  } catch (err) {
    alert(`Network error: ${err.message}`);
  }
}

function setupSorting() {
  document.querySelectorAll('#deiCategoriesTable th.sortable').forEach(th => {
    th.style.cursor = 'pointer';
    th.addEventListener('click', () => {
      const field = th.dataset.sort;
      if (currentSortField === field) {
        currentSortDirection = currentSortDirection === 'asc' ? 'desc' : 'asc';
      } else {
        currentSortField = field;
        currentSortDirection = 'asc';
      }
      displayCategoriesTable();
    });
  });
}

function updateSortIndicators() {
  document.querySelectorAll('#deiCategoriesTable th.sortable').forEach(th => {
    const arrow = th.querySelector('.sort-arrow');
    if (!arrow) return;
    if (th.dataset.sort === currentSortField) {
      arrow.textContent = currentSortDirection === 'asc' ? ' ^' : ' v';
    } else {
      arrow.textContent = '';
    }
  });
}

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
  document.getElementById('refreshDeiBtn').addEventListener('click', loadCategoriesData);

  document.getElementById('deiSearchInput').addEventListener('input', e => {
    searchText = e.target.value.trim();
    displayCategoriesTable();
  });

  document.getElementById('toggleAddCategoryBtn').addEventListener('click', () => {
    const body = document.getElementById('addCategoryBody');
    const arrow = document.getElementById('toggleAddCategoryArrow');
    const open = body.style.display === 'none';
    body.style.display = open ? 'block' : 'none';
    arrow.textContent = open ? 'v' : '>';
  });

  document.getElementById('addCategoryBtn').addEventListener('click', handleAddCategory);

  document.getElementById('newCategoryName').addEventListener('keydown', e => {
    if (e.key === 'Enter') handleAddCategory();
  });

  document.getElementById('clearAddCategoryBtn').addEventListener('click', () => {
    document.getElementById('newCategoryName').value = '';
    const err = document.getElementById('addCategoryError');
    err.style.display = 'none';
    err.textContent = '';
  });

  setupSorting();
  loadCategoriesData();
});
