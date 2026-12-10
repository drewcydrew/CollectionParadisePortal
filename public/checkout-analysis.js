// checkout-analysis.js — Collection-wide checkout history analysis

// ── State ──────────────────────────────────────────────────────────────────────
let rawRows          = [];        // [{ym, library, status, count}] from API
let allMonths        = [];        // contiguous YYYY-MM labels
let allLibraries     = [];        // all library codes present in data
let allStatuses      = [];        // all transaction status types in data
let activeLibraries  = new Set(); // client-side library visibility filter
let activeStatuses   = new Set(); // client-side status visibility filter
let selectedCollections = new Set(); // server-side collection filter
let rangeAMinIdx       = 0;
let rangeAMaxIdx       = 0;
let rangeBMinIdx       = 0;
let rangeBMaxIdx       = 0;
let barChartInstance   = null;
let pieChartInstanceA  = null;
let pieChartInstanceB  = null;
let isLoading          = false;

const CHART_COLORS = [
  '#2196F3', '#FF5722', '#4CAF50', '#FF9800', '#9C27B0',
  '#00BCD4', '#F44336', '#8BC34A', '#795548', '#607D8B',
  '#E91E63', '#3F51B5', '#009688', '#FFC107', '#FF5252',
  '#03A9F4', '#8D6E63', '#78909C', '#FFCA28', '#26A69A',
];

// Draws dotted vertical boundary lines for Period A and Period B on the bar chart
const periodLinesPlugin = {
  id: 'periodLines',
  afterDraw(chart) {
    if (!allMonths.length) return;
    const ctx   = chart.ctx;
    const xAxis = chart.scales.x;
    const yAxis = chart.scales.y;
    if (!xAxis || !yAxis) return;

    const labels = chart.data.labels;
    if (!labels || labels.length < 1) return;

    const top      = yAxis.top;
    const bottom   = yAxis.bottom;
    const halfStep = labels.length > 1
      ? (xAxis.getPixelForValue(labels[1]) - xAxis.getPixelForValue(labels[0])) / 2
      : xAxis.width / 2;

    const periods = [
      { minIdx: rangeAMinIdx, maxIdx: rangeAMaxIdx, color: 'rgba(33,150,243,0.9)',  label: 'A' },
      { minIdx: rangeBMinIdx, maxIdx: rangeBMaxIdx, color: 'rgba(255,87,34,0.9)',   label: 'B' },
    ];

    ctx.save();
    ctx.lineWidth = 2;

    periods.forEach(({ minIdx, maxIdx, color, label }) => {
      if (minIdx < 0 || maxIdx >= labels.length) return;
      const xStart = xAxis.getPixelForValue(labels[minIdx]) - halfStep;
      const xEnd   = xAxis.getPixelForValue(labels[maxIdx]) + halfStep;

      ctx.strokeStyle = color;
      ctx.setLineDash([5, 4]);

      ctx.beginPath(); ctx.moveTo(xStart, top); ctx.lineTo(xStart, bottom); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(xEnd,   top); ctx.lineTo(xEnd,   bottom); ctx.stroke();

      ctx.setLineDash([]);
      ctx.fillStyle    = color;
      ctx.font         = 'bold 11px sans-serif';
      ctx.textAlign    = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`Period ${label}`, (xStart + xEnd) / 2, top - 2);
    });

    ctx.restore();
  },
};

// ── Date utilities ─────────────────────────────────────────────────────────────
function formatYM(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

// ── Init ───────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async function () {
  await loadFilterOptions();
  await loadAnalysisData();
});

// ── Filter options ─────────────────────────────────────────────────────────────
async function loadFilterOptions() {
  try {
    const [libRes, colRes] = await Promise.all([
      fetch('/api/library-codes').then(r => r.json()).catch(() => []),
      fetch('/api/collection-codes').then(r => r.json()).catch(() => []),
    ]);
    buildLibraryFilterBadges(Array.isArray(libRes) ? libRes.filter(Boolean) : []);
    buildCollectionFilterBadges(Array.isArray(colRes) ? colRes.filter(Boolean) : []);
  } catch (e) {
    console.warn('Could not load filter options:', e.message);
    buildCollectionFilterBadges([]);
  }
}

function buildLibraryFilterBadges(libs) {
  const container = document.getElementById('libFilterBadges');
  if (!container) return;
  container.innerHTML = '';

  const allBadge = createBadge('All Libraries', { library: 'all' }, true, 'libAllBadge');
  allBadge.addEventListener('click', handleLibraryBadgeClick);
  container.appendChild(allBadge);

  libs.forEach(lib => {
    const badge = createBadge(lib, { library: lib }, true);
    badge.addEventListener('click', handleLibraryBadgeClick);
    container.appendChild(badge);
  });
}

function buildCollectionFilterBadges(colls) {
  const container = document.getElementById('colFilterBadges');
  if (!container) return;
  container.innerHTML = '';

  const allBadge = createBadge('All Collections', { collection: 'all' }, true, 'colAllBadge');
  allBadge.addEventListener('click', handleCollectionBadgeClick);
  container.appendChild(allBadge);

  colls.forEach(col => {
    const badge = createBadge(col, { collection: col }, true);
    badge.addEventListener('click', handleCollectionBadgeClick);
    container.appendChild(badge);
  });
}

function buildStatusFilterBadges(statuses) {
  const container = document.getElementById('statusFilterBadges');
  if (!container) return;
  container.innerHTML = '';

  const allBadge = createBadge('All Statuses', { status: 'all' }, true, 'statusAllBadge');
  allBadge.addEventListener('click', handleStatusBadgeClick);
  container.appendChild(allBadge);

  statuses.forEach(status => {
    const badge = createBadge(status, { status }, true);
    badge.addEventListener('click', handleStatusBadgeClick);
    container.appendChild(badge);
  });
}

function createBadge(text, dataset, active, id) {
  const div = document.createElement('div');
  div.className = 'library-badge' + (active ? ' active' : '');
  div.textContent = text;
  if (id) div.id = id;
  Object.entries(dataset).forEach(([k, v]) => { div.dataset[k] = v; });
  return div;
}

// ── Badge click handlers ───────────────────────────────────────────────────────
function handleLibraryBadgeClick(event) {
  const badge  = event.currentTarget;
  const lib    = badge.dataset.library;
  const isCtrl = event.ctrlKey || event.metaKey;
  const container = document.getElementById('libFilterBadges');

  if (lib === 'all') {
    activeLibraries = new Set(allLibraries);
    container.querySelectorAll('[data-library]').forEach(b => b.classList.add('active'));
  } else if (isCtrl) {
    if (activeLibraries.has(lib)) { activeLibraries.delete(lib); badge.classList.remove('active'); }
    else                          { activeLibraries.add(lib);    badge.classList.add('active');    }
    const allBadge = document.getElementById('libAllBadge');
    if (allBadge) allBadge.classList.toggle('active', activeLibraries.size === allLibraries.length);
  } else {
    // Plain click — show only this library
    activeLibraries = new Set([lib]);
    container.querySelectorAll('[data-library]').forEach(b =>
      b.classList.toggle('active', b.dataset.library === lib)
    );
    document.getElementById('libAllBadge')?.classList.remove('active');
  }

  renderCharts();
  updateRangeUI();
}

function handleCollectionBadgeClick(event) {
  const badge  = event.currentTarget;
  const col    = badge.dataset.collection;
  const isCtrl = event.ctrlKey || event.metaKey;
  const container = document.getElementById('colFilterBadges');

  if (col === 'all') {
    selectedCollections.clear();
    container.querySelectorAll('[data-collection]').forEach(b => b.classList.add('active'));
  } else if (isCtrl) {
    if (selectedCollections.has(col)) { selectedCollections.delete(col); badge.classList.remove('active'); }
    else                              { selectedCollections.add(col);    badge.classList.add('active');    }
    document.getElementById('colAllBadge')?.classList.remove('active');
  } else {
    // Plain click — select only this, or deselect if already the sole selection
    if (selectedCollections.size === 1 && selectedCollections.has(col)) {
      selectedCollections.clear();
      container.querySelectorAll('[data-collection]').forEach(b => b.classList.add('active'));
      document.getElementById('colAllBadge')?.classList.add('active');
    } else {
      selectedCollections = new Set([col]);
      container.querySelectorAll('[data-collection]').forEach(b =>
        b.classList.toggle('active', b.dataset.collection === col)
      );
      document.getElementById('colAllBadge')?.classList.remove('active');
    }
  }

  loadAnalysisData();
}

function handleStatusBadgeClick(event) {
  const badge  = event.currentTarget;
  const status = badge.dataset.status;
  const isCtrl = event.ctrlKey || event.metaKey;
  const container = document.getElementById('statusFilterBadges');

  if (status === 'all') {
    activeStatuses = new Set(allStatuses);
    container.querySelectorAll('[data-status]').forEach(b => b.classList.add('active'));
  } else if (isCtrl) {
    if (activeStatuses.has(status)) { activeStatuses.delete(status); badge.classList.remove('active'); }
    else                            { activeStatuses.add(status);    badge.classList.add('active');    }
    document.getElementById('statusAllBadge')?.classList.toggle('active', activeStatuses.size === allStatuses.length);
  } else {
    if (activeStatuses.size === 1 && activeStatuses.has(status)) {
      activeStatuses = new Set(allStatuses);
      container.querySelectorAll('[data-status]').forEach(b => b.classList.add('active'));
      document.getElementById('statusAllBadge')?.classList.add('active');
    } else {
      activeStatuses = new Set([status]);
      container.querySelectorAll('[data-status]').forEach(b =>
        b.classList.toggle('active', b.dataset.status === status)
      );
      document.getElementById('statusAllBadge')?.classList.remove('active');
    }
  }

  renderCharts();
  updateRangeUI();
}

// ── Data loading ───────────────────────────────────────────────────────────────
async function loadAnalysisData() {
  if (isLoading) return;
  isLoading = true;
  setLoading(true, 'Loading checkout data\u2026');

  try {
    const params = new URLSearchParams();
    if (selectedCollections.size > 0) {
      params.set('collections', [...selectedCollections].join(','));
    }
    const url = '/api/checkout-analysis' + (params.toString() ? '?' + params : '');
    const res  = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    const data = await res.json();

    rawRows      = data.rows      || [];
    allLibraries = data.libraries || [];
    allStatuses  = data.statuses  || [];
    allMonths    = data.months    || [];

    // Activate all libraries and statuses on every fresh data load
    activeLibraries = new Set(allLibraries);
    activeStatuses  = new Set(allStatuses);
    syncLibraryBadgesWithData();
    buildStatusFilterBadges(allStatuses);

    rangeAMinIdx = 0;
    rangeAMaxIdx = Math.max(0, allMonths.length - 1);
    rangeBMinIdx = 0;
    rangeBMaxIdx = Math.max(0, allMonths.length - 1);

    setLoading(false);
    updateSummaryStats();
    renderCharts();
    setupRangeSlider();
  } catch (err) {
    console.error('Checkout analysis load error:', err);
    setLoading(true, `Error loading data: ${err.message}`);
  } finally {
    isLoading = false;
  }
}

function setLoading(show, message) {
  const el = document.getElementById('loadingMessage');
  if (!el) return;
  if (show) {
    el.innerHTML = `<p style="padding:1rem; color:var(--text-secondary);">${message || 'Loading\u2026'}</p>`;
    el.style.display = 'block';
  } else {
    el.style.display = 'none';
  }
}

function syncLibraryBadgesWithData() {
  const container = document.getElementById('libFilterBadges');
  if (!container) return;
  container.querySelectorAll('[data-library]').forEach(b => {
    if (b.dataset.library === 'all') b.classList.add('active');
    else b.classList.toggle('active', allLibraries.includes(b.dataset.library));
  });
}

function updateSummaryStats() {
  const total   = rawRows.reduce((s, r) => s + (r.count || 0), 0);
  const summary = document.getElementById('statsSummary');

  const statTotal    = document.getElementById('statTotal');
  const statRange    = document.getElementById('statDateRange');
  const statLibCount = document.getElementById('statLibraries');

  if (statTotal)    statTotal.textContent    = total.toLocaleString();
  if (statRange && allMonths.length > 0)
    statRange.textContent = `${formatYM(allMonths[0])} \u2013 ${formatYM(allMonths[allMonths.length - 1])}`;
  if (statLibCount) statLibCount.textContent = allLibraries.length;
  if (summary)      summary.style.display    = '';
}

// ── Charts ─────────────────────────────────────────────────────────────────────
function renderCharts() {
  renderBarChart();
  renderPieChart('A');
  renderPieChart('B');
}

function renderBarChart() {
  const canvas = document.getElementById('barChart');
  if (!canvas) return;
  if (barChartInstance) { barChartInstance.destroy(); barChartInstance = null; }

  const info = document.getElementById('barChartInfo');
  if (allMonths.length === 0) {
    if (info) {
      info.innerHTML = '<p class="no-data-message">No checkout data found for this filter selection.</p>';
      info.style.display = 'block';
    }
    return;
  }
  if (info) info.style.display = 'none';

  const libs          = [...activeLibraries].sort();
  const displayMonths = allMonths.map(formatYM);

  const datasets = libs.map((lib, i) => {
    const color  = CHART_COLORS[i % CHART_COLORS.length];
    const counts = {};
    rawRows.filter(r => r.library === lib && activeStatuses.has(r.status)).forEach(r => {
      counts[r.ym] = (counts[r.ym] || 0) + (r.count || 0);
    });
    return {
      label:           lib,
      data:            allMonths.map(m => counts[m] || 0),
      backgroundColor: color + 'CC',
      borderColor:     color,
      borderWidth:     1,
      borderRadius:    2,
    };
  });

  const style       = getComputedStyle(document.documentElement);
  const textColor   = style.getPropertyValue('--text-secondary').trim() || '#808080';
  const gridColor   = style.getPropertyValue('--border-primary').trim()  || '#E0E0E0';
  const legendColor = style.getPropertyValue('--text-primary').trim()    || '#0A0A0A';

  barChartInstance = new Chart(canvas, {
    type: 'bar',
    data:    { labels: displayMonths, datasets },
    plugins: [periodLinesPlugin],
    options: {
      responsive:          true,
      maintainAspectRatio: false,
      interaction:         { mode: 'index', intersect: false },
      plugins: {
        legend:  { position: 'top', labels: { color: legendColor, font: { size: 11 }, padding: 12, boxWidth: 12 } },
        tooltip: { mode: 'index', intersect: false },
      },
      scales: {
        x: {
          stacked: true,
          ticks:   { color: textColor, maxTicksLimit: 24, maxRotation: 45, minRotation: 0 },
          grid:    { color: gridColor },
        },
        y: {
          stacked:      true,
          beginAtZero:  true,
          ticks:        { color: textColor, precision: 0 },
          grid:         { color: gridColor },
        },
      },
    },
  });
}

function renderPieChart(period) {
  const canvas = document.getElementById(`pieChart${period}`);
  const info   = document.getElementById(`pieChartInfo${period}`);
  if (!canvas) return;

  if (period === 'A') {
    if (pieChartInstanceA) { pieChartInstanceA.destroy(); pieChartInstanceA = null; }
  } else {
    if (pieChartInstanceB) { pieChartInstanceB.destroy(); pieChartInstanceB = null; }
  }

  const minIdx = period === 'A' ? rangeAMinIdx : rangeBMinIdx;
  const maxIdx = period === 'A' ? rangeAMaxIdx : rangeBMaxIdx;

  const rangeMonthSet = new Set(allMonths.slice(minIdx, maxIdx + 1));
  const libCounts     = {};
  rawRows
    .filter(r => activeLibraries.has(r.library) && rangeMonthSet.has(r.ym) && activeStatuses.has(r.status))
    .forEach(r => { libCounts[r.library] = (libCounts[r.library] || 0) + (r.count || 0); });

  const entries = Object.entries(libCounts).sort((a, b) => b[1] - a[1]);

  if (entries.length === 0) {
    if (info) {
      info.innerHTML = '<p class="no-data-message">No data for the selected period.</p>';
      info.style.display = 'block';
    }
    const legend = document.getElementById(`pieLegend${period}`);
    if (legend) legend.innerHTML = '';
    return;
  }
  if (info) info.style.display = 'none';

  const labels = entries.map(([l]) => l);
  const counts = entries.map(([, c]) => c);
  const total  = counts.reduce((a, b) => a + b, 0);
  const colors = labels.map((_, i) => CHART_COLORS[i % CHART_COLORS.length]);

  const chart = new Chart(canvas, {
    type: 'doughnut',
    data: {
      labels,
      datasets: [{
        data:            counts,
        backgroundColor: colors.map(c => c + 'CC'),
        borderColor:     colors,
        borderWidth:     2,
        hoverOffset:     8,
      }],
    },
    options: {
      responsive:          true,
      maintainAspectRatio: true,
      plugins: {
        legend:  { display: false },
        tooltip: {
          callbacks: {
            label: ctx => {
              const pct = total > 0 ? ((ctx.parsed / total) * 100).toFixed(1) : 0;
              return ` ${ctx.label}: ${ctx.parsed.toLocaleString()} (${pct}%)`;
            },
          },
        },
      },
    },
  });

  if (period === 'A') pieChartInstanceA = chart;
  else                pieChartInstanceB = chart;

  buildPieLegend(period, labels, counts, colors, total);
  updatePiePeriodLabel(period);
}

function buildPieLegend(period, labels, counts, colors, total) {
  const container = document.getElementById(`pieLegend${period}`);
  if (!container) return;
  container.innerHTML = labels.map((lbl, i) => {
    const pct = total > 0 ? ((counts[i] / total) * 100).toFixed(1) : '0.0';
    return `<div class="pie-legend-row">
      <span class="pie-legend-color" style="background:${colors[i]};"></span>
      <span class="pie-legend-label">${lbl}</span>
      <span class="pie-legend-count">${counts[i].toLocaleString()}</span>
      <span class="pie-legend-pct">${pct}%</span>
    </div>`;
  }).join('');
}

function updatePiePeriodLabel(period) {
  const el = document.getElementById(`piePeriodLabel${period}`);
  if (!el || allMonths.length === 0) return;
  const minIdx = period === 'A' ? rangeAMinIdx : rangeBMinIdx;
  const maxIdx = period === 'A' ? rangeAMaxIdx : rangeBMaxIdx;
  const from = formatYM(allMonths[minIdx]);
  const to   = formatYM(allMonths[maxIdx]);
  el.textContent = minIdx === maxIdx ? `(${from})` : `(${from} \u2013 ${to})`;
}

// ── Range slider ───────────────────────────────────────────────────────────────
function setupRangeSlider() {
  if (allMonths.length === 0) return;
  const max = allMonths.length - 1;
  setupSingleRangeSlider('A', max);
  setupSingleRangeSlider('B', max);
}

function setupSingleRangeSlider(period, max) {
  const container = document.getElementById(`rangeContainer${period}`);
  const minSlider = document.getElementById(`rangeMin${period}`);
  const maxSlider = document.getElementById(`rangeMax${period}`);
  if (!container || !minSlider || !maxSlider) return;

  const minIdx = period === 'A' ? rangeAMinIdx : rangeBMinIdx;
  const maxIdx = period === 'A' ? rangeAMaxIdx : rangeBMaxIdx;

  minSlider.min = 0; minSlider.max = max; minSlider.value = minIdx;
  maxSlider.min = 0; maxSlider.max = max; maxSlider.value = maxIdx;

  minSlider.oninput = function () {
    if (parseInt(this.value) > parseInt(maxSlider.value)) this.value = maxSlider.value;
    if (period === 'A') rangeAMinIdx = parseInt(this.value);
    else                rangeBMinIdx = parseInt(this.value);
    updateRangeUI(period);
    renderPieChart(period);
    if (barChartInstance) barChartInstance.update('none');
  };
  maxSlider.oninput = function () {
    if (parseInt(this.value) < parseInt(minSlider.value)) this.value = minSlider.value;
    if (period === 'A') rangeAMaxIdx = parseInt(this.value);
    else                rangeBMaxIdx = parseInt(this.value);
    updateRangeUI(period);
    renderPieChart(period);
    if (barChartInstance) barChartInstance.update('none');
  };

  container.style.display = 'block';
  updateRangeUI(period);
}

function updateRangeUI(period) {
  if (period) {
    _updateRangeUIForPeriod(period);
  } else {
    _updateRangeUIForPeriod('A');
    _updateRangeUIForPeriod('B');
  }
}

function _updateRangeUIForPeriod(period) {
  const minSlider = document.getElementById(`rangeMin${period}`);
  const maxSlider = document.getElementById(`rangeMax${period}`);
  const fill      = document.getElementById(`rangeFill${period}`);
  if (!minSlider || !maxSlider || allMonths.length === 0) return;

  const minVal = parseInt(minSlider.value);
  const maxVal = parseInt(maxSlider.value);
  const total  = parseInt(minSlider.max) || 1;

  if (fill) {
    fill.style.left  = (minVal / total * 100).toFixed(2) + '%';
    fill.style.width = ((maxVal - minVal) / total * 100).toFixed(2) + '%';
  }

  const minLbl = document.getElementById(`rangeMinLabel${period}`);
  const maxLbl = document.getElementById(`rangeMaxLabel${period}`);
  if (minLbl && allMonths[minVal]) minLbl.textContent = formatYM(allMonths[minVal]);
  if (maxLbl && allMonths[maxVal]) maxLbl.textContent = formatYM(allMonths[maxVal]);

  const rangeSet = new Set(allMonths.slice(minVal, maxVal + 1));
  const count    = rawRows
    .filter(r => activeLibraries.has(r.library) && rangeSet.has(r.ym) && activeStatuses.has(r.status))
    .reduce((s, r) => s + (r.count || 0), 0);

  const summaryEl = document.getElementById(`rangeSummary${period}`);
  if (summaryEl)
    summaryEl.textContent = `${count.toLocaleString()} checkout${count !== 1 ? 's' : ''} in period`;

  updatePiePeriodLabel(period);
}
