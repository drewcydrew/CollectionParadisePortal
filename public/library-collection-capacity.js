// Library Collection Capacity dashboard page JavaScript

let collectionsData = [];
let librariesData = [];

let selectedLibraryFromChart = null;
let selectedCollectionKey = null;
let selectedGroupName = null;

let librarySortDirection = 'desc';
let collectionSortDirection = 'desc';
let itemCountMode = 'total';

let libraryChart = null;
let collectionChart = null;

let collectionChartMode = 'collection'; // 'collection' | 'group'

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

function notifyParentFrameHeight() {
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
  if (Math.abs(nextHeight - lastReportedFrameHeight) < 12) return;

  lastReportedFrameHeight = nextHeight;
  window.parent.postMessage({
    type: 'resize-embedded-frame',
    frameId: 'appDataLibraryCapacityFrame',
    height: nextHeight,
  }, '*');
}

const COLLECTION_GROUP_MAP = {
  // All Adult Fiction Collections
  'A-FICTION': 'All Adult Fiction Collections',
  'Adult Fiction': 'All Adult Fiction Collections',
  'Action & Adventure': 'All Adult Fiction Collections',
  'Crime & Thriller': 'All Adult Fiction Collections',
  'Historical Fiction': 'All Adult Fiction Collections',
  'Horror': 'All Adult Fiction Collections',
  'Literature & Classics': 'All Adult Fiction Collections',
  'Romance Fiction': 'All Adult Fiction Collections',
  'Science Fiction & Fantasy': 'All Adult Fiction Collections',
  'CRIM-MYST': 'All Adult Fiction Collections',
  'ROMANCE': 'All Adult Fiction Collections',
  'SCIFI-FAN': 'All Adult Fiction Collections',
  'HISTORICAL': 'All Adult Fiction Collections',
  'ACTION': 'All Adult Fiction Collections',
  'LIT-CLASS': 'All Adult Fiction Collections',
  'HORROR': 'All Adult Fiction Collections',

  // All Adult Non-Fiction Collections
  'Arts & Craft': 'All Adult Non-Fiction Collections',
  'Biographies': 'All Adult Non-Fiction Collections',
  'Business': 'All Adult Non-Fiction Collections',
  'Society & Culture': 'All Adult Non-Fiction Collections',
  'Cooking': 'All Adult Non-Fiction Collections',
  'Health & Wellness': 'All Adult Non-Fiction Collections',
  'History': 'All Adult Non-Fiction Collections',
  'Home & Garden': 'All Adult Non-Fiction Collections',
  'Writing & Essays': 'All Adult Non-Fiction Collections',
  'Parenting': 'All Adult Non-Fiction Collections',
  'Science & Technology': 'All Adult Non-Fiction Collections',
  'Travel': 'All Adult Non-Fiction Collections',
  'True Crime': 'All Adult Non-Fiction Collections',
  'BIOGRAPHY': 'All Adult Non-Fiction Collections',
  'HEALTH': 'All Adult Non-Fiction Collections',
  'NONFICTION': 'All Adult Non-Fiction Collections',
  'FOOD-COOK': 'All Adult Non-Fiction Collections',
  'CULT-SOC': 'All Adult Non-Fiction Collections',
  'ARTS-MAKE': 'All Adult Non-Fiction Collections',
  'SCI-TECH': 'All Adult Non-Fiction Collections',
  'TRAV-LEIS': 'All Adult Non-Fiction Collections',
  'HOUSEGARDN': 'All Adult Non-Fiction Collections',
  'BUS-EMPLOY': 'All Adult Non-Fiction Collections',
  'PARENT-EDU': 'All Adult Non-Fiction Collections',
  'REFERENCE': 'All Adult Non-Fiction Collections',
  'NF-LIT-CL': 'All Adult Non-Fiction Collections',
  'TRUECRIME': 'All Adult Non-Fiction Collections',
  'HISTORY': 'All Adult Non-Fiction Collections',

  // All Junior Collections
  'Boardbook': 'All Junior Collections',
  'Junior DVD': 'All Junior Collections',
  'Early Readers': 'All Junior Collections',
  'Junior Fiction': 'All Junior Collections',
  'Junior Graphic': 'All Junior Collections',
  'Junior Non-Fiction': 'All Junior Collections',
  'Picture books': 'All Junior Collections',
  'J-PICBK': 'All Junior Collections',
  'J-FICTION': 'All Junior Collections',
  'J-EASY': 'All Junior Collections',
  'J-NONFIC': 'All Junior Collections',
  'BOARDBK-NH': 'All Junior Collections',
  'J-GRAPHIC': 'All Junior Collections',
  'J-DVD': 'All Junior Collections',
  'J-LOTE': 'All Junior Collections',
  'J-AUDIO-BK': 'All Junior Collections',

  // All Language Collections
  'TURKISH': 'All Language Collections',
  'ESL': 'All Language Collections',
  'SINHALESE': 'All Language Collections',
  'PANJABI': 'All Language Collections',
  'HINDI': 'All Language Collections',
  'ARABIC': 'All Language Collections',
  'TAMIL': 'All Language Collections',
  'ITALIAN': 'All Language Collections',
  'CHINESE': 'All Language Collections',
  'URDU': 'All Language Collections',
  'GREEK': 'All Language Collections',
  'VIETNAMESE': 'All Language Collections',

  // All Teen Collections
  'T-FICTION': 'All Teen Collections',
  'T-GRAPHIC': 'All Teen Collections',
  'VCE': 'All Teen Collections',

  // Other
  'DVD': 'Other',
  'LARGEPRINT': 'Other',
  'AUDIO-BOOK': 'Other',
  'MAGAZINE': 'Other',
  'AD-GRAPHIC': 'Other',
};

function setChartHeight(canvasId, rowCount) {
  const canvas = document.getElementById(canvasId);
  const wrap = canvas?.parentElement;
  if (!wrap) return;

  const safeCount = Math.max(1, Number(rowCount) || 1);
  const minHeight = 360;
  const perBar = 28;
  const maxHeight = 1400;
  const height = Math.min(maxHeight, Math.max(minHeight, safeCount * perBar + 120));
  wrap.style.height = `${height}px`;
}

function formatDecimal(value, maxFractionDigits = 2) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return '-';
  return parsed.toLocaleString(undefined, { maximumFractionDigits: maxFractionDigits });
}

function parseCsvLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    const next = line[i + 1];

    if (char === '"') {
      if (inQuotes && next === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (char === ',' && !inQuotes) {
      result.push(current);
      current = '';
      continue;
    }

    current += char;
  }

  result.push(current);
  return result;
}

function normalizeHeader(header) {
  return String(header || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
}

function parseCapacityCsv(csvText) {
  const lines = String(csvText || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 1) {
    throw new Error('CSV must contain a header row');
  }

  const headers = parseCsvLine(lines[0]).map(normalizeHeader);
  const indexMap = new Map(headers.map((h, idx) => [h, idx]));

  const findHeaderIndex = (aliases) => {
    for (const alias of aliases) {
      if (indexMap.has(alias)) return indexMap.get(alias);
    }
    return -1;
  };

  const libraryIdx = findHeaderIndex(['item_library_code', 'library_code', 'library']);
  const collectionIdx = findHeaderIndex(['item_collection', 'collection_code', 'collection']);
  const capacityIdx = findHeaderIndex(['capacity_metres', 'capacity_m', 'capacity']);
  const avgIdx = findHeaderIndex(['average_width', 'average_width_mm', 'average_width_(mm)', 'average_width_mm']);

  if ([libraryIdx, collectionIdx, capacityIdx, avgIdx].some((idx) => idx < 0)) {
    throw new Error('CSV header must include item_library_code, item_collection, capacity_metres, average_width');
  }

  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const values = parseCsvLine(lines[i]);
    const item_library_code = (values[libraryIdx] || '').trim();
    const item_collection = (values[collectionIdx] || '').trim();
    const capacity_metres = Number((values[capacityIdx] || '').trim());
    const average_width = Number((values[avgIdx] || '').trim());

    if (!item_library_code || !item_collection) {
      throw new Error(`Row ${i + 1}: item_library_code and item_collection are required`);
    }
    if (!Number.isFinite(capacity_metres) || !Number.isFinite(average_width)) {
      throw new Error(`Row ${i + 1}: capacity_metres and average_width must be numeric`);
    }

    rows.push({ item_library_code, item_collection, capacity_metres, average_width });
  }

  return rows;
}

function setStatus(message, isError) {
  const statusEl = document.getElementById('capacityStatus');
  if (!statusEl) return;
  statusEl.textContent = message || '';
  statusEl.style.color = isError ? 'var(--accent-danger, #b91c1c)' : 'var(--text-secondary)';
}

function getItemCountLabelText() {
  return itemCountMode === 'on_shelf' ? 'Items on shelf' : 'Total items';
}

function updateItemCountLabels() {
  const metricLabel = document.getElementById('capacityItemCountLabel');
  const editLabel = document.getElementById('editItemCountLabel');
  const labelText = getItemCountLabelText();
  if (metricLabel) metricLabel.textContent = `${labelText}:`;
  if (editLabel) editLabel.textContent = labelText;
}

function calculateUsedSpace(record) {
  if (Number.isFinite(record.used_space_metres)) {
    return record.used_space_metres;
  }
  const itemCount = Number(record.item_count || 0);
  const averageWidth = Number(record.average_width);
  if (!Number.isFinite(itemCount) || !Number.isFinite(averageWidth)) {
    return null;
  }
  return (itemCount * averageWidth) / 1000;
}

function calculatePercentageUsed(record) {
  if (Number.isFinite(record.percentage_used)) {
    return record.percentage_used;
  }
  const usedSpace = calculateUsedSpace(record);
  const capacity = Number(record.capacity_metres);
  if (!Number.isFinite(usedSpace) || !Number.isFinite(capacity) || capacity <= 0) {
    return null;
  }
  return (usedSpace / capacity) * 100;
}

function getFillColor(percentage) {
  if (!Number.isFinite(percentage)) return '#94a3b8';
  if (percentage >= 90) return '#dc2626';
  if (percentage >= 70) return '#d97706';
  return '#16a34a';
}

function updateMetrics() {
  const rowCountEl = document.getElementById('capacityRowCount');
  const itemCountEl = document.getElementById('capacityItemCount');
  const totalMetresEl = document.getElementById('capacityTotalMetres');
  const usedMetresEl = document.getElementById('capacityUsedMetres');
  const summaryEl = document.getElementById('capacitySortSummary');
  const infoEl = document.getElementById('capacityResultsInfo');

  const totalItems = collectionsData.reduce((sum, row) => sum + (row.item_count || 0), 0);
  const totalCapacity = collectionsData.reduce((sum, row) => sum + (Number.isFinite(row.capacity_metres) ? row.capacity_metres : 0), 0);
  const totalUsed = collectionsData.reduce((sum, row) => {
    const used = calculateUsedSpace(row);
    return sum + (Number.isFinite(used) ? used : 0);
  }, 0);

  if (rowCountEl) rowCountEl.textContent = collectionsData.length.toLocaleString();
  if (itemCountEl) itemCountEl.textContent = totalItems.toLocaleString();
  if (totalMetresEl) totalMetresEl.textContent = formatDecimal(totalCapacity, 1);
  if (usedMetresEl) usedMetresEl.textContent = formatDecimal(totalUsed, 1);
  if (summaryEl) summaryEl.textContent = `Library ${librarySortDirection}, Collection ${collectionSortDirection}`;
  if (infoEl) infoEl.textContent = `Loaded ${collectionsData.length.toLocaleString()} collection row(s)`;
  updateItemCountLabels();
}

function updateSortIndicators() {
  const libraryIndicator = document.getElementById('librarySortIndicator');
  const collectionIndicator = document.getElementById('collectionSortIndicator');
  if (libraryIndicator) libraryIndicator.textContent = librarySortDirection === 'asc' ? '↑' : '↓';
  if (collectionIndicator) collectionIndicator.textContent = collectionSortDirection === 'asc' ? '↑' : '↓';
}

function buildLibrarySummaryFromCollections(rows) {
  const map = new Map();

  rows.forEach((row) => {
    const key = row.item_library_code;
    if (!map.has(key)) {
      map.set(key, {
        library_code: key,
        total_items: 0,
        total_capacity_metres: 0,
        weighted_capacity_metres: 0,
        weighted_used_space_metres: 0,
        collection_count: 0,
      });
    }

    const bucket = map.get(key);
    const used = calculateUsedSpace(row);
    const capacity = Number(row.capacity_metres);

    bucket.total_items += Number(row.item_count || 0);
    bucket.collection_count += 1;

    if (Number.isFinite(capacity)) {
      bucket.total_capacity_metres += capacity;
    }

    if (Number.isFinite(capacity) && capacity > 0 && Number.isFinite(used)) {
      bucket.weighted_capacity_metres += capacity;
      bucket.weighted_used_space_metres += used;
    }
  });

  return Array.from(map.values()).map((lib) => ({
    ...lib,
    total_used_space_metres: lib.weighted_used_space_metres,
    percentage_used: lib.weighted_capacity_metres > 0
      ? (lib.weighted_used_space_metres / lib.weighted_capacity_metres) * 100
      : null,
  }));
}

function getActiveLibrarySelection() {
  if (selectedLibraryFromChart) {
    return selectedLibraryFromChart;
  }
  return document.getElementById('libraryFilterSelect')?.value || '';
}

function getCollectionRowsForChart() {
  const activeLibrary = getActiveLibrarySelection();
  if (!activeLibrary) {
    return [];
  }
  return collectionsData.filter((row) => row.item_library_code === activeLibrary);
}

function renderLibraryChart() {
  const canvas = document.getElementById('libraryChartCanvas');
  if (!canvas) return;

  const rows = [...librariesData].sort((a, b) => {
    const av = Number.isFinite(a.percentage_used) ? a.percentage_used : -Infinity;
    const bv = Number.isFinite(b.percentage_used) ? b.percentage_used : -Infinity;
    return librarySortDirection === 'asc' ? av - bv : bv - av;
  });

  const labels = rows.map((r) => r.library_code);
  const values = rows.map((r) => (Number.isFinite(r.percentage_used) ? r.percentage_used : 0));
  const colors = rows.map((r) => getFillColor(r.percentage_used));

  setChartHeight('libraryChartCanvas', rows.length);

  if (libraryChart) {
    libraryChart.destroy();
  }

  libraryChart = new Chart(canvas, {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        label: 'Percentage Used',
        data: values,
        backgroundColor: colors,
        borderRadius: 6,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      indexAxis: 'y',
      onClick: (_, elements) => {
        if (!elements.length) return;
        const index = elements[0].index;
        const clickedLibrary = rows[index].library_code;
        selectedLibraryFromChart = selectedLibraryFromChart === clickedLibrary ? null : clickedLibrary;
        selectedCollectionKey = null;
        selectedGroupName = null;
        renderCollectionChart();
        renderEditPanel();
      },
      scales: {
        x: {
          min: 0,
          max: 100,
          ticks: {
            callback: (value) => `${value}%`,
          },
        },
        y: {
          ticks: {
            autoSkip: false,
          },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => {
              const row = rows[ctx.dataIndex];
              const pct = Number.isFinite(row.percentage_used) ? `${row.percentage_used.toFixed(1)}%` : '-';
              return [
                `Used: ${formatDecimal(row.total_used_space_metres, 1)} m`,
                `Capacity: ${formatDecimal(row.total_capacity_metres, 1)} m`,
                `${getItemCountLabelText()}: ${formatDecimal(row.total_items, 0)}`,
                `Filled: ${pct}`,
              ];
            },
          },
        },
      },
    },
  });
}

function buildGroupSummaryFromCollections(rows) {
  const map = new Map();

  rows.forEach((row) => {
    const groupName = COLLECTION_GROUP_MAP[row.item_collection] || 'Uncategorized';

    if (!map.has(groupName)) {
      map.set(groupName, {
        group_name: groupName,
        item_count: 0,
        capacity_metres: 0,
        used_space_metres: 0,
      });
    }

    const bucket = map.get(groupName);
    bucket.item_count += Number(row.item_count || 0);

    const capacity = Number.isFinite(row.capacity_metres) ? row.capacity_metres : 0;
    bucket.capacity_metres += capacity;

    const used = Number.isFinite(row.used_space_metres) ? row.used_space_metres : calculateUsedSpace(row);
    if (Number.isFinite(used)) {
      bucket.used_space_metres += used;
    }
  });

  return Array.from(map.values()).map((g) => ({
    ...g,
    percentage_used: g.capacity_metres > 0
      ? (g.used_space_metres / g.capacity_metres) * 100
      : null,
  }));
}

function setCollectionChartMode(mode) {
  collectionChartMode = mode === 'group' ? 'group' : 'collection';
  selectedCollectionKey = null;
  selectedGroupName = null;
  renderCollectionChart();
  renderEditPanel();
}

function renderGroupDetailPanel() {
  const groupDetailEl = document.getElementById('groupDetailContent');
  const emptyEl = document.getElementById('editPanelEmpty');
  const editContentEl = document.getElementById('editPanelContent');
  if (!groupDetailEl) return;

  if (emptyEl) emptyEl.style.display = 'none';
  if (editContentEl) editContentEl.style.display = 'none';

  const activeLibrary = getActiveLibrarySelection();
  const collectionRows = getCollectionRowsForChart()
    .filter((row) => (COLLECTION_GROUP_MAP[row.item_collection] || 'Uncategorized') === selectedGroupName)
    .sort((a, b) => {
      const av = calculatePercentageUsed(a);
      const bv = calculatePercentageUsed(b);
      return (Number.isFinite(bv) ? bv : -Infinity) - (Number.isFinite(av) ? av : -Infinity);
    });

  const totalItems = collectionRows.reduce((s, r) => s + (r.item_count || 0), 0);
  const totalCapacity = collectionRows.reduce((s, r) => s + (Number.isFinite(r.capacity_metres) ? r.capacity_metres : 0), 0);
  const totalUsed = collectionRows.reduce((s, r) => {
    const u = Number.isFinite(r.used_space_metres) ? r.used_space_metres : calculateUsedSpace(r);
    return s + (Number.isFinite(u) ? u : 0);
  }, 0);
  const totalPct = totalCapacity > 0 ? (totalUsed / totalCapacity) * 100 : null;

  const headerStyle = 'text-align:right;padding:0.3rem 0.4rem;color:var(--text-tertiary);text-transform:uppercase;letter-spacing:0.05em;font-size:0.75rem;font-weight:600;';
  const headerStyleLeft = headerStyle.replace('text-align:right', 'text-align:left');
  const cellStyle = 'padding:0.3rem 0.4rem;color:var(--text-secondary);font-variant-numeric:tabular-nums;text-align:right;border-bottom:1px solid color-mix(in srgb,var(--border-primary) 50%,transparent);';
  const cellStyleLeft = cellStyle.replace('text-align:right', 'text-align:left') + 'color:var(--text-primary);';
  const footStyle = 'text-align:right;padding:0.35rem 0.4rem;color:var(--text-primary);font-variant-numeric:tabular-nums;font-weight:650;border-top:2px solid var(--border-primary);';
  const footStyleLeft = footStyle.replace('text-align:right', 'text-align:left');

  let rows = '';
  for (const row of collectionRows) {
    const used = Number.isFinite(row.used_space_metres) ? row.used_space_metres : calculateUsedSpace(row);
    const pct = calculatePercentageUsed(row);
    const pctStr = Number.isFinite(pct) ? `${pct.toFixed(1)}%` : '-';
    rows += `<tr>
      <td style="${cellStyleLeft}">${row.item_collection}</td>
      <td style="${cellStyle}">${formatDecimal(row.item_count, 0)}</td>
      <td style="${cellStyle}">${formatDecimal(row.capacity_metres, 2)}</td>
      <td style="${cellStyle}">${formatDecimal(used, 2)}</td>
      <td style="${cellStyle}color:${getFillColor(pct)};font-weight:650;">${pctStr}</td>
    </tr>`;
  }

  const totalPctStr = Number.isFinite(totalPct) ? `${totalPct.toFixed(1)}%` : '-';
  groupDetailEl.innerHTML = `
    <div style="margin-bottom:0.65rem;">
      <div style="font-weight:650;font-size:0.95rem;color:var(--text-primary);">${selectedGroupName}</div>
      <div style="font-size:0.82rem;color:var(--text-tertiary);margin-top:0.15rem;">${activeLibrary || 'All libraries'} &middot; ${collectionRows.length} collection(s)</div>
    </div>
    <div style="overflow-x:auto;">
      <table style="width:100%;border-collapse:collapse;font-size:0.85rem;">
        <thead><tr>
          <th style="${headerStyleLeft}">${getItemCountLabelText().replace('Items', 'Collection')}</th>
          <th style="${headerStyle}">${getItemCountLabelText()}</th>
          <th style="${headerStyle}">Cap (m)</th>
          <th style="${headerStyle}">Used (m)</th>
          <th style="${headerStyle}">Filled</th>
        </tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr>
          <td style="${footStyleLeft}">Total</td>
          <td style="${footStyle}">${formatDecimal(totalItems, 0)}</td>
          <td style="${footStyle}">${formatDecimal(totalCapacity, 2)}</td>
          <td style="${footStyle}">${formatDecimal(totalUsed, 2)}</td>
          <td style="${footStyle}color:${getFillColor(totalPct)};">${totalPctStr}</td>
        </tr></tfoot>
      </table>
    </div>`;

  groupDetailEl.style.display = 'block';
}

function renderCollectionChart() {
  const canvas = document.getElementById('collectionChartCanvas');
  if (!canvas) return;

  const subtitle = document.getElementById('collectionChartSubtitle');
  const activeLibrary = getActiveLibrarySelection();

  if (collectionChartMode === 'group') {
    if (subtitle) {
      subtitle.textContent = activeLibrary
        ? `Showing collection groups for ${activeLibrary}`
        : 'Select a library to view collection group occupancy.';
    }

    if (!activeLibrary) {
      selectedCollectionKey = null;
    }

    const groupRows = buildGroupSummaryFromCollections(getCollectionRowsForChart()).sort((a, b) => {
      const av = Number.isFinite(a.percentage_used) ? a.percentage_used : -Infinity;
      const bv = Number.isFinite(b.percentage_used) ? b.percentage_used : -Infinity;
      return collectionSortDirection === 'asc' ? av - bv : bv - av;
    });

    const labels = groupRows.map((r) => r.group_name);
    const values = groupRows.map((r) => (Number.isFinite(r.percentage_used) ? r.percentage_used : 0));
    const colors = groupRows.map((r) => getFillColor(r.percentage_used));

    setChartHeight('collectionChartCanvas', groupRows.length);

    if (collectionChart) {
      collectionChart.destroy();
    }

    collectionChart = new Chart(canvas, {
      type: 'bar',
      data: {
        labels,
        datasets: [{
          label: 'Percentage Used',
          data: values,
          backgroundColor: colors,
          borderRadius: 6,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        indexAxis: 'y',
        onClick: (_, elements) => {
          if (!elements.length) return;
          const index = elements[0].index;
          const clickedGroup = groupRows[index].group_name;
          selectedGroupName = selectedGroupName === clickedGroup ? null : clickedGroup;
          renderEditPanel();
        },
        scales: {
          x: {
            min: 0,
            max: 100,
            ticks: {
              callback: (value) => `${value}%`,
            },
          },
          y: {
            ticks: {
              autoSkip: false,
            },
          },
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const row = groupRows[ctx.dataIndex];
                const pct = Number.isFinite(row.percentage_used) ? `${row.percentage_used.toFixed(1)}%` : '-';
                return [
                  `${getItemCountLabelText()}: ${formatDecimal(row.item_count, 0)}`,
                  `Capacity: ${formatDecimal(row.capacity_metres, 2)} m`,
                  `Used: ${formatDecimal(row.used_space_metres, 2)} m`,
                  `Filled: ${pct}`,
                ];
              },
            },
          },
        },
      },
    });
    return;
  }

  // --- By Collection mode ---
  if (subtitle) {
    subtitle.textContent = activeLibrary
      ? `Showing collections for ${activeLibrary}`
      : 'Select a library to view collection occupancy.';
  }

  const rows = getCollectionRowsForChart().sort((a, b) => {
    const av = calculatePercentageUsed(a);
    const bv = calculatePercentageUsed(b);
    const safeA = Number.isFinite(av) ? av : -Infinity;
    const safeB = Number.isFinite(bv) ? bv : -Infinity;
    return collectionSortDirection === 'asc' ? safeA - safeB : safeB - safeA;
  });

  const labels = rows.map((r) => `${r.item_collection}`);
  const values = rows.map((r) => {
    const pct = calculatePercentageUsed(r);
    return Number.isFinite(pct) ? pct : 0;
  });
  const colors = rows.map((r) => getFillColor(calculatePercentageUsed(r)));

  if (!activeLibrary) {
    selectedCollectionKey = null;
  }

  setChartHeight('collectionChartCanvas', rows.length);

  if (collectionChart) {
    collectionChart.destroy();
  }

  collectionChart = new Chart(canvas, {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        label: 'Percentage Used',
        data: values,
        backgroundColor: colors,
        borderRadius: 6,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      indexAxis: 'y',
      onClick: (_, elements) => {
        if (!elements.length) return;
        const index = elements[0].index;
        selectedCollectionKey = `${rows[index].item_library_code}||${rows[index].item_collection}`;
        renderEditPanel();
      },
      scales: {
        x: {
          min: 0,
          max: 100,
          ticks: {
            callback: (value) => `${value}%`,
          },
        },
        y: {
          ticks: {
            autoSkip: false,
          },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: (items) => {
              const row = rows[items[0].dataIndex];
              return `${row.item_library_code} - ${row.item_collection}`;
            },
            label: (ctx) => {
              const row = rows[ctx.dataIndex];
              const used = calculateUsedSpace(row);
              const pct = calculatePercentageUsed(row);
              return [
                `${getItemCountLabelText()}: ${formatDecimal(row.item_count, 0)}`,
                `Capacity: ${formatDecimal(row.capacity_metres, 2)} m`,
                `Average Width: ${formatDecimal(row.average_width, 2)} mm`,
                `Used: ${formatDecimal(used, 2)} m`,
                `Filled: ${Number.isFinite(pct) ? `${pct.toFixed(1)}%` : '-'}`,
              ];
            },
          },
        },
      },
    },
  });
}

function findSelectedCollection() {
  if (!selectedCollectionKey) return null;
  return collectionsData.find((row) => `${row.item_library_code}||${row.item_collection}` === selectedCollectionKey) || null;
}

function renderEditPanel() {
  const emptyEl = document.getElementById('editPanelEmpty');
  const contentEl = document.getElementById('editPanelContent');
  const groupDetailEl = document.getElementById('groupDetailContent');
  const titleEl = document.getElementById('editCardTitle');

  if (collectionChartMode === 'group') {
    if (titleEl) titleEl.textContent = 'Collection Group Detail';
    if (contentEl) contentEl.style.display = 'none';
    if (selectedGroupName) {
      renderGroupDetailPanel();
      return;
    }
    if (groupDetailEl) groupDetailEl.style.display = 'none';
    if (emptyEl) {
      emptyEl.style.display = 'block';
      emptyEl.textContent = 'Click a group bar to see the collection breakdown.';
    }
    return;
  }

  if (titleEl) titleEl.textContent = 'Edit Collection Capacity';
  if (groupDetailEl) groupDetailEl.style.display = 'none';

  const activeLibrary = getActiveLibrarySelection();
  const selected = findSelectedCollection();
  if (!selected) {
    if (emptyEl) emptyEl.style.display = 'block';
    if (emptyEl) {
      emptyEl.textContent = activeLibrary
        ? 'Select a collection bar to inspect and edit capacity values.'
        : 'Select a library, then select a collection bar to inspect and edit capacity values.';
    }
    if (contentEl) contentEl.style.display = 'none';
    return;
  }

  if (emptyEl) emptyEl.style.display = 'none';
  if (contentEl) contentEl.style.display = 'block';

  document.getElementById('editLibraryCode').textContent = selected.item_library_code;
  document.getElementById('editCollectionCode').textContent = selected.item_collection;
  document.getElementById('editItemCount').textContent = formatDecimal(selected.item_count, 0);
  document.getElementById('editUsedSpace').textContent = `${formatDecimal(calculateUsedSpace(selected), 2)} m`;
  const pct = calculatePercentageUsed(selected);
  document.getElementById('editPercentageUsed').textContent = Number.isFinite(pct) ? `${pct.toFixed(1)}%` : '-';

  document.getElementById('editCapacityInput').value = Number.isFinite(selected.capacity_metres) ? selected.capacity_metres : '';
  document.getElementById('editAverageWidthInput').value = Number.isFinite(selected.average_width) ? selected.average_width : '';
}

function validateNumericInput(value, label) {
  const trimmed = String(value).trim();
  if (trimmed === '') return `${label} cannot be blank`;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return `${label} must be a valid number`;
  return null;
}

async function saveSelectedCollection() {
  const selected = findSelectedCollection();
  if (!selected) return;

  const capacityInput = document.getElementById('editCapacityInput');
  const avgInput = document.getElementById('editAverageWidthInput');

  const capErr = validateNumericInput(capacityInput.value, 'Capacity');
  if (capErr) {
    alert(capErr);
    return;
  }

  const avgErr = validateNumericInput(avgInput.value, 'Average Width');
  if (avgErr) {
    alert(avgErr);
    return;
  }

  setStatus('Saving collection values...', false);

  try {
    const response = await fetch(
      `/api/library-collection-capacity/${encodeURIComponent(selected.item_library_code)}/${encodeURIComponent(selected.item_collection)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          capacity_metres: Number(capacityInput.value),
          average_width: Number(avgInput.value),
        }),
      }
    );

    const result = await response.json();
    if (!response.ok || !result.success) {
      throw new Error(result.error || `HTTP ${response.status}`);
    }

    const target = collectionsData.find((row) =>
      row.item_library_code === selected.item_library_code && row.item_collection === selected.item_collection
    );

    if (target) {
      target.capacity_metres = result.row.capacity_metres;
      target.average_width = result.row.average_width;
      target.used_space_metres = calculateUsedSpace(target);
      target.percentage_used = calculatePercentageUsed(target);
    }

    librariesData = buildLibrarySummaryFromCollections(collectionsData);
    updateMetrics();
    renderLibraryChart();
    renderCollectionChart();
    renderEditPanel();
    setStatus(`Saved ${selected.item_library_code} / ${selected.item_collection}`, false);
  } catch (error) {
    console.error('Error saving collection:', error);
    alert(`Failed to save changes: ${error.message}`);
    setStatus('Failed to save collection values.', true);
  }
}

function cancelSelectedCollectionEdit() {
  renderEditPanel();
  setStatus('', false);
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

async function loadLibraryDropdown() {
  const selectEl = document.getElementById('libraryFilterSelect');
  if (!selectEl) return;

  try {
    const response = await fetch('/api/library-codes');
    const data = await response.json();
    if (!response.ok || !Array.isArray(data)) {
      throw new Error('Failed to load library codes');
    }

    const currentValue = selectEl.value;
    selectEl.innerHTML = '';

    const allOption = document.createElement('option');
    allOption.value = '';
    allOption.textContent = 'All libraries';
    selectEl.appendChild(allOption);

    data.forEach((code) => {
      const option = document.createElement('option');
      option.value = code;
      option.textContent = code;
      selectEl.appendChild(option);
    });

    if (currentValue && data.includes(currentValue)) {
      selectEl.value = currentValue;
    }
  } catch (error) {
    console.error('Error loading library dropdown:', error);
    setStatus('Could not load library list. You can still use chart selection.', true);
  }
}

async function loadDashboardData() {
  setStatus('Loading capacity dashboard...', false);

  try {
    const libraryCode = document.getElementById('libraryFilterSelect')?.value || '';
    const collectionCode = document.getElementById('collectionFilterInput')?.value.trim() || '';
    const selectedMode = document.getElementById('itemCountModeSelect')?.value || 'total';
    itemCountMode = selectedMode === 'on_shelf' ? 'on_shelf' : 'total';

    const params = new URLSearchParams();
    if (libraryCode) params.set('libraryCode', libraryCode);
    if (collectionCode) params.set('collectionCode', collectionCode);
    params.set('itemMode', itemCountMode);

    const url = `/api/library-collection-capacity${params.toString() ? `?${params.toString()}` : ''}`;
    const response = await fetch(url);
    const result = await response.json();

    if (!response.ok || !result.success) {
      throw new Error(result.error || `HTTP ${response.status}`);
    }

    if (result.item_mode === 'on_shelf' || result.item_mode === 'total') {
      itemCountMode = result.item_mode;
    }

    collectionsData = Array.isArray(result.rows) ? result.rows : [];
    librariesData = Array.isArray(result.libraries) && result.libraries.length > 0
      ? result.libraries
      : buildLibrarySummaryFromCollections(collectionsData);

    if (selectedLibraryFromChart && !librariesData.some((l) => l.library_code === selectedLibraryFromChart)) {
      selectedLibraryFromChart = null;
    }

    if (selectedCollectionKey && !findSelectedCollection()) {
      selectedCollectionKey = null;
    }

    selectedGroupName = null;

    updateMetrics();
    updateSortIndicators();
    renderLibraryChart();
    renderCollectionChart();
    renderEditPanel();
    setStatus('', false);
    window.setTimeout(notifyParentFrameHeight, 100);
  } catch (error) {
    console.error('Error loading dashboard data:', error);
    collectionsData = [];
    librariesData = [];
    updateMetrics();
    renderEditPanel();
    setStatus('Failed to load capacity dashboard data.', true);
  }
}

async function refreshDashboard() {
  const refreshBtn = document.getElementById('refreshCapacityBtn');
  if (refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.textContent = 'Refreshing...';
  }

  await loadDashboardData();

  if (refreshBtn) {
    refreshBtn.disabled = false;
    refreshBtn.textContent = 'Refresh';
  }
}

async function downloadCapacityCsv() {
  setStatus('Preparing CSV download...', false);
  try {
    const response = await fetch('/api/library-collection-capacity/download-csv');
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `library_collection_capacity_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setStatus('CSV download started.', false);
  } catch (error) {
    console.error('CSV download error:', error);
    setStatus('Failed to download CSV.', true);
  }
}

function triggerCsvUploadPicker() {
  document.getElementById('capacityCsvFileInput')?.click();
}

async function handleCsvFileSelected(event) {
  const input = event.target;
  const file = input.files && input.files[0];
  if (!file) return;

  try {
    const csvText = await file.text();
    const rows = parseCapacityCsv(csvText);

    const confirmed = confirm(
      `Replace entire library_collection_capacity table with ${rows.length} row(s) from ${file.name}?\n\nThis will delete existing rows and insert only CSV rows.`
    );
    if (!confirmed) {
      input.value = '';
      return;
    }

    setStatus(`Replacing table from ${file.name}...`, false);

    const response = await fetch('/api/library-collection-capacity/replace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rows }),
    });

    const result = await response.json();
    if (!response.ok || !result.success) {
      throw new Error(result.error || `HTTP ${response.status}`);
    }

    selectedLibraryFromChart = null;
    selectedCollectionKey = null;

    await loadDashboardData();
    setStatus(`Table replaced successfully with ${rows.length} row(s).`, false);
  } catch (error) {
    console.error('CSV upload/replace error:', error);
    alert(`CSV upload failed: ${error.message}`);
    setStatus('Failed to replace table from CSV.', true);
  } finally {
    input.value = '';
  }
}

document.addEventListener('DOMContentLoaded', function() {
  document.getElementById('mainMenuBtn')?.addEventListener('click', navigateToMainMenu);
  document.getElementById('logoutBtn')?.addEventListener('click', handleLogout);
  document.getElementById('refreshCapacityBtn')?.addEventListener('click', refreshDashboard);
  document.getElementById('applyFiltersBtn')?.addEventListener('click', () => {
    selectedLibraryFromChart = null;
    selectedCollectionKey = null;
    loadDashboardData();
  });
  document.getElementById('clearLibrarySelectionBtn')?.addEventListener('click', () => {
    selectedLibraryFromChart = null;
    selectedCollectionKey = null;
    selectedGroupName = null;
    const libraryFilterSelect = document.getElementById('libraryFilterSelect');
    if (libraryFilterSelect) libraryFilterSelect.value = '';
    renderCollectionChart();
    renderEditPanel();
  });

  document.getElementById('libraryFilterSelect')?.addEventListener('change', () => {
    selectedLibraryFromChart = null;
    selectedCollectionKey = null;
    loadDashboardData();
  });

  document.getElementById('collectionFilterInput')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      selectedLibraryFromChart = null;
      selectedCollectionKey = null;
      loadDashboardData();
    }
  });

  document.getElementById('itemCountModeSelect')?.addEventListener('change', () => {
    selectedLibraryFromChart = null;
    selectedCollectionKey = null;
    loadDashboardData();
  });

  document.getElementById('librarySortBtn')?.addEventListener('click', () => {
    librarySortDirection = librarySortDirection === 'asc' ? 'desc' : 'asc';
    updateSortIndicators();
    renderLibraryChart();
  });

  document.getElementById('collectionSortBtn')?.addEventListener('click', () => {
    collectionSortDirection = collectionSortDirection === 'asc' ? 'desc' : 'asc';
    updateSortIndicators();
    renderCollectionChart();
  });

  document.getElementById('collectionChartModeSelect')?.addEventListener('change', (event) => {
    setCollectionChartMode(event.target.value);
  });

  document.getElementById('saveEditBtn')?.addEventListener('click', saveSelectedCollection);
  document.getElementById('cancelEditBtn')?.addEventListener('click', cancelSelectedCollectionEdit);
  document.getElementById('downloadCapacityCsvBtn')?.addEventListener('click', downloadCapacityCsv);
  document.getElementById('uploadCapacityCsvBtn')?.addEventListener('click', triggerCsvUploadPicker);
  document.getElementById('capacityCsvFileInput')?.addEventListener('change', handleCsvFileSelected);

  window.addEventListener('resize', notifyParentFrameHeight);

  updateItemCountLabels();
  loadLibraryDropdown().then(() => {
    loadDashboardData();
    window.setTimeout(notifyParentFrameHeight, 200);
  });
});
