// collection-bisac.js — Collection → BISAC cross-tab page

// ─── State ────────────────────────────────────────────────────────────────────
let allRows = [];          // [{ collection, bisac, count }]
let allSubjectRows = [];   // [{ collection, bisac, subject, count }]
let totalItems = 0;
let selectedCollections = new Set();  // empty = all selected
let selectedBisacs = new Set();       // empty = all selected
let selectedSubjects = new Set();     // empty = all selected
let selectedLibraries = ['all'];
let includeUnclassified = true;
let collectionChartInstance = null;
let bisacChartInstance = null;
let subjectChartInstance = null;
let lastReportedFrameHeight = 0;
let resizeDebounceTimer = null;

function getContentHeight() {
  const main = document.querySelector('main');
  if (main) {
    const rect = main.getBoundingClientRect();
    const style = window.getComputedStyle(main);
    const margin = (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
    return Math.ceil(Math.max(rect.height + margin, main.scrollHeight));
  }
  const section = document.querySelector('.section.active') || document.querySelector('.section');
  if (section) {
    const rect = section.getBoundingClientRect();
    const style = window.getComputedStyle(section);
    const margin = (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
    return Math.ceil(Math.max(rect.height + margin, section.scrollHeight));
  }
  return 0;
}

function notifyParentFrameHeight(force = false) {
  if (window === window.parent) return;

  const contentHeight = getContentHeight();
  if (!contentHeight) return;

  const nextHeight = Math.ceil(contentHeight + 20);
  if (!force && Math.abs(nextHeight - lastReportedFrameHeight) < 8) return;
  if (lastReportedFrameHeight === nextHeight) return;

  lastReportedFrameHeight = nextHeight;
  window.parent.postMessage({
    type: 'resize-embedded-frame',
    frameId: 'collectionBisacFrame',
    height: nextHeight,
  }, '*');
}

function requestNotifyParentFrameHeight(force = false, delay = 0) {
  if (resizeDebounceTimer) {
    clearTimeout(resizeDebounceTimer);
    resizeDebounceTimer = null;
  }
  if (delay <= 0) {
    notifyParentFrameHeight(force);
  } else {
    resizeDebounceTimer = setTimeout(() => notifyParentFrameHeight(force), delay);
  }
}

// ─── Colour palette ───────────────────────────────────────────────────────────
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

// ─── Aggregation ──────────────────────────────────────────────────────────────
function getCollectionTotals() {
  const rows = selectedBisacs.size > 0
    ? allRows.filter(r => selectedBisacs.has(r.bisac))
    : allRows;
  const map = {};
  for (const r of rows) map[r.collection] = (map[r.collection] || 0) + r.count;
  return Object.entries(map).sort((a, b) => b[1] - a[1]).map(([label, count]) => ({ label, count }));
}

function getBisacTotals() {
  const rows = selectedCollections.size > 0
    ? allRows.filter(r => selectedCollections.has(r.collection))
    : allRows;
  const map = {};
  for (const r of rows) map[r.bisac] = (map[r.bisac] || 0) + r.count;
  return Object.entries(map).sort((a, b) => b[1] - a[1]).map(([label, count]) => ({ label, count }));
}

function getSubjectTotals() {
  let rows = allSubjectRows;
  if (selectedCollections.size > 0) {
    rows = rows.filter(r => selectedCollections.has(r.collection));
  }
  if (selectedBisacs.size > 0) {
    rows = rows.filter(r => selectedBisacs.has(r.bisac));
  }
  const map = {};
  for (const r of rows) {
    const label = (r.subject || '').trim();
    if (!label) continue;
    map[label] = (map[label] || 0) + Number(r.count || 0);
  }
  return Object.entries(map).sort((a, b) => b[1] - a[1]).map(([label, count]) => ({ label, count }));
}

// ─── Selection toggle ─────────────────────────────────────────────────────────
function toggleSetSelection(set, label, isCtrl) {
  if (!isCtrl) {
    // Plain click: if already the sole selection, deselect; otherwise select only this
    if (set.size === 1 && set.has(label)) {
      set.clear();
    } else {
      set.clear();
      set.add(label);
    }
  } else {
    // Ctrl+click: add or remove without disturbing other selections
    if (set.has(label)) set.delete(label);
    else set.add(label);
  }
}

function topNWithOther(items, n = 60) {
  if (items.length <= n) return items;
  const top = items.slice(0, n);
  const otherCount = items.slice(n).reduce((s, r) => s + r.count, 0);
  return [...top, { label: 'Other', count: otherCount }];
}

// ─── Chart rendering ──────────────────────────────────────────────────────────
// `selected` is a Set<string>
function buildChartConfig(items, selected, onClickFn) {
  const labels = items.map(r => r.label);
  const data = items.map(r => r.count);
  const total = data.reduce((a, b) => a + b, 0);

  const backgroundColors = items.map((r, i) => {
    const base = r.label === 'Other' ? OTHER_COLOR : paletteColor(i);
    if (selected.size === 0) return base;
    return selected.has(r.label) ? base : base + '44'; // dim unselected
  });

  const borderColor = items.map(r => selected.has(r.label) ? '#ffffff' : 'transparent');
  const borderWidth = items.map(r => selected.has(r.label) ? 2 : 0);
  const offset = items.map(r => selected.has(r.label) ? 16 : 0);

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
  collectionChartInstance = new Chart(ctx, buildChartConfig(items, selectedCollections, (label, isCtrl) => {
    toggleSetSelection(selectedCollections, label, isCtrl);
    renderBothCharts();
    updateStats();
    loadResultsTable();
  }));
  renderLegend('collectionLegend', items, selectedCollections, 'collection');
  updateCollectionLabel();
}

function renderBisacChart() {
  if (bisacChartInstance) {
    bisacChartInstance.destroy();
    bisacChartInstance = null;
  }
  const items = topNWithOther(getBisacTotals());
  const ctx = document.getElementById('bisacChart').getContext('2d');
  bisacChartInstance = new Chart(ctx, buildChartConfig(items, selectedBisacs, (label, isCtrl) => {
    toggleSetSelection(selectedBisacs, label, isCtrl);
    renderBothCharts();
    updateStats();
    loadResultsTable();
  }));
  renderLegend('bisacLegend', items, selectedBisacs, 'bisac');
  updateBisacLabel();
}

function renderSubjectChart() {
  if (subjectChartInstance) {
    subjectChartInstance.destroy();
    subjectChartInstance = null;
  }
  const items = topNWithOther(getSubjectTotals());
  const ctx = document.getElementById('subjectChart').getContext('2d');
  subjectChartInstance = new Chart(ctx, buildChartConfig(items, selectedSubjects, (label, isCtrl) => {
    toggleSetSelection(selectedSubjects, label, isCtrl);
    renderBothCharts();
    updateStats();
    loadResultsTable();
  }));
  renderLegend('subjectLegend', items, selectedSubjects, 'subject');
  updateSubjectLabel();
}

function renderBothCharts() {
  renderCollectionChart();
  renderBisacChart();
  renderSubjectChart();
  requestNotifyParentFrameHeight(true, 50);
}

// ─── Legend rendering ─────────────────────────────────────────────────────────
// `selected` is a Set<string>
function renderLegend(containerId, items, selected, chartType) {
  const container = document.getElementById(containerId);
  container.innerHTML = '';

  items.forEach((item, i) => {
    const color = item.label === 'Other' ? OTHER_COLOR : paletteColor(i);
    const isSelected = selected.has(item.label);
    const isOther = item.label === 'Other';
    const opacity = selected.size > 0 && !isSelected ? '0.45' : '1';

    const div = document.createElement('div');
    div.style.cssText = `
      display: flex;
      align-items: center;
      gap: 0.4rem;
      padding: 0.18rem 0.3rem;
      border-radius: 3px;
      cursor: ${isOther ? 'default' : 'pointer'};
      opacity: ${opacity};
      ${isSelected ? 'background:var(--bg-tertiary);' : ''}
    `;

    const swatch = document.createElement('span');
    swatch.style.cssText = `
      display: inline-block;
      width: 11px;
      height: 11px;
      border-radius: 2px;
      background: ${color};
      flex-shrink: 0;
      border: ${isSelected ? '2px solid #fff' : '1px solid transparent'};
    `;

    const nameSpan = document.createElement('span');
    nameSpan.style.cssText = `
      font-size: 0.76rem;
      color: var(--text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      flex: 1;
      min-width: 0;
    `;
    nameSpan.title = item.label;
    nameSpan.textContent = item.label;

    const countSpan = document.createElement('span');
    countSpan.style.cssText = `
      font-size: 0.72rem;
      color: var(--text-secondary);
      flex-shrink: 0;
      padding-left: 0.3rem;
    `;
    countSpan.textContent = item.count.toLocaleString();

    div.appendChild(swatch);
    div.appendChild(nameSpan);
    div.appendChild(countSpan);

    if (!isOther) {
      div.addEventListener('click', (e) => {
        const isCtrl = e.ctrlKey || e.metaKey;
        const targetSet = chartType === 'collection'
          ? selectedCollections
          : chartType === 'bisac'
            ? selectedBisacs
            : selectedSubjects;
        toggleSetSelection(targetSet, item.label, isCtrl);
        renderBothCharts();
        updateStats();
        loadResultsTable();
      });
    }

    container.appendChild(div);
  });
}

// ─── Stats + selection labels ─────────────────────────────────────────────────
function updateStats() {
  document.getElementById('cbTotalItems').textContent = totalItems.toLocaleString();

  const hasCol   = selectedCollections.size > 0;
  const hasBisac = selectedBisacs.size > 0;

  document.getElementById('cbSelectedCollection').textContent =
    !hasCol   ? '—' :
    selectedCollections.size === 1 ? [...selectedCollections][0] :
    `${selectedCollections.size} selected`;

  document.getElementById('cbSelectedBisac').textContent =
    !hasBisac ? '—' :
    selectedBisacs.size === 1 ? [...selectedBisacs][0] :
    `${selectedBisacs.size} selected`;

  let matching;
  if (selectedSubjects.size > 0) {
    const selectedSubjectValues = new Set([...selectedSubjects]);
    matching = allSubjectRows
      .filter(r => selectedSubjectValues.has(r.subject))
      .filter(r => (!hasCol || selectedCollections.has(r.collection)) && (!hasBisac || selectedBisacs.has(r.bisac)))
      .reduce((s, r) => s + Number(r.count || 0), 0);
  } else if (hasCol && hasBisac) {
    matching = allRows
      .filter(r => selectedCollections.has(r.collection) && selectedBisacs.has(r.bisac))
      .reduce((s, r) => s + r.count, 0);
  } else if (hasCol) {
    matching = allRows.filter(r => selectedCollections.has(r.collection)).reduce((s, r) => s + r.count, 0);
  } else if (hasBisac) {
    matching = allRows.filter(r => selectedBisacs.has(r.bisac)).reduce((s, r) => s + r.count, 0);
  } else {
    matching = totalItems;
  }
  document.getElementById('cbMatchingItems').textContent = matching.toLocaleString();
}

function updateCollectionLabel() {
  const el = document.getElementById('collectionSelectedLabel');
  const btn = document.getElementById('clearCollectionBtn');
  if (selectedCollections.size > 0) {
    el.textContent = selectedCollections.size === 1
      ? `Selected: ${[...selectedCollections][0]}`
      : `${selectedCollections.size} collections selected`;
    el.style.display = 'block';
    btn.style.display = 'inline-block';
  } else {
    el.style.display = 'none';
    btn.style.display = 'none';
  }
}

function updateBisacLabel() {
  const el = document.getElementById('bisacSelectedLabel');
  const btn = document.getElementById('clearBisacBtn');
  if (selectedBisacs.size > 0) {
    el.textContent = selectedBisacs.size === 1
      ? `Selected: ${[...selectedBisacs][0]}`
      : `${selectedBisacs.size} categories selected`;
    el.style.display = 'block';
    btn.style.display = 'inline-block';
  } else {
    el.style.display = 'none';
    btn.style.display = 'none';
  }
}

function updateSubjectLabel() {
  const el = document.getElementById('subjectSelectedLabel');
  const btn = document.getElementById('clearSubjectBtn');
  if (selectedSubjects.size > 0) {
    el.textContent = selectedSubjects.size === 1
      ? `Selected: ${[...selectedSubjects][0]}`
      : `${selectedSubjects.size} subjects selected`;
    el.style.display = 'block';
    btn.style.display = 'inline-block';
  } else {
    el.style.display = 'none';
    btn.style.display = 'none';
  }
}

// ─── Results table ───────────────────────────────────────────────────────────
async function loadResultsTable() {
  const tbody = document.getElementById('cbResultsBody');
  const info  = document.getElementById('cbTableInfo');

  const hasCol   = selectedCollections.size > 0;
  const hasBisac = selectedBisacs.size > 0;
  const hasSubject = selectedSubjects.size > 0;

  if (!hasCol && !hasBisac && !hasSubject) {
    tbody.innerHTML = '<tr><td colspan="15" style="text-align:center;color:var(--text-secondary);padding:2rem;">Select a collection, BISAC, or subject to see items.</td></tr>';
    info.textContent = '';
    requestNotifyParentFrameHeight(true, 0);
    requestNotifyParentFrameHeight(true, 50);
    return;
  }

  tbody.innerHTML = '<tr><td colspan="15" style="text-align:center;color:var(--text-secondary);padding:2rem;">Loading…</td></tr>';
  info.textContent = '';
  requestNotifyParentFrameHeight(true, 0);

  try {
    const params = ['limit=50'];
    params.push(`includeUnclassified=${includeUnclassified}`);
    if (hasCol)   params.push(`collection=${encodeURIComponent([...selectedCollections].join(','))}`);
    if (hasBisac) params.push(`bisac=${encodeURIComponent([...selectedBisacs].join(','))}`);
    if (hasSubject) params.push(`subject=${encodeURIComponent([...selectedSubjects].join(','))}`);
    if (!selectedLibraries.includes('all') && selectedLibraries.length > 0) {
      params.push(`libraryCode=${encodeURIComponent(selectedLibraries.join(','))}`);
    }

    const res = await fetch('/api/collection-bisac/items?' + params.join('&'));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const items = data.items || [];

    tbody.innerHTML = '';

    if (items.length === 0) {
      tbody.innerHTML = '<tr><td colspan="15" style="text-align:center;color:var(--text-secondary);padding:2rem;">No items found for current selection.</td></tr>';
      info.textContent = '';
      return;
    }

    const formatDate = d => {
      if (!d) return 'N/A';
      const dt = new Date(d);
      return `${String(dt.getDate()).padStart(2,'0')}/${String(dt.getMonth()+1).padStart(2,'0')}/${dt.getFullYear()}`;
    };
    const formatCost = c => (c && c !== 0) ? `$${parseFloat(c).toFixed(2)}` : '$0.00';
    const statusClass = s =>
      s === 'AVAILABLE' ? 'status-available' :
      s === 'ON-LOAN'   ? 'status-on-loan' :
      s === 'MISSING'   ? 'status-missing' :
      s === 'LOST-ASSUM'? 'status-lost' : '';

    items.forEach(item => {
      const tr = tbody.insertRow();

      tr.insertCell().textContent = item.item_library_code || 'N/A';

      // Barcode — link to barcode detail page
      const barcodeCell = tr.insertCell();
      if (item.item_barcode) {
        const a = document.createElement('a');
        a.href = `/item-details.html?barcode=${encodeURIComponent(item.item_barcode)}`;
        a.className = 'book-title-link';
        a.textContent = item.item_barcode;
        a.style.fontFamily = 'monospace';
        barcodeCell.appendChild(a);
      } else {
        barcodeCell.textContent = 'N/A';
      }

      tr.insertCell().textContent = item.item_call_number || 'N/A';
      tr.insertCell().textContent = item.item_collection || 'N/A';
      tr.insertCell().textContent = item.item_type || 'N/A';

      const statusCell = tr.insertCell();
      statusCell.innerHTML = `<span class="status-badge ${statusClass(item.item_status)}">${item.item_status || 'N/A'}</span>`;

      tr.insertCell().textContent = item.catalog_author || 'N/A';

      // Title — also links to barcode detail
      const titleCell = tr.insertCell();
      if (item.item_barcode) {
        const a = document.createElement('a');
        a.href = `/item-details.html?barcode=${encodeURIComponent(item.item_barcode)}`;
        a.className = 'book-title-link';
        a.textContent = item.catalog_title || 'N/A';
        titleCell.appendChild(a);
      } else {
        titleCell.textContent = item.catalog_title || 'N/A';
      }

      tr.insertCell().textContent = item.item_category1 || 'N/A';
      tr.insertCell().textContent = item.item_category2 || 'N/A';

      const bisacCell = tr.insertCell();
      bisacCell.textContent = item.bisac || 'N/A';
      if (item.bisac) { bisacCell.title = item.bisac; bisacCell.style.fontSize = '0.8rem'; }

      tr.insertCell().textContent = formatDate(item.item_created_date);
      tr.insertCell().textContent = formatDate(item.item_last_activity_date);
      tr.insertCell().textContent = item.item_legacy_total_charges ?? 'N/A';
      tr.insertCell().textContent = formatCost(item.item_price);
    });

    info.textContent = `Showing ${items.length} of ${document.getElementById('cbMatchingItems').textContent} matching items`;
    requestNotifyParentFrameHeight(true, 50);
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="15" style="text-align:center;color:var(--text-secondary);padding:2rem;">Error loading items: ${err.message}</td></tr>`;
    requestNotifyParentFrameHeight(true, 50);
  }
}

// ─── Data loading ─────────────────────────────────────────────────────────────
async function loadData(resetSelections = true) {
  const status = document.getElementById('cbStatus');
  status.textContent = 'Loading…';
  status.style.display = 'block';

  try {
    const previousCollections = new Set(selectedCollections);
    const previousBisacs = new Set(selectedBisacs);
    const previousSubjects = new Set(selectedSubjects);

    const params = [`includeUnclassified=${includeUnclassified}`];
    if (!selectedLibraries.includes('all') && selectedLibraries.length > 0) {
      params.push(`libraryCode=${encodeURIComponent(selectedLibraries.join(','))}`);
    }
    const url = '/api/collection-bisac' + (params.length ? '?' + params.join('&') : '');
    const subjectUrl = '/api/collection-bisac/subjects' + (params.length ? '?' + params.join('&') : '');

    const [baseRes, subjectRes] = await Promise.all([
      fetch(url),
      fetch(subjectUrl),
    ]);
    if (!baseRes.ok) throw new Error(`HTTP ${baseRes.status}`);
    if (!subjectRes.ok) throw new Error(`HTTP ${subjectRes.status}`);

    const data = await baseRes.json();
    const subjectData = await subjectRes.json();

    allRows = data.rows || [];
    allSubjectRows = subjectData.rows || [];
    totalItems = data.totalItems || 0;

    status.style.display = 'none';

    if (resetSelections) {
      selectedCollections = new Set();
      selectedBisacs = new Set();
      selectedSubjects = new Set();
    } else {
      const availableCollections = new Set(allRows.map((row) => row.collection));
      const availableBisacs = new Set(allRows.map((row) => row.bisac));
      const availableSubjects = new Set(allSubjectRows.map((row) => row.subject));

      selectedCollections = new Set(
        [...previousCollections].filter((collection) => availableCollections.has(collection))
      );
      selectedBisacs = new Set(
        [...previousBisacs].filter((bisac) => availableBisacs.has(bisac))
      );
      selectedSubjects = new Set(
        [...previousSubjects].filter((subject) => availableSubjects.has(subject))
      );
    }

    renderBothCharts();
    updateStats();
    loadResultsTable();
  } catch (err) {
    status.textContent = `Error loading data: ${err.message}`;
  }
}

// ─── Library badges ───────────────────────────────────────────────────────────
async function loadLibraryBadges() {
  try {
    const res = await fetch('/api/library-codes');
    if (!res.ok) return;
    const codes = await res.json();

    const container = document.getElementById('cbLibraryBadges');
    codes.forEach(code => {
      const badge = document.createElement('div');
      badge.className = 'library-badge';
      badge.setAttribute('data-library', code);
      badge.textContent = code;
      badge.addEventListener('click', handleLibraryBadgeClick);
      container.appendChild(badge);
    });
  } catch (err) {
    console.error('[collection-bisac] loadLibraryBadges error:', err);
  }
}

function handleLibraryBadgeClick(event) {
  const badge = event.currentTarget;
  const lib = badge.getAttribute('data-library');
  const isCtrl = event.ctrlKey || event.metaKey;
  const allBadges = document.querySelectorAll('#cbLibraryBadges .library-badge');

  if (lib === 'all') {
    selectedLibraries = ['all'];
    allBadges.forEach(b => b.classList.remove('active'));
    badge.classList.add('active');
  } else if (!isCtrl) {
    // Single select
    selectedLibraries = [lib];
    allBadges.forEach(b => b.classList.remove('active'));
    badge.classList.add('active');
  } else {
    // Ctrl+click multi-select
    const allBadge = document.querySelector('#cbLibraryBadges .library-badge[data-library="all"]');
    allBadge.classList.remove('active');

    if (badge.classList.contains('active')) {
      badge.classList.remove('active');
      selectedLibraries = selectedLibraries.filter(l => l !== lib);
      if (selectedLibraries.length === 0) {
        selectedLibraries = ['all'];
        allBadge.classList.add('active');
      }
    } else {
      badge.classList.add('active');
      selectedLibraries = selectedLibraries.filter(l => l !== 'all');
      selectedLibraries.push(lib);
    }
  }

  loadData();
}

// ─── Download ─────────────────────────────────────────────────────────────────
async function handleDownload() {
  const btn = document.getElementById('cbDownloadBtn');
  const status = document.getElementById('cbDownloadStatus');
  btn.disabled = true;
  btn.innerHTML = '<span class="btn-icon">⏳</span> Downloading…';
  status.textContent = '';

  try {
    const params = [`includeUnclassified=${includeUnclassified}`];
    if (selectedCollections.size > 0) params.push(`collection=${encodeURIComponent([...selectedCollections].join(','))}`);
    if (selectedBisacs.size > 0)      params.push(`bisac=${encodeURIComponent([...selectedBisacs].join(','))}`);
    if (selectedSubjects.size > 0)    params.push(`subject=${encodeURIComponent([...selectedSubjects].join(','))}`);
    if (!selectedLibraries.includes('all') && selectedLibraries.length > 0) {
      params.push(`libraryCode=${encodeURIComponent(selectedLibraries.join(','))}`);
    }

    const url = '/api/collection-bisac/items' + (params.length ? '?' + params.join('&') : '');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    const items = data.items || [];
    if (items.length === 0) {
      status.textContent = 'No items found for current selection.';
      return;
    }

    // Build CSV
    const headers = Object.keys(items[0]);
    const csvRows = [
      headers.join(','),
      ...items.map(row =>
        headers.map(h => {
          const v = row[h] === null || row[h] === undefined ? '' : String(row[h]);
          return v.includes(',') || v.includes('"') || v.includes('\n')
            ? `"${v.replace(/"/g, '""')}"` : v;
        }).join(',')
      ),
    ];

    const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    const dateStr = new Date().toISOString().slice(0, 10);
    const colPart = selectedCollections.size > 0 ? `_${[...selectedCollections][0].replace(/[^a-z0-9]/gi, '-').slice(0, 20)}${selectedCollections.size > 1 ? `-plus${selectedCollections.size - 1}` : ''}` : '';
    const bisacPart = selectedBisacs.size > 0 ? `_${[...selectedBisacs][0].replace(/[^a-z0-9]/gi, '-').slice(0, 30)}${selectedBisacs.size > 1 ? `-plus${selectedBisacs.size - 1}` : ''}` : '';
    link.download = `collection-bisac${colPart}${bisacPart}_${dateStr}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);

    const note = data.isLimited ? ` ⚠ Limited to 10,000 rows — data may be truncated.` : '';
    status.textContent = `Downloaded ${items.length.toLocaleString()} items.${note}`;
  } catch (err) {
    status.textContent = `Download failed: ${err.message}`;
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<span class="btn-icon">📥</span> Download CSV';
  }
}

// ─── Logout ───────────────────────────────────────────────────────────────────
async function handleLogout() {
  try {
    const res = await fetch('/api/logout', { method: 'POST' });
    if (res.ok) window.location.href = '/login.html';
  } catch (err) {
    alert('Error logging out. Please try again.');
  }
}

function setupResizeObservers() {
  if (typeof ResizeObserver === 'undefined') return;

  const frameResizeObserver = new ResizeObserver(() => {
    requestNotifyParentFrameHeight(false, 20);
  });

  const sectionEl = document.querySelector('.section');
  if (sectionEl) frameResizeObserver.observe(sectionEl);

  const resultsSectionEl = document.querySelector('.results-section');
  if (resultsSectionEl) frameResizeObserver.observe(resultsSectionEl);

  const tableWrapperEl = document.querySelector('.table-wrapper');
  if (tableWrapperEl) frameResizeObserver.observe(tableWrapperEl);
}

window.addEventListener('resize', () => {
  requestNotifyParentFrameHeight(true, 50);
});

window.addEventListener('message', (event) => {
  const data = event.data;
  if (!data) return;
  if (data.type === 'request-frame-resize' || data.type === 'section-activated' || data.type === 'theme-change') {
    requestNotifyParentFrameHeight(true, 50);
  }
});

// ─── Init ─────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  setupResizeObservers();
  window.addEventListener('load', () => {
    requestNotifyParentFrameHeight(true, 50);
  });
  document.getElementById('logoutBtn').addEventListener('click', handleLogout);

  const includeUnclassifiedCheckbox = document.getElementById('cbIncludeUnclassified');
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

  document.getElementById('clearBisacBtn').addEventListener('click', () => {
    selectedBisacs.clear();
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

  document.getElementById('cbDownloadBtn').addEventListener('click', handleDownload);

  document.querySelector('#cbLibraryBadges .library-badge[data-library="all"]')
    .addEventListener('click', handleLibraryBadgeClick);

  loadLibraryBadges().then(() => loadData());
});
