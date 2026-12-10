// DEI Keywords page - keyword list for a single DEI category

let currentCategoryId = null;
let currentCategoryName = '';
let currentKeywords = [];
let editingKeywordId = null;

function getBatchPreviewElement() {
  return document.getElementById('batchKeywordsPreview');
}

function getBatchErrorElement() {
  return document.getElementById('batchKeywordsError');
}

function hideBatchError() {
  const errorEl = getBatchErrorElement();
  if (!errorEl) return;
  errorEl.style.display = 'none';
  errorEl.textContent = '';
}

function showBatchError(message) {
  const errorEl = getBatchErrorElement();
  if (!errorEl) return;
  errorEl.textContent = message;
  errorEl.style.display = 'block';
}

function showBatchPreview(message, tone = 'default') {
  const previewEl = getBatchPreviewElement();
  if (!previewEl) return;

  previewEl.textContent = message;
  previewEl.style.display = 'block';
  previewEl.style.color = tone === 'success'
    ? 'var(--success-color, #16a34a)'
    : 'var(--text-secondary)';
}

function hideBatchPreview() {
  const previewEl = getBatchPreviewElement();
  if (!previewEl) return;
  previewEl.style.display = 'none';
  previewEl.textContent = '';
  previewEl.style.color = 'var(--text-secondary)';
}

function setBatchSaving(isSaving) {
  const previewBtn = document.getElementById('previewBatchKeywordsBtn');
  const saveBtn = document.getElementById('saveBatchKeywordsBtn');
  const clearBtn = document.getElementById('clearBatchKeywordsBtn');

  if (previewBtn) previewBtn.disabled = isSaving;
  if (saveBtn) {
    saveBtn.disabled = isSaving;
    saveBtn.textContent = isSaving ? 'Saving...' : 'Save';
  }
  if (clearBtn) clearBtn.disabled = isSaving;
}

function parseBatchKeywords(rawText) {
  const parsedKeywords = [];
  const invalidCountByLength = [];
  let ignoredBlankCount = 0;
  let duplicateInBatchCount = 0;
  const seen = new Set();

  String(rawText || '')
    .split(/\r?\n/)
    .forEach(line => {
      line.split('\t').forEach(cell => {
        const keyword = String(cell || '').trim();
        if (!keyword) {
          ignoredBlankCount += 1;
          return;
        }
        if (keyword.length > 255) {
          invalidCountByLength.push(keyword);
          return;
        }

        const normalized = keyword.toLowerCase();
        if (seen.has(normalized)) {
          duplicateInBatchCount += 1;
          return;
        }

        seen.add(normalized);
        parsedKeywords.push(keyword);
      });
    });

  return {
    parsedKeywords,
    duplicateInBatchCount,
    invalidCount: invalidCountByLength.length,
    ignoredBlankCount,
  };
}

function buildBatchPreview() {
  const input = document.getElementById('batchKeywordsInput');
  const rawText = input ? input.value : '';
  const parsed = parseBatchKeywords(rawText);
  const existingSet = new Set(
    currentKeywords.map(row => String(row.keyword || '').trim().toLowerCase())
  );
  const newKeywords = parsed.parsedKeywords.filter(keyword => !existingSet.has(keyword.toLowerCase()));
  const existingCount = parsed.parsedKeywords.length - newKeywords.length;

  return {
    ...parsed,
    existingCount,
    newKeywords,
  };
}

function renderBatchPreview(preview) {
  const parts = [
    `${preview.parsedKeywords.length} parsed`,
    `${preview.newKeywords.length} new`,
  ];

  if (preview.existingCount > 0) {
    parts.push(`${preview.existingCount} already in this category`);
  }
  if (preview.duplicateInBatchCount > 0) {
    parts.push(`${preview.duplicateInBatchCount} duplicate ${preview.duplicateInBatchCount === 1 ? 'row' : 'rows'} in paste`);
  }
  if (preview.invalidCount > 0) {
    parts.push(`${preview.invalidCount} too long`);
  }

  showBatchPreview(parts.join(', '));
}

const isEmbedded = (() => {
  const params = new URLSearchParams(window.location.search);
  return params.get('embed') === '1' && window.parent !== window;
})();

function navigateToDeiCategories() {
  if (isEmbedded) {
    window.parent.postMessage(
      {
        type: 'embedded-tab-navigation',
        tabId: 'deiCategoriesBtn',
        src: '/dei-categories.html?embed=1',
      },
      window.location.origin
    );
  } else {
    window.location.href = '/dei-categories.html';
  }
}

function navigateToMainMenu() {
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

async function loadKeywordsData() {
  if (!currentCategoryId) return;

  document.getElementById('deiKeywordsResultsInfo').textContent = 'Loading...';
  document.getElementById('deiKeywordsBody').innerHTML =
    '<tr><td colspan="2" style="text-align:center;color:var(--text-secondary)">Loading...</td></tr>';

  try {
    const res = await fetch(`/api/dei/keywords?categoryId=${encodeURIComponent(currentCategoryId)}`);
    const data = await res.json();

    if (!res.ok) {
      document.getElementById('deiKeywordsResultsInfo').textContent =
        `Error: ${data.error || 'Failed to load'}`;
      return;
    }

    currentCategoryName = data.category?.name || 'Category';
    currentKeywords = data.keywords || [];

    document.getElementById('deiCategoryTitle').textContent = currentCategoryName;
    displayKeywordsTable();
  } catch (err) {
    document.getElementById('deiKeywordsResultsInfo').textContent =
      `Network error: ${err.message}`;
  }
}

function displayKeywordsTable() {
  const count = currentKeywords.length;
  document.getElementById('deiKeywordsResultsInfo').textContent =
    `${count} keyword ${count === 1 ? 'entry' : 'entries'} in this category`;

  const tbody = document.getElementById('deiKeywordsBody');
  tbody.innerHTML = '';

  if (count === 0) {
    const tr = tbody.insertRow();
    const td = tr.insertCell();
    td.colSpan = 2;
    td.textContent = 'No keywords yet. Use the form above to add the first one.';
    td.style.textAlign = 'center';
    td.style.padding = '2rem';
    td.style.color = 'var(--text-secondary)';
    return;
  }

  currentKeywords.forEach(row => {
    const tr = tbody.insertRow();

    const kwCell = tr.insertCell();

    if (editingKeywordId === row.id) {
      const editInput = document.createElement('input');
      editInput.type = 'text';
      editInput.value = row.keyword;
      editInput.maxLength = 255;
      editInput.style.width = '95%';
      editInput.style.padding = '0.3rem 0.5rem';
      editInput.style.border = '1px solid var(--border-primary)';
      editInput.style.borderRadius = '4px';
      editInput.style.background = 'var(--bg-secondary)';
      editInput.style.color = 'var(--text-primary)';

      editInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          saveKeywordEdit(row.id, editInput.value);
        }
      });

      kwCell.appendChild(editInput);
      setTimeout(() => editInput.focus(), 0);
    } else {
      kwCell.textContent = row.keyword;
    }

    const actionsCell = tr.insertCell();
    actionsCell.style.textAlign = 'center';

    if (editingKeywordId === row.id) {
      const saveBtn = document.createElement('button');
      saveBtn.textContent = 'Save';
      saveBtn.className = 'action-btn';
      saveBtn.style.cssText = 'padding:0.2rem 0.6rem; font-size:0.8rem;';
      saveBtn.addEventListener('click', () => {
        const input = kwCell.querySelector('input');
        saveKeywordEdit(row.id, input ? input.value : row.keyword);
      });

      const cancelBtn = document.createElement('button');
      cancelBtn.textContent = 'Cancel';
      cancelBtn.className = 'action-btn secondary';
      cancelBtn.style.cssText = 'padding:0.2rem 0.6rem; margin-left:0.3rem; font-size:0.8rem;';
      cancelBtn.addEventListener('click', () => {
        editingKeywordId = null;
        displayKeywordsTable();
      });

      actionsCell.appendChild(saveBtn);
      actionsCell.appendChild(cancelBtn);
    } else {
      const editBtn = document.createElement('button');
      editBtn.textContent = 'Edit';
      editBtn.className = 'action-btn';
      editBtn.style.cssText = 'padding:0.2rem 0.6rem; font-size:0.8rem;';
      editBtn.addEventListener('click', () => {
        editingKeywordId = row.id;
        displayKeywordsTable();
      });

      const delBtn = document.createElement('button');
      delBtn.textContent = 'Delete';
      delBtn.className = 'action-btn';
      delBtn.style.cssText =
        'padding:0.2rem 0.6rem; margin-left:0.3rem; font-size:0.8rem; background:var(--error-color,#ef4444); border-color:var(--error-color,#ef4444);';
      delBtn.addEventListener('click', () => handleDeleteKeyword(row.id, row.keyword));

      actionsCell.appendChild(editBtn);
      actionsCell.appendChild(delBtn);
    }
  });
}

async function handleAddKeyword() {
  const input = document.getElementById('newKeywordInput');
  const errorEl = document.getElementById('addKeywordError');
  const addBtn = document.getElementById('addKeywordBtn');

  const keyword = input.value.trim();

  errorEl.style.display = 'none';
  errorEl.textContent = '';

  if (!keyword) {
    errorEl.textContent = 'Please enter a keyword.';
    errorEl.style.display = 'block';
    input.focus();
    return;
  }
  if (keyword.length > 255) {
    errorEl.textContent = 'Keyword must be 255 characters or fewer.';
    errorEl.style.display = 'block';
    return;
  }

  addBtn.disabled = true;
  addBtn.textContent = 'Saving...';

  try {
    const res = await fetch('/api/dei/keywords', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categoryId: currentCategoryId, keyword }),
    });
    const data = await res.json();

    if (!res.ok) {
      errorEl.textContent = data.error || 'An error occurred. Please try again.';
      errorEl.style.display = 'block';
      return;
    }

    input.value = '';
    await loadKeywordsData();
  } catch (err) {
    errorEl.textContent = `Network error: ${err.message}`;
    errorEl.style.display = 'block';
  } finally {
    addBtn.disabled = false;
    addBtn.textContent = 'Add Keyword';
  }
}

function handlePreviewBatchKeywords() {
  hideBatchError();

  const preview = buildBatchPreview();
  const hasInput = preview.parsedKeywords.length > 0 || preview.invalidCount > 0 || preview.duplicateInBatchCount > 0;

  if (!hasInput) {
    hideBatchPreview();
    showBatchError('Paste at least one keyword to preview.');
    return;
  }

  renderBatchPreview(preview);
}

async function handleSaveBatchKeywords() {
  if (!currentCategoryId) return;

  hideBatchError();

  const preview = buildBatchPreview();
  const hasInput = preview.parsedKeywords.length > 0 || preview.invalidCount > 0 || preview.duplicateInBatchCount > 0;

  if (!hasInput) {
    hideBatchPreview();
    showBatchError('Paste at least one keyword before saving.');
    return;
  }

  if (preview.newKeywords.length === 0) {
    renderBatchPreview(preview);
    showBatchError('There are no new keywords to save.');
    return;
  }

  setBatchSaving(true);

  try {
    const res = await fetch('/api/dei/keywords/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        categoryId: currentCategoryId,
        keywords: preview.newKeywords,
      }),
    });
    const data = await res.json();

    if (!res.ok) {
      showBatchError(data.error || 'Unable to save pasted keywords.');
      renderBatchPreview(preview);
      return;
    }

    const summary = data.summary || {};
    document.getElementById('batchKeywordsInput').value = '';
    await loadKeywordsData();

    const resultParts = [`${summary.inserted || 0} added`];
    if (preview.existingCount > 0) {
      resultParts.push(`${preview.existingCount} already existed`);
    }
    if (preview.duplicateInBatchCount > 0) {
      resultParts.push(`${preview.duplicateInBatchCount} duplicate in paste`);
    }
    if (preview.invalidCount > 0) {
      resultParts.push(`${preview.invalidCount} invalid`);
    }

    showBatchPreview(resultParts.join(', '), 'success');
  } catch (err) {
    showBatchError(`Network error: ${err.message}`);
  } finally {
    setBatchSaving(false);
  }
}

function handleClearBatchKeywords() {
  const input = document.getElementById('batchKeywordsInput');
  if (input) {
    input.value = '';
  }
  hideBatchError();
  hideBatchPreview();
}

async function saveKeywordEdit(keywordId, rawValue) {
  const keyword = String(rawValue || '').trim();
  if (!keyword) {
    alert('Keyword is required.');
    return;
  }
  if (keyword.length > 255) {
    alert('Keyword must be 255 characters or fewer.');
    return;
  }

  try {
    const res = await fetch(`/api/dei/keywords/${keywordId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keyword }),
    });
    const data = await res.json();

    if (!res.ok) {
      alert(`Update failed: ${data.error || 'Unknown error'}`);
      return;
    }

    editingKeywordId = null;
    await loadKeywordsData();
  } catch (err) {
    alert(`Network error: ${err.message}`);
  }
}

async function handleDeleteKeyword(keywordId, keywordText) {
  if (!confirm(`Delete keyword "${keywordText}"?\n\nThis cannot be undone.`)) return;

  try {
    const res = await fetch(`/api/dei/keywords/${keywordId}`, {
      method: 'DELETE',
    });
    const data = await res.json();

    if (!res.ok) {
      alert(`Delete failed: ${data.error || 'Unknown error'}`);
      return;
    }

    await loadKeywordsData();
  } catch (err) {
    alert(`Network error: ${err.message}`);
  }
}

async function handleDeleteAllKeywords() {
  if (!currentCategoryId || currentKeywords.length === 0) return;

  const count = currentKeywords.length;
  const confirmed = confirm(
    `Delete all ${count} keyword ${count === 1 ? 'entry' : 'entries'} for "${currentCategoryName}"?\n\nThis cannot be undone.`
  );
  if (!confirmed) return;

  const btn = document.getElementById('deleteAllKeywordsBtn');
  btn.disabled = true;
  btn.textContent = 'Deleting...';

  try {
    const res = await fetch(`/api/dei/keywords/all?categoryId=${encodeURIComponent(currentCategoryId)}`, {
      method: 'DELETE',
    });
    const data = await res.json();

    if (!res.ok) {
      alert(`Delete failed: ${data.error || 'Unknown error'}`);
      return;
    }

    await loadKeywordsData();
  } catch (err) {
    alert(`Network error: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Delete All';
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const backToCategoriesHeaderBtn = document.getElementById('backToCategoriesHeaderBtn');
  if (backToCategoriesHeaderBtn) {
    backToCategoriesHeaderBtn.addEventListener('click', navigateToDeiCategories);
  }

  const backToCategoriesBtn = document.getElementById('backToCategoriesBtn');
  if (backToCategoriesBtn) {
    backToCategoriesBtn.addEventListener('click', navigateToDeiCategories);
  }

  const goToCategoriesBtn = document.getElementById('goToCategoriesBtn');
  if (goToCategoriesBtn) {
    goToCategoriesBtn.addEventListener('click', navigateToDeiCategories);
  }

  const mainMenuBtn = document.getElementById('mainMenuBtn');
  if (mainMenuBtn) {
    mainMenuBtn.addEventListener('click', navigateToMainMenu);
  }

  document.getElementById('logoutBtn').addEventListener('click', handleLogout);
  document.getElementById('refreshKeywordsBtn').addEventListener('click', loadKeywordsData);
  document.getElementById('addKeywordBtn').addEventListener('click', handleAddKeyword);
  document.getElementById('deleteAllKeywordsBtn').addEventListener('click', handleDeleteAllKeywords);
  document.getElementById('previewBatchKeywordsBtn').addEventListener('click', handlePreviewBatchKeywords);
  document.getElementById('saveBatchKeywordsBtn').addEventListener('click', handleSaveBatchKeywords);
  document.getElementById('clearBatchKeywordsBtn').addEventListener('click', handleClearBatchKeywords);

  document.getElementById('toggleBatchKeywordsBtn').addEventListener('click', () => {
    const body = document.getElementById('batchKeywordsBody');
    const arrow = document.getElementById('toggleBatchKeywordsArrow');
    const open = body.style.display === 'none';
    body.style.display = open ? 'block' : 'none';
    arrow.textContent = open ? 'v' : '>';
  });

  document.getElementById('newKeywordInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') handleAddKeyword();
  });

  document.getElementById('batchKeywordsInput').addEventListener('input', () => {
    hideBatchError();
    hideBatchPreview();
  });

  const urlParams = new URLSearchParams(window.location.search);
  const idFromQuery = parseInt(urlParams.get('categoryId') || '', 10);
  currentCategoryId = Number.isInteger(idFromQuery) && idFromQuery > 0 ? idFromQuery : null;

  if (currentCategoryId) {
    document.getElementById('deiKeywordsContent').style.display = 'none';
    document.getElementById('deiKeywordsData').style.display = 'block';
    loadKeywordsData();
  } else {
    document.getElementById('deiKeywordsContent').style.display = 'block';
    document.getElementById('deiKeywordsData').style.display = 'none';
  }
});
