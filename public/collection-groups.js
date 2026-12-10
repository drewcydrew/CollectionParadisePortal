// collection-groups.js — LMS Collection Groups tab
// Add/remove collection_name entries within fixed collection_group buckets.

const collectionGroupsState = {
  groups: [],
  rowsByGroup: new Map(),
  loading: false,
  mutating: false,
  draggedRowId: null,
  draggedFromGroup: null
};

function setCollectionGroupsStatus(message) {
  const status = document.getElementById('collectionGroupsStatus');
  if (status) status.textContent = message;
}

function buildRowsByGroup(groups, rows) {
  const map = new Map();
  groups.forEach((group) => map.set(group, []));
  rows.forEach((row) => {
    if (!map.has(row.collection_group)) map.set(row.collection_group, []);
    map.get(row.collection_group).push(row);
  });
  return map;
}

async function loadCollectionGroupings() {
  collectionGroupsState.loading = true;
  setCollectionGroupsStatus('Loading...');

  try {
    const response = await fetch('/api/collection-groupings');
    const data = await response.json();

    if (!response.ok) {
      setCollectionGroupsStatus(`Error: ${data.error || 'Failed to load'}`);
      return;
    }

    collectionGroupsState.groups = data.groups || [];
    collectionGroupsState.rowsByGroup = buildRowsByGroup(collectionGroupsState.groups, data.rows || []);
    setCollectionGroupsStatus(`${data.total ?? 0} collection name(s) across ${collectionGroupsState.groups.length} groups`);
    renderCollectionGroups();
  } catch (err) {
    setCollectionGroupsStatus(`Network error: ${err.message}`);
  } finally {
    collectionGroupsState.loading = false;
  }
}

function renderCollectionGroups() {
  const container = document.getElementById('collectionGroupsContainer');
  if (!container) return;
  container.innerHTML = '';

  collectionGroupsState.groups.forEach((group) => {
    const rows = collectionGroupsState.rowsByGroup.get(group) || [];

    const card = document.createElement('div');
    card.style.cssText = 'border: 1px solid var(--border-primary); border-radius: 6px; padding: 0.9rem; background: var(--bg-secondary); transition: border-color 0.15s, background-color 0.15s;';
    card.addEventListener('dragover', (event) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      card.style.borderColor = 'var(--accent-primary)';
      card.style.backgroundColor = 'var(--bg-tertiary)';
    });
    card.addEventListener('dragleave', () => {
      card.style.borderColor = 'var(--border-primary)';
      card.style.backgroundColor = 'var(--bg-secondary)';
    });
    card.addEventListener('drop', (event) => {
      event.preventDefault();
      card.style.borderColor = 'var(--border-primary)';
      card.style.backgroundColor = 'var(--bg-secondary)';
      handleMoveCollectionName(collectionGroupsState.draggedRowId, group, collectionGroupsState.draggedFromGroup);
    });

    const title = document.createElement('h4');
    title.textContent = group;
    title.style.margin = '0 0 0.6rem 0';
    card.appendChild(title);

    const list = document.createElement('ul');
    list.style.cssText = 'list-style: none; margin: 0 0 0.75rem 0; padding: 0; display: flex; flex-wrap: wrap; gap: 0.4rem;';

    if (rows.length === 0) {
      const empty = document.createElement('div');
      empty.textContent = 'No collection names yet.';
      empty.style.cssText = 'color: var(--text-tertiary); font-size: 0.85rem; margin-bottom: 0.5rem;';
      card.appendChild(empty);
    } else {
      rows.forEach((row) => {
        const chip = document.createElement('li');
        chip.draggable = true;
        chip.style.cssText = 'display: flex; align-items: center; gap: 0.35rem; background: var(--bg-tertiary); border: 1px solid var(--border-primary); border-radius: 999px; padding: 0.2rem 0.3rem 0.2rem 0.6rem; font-size: 0.85rem; cursor: grab;';
        chip.addEventListener('dragstart', (event) => {
          collectionGroupsState.draggedRowId = row.id;
          collectionGroupsState.draggedFromGroup = group;
          event.dataTransfer.effectAllowed = 'move';
          chip.style.opacity = '0.5';
        });
        chip.addEventListener('dragend', () => {
          collectionGroupsState.draggedRowId = null;
          collectionGroupsState.draggedFromGroup = null;
          chip.style.opacity = '1';
        });

        const label = document.createElement('span');
        label.textContent = row.collection_name;
        chip.appendChild(label);

        const removeBtn = document.createElement('button');
        removeBtn.textContent = '×';
        removeBtn.type = 'button';
        removeBtn.title = 'Remove';
        removeBtn.style.cssText = 'border: none; background: transparent; color: var(--text-secondary); cursor: pointer; font-size: 1rem; line-height: 1; padding: 0 0.2rem;';
        removeBtn.addEventListener('click', () => handleDeleteCollectionName(row.id, row.collection_name));
        chip.appendChild(removeBtn);

        list.appendChild(chip);
      });
      card.appendChild(list);
    }

    const addRow = document.createElement('div');
    addRow.style.cssText = 'display: flex; gap: 0.4rem;';

    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = 'New collection name';
    input.style.cssText = 'flex: 1; padding: 0.35rem 0.5rem; border: 1px solid var(--border-primary); border-radius: 4px; background: var(--bg-primary); color: var(--text-primary);';

    const addBtn = document.createElement('button');
    addBtn.textContent = 'Add';
    addBtn.className = 'action-btn';
    addBtn.type = 'button';
    addBtn.style.cssText = 'padding: 0.35rem 0.8rem;';
    addBtn.addEventListener('click', () => handleAddCollectionName(group, input));

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') handleAddCollectionName(group, input);
    });

    addRow.appendChild(input);
    addRow.appendChild(addBtn);
    card.appendChild(addRow);

    container.appendChild(card);
  });
}

async function handleAddCollectionName(group, inputEl) {
  const name = inputEl.value.trim();
  if (!name) {
    inputEl.focus();
    return;
  }
  if (collectionGroupsState.mutating) return;
  collectionGroupsState.mutating = true;

  try {
    const response = await fetch('/api/collection-groupings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ collection_group: group, collection_name: name })
    });
    const data = await response.json();

    if (!response.ok) {
      if (response.status === 403) {
        alert('Administrator access required to add collection names.');
      } else {
        alert(data.error || 'Failed to add collection name.');
      }
      return;
    }

    inputEl.value = '';
    await loadCollectionGroupings();
  } catch (err) {
    alert(`Network error: ${err.message}`);
  } finally {
    collectionGroupsState.mutating = false;
  }
}

async function handleMoveCollectionName(id, targetGroup, fromGroup) {
  if (!id || targetGroup === fromGroup) return;
  if (collectionGroupsState.mutating) return;
  collectionGroupsState.mutating = true;

  try {
    const response = await fetch(`/api/collection-groupings/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ collection_group: targetGroup })
    });
    const data = await response.json();

    if (!response.ok) {
      if (response.status === 403) {
        alert('Administrator access required to move collection names.');
      } else {
        alert(data.error || 'Failed to move collection name.');
      }
      return;
    }

    await loadCollectionGroupings();
  } catch (err) {
    alert(`Network error: ${err.message}`);
  } finally {
    collectionGroupsState.mutating = false;
  }
}

async function handleDeleteCollectionName(id, name) {
  if (collectionGroupsState.mutating) return;
  if (!confirm(`Remove "${name}" from this group?`)) return;

  collectionGroupsState.mutating = true;

  try {
    const response = await fetch(`/api/collection-groupings/${id}`, { method: 'DELETE' });
    const data = await response.json();

    if (!response.ok) {
      if (response.status === 403) {
        alert('Administrator access required to remove collection names.');
      } else {
        alert(data.error || 'Failed to remove collection name.');
      }
      return;
    }

    await loadCollectionGroupings();
  } catch (err) {
    alert(`Network error: ${err.message}`);
  } finally {
    collectionGroupsState.mutating = false;
  }
}

function initializeCollectionGroupsSection() {
  const container = document.getElementById('collectionGroupsContainer');
  const refreshBtn = document.getElementById('collectionGroupsRefreshBtn');
  if (!container || !refreshBtn) return;

  refreshBtn.addEventListener('click', loadCollectionGroupings);
  loadCollectionGroupings();
}

document.addEventListener('DOMContentLoaded', initializeCollectionGroupsSection);
