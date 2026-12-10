// collection-dei.js - Collection -> DEI cross-tab page

let allRows = []; // [{ collection, dei_category, count }]
let allSubjectRows = []; // [{ collection, dei_category, subject, count }]
let totalItems = 0;
let selectedCollections = new Set();
let selectedDeiCategories = new Set();
let selectedSubjects = new Set();
let selectedLibraries = ['all'];
let includeUnclassified = true;
let collectionChartInstance = null;
let deiChartInstance = null;
let subjectChartInstance = null;
let lastReportedFrameHeight = 0;

function notifyParentFrameHeight() {
  if (window === window.parent) return;

  const height = Math.max(
    document.body ? document.body.scrollHeight : 0,
    document.documentElement ? document.documentElement.scrollHeight : 0,
    document.body ? document.body.offsetHeight : 0
  );

  if (!height) return;

  const nextHeight = Math.ceil(height + 24);
  if (Math.abs(nextHeight - lastReportedFrameHeight) < 10) return;

  lastReportedFrameHeight = nextHeight;
  window.parent.postMessage({
    type: 'resize-embedded-frame',
    frameId: 'collectionDeiFrame',
    height: nextHeight,
  }, '*');
}

const PALETTE = [
  '#4e79a7', '#f28e2b', '#e15759', '#76b7b2', '#59a14f',
  '#edc948', '#b07aa1', '#ff9da7', '#9c755f', '#bab0ac',
  '#499894', '#f1ce63', '#86bcb6', '#e49444', '#d37295',
  '#a0cbe8', '#ffbe7d', '#8cd17d', '#b6992d', '#fabfd2',
];
const OTHER_COLOR = '#888888';

function paletteColor(index) {
  return index < PALETTE.length ? PALETTE[index] : '#aaaaaa';
}

function getCollectionTotals() {
  const rows = allRows.filter((row) => {
    if (selectedDeiCategories.size > 0 && !selectedDeiCategories.has(row.dei_category)) return false;
    if (selectedSubjects.size > 0) {
      const matching = allSubjectRows.filter((subjectRow) => 
        subjectRow.subject && selectedSubjects.has(subjectRow.subject) && subjectRow.collection === row.collection && subjectRow.dei_category === row.dei_category
      );
      return matching.length > 0;
    }
    return true;
  });

  const map = {};
  for (const row of rows) {
    map[row.collection] = (map[row.collection] || 0) + row.count;
  }

  return Object.entries(map)
    .sort((a, b) => b[1] - a[1])
    .map(([label, count]) => ({ label, count }));
}

function getDeiTotals() {
  const rows = allRows.filter((row) => {
    if (selectedCollections.size > 0 && !selectedCollections.has(row.collection)) return false;
    if (selectedSubjects.size > 0) {
      const matching = allSubjectRows.filter((subjectRow) => 
        subjectRow.subject && selectedSubjects.has(subjectRow.subject) && subjectRow.collection === row.collection && subjectRow.dei_category === row.dei_category
      );
      return matching.length > 0;
    }
    return true;
  });

  const map = {};
  for (const row of rows) {
    map[row.dei_category] = (map[row.dei_category] || 0) + row.count;
  }

  return Object.entries(map)
    .sort((a, b) => b[1] - a[1])
    .map(([label, count]) => ({ label, count }));
}

function getSubjectTotals() {
  const rows = allSubjectRows.filter((row) => {
    if (!row.subject) return false;
    if (selectedCollections.size > 0 && !selectedCollections.has(row.collection)) return false;
    if (selectedDeiCategories.size > 0 && !selectedDeiCategories.has(row.dei_category)) return false;
    return true;
  });

  const map = {};
  for (const row of rows) {
    const key = row.subject.trim();
    if (!key) continue;
    map[key] = (map[key] || 0) + Number(row.count || 0);
  }

  return Object.entries(map)
    .sort((a, b) => b[1] - a[1])
    .map(([label, count]) => ({ label, count }));
}

function toggleSetSelection(set, label, isCtrl) {
  if (!isCtrl) {
    if (set.size === 1 && set.has(label)) {
      set.clear();
    } else {
      set.clear();
      set.add(label);
    }
    return;
  }

  if (set.has(label)) {
    set.delete(label);
  } else {
    set.add(label);
  }
}

function topNWithOther(items, n = 60) {
  if (items.length <= n) return items;
  const top = items.slice(0, n);
  const otherCount = items.slice(n).reduce((sum, row) => sum + row.count, 0);
  return [...top, { label: 'Other', count: otherCount }];
}

function truncateSubjectDisplay(value, maxLength = 160) {
  const raw = (value === null || value === undefined || value === '') ? 'N/A' : String(value).trim();
  if (raw === 'N/A') return raw;
  if (raw.length <= maxLength) return raw;
  return `${raw.slice(0, maxLength).trimEnd()}…`;
}

function splitSubjectValues(value) {
  if (value === null || value === undefined || value === '') return [];

  const values = String(value)
    .split(';')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => entry.replace(/\s+/g, ' '));

  return [...new Set(values)];
}

function expandSubjectRows(items) {
  return items.flatMap((item) => {
    const subjectList = splitSubjectValues(item.subject_names ?? item.subjects ?? item.subject ?? '');

    if (subjectList.length === 0) {
      return [{ ...item, subject_names: '', subjects: '' }];
    }

    return subjectList.map((subject) => ({
      ...item,
      subject_names: subject,
      subjects: subject,
    }));
  });
}

function buildSelectionQueryParams({ includeLimit = false, limit = 50 } = {}) {
  const params = [];
  params.push(`includeUnclassified=${includeUnclassified}`);

  if (selectedCollections.size > 0) {
    params.push(`collection=${encodeURIComponent([...selectedCollections].join(','))}`);
  }

  if (selectedDeiCategories.size > 0) {
    params.push(`dei_category=${encodeURIComponent([...selectedDeiCategories].join(','))}`);
  }

  if (selectedSubjects.size > 0) {
    params.push(`subject=${encodeURIComponent([...selectedSubjects].join(','))}`);
  }

  if (!selectedLibraries.includes('all') && selectedLibraries.length > 0) {
    params.push(`libraryCode=${encodeURIComponent(selectedLibraries.join(','))}`);
  }

  if (includeLimit) {
    params.push(`limit=${limit}`);
  }

  return params;
}

function buildChartConfig(items, selected, onClickFn) {
  const labels = items.map(row => row.label);
  const data = items.map(row => row.count);
  const total = data.reduce((a, b) => a + b, 0);

  const backgroundColors = items.map((row, index) => {
    const base = row.label === 'Other' ? OTHER_COLOR : paletteColor(index);
    if (selected.size === 0) return base;
    return selected.has(row.label) ? base : `${base}44`;
  });

  const borderColor = items.map(row => selected.has(row.label) ? '#ffffff' : 'transparent');
  const borderWidth = items.map(row => selected.has(row.label) ? 2 : 0);
  const offset = items.map(row => selected.has(row.label) ? 16 : 0);

  return {
    type: 'doughnut',
    data: {
      labels,
      datasets: [{
        data,
        backgroundColor: backgroundColors,
        borderColor,
        borderWidth,
        offset,
        hoverOffset: 8,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => {
              const pct = total > 0 ? ((ctx.parsed / total) * 100).toFixed(1) : 0;
              return ` ${ctx.label}: ${ctx.parsed.toLocaleString()} (${pct}%)`;
            },
          },
        },
      },
      onClick: (event, elements) => {
        if (elements.length === 0) return;
        const clickedLabel = labels[elements[0].index];
        if (clickedLabel === 'Other') return;
        const isCtrl = event.native && (event.native.ctrlKey || event.native.metaKey);
        onClickFn(clickedLabel, isCtrl);
      },
    },
  };
}

function renderCollectionChart() {
  if (collectionChartInstance) {
    collectionChartInstance.destroy();
    collectionChartInstance = null;
  }

  const items = topNWithOther(getCollectionTotals());
  const ctx = document.getElementById('collectionChart').getContext('2d');
  collectionChartInstance = new Chart(
    ctx,
    buildChartConfig(items, selectedCollections, (label, isCtrl) => {
      toggleSetSelection(selectedCollections, label, isCtrl);
      renderBothCharts();
      updateStats();
      loadResultsTable();
    })
  );

  renderLegend('collectionLegend', items, selectedCollections, 'collection');
  updateCollectionLabel();
}

function renderDeiChart() {
  if (deiChartInstance) {
    deiChartInstance.destroy();
    deiChartInstance = null;
  }

  const items = topNWithOther(getDeiTotals());
  const ctx = document.getElementById('deiChart').getContext('2d');
  deiChartInstance = new Chart(
    ctx,
    buildChartConfig(items, selectedDeiCategories, (label, isCtrl) => {
      toggleSetSelection(selectedDeiCategories, label, isCtrl);
      renderBothCharts();
      updateStats();
      loadResultsTable();
    })
  );

  renderLegend('deiLegend', items, selectedDeiCategories, 'dei');
  updateDeiLabel();
}

function renderSubjectChart() {
  if (subjectChartInstance) {
    subjectChartInstance.destroy();
    subjectChartInstance = null;
  }

  const items = getSubjectTotals();
  const ctx = document.getElementById('subjectChart').getContext('2d');
  subjectChartInstance = new Chart(
    ctx,
    buildChartConfig(items, selectedSubjects, (label, isCtrl) => {
      toggleSetSelection(selectedSubjects, label, isCtrl);
      renderBothCharts();
      updateStats();
      loadResultsTable();
    })
  );

  renderLegend('subjectLegend', items, selectedSubjects, 'subject');
  updateSubjectLabel();
}

function renderBothCharts() {
  renderCollectionChart();
  renderDeiChart();
  renderSubjectChart();
}

function renderLegend(containerId, items, selected, chartType) {
  const container = document.getElementById(containerId);
  container.innerHTML = '';

  items.forEach((item, index) => {
    const color = item.label === 'Other' ? OTHER_COLOR : paletteColor(index);
    const isSelected = selected.has(item.label);
    const isOther = item.label === 'Other';
    const opacity = selected.size > 0 && !isSelected ? '0.45' : '1';

    const row = document.createElement('div');
    row.style.cssText = [
      'display:flex',
      'align-items:center',
      'gap:0.4rem',
      'padding:0.18rem 0.3rem',
      'border-radius:3px',
      `cursor:${isOther ? 'default' : 'pointer'}`,
      `opacity:${opacity}`,
      isSelected ? 'background:var(--bg-tertiary);' : '',
    ].join(';');

    const swatch = document.createElement('span');
    swatch.style.cssText = [
      'display:inline-block',
      'width:11px',
      'height:11px',
      'border-radius:2px',
      `background:${color}`,
      'flex-shrink:0',
      `border:${isSelected ? '2px solid #fff' : '1px solid transparent'}`,
    ].join(';');

    const nameSpan = document.createElement('span');
    nameSpan.style.cssText = [
      'font-size:0.76rem',
      'color:var(--text-primary)',
      'overflow:hidden',
      'text-overflow:ellipsis',
      'white-space:nowrap',
      'flex:1',
      'min-width:0',
    ].join(';');
    nameSpan.title = item.label;
    nameSpan.textContent = item.label;

    const countSpan = document.createElement('span');
    countSpan.style.cssText = [
      'font-size:0.72rem',
      'color:var(--text-secondary)',
      'flex-shrink:0',
      'padding-left:0.3rem',
    ].join(';');
    countSpan.textContent = item.count.toLocaleString();

    row.appendChild(swatch);
    row.appendChild(nameSpan);
    row.appendChild(countSpan);

    if (!isOther) {
      row.addEventListener('click', (event) => {
        const isCtrl = event.ctrlKey || event.metaKey;
        const targetSet = chartType === 'collection'
          ? selectedCollections
          : chartType === 'dei'
            ? selectedDeiCategories
            : selectedSubjects;

        toggleSetSelection(targetSet, item.label, isCtrl);
        renderBothCharts();
        updateStats();
        loadResultsTable();
      });
    }

    container.appendChild(row);
  });
}

function updateStats() {
  document.getElementById('cdTotalItems').textContent = totalItems.toLocaleString();

  const hasCollection = selectedCollections.size > 0;
  const hasDei = selectedDeiCategories.size > 0;
  const hasSubject = selectedSubjects.size > 0;

  document.getElementById('cdSelectedCollection').textContent = !hasCollection
    ? '-'
    : selectedCollections.size === 1
      ? [...selectedCollections][0]
      : `${selectedCollections.size} selected`;

  document.getElementById('cdSelectedDei').textContent = !hasDei
    ? '-'
    : selectedDeiCategories.size === 1
      ? [...selectedDeiCategories][0]
      : `${selectedDeiCategories.size} selected`;

  let matching;
  if (hasSubject) {
    const selectedSubjectValues = new Set([...selectedSubjects]);
    matching = allSubjectRows
      .filter(r => selectedSubjectValues.has(r.subject))
      .filter(r => (!hasCollection || selectedCollections.has(r.collection)) && (!hasDei || selectedDeiCategories.has(r.dei_category)))
      .reduce((sum, row) => sum + Number(row.count || 0), 0);
  } else if (hasCollection && hasDei) {
    matching = allRows
      .filter(r => selectedCollections.has(r.collection) && selectedDeiCategories.has(r.dei_category))
      .reduce((sum, row) => sum + row.count, 0);
  } else if (hasCollection) {
    matching = allRows
      .filter(r => selectedCollections.has(r.collection))
      .reduce((sum, row) => sum + row.count, 0);
  } else if (hasDei) {
    matching = allRows
      .filter(r => selectedDeiCategories.has(r.dei_category))
      .reduce((sum, row) => sum + row.count, 0);
  } else {
    matching = totalItems;
  }

  document.getElementById('cdMatchingItems').textContent = matching.toLocaleString();
}

function updateCollectionLabel() {
  const label = document.getElementById('collectionSelectedLabel');
  const button = document.getElementById('clearCollectionBtn');

  if (selectedCollections.size > 0) {
    label.textContent = selectedCollections.size === 1
      ? `Selected: ${[...selectedCollections][0]}`
      : `${selectedCollections.size} collections selected`;
    label.style.display = 'block';
    button.style.display = 'inline-block';
  } else {
    label.style.display = 'none';
    button.style.display = 'none';
  }
}

function updateDeiLabel() {
  const label = document.getElementById('deiSelectedLabel');
  const button = document.getElementById('clearDeiBtn');

  if (selectedDeiCategories.size > 0) {
    label.textContent = selectedDeiCategories.size === 1
      ? `Selected: ${[...selectedDeiCategories][0]}`
      : `${selectedDeiCategories.size} categories selected`;
    label.style.display = 'block';
    button.style.display = 'inline-block';
  } else {
    label.style.display = 'none';
    button.style.display = 'none';
  }
}

function updateSubjectLabel() {
  const label = document.getElementById('subjectSelectedLabel');
  const button = document.getElementById('clearSubjectBtn');

  if (selectedSubjects.size > 0) {
    label.textContent = selectedSubjects.size === 1
      ? `Selected: ${[...selectedSubjects][0]}`
      : `${selectedSubjects.size} subjects selected`;
    label.style.display = 'block';
    button.style.display = 'inline-block';
  } else {
    label.style.display = 'none';
    button.style.display = 'none';
  }
}

async function loadResultsTable() {
  const tbody = document.getElementById('cdResultsBody');
  const info = document.getElementById('cdTableInfo');

  const hasCollection = selectedCollections.size > 0;
  const hasDei = selectedDeiCategories.size > 0;
  const hasSubject = selectedSubjects.size > 0;

  if (!hasCollection && !hasDei && !hasSubject) {
    tbody.innerHTML = '<tr><td colspan="16" style="text-align:center;color:var(--text-secondary);padding:2rem;">Select a collection, DEI category, or subject to see items.</td></tr>';
    info.textContent = '';
    return;
  }

  tbody.innerHTML = '<tr><td colspan="16" style="text-align:center;color:var(--text-secondary);padding:2rem;">Loading...</td></tr>';
  info.textContent = '';

  try {
    const params = buildSelectionQueryParams({ includeLimit: true, limit: 50 });

    const response = await fetch(`/api/collection-dei/items?${params.join('&')}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const data = await response.json();
    const pivotMode = document.getElementById('cdPivotCsv')?.checked || false;
    const items = pivotMode ? expandSubjectRows(data.items || []) : (data.items || []);

    tbody.innerHTML = '';
    if (items.length === 0) {
      tbody.innerHTML = '<tr><td colspan="16" style="text-align:center;color:var(--text-secondary);padding:2rem;">No items found for current selection.</td></tr>';
      info.textContent = '';
      return;
    }

    const formatDate = (value) => {
      if (!value) return 'N/A';
      const d = new Date(value);
      return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
    };

    const formatCost = (value) => (value && value !== 0) ? `$${parseFloat(value).toFixed(2)}` : '$0.00';

    const statusClass = (status) => (
      status === 'AVAILABLE' ? 'status-available' :
      status === 'ON-LOAN' ? 'status-on-loan' :
      status === 'MISSING' ? 'status-missing' :
      status === 'LOST-ASSUM' ? 'status-lost' : ''
    );

    const applyTruncatedCellStyle = (cell, value, { width, maxWidth, fontSize } = {}) => {
      const displayValue = value === null || value === undefined || value === '' ? 'N/A' : String(value);
      cell.textContent = displayValue;
      cell.title = displayValue;
      cell.style.whiteSpace = 'nowrap';
      cell.style.overflow = 'hidden';
      cell.style.textOverflow = 'ellipsis';
      cell.style.verticalAlign = 'top';
      if (width) cell.style.width = width;
      if (maxWidth) cell.style.maxWidth = maxWidth;
      if (fontSize) cell.style.fontSize = fontSize;
    };

    items.forEach((item) => {
      const row = tbody.insertRow();

      const libraryCell = row.insertCell();
      applyTruncatedCellStyle(libraryCell, item.item_library_code || 'N/A', { width: '80px', maxWidth: '80px' });

      const barcodeCell = row.insertCell();
      if (item.item_barcode) {
        const link = document.createElement('a');
        link.href = `/item-details.html?barcode=${encodeURIComponent(item.item_barcode)}`;
        link.className = 'book-title-link';
        link.textContent = item.item_barcode;
        link.title = item.item_barcode;
        link.style.fontFamily = 'monospace';
        link.style.display = 'inline-block';
        link.style.maxWidth = '100%';
        link.style.overflow = 'hidden';
        link.style.textOverflow = 'ellipsis';
        link.style.whiteSpace = 'nowrap';
        barcodeCell.appendChild(link);
      } else {
        applyTruncatedCellStyle(barcodeCell, 'N/A', { width: '110px', maxWidth: '110px' });
      }
      barcodeCell.style.width = '110px';
      barcodeCell.style.maxWidth = '110px';
      barcodeCell.style.whiteSpace = 'nowrap';
      barcodeCell.style.overflow = 'hidden';
      barcodeCell.style.textOverflow = 'ellipsis';

      const callNumberCell = row.insertCell();
      applyTruncatedCellStyle(callNumberCell, item.item_call_number || 'N/A', { width: '110px', maxWidth: '110px' });
      row.insertCell().textContent = item.item_collection || 'N/A';
      row.insertCell().textContent = item.item_type || 'N/A';

      const statusCell = row.insertCell();
      statusCell.innerHTML = `<span class="status-badge ${statusClass(item.item_status)}">${item.item_status || 'N/A'}</span>`;

      const authorCell = row.insertCell();
      applyTruncatedCellStyle(authorCell, item.catalog_author || 'N/A', { width: '120px', maxWidth: '120px' });

      const titleCell = row.insertCell();
      if (item.item_barcode) {
        const link = document.createElement('a');
        link.href = `/item-details.html?barcode=${encodeURIComponent(item.item_barcode)}`;
        link.className = 'book-title-link';
        link.textContent = item.catalog_title || 'N/A';
        link.title = item.catalog_title || 'N/A';
        link.style.display = 'inline-block';
        link.style.maxWidth = '100%';
        link.style.overflow = 'hidden';
        link.style.textOverflow = 'ellipsis';
        link.style.whiteSpace = 'nowrap';
        titleCell.appendChild(link);
      } else {
        applyTruncatedCellStyle(titleCell, item.catalog_title || 'N/A', { width: '180px', maxWidth: '180px' });
      }
      titleCell.style.width = '180px';
      titleCell.style.maxWidth = '180px';
      titleCell.style.whiteSpace = 'nowrap';
      titleCell.style.overflow = 'hidden';
      titleCell.style.textOverflow = 'ellipsis';

      row.insertCell().textContent = item.item_category1 || 'N/A';
      row.insertCell().textContent = item.item_category2 || 'N/A';

      const deiCell = row.insertCell();
      const deiValue = item.dei_categories || 'Unclassified';
      applyTruncatedCellStyle(deiCell, deiValue, { width: '180px', maxWidth: '180px', fontSize: '0.8rem' });

      const subjectCell = row.insertCell();
      const subjectValue = item.subject_names || 'N/A';
      const displaySubject = truncateSubjectDisplay(subjectValue, 160);
      applyTruncatedCellStyle(subjectCell, displaySubject, { width: '340px', maxWidth: '340px', fontSize: '0.78rem' });
      subjectCell.title = subjectValue;

      row.insertCell().textContent = formatDate(item.item_created_date);
      row.insertCell().textContent = formatDate(item.item_last_activity_date);
      row.insertCell().textContent = item.item_legacy_total_charges ?? 'N/A';
      row.insertCell().textContent = formatCost(item.item_price);
    });

    info.textContent = `Showing ${items.length} of ${document.getElementById('cdMatchingItems').textContent} matching items${pivotMode ? ' (subject pivot)' : ''}`;
    notifyParentFrameHeight();
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="16" style="text-align:center;color:var(--text-secondary);padding:2rem;">Error loading items: ${err.message}</td></tr>`;
  }
}

async function loadData(resetSelections = true) {
  const status = document.getElementById('cdStatus');
  status.textContent = 'Loading...';
  status.style.display = 'block';

  try {
    const previousCollections = new Set(selectedCollections);
    const previousDei = new Set(selectedDeiCategories);
    const previousSubjects = new Set(selectedSubjects);

    const params = [];
    params.push(`includeUnclassified=${includeUnclassified}`);
    if (!selectedLibraries.includes('all') && selectedLibraries.length > 0) {
      params.push(`libraryCode=${encodeURIComponent(selectedLibraries.join(','))}`);
    }

    const url = '/api/collection-dei' + (params.length ? `?${params.join('&')}` : '');
    const subjectUrl = '/api/collection-dei/subjects' + (params.length ? `?${params.join('&')}` : '');

    const [baseResponse, subjectResponse] = await Promise.all([
      fetch(url),
      fetch(subjectUrl),
    ]);
    if (!baseResponse.ok) throw new Error(`HTTP ${baseResponse.status}`);
    if (!subjectResponse.ok) throw new Error(`HTTP ${subjectResponse.status}`);

    const data = await baseResponse.json();
    const subjectData = await subjectResponse.json();
    allRows = data.rows || [];
    allSubjectRows = subjectData.rows || [];
    totalItems = data.totalItems || 0;

    status.style.display = 'none';

    if (resetSelections) {
      selectedCollections = new Set();
      selectedDeiCategories = new Set();
      selectedSubjects = new Set();
    } else {
      const availableCollections = new Set(allRows.map((row) => row.collection));
      const availableDei = new Set(allRows.map((row) => row.dei_category));
      const availableSubjects = new Set(allSubjectRows.map((row) => row.subject));

      selectedCollections = new Set(
        [...previousCollections].filter((collection) => availableCollections.has(collection))
      );
      selectedDeiCategories = new Set(
        [...previousDei].filter((category) => availableDei.has(category))
      );
      selectedSubjects = new Set(
        [...previousSubjects].filter((subject) => availableSubjects.has(subject))
      );
    }

    renderBothCharts();
    updateStats();
    loadResultsTable();
    notifyParentFrameHeight();
  } catch (err) {
    status.textContent = `Error loading data: ${err.message}`;
  }
}

async function loadLibraryBadges() {
  try {
    const response = await fetch('/api/library-codes');
    if (!response.ok) return;

    const codes = await response.json();
    const container = document.getElementById('cdLibraryBadges');

    codes.forEach((code) => {
      const badge = document.createElement('div');
      badge.className = 'library-badge';
      badge.setAttribute('data-library', code);
      badge.textContent = code;
      badge.addEventListener('click', handleLibraryBadgeClick);
      container.appendChild(badge);
    });
  } catch (err) {
    console.error('[collection-dei] loadLibraryBadges error:', err);
  }
}

function handleLibraryBadgeClick(event) {
  const badge = event.currentTarget;
  const library = badge.getAttribute('data-library');
  const isCtrl = event.ctrlKey || event.metaKey;
  const allBadges = document.querySelectorAll('#cdLibraryBadges .library-badge');

  if (library === 'all') {
    selectedLibraries = ['all'];
    allBadges.forEach((b) => b.classList.remove('active'));
    badge.classList.add('active');
  } else if (!isCtrl) {
    selectedLibraries = [library];
    allBadges.forEach((b) => b.classList.remove('active'));
    badge.classList.add('active');
  } else {
    const allBadge = document.querySelector('#cdLibraryBadges .library-badge[data-library="all"]');
    allBadge.classList.remove('active');

    if (badge.classList.contains('active')) {
      badge.classList.remove('active');
      selectedLibraries = selectedLibraries.filter((value) => value !== library);
      if (selectedLibraries.length === 0) {
        selectedLibraries = ['all'];
        allBadge.classList.add('active');
      }
    } else {
      badge.classList.add('active');
      selectedLibraries = selectedLibraries.filter((value) => value !== 'all');
      selectedLibraries.push(library);
    }
  }

  loadData(true);
}

async function handleDownload() {
  const button = document.getElementById('cdDownloadBtn');
  const status = document.getElementById('cdDownloadStatus');
  const pivotCsv = document.getElementById('cdPivotCsv')?.checked || false;
  button.disabled = true;
  button.innerHTML = '<span class="btn-icon">...</span> Downloading...';
  status.textContent = '';

  try {
    const params = buildSelectionQueryParams();
    if (pivotCsv) {
      params.push('pivot=true');
    }

    const url = '/api/collection-dei/export-csv' + (params.length ? `?${params.join('&')}` : '');
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const blob = await response.blob();
    const downloadUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = downloadUrl;

    const dateStr = new Date().toISOString().slice(0, 10);
    const collectionPart = selectedCollections.size > 0
      ? `_${[...selectedCollections][0].replace(/[^a-z0-9]/gi, '-').slice(0, 20)}${selectedCollections.size > 1 ? `-plus${selectedCollections.size - 1}` : ''}`
      : '';
    const deiPart = selectedDeiCategories.size > 0
      ? `_${[...selectedDeiCategories][0].replace(/[^a-z0-9]/gi, '-').slice(0, 20)}${selectedDeiCategories.size > 1 ? `-plus${selectedDeiCategories.size - 1}` : ''}`
      : '';

    const filenameStem = pivotCsv ? 'collection-dei-pivot' : 'collection-dei';
    link.download = `${filenameStem}${collectionPart}${deiPart}_${dateStr}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(downloadUrl);

    status.textContent = pivotCsv
      ? 'Pivoted CSV downloaded successfully.'
      : 'CSV downloaded successfully.';
  } catch (err) {
    status.textContent = `Download failed: ${err.message}`;
  } finally {
    button.disabled = false;
    button.innerHTML = '<span class="btn-icon">Download</span> Download CSV';
  }
}

async function handleLogout() {
  try {
    const response = await fetch('/api/logout', { method: 'POST' });
    if (response.ok) {
      window.location.href = '/login.html';
    }
  } catch (err) {
    alert('Error logging out. Please try again.');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  if (typeof ResizeObserver !== 'undefined') {
    const frameResizeObserver = new ResizeObserver(() => {
      notifyParentFrameHeight();
    });
    frameResizeObserver.observe(document.body);
  }

  window.addEventListener('load', notifyParentFrameHeight);

  document.getElementById('logoutBtn').addEventListener('click', handleLogout);

  const includeUnclassifiedCheckbox = document.getElementById('cdIncludeUnclassified');
  includeUnclassified = includeUnclassifiedCheckbox.checked;
  includeUnclassifiedCheckbox.addEventListener('change', (event) => {
    includeUnclassified = event.target.checked;
    loadData(false);
  });

  document.getElementById('clearCollectionBtn').addEventListener('click', () => {
    selectedCollections.clear();
    renderBothCharts();
    updateStats();
    loadResultsTable();
  });

  document.getElementById('clearDeiBtn').addEventListener('click', () => {
    selectedDeiCategories.clear();
    renderBothCharts();
    updateStats();
    loadResultsTable();
  });

  document.getElementById('clearSubjectBtn').addEventListener('click', () => {
    selectedSubjects.clear();
    renderBothCharts();
    updateStats();
    loadResultsTable();
  });

  document.getElementById('cdDownloadBtn').addEventListener('click', handleDownload);
  document.getElementById('cdPivotCsv').addEventListener('change', () => {
    loadResultsTable();
  });

  document
    .querySelector('#cdLibraryBadges .library-badge[data-library="all"]')
    .addEventListener('click', handleLibraryBadgeClick);

  loadLibraryBadges().then(() => loadData(true));
});
