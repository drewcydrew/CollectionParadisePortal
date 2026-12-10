const propagationApiUrl = '/api/propogation-title';
const PROPAGATION_TIMEOUT_MS = 5 * 60 * 1000;
let lastReportedFrameHeight = 0;
let lastRawJson = '';
let lastTitles = [];
let lastCollectionCode = '';
let savedListName = '';
let collectionCodesRequestId = 0;
let advancedProfileJsonDirty = false;
let currentSavedProfileId = null;
let canManageSavedProfiles = false;
let promptDefaultsLoaded = false;
let frameHeightUpdatePending = false;
let savedProfileSnapshot = '';
let profileScope = { libraryCodes: [], collectionCodes: [] };
let pendingProfileScope = null;
let profileCodeOptionsLoaded = false;
const propagationCodeDropdowns = new Map();
const SHOPPING_LIST_NAME_MAX = 255;
const PROFILE_LIST_FIELDS = [
  { id: 'propagationReaderCharacteristicsEditor', key: 'readerCharacteristics', label: 'Reader characteristics', cardClass: 'insight-readers' },
  { id: 'propagationCirculationInsightsEditor', key: 'circulationInsights', label: 'Circulation insights', cardClass: 'insight-circulation' },
  { id: 'propagationCollectionGapsEditor', key: 'collectionGaps', label: 'Collection gaps', cardClass: 'insight-gaps' }
];

function isPropagationEmbedded() {
  return new URLSearchParams(window.location.search).get('embed') === '1' &&
    window.parent !== window;
}

function notifyPropagationFrameHeight() {
  if (!isPropagationEmbedded()) return;

  const content = document.getElementById('propagationContent');
  const nextHeight = Math.ceil(content.getBoundingClientRect().bottom + window.scrollY + 16);
  if (!nextHeight || Math.abs(nextHeight - lastReportedFrameHeight) < 2) return;

  lastReportedFrameHeight = nextHeight;
  window.parent.postMessage({
    type: 'resize-embedded-frame',
    frameId: 'appDataPropagationTitlesFrame',
    height: nextHeight,
  }, window.location.origin);
}

function scheduleFrameHeightUpdate() {
  if (frameHeightUpdatePending) return;
  frameHeightUpdatePending = true;
  window.requestAnimationFrame(() => {
    frameHeightUpdatePending = false;
    notifyPropagationFrameHeight();
  });
}

function initializePropagationSizing() {
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(scheduleFrameHeightUpdate);
    observer.observe(document.getElementById('propagationContent'));
  }
  document.addEventListener('toggle', scheduleFrameHeightUpdate, true);
  document.addEventListener('input', scheduleFrameHeightUpdate);
  document.addEventListener('pointerup', scheduleFrameHeightUpdate);
  window.addEventListener('resize', scheduleFrameHeightUpdate);
  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.origin !== window.location.origin ||
        !event.data || event.data.type !== 'request-frame-resize') return;
    lastReportedFrameHeight = 0;
    scheduleFrameHeightUpdate();
  });
}

function revealPropagationElement(control) {
  for (let parent = control.parentElement; parent; parent = parent.parentElement) {
    if (parent.tagName === 'DETAILS') parent.open = true;
  }
  control.focus();
  scheduleFrameHeightUpdate();
}

function revealPropagationControl(id) {
  revealPropagationElement(document.getElementById(id));
}

const INTEREST_COLOURS = [
  '#1d6fa5', '#b4531a', '#2f7d32', '#7b3fa0', '#b0285a',
  '#0f766e', '#8a6d00', '#4f5bd5', '#a63d2f', '#526071'
];
let activeInterestBoundary = -1;
let editableBoundaryHandles = [];

// Largest-remainder rounding to whole percents summing to 100, each at least 1.
function normalisePercentList(values) {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (!values.length || total <= 0) return values.slice();
  const raw = values.map(value => value / total * 100);
  const result = raw.map(Math.floor);
  let remainder = 100 - result.reduce((sum, value) => sum + value, 0);
  raw.map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction)
    .forEach(({ index }) => {
      if (remainder > 0) { result[index] += 1; remainder -= 1; }
    });
  for (let index = 0; index < result.length; index += 1) {
    if (result[index] >= 1) continue;
    const largest = result.indexOf(Math.max(...result));
    if (result[largest] > 1) { result[largest] -= 1; result[index] = 1; }
  }
  return result;
}

// Moves share between segment `boundary` and the next one only; each keeps at least 1.
function moveBoundary(percents, boundary, delta) {
  const result = percents.slice();
  const left = result[boundary];
  const right = result[boundary + 1];
  const applied = Math.min(Math.max(delta, -Math.max(left - 1, 0)), Math.max(right - 1, 0));
  result[boundary] = left + applied;
  result[boundary + 1] = right - applied;
  return result;
}

function createInterestNode(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function getSubtopicRows() {
  return Array.from(
    document.querySelectorAll('#propagationProfileSubtopicsEditor [data-profile-subtopic-row]')
  );
}

function writeInterestPercents(items, percents) {
  const rows = getSubtopicRows();
  items.forEach((item, position) => {
    const row = rows[item.index];
    if (row) row.querySelectorAll('input')[1].value = String(percents[position]);
  });
  syncProfileJsonFromEditor();
}

function interestDetailText(item) {
  return `${item.name || 'Unnamed'} — ${item.percent}%${item.description ? `: ${item.description}` : ''}`;
}

function renderInterestBar(container, subtopics, { editable = false } = {}) {
  container.replaceChildren();
  if (editable) editableBoundaryHandles = [];
  const all = (Array.isArray(subtopics) ? subtopics : []).map((topic, index) => ({
    index,
    name: topic.name || '',
    percent: Number(topic.percent),
    description: topic.description || ''
  }));
  const items = all.filter(item => Number.isFinite(item.percent) && item.percent > 0);
  const unassigned = all.filter(item => item.name && !(Number.isFinite(item.percent) && item.percent > 0));
  const total = items.reduce((sum, item) => sum + item.percent, 0);
  if (!items.length) {
    container.append(createInterestNode('p', 'propagation-muted',
      'Add subtopics with percentages to see the interest breakdown.'));
    return;
  }

  const defaultHint = editable
    ? 'Hover a segment for details. Drag the handles between segments, or focus one and use the arrow keys (Shift for ±5), to adjust shares.'
    : 'Hover a segment for details.';
  const detail = createInterestNode('p', 'propagation-bar-detail', defaultHint);
  detail.setAttribute('aria-live', 'polite');
  const showDetail = item => { detail.textContent = item ? interestDetailText(item) : defaultHint; };

  const bar = createInterestNode('div', 'propagation-interest-bar');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Interest proportions');
  const colourFor = index => INTEREST_COLOURS[index % INTEREST_COLOURS.length];
  const styleFor = (node, position) => {
    node.style.background = colourFor(position);
    if (position >= INTEREST_COLOURS.length) {
      node.style.backgroundImage =
        'repeating-linear-gradient(45deg, rgba(255,255,255,0.25) 0 4px, transparent 4px 8px)';
    }
  };

  items.forEach((item, position) => {
    const share = item.percent / total * 100;
    const segment = createInterestNode('button', 'propagation-interest-segment');
    segment.type = 'button';
    segment.style.width = `${share}%`;
    styleFor(segment, position);
    segment.title = interestDetailText(item);
    segment.setAttribute('aria-label', `${interestDetailText(item)}. Activate to edit this subtopic.`);
    if (share >= 6) {
      segment.append(createInterestNode('span', 'propagation-interest-label',
        share >= 14 ? `${item.name} ${item.percent}%` : `${item.percent}%`));
    }
    segment.addEventListener('mouseenter', () => showDetail(item));
    segment.addEventListener('mouseleave', () => showDetail(null));
    segment.addEventListener('focus', () => showDetail(item));
    segment.addEventListener('blur', () => showDetail(null));
    if (editable) {
      segment.addEventListener('click', () => {
        const row = getSubtopicRows()[item.index];
        if (row) revealPropagationElement(row.querySelectorAll('input')[0]);
      });
    }
    bar.append(segment);
  });

  if (editable && items.length > 1) {
    let cumulative = 0;
    for (let boundary = 0; boundary < items.length - 1; boundary += 1) {
      cumulative += items[boundary].percent / total * 100;
      const left = items[boundary];
      const right = items[boundary + 1];
      const handle = createInterestNode('div', boundary === activeInterestBoundary
        ? 'propagation-interest-handle active' : 'propagation-interest-handle');
      handle.style.left = `${cumulative}%`;
      handle.tabIndex = 0;
      handle.setAttribute('role', 'slider');
      handle.setAttribute('aria-orientation', 'horizontal');
      handle.setAttribute('aria-label', `Boundary between ${left.name || 'Unnamed'} and ${right.name || 'Unnamed'}`);
      handle.setAttribute('aria-valuemin', '1');
      handle.setAttribute('aria-valuemax', String(Math.max(left.percent + right.percent - 1, 1)));
      handle.setAttribute('aria-valuenow', String(left.percent));
      handle.setAttribute('aria-valuetext',
        `${left.name || 'Unnamed'} ${left.percent}%, ${right.name || 'Unnamed'} ${right.percent}%`);
      handle.addEventListener('pointerdown', event => startInterestDrag(event, bar, items, total, boundary));
      handle.addEventListener('keydown', event => handleInterestKey(event, items, total, boundary));
      editableBoundaryHandles[boundary] = handle;
      bar.append(handle);
    }
  }

  const legend = createInterestNode('ul', 'propagation-interest-legend');
  items.forEach((item, position) => {
    const entry = createInterestNode('li');
    const swatch = createInterestNode('span', 'propagation-interest-swatch');
    styleFor(swatch, position);
    entry.append(swatch, createInterestNode('span', '', `${item.name || 'Unnamed'} ${item.percent}%`));
    entry.addEventListener('mouseenter', () => showDetail(item));
    entry.addEventListener('mouseleave', () => showDetail(null));
    legend.append(entry);
  });

  container.append(bar, legend, detail);

  const notes = [];
  if (total !== 100) notes.push(`Total is ${total}%; segments are shown proportionally.`);
  if (unassigned.length) notes.push(`${unassigned.length} subtopic(s) have no percent and are not shown.`);
  if (notes.length) {
    const note = createInterestNode('p', 'propagation-interest-note', notes.join(' '));
    if (editable && total !== 100) {
      const normalise = createInterestNode('button', 'action-btn secondary', 'Normalise to 100%');
      normalise.type = 'button';
      normalise.addEventListener('click', () => {
        writeInterestPercents(items, normalisePercentList(items.map(item => item.percent)));
      });
      note.append(document.createTextNode(' '), normalise);
    }
    container.append(note);
  }
}

function startInterestDrag(event, bar, items, total, boundary) {
  event.preventDefault();
  const percents = total === 100 ? items.map(item => item.percent) : normalisePercentList(items.map(item => item.percent));
  const width = bar.getBoundingClientRect().width || 1;
  const startX = event.clientX;
  activeInterestBoundary = boundary;
  const onMove = moveEvent => {
    const delta = Math.round((moveEvent.clientX - startX) / width * 100);
    writeInterestPercents(items, moveBoundary(percents, boundary, delta));
  };
  const onUp = () => {
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    document.removeEventListener('pointercancel', onUp);
    activeInterestBoundary = -1;
    updateProfilePreview();
  };
  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerup', onUp);
  document.addEventListener('pointercancel', onUp);
  updateProfilePreview();
}

function handleInterestKey(event, items, total, boundary) {
  const step = event.shiftKey ? 5 : 1;
  const deltas = {
    ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step,
    Home: -100, End: 100
  };
  if (!(event.key in deltas)) return;
  event.preventDefault();
  const percents = total === 100 ? items.map(item => item.percent) : normalisePercentList(items.map(item => item.percent));
  writeInterestPercents(items, moveBoundary(percents, boundary, deltas[event.key]));
  if (editableBoundaryHandles[boundary]) editableBoundaryHandles[boundary].focus();
}

function autosizeSummaryInput() {
  const input = document.getElementById('propagationProfileSummaryInput');
  if (!input.scrollHeight) return;
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight}px`;
}

function updateProfilePreview() {
  const draft = getProfileDraft();
  const name = document.getElementById('propagationSavedProfileName').value.trim();
  const populated = Boolean(draft.summary || draft.subtopics.some(topic => topic.name));
  const snapshot = JSON.stringify({ name, details: draft });
  const state = !populated ? 'No profile yet'
    : currentSavedProfileId && snapshot === savedProfileSnapshot ? `Saved profile: ${name}`
      : currentSavedProfileId ? `Unsaved changes: ${name}` : 'Unsaved reader profile';
  const summary = populated
    ? `${draft.subtopics.filter(topic => topic.name).length} subtopic(s). ${draft.summary || 'No summary added.'}`
    : 'Load, generate, or edit a reader profile to get started.';
  document.querySelectorAll('.propagation-draft-state').forEach(element => {
    element.textContent = advancedProfileJsonDirty ? `${state} (JSON edits not applied)` : state;
  });
  document.querySelectorAll('.propagation-draft-summary').forEach(element => {
    element.textContent = summary.length > 80 ? `${summary.slice(0, 77)}...` : summary;
    element.title = summary;
  });
  document.getElementById('propagationOverviewSummary').textContent = populated
    ? draft.summary || 'No summary added.'
    : 'Load, generate, or edit a reader profile to get started.';
  renderInterestBar(document.getElementById('propagationInterestBar'), draft.subtopics, { editable: true });
  renderInsightCards(document.getElementById('propagationInsightCards'), draft, { interactive: true });
  renderProfileScopeSummary(draft);
  autosizeSummaryInput();
}

function renderProfileScopeSummary(profile) {
  const status = document.getElementById('propagationProfileScopeSummary');
  if (!status) return;
  const libraries = Array.isArray(profile.libraryCodes) ? profile.libraryCodes : [];
  const collections = Array.isArray(profile.collectionCodes) ? profile.collectionCodes : [];
  if (!collections.length) {
    status.textContent = 'No collection scope assigned. Choose collection code(s) before generating recommendations.';
    return;
  }
  status.textContent =
    `Profile scope — Libraries: ${libraries.length ? libraries.join(', ') : 'all'} · Collections: ${collections.join(', ')}`;
}

function updatePropagationMixSummary() {
  const categories = ['Recent', 'Forthcoming', 'Foundational', 'Gaps'];
  const values = categories.map(category =>
    document.getElementById(`propagation${category}Percent`).value || '0'
  );
  const summary = document.getElementById('propagationMixSummary');
  summary.textContent = values.every(value => value === values[0])
    ? `(${values[0]}% each)` : `(${values.map(value => `${value}%`).join(' / ')})`;
  summary.title = categories.map((category, index) => `${category}: ${values[index]}%`).join(', ');
  renderRecommendationMix();
  scheduleFrameHeightUpdate();
}

function setPropagationStatus(message, isError = false, statusId = 'propagationRecommendationStatus') {
  const status = document.getElementById(statusId);
  if (!status) return;
  status.textContent = message;
  status.style.color = isError
    ? 'var(--error-color, #ef4444)'
    : 'var(--text-secondary)';
  scheduleFrameHeightUpdate();
}

function displayValue(value) {
  if (value === undefined || value === null || value === '') return '—';
  return String(value);
}

function appendCells(row, values) {
  for (const value of values) {
    row.insertCell().textContent = displayValue(value);
  }
}

function renderEmptyRow(tbody, colSpan, message) {
  const cell = tbody.insertRow().insertCell();
  cell.colSpan = colSpan;
  cell.textContent = message;
  cell.style.textAlign = 'center';
  cell.style.color = 'var(--text-secondary)';
}

function renderInsightCards(container, profile, { interactive = false } = {}) {
  container.replaceChildren();
  for (const field of PROFILE_LIST_FIELDS) {
    const entries = (Array.isArray(profile && profile[field.key]) ? profile[field.key] : [])
      .map(entry => String(entry).trim()).filter(Boolean);
    if (!entries.length) continue;
    const group = createInterestNode('section', `propagation-insight-group ${field.cardClass}`);
    group.append(createInterestNode('h4', 'propagation-insight-heading', `${field.label} (${entries.length})`));
    const grid = createInterestNode('div', 'propagation-insight-grid');
    entries.forEach(text => {
      const card = createInterestNode(interactive ? 'button' : 'div', 'propagation-insight-card', text);
      if (interactive) {
        card.type = 'button';
        card.title = 'Edit this entry';
        card.addEventListener('click', () => {
          const index = Array.from(
            document.querySelectorAll(`#${field.id} [data-profile-list-row] textarea`)
          ).findIndex(input => input.value.trim() === text);
          const target = document.querySelectorAll(`#${field.id} [data-profile-list-row] textarea`)[index];
          if (target) revealPropagationElement(target);
        });
      }
      grid.append(card);
    });
    group.append(grid);
    container.append(group);
  }
}

function renderProfile(profile) {
  const data = profile || {};
  document.getElementById('propagationProfileSummary').textContent = data.summary || 'No summary returned.';

  const subtopicsBody = document.getElementById('propagationSubtopicsBody');
  subtopicsBody.replaceChildren();
  const subtopics = Array.isArray(data.subtopics) ? data.subtopics : [];
  renderInterestBar(document.getElementById('propagationProfileUsedBar'), subtopics);
  if (subtopics.length === 0) {
    renderEmptyRow(subtopicsBody, 3, 'No subtopics returned.');
  }
  for (const subtopic of subtopics) {
    appendCells(subtopicsBody.insertRow(), [subtopic.name, subtopic.percent, subtopic.description]);
  }

  renderInsightCards(document.getElementById('propagationProfileLists'), data);
}

function createProfileLabel(text, control) {
  const label = document.createElement('label');
  label.textContent = text;
  label.appendChild(control);
  return label;
}

function addProfileSubtopicRow(subtopic = {}) {
  const row = document.createElement('div');
  row.className = 'propagation-profile-row';
  row.dataset.profileSubtopicRow = 'true';

  const name = document.createElement('input');
  name.type = 'text';
  name.maxLength = 100;
  name.value = typeof subtopic.name === 'string' ? subtopic.name : '';
  name.setAttribute('aria-label', 'Subtopic name');

  const percent = document.createElement('input');
  percent.type = 'number';
  percent.min = '1';
  percent.max = '100';
  percent.step = '1';
  percent.value = subtopic.percent !== undefined && subtopic.percent !== null &&
    subtopic.percent !== '' && Number.isFinite(Number(subtopic.percent))
    ? String(subtopic.percent)
    : '';
  percent.setAttribute('aria-label', 'Subtopic percentage');

  const description = document.createElement('textarea');
  description.rows = 2;
  description.maxLength = 500;
  description.value = typeof subtopic.description === 'string' ? subtopic.description : '';
  description.setAttribute('aria-label', 'Subtopic description');

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'action-btn secondary propagation-remove-profile-row';
  remove.textContent = 'Remove';
  remove.setAttribute('aria-label', 'Remove subtopic');

  row.append(
    createProfileLabel('Subtopic name', name),
    createProfileLabel('Percent', percent),
    createProfileLabel('Description', description),
    remove
  );
  document.getElementById('propagationProfileSubtopicsEditor').appendChild(row);
  return row;
}

function addProfileListRow(containerId, value = '') {
  const row = document.createElement('div');
  row.className = 'propagation-profile-row propagation-profile-list-row';
  row.dataset.profileListRow = 'true';

  const input = document.createElement('textarea');
  input.rows = 2;
  input.maxLength = 500;
  input.value = typeof value === 'string' ? value : '';
  input.setAttribute('aria-label', 'Profile entry');

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'action-btn secondary propagation-remove-profile-row';
  remove.textContent = 'Remove';
  remove.setAttribute('aria-label', 'Remove profile entry');

  row.append(createProfileLabel('Entry', input), remove);
  document.getElementById(containerId).appendChild(row);
  return row;
}

function getProfileDraft() {
  const subtopics = Array.from(
    document.querySelectorAll('#propagationProfileSubtopicsEditor [data-profile-subtopic-row]')
  ).map(row => {
    const [nameInput, percentInput, descriptionInput] = row.querySelectorAll('input, textarea');
    const percentValue = percentInput.value.trim();
    return {
      name: nameInput.value.trim(),
      percent: percentValue && Number.isFinite(Number(percentValue)) ? Number(percentValue) : null,
      description: descriptionInput.value.trim()
    };
  });

  const profile = {
    summary: document.getElementById('propagationProfileSummaryInput').value.trim(),
    subtopics,
    libraryCodes: profileScope.libraryCodes.slice(),
    collectionCodes: profileScope.collectionCodes.slice()
  };
  for (const field of PROFILE_LIST_FIELDS) {
    profile[field.key] = Array.from(
      document.querySelectorAll(`#${field.id} [data-profile-list-row] textarea`),
      input => input.value.trim()
    ).filter(Boolean);
  }
  return profile;
}

function validateProfileData(profile) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    throw new Error('Reader profile must be a JSON object.');
  }
  if (profile.summary !== undefined && typeof profile.summary !== 'string') {
    throw new Error('Reader profile summary must be text.');
  }
  if (typeof profile.summary === 'string' && profile.summary.length > 2000) {
    throw new Error('Reader profile summary must be 2,000 characters or fewer.');
  }
  if (!Array.isArray(profile.subtopics)) {
    throw new Error('Add at least one subtopic with a name and percentage.');
  }
  const populatedSubtopics = profile.subtopics.filter(subtopic => {
    if (!subtopic || typeof subtopic !== 'object' || Array.isArray(subtopic)) return true;
    const hasName = typeof subtopic.name === 'string' && subtopic.name.trim();
    const hasDescription = typeof subtopic.description === 'string' && subtopic.description.trim();
    const hasPercent = subtopic.percent !== undefined && subtopic.percent !== null && subtopic.percent !== '';
    return hasName || hasDescription || hasPercent;
  });
  const subtopics = populatedSubtopics.map((subtopic, index) => {
    if (!subtopic || typeof subtopic !== 'object' || Array.isArray(subtopic)) {
      throw new Error(`Subtopic ${index + 1} must be an object.`);
    }
    const name = typeof subtopic.name === 'string' ? subtopic.name.trim() : '';
    const percent = Number(subtopic.percent);
    if (!name) throw new Error(`Enter a name for subtopic ${index + 1}.`);
    if (name.length > 100) throw new Error(`Subtopic ${index + 1} name must be 100 characters or fewer.`);
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
      throw new Error(`Subtopic "${name}" must have a percentage between 1 and 100.`);
    }
    if (subtopic.description !== undefined && typeof subtopic.description !== 'string') {
      throw new Error(`Description for subtopic "${name}" must be text.`);
    }
    if (typeof subtopic.description === 'string' && subtopic.description.length > 500) {
      throw new Error(`Description for subtopic "${name}" must be 500 characters or fewer.`);
    }
    return {
      name,
      percent,
      description: typeof subtopic.description === 'string' ? subtopic.description.trim() : ''
    };
  });
  if (subtopics.length === 0) throw new Error('Add at least one subtopic.');

  const result = { summary: (profile.summary || '').trim(), subtopics };
  for (const field of ['libraryCodes', 'collectionCodes']) {
    const codes = profile[field] === undefined ? [] : profile[field];
    if (!Array.isArray(codes) || codes.some(code => typeof code !== 'string')) {
      throw new Error(`${field} must be an array of text codes.`);
    }
    if (codes.length > 100 || codes.some(code => code.trim().length > 50)) {
      throw new Error(`${field} must contain at most 100 codes, each 50 characters or fewer.`);
    }
    result[field] = [...new Set(codes.map(code => code.trim()).filter(Boolean))];
  }
  for (const field of PROFILE_LIST_FIELDS) {
    const values = profile[field.key] === undefined ? [] : profile[field.key];
    if (!Array.isArray(values) || values.some(value => typeof value !== 'string')) {
      throw new Error(`${field.key} must be an array of text entries.`);
    }
    if (values.some(value => value.length > 500)) {
      throw new Error(`${field.key} entries must be 500 characters or fewer.`);
    }
    result[field.key] = values.map(value => value.trim()).filter(Boolean);
  }
  return result;
}

function renderProfileEditor(profile) {
  const data = profile && typeof profile === 'object' ? profile : {};
  setProfileScope({
    libraryCodes: Array.isArray(data.libraryCodes) ? data.libraryCodes : [],
    collectionCodes: Array.isArray(data.collectionCodes) ? data.collectionCodes : []
  });
  document.getElementById('propagationProfileSummaryInput').value =
    typeof data.summary === 'string' ? data.summary : '';

  const subtopicsEditor = document.getElementById('propagationProfileSubtopicsEditor');
  subtopicsEditor.replaceChildren();
  const subtopics = Array.isArray(data.subtopics) ? data.subtopics : [];
  for (const subtopic of subtopics) addProfileSubtopicRow(subtopic);
  if (subtopics.length === 0) addProfileSubtopicRow();

  for (const field of PROFILE_LIST_FIELDS) {
    const container = document.getElementById(field.id);
    container.replaceChildren();
    const entries = Array.isArray(data[field.key]) ? data[field.key] : [];
    for (const entry of entries) addProfileListRow(field.id, entry);
  }
  syncProfileJsonFromEditor();
}

function syncProfileJsonFromEditor() {
  document.getElementById('propagationProfileJson').value = JSON.stringify(getProfileDraft(), null, 2);
  document.getElementById('propagationProfileJsonStatus').textContent = '';
  document.getElementById('propagationProfileJsonStatus').style.color = 'var(--text-secondary)';
  advancedProfileJsonDirty = false;
  updateProfilePreview();
  scheduleFrameHeightUpdate();
}

function applyAdvancedProfileJson() {
  const status = document.getElementById('propagationProfileJsonStatus');
  try {
    const profile = validateProfileData(JSON.parse(document.getElementById('propagationProfileJson').value));
    renderProfileEditor(profile);
    status.textContent = 'JSON applied to the structured editor.';
    status.style.color = 'var(--text-secondary)';
  } catch (error) {
    status.textContent = error.message;
    status.style.color = 'var(--error-color, #ef4444)';
  } finally {
    scheduleFrameHeightUpdate();
  }
}

function setSavedProfileStatus(message, isError = false) {
  const status = document.getElementById('propagationSavedProfileStatus');
  status.textContent = message;
  status.style.color = isError ? 'var(--error-color, #ef4444)' : 'var(--text-secondary)';
  scheduleFrameHeightUpdate();
}

async function readApiJson(response, fallbackMessage) {
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new Error((data && (data.error || data.detail)) || `${fallbackMessage} (status ${response.status}).`);
  }
  return data;
}

async function initializePropagationPrompts() {
  const profileStatus = document.getElementById('propagationProfilePromptStatus');
  const recommendationStatus = document.getElementById('propagationRecommendationPromptStatus');
  try {
    const data = await readApiJson(
      await fetch(`${propagationApiUrl}/prompts`),
      'Could not load default prompts'
    );
    if (typeof data.profilePrompt !== 'string' || typeof data.recommendationPrompt !== 'string') {
      throw new Error('The prompt-defaults endpoint returned an unexpected response.');
    }
    document.getElementById('propagationProfilePrompt').value = data.profilePrompt;
    document.getElementById('propagationRecommendationPrompt').value = data.recommendationPrompt;
    promptDefaultsLoaded = true;
    profileStatus.textContent = 'Default loaded. Edit this prompt for the current page session.';
    recommendationStatus.textContent = 'Default loaded. Edit this prompt for the current page session.';
  } catch (error) {
    const message = `${error.message} The route defaults will still be used unless you enter a custom prompt.`;
    profileStatus.textContent = message;
    recommendationStatus.textContent = message;
    profileStatus.style.color = 'var(--error-color, #ef4444)';
    recommendationStatus.style.color = 'var(--error-color, #ef4444)';
  } finally {
    scheduleFrameHeightUpdate();
  }
}

function updateSavedProfileButtons() {
  const writeControls = document.querySelectorAll('.propagation-profile-write');
  writeControls.forEach(control => { control.hidden = !canManageSavedProfiles; });
  document.getElementById('propagationSavedProfileName').disabled = !canManageSavedProfiles;
  document.getElementById('propagationSaveProfileBtn').disabled =
    !canManageSavedProfiles || !currentSavedProfileId;
  updateProfilePreview();
  scheduleFrameHeightUpdate();
}

async function refreshSavedProfileList(selectedId = '') {
  const select = document.getElementById('propagationSavedProfileSelect');
  const data = await readApiJson(await fetch('/api/reader-profiles'), 'Could not load saved profiles');
  if (!Array.isArray(data.profiles)) {
    throw new Error('The reader-profile endpoint returned an unexpected response.');
  }

  const placeholder = new Option(
    data.profiles.length ? 'Select a saved profile' : 'No saved profiles',
    ''
  );
  select.replaceChildren(placeholder);
  for (const profile of data.profiles) {
    if (!Number.isSafeInteger(Number(profile.id)) || typeof profile.name !== 'string') continue;
    select.add(new Option(profile.name, String(profile.id)));
  }
  if (selectedId) select.value = String(selectedId);
  setSavedProfileStatus(`${data.profiles.length} saved profile${data.profiles.length === 1 ? '' : 's'} available.`);
}

async function initializeSavedProfiles() {
  try {
    const auth = await readApiJson(await fetch('/api/auth-status'), 'Could not check profile permissions');
    canManageSavedProfiles = auth.authenticated === true && auth.tenancy?.role === 'admin';
    updateSavedProfileButtons();
    await refreshSavedProfileList();
  } catch (error) {
    canManageSavedProfiles = false;
    updateSavedProfileButtons();
    setSavedProfileStatus(error.message, true);
  }
}

async function loadSavedProfile() {
  const id = document.getElementById('propagationSavedProfileSelect').value;
  if (!id) {
    setSavedProfileStatus('Select a saved profile to load.', true);
    return;
  }

  const button = document.getElementById('propagationLoadProfileBtn');
  button.disabled = true;
  setSavedProfileStatus('Loading reader profile...');
  try {
    const data = await readApiJson(await fetch(`/api/reader-profiles/${encodeURIComponent(id)}`), 'Could not load profile');
    if (!data.profile || typeof data.profile !== 'object' || !data.profile.details) {
      throw new Error('The saved profile response is incomplete.');
    }
    currentSavedProfileId = Number(data.profile.id);
    document.getElementById('propagationSavedProfileName').value = data.profile.name;
    renderProfileEditor(data.profile.details);
    savedProfileSnapshot = JSON.stringify({
      name: data.profile.name.trim(), details: getProfileDraft()
    });
    updateSavedProfileButtons();
    setSavedProfileStatus(`Loaded "${data.profile.name}".`);
  } catch (error) {
    setSavedProfileStatus(error.message, true);
  } finally {
    button.disabled = false;
  }
}

function startNewSavedProfile() {
  currentSavedProfileId = null;
  document.getElementById('propagationSavedProfileSelect').value = '';
  document.getElementById('propagationSavedProfileName').value = '';
  renderProfileEditor({});
  updateSavedProfileButtons();
  setSavedProfileStatus('New unsaved profile. Give it a unique name before saving.');
}

async function saveReaderProfile(asNew) {
  const name = document.getElementById('propagationSavedProfileName').value.trim();
  if (!name) {
    setSavedProfileStatus('Enter a name for this reader profile.', true);
    revealPropagationControl('propagationSavedProfileName');
    return;
  }

  if (profileScope.collectionCodes.length === 0) {
    setSavedProfileStatus('Assign at least one collection code to this reader profile before saving.', true);
    revealPropagationControl('propagationCollectionCodeTrigger');
    return;
  }

  const draft = getProfileDraft();
  let details;
  try {
    if (advancedProfileJsonDirty) {
      throw new Error('Apply your advanced JSON changes before saving the profile.');
    }
    details = validateProfileData(draft);
  } catch (error) {
    setSavedProfileStatus(error.message, true);
    revealPropagationControl(advancedProfileJsonDirty
      ? 'propagationProfileJson' : 'propagationProfileSummaryInput');
    return;
  }

  const id = currentSavedProfileId;
  const method = asNew ? 'POST' : 'PUT';
  if (!asNew && !id) {
    setSavedProfileStatus('Load a saved profile or choose Save as New.', true);
    return;
  }

  const buttonId = asNew ? 'propagationSaveNewProfileBtn' : 'propagationSaveProfileBtn';
  const button = document.getElementById(buttonId);
  button.disabled = true;
  setSavedProfileStatus(asNew ? 'Saving new reader profile...' : 'Saving reader profile...');
  try {
    const url = asNew ? '/api/reader-profiles' : `/api/reader-profiles/${encodeURIComponent(id)}`;
    const data = await readApiJson(await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, details })
    }), 'Could not save reader profile');
    if (!data.profile || !Number.isSafeInteger(Number(data.profile.id))) {
      throw new Error('The save response did not include a valid reader profile.');
    }

    currentSavedProfileId = Number(data.profile.id);
    document.getElementById('propagationSavedProfileName').value = data.profile.name;
    document.getElementById('propagationSavedProfileSelect').value = String(currentSavedProfileId);
    savedProfileSnapshot = JSON.stringify({ name: data.profile.name.trim(), details: draft });
    updateSavedProfileButtons();
    try {
      await refreshSavedProfileList(currentSavedProfileId);
      setSavedProfileStatus(asNew
        ? `Saved new reader profile "${data.profile.name}".`
        : `Updated reader profile "${data.profile.name}".`);
    } catch (error) {
      setSavedProfileStatus(
        `${asNew ? 'Saved' : 'Updated'} "${data.profile.name}", but could not refresh the saved-profile list: ${error.message}`,
        true
      );
    }
  } catch (error) {
    setSavedProfileStatus(error.message, true);
  } finally {
    button.disabled = asNew ? !canManageSavedProfiles : !canManageSavedProfiles || !currentSavedProfileId;
  }
}

function renderProportions(proportions) {
  const container = document.getElementById('propagationProportions');
  container.replaceChildren();
  const data = proportions || {};

  const details = [];
  if (data.recentYears !== undefined) {
    details.push(`Recent = published in the last ${data.recentYears} year(s)`);
  }
  if (data.categoryMix && typeof data.categoryMix === 'object') {
    details.push(`Category mix: ${Object.entries(data.categoryMix)
      .map(([key, percent]) => `${key} ${percent}%`).join(', ')}`);
  }
  if (Array.isArray(data.subtopics)) {
    details.push(`Subtopics: ${data.subtopics
      .map(entry => `${entry.name} ${entry.percent}%`).join(', ')}`);
  }

  if (details.length === 0) {
    container.textContent = 'No proportions returned.';
    return;
  }
  const list = document.createElement('ul');
  for (const detail of details) {
    const item = document.createElement('li');
    item.textContent = detail;
    list.appendChild(item);
  }
  container.appendChild(list);
}

function renderTitles(titles) {
  const container = document.getElementById('propagationTitleCards');
  container.replaceChildren();
  const rows = Array.isArray(titles) ? titles : [];
  document.getElementById('propagationTitlesHeading').textContent = `Recommended Titles (${rows.length})`;
  if (rows.length === 0) {
    container.append(createInterestNode('p', 'propagation-title-empty', 'No titles returned.'));
    return;
  }
  for (const title of rows) {
    const card = createInterestNode('article', 'propagation-title-card');
    const category = String(title.category || '').trim().toLowerCase().replace(/[^a-z]+/g, '');
    const categoryClass = {
      recent: 'category-recent',
      forthcoming: 'category-forthcoming',
      foundational: 'category-foundational',
      gap: 'category-gaps',
      gaps: 'category-gaps',
      collectiongap: 'category-gaps',
      collectiongaps: 'category-gaps'
    }[category];
    if (categoryClass) card.className += ` ${categoryClass}`;
    card.append(createInterestNode('h4', 'propagation-title-name', displayValue(title.title)));
    if (title.author) card.append(createInterestNode('p', 'propagation-title-author', String(title.author)));

    const metadata = createInterestNode('dl', 'propagation-title-metadata');
    [
      ['ISBN', title.isbn],
      ['Category', title.category],
      ['Subtopic', title.subtopic],
      ['Published', title.publicationDate]
    ].forEach(([label, value]) => {
      if (value === undefined || value === null || value === '') return;
      metadata.append(
        createInterestNode('dt', '', label),
        createInterestNode('dd', '', String(value))
      );
    });
    if (metadata.children.length) card.append(metadata);
    if (title.rationale) {
      const rationale = createInterestNode('p', 'propagation-title-rationale');
      rationale.append(createInterestNode('strong', '', 'Why it fits: '));
      rationale.append(document.createTextNode(String(title.rationale)));
      card.append(rationale);
    }
    container.append(card);
  }
}

const RECOMMENDATION_MIX_FIELDS = [
  { id: 'propagationRecentPercent', label: 'Recent', key: 'recent', colour: '#1d6fa5' },
  { id: 'propagationForthcomingPercent', label: 'Forthcoming', key: 'forthcoming', colour: '#7b3fa0' },
  { id: 'propagationFoundationalPercent', label: 'Foundational', key: 'foundational', colour: '#2f7d32' },
  { id: 'propagationGapsPercent', label: 'Collection gaps', key: 'gaps', colour: '#b4531a' }
];

function getRecommendationMix() {
  return RECOMMENDATION_MIX_FIELDS.map(field => {
    const value = Number(document.getElementById(field.id).value);
    return { ...field, value: Number.isFinite(value) ? Math.min(Math.max(value, 0), 100) : 0 };
  });
}

function renderRecommendationMix() {
  const container = document.getElementById('propagationCategoryMixBar');
  if (!container) return;
  container.replaceChildren();
  const mix = getRecommendationMix();
  const total = mix.reduce((sum, item) => sum + item.value, 0);
  if (total <= 0) {
    container.append(createInterestNode('p', 'propagation-interest-note',
      'All category weights are zero. Set at least one weight to generate recommendations.'));
    return;
  }

  const instructions = createInterestNode('p', 'propagation-mix-instructions',
    'Adjust the mix by dragging a boundary or focusing it and using the arrow keys. Values are relative weights.');
  const bar = createInterestNode('div', 'propagation-interest-bar propagation-mix-bar');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Recommendation category mix, shown proportionally');
  mix.forEach((item, index) => {
    const share = item.value / total * 100;
    const segment = createInterestNode('div', 'propagation-interest-segment propagation-mix-segment');
    segment.style.width = `${share}%`;
    segment.style.background = item.colour;
    segment.title = `${item.label}: ${item.value} weight (${share.toFixed(1)}% of display)`;
    if (share >= 9) segment.append(createInterestNode('span', 'propagation-interest-label',
      share >= 18 ? `${item.label} ${item.value}` : String(item.value)));
    bar.append(segment);
  });

  let cumulative = 0;
  mix.slice(0, -1).forEach((item, boundary) => {
    cumulative += item.value / total * 100;
    const next = mix[boundary + 1];
    if (item.value + next.value === 0) return;
    const handle = createInterestNode('div', 'propagation-interest-handle propagation-mix-handle');
    handle.style.left = `${cumulative}%`;
    handle.tabIndex = 0;
    handle.setAttribute('role', 'slider');
    handle.setAttribute('aria-orientation', 'horizontal');
    handle.setAttribute('aria-label', `Boundary between ${item.label} and ${next.label}`);
    handle.setAttribute('aria-valuemin', '0');
    handle.setAttribute('aria-valuemax', String(item.value + next.value));
    handle.setAttribute('aria-valuenow', String(item.value));
    handle.setAttribute('aria-valuetext', `${item.label} ${item.value}, ${next.label} ${next.value}`);
    handle.addEventListener('pointerdown', event => startRecommendationMixDrag(event, bar, mix, total, boundary));
    handle.addEventListener('keydown', event => adjustRecommendationMix(event, mix, boundary));
    bar.append(handle);
  });

  const legend = createInterestNode('ul', 'propagation-interest-legend');
  mix.forEach(item => {
    const entry = createInterestNode('li');
    const swatch = createInterestNode('span', 'propagation-interest-swatch');
    swatch.style.background = item.colour;
    entry.append(swatch, createInterestNode('span', '', `${item.label}: ${item.value}`));
    legend.append(entry);
  });
  container.append(instructions, bar, legend);
}

function setRecommendationMixBoundary(mix, boundary, leftValue) {
  const pairTotal = mix[boundary].value + mix[boundary + 1].value;
  const left = Math.min(Math.max(Math.round(leftValue), 0), pairTotal);
  document.getElementById(mix[boundary].id).value = String(left);
  document.getElementById(mix[boundary + 1].id).value = String(pairTotal - left);
  updatePropagationMixSummary();
}

function adjustRecommendationMix(event, mix, boundary) {
  const step = event.shiftKey ? 5 : 1;
  let value;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') value = mix[boundary].value - step;
  else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') value = mix[boundary].value + step;
  else if (event.key === 'Home') value = 0;
  else if (event.key === 'End') value = mix[boundary].value + mix[boundary + 1].value;
  else return;
  event.preventDefault();
  setRecommendationMixBoundary(mix, boundary, value);
  const handles = document.getElementById('propagationCategoryMixBar').querySelectorAll('[role="slider"]');
  if (handles[boundary]) handles[boundary].focus();
}

function startRecommendationMixDrag(event, bar, mix, total, boundary) {
  event.preventDefault();
  const startX = event.clientX;
  const startLeft = mix[boundary].value;
  const pairTotal = mix[boundary].value + mix[boundary + 1].value;
  const width = bar.getBoundingClientRect().width || 1;
  const onMove = moveEvent => {
    const delta = Math.round((moveEvent.clientX - startX) / width * total);
    setRecommendationMixBoundary(mix, boundary, startLeft + delta);
  };
  const onUp = () => {
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    document.removeEventListener('pointercancel', onUp);
    scheduleFrameHeightUpdate();
  };
  if (pairTotal > 0) {
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  }
}

function renderRemoved(removed) {
  const tbody = document.getElementById('propagationRemovedBody');
  tbody.replaceChildren();
  const rows = Array.isArray(removed) ? removed : [];
  document.getElementById('propagationRemovedHeading').textContent = `Removed as Already Held (${rows.length})`;
  if (rows.length === 0) {
    renderEmptyRow(tbody, 4, 'No recommendations were already held.');
    return;
  }
  for (const title of rows) {
    appendCells(tbody.insertRow(), [title.isbn, title.title, title.author, title.matchedBy]);
  }
}

function renderResults(data) {
  const titleCount = Array.isArray(data.titles) ? data.titles.length : 0;
  const removedCount = Array.isArray(data.removedAsHeld) ? data.removedAsHeld.length : 0;
  const model = data.model || document.getElementById('propagationRecommendationModel').value;
  const evidence = data.evidenceSummary;
  const evidenceNote = evidence
    ? ` (profile evidence: ${displayValue(evidence.copiesInCollection)} copies, ${displayValue(evidence.recentTitlesAnalysed)} recently-borrowed titles and ${displayValue(evidence.authorsAnalysed)} authors over ${displayValue(evidence.recentMonths)} months)`
    : '';
  document.getElementById('propagationSummary').textContent =
    `Model ${displayValue(model)} · ` +
    `Collection ${displayValue(data.collectionCode)} · Library ${data.libraryCode || 'all'} · ` +
    `${displayValue(data.topTitlesAnalysed)} top titles and ${displayValue(data.topAuthorsAnalysed)} top authors analysed${evidenceNote} · ` +
    `${titleCount} of ${displayValue(data.requestedTitleCount)} titles returned · ${removedCount} removed as held`;

  renderProfile(data.readerProfile);
  renderProportions(data.proportionsUsed);
  renderTitles(data.titles);
  document.getElementById('propagationRecommendedTitles').hidden = false;
  renderRemoved(data.removedAsHeld);
  lastTitles = Array.isArray(data.titles) ? data.titles : [];
  lastCollectionCode = data.collectionCode || '';
  resetSaveState();
  document.getElementById('propagationResults').hidden = false;
}

function setSaveStatus(message, isError = false) {
  const status = document.getElementById('propagationSaveStatus');
  status.textContent = message;
  status.style.color = isError
    ? 'var(--error-color, #ef4444)'
    : 'var(--text-secondary)';
  scheduleFrameHeightUpdate();
}

function resetSaveState() {
  savedListName = '';
  document.getElementById('propagationSaveListBtn').disabled = lastTitles.length === 0;
  document.getElementById('propagationOpenListBtn').hidden = true;
  setSaveStatus('');
}

function defaultListName() {
  const date = new Date().toISOString().slice(0, 10);
  return `Propagation - ${lastCollectionCode || 'titles'} - ${date}`;
}

function clampText(value, max) {
  const text = value === undefined || value === null ? '' : String(value).trim();
  return text.slice(0, max);
}

async function fetchExistingListNames() {
  const response = await fetch('/api/shopping-lists');
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new Error((data && (data.detail || data.error)) || `Could not load existing lists (status ${response.status}).`);
  }
  const rows = Array.isArray(data.rows) ? data.rows : [];
  return new Set(rows.map(row => String(row.name || '').trim().toLowerCase()));
}

function promptForListName(existingNames) {
  let suggestion = defaultListName();
  let message = 'Enter a name for the new acquisitions list:';
  for (;;) {
    const input = window.prompt(message, suggestion);
    if (input === null) return null;
    const name = input.trim();
    suggestion = input;
    if (!name) {
      message = 'The list name cannot be empty. Enter a name for the new acquisitions list:';
    } else if (name.length > SHOPPING_LIST_NAME_MAX) {
      message = `The list name must be ${SHOPPING_LIST_NAME_MAX} characters or fewer. Enter a shorter name:`;
    } else if (existingNames.has(name.toLowerCase())) {
      message = `A list named "${name}" already exists. Choose a different name:`;
    } else {
      return name;
    }
  }
}

async function saveTitlesAsList() {
  if (lastTitles.length === 0 || savedListName) return;
  const button = document.getElementById('propagationSaveListBtn');
  button.disabled = true;

  try {
    setSaveStatus('Checking existing lists...');
    const existingNames = await fetchExistingListNames();
    const name = promptForListName(existingNames);
    if (name === null) {
      setSaveStatus('');
      button.disabled = false;
      return;
    }

    const items = lastTitles
      .map(title => ({
        isbn: clampText(title.isbn, 50),
        title: clampText(title.title, 255),
        author: clampText(title.author, 255)
      }))
      .filter(item => item.isbn || item.title || item.author);
    if (items.length === 0) {
      setSaveStatus('There are no titles with an ISBN, title, or author to save.', true);
      button.disabled = false;
      return;
    }

    setSaveStatus('Saving...');
    const response = await fetch('/api/shopping-lists/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, items })
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = response.status === 403
        ? 'Admin access is required to save acquisitions lists.'
        : (data && (data.detail || data.error)) || `Save failed with status ${response.status}.`;
      setSaveStatus(detail, true);
      button.disabled = false;
      return;
    }

    savedListName = name;
    const inserted = data && Number.isFinite(data.inserted) ? data.inserted : items.length;
    setSaveStatus(`Saved ${inserted} title${inserted === 1 ? '' : 's'} to list "${name}".`);
    document.getElementById('propagationOpenListBtn').hidden = false;
    scheduleFrameHeightUpdate();
  } catch (error) {
    setSaveStatus(`Save failed: ${error.message}`, true);
    button.disabled = false;
  }
}

function openSavedList() {
  if (!savedListName) return;
  const encoded = encodeURIComponent(savedListName);
  if (isPropagationEmbedded()) {
    window.parent.postMessage({
      type: 'embedded-tab-navigation',
      interfaceName: 'appdata',
      sectionId: 'appDataShoppingListDetailSection',
      src: `/shopping-list-detail.html?list=${encoded}&embed=1`,
    }, window.location.origin);
    return;
  }
  window.location.href = `/shopping-list-detail.html?list=${encoded}`;
}

function showRawJson(value) {
  lastRawJson = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  document.getElementById('propagationRawJson').textContent = lastRawJson;
  document.getElementById('propagationCopyStatus').textContent = '';
  document.getElementById('propagationRawDetails').hidden = false;
}

function readNumberInput(id) {
  const value = document.getElementById(id).value.trim();
  if (!value) return undefined;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : undefined;
}

function selectedValues(select) {
  return Array.from(select.selectedOptions, option => option.value);
}

async function fetchCodeOptions(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Request failed with status ${response.status}.`);
  }

  const values = await response.json();
  if (!Array.isArray(values)) {
    throw new Error('The code-list endpoint returned an unexpected response.');
  }
  return [...new Set(values
    .filter(value => typeof value === 'string')
    .map(value => value.trim())
    .filter(Boolean))];
}

function populateCodeSelect(select, values, previousValues = [], preserveMissing = false) {
  const previous = new Set(previousValues.map(value => value.toLowerCase()));
  const options = [...values];
  if (preserveMissing) {
    const present = new Set(options.map(value => value.toLowerCase()));
    for (const value of previousValues) {
      if (!present.has(value.toLowerCase())) {
        options.push(value);
        present.add(value.toLowerCase());
      }
    }
  }
  select.replaceChildren(...options.map(value => {
    const option = new Option(value, value);
    option.selected = previous.has(value.toLowerCase());
    return option;
  }));
  refreshPropagationCodeDropdown(select, true);
}

function setProfileScope(scope) {
  profileScope = {
    libraryCodes: Array.isArray(scope.libraryCodes) ? [...new Set(scope.libraryCodes.filter(code => typeof code === 'string').map(code => code.trim()).filter(Boolean))] : [],
    collectionCodes: Array.isArray(scope.collectionCodes) ? [...new Set(scope.collectionCodes.filter(code => typeof code === 'string').map(code => code.trim()).filter(Boolean))] : []
  };
  const librarySelect = document.getElementById('propagationLibraryCode');
  const collectionSelect = document.getElementById('propagationCollectionCode');
  if (!profileCodeOptionsLoaded || librarySelect.disabled) {
    pendingProfileScope = { ...profileScope };
    updateProfilePreview();
    return;
  }
  populateCodeSelect(
    librarySelect,
    Array.from(librarySelect.options, option => option.value),
    profileScope.libraryCodes,
    true
  );
  const collectionCodes = profileScope.collectionCodes.slice();
  pendingProfileScope = null;
  return loadPropagationCollections(collectionCodes, true);
}

function refreshPropagationCodeDropdown(select, rebuild = false) {
  const dropdown = propagationCodeDropdowns.get(select.id);
  if (dropdown) dropdown.refresh(rebuild);
  scheduleFrameHeightUpdate();
}

function enhancePropagationCodeSelect(select, label, placeholder) {
  const wrapper = document.createElement('div');
  wrapper.className = 'propagation-code-dropdown';
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.id = `${select.id}Trigger`;
  trigger.className = 'propagation-code-trigger';
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-describedby', select.getAttribute('aria-describedby'));
  const text = document.createElement('span');
  const arrow = document.createElement('span');
  arrow.textContent = '\u25be';
  arrow.setAttribute('aria-hidden', 'true');
  trigger.append(text, arrow);
  const options = document.createElement('div');
  options.id = `${select.id}Options`;
  options.className = 'propagation-code-options';
  options.setAttribute('role', 'group');
  options.setAttribute('aria-label', label);
  options.hidden = true;
  trigger.setAttribute('aria-controls', options.id);
  wrapper.append(trigger, options);
  select.insertAdjacentElement('afterend', wrapper);
  document.querySelector(`label[for="${select.id}"]`).htmlFor = trigger.id;
  select.hidden = true;

  const close = () => {
    options.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    scheduleFrameHeightUpdate();
  };
  const open = () => {
    if (select.disabled) return;
    options.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    scheduleFrameHeightUpdate();
  };
  const refresh = rebuild => {
    if (rebuild) {
      options.replaceChildren(...Array.from(select.options, option => {
        const entry = document.createElement('label');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = option.value;
        checkbox.addEventListener('change', () => {
          option.selected = checkbox.checked;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        entry.append(checkbox, document.createTextNode(option.textContent));
        return entry;
      }));
    }
    const selected = selectedValues(select);
    const selectedSet = new Set(selected);
    options.querySelectorAll('input').forEach(checkbox => {
      checkbox.checked = selectedSet.has(checkbox.value);
      checkbox.disabled = select.disabled;
    });
    const fullText = selected.length ? selected.join(', ') : placeholder;
    text.textContent = selected.length > 2
      ? `${selected.slice(0, 2).join(', ')} +${selected.length - 2} more`
      : fullText;
    trigger.title = fullText;
    trigger.setAttribute('aria-label', `${label}: ${fullText}`);
    trigger.disabled = select.disabled;
    if (select.disabled) close();
  };
  trigger.addEventListener('click', () => options.hidden ? open() : close());
  wrapper.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      close();
      trigger.focus();
      event.preventDefault();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    open();
    const inputs = Array.from(options.querySelectorAll('input:not(:disabled)'));
    const index = inputs.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? inputs.length - 1
      : event.key === 'ArrowDown' ? (index + 1) % inputs.length
        : (index <= 0 ? inputs.length : index) - 1;
    if (inputs[next]) inputs[next].focus();
  });
  document.addEventListener('pointerdown', event => {
    if (!wrapper.contains(event.target)) close();
  });
  wrapper.addEventListener('focusout', event => {
    if (!wrapper.contains(event.relatedTarget)) close();
  });
  select.addEventListener('change', () => refresh(false));
  propagationCodeDropdowns.set(select.id, { refresh });
  refresh(true);
}

function initializePropagationDropdowns() {
  enhancePropagationCodeSelect(
    document.getElementById('propagationLibraryCode'), 'Library codes', 'All libraries'
  );
  enhancePropagationCodeSelect(
    document.getElementById('propagationCollectionCode'), 'Collection codes (required)', 'Select collections'
  );
}

function initializePropagationScopeListeners() {
  document.getElementById('propagationLibraryCode').addEventListener('change', () => {
    loadPropagationCollections();
  });
}

async function loadPropagationCollections(preferredCollectionCodes = null, preserveProfileScope = false) {
  const select = document.getElementById('propagationCollectionCode');
  const status = document.getElementById('propagationCollectionStatus');
  const requestId = ++collectionCodesRequestId;
  const previousValues = preferredCollectionCodes === null
    ? selectedValues(select) : preferredCollectionCodes;
  const libraryCodes = selectedValues(document.getElementById('propagationLibraryCode'));
  const query = libraryCodes.length > 0
    ? `?libraryCode=${encodeURIComponent(libraryCodes.join(','))}`
    : '';

  select.disabled = true;
  refreshPropagationCodeDropdown(select);
  status.textContent = 'Loading collection codes...';
  status.style.color = 'var(--text-secondary)';

  try {
    const collectionCodes = await fetchCodeOptions(`/api/collection-codes${query}`);
    if (requestId !== collectionCodesRequestId) return;

    populateCodeSelect(select, collectionCodes, previousValues, preserveProfileScope);
    select.disabled = select.options.length === 0;
    const unavailableCodes = preserveProfileScope
      ? previousValues.filter(code => !collectionCodes.some(available => available.toLowerCase() === code.toLowerCase()))
      : [];
    status.textContent = unavailableCodes.length > 0
      ? `Some saved collection codes are not in the current options (${unavailableCodes.join(', ')}); the profile scope is preserved.`
      : collectionCodes.length > 0
        ? `${collectionCodes.length} collections available. Select one or more.`
        : 'No collections are available for the selected libraries.';
  } catch (error) {
    if (requestId !== collectionCodesRequestId) return;
    select.replaceChildren();
    select.disabled = true;
    refreshPropagationCodeDropdown(select, true);
    status.textContent = `Could not load collection codes: ${error.message}`;
    status.style.color = 'var(--error-color, #ef4444)';
  } finally {
    if (requestId === collectionCodesRequestId) refreshPropagationCodeDropdown(select);
  }
}

async function initializePropagationCodeSelects() {
  const librarySelect = document.getElementById('propagationLibraryCode');
  const libraryStatus = document.getElementById('propagationLibraryStatus');
  const collectionStatus = document.getElementById('propagationCollectionStatus');

  try {
    const libraryCodes = await fetchCodeOptions('/api/library-codes');
    const initialScope = pendingProfileScope;
    populateCodeSelect(
      librarySelect,
      libraryCodes,
      initialScope ? initialScope.libraryCodes : [],
      Boolean(initialScope)
    );
    librarySelect.disabled = false;
    profileCodeOptionsLoaded = true;
    if (initialScope) pendingProfileScope = null;
    refreshPropagationCodeDropdown(librarySelect);
    libraryStatus.textContent = libraryCodes.length > 0
      ? `${libraryCodes.length} libraries available. Leave unselected to include all libraries.`
      : 'No library codes are available; collection codes will include all libraries.';
    await loadPropagationCollections(initialScope ? initialScope.collectionCodes : null, Boolean(initialScope));
  } catch (error) {
    librarySelect.replaceChildren();
    librarySelect.disabled = true;
    refreshPropagationCodeDropdown(librarySelect, true);
    libraryStatus.textContent = `Could not load library codes: ${error.message}`;
    libraryStatus.style.color = 'var(--error-color, #ef4444)';
    collectionStatus.textContent = 'Collection codes cannot be loaded until library-code loading succeeds.';
    collectionStatus.style.color = 'var(--error-color, #ef4444)';
  }
  scheduleFrameHeightUpdate();
}

function buildRequestBody(action) {
  const body = {
    action,
    topTitleCount: readNumberInput('propagationTopTitleCount')
  };

  if (action === 'profile') {
    const libraryCodes = selectedValues(document.getElementById('propagationLibraryCode'));
    body.collectionCode = selectedValues(document.getElementById('propagationCollectionCode'));
    if (libraryCodes.length > 0) body.libraryCode = libraryCodes;
    body.profileModel = document.getElementById('propagationProfileModel').value;
    body.topAuthorCount = readNumberInput('propagationTopAuthorCount');
    body.recentMonths = readNumberInput('propagationRecentMonths');
    const prompt = document.getElementById('propagationProfilePrompt').value.trim();
    if (prompt) body.profilePrompt = prompt;
    else if (promptDefaultsLoaded) {
      revealPropagationControl('propagationProfilePrompt');
      throw new Error('Reader-profile prompt cannot be empty.');
    }
    return body;
  }

  body.recommendationModel = document.getElementById('propagationRecommendationModel').value;
  const recommendationPrompt = document.getElementById('propagationRecommendationPrompt').value.trim();
  if (recommendationPrompt) body.recommendationPrompt = recommendationPrompt;
  else if (promptDefaultsLoaded) {
    revealPropagationControl('propagationRecommendationPrompt');
    throw new Error('Recommendation prompt cannot be empty.');
  }
  body.titleCount = readNumberInput('propagationTitleCount');
  body.recentYears = readNumberInput('propagationRecentYears');
  body.categoryMix = {
    recent: readNumberInput('propagationRecentPercent'),
    forthcoming: readNumberInput('propagationForthcomingPercent'),
    foundational: readNumberInput('propagationFoundationalPercent'),
    gaps: readNumberInput('propagationGapsPercent')
  };
  if (advancedProfileJsonDirty) {
    revealPropagationControl('propagationProfileJson');
    throw new Error('Apply your advanced JSON changes to the structured editor before generating recommendations.');
  }
  try {
    body.readerProfile = validateProfileData(getProfileDraft());
  } catch (error) {
    revealPropagationControl('propagationProfileSummaryInput');
    throw error;
  }
  if (body.readerProfile.collectionCodes.length === 0) {
    revealPropagationControl('propagationCollectionCodeTrigger');
    throw new Error('Assign at least one collection code to this reader profile before generating recommendations.');
  }
  return body;
}

async function runPropagationStep(event, action) {
  event.preventDefault();
  const statusId = action === 'profile'
    ? 'propagationProfileStatus'
    : 'propagationRecommendationStatus';
  let body;
  try {
    body = buildRequestBody(action);
  } catch (error) {
    setPropagationStatus(error.message, true, statusId);
    return;
  }
  if (action === 'profile' && body.collectionCode.length === 0) {
    setPropagationStatus('Select at least one collection code.', true, statusId);
    document.getElementById('propagationCollectionCodeTrigger').focus();
    return;
  }
  if (action === 'recommendations' && (!body.readerProfile || typeof body.readerProfile !== 'object' || Array.isArray(body.readerProfile))) {
    setPropagationStatus('Enter a reader profile as a JSON object.', true, statusId);
    return;
  }

  const button = document.getElementById(action === 'profile'
    ? 'propagationProfileBtn'
    : 'propagationRecommendationBtn');
  button.disabled = true;
  if (action === 'recommendations') {
    lastTitles = [];
    resetSaveState();
    document.getElementById('propagationResults').hidden = true;
    document.getElementById('propagationRecommendedTitles').hidden = true;
  }
  document.getElementById('propagationRawDetails').hidden = true;

  const startedAt = Date.now();
  const updateElapsed = () => {
    const seconds = Math.floor((Date.now() - startedAt) / 1000);
    const stepLabel = action === 'profile' ? 'Generating reader profile' : 'Generating recommendations';
    setPropagationStatus(`${stepLabel}... ${seconds}s elapsed`, false, statusId);
  };
  updateElapsed();
  const timer = window.setInterval(updateElapsed, 1000);
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), PROPAGATION_TIMEOUT_MS);

  try {
    const response = await fetch(propagationApiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const text = await response.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (_error) {
      data = null;
    }
    showRawJson(data === null ? text : data);

    const seconds = Math.round((Date.now() - startedAt) / 1000);
    if (!response.ok || !data) {
      const detail = (data && (data.detail || data.error)) || `Request failed with status ${response.status}.`;
      setPropagationStatus(`Error (${response.status}) after ${seconds}s: ${detail}`, true, statusId);
      return;
    }

    if (action === 'profile') {
      renderProfileEditor(data.readerProfile);
      currentSavedProfileId = null;
      document.getElementById('propagationSavedProfileSelect').value = '';
      document.getElementById('propagationSavedProfileName').value = '';
      updateSavedProfileButtons();
      setSavedProfileStatus('Generated profile is unsaved. Give it a unique name to save it.');
      lastTitles = [];
      resetSaveState();
      document.getElementById('propagationResults').hidden = true;
      document.getElementById('propagationRecommendedTitles').hidden = true;
      setPropagationStatus(
        `Profile generated using ${displayValue(data.topTitlesAnalysed)} top titles and ${displayValue(data.topAuthorsAnalysed)} top authors in ${seconds}s. Review or edit it before generating recommendations.`,
        false,
        statusId
      );
    } else {
      renderResults(data);
      setPropagationStatus(`Completed in ${seconds}s.`, false, statusId);
    }
  } catch (error) {
    const message = error.name === 'AbortError'
      ? `Request timed out after ${Math.round(PROPAGATION_TIMEOUT_MS / 1000)}s.`
      : `Request failed: ${error.message}`;
    setPropagationStatus(message, true, statusId);
  } finally {
    window.clearInterval(timer);
    window.clearTimeout(timeout);
    button.disabled = false;
    scheduleFrameHeightUpdate();
  }
}

async function copyPropagationJson() {
  const status = document.getElementById('propagationCopyStatus');
  try {
    await navigator.clipboard.writeText(lastRawJson);
    status.textContent = 'Copied.';
  } catch (_error) {
    const range = document.createRange();
    range.selectNodeContents(document.getElementById('propagationRawJson'));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    status.textContent = 'Clipboard unavailable; JSON selected — press Ctrl+C to copy.';
  } finally {
    scheduleFrameHeightUpdate();
  }
}

async function handlePropagationLogout() {
  try {
    const response = await fetch('/api/logout', { method: 'POST' });
    if (response.ok) {
      window.location.href = '/login.html';
      return;
    }
    setPropagationStatus('Logout failed. Please try again.', true);
  } catch (error) {
    setPropagationStatus(`Logout failed: ${error.message}`, true);
  }
}

function navigateFromPropagation() {
  if (isPropagationEmbedded()) {
    window.parent.postMessage({
      type: 'embedded-tab-navigation',
      interfaceName: 'appdata',
      tabId: 'appDataPropagationTitlesBtn',
    }, window.location.origin);
    return;
  }
  window.location.href = '/';
}

document.getElementById('propagationProfileForm').addEventListener('submit', event => runPropagationStep(event, 'profile'));
document.getElementById('propagationRecommendationForm').addEventListener('submit', event => runPropagationStep(event, 'recommendations'));
document.getElementById('propagationProfileStructuredEditor').addEventListener('input', syncProfileJsonFromEditor);
document.getElementById('propagationProfileEditorDetails').addEventListener('toggle', () => {
  autosizeSummaryInput();
  scheduleFrameHeightUpdate();
});
document.getElementById('propagationProfileStructuredEditor').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;

  if (button.id === 'propagationAddSubtopicBtn') {
    addProfileSubtopicRow();
    syncProfileJsonFromEditor();
  } else if (button.classList.contains('propagation-add-profile-item')) {
    addProfileListRow(button.dataset.target);
    syncProfileJsonFromEditor();
  } else if (button.classList.contains('propagation-remove-profile-row')) {
    button.closest('[data-profile-subtopic-row], [data-profile-list-row]').remove();
    syncProfileJsonFromEditor();
  }
});
document.getElementById('propagationProfileJson').addEventListener('input', () => {
  advancedProfileJsonDirty = true;
  const status = document.getElementById('propagationProfileJsonStatus');
  status.textContent = 'JSON edits are not applied yet. Choose Apply JSON before generating recommendations.';
  status.style.color = 'var(--text-secondary)';
  updateProfilePreview();
});
document.getElementById('propagationApplyProfileJsonBtn').addEventListener('click', applyAdvancedProfileJson);
document.getElementById('propagationProfilePrompt').addEventListener('input', () => {
  const status = document.getElementById('propagationProfilePromptStatus');
  status.textContent = promptDefaultsLoaded ? 'Edited prompt will be used for this session.' : status.textContent;
  status.style.color = 'var(--text-secondary)';
});
document.getElementById('propagationRecommendationPrompt').addEventListener('input', () => {
  const status = document.getElementById('propagationRecommendationPromptStatus');
  status.textContent = promptDefaultsLoaded ? 'Edited prompt will be used for this session.' : status.textContent;
  status.style.color = 'var(--text-secondary)';
});
document.getElementById('propagationLoadProfileBtn').addEventListener('click', loadSavedProfile);
document.getElementById('propagationSavedProfileName').addEventListener('input', updateProfilePreview);
document.getElementById('propagationReviewProfileBtn').addEventListener('click', () => {
  revealPropagationControl('propagationProfileSummaryInput');
});
document.getElementById('propagationCategoryMix').addEventListener('input', updatePropagationMixSummary);
document.addEventListener('invalid', event => {
  revealPropagationControl(event.target.id);
}, true);
document.getElementById('propagationNewProfileBtn').addEventListener('click', startNewSavedProfile);
document.getElementById('propagationSaveNewProfileBtn').addEventListener('click', () => saveReaderProfile(true));
document.getElementById('propagationSaveProfileBtn').addEventListener('click', () => saveReaderProfile(false));
document.getElementById('propagationCopyJsonBtn').addEventListener('click', copyPropagationJson);
document.getElementById('propagationSaveListBtn').addEventListener('click', saveTitlesAsList);
document.getElementById('propagationOpenListBtn').addEventListener('click', openSavedList);
document.getElementById('logoutBtn').addEventListener('click', handlePropagationLogout);
document.getElementById('mainMenuBtn').addEventListener('click', navigateFromPropagation);
initializePropagationSizing();
initializePropagationDropdowns();
initializePropagationScopeListeners();
renderProfileEditor({});
updatePropagationMixSummary();
initializePropagationCodeSelects();
initializeSavedProfiles();
initializePropagationPrompts();
scheduleFrameHeightUpdate();
