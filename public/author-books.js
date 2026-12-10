let currentAuthorBooks = [];
let currentAuthorBooksAuthor = '';
let currentAuthorBookFilters = {
  libraries: ['all'],
  collections: ['all']
};
let authorBooksRequestId = 0;
let authorBooksSort = {
  key: null,
  direction: 'asc'
};

const AUTHOR_BOOK_NUMERIC_SORT_KEYS = new Set([
  'item_price',
  'recent_checkout_count',
  'item_legacy_total_charges',
  'time_frame',
  'average_annual_turnover'
]);
const AUTHOR_BOOK_SORT_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base'
});

const AUTHOR_BOOK_CSV_HEADERS = [
  'Title',
  'Barcode',
  'Library',
  'Collection',
  'Status',
  'Price',
  'Created Date',
  'Checkouts in Period',
  'Total Charges',
  'Time Frame',
  'Annual Turnover'
];

function formatAuthorBookDate(date) {
  if (!date) return 'N/A';
  const parsedDate = new Date(date);
  const day = String(parsedDate.getDate()).padStart(2, '0');
  const month = String(parsedDate.getMonth() + 1).padStart(2, '0');
  const year = parsedDate.getFullYear();
  return `${day}/${month}/${year}`;
}

function formatAuthorBookPrice(price) {
  if (!price || price === 0) return '$0.00';
  return `$${parseFloat(price).toFixed(2)}`;
}

function formatAuthorBookTimeFrame(days) {
  if (!days && days !== 0) return 'N/A';
  if (days === 0) return 'Today';
  if (days === 1) return '1 day';
  return `${days} days`;
}

function formatAuthorBookTurnover(turnover) {
  if (!turnover || turnover === 0) return '0 charges/year';
  return `${parseFloat(turnover).toFixed(1)} charges/year`;
}

function formatAuthorBookCharges(charges) {
  if (!charges && charges !== 0) return '0';
  return charges.toString();
}

function summarizeAuthorBookCheckouts(books, field) {
  const total = books.reduce((sum, book) => {
    const value = Number(book[field]);
    return sum + (Number.isFinite(value) ? value : 0);
  }, 0);

  return {
    total,
    average: books.length > 0 ? total / books.length : 0
  };
}

function formatAuthorBookCheckoutSummary(summary) {
  const formatTotal = value => Math.round(value).toLocaleString();
  const formatAverage = value => value.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return `${formatTotal(summary.total)} total · ${formatAverage(summary.average)} average`;
}

function updateAuthorBookCheckoutSummaries(books, checkoutYears = 1) {
  const lifetimeSummary = summarizeAuthorBookCheckouts(books, 'item_legacy_total_charges');
  const windowSummary = summarizeAuthorBookCheckouts(books, 'recent_checkout_count');
  const totalCheckouts = document.getElementById('totalCheckouts');
  const windowCheckouts = document.getElementById('windowCheckouts');

  if (totalCheckouts) totalCheckouts.textContent = formatAuthorBookCheckoutSummary(lifetimeSummary);
  if (windowCheckouts) {
    windowCheckouts.textContent = `${formatAuthorBookCheckoutSummary(windowSummary)} (last ${checkoutYears} ${checkoutYears === 1 ? 'year' : 'years'})`;
  }
}

function getAuthorBookSortValue(book, key) {
  const value = book[key];
  if (value === null || value === undefined || value === '') return null;

  if (key === 'item_created_date') {
    const timestamp = new Date(value).getTime();
    return Number.isNaN(timestamp) ? null : timestamp;
  }

  if (AUTHOR_BOOK_NUMERIC_SORT_KEYS.has(key)) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  return String(value);
}

function getSortedAuthorBooks(books) {
  if (!authorBooksSort.key) return books;

  return books
    .map((book, index) => ({ book, index, value: getAuthorBookSortValue(book, authorBooksSort.key) }))
    .sort((left, right) => {
      if (left.value === null || right.value === null) {
        if (left.value === right.value) return left.index - right.index;
        return left.value === null ? 1 : -1;
      }

      const comparison = typeof left.value === 'string'
        ? AUTHOR_BOOK_SORT_COLLATOR.compare(left.value, right.value)
        : left.value - right.value;
      return (authorBooksSort.direction === 'asc' ? comparison : -comparison) || left.index - right.index;
    })
    .map(entry => entry.book);
}

function updateAuthorBookSortIndicators() {
  document.querySelectorAll('#booksTable th[data-sort-key]').forEach(header => {
    const button = header.querySelector('.author-books-sort-button');
    const isActive = header.dataset.sortKey === authorBooksSort.key;
    header.setAttribute('aria-sort', isActive
      ? authorBooksSort.direction === 'asc' ? 'ascending' : 'descending'
      : 'none');

    let indicator = button.querySelector('.author-books-sort-indicator');
    if (!isActive) {
      if (indicator) indicator.remove();
      return;
    }
    if (!indicator) {
      indicator = document.createElement('span');
      indicator.className = 'author-books-sort-indicator';
      indicator.setAttribute('aria-hidden', 'true');
      button.appendChild(indicator);
    }
    indicator.textContent = authorBooksSort.direction === 'asc' ? '▲' : '▼';
  });
}

function initializeAuthorBookSorting() {
  document.querySelectorAll('#booksTable th[data-sort-key]').forEach(header => {
    const button = header.querySelector('.author-books-sort-button');
    button.addEventListener('click', () => {
      const key = header.dataset.sortKey;
      if (authorBooksSort.key === key) {
        authorBooksSort.direction = authorBooksSort.direction === 'asc' ? 'desc' : 'asc';
      } else {
        authorBooksSort = { key, direction: 'asc' };
      }
      displayAuthorBooks({ author: currentAuthorBooksAuthor, books: currentAuthorBooks });
      updateAuthorBookSortIndicators();
    });
  });
  updateAuthorBookSortIndicators();
}

function escapeCsvValue(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function getAuthorBookFilterLabel(values, allLabel) {
  return values.includes('all') ? allLabel : values.join(', ');
}

function setAuthorBookFilterBadges(containerSelector, values, attribute, allLabel) {
  const container = document.querySelector(containerSelector);
  const allBadge = container.querySelector(`[data-${attribute}="all"]`);
  container.replaceChildren(allBadge);

  values.forEach(value => {
    const badge = document.createElement('div');
    badge.className = attribute === 'library' ? 'library-badge' : 'collection-badge';
    badge.setAttribute(`data-${attribute}`, value);
    badge.textContent = value;
    container.appendChild(badge);
  });

  allBadge.textContent = allLabel;
}

function updateAuthorBookFilterBadges(containerSelector, attribute, selectedValues) {
  const selected = new Set(selectedValues);
  document.querySelectorAll(`${containerSelector} [data-${attribute}]`).forEach(badge => {
    badge.classList.toggle('active', selected.has(badge.getAttribute(`data-${attribute}`)));
  });
}

async function loadAuthorBookFilterOptions(authorName) {
  const authorParam = `?author=${encodeURIComponent(authorName)}`;
  const [librariesResponse, collectionsResponse] = await Promise.all([
    fetch(`/libraryData/libraries${authorParam}`),
    fetch(`/libraryData/collections${authorParam}`)
  ]);

  if (!librariesResponse.ok) {
    throw new Error(`Failed to load author libraries (${librariesResponse.status})`);
  }
  if (!collectionsResponse.ok) {
    throw new Error(`Failed to load author collections (${collectionsResponse.status})`);
  }

  const [libraries, collections] = await Promise.all([
    librariesResponse.json(),
    collectionsResponse.json()
  ]);
  if (!Array.isArray(libraries) || !Array.isArray(collections)) {
    throw new Error('Author library or collection options returned an invalid response.');
  }

  setAuthorBookFilterBadges('.library-badges-container', libraries, 'library', 'All Libraries');
  setAuthorBookFilterBadges('.collection-badges-container', collections, 'collection', 'All Collections');
  updateAuthorBookFilterBadges('.library-badges-container', 'library', currentAuthorBookFilters.libraries);
  updateAuthorBookFilterBadges('.collection-badges-container', 'collection', currentAuthorBookFilters.collections);

  const libraryStatus = document.getElementById('libraryFilterStatus');
  const collectionStatus = document.getElementById('collectionFilterStatus');
  if (libraryStatus) libraryStatus.textContent = `${libraries.length} libraries available`;
  if (collectionStatus) collectionStatus.textContent = `${collections.length} collections available`;
}

function handleAuthorBookFilterClick(event, filterName, attribute) {
  const badge = event.target.closest(`[data-${attribute}]`);
  if (!badge) return;

  const value = badge.getAttribute(`data-${attribute}`);
  const isMultiSelect = event.ctrlKey || event.metaKey;
  let selectedValues = currentAuthorBookFilters[filterName];

  if (!isMultiSelect || value === 'all') {
    selectedValues = [value];
  } else if (selectedValues.includes(value)) {
    selectedValues = selectedValues.filter(selected => selected !== value);
    if (selectedValues.length === 0) selectedValues = ['all'];
  } else {
    selectedValues = selectedValues.filter(selected => selected !== 'all');
    selectedValues.push(value);
  }

  currentAuthorBookFilters[filterName] = selectedValues;
  updateAuthorBookFilterSummary();
  const containerSelector = attribute === 'library'
    ? '.library-badges-container'
    : '.collection-badges-container';
  updateAuthorBookFilterBadges(containerSelector, attribute, selectedValues);
  loadAuthorBooks(currentAuthorBooksAuthor);
}

function initializeAuthorBookFilterControls() {
  const libraryContainer = document.querySelector('.library-badges-container');
  const collectionContainer = document.querySelector('.collection-badges-container');
  libraryContainer.addEventListener('click', event => {
    handleAuthorBookFilterClick(event, 'libraries', 'library');
  });
  collectionContainer.addEventListener('click', event => {
    handleAuthorBookFilterClick(event, 'collections', 'collection');
  });
}

function downloadAuthorBooksCsv() {
  const status = document.getElementById('booksCsvDownloadStatus');
  if (currentAuthorBooks.length === 0) {
    status.textContent = 'No books are available to download.';
    return;
  }

  let downloadUrl;
  try {
    const checkoutHistoryYearsInput = document.getElementById('checkoutHistoryYears');
    const checkoutHistoryYears = checkoutHistoryYearsInput ? checkoutHistoryYearsInput.value || '1' : '1';
    const csvHeaders = AUTHOR_BOOK_CSV_HEADERS.map(header =>
      header === 'Checkouts in Period'
        ? `Checkouts in Last ${checkoutHistoryYears} ${checkoutHistoryYears === '1' ? 'Year' : 'Years'}`
        : header
    );
    const rows = currentAuthorBooks.map(book => [
      book.catalog_title || 'N/A',
      book.item_barcode || 'N/A',
      book.item_library_code || 'N/A',
      book.item_collection || 'N/A',
      book.item_status || 'N/A',
      formatAuthorBookPrice(book.item_price),
      formatAuthorBookDate(book.item_created_date),
      formatAuthorBookCharges(book.recent_checkout_count),
      formatAuthorBookCharges(book.item_legacy_total_charges),
      formatAuthorBookTimeFrame(book.time_frame),
      formatAuthorBookTurnover(book.average_annual_turnover)
    ]);
    const csv = [
      csvHeaders,
      ...rows
    ].map(row => row.map(escapeCsvValue).join(',')).join('\r\n');
    const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8;' });
    downloadUrl = URL.createObjectURL(blob);

    const filenamePart = value => String(value || '')
      .trim()
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'author';
    const filterFilenamePart = (prefix, values) => values.includes('all')
      ? ''
      : `_${prefix}-${filenamePart(values[0])}${values.length > 1 ? `-plus${values.length - 1}` : ''}`;
    const libraryPart = filterFilenamePart('libraries', currentAuthorBookFilters.libraries);
    const collectionPart = filterFilenamePart('collections', currentAuthorBookFilters.collections);
    const ignoreNewerTitles = document.getElementById('ignoreNewerTitles');
    const ageFilterPart = ignoreNewerTitles && ignoreNewerTitles.checked
      ? '_excluding-newer-than-one-year'
      : '';
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = `author-books_${filenamePart(currentAuthorBooksAuthor)}${libraryPart}${collectionPart}${ageFilterPart}_${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    status.textContent = `Downloaded ${currentAuthorBooks.length.toLocaleString()} books.`;
  } catch (error) {
    console.error('Error downloading author books CSV:', error);
    status.textContent = `CSV download failed: ${error.message}`;
  } finally {
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  }
}

// Wait for DOM to be fully loaded
document.addEventListener('DOMContentLoaded', async function() {
  // Check authentication status on page load
  checkAuthStatus();
  
  // Add logout functionality
  const logoutBtn = document.getElementById('logoutBtn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', handleLogout);
  }

  // Get URL parameters
  const urlParams = new URLSearchParams(window.location.search);
  const authorName = urlParams.get('author');
  const downloadButton = document.getElementById('downloadBooksCsvBtn');
  if (downloadButton) {
    downloadButton.addEventListener('click', downloadAuthorBooksCsv);
  }
  const ignoreNewerTitlesCheckbox = document.getElementById('ignoreNewerTitles');
  if (ignoreNewerTitlesCheckbox) {
    ignoreNewerTitlesCheckbox.addEventListener('change', () => loadAuthorBooks(currentAuthorBooksAuthor));
  }
  const checkoutHistoryYearsInput = document.getElementById('checkoutHistoryYears');
  if (checkoutHistoryYearsInput) {
    checkoutHistoryYearsInput.addEventListener('change', () => loadAuthorBooks(currentAuthorBooksAuthor));
  }
  initializeAuthorBookSorting();
  initializeAuthorBookFilterControls();
  
  if (!authorName) {
    document.getElementById('authorTitle').textContent = 'Error: No author specified';
    document.getElementById('booksResultsInfo').textContent = 'No author parameter found in URL.';
    return;
  }
  
  // Update page title and display
  document.title = `Books by ${authorName} - Collection Paradise`;
  document.getElementById('authorTitle').textContent = `Books by ${authorName}`;
  document.getElementById('authorName').textContent = authorName;
  
  currentAuthorBooksAuthor = authorName;
  updateAuthorBookFilterSummary();
  try {
    await loadAuthorBookFilterOptions(authorName);
  } catch (error) {
    console.error('Error loading author book filter options:', error);
    const libraryStatus = document.getElementById('libraryFilterStatus');
    const collectionStatus = document.getElementById('collectionFilterStatus');
    if (libraryStatus) {
      libraryStatus.textContent = `Unable to load filter options: ${error.message}`;
      libraryStatus.classList.add('is-error');
    }
    if (collectionStatus) {
      collectionStatus.textContent = `Unable to load filter options: ${error.message}`;
      collectionStatus.classList.add('is-error');
    }
  }
  await loadAuthorBooks(authorName);
});

// Check if user is authenticated
async function checkAuthStatus() {
  try {
    const response = await fetch('/api/auth-status');
    if (!response.ok) {
      throw new Error(`/api/auth-status responded ${response.status} ${response.statusText}`);
    }

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw new Error(`/api/auth-status returned non-JSON content-type "${contentType}"`);
    }

    const data = await response.json();
    
    if (!data.authenticated) {
      window.location.href = '/login.html';
      return;
    }
    
    // Optionally update UI to show logged in user
    const logoutBtn = document.getElementById('logoutBtn');
    if (logoutBtn && data.username) {
      logoutBtn.title = `Logged in as: ${data.username}`;
    }
  } catch (error) {
    console.error('Auth check failed:', error);
    window.location.href = '/login.html';
  }
}

// Handle logout
async function handleLogout() {
  if (confirm('Are you sure you want to logout?')) {
    try {
      const response = await fetch('/api/logout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        }
      });
      
      const result = await response.json();
      
      if (result.success) {
        window.location.href = '/login.html';
      } else {
        alert('Logout failed. Please try again.');
      }
    } catch (error) {
      console.error('Logout error:', error);
      alert('Logout failed. Please try again.');
    }
  }
}

// Load books by the specified author
function updateAuthorBookFilterSummary() {
  const libraryFilter = document.getElementById('libraryFilter');
  const collectionFilter = document.getElementById('collectionFilter');
  if (libraryFilter) {
    libraryFilter.textContent = getAuthorBookFilterLabel(currentAuthorBookFilters.libraries, 'All Libraries');
  }
  if (collectionFilter) {
    collectionFilter.textContent = getAuthorBookFilterLabel(currentAuthorBookFilters.collections, 'All Collections');
  }
}

async function loadAuthorBooks(authorName) {
  const downloadButton = document.getElementById('downloadBooksCsvBtn');
  const downloadStatus = document.getElementById('booksCsvDownloadStatus');
  const resultsInfo = document.getElementById('booksResultsInfo');
  const totalBooksElement = document.getElementById('totalBooks');
  const resultsBody = document.getElementById('booksResultsBody');
  const totalCheckouts = document.getElementById('totalCheckouts');
  const windowCheckouts = document.getElementById('windowCheckouts');
  const requestId = ++authorBooksRequestId;
  currentAuthorBooks = [];
  if (downloadButton) downloadButton.disabled = true;
  if (downloadStatus) downloadStatus.textContent = 'Loading books...';
  if (resultsInfo) resultsInfo.textContent = 'Loading books for the selected filters...';
  if (totalBooksElement) totalBooksElement.textContent = 'Loading...';
  if (totalCheckouts) totalCheckouts.textContent = 'Loading...';
  if (windowCheckouts) windowCheckouts.textContent = 'Loading...';
  if (resultsBody) resultsBody.replaceChildren();

  try {
    console.log(`Loading books for author: ${authorName}`);
    const params = new URLSearchParams();
    if (!currentAuthorBookFilters.libraries.includes('all')) {
      params.set('libraries', currentAuthorBookFilters.libraries.join(','));
    }
    if (!currentAuthorBookFilters.collections.includes('all')) {
      params.set('collections', currentAuthorBookFilters.collections.join(','));
    }
    const ignoreNewerTitlesCheckbox = document.getElementById('ignoreNewerTitles');
    if (ignoreNewerTitlesCheckbox && ignoreNewerTitlesCheckbox.checked) {
      params.set('ignoreNewerTitles', 'true');
    }
    const checkoutHistoryYearsInput = document.getElementById('checkoutHistoryYears');
    const checkoutHistoryYears = Number(checkoutHistoryYearsInput ? checkoutHistoryYearsInput.value : '1');
    if (!Number.isSafeInteger(checkoutHistoryYears) || checkoutHistoryYears < 1) {
      throw new Error('Checkout history period must be a positive whole number of years.');
    }
    params.set('checkoutYears', String(checkoutHistoryYears));
    const query = params.toString();
    const url = `/libraryData/author-books/${encodeURIComponent(authorName)}${query ? `?${query}` : ''}`;

    const response = await fetch(url);
    const data = await response.json();
    
    if (requestId !== authorBooksRequestId) return;
    if (response.ok) {
      displayAuthorBooks(data);
    } else {
      throw new Error(data.error || 'Failed to fetch author books');
    }
  } catch (error) {
    if (requestId !== authorBooksRequestId) return;
    console.error('Error loading author books:', error);
    document.getElementById('booksResultsInfo').textContent = `Error loading books: ${error.message}`;
    if (totalBooksElement) totalBooksElement.textContent = '—';
    if (totalCheckouts) totalCheckouts.textContent = 'Unavailable';
    if (windowCheckouts) windowCheckouts.textContent = 'Unavailable';
    if (downloadStatus) downloadStatus.textContent = 'Download unavailable because the books could not be loaded.';
  }
}

// Display the author's books in the table
function displayAuthorBooks(data) {
  const resultsBody = document.getElementById('booksResultsBody');
  const resultsInfo = document.getElementById('booksResultsInfo');
  const totalBooksElement = document.getElementById('totalBooks');
  const downloadButton = document.getElementById('downloadBooksCsvBtn');
  const downloadStatus = document.getElementById('booksCsvDownloadStatus');
  const libraryText = currentAuthorBookFilters.libraries.includes('all')
    ? 'all libraries'
    : `libraries: ${currentAuthorBookFilters.libraries.join(', ')}`;
  const collectionText = currentAuthorBookFilters.collections.includes('all')
    ? 'all collections'
    : `collections: ${currentAuthorBookFilters.collections.join(', ')}`;
  const ignoreNewerTitlesCheckbox = document.getElementById('ignoreNewerTitles');
  const ageFilterText = ignoreNewerTitlesCheckbox && ignoreNewerTitlesCheckbox.checked
    ? ', excluding titles less than a year old'
    : '';
  const checkoutHistoryYearsInput = document.getElementById('checkoutHistoryYears');
  const checkoutHistoryYears = String(Number(checkoutHistoryYearsInput ? checkoutHistoryYearsInput.value : '1'));
  currentAuthorBooks = Array.isArray(data.books) ? data.books : [];
  updateAuthorBookCheckoutSummaries(
    currentAuthorBooks,
    Number(data.checkout_years || checkoutHistoryYears)
  );
  const displayedAuthorBooks = getSortedAuthorBooks(currentAuthorBooks);
  updateAuthorBookFilterSummary();
  
  // Clear existing content
  resultsBody.innerHTML = '';
  
  if (currentAuthorBooks.length > 0) {
    totalBooksElement.textContent = currentAuthorBooks.length;
    if (downloadButton) downloadButton.disabled = false;
    if (downloadStatus) downloadStatus.textContent = 'Download all books shown in this result set.';
    
    resultsInfo.textContent = `Showing ${currentAuthorBooks.length} books by ${data.author} for ${libraryText} and ${collectionText}; checkout counts cover the last ${checkoutHistoryYears} ${checkoutHistoryYears === '1' ? 'year' : 'years'}${ageFilterText}`;

    displayedAuthorBooks.forEach(book => {
      const row = resultsBody.insertRow();

      const formatStatus = status => {
        // Add status-based styling
        const statusClass = status === 'AVAILABLE' ? 'status-available' : 
                           status === 'ON-LOAN' ? 'status-on-loan' : 
                           status === 'MISSING' ? 'status-missing' : 
                           status === 'LOST-ASSUM' ? 'status-lost' : '';
        return `<span class="status-badge ${statusClass}">${status || 'N/A'}</span>`;
      };
      
      // Add cells with book data
      row.insertCell().textContent = book.catalog_title || 'N/A';
      row.insertCell().textContent = book.item_barcode || 'N/A';
      row.insertCell().textContent = book.item_library_code || 'N/A';
      row.insertCell().textContent = book.item_collection || 'N/A';
      
      // Status cell with special formatting
      const statusCell = row.insertCell();
      statusCell.innerHTML = formatStatus(book.item_status);
      
      row.insertCell().textContent = formatAuthorBookPrice(book.item_price);
      row.insertCell().textContent = formatAuthorBookDate(book.item_created_date);
      row.insertCell().textContent = formatAuthorBookCharges(book.recent_checkout_count);
      row.insertCell().textContent = formatAuthorBookCharges(book.item_legacy_total_charges);
      row.insertCell().textContent = formatAuthorBookTimeFrame(book.time_frame);
      row.insertCell().textContent = formatAuthorBookTurnover(book.average_annual_turnover);
    });
  } else {
    totalBooksElement.textContent = '0';
    if (downloadButton) downloadButton.disabled = true;
    if (downloadStatus) downloadStatus.textContent = 'No books are available to download.';
    resultsInfo.textContent = `No books found for ${data.author} for ${libraryText} and ${collectionText}; checkout counts cover the last ${checkoutHistoryYears} ${checkoutHistoryYears === '1' ? 'year' : 'years'}${ageFilterText}.`;
  }
}
