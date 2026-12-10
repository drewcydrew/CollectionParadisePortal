// collection-geography.js — Collection → Geography cross-tab page

// ─── State ────────────────────────────────────────────────────────────────────
let allRows = [];          // [{ collection, geography, count }]
let totalItems = 0;
let selectedCollections = new Set();   // empty = all selected
let selectedGeographies = new Set();   // empty = all selected
let selectedLibraries = ['all'];
let includeUnclassified = true;
let collectionChartInstance = null;
let geographyChartInstance = null;
let lastReportedFrameHeight = 0;

function notifyParentFrameHeight() {
  if (window === window.parent) return;

  const height = Math.max(
    document.body ? document.body.scrollHeight : 0,
    document.documentElement ? document.documentElement.scrollHeight : 0,
    document.body ? document.body.offsetHeight : 0,
    document.documentElement ? document.documentElement.offsetHeight : 0,
    document.body ? document.body.clientHeight : 0,
    document.documentElement ? document.documentElement.clientHeight : 0
  );

  if (!height) return;

  const nextHeight = Math.ceil(height + 24);
  if (Math.abs(nextHeight - lastReportedFrameHeight) < 10) return;

  lastReportedFrameHeight = nextHeight;
  window.parent.postMessage({
    type: 'resize-embedded-frame',
    frameId: 'collectionGeographyFrame',
    height: nextHeight,
  }, '*');
}

// ─── World map state ─────────────────────────────────────────────────────────
let mapSvgElement = null;   // cached SVG DOM node after first load
let mapListenersAttached = false;

// Exact DB geography values that correspond to map regions
const MAP_REGIONS = new Set([
  'Afghanistan', 'Africa', 'Australia', 'Austria',
  'Belgium', 'Bosnia and Herzegovina', 'Brazil', 'Bulgaria',
  'Chile', 'China', 'Colombia', 'Cuba',
  'Czech Republic', 'Denmark', 'Egypt', 'England',
  'France', 'Germany', 'Great Britain', 'Greece',
  'Hong Kong', 'Hungary', 'Iceland', 'India',
  'Indonesia', 'Iran', 'Ireland', 'Israel',
  'Italy', 'Jamaica', 'Japan', 'Lebanon',
  'Mexico', 'Morocco', 'Netherlands', 'New Zealand',
  'Nigeria', 'North Korea', 'Northern Ireland', 'Norway',
  'Pakistan', 'Palestine', 'Papua New Guinea', 'Peru',
  'Philippines', 'Puerto Rico', 'Russia', 'Saudi Arabia',
  'Scotland', 'Singapore', 'South Africa', 'South America',
  'South Korea', 'Sri Lanka', 'Sweden', 'Turkey',
  'United States', 'Wales',
]);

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
  const rows = selectedGeographies.size > 0
    ? allRows.filter(r => selectedGeographies.has(r.geography))
    : allRows;
  const map = {};
  for (const r of rows) map[r.collection] = (map[r.collection] || 0) + r.count;
  return Object.entries(map).sort((a, b) => b[1] - a[1]).map(([label, count]) => ({ label, count }));
}

function getGeographyTotals() {
  const rows = selectedCollections.size > 0
    ? allRows.filter(r => selectedCollections.has(r.collection))
    : allRows;
  const map = {};
  for (const r of rows) map[r.geography] = (map[r.geography] || 0) + r.count;
  return Object.entries(map).sort((a, b) => b[1] - a[1]).map(([label, count]) => ({ label, count }));
}

// ─── Selection toggle ─────────────────────────────────────────────────────────
function toggleSetSelection(set, label, isCtrl) {
  if (!isCtrl) {
    if (set.size === 1 && set.has(label)) {
      set.clear();
    } else {
      set.clear();
      set.add(label);
    }
  } else {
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
function buildChartConfig(items, selected, onClickFn) {
  const labels = items.map(r => r.label);
  const data = items.map(r => r.count);
  const total = data.reduce((a, b) => a + b, 0);

  const backgroundColors = items.map((r, i) => {
    const base = r.label === 'Other' ? OTHER_COLOR : paletteColor(i);
    if (selected.size === 0) return base;
    return selected.has(r.label) ? base : base + '44';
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

function renderGeographyChart() {
  if (geographyChartInstance) {
    geographyChartInstance.destroy();
    geographyChartInstance = null;
  }
  const items = topNWithOther(getGeographyTotals());
  const ctx = document.getElementById('geographyChart').getContext('2d');
  geographyChartInstance = new Chart(ctx, buildChartConfig(items, selectedGeographies, (label, isCtrl) => {
    toggleSetSelection(selectedGeographies, label, isCtrl);
    renderBothCharts();
    updateStats();
    loadResultsTable();
  }));
  renderLegend('geographyLegend', items, selectedGeographies, 'geography');
  updateGeographyLabel();
}

function renderBothCharts() {
  renderCollectionChart();
  renderGeographyChart();
  renderWorldMap();
}

// ─── Legend rendering ─────────────────────────────────────────────────────────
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
        const targetSet = chartType === 'collection' ? selectedCollections : selectedGeographies;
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
  document.getElementById('cgTotalItems').textContent = totalItems.toLocaleString();

  const hasCol = selectedCollections.size > 0;
  const hasGeo = selectedGeographies.size > 0;

  document.getElementById('cgSelectedCollection').textContent =
    !hasCol ? '—' :
    selectedCollections.size === 1 ? [...selectedCollections][0] :
    `${selectedCollections.size} selected`;

  document.getElementById('cgSelectedGeography').textContent =
    !hasGeo ? '—' :
    selectedGeographies.size === 1 ? [...selectedGeographies][0] :
    `${selectedGeographies.size} selected`;

  let matching;
  if (hasCol && hasGeo) {
    matching = allRows
      .filter(r => selectedCollections.has(r.collection) && selectedGeographies.has(r.geography))
      .reduce((s, r) => s + r.count, 0);
  } else if (hasCol) {
    matching = allRows.filter(r => selectedCollections.has(r.collection)).reduce((s, r) => s + r.count, 0);
  } else if (hasGeo) {
    matching = allRows.filter(r => selectedGeographies.has(r.geography)).reduce((s, r) => s + r.count, 0);
  } else {
    matching = totalItems;
  }
  document.getElementById('cgMatchingItems').textContent = matching.toLocaleString();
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

function updateGeographyLabel() {
  const el = document.getElementById('geographySelectedLabel');
  const btn = document.getElementById('clearGeographyBtn');
  if (selectedGeographies.size > 0) {
    el.textContent = selectedGeographies.size === 1
      ? `Selected: ${[...selectedGeographies][0]}`
      : `${selectedGeographies.size} locations selected`;
    el.style.display = 'block';
    btn.style.display = 'inline-block';
  } else {
    el.style.display = 'none';
    btn.style.display = 'none';
  }
}

// ─── World map rendering ─────────────────────────────────────────────────────
function _interpolateBlue(t) {
  // Interpolate from #c8dff0 (t=0) to #1a4f7a (t=1)
  const r = Math.round(200 - t * (200 - 26));
  const g = Math.round(223 - t * (223 - 79));
  const b = Math.round(240 - t * (240 - 122));
  return `rgb(${r},${g},${b})`;
}

async function renderWorldMap() {
  const container = document.getElementById('cgWorldMapContainer');
  if (!container) return;

  // ── First render: load & inject SVG ──────────────────────────────────────
  if (!mapSvgElement) {
    try {
      const res = await fetch('/world-regions.svg');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const svgText = await res.text();
      const parser = new DOMParser();
      const doc = parser.parseFromString(svgText, 'image/svg+xml');
      mapSvgElement = doc.documentElement;
      container.innerHTML = '';
      container.appendChild(mapSvgElement);
    } catch (err) {
      container.textContent = `Could not load map: ${err.message}`;
      return;
    }
  }

  // ── Attach click + hover listeners once ────────────────────────────────
  if (!mapListenersAttached) {
    mapListenersAttached = true;
    const tooltip = document.getElementById('cgMapTooltip');

    mapSvgElement.querySelectorAll('.cg-map-region').forEach(path => {
      const region = path.getAttribute('data-region');

      path.addEventListener('click', (e) => {
        const isCtrl = e.ctrlKey || e.metaKey;
        toggleSetSelection(selectedGeographies, region, isCtrl);
        renderBothCharts();
        updateStats();
        loadResultsTable();
      });

      path.addEventListener('mousemove', (e) => {
        const geoTotals = getGeographyTotals();
        const entry = geoTotals.find(r => r.label === region);
        const count = entry ? entry.count : 0;
        const grandTotal = geoTotals.reduce((s, r) => s + r.count, 0);
        const pct = grandTotal > 0 ? ((count / grandTotal) * 100).toFixed(1) : '0.0';
        tooltip.textContent = `${region}: ${count.toLocaleString()} items (${pct}%)`;
        tooltip.style.display = 'block';
        tooltip.style.left = `${e.clientX + 14}px`;
        tooltip.style.top  = `${e.clientY - 28}px`;
      });

      path.addEventListener('mouseleave', () => {
        tooltip.style.display = 'none';
      });
    });
  }

  // ── Colour & selection styling ─────────────────────────────────────────
  const geoTotals = getGeographyTotals();
  const mapItems = geoTotals.filter(r => MAP_REGIONS.has(r.label));
  const maxCount = mapItems.length > 0 ? Math.max(...mapItems.map(r => r.count)) : 1;
  const countMap = {};
  mapItems.forEach(r => { countMap[r.label] = r.count; });

  const hasSelection = selectedGeographies.size > 0;

  mapSvgElement.querySelectorAll('.cg-map-region').forEach(path => {
    const region = path.getAttribute('data-region');
    const count = countMap[region] || 0;
    const isSelected = selectedGeographies.has(region);

    if (count === 0) {
      path.setAttribute('fill', '#888888');
      path.setAttribute('fill-opacity', '0.20');
    } else {
      const t = count / maxCount;
      path.setAttribute('fill', _interpolateBlue(t));
      if (hasSelection) {
        path.setAttribute('fill-opacity', isSelected ? '0.85' : '0.20');
      } else {
        path.setAttribute('fill-opacity', '0.60');
      }
    }

    if (hasSelection) {
      if (isSelected) {
        path.setAttribute('stroke', '#ffffff');
        path.setAttribute('stroke-width', '3');
      } else {
        path.setAttribute('stroke', '#ffffff');
        path.setAttribute('stroke-width', '1.5');
      }
    } else {
      path.setAttribute('stroke', '#ffffff');
      path.setAttribute('stroke-width', '1.5');
    }
    path.style.opacity = '1';
  });

  // ── Map selection label + clear button ────────────────────────────────
  const labelEl = document.getElementById('mapSelectedLabel');
  const clearBtn = document.getElementById('clearMapBtn');
  if (labelEl && clearBtn) {
    // Intersection of selectedGeographies with MAP_REGIONS
    const mapSelected = [...selectedGeographies].filter(g => MAP_REGIONS.has(g));
    if (mapSelected.length > 0) {
      labelEl.textContent = mapSelected.length === 1
        ? `Selected: ${mapSelected[0]}`
        : `${mapSelected.length} regions selected`;
      labelEl.style.display = 'block';
      clearBtn.style.display = 'inline-block';
    } else {
      labelEl.style.display = 'none';
      clearBtn.style.display = 'none';
    }
  }
}

// ─── Results table ───────────────────────────────────────────────────────────
async function loadResultsTable() {
  const tbody = document.getElementById('cgResultsBody');
  const info  = document.getElementById('cgTableInfo');

  const hasCol = selectedCollections.size > 0;
  const hasGeo = selectedGeographies.size > 0;

  if (!hasCol && !hasGeo) {
    tbody.innerHTML = '<tr><td colspan="15" style="text-align:center;color:var(--text-secondary);padding:2rem;">Select a collection or geography location to see items.</td></tr>';
    info.textContent = '';
    return;
  }

  tbody.innerHTML = '<tr><td colspan="15" style="text-align:center;color:var(--text-secondary);padding:2rem;">Loading…</td></tr>';
  info.textContent = '';

  try {
    const params = ['limit=50'];
    params.push(`includeUnclassified=${includeUnclassified}`);
    if (hasCol) params.push(`collection=${encodeURIComponent([...selectedCollections].join(','))}`);
    if (hasGeo) params.push(`geography=${encodeURIComponent([...selectedGeographies].join(','))}`);
    if (!selectedLibraries.includes('all') && selectedLibraries.length > 0) {
      params.push(`libraryCode=${encodeURIComponent(selectedLibraries.join(','))}`);
    }

    const res = await fetch('/api/collection-geography/items?' + params.join('&'));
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

      const barcodeCell = tr.insertCell();
      if (item.item_barcode) {
        const a = document.createElement('a');
        a.href = `/?barcode=${encodeURIComponent(item.item_barcode)}`;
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

      const titleCell = tr.insertCell();
      if (item.item_barcode) {
        const a = document.createElement('a');
        a.href = `/?barcode=${encodeURIComponent(item.item_barcode)}`;
        a.className = 'book-title-link';
        a.textContent = item.catalog_title || 'N/A';
        titleCell.appendChild(a);
      } else {
        titleCell.textContent = item.catalog_title || 'N/A';
      }

      tr.insertCell().textContent = item.item_category1 || 'N/A';
      tr.insertCell().textContent = item.item_category2 || 'N/A';

      const geoCell = tr.insertCell();
      geoCell.textContent = item.geography || 'N/A';
      if (item.geography) { geoCell.title = item.geography; geoCell.style.fontSize = '0.8rem'; }

      tr.insertCell().textContent = formatDate(item.item_created_date);
      tr.insertCell().textContent = formatDate(item.item_last_activity_date);
      tr.insertCell().textContent = item.item_legacy_total_charges ?? 'N/A';
      tr.insertCell().textContent = formatCost(item.item_price);
    });

    info.textContent = `Showing ${items.length} of ${document.getElementById('cgMatchingItems').textContent} matching items`;
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="15" style="text-align:center;color:var(--text-secondary);padding:2rem;">Error loading items: ${err.message}</td></tr>`;
  }
}

// ─── Data loading ─────────────────────────────────────────────────────────────
async function loadData(resetSelections = true) {
  const status = document.getElementById('cgStatus');
  status.textContent = 'Loading…';
  status.style.display = 'block';

  try {
    const previousCollections = new Set(selectedCollections);
    const previousGeographies = new Set(selectedGeographies);

    const params = [`includeUnclassified=${includeUnclassified}`];
    if (!selectedLibraries.includes('all') && selectedLibraries.length > 0) {
      params.push(`libraryCode=${encodeURIComponent(selectedLibraries.join(','))}`);
    }
    const url = '/api/collection-geography' + (params.length ? '?' + params.join('&') : '');

    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    allRows = data.rows || [];
    totalItems = data.totalItems || 0;

    status.style.display = 'none';

    if (resetSelections) {
      selectedCollections = new Set();
      selectedGeographies = new Set();
    } else {
      const availableCollections = new Set(allRows.map((row) => row.collection));
      const availableGeographies = new Set(allRows.map((row) => row.geography));

      selectedCollections = new Set(
        [...previousCollections].filter((collection) => availableCollections.has(collection))
      );
      selectedGeographies = new Set(
        [...previousGeographies].filter((geography) => availableGeographies.has(geography))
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

    const container = document.getElementById('cgLibraryBadges');
    codes.forEach(code => {
      const badge = document.createElement('div');
      badge.className = 'library-badge';
      badge.setAttribute('data-library', code);
      badge.textContent = code;
      badge.addEventListener('click', handleLibraryBadgeClick);
      container.appendChild(badge);
    });
  } catch (err) {
    console.error('[collection-geography] loadLibraryBadges error:', err);
  }
}

function handleLibraryBadgeClick(event) {
  const badge = event.currentTarget;
  const lib = badge.getAttribute('data-library');
  const isCtrl = event.ctrlKey || event.metaKey;
  const allBadges = document.querySelectorAll('#cgLibraryBadges .library-badge');

  if (lib === 'all') {
    selectedLibraries = ['all'];
    allBadges.forEach(b => b.classList.remove('active'));
    badge.classList.add('active');
  } else if (!isCtrl) {
    selectedLibraries = [lib];
    allBadges.forEach(b => b.classList.remove('active'));
    badge.classList.add('active');
  } else {
    const allBadge = document.querySelector('#cgLibraryBadges .library-badge[data-library="all"]');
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
  const btn = document.getElementById('cgDownloadBtn');
  const status = document.getElementById('cgDownloadStatus');
  btn.disabled = true;
  btn.innerHTML = '<span class="btn-icon">⏳</span> Downloading…';
  status.textContent = '';

  try {
    const params = [`includeUnclassified=${includeUnclassified}`];
    if (selectedCollections.size > 0) params.push(`collection=${encodeURIComponent([...selectedCollections].join(','))}`);
    if (selectedGeographies.size > 0) params.push(`geography=${encodeURIComponent([...selectedGeographies].join(','))}`);
    if (!selectedLibraries.includes('all') && selectedLibraries.length > 0) {
      params.push(`libraryCode=${encodeURIComponent(selectedLibraries.join(','))}`);
    }

    const url = '/api/collection-geography/items' + (params.length ? '?' + params.join('&') : '');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    const items = data.items || [];
    if (items.length === 0) {
      status.textContent = 'No items found for current selection.';
      return;
    }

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
    const geoPart = selectedGeographies.size > 0 ? `_${[...selectedGeographies][0].replace(/[^a-z0-9]/gi, '-').slice(0, 30)}${selectedGeographies.size > 1 ? `-plus${selectedGeographies.size - 1}` : ''}` : '';
    link.download = `collection-geography${colPart}${geoPart}_${dateStr}.csv`;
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

// ─── Init ─────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  window.addEventListener('load', notifyParentFrameHeight);
  document.getElementById('logoutBtn').addEventListener('click', handleLogout);

  const includeUnclassifiedCheckbox = document.getElementById('cgIncludeUnclassified');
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

  document.getElementById('clearGeographyBtn').addEventListener('click', () => {
    selectedGeographies.clear();
    renderBothCharts();
    updateStats();
    loadResultsTable();
  });

  document.getElementById('cgDownloadBtn').addEventListener('click', handleDownload);

  document.getElementById('clearMapBtn').addEventListener('click', () => {
    selectedGeographies.clear();
    renderBothCharts();
    updateStats();
    loadResultsTable();
  });

  document.querySelector('#cgLibraryBadges .library-badge[data-library="all"]')
    .addEventListener('click', handleLibraryBadgeClick);

  loadLibraryBadges().then(() => loadData());
});
