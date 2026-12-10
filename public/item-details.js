// item-details.js — Standalone item details page logic

let checkoutsChartInstance = null;
let timelineChartInstance  = null;
let allTransactions  = [];
let activeDescTypes  = new Set();
let rangeMonths      = [];   // contiguous YYYY-MM labels across all transactions
let rangeSplitIdx    = 0;    // index into rangeMonths — split point for before/after
let timelineSegments = [];
let locationChartInstances = []; // one mini Chart.js instance per distinct location
let allLocationLabels = [];
let descTypeColorMap = {};       // shared trans_stat_desc -> color, reused across main + per-location charts

function refreshThemeSensitiveCharts() {
  if (checkoutsChartInstance || rangeMonths.length > 0) {
    renderCheckoutsChart();
  }

  if (timelineSegments.length > 0) {
    renderTimelineChart(timelineSegments);
  }

  if (allLocationLabels.length > 0) {
    renderLocationCharts();
  }
}

const themeObserver = new MutationObserver((mutations) => {
  for (const mutation of mutations) {
    if (mutation.type === 'attributes' && mutation.attributeName === 'data-theme') {
      refreshThemeSensitiveCharts();
      break;
    }
  }
});

themeObserver.observe(document.documentElement, {
  attributes: true,
  attributeFilter: ['data-theme']
});

const CHART_COLORS = [
  '#2196F3', '#FF5722', '#4CAF50', '#FF9800', '#9C27B0',
  '#00BCD4', '#F44336', '#8BC34A', '#795548', '#607D8B',
  '#E91E63', '#3F51B5', '#009688', '#FFC107', '#FF5252'
];

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ---- date utilities --------------------------------------------------------

function normaliseYM(raw) {
  const d = new Date(raw);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function formatYM(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

function buildContiguousMonths(minYM, maxYM) {
  const months = [];
  let cur = minYM;
  while (cur <= maxYM) {
    months.push(cur);
    const [y, m] = cur.split('-').map(Number);
    cur = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  }
  return months;
}

function normalizeLocation(raw) {
  const text = String(raw || '').trim();
  return text || 'Unknown';
}

document.addEventListener('DOMContentLoaded', async function () {
  const urlParams = new URLSearchParams(window.location.search);
  const barcode = urlParams.get('barcode');

  if (!barcode) {
    document.getElementById('loadingMessage').innerHTML =
      '<div class="no-selection-message"><p style="color:var(--warning-color,#f59e0b);">No barcode specified. Use <code>?barcode=VALUE</code> in the URL.</p></div>';
    return;
  }

  document.title = `${barcode} — Item Details`;
  await loadItemDetails(barcode);
});

async function loadItemDetails(barcode) {
  loadTitlePresence(barcode);

  try {
    const [detailsRes, bisacRes, geoRes, deiRes, txRes] = await Promise.all([
      fetch(`/details/${encodeURIComponent(barcode)}`),
      fetch(`/api/bisac?barcode=${encodeURIComponent(barcode)}`),
      fetch(`/api/geographic/classify?barcode=${encodeURIComponent(barcode)}`),
      fetch(`/api/dei/books/${encodeURIComponent(barcode)}`),
      fetch(`/api/transaction-history/${encodeURIComponent(barcode)}`)
    ]);

    if (!detailsRes.ok) {
      const errData = await detailsRes.json().catch(() => ({}));
      throw new Error(errData.error || `Item not found (HTTP ${detailsRes.status})`);
    }

    const data = await detailsRes.json();
    const bisacData = bisacRes.ok ? await bisacRes.json() : null;
    const geoData   = geoRes.ok   ? await geoRes.json()   : null;
    const deiData   = deiRes.ok   ? await deiRes.json()   : null;
    const txData    = txRes.ok    ? await txRes.json()     : null;

    displayItemDetails(data, bisacData, geoData, deiData, txData, barcode);

  } catch (error) {
    console.error('Error loading item details:', error);
    document.getElementById('loadingMessage').innerHTML =
      `<div class="no-selection-message"><p style="color:red;">Error loading item details: ${error.message}</p></div>`;
  }
}

async function loadTitlePresence(barcode) {
  try {
    const response = await fetch(
      `/api/results-by-barcodes?barcodes=${encodeURIComponent(barcode)}&includeTitlePresence=true`
    );
    if (!response.ok) {
      throw new Error(`Presence lookup failed (HTTP ${response.status})`);
    }

    const data = await response.json();
    const items = [
      ...(data.onLoanItems?.items || []),
      ...(data.missingItems?.items || []),
      ...(data.lostAssumedItems?.items || []),
      ...(data.availableItems?.items || [])
    ];
    const item = items.find(result => String(result.item_barcode) === String(barcode));
    if (!item || !item.titlePresence) {
      displayTitlePresence(null);
      return;
    }

    displayTitlePresence(item.titlePresence);
  } catch (error) {
    console.error('Error loading title presence:', error);
    displayTitlePresence(null, 'Could not load title presence information.');
  }
}

function displayTitlePresence(presence, errorMessage = null) {
  const availabilityInfo = document.getElementById('titleAvailabilityInfo');
  const availabilityWrapper = document.getElementById('titleAvailabilityTableWrapper');
  const availabilityBody = document.getElementById('titleAvailabilityBody');
  const checkoutInfo = document.getElementById('titleCheckoutHistoryInfo');
  const checkoutWrapper = document.getElementById('titleCheckoutHistoryTableWrapper');
  const checkoutBody = document.getElementById('titleCheckoutHistoryBody');

  availabilityBody.innerHTML = '';
  checkoutBody.innerHTML = '';

  if (errorMessage) {
    availabilityInfo.textContent = errorMessage;
    checkoutInfo.textContent = errorMessage;
    availabilityWrapper.style.display = 'none';
    checkoutWrapper.style.display = 'none';
    return;
  }

  const availability = presence?.availability || [];
  const checkoutHistory = presence?.checkoutHistory || [];

  if (availability.length === 0) {
    availabilityInfo.textContent = 'No current availability information found for this title.';
    availabilityWrapper.style.display = 'none';
  } else {
    availabilityInfo.textContent = '';
    availabilityWrapper.style.display = 'block';
    availability.forEach(copy => {
      const row = availabilityBody.insertRow();
      row.insertCell().textContent = normalizeLocation(copy.libraryCode);
      row.insertCell().textContent = Number(copy.available) || 0;
      row.insertCell().textContent = Number(copy.onLoan) || 0;
    });
  }

  if (checkoutHistory.length === 0) {
    checkoutInfo.textContent = 'No historic checkout locations found for this title.';
    checkoutWrapper.style.display = 'none';
  } else {
    checkoutInfo.textContent = '';
    checkoutWrapper.style.display = 'block';
    checkoutHistory.forEach(checkout => {
      const row = checkoutBody.insertRow();
      row.insertCell().textContent = normalizeLocation(checkout.location);
      row.insertCell().textContent = Number(checkout.count) || 0;
    });
  }
}

// ============================================================
// MAIN DISPLAY ORCHESTRATOR
// ============================================================

function displayItemDetails(data, bisacData, geoData, deiData, txData, barcode) {
  const { book, isbns, subjects, hasIsbnData, hasSubjectData } = data;

  document.getElementById('loadingMessage').style.display = 'none';
  document.getElementById('itemDetailsContent').style.display = 'block';

  // --- Summary stats ---
  document.getElementById('detailsBarcode').textContent = barcode;
  document.getElementById('detailsLibrary').textContent = book.item_library_code || 'N/A';

  const statusEl = document.getElementById('detailsStatus');
  const statusClass = book.item_status === 'AVAILABLE'  ? 'status-available'
                    : book.item_status === 'ON-LOAN'    ? 'status-on-loan'
                    : book.item_status === 'MISSING'    ? 'status-missing'
                    : book.item_status === 'LOST-ASSUM' ? 'status-lost' : '';
  statusEl.innerHTML = `<span class="status-badge ${statusClass}">${book.item_status || 'N/A'}</span>`;

  const activityEl = document.getElementById('detailsActivityRange');
  const createdDate      = book.item_created_date       ? new Date(book.item_created_date)       : null;
  const lastActivityDate = book.item_last_activity_date ? new Date(book.item_last_activity_date) : null;
  const fmtShort = d => d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

  if (createdDate && lastActivityDate) {
    activityEl.textContent = `${fmtShort(createdDate)} \u2013 ${fmtShort(lastActivityDate)}`;
  } else if (createdDate) {
    activityEl.textContent = `${fmtShort(createdDate)} \u2013`;
  } else if (lastActivityDate) {
    activityEl.textContent = `\u2013 ${fmtShort(lastActivityDate)}`;
  } else {
    activityEl.textContent = 'N/A';
  }

  // --- Copy link button ---
  document.getElementById('copyLinkBtn').onclick = function () {
    const url = `${window.location.origin}/item-details.html?barcode=${encodeURIComponent(barcode)}`;
    navigator.clipboard.writeText(url).then(() => {
      const btn = document.getElementById('copyLinkBtn');
      const orig = btn.innerHTML;
      btn.innerHTML = '&#10003; Copied!';
      setTimeout(() => { btn.innerHTML = orig; }, 2000);
    }).catch(() => alert('Copy failed. URL: ' + url));
  };

  displayBookInformation(book);
  displayIsbnInformation(isbns, hasIsbnData);
  displaySubjectInformation(subjects, hasSubjectData);
  loadMetadataSubjects(isbns);
  displayBisacInformation(bisacData, barcode);
  displayGeographicInformation(geoData, barcode);
  displayDeiInformation(deiData, barcode);
  displayTimelinePanel(txData);
  displayCheckoutsPanel(txData);
}

// ============================================================
// BOOK INFORMATION
// ============================================================

function displayBookInformation(book) {
  const tbody = document.getElementById('detailsBookBody');
  tbody.innerHTML = '';

  const fmtDate = d => {
    if (!d) return 'N/A';
    const dt = new Date(d);
    return `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}/${dt.getFullYear()}`;
  };
  const fmtCost     = c => (!c || c === 0) ? '$0.00' : `$${parseFloat(c).toFixed(2)}`;
  const fmtTurnover = t => (!t || t === 0) ? '0 charges/year' : `${parseFloat(t).toFixed(1)} charges/year`;

  const fields = [
    { label: 'Title',                   value: book.catalog_title               || 'N/A' },
    { label: 'Author',                  value: book.catalog_author              || 'N/A' },
    { label: 'Call Number',             value: book.item_call_number            || 'N/A' },
    { label: 'Collection',              value: book.item_collection             || 'N/A' },
    { label: 'Type',                    value: book.item_type                   || 'N/A' },
    { label: 'Status',                  value: book.item_status                 || 'N/A' },
    { label: 'Category 1',              value: book.item_category1              || 'N/A' },
    { label: 'Category 2',              value: book.item_category2              || 'N/A' },
    { label: 'Category 3',              value: book.item_category3              || 'N/A' },
    { label: 'Category 4',              value: book.item_category4              || 'N/A' },
    { label: 'Category 5',              value: book.item_category5              || 'N/A' },
    { label: 'Created Date',            value: fmtDate(book.item_created_date)           },
    { label: 'Last Activity Date',      value: fmtDate(book.item_last_activity_date)     },
    { label: 'Total Charges',           value: String(book.item_legacy_total_charges || 0) },
    { label: 'Price',                   value: fmtCost(book.item_price)                  },
    { label: 'Days Since Creation',     value: book.time_frame != null ? `${book.time_frame} days` : 'N/A' },
    { label: 'Average Annual Turnover', value: fmtTurnover(book.average_annual_turnover) },
  ];

  fields.forEach(({ label, value }) => {
    const row = tbody.insertRow();
    const lc = row.insertCell();
    lc.textContent = label;
    lc.style.fontWeight = '600';
    row.insertCell().textContent = value;
  });
}

// ============================================================
// ISBN DATA
// ============================================================

function displayIsbnInformation(isbns, hasIsbnData) {
  const tbody = document.getElementById('detailsIsbnBody');
  const info  = document.getElementById('detailsIsbnInfo');
  tbody.innerHTML = '';

  if (!hasIsbnData || isbns.length === 0) {
    info.innerHTML = '<p class="no-data-message">No ISBN data available for this item.</p>';
    info.style.display = 'block';
    document.getElementById('detailsIsbnTable').parentElement.style.display = 'none';
  } else {
    info.style.display = 'none';
    document.getElementById('detailsIsbnTable').parentElement.style.display = 'block';
    isbns.forEach(isbn => {
      const row = tbody.insertRow();
      row.insertCell().textContent = isbn.bib_marc_isbn  || 'N/A';
      row.insertCell().textContent = isbn.catalog_flex_id || 'N/A';
    });
  }
}

// ============================================================
// SUBJECT DATA
// ============================================================

function displaySubjectInformation(subjects, hasSubjectData) {
  const tbody = document.getElementById('detailsSubjectBody');
  const info  = document.getElementById('detailsSubjectInfo');
  tbody.innerHTML = '';

  if (!hasSubjectData || subjects.length === 0) {
    info.innerHTML = '<p class="no-data-message">No subject data available for this item.</p>';
    info.style.display = 'block';
    document.getElementById('detailsSubjectTable').parentElement.style.display = 'none';
  } else {
    info.style.display = 'none';
    document.getElementById('detailsSubjectTable').parentElement.style.display = 'block';
    subjects.forEach(subject => {
      const row = tbody.insertRow();
      row.insertCell().textContent = subject.subject || 'N/A';
    });
  }
}

async function loadMetadataSubjects(isbns) {
  const info = document.getElementById('detailsMetadataSubjectsInfo');
  const content = document.getElementById('detailsMetadataSubjects');
  const uniqueIsbns = [...new Set((Array.isArray(isbns) ? isbns : [])
    .map(entry => normalizeMetadataIsbn(entry?.bib_marc_isbn))
    .filter(Boolean))];

  if (uniqueIsbns.length === 0) {
    info.textContent = 'No valid ISBN data is available for metadata lookup.';
    content.innerHTML = '';
    return;
  }

  info.textContent = 'Loading metadata subjects…';
  const results = await Promise.all(uniqueIsbns.map(async isbn => {
    try {
      const response = await fetch(`/api/book-metadata?isbn=${encodeURIComponent(isbn)}`);
      if (!response.ok) {
        return {
          isbn,
          error: response.status === 404
            ? 'No metadata found for this ISBN.'
            : `Metadata lookup failed (HTTP ${response.status}).`,
        };
      }

      const metadata = await response.json();
      const categories = Array.isArray(metadata?.categories)
        ? metadata.categories.filter(subject => typeof subject === 'string' && subject.trim())
        : [];
      return { isbn, categories };
    } catch (error) {
      console.error(`Error loading metadata subjects for ISBN ${isbn}:`, error);
      return { isbn, error: 'Metadata subjects could not be loaded.' };
    }
  }));

  info.textContent = '';
  content.innerHTML = results.map(({ isbn, categories, error }) => {
    const subjectsHtml = error
      ? `<p class="no-data-message">${escapeHtml(error)}</p>`
      : categories.length > 0
        ? `<ul>${categories.map(subject => `<li>${escapeHtml(subject)}</li>`).join('')}</ul>`
        : '<p class="no-data-message">No metadata subjects found for this ISBN.</p>';

    return `<section class="metadata-isbn-section">
      <h4>ISBN: ${escapeHtml(isbn)}</h4>
      ${subjectsHtml}
    </section>`;
  }).join('');
}

function normalizeMetadataIsbn(value) {
  const isbn = String(value || '').trim().split(/[\s(]/)[0].replace(/[^0-9Xx]/g, '').toUpperCase();
  return /^(?:\d{9}[\dX]|\d{13})$/.test(isbn) ? isbn : '';
}

// ============================================================
// BISAC CLASSIFICATION
// ============================================================

function displayBisacInformation(bisacData, barcode) {
  const info    = document.getElementById('detailsBisacInfo');
  const content = document.getElementById('detailsBisacContent');
  const tbody   = document.getElementById('detailsBisacBody');
  tbody.innerHTML = '';

  // Wire up Get BISAC button
  const getBisacBtn = document.getElementById('detailsGetBisacBtn');
  if (getBisacBtn && barcode) {
    getBisacBtn.onclick = async function () {
      const orig = getBisacBtn.textContent;
      getBisacBtn.textContent = '...';
      getBisacBtn.disabled = true;
      try {
        const res = await fetch(`/api/bisac?barcode=${encodeURIComponent(barcode)}`);
        const d = await res.json();
        if (!res.ok || !d.bisac) {
          getBisacBtn.textContent = 'Not found';
          getBisacBtn.disabled = false;
          setTimeout(() => { getBisacBtn.textContent = orig; }, 3000);
          return;
        }
        const saveRes = await fetch(
          `/api/bisac?barcode=${encodeURIComponent(barcode)}&bisac=${encodeURIComponent(d.bisac)}`,
          { method: 'PATCH' }
        );
        if (!saveRes.ok) {
          getBisacBtn.textContent = 'Save failed';
          getBisacBtn.disabled = false;
          setTimeout(() => { getBisacBtn.textContent = orig; }, 3000);
          return;
        }
        getBisacBtn.textContent = orig;
        getBisacBtn.disabled = false;
        displayBisacInformation(d, barcode);
      } catch (err) {
        console.error('[BISAC] button error:', err);
        getBisacBtn.textContent = 'Error';
        getBisacBtn.disabled = false;
        setTimeout(() => { getBisacBtn.textContent = orig; }, 3000);
      }
    };
  }

  if (!bisacData || bisacData.error || !bisacData.bisac) {
    const msg = (bisacData && bisacData.error)
      ? bisacData.error
      : 'No BISAC classification available. Click "Get BISAC" to calculate.';
    info.innerHTML = `<p class="no-data-message">${msg}</p>`;
    info.style.display = 'block';
    content.style.display = 'none';
    return;
  }

  info.style.display = 'none';
  content.style.display = 'block';

  const confColor = bisacData.confidence === 'high'   ? 'var(--accent-primary)'
                  : bisacData.confidence === 'medium' ? 'var(--warning-color,#f59e0b)'
                  : 'var(--text-tertiary)';

  let scoreHtml = 'N/A';
  let winnerEvidenceHtml = 'N/A';
  const sd = bisacData.score_detail;
  if (sd && typeof sd.winnerScore === 'number') {
    scoreHtml = `<strong>${sd.winnerScore}</strong> pt${sd.winnerScore !== 1 ? 's' : ''}`;

    const winnerEvidence = sd.winnerEvidence;
    const winnerKeywords = Array.isArray(winnerEvidence?.matchedKeywords)
      ? winnerEvidence.matchedKeywords.filter(entry => entry && entry.score > 0)
      : [];
    const winnerSubjects = Array.isArray(winnerEvidence?.matchedSubjects)
      ? winnerEvidence.matchedSubjects
      : [];

    if (winnerKeywords.length > 0) {
      const keywordText = winnerKeywords
        .map(entry => `<strong>${escapeHtml(entry.keyword)}</strong> (${entry.score} pt${entry.score !== 1 ? 's' : ''})`)
        .join(', ');
      const subjectsText = winnerSubjects.length > 0
        ? winnerSubjects.map(subject => `"${escapeHtml(subject)}"`).join(', ')
        : 'N/A';
      winnerEvidenceHtml = `${keywordText}<br><span style="font-size:0.85em;color:var(--text-tertiary);">Matched subjects: ${subjectsText}</span>`;
    } else if (bisacData.matched_on) {
      winnerEvidenceHtml = escapeHtml(bisacData.matched_on);
    }

    const others = (sd.allScores || []).filter(e => e.category !== bisacData.bisac && e.score > 0);
    if (others.length > 0) {
      scoreHtml += '<br><span style="font-size:0.85em;color:var(--text-tertiary);">Runner-up scores:</span><br>' + others.map(e =>
        `<a href="/bisac-keywords.html?category=${encodeURIComponent(e.category)}" style="font-size:0.85em;color:var(--text-secondary);">${e.category}</a>`
        + ` <span style="font-size:0.85em;color:var(--text-tertiary);">(${e.score} pt${e.score !== 1 ? 's' : ''})</span>`
      ).join('<br>');
    } else {
      scoreHtml += '<br><span style="font-size:0.8em;color:var(--text-tertiary);">Only category to score</span>';
    }
  } else if (bisacData.matched_on) {
    winnerEvidenceHtml = escapeHtml(bisacData.matched_on);
  }

  const bisacLink = bisacData.bisac
    ? `<a href="/bisac-keywords.html?category=${encodeURIComponent(bisacData.bisac)}" style="color:var(--accent-primary);font-weight:600;text-decoration:underline;">${bisacData.bisac}</a>`
    : 'N/A';

  [
    { label: 'BISAC Category',  value: bisacLink },
    { label: 'BISAC Code',      value: bisacData.bisac_code || 'N/A' },
    { label: 'Confidence',      value: `<span style="color:${confColor};font-weight:600;text-transform:capitalize;">${bisacData.confidence || 'N/A'}</span>` },
    { label: 'Why Winner Assigned', value: winnerEvidenceHtml },
    { label: 'Score',           value: scoreHtml },
    { label: 'Item Type',       value: bisacData.item_type  || 'N/A' },
  ].forEach(({ label, value }) => {
    const row = tbody.insertRow();
    const lc = row.insertCell();
    lc.textContent = label;
    lc.style.fontWeight = '600';
    row.insertCell().innerHTML = value;
  });
}

// ============================================================
// GEOGRAPHIC LOCATION
// ============================================================

function displayGeographicInformation(geoData, barcode) {
  const info    = document.getElementById('detailsGeoInfo');
  const content = document.getElementById('detailsGeoContent');
  const tbody   = document.getElementById('detailsGeoBody');
  tbody.innerHTML = '';

  // Wire up Get Geography button
  const getGeoBtn = document.getElementById('detailsGetGeoBtn');
  if (getGeoBtn && barcode) {
    getGeoBtn.onclick = async function () {
      const orig = getGeoBtn.textContent;
      getGeoBtn.textContent = '...';
      getGeoBtn.disabled = true;
      try {
        const res = await fetch(`/api/geographic/classify?barcode=${encodeURIComponent(barcode)}`);
        const d = await res.json();
        if (!res.ok || !d.location) {
          getGeoBtn.textContent = 'Not found';
          getGeoBtn.disabled = false;
          setTimeout(() => { getGeoBtn.textContent = orig; }, 3000);
          return;
        }
        const saveRes = await fetch(
          `/api/geographic/classify?barcode=${encodeURIComponent(barcode)}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ location: d.location })
          }
        );
        if (!saveRes.ok) {
          getGeoBtn.textContent = 'Save failed';
          getGeoBtn.disabled = false;
          setTimeout(() => { getGeoBtn.textContent = orig; }, 3000);
          return;
        }
        getGeoBtn.textContent = orig;
        getGeoBtn.disabled = false;
        displayGeographicInformation(d, barcode);
      } catch (err) {
        console.error('[Geo] button error:', err);
        getGeoBtn.textContent = 'Error';
        getGeoBtn.disabled = false;
        setTimeout(() => { getGeoBtn.textContent = orig; }, 3000);
      }
    };
  }

  if (!geoData || geoData.error || !geoData.location) {
    const stored = geoData && geoData.stored_geography;
    const msg = (geoData && geoData.error)
      ? geoData.error
      : stored
        ? `No classification \u2014 stored: <strong>${stored}</strong>. Click "Get Geography" to recalculate.`
        : 'No geographic location available. Click "Get Geography" to calculate.';
    info.innerHTML = `<p class="no-data-message">${msg}</p>`;
    info.style.display = 'block';
    content.style.display = 'none';
    return;
  }

  info.style.display = 'none';
  content.style.display = 'block';

  const confColor = geoData.confidence === 'high'   ? 'var(--accent-primary)'
                  : geoData.confidence === 'medium' ? 'var(--warning-color,#f59e0b)'
                  : 'var(--text-tertiary)';

  const locLink = `<a href="/geo-keywords.html?location=${encodeURIComponent(geoData.location)}" style="color:var(--accent-primary);font-weight:600;text-decoration:underline;">${geoData.location}</a>`;
  const storedNote = (geoData.stored_geography && geoData.stored_geography !== geoData.location)
    ? ` <span style="font-size:0.8em;color:var(--text-tertiary);">(stored: ${geoData.stored_geography})</span>`
    : '';
  const matchedHtml = (geoData.matched_keywords && geoData.matched_keywords.length > 0)
    ? geoData.matched_keywords.join(', ')
    : 'N/A';

  [
    { label: 'Location',         value: locLink + storedNote },
    { label: 'Confidence',       value: `<span style="color:${confColor};font-weight:600;text-transform:capitalize;">${geoData.confidence || 'N/A'}</span>` },
    { label: 'Matched Keywords', value: matchedHtml },
    { label: 'Match Score',      value: geoData.match_count !== undefined ? String(geoData.match_count) : 'N/A' },
  ].forEach(({ label, value }) => {
    const row = tbody.insertRow();
    const lc = row.insertCell();
    lc.textContent = label;
    lc.style.fontWeight = '600';
    row.insertCell().innerHTML = value;
  });
}

// ============================================================
// DEI CATEGORIES
// ============================================================

function displayDeiInformation(deiData, barcode) {
  const info = document.getElementById('detailsDeiInfo');
  const content = document.getElementById('detailsDeiContent');
  const tbody = document.getElementById('detailsDeiBody');
  tbody.innerHTML = '';

  const getDeiBtn = document.getElementById('detailsGetDeiBtn');
  if (getDeiBtn && barcode) {
    getDeiBtn.onclick = async function () {
      const orig = getDeiBtn.textContent;
      getDeiBtn.textContent = '...';
      getDeiBtn.disabled = true;

      try {
        const classifyRes = await fetch(`/api/dei/classify?barcode=${encodeURIComponent(barcode)}`);
        const classifyData = await classifyRes.json();

        if (!classifyRes.ok) {
          getDeiBtn.textContent = 'Not found';
          getDeiBtn.disabled = false;
          setTimeout(() => { getDeiBtn.textContent = orig; }, 3000);
          return;
        }

        const matchedCategories = Array.isArray(classifyData.matches)
          ? classifyData.matches.map(m => m.category)
          : [];

        const saveRes = await fetch(`/api/dei/classify?barcode=${encodeURIComponent(barcode)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ categories: matchedCategories }),
        });

        const saveData = await saveRes.json();
        if (!saveRes.ok) {
          getDeiBtn.textContent = 'Save failed';
          getDeiBtn.disabled = false;
          setTimeout(() => { getDeiBtn.textContent = orig; }, 3000);
          return;
        }

        getDeiBtn.textContent = orig;
        getDeiBtn.disabled = false;

        displayDeiInformation({
          matches: classifyData.matches || [],
          stored_categories: saveData.stored_categories || [],
          confidence: classifyData.confidence || 'none',
        }, barcode);
      } catch (err) {
        console.error('[DEI] button error:', err);
        getDeiBtn.textContent = 'Error';
        getDeiBtn.disabled = false;
        setTimeout(() => { getDeiBtn.textContent = orig; }, 3000);
      }
    };
  }

  const matches = Array.isArray(deiData?.matches) ? deiData.matches : [];
  const storedCategories = Array.isArray(deiData?.stored_categories) ? deiData.stored_categories : [];

  if (matches.length === 0 && storedCategories.length === 0) {
    info.innerHTML = '<p class="no-data-message">No DEI categories saved. Click "Get DEI Categories" to calculate from subjects.</p>';
    info.style.display = 'block';
    content.style.display = 'none';
    return;
  }

  info.style.display = 'none';
  content.style.display = 'block';

  if (matches.length > 0) {
    const categoriesHtml = matches.map(match => {
      const categoryLabel = (match.category_id && Number.isInteger(match.category_id))
        ? `<a href="/dei-keywords.html?categoryId=${encodeURIComponent(match.category_id)}" style="color:var(--accent-primary);font-weight:600;text-decoration:underline;">${escapeHtml(match.category)}</a>`
        : escapeHtml(match.category);

      const keywords = Array.isArray(match.matched_keywords) && match.matched_keywords.length > 0
        ? match.matched_keywords.map(escapeHtml).join(', ')
        : 'N/A';
      const subjects = Array.isArray(match.matched_subjects) && match.matched_subjects.length > 0
        ? match.matched_subjects.map(subject => `"${escapeHtml(subject)}"`).join(', ')
        : 'N/A';

      return `${categoryLabel}<br><span style="font-size:0.85em;color:var(--text-tertiary);">Keywords: ${keywords}<br>Subjects: ${subjects}</span>`;
    }).join('<hr style="border:none;border-top:1px solid var(--border-primary);margin:0.55rem 0;">');

    const scoreHtml = matches.map(match => {
      const confidence = escapeHtml(match.confidence || 'low');
      const score = Number.isFinite(match.score) ? match.score : 0;
      return `<strong>${escapeHtml(match.category)}</strong>: ${score} pt${score !== 1 ? 's' : ''} <span style="color:var(--text-tertiary);text-transform:capitalize;">(${confidence})</span>`;
    }).join('<br>');

    const storedCount = storedCategories.length;
    const savedStatus = storedCount > 0
      ? `${storedCount} categor${storedCount === 1 ? 'y' : 'ies'} saved to dei_books`
      : 'No categories saved';

    [
      { label: 'Matched Categories', value: categoriesHtml },
      { label: 'Scores', value: scoreHtml },
      { label: 'Save Status', value: escapeHtml(savedStatus) },
    ].forEach(({ label, value }) => {
      const row = tbody.insertRow();
      const lc = row.insertCell();
      lc.textContent = label;
      lc.style.fontWeight = '600';
      row.insertCell().innerHTML = value;
    });

    return;
  }

  const storedHtml = storedCategories.map(row => {
    const categoryName = row.category || row.dei_category || 'Unknown';
    if (row.category_id && Number.isInteger(row.category_id)) {
      return `<a href="/dei-keywords.html?categoryId=${encodeURIComponent(row.category_id)}" style="color:var(--accent-primary);font-weight:600;text-decoration:underline;">${escapeHtml(categoryName)}</a>`;
    }
    return escapeHtml(categoryName);
  }).join(', ');

  [
    { label: 'Saved Categories', value: storedHtml || 'N/A' },
    { label: 'Match Details', value: 'Click "Get DEI Categories" to refresh score and keyword evidence.' },
  ].forEach(({ label, value }) => {
    const row = tbody.insertRow();
    const lc = row.insertCell();
    lc.textContent = label;
    lc.style.fontWeight = '600';
    row.insertCell().innerHTML = value;
  });
}

// ============================================================
// ITEM TIMELINE — Gantt-style loan history
// ============================================================

function buildLoanSegments(transactions) {
  const CHARGE    = 'Charge Item Part B';
  const RENEW     = 'Renew Item';
  const DISCHARGE = 'Discharge Item';

  const segments  = [];
  let activeStart = null;
  let activeType  = null;
  let activeChargeLocation = null; // checkout location, used as the location fallback for a still-open loan

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  for (const tx of transactions) {
    const txDate     = new Date(tx.trans_stat_date);
    const desc       = tx.trans_stat_desc;
    const txLocation = normalizeLocation(tx.trans_stat_station_library);

    if (desc === CHARGE) {
      if (activeStart !== null) {
        // Previous loan never discharged — treat the new charge as an implicit return
        segments.push({ startDate: activeStart, endDate: txDate, type: 'open', location: txLocation });
      }
      activeStart = txDate;
      activeType  = 'initial';
      activeChargeLocation = txLocation;

    } else if (desc === RENEW) {
      if (activeStart !== null) {
        segments.push({ startDate: activeStart, endDate: txDate, type: activeType, location: txLocation });
        activeStart = txDate;
        activeType  = 'renewed';
      }

    } else if (desc === DISCHARGE) {
      if (activeStart !== null) {
        segments.push({ startDate: activeStart, endDate: txDate, type: activeType, location: txLocation });
        activeStart = null;
        activeType  = null;
      }
    }
  }

  // Any unclosed loan at the end of history extends to today, still at its checkout location
  if (activeStart !== null) {
    segments.push({ startDate: activeStart, endDate: today, type: 'open', location: activeChargeLocation });
  }

  return segments;
}

function renderTimelineChart(segments) {
  const canvas = document.getElementById('timelineChart');
  if (timelineChartInstance) {
    timelineChartInstance.destroy();
    timelineChartInstance = null;
  }
  if (segments.length === 0) return;

  const toTs = d => d.getTime();

  const TYPE_STYLES = {
    initial: { bg: 'rgba(33,150,243,0.85)',  label: 'Checkout' },
    renewed: { bg: 'rgba(255,152,0,0.85)',   label: 'Renewed' },
    open:    { bg: 'rgba(76,175,80,0.85)',   label: 'Still on Loan' },
  };

  const sortedLocations = [...new Set(segments.map(s => s.location))]
    .sort((a, b) => (a === 'Unknown' ? 1 : b === 'Unknown' ? -1 : a.localeCompare(b)));

  const data            = segments.map(s => ({ x: [toTs(s.startDate), toTs(s.endDate)], y: s.location }));
  const backgroundColor = segments.map(s => TYPE_STYLES[s.type].bg);

  const allTs = segments.flatMap(s => [toTs(s.startDate), toTs(s.endDate)]);
  const minTs = Math.min(...allTs);
  const maxTs = Math.max(...allTs);
  const pad   = Math.max((maxTs - minTs) * 0.04, 7 * 86400000); // at least 7 days padding

  const fmtTs  = ts => new Date(ts).toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
  const fmtDay = d  => d.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });

  const cssVars   = getComputedStyle(document.documentElement);
  const textColor = cssVars.getPropertyValue('--text-secondary').trim() || '#808080';
  const gridColor = cssVars.getPropertyValue('--border-primary').trim()  || '#E0E0E0';

  // One row per location, so the chart needs to grow taller as locations are added
  const wrapper = document.getElementById('timelineChartWrapper');
  if (wrapper) {
    wrapper.style.height = `${Math.max(110, sortedLocations.length * 50 + 40)}px`;
  }

  timelineChartInstance = new Chart(canvas, {
    type: 'bar',
    data: {
      datasets: [{
        data,
        backgroundColor,
        borderColor: backgroundColor,
        borderWidth: 0,
        borderRadius: 4,
        barThickness: 28,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      indexAxis: 'y',
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: ctx => ctx[0]?.raw?.y || '',
            label: ctx => {
              const [startTs, endTs] = ctx.raw.x;
              const start  = new Date(startTs);
              const end    = new Date(endTs);
              const days   = Math.round((endTs - startTs) / 86400000);
              const type   = segments[ctx.dataIndex].type;
              const label  = TYPE_STYLES[type].label;
              return `${label}: ${fmtDay(start)} \u2192 ${fmtDay(end)} (${days} day${days !== 1 ? 's' : ''})`;
            },
          },
        },
      },
      scales: {
        x: {
          type: 'linear',
          min: minTs - pad,
          max: maxTs + pad,
          ticks: {
            color: textColor,
            maxTicksLimit: 10,
            callback: value => fmtTs(value),
          },
          grid: { color: gridColor },
        },
        y: {
          type: 'category',
          labels: sortedLocations,
          display: true,
          ticks: { color: textColor },
          grid: { color: gridColor },
        },
      },
    },
  });

  // Build custom HTML legend (only for types present in this item's data)
  const legendEl = document.getElementById('timelineLegend');
  if (legendEl) {
    legendEl.innerHTML = '';
    const presentTypes = new Set(segments.map(s => s.type));
    ['initial', 'renewed', 'open'].forEach(type => {
      if (!presentTypes.has(type)) return;
      const { bg, label } = TYPE_STYLES[type];
      const item = document.createElement('span');
      item.style.cssText = 'display:inline-flex;align-items:center;gap:0.35rem;font-size:0.82rem;';
      item.innerHTML = `<span style="display:inline-block;width:14px;height:14px;background:${bg};border-radius:3px;flex-shrink:0;"></span><span style="color:var(--text-secondary);">${label}</span>`;
      legendEl.appendChild(item);
    });
    legendEl.style.display = presentTypes.size > 0 ? 'flex' : 'none';
  }
}

function displayTimelinePanel(txData) {
  const info    = document.getElementById('timelineInfo');
  const wrapper = document.getElementById('timelineChartWrapper');

  if (!txData || txData.total === 0) {
    info.innerHTML = '<p class="no-data-message">No transaction history available for this item.</p>';
    info.style.display = 'block';
    timelineSegments = [];
    return;
  }

  const segments = buildLoanSegments(txData.transactions);
  timelineSegments = segments;

  if (segments.length === 0) {
    info.innerHTML = '<p class="no-data-message">No charge or discharge records found in transaction history.</p>';
    info.style.display = 'block';
    return;
  }

  const loanCount = txData.transactions.filter(t => t.trans_stat_desc === 'Charge Item Part B').length;
  const openCount = segments.filter(s => s.type === 'open').length;
  let   msg       = `${loanCount} loan period${loanCount !== 1 ? 's' : ''}`;
  if (openCount > 0) msg += ` &bull; ${openCount} currently on loan`;
  info.innerHTML   = `<p style="color:var(--text-secondary);font-size:0.9rem;">${msg}</p>`;
  info.style.display = 'block';
  wrapper.style.display = 'block';
  renderTimelineChart(segments);
}

// ============================================================
// CHECKOUT HISTORY — filter badges + Chart.js line chart
// ============================================================

function displayCheckoutsPanel(txData) {
  const info            = document.getElementById('checkoutsInfo');
  const filterContainer = document.getElementById('checkoutsFilterContainer');
  const chartWrapper    = document.getElementById('checkoutsChartWrapper');

  if (!txData || txData.total === 0) {
    info.innerHTML = '<p class="no-data-message">No transaction history available for this item.</p>';
    info.style.display = 'block';
    filterContainer.style.display = 'none';
    chartWrapper.style.display = 'none';
    allLocationLabels = [];
    const locationSection = document.getElementById('locationChartsSection');
    if (locationSection) locationSection.style.display = 'none';
    return;
  }

  allTransactions = txData.transactions.map(t => ({ ...t, locationLabel: normalizeLocation(t.trans_stat_station_library) }));

  // Collect unique trans_stat_desc values, sorted alphabetically
  const descTypes = [...new Set(allTransactions.map(t => t.trans_stat_desc))].sort();
  activeDescTypes = new Set(descTypes); // all active by default
  descTypeColorMap = {};
  descTypes.forEach((desc, i) => { descTypeColorMap[desc] = CHART_COLORS[i % CHART_COLORS.length]; });

  allLocationLabels = [...new Set(allTransactions.map(t => t.locationLabel))]
    .sort((a, b) => (a === 'Unknown' ? 1 : b === 'Unknown' ? -1 : a.localeCompare(b)));

  info.innerHTML = `<p style="color:var(--text-secondary);font-size:0.9rem;">${txData.total.toLocaleString()} transaction record${txData.total !== 1 ? 's' : ''}</p>`;
  info.style.display = 'block';

  // Build full contiguous month range from all transactions
  const allDates = allTransactions.map(t => normaliseYM(t.trans_stat_date)).sort();
  rangeMonths = buildContiguousMonths(allDates[0], allDates[allDates.length - 1]);
  rangeSplitIdx = Math.floor(rangeMonths.length / 2);

  buildCheckoutsFilterBadges(descTypes);
  filterContainer.style.display = 'block';
  chartWrapper.style.display = 'block';

  setupSplitSlider();
  renderCheckoutsChart();
  renderLocationCharts();
}

function buildCheckoutsFilterBadges(descTypes) {
  const container = document.getElementById('checkoutsFilterBadges');
  container.innerHTML = '';

  // "All Types" badge
  const allBadge = document.createElement('div');
  allBadge.className = 'library-badge active';
  allBadge.dataset.descType = 'all';
  allBadge.textContent = 'All Types';
  allBadge.addEventListener('click', handleCheckoutsBadgeClick);
  container.appendChild(allBadge);

  descTypes.forEach(desc => {
    const badge = document.createElement('div');
    badge.className = 'library-badge active';
    badge.dataset.descType = desc;
    badge.textContent = desc;
    badge.addEventListener('click', handleCheckoutsBadgeClick);
    container.appendChild(badge);
  });
}

function handleCheckoutsBadgeClick(event) {
  const clicked   = event.currentTarget;
  const descType  = clicked.dataset.descType;
  const allBadges = [...document.querySelectorAll('#checkoutsFilterBadges .library-badge')];
  const typeBadges = allBadges.filter(b => b.dataset.descType !== 'all');
  const allBadge   = allBadges.find(b => b.dataset.descType === 'all');

  if (descType === 'all') {
    // Restore all types
    activeDescTypes = new Set(typeBadges.map(b => b.dataset.descType));
    allBadges.forEach(b => b.classList.add('active'));
  } else if (event.ctrlKey || event.metaKey) {
    // Ctrl/Cmd+click: toggle this type individually
    if (activeDescTypes.has(descType)) {
      activeDescTypes.delete(descType);
      clicked.classList.remove('active');
    } else {
      activeDescTypes.add(descType);
      clicked.classList.add('active');
    }
    // Sync "All Types" badge state
    if (allBadge) {
      if (activeDescTypes.size === typeBadges.length) {
        allBadge.classList.add('active');
      } else {
        allBadge.classList.remove('active');
      }
    }
  } else {
    // Single click: show only this type
    activeDescTypes = new Set([descType]);
    allBadges.forEach(b => b.classList.remove('active'));
    clicked.classList.add('active');
  }

  renderCheckoutsChart();
  renderLocationCharts();
}

// Aggregate transactions by month for the given desc types, optionally over a transaction subset (defaults to all)
function aggregateByMonth(visibleLabels, descTypes, transactions = allTransactions) {
  if (visibleLabels.length === 0) return { labels: [], datasets: [] };

  const visibleSet = new Set(visibleLabels);

  const datasets = descTypes.map((desc) => {
    const counts = {};
    transactions
      .filter(t => t.trans_stat_desc === desc)
      .forEach(t => {
        const ym = normaliseYM(t.trans_stat_date);
        if (visibleSet.has(ym)) counts[ym] = (counts[ym] || 0) + 1;
      });
    const color = descTypeColorMap[desc] || CHART_COLORS[0];
    return {
      label: desc,
      data: visibleLabels.map(lbl => counts[lbl] || 0),
      backgroundColor: color + 'CC',
      borderColor: color,
      borderWidth: 1,
      borderRadius: 2,
    };
  });

  return { labels: visibleLabels, datasets };
}

function renderLocationCharts() {
  const section   = document.getElementById('locationChartsSection');
  const container = document.getElementById('locationChartsContainer');
  if (!section || !container) return;

  locationChartInstances.forEach(chart => chart.destroy());
  locationChartInstances = [];
  container.innerHTML = '';

  if (allLocationLabels.length === 0) {
    section.style.display = 'none';
    return;
  }

  section.style.display = 'block';

  const activeTypes = [...activeDescTypes];
  const style       = getComputedStyle(document.documentElement);
  const textColor   = style.getPropertyValue('--text-secondary').trim() || '#808080';
  const gridColor   = style.getPropertyValue('--border-primary').trim() || '#E0E0E0';
  const legendColor = style.getPropertyValue('--text-primary').trim()   || '#0A0A0A';

  allLocationLabels.forEach(location => {
    const row = document.createElement('div');
    row.style.cssText = 'margin-bottom:1rem;';

    const label = document.createElement('div');
    label.style.cssText = 'font-size:0.85rem;font-weight:600;color:var(--text-primary);margin-bottom:0.25rem;';
    label.textContent = location;
    row.appendChild(label);

    const wrapper = document.createElement('div');
    wrapper.style.cssText = 'position:relative;height:150px;';
    const canvas = document.createElement('canvas');
    wrapper.appendChild(canvas);
    row.appendChild(wrapper);

    container.appendChild(row);

    const locationTransactions = allTransactions.filter(t => t.locationLabel === location);
    const { labels, datasets }  = aggregateByMonth(rangeMonths, activeTypes, locationTransactions);
    const displayLabels = labels.map(formatYM);

    if (datasets.length === 0 || labels.length === 0) return;

    const chart = new Chart(canvas, {
      type: 'bar',
      data: { labels: displayLabels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'top', labels: { color: legendColor, font: { size: 10 }, boxWidth: 10, padding: 8 } },
          tooltip: { mode: 'index', intersect: false }
        },
        scales: {
          x: { stacked: true, ticks: { color: textColor, maxTicksLimit: 12, maxRotation: 45, minRotation: 0, font: { size: 9 } }, grid: { color: gridColor } },
          y: { stacked: true, beginAtZero: true, ticks: { color: textColor, precision: 0, font: { size: 9 } }, grid: { color: gridColor } }
        }
      }
    });

    locationChartInstances.push(chart);
  });
}

function renderCheckoutsChart() {
  const canvas      = document.getElementById('checkoutsChart');
  const activeTypes = [...activeDescTypes];
  const { labels, datasets } = aggregateByMonth(rangeMonths, activeTypes);

  if (checkoutsChartInstance) {
    checkoutsChartInstance.destroy();
    checkoutsChartInstance = null;
  }

  const info = document.getElementById('checkoutsInfo');

  if (datasets.length === 0 || labels.length === 0) {
    info.innerHTML = '<p class="no-data-message">No data matches the current filter selection.</p>';
    info.style.display = 'block';
    updateSplitSliderUI();
    return;
  }

  const displayLabels = labels.map(formatYM);

  // Resolve CSS custom property values at runtime so Chart.js canvas rendering picks them up
  const style       = getComputedStyle(document.documentElement);
  const textColor   = style.getPropertyValue('--text-secondary').trim() || '#808080';
  const gridColor   = style.getPropertyValue('--border-primary').trim() || '#E0E0E0';
  const legendColor = style.getPropertyValue('--text-primary').trim()   || '#0A0A0A';

  checkoutsChartInstance = new Chart(canvas, {
    type: 'bar',
    data: { labels: displayLabels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          position: 'top',
          labels: { color: legendColor, font: { size: 12 }, padding: 16 }
        },
        tooltip: { mode: 'index', intersect: false }
      },
      scales: {
        x: {
          stacked: true,
          ticks: { color: textColor, maxTicksLimit: 24, maxRotation: 45, minRotation: 0 },
          grid: { color: gridColor }
        },
        y: {
          stacked: true,
          beginAtZero: true,
          ticks: { color: textColor, precision: 0 },
          grid: { color: gridColor }
        }
      }
    }
  });

  updateSplitSliderUI();
}

// ============================================================
// BEFORE / AFTER SPLIT-POINT SLIDER
// ============================================================

function setupSplitSlider() {
  const container = document.getElementById('checkoutsRangeContainer');
  const slider    = document.getElementById('checkoutsSplitSlider');
  if (!container || !slider) return;

  slider.min   = 0;
  slider.max   = rangeMonths.length - 1;
  slider.value = rangeSplitIdx;

  slider.oninput = function () {
    rangeSplitIdx = parseInt(this.value);
    updateSplitSliderUI();
  };

  container.style.display = 'block';
  updateSplitSliderUI();
}

function updateSplitSliderUI() {
  const slider = document.getElementById('checkoutsSplitSlider');
  if (!slider || rangeMonths.length === 0) return;

  const idx = rangeSplitIdx;
  const max = rangeMonths.length - 1;
  const pct = max > 0 ? idx / max : 0;

  // Bubble: position matches native thumb (accounts for thumb radius at edges)
  const bubble = document.getElementById('splitBubbleLabel');
  if (bubble) {
    bubble.style.left = `calc(${pct * 100}% + ${10 - pct * 20}px)`;
    bubble.textContent = rangeMonths[idx] ? formatYM(rangeMonths[idx]) : '\u2014';
  }

  // Track fill (left portion = "before" side)
  const fill = document.getElementById('splitTrackFill');
  if (fill) fill.style.width = `calc(${pct * 100}% + ${10 - pct * 20}px)`;

  // Timeline end labels
  const startEl = document.getElementById('splitRangeStart');
  const endEl   = document.getElementById('splitRangeEnd');
  if (startEl && rangeMonths[0])   startEl.textContent = formatYM(rangeMonths[0]);
  if (endEl   && rangeMonths[max]) endEl.textContent   = formatYM(rangeMonths[max]);

  // Before / after counts (split month is the START of the "from split" period)
  const splitYM    = rangeMonths[idx];
  const beforeCount = allTransactions.filter(t =>
    activeDescTypes.has(t.trans_stat_desc) &&
    normaliseYM(t.trans_stat_date) < splitYM
  ).length;
  const afterCount = allTransactions.filter(t =>
    activeDescTypes.has(t.trans_stat_desc) &&
    normaliseYM(t.trans_stat_date) >= splitYM
  ).length;

  const beforeCountEl  = document.getElementById('splitBeforeCount');
  const afterCountEl   = document.getElementById('splitAfterCount');
  const beforePeriodEl = document.getElementById('splitBeforePeriod');
  const afterPeriodEl  = document.getElementById('splitAfterPeriod');

  if (beforeCountEl) beforeCountEl.textContent = beforeCount.toLocaleString();
  if (afterCountEl)  afterCountEl.textContent  = afterCount.toLocaleString();

  if (beforePeriodEl) {
    beforePeriodEl.textContent = idx > 0
      ? `${formatYM(rangeMonths[0])} \u2013 ${formatYM(rangeMonths[idx - 1])}`
      : 'none';
  }
  if (afterPeriodEl) {
    afterPeriodEl.textContent = `${formatYM(rangeMonths[idx])} \u2013 ${formatYM(rangeMonths[max])}`;
  }
}
