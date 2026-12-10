
const THEME_STORAGE_KEY = 'collection-paradise-theme';

function getStoredThemePreference() {
  try {
    const storedTheme = localStorage.getItem(THEME_STORAGE_KEY);
    if (storedTheme === 'light' || storedTheme === 'dark') {
      return storedTheme;
    }
  } catch (error) {
    console.warn('Unable to read saved theme preference:', error);
  }

  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyThemePreference(theme) {
  const normalizedTheme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', normalizedTheme);

  const themeToggleBtn = document.getElementById('themeToggleBtn');
  if (!themeToggleBtn) {
    return;
  }

  const icon = themeToggleBtn.querySelector('.theme-toggle-icon');
  const label = themeToggleBtn.querySelector('.theme-toggle-label');

  const isDark = normalizedTheme === 'dark';
  themeToggleBtn.setAttribute('aria-pressed', String(isDark));
  themeToggleBtn.setAttribute('aria-label', isDark ? 'Switch to light mode' : 'Switch to dark mode');

  if (icon) {
    icon.textContent = '';
  }

  if (label) {
    label.textContent = isDark ? 'Light' : 'Dark';
  }
}

// Utility function to capitalize header names (snake_case to Title_Case)
function capitalizeHeader(header) {
  // List of acronyms that should be fully capitalized
  const acronyms = ['isbn'];

  return header
    .split('_')
    .map(word => {
      const lowerWord = word.toLowerCase();
      // Check if word is an acronym
      if (acronyms.includes(lowerWord)) {
        return word.toUpperCase();
      }
      // Standard capitalization
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join('_');
}

function canonicalLibraryCsvHeader(columnName) {
  const mapping = {
    item_library_code: 'Item_Library_Code',
    item_barcode: 'Item_Barcode',
    item_call_number: 'Item_Call_Number',
    item_collection: 'Item_Collection',
    item_type: 'Item_Type',
    item_status: 'Item_Status',
    catalog_title: 'Catalog_Title',
    catalog_author: 'Catalog_Author',
    item_category1: 'Item_Category1',
    item_category2: 'Item_Category2',
    item_category3: 'Item_Category3',
    item_category4: 'Item_Category4',
    item_category5: 'Item_Category5',
    item_created_date: 'Item_Created_Date',
    item_last_activity_date: 'Item_Last_Activity_Date',
    item_legacy_total_charges: 'Item_Legacy_Total_Charges',
    item_price: 'Item_Price',
    time_frame: 'Time_Frame',
    average_annual_turnover: 'Average_Annual_Turnover',
    bisac: 'Bisac',
    geography: 'Geography',
    library_quantity: 'Library_Quantity',
    bib_marc_isbn: 'Bib_Marc_Isbn',
    catalog_flex_id: 'Catalog_Flex_Id',
    subject: 'Subject',
    trans_stat_desc: 'Trans_Stat_Desc',
    trans_stat_date: 'Trans_Stat_Date',
    trans_stat_station_library: 'Trans_Stat_Station_Library'
  };

  if (!columnName) {
    return columnName;
  }

  const normalized = String(columnName).trim();
  return mapping[normalized] || capitalizeHeader(normalized);
}

let propagationTitlesEnabled = false;

async function initializePropagationTitlesNavigation() {
  const button = document.getElementById('appDataPropagationTitlesBtn');
  if (!button) return;

  try {
    const response = await fetch('/api/app-config');
    if (!response.ok) {
      throw new Error(`/api/app-config responded ${response.status} ${response.statusText}`);
    }
    const config = await response.json();
    if (!config || typeof config.propagationTitlesEnabled !== 'boolean') {
      throw new Error('/api/app-config returned an invalid feature configuration');
    }
    propagationTitlesEnabled = config.propagationTitlesEnabled;
    button.hidden = !propagationTitlesEnabled;
  } catch (error) {
    propagationTitlesEnabled = false;
    button.hidden = true;
    console.error('Could not load Propagation Titles availability:', error);
  }
}

function normalizeCsvDownloadDate(value) {
  if (value === null || value === undefined || value === '') {
    return '';
  }

  const raw = String(value).trim();
  if (!raw) {
    return '';
  }

  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    return raw;
  }

  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  return `${day}/${month}/${year}`;
}

function normalizeCsvDownloadValue(columnName, value) {
  const key = String(columnName || '').trim().toLowerCase();
  if (key.includes('date') && value !== null && value !== undefined && value !== '') {
    return normalizeCsvDownloadDate(value);
  }

  const raw = value === null || value === undefined ? '' : String(value).trim();
  return raw;
}

// Wait for DOM to be fully loaded
document.addEventListener('DOMContentLoaded', function() {
  document.querySelectorAll('.filter-section').forEach((filterSection, index) => {
    const content = document.createElement('div');
    const toggle = document.createElement('button');
    const chevron = document.createElement('span');
    const label = document.createElement('span');
    const contentId = `filterSectionContent${index + 1}`;

    content.className = 'filter-section-content';
    content.id = contentId;
    toggle.type = 'button';
    toggle.className = 'filter-section-toggle';
    toggle.setAttribute('aria-expanded', 'true');
    toggle.setAttribute('aria-controls', contentId);
    toggle.setAttribute('aria-label', 'Collapse filter section');
    chevron.className = 'filter-section-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.textContent = '▼';
    label.textContent = 'Hide filters';
    toggle.append(chevron, label);

    while (filterSection.firstChild) {
      content.appendChild(filterSection.firstChild);
    }

    filterSection.append(toggle, content);
    toggle.addEventListener('click', () => {
      const expanded = toggle.getAttribute('aria-expanded') === 'true';
      toggle.setAttribute('aria-expanded', String(!expanded));
      toggle.setAttribute('aria-label', expanded ? 'Expand filter section' : 'Collapse filter section');
      chevron.textContent = expanded ? '▶' : '▼';
      label.textContent = expanded ? 'Show filters' : 'Hide filters';
      content.hidden = expanded;
    });
  });

  applyThemePreference(getStoredThemePreference());
  initializePropagationTitlesNavigation();

  const themeToggleBtn = document.getElementById('themeToggleBtn');
  if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', function() {
      const currentTheme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      const nextTheme = currentTheme === 'dark' ? 'light' : 'dark';

      try {
        localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
      } catch (error) {
        console.warn('Unable to save theme preference:', error);
      }

      applyThemePreference(nextTheme);
    });
  }

  // Check authentication status on page load
  checkAuthStatus();
  
  // Add logout functionality
  const logoutBtn = document.getElementById('logoutBtn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', handleLogout);
  }

  // Navigation functionality
  const sections = document.querySelectorAll('.section');
  const interfaceTabs = document.querySelectorAll('.interface-tab');
  const subtabPanels = document.querySelectorAll('.nav-subtabs-panel');
  const subtabButtons = document.querySelectorAll('.subtab-btn');
  const sectionTabs = document.querySelectorAll('.section-tab');
  const externalTabs = document.querySelectorAll('.external-tab');

  const activeSubtabByInterface = {
    lms: 'libraryDataBtn',
    classification: 'bisacMapBtn',
    appdata: 'appDataLibraryCapacityBtn',
    bookclubs: 'bookClubsBtn',
    admin: 'firebaseUsersBtn',
    myaccount: 'myAccountBtn'
  };

  function setActiveInterface(interfaceName) {
    interfaceTabs.forEach(tab => {
      tab.classList.toggle('active', tab.dataset.interface === interfaceName);
    });

    subtabPanels.forEach(panel => {
      panel.classList.toggle('active', panel.dataset.interfacePanel === interfaceName);
    });
  }

  function setActiveSubtab(button) {
    subtabButtons.forEach(tab => tab.classList.remove('active'));
    button.classList.add('active');
  }

  function showSection(sectionId) {
    sections.forEach(section => section.classList.remove('active'));
    const targetSection = document.getElementById(sectionId);
    if (targetSection) {
      targetSection.classList.add('active');
    }
  }

  function loadSectionData(sectionId) {
    if (sectionId === 'libraryDataSection' && !libraryDataLoaded) {
      loadLibraryData();
    } else if (sectionId === 'topAuthorsSection') {
      ensureEmbeddedFrameLoaded('topAuthorsFrame', '/top-authors.html?embed=1');
    } else if (sectionId === 'topTitlesSection' && !topTitlesDataLoaded) {
      loadTopTitlesData();
    } else if (sectionId === 'bisacMapSection') {
      ensureEmbeddedFrameLoaded('bisacMapFrame', '/bisac-map.html?embed=1');
    } else if (sectionId === 'bisacKeywordsSection') {
      ensureEmbeddedFrameLoaded('bisacKeywordsFrame', '/bisac-keywords.html?embed=1');
    } else if (sectionId === 'geoLocationsSection') {
      ensureEmbeddedFrameLoaded('geoLocationsFrame', '/geo-locations.html?embed=1');
    } else if (sectionId === 'geoKeywordsSection') {
      ensureEmbeddedFrameLoaded('geoKeywordsFrame', '/geo-keywords.html?embed=1');
    } else if (sectionId === 'deiCategoriesSection') {
      ensureEmbeddedFrameLoaded('deiCategoriesFrame', '/dei-categories.html?embed=1');
    } else if (sectionId === 'deiKeywordsSection') {
      ensureEmbeddedFrameLoaded('deiKeywordsFrame', '/dei-keywords.html?embed=1');
    } else if (sectionId === 'collectionBisacSection') {
      ensureEmbeddedFrameLoaded('collectionBisacFrame', '/collection-bisac.html?embed=1');
    } else if (sectionId === 'collectionGeographySection') {
      ensureEmbeddedFrameLoaded('collectionGeographyFrame', '/collection-geography.html?embed=1');
    } else if (sectionId === 'collectionDeiSection') {
      ensureEmbeddedFrameLoaded('collectionDeiFrame', '/collection-dei.html?embed=1');
    } else if (sectionId === 'classificationAuditSection') {
      ensureEmbeddedFrameLoaded('classificationAuditFrame', '/classification-audit.html?embed=1');
    } else if (sectionId === 'appDataLibraryCapacitySection') {
      ensureEmbeddedFrameLoaded('appDataLibraryCapacityFrame', '/library-collection-capacity.html?embed=1');
    } else if (sectionId === 'appDataCapacityFloorplanSection') {
      ensureEmbeddedFrameLoaded('appDataCapacityFloorplanFrame', '/library-capacity-visualisation.html?embed=1');
    } else if (sectionId === 'appDataShoppingListsSection') {
      ensureEmbeddedFrameLoaded('appDataShoppingListsFrame', '/shopping-lists.html?embed=1');
    } else if (sectionId === 'appDataShoppingListDetailSection') {
      ensureEmbeddedFrameLoaded('appDataShoppingListDetailFrame', '/shopping-list-detail.html?embed=1');
    } else if (sectionId === 'appDataCollectionThresholdsSection') {
      ensureEmbeddedFrameLoaded('appDataCollectionThresholdsFrame', '/collection-thresholds.html?embed=1');
    } else if (sectionId === 'appDataGardensSection') {
      ensureEmbeddedFrameLoaded('appDataGardensFrame', '/gardens.html?embed=1');
    } else if (sectionId === 'appDataExcludedTitlesSection') {
      ensureEmbeddedFrameLoaded('appDataExcludedTitlesFrame', '/excluded-titles.html?embed=1');
    } else if (sectionId === 'appDataPropagationTitlesSection') {
      if (propagationTitlesEnabled) {
        ensureEmbeddedFrameLoaded('appDataPropagationTitlesFrame', '/propagation-titles.html?embed=1');
      }
    } else if (sectionId === 'bookClubsSection') {
      ensureEmbeddedFrameLoaded('bookClubsFrame', '/book-clubs.html?embed=1');
    } else if (sectionId === 'firebaseUsersSection') {
      ensureEmbeddedFrameLoaded('firebaseUsersFrame', '/firebase-users.html?embed=1');
    } else if (sectionId === 'myAccountSection') {
      ensureEmbeddedFrameLoaded('myAccountFrame', '/my-account.html?embed=1');
    } else if (sectionId === 'isbnDataSection') {
      // ISBN section is now managed by public/isbn.js.
    } else if (sectionId === 'collectionGroupsSection') {
      // Collection Groups section is self-initializing via public/collection-groups.js.
    }
  }

  function activateSectionTab(button) {
    const sectionId = button.id.replace('Btn', 'Section');
    setActiveSubtab(button);
    showSection(sectionId);
    loadSectionData(sectionId);

    if (button.dataset.interface) {
      activeSubtabByInterface[button.dataset.interface] = button.id;
    }
  }

  interfaceTabs.forEach(tab => {
    tab.addEventListener('click', function() {
      const interfaceName = this.dataset.interface;
      setActiveInterface(interfaceName);

      const panel = document.querySelector(`[data-interface-panel="${interfaceName}"]`);
      if (!panel) return;

      const preferredTabId = activeSubtabByInterface[interfaceName];
      const preferredTab = (preferredTabId && panel.querySelector(`#${preferredTabId}`)) || panel.querySelector('.subtab-btn');
      if (!preferredTab) return;

      setActiveSubtab(preferredTab);

      if (preferredTab.classList.contains('section-tab')) {
        activateSectionTab(preferredTab);
      }
    });
  });

  sectionTabs.forEach(button => {
    button.addEventListener('click', function() {
      activateSectionTab(this);
    });
  });

  window.addEventListener('message', event => {
    const data = event.data;
    if (data && data.type === 'embedded-author-navigation') {
      if (event.origin !== window.location.origin || typeof data.authorName !== 'string') {
        return;
      }
      loadAuthorDetails(data.authorName);
      return;
    }

    if (!data || data.type !== 'embedded-tab-navigation') {
      return;
    }

    const tabId = data.tabId;
    const tabButton = tabId ? document.getElementById(tabId) : null;

    if (tabButton && tabButton.classList.contains('section-tab')) {
      if (data.src) {
        const sectionId = tabButton.id.replace('Btn', 'Section');
        const frameId = sectionId.replace('Section', 'Frame');
        const frame = document.getElementById(frameId);
        if (frame) {
          frame.src = data.src;
          embeddedFrameLoaded[frameId] = true;
        }
      }

      activateSectionTab(tabButton);
      return;
    }

    const sectionId = data.sectionId;
    if (!sectionId) {
      return;
    }

    if (data.interfaceName) {
      setActiveInterface(data.interfaceName);
    }

    if (data.src) {
      const frameId = sectionId.replace('Section', 'Frame');
      const frame = document.getElementById(frameId);
      if (frame) {
        frame.src = data.src;
        embeddedFrameLoaded[frameId] = true;
      }
    }

    showSection(sectionId);
    loadSectionData(sectionId);
  });

  externalTabs.forEach(button => {
    button.addEventListener('click', function() {
      setActiveSubtab(this);

      if (this.dataset.interface) {
        activeSubtabByInterface[this.dataset.interface] = this.id;
      }

      const href = this.dataset.href;
      if (href) {
        window.location.href = href;
      }
    });
  });

  // Ensure grouped navigation starts in My Account.
  setActiveInterface('myaccount');
  const defaultMyAccountTab = document.getElementById('myAccountBtn');
  if (defaultMyAccountTab) {
    activateSectionTab(defaultMyAccountTab);
  }

  const isbnCsvInput = document.getElementById('csvFileInput');
  if (isbnCsvInput) {
    isbnCsvInput.setAttribute('accept', '.csv, .xlsx, .xls');
  }
  document.getElementById('libraryDataFileInput').setAttribute('accept', '.csv, .xlsx, .xls');
  
  // Add download CSV button handlers
  document.getElementById('downloadLibraryDataCsv').addEventListener('click', downloadLibraryDataAsCSV);
  document.getElementById('extractLibraryRelatedDataBtn').addEventListener('click', extractLibraryRelatedData);
  document.getElementById('downloadLibraryDataFullCsv').addEventListener('click', downloadLibraryDataFullAsCSV);
  document.getElementById('calculateBisacsBtn').addEventListener('click', calculateAllBisacs);
  document.getElementById('forceCalculateBisacsBtn').addEventListener('click', forceCalculateAllBisacs);
  document.getElementById('cancelBisacBtn').addEventListener('click', handleCancelBisac);
  document.getElementById('clearAllBisacsBtn').addEventListener('click', handleClearAllBisacs);
  document.getElementById('calculateGeoBtn').addEventListener('click', calculateAllGeographies);
  document.getElementById('forceCalculateGeoBtn').addEventListener('click', forceCalculateAllGeographies);
  document.getElementById('cancelGeoBtn').addEventListener('click', handleCancelGeo);
  document.getElementById('calculateDeiBtn').addEventListener('click', calculateAllDeiCategories);
  document.getElementById('forceCalculateDeiBtn').addEventListener('click', forceCalculateAllDeiCategories);
  document.getElementById('cancelDeiBtn').addEventListener('click', handleCancelDei);
  document.getElementById('calculateQuantitiesBtn').addEventListener('click', calculateAllQuantities);
  document.getElementById('cancelQuantityBtn').addEventListener('click', handleCancelQuantity);
  
  // Add ISBN download button handlers
  const downloadIsbnDataCsvBtn = document.getElementById('downloadIsbnDataCsv');
  if (downloadIsbnDataCsvBtn) {
    downloadIsbnDataCsvBtn.addEventListener('click', downloadIsbnDataAsCSV);
  }
  const downloadIsbnDataFullCsvBtn = document.getElementById('downloadIsbnDataFullCsv');
  if (downloadIsbnDataFullCsvBtn) {
    downloadIsbnDataFullCsvBtn.addEventListener('click', downloadIsbnDataFullAsCSV);
  }
  
  // Add Barcode Search download button handlers
  document.getElementById('downloadBarcodeSearchDataCsv').addEventListener('click', downloadBarcodeSearchDataAsCSV);
  document.getElementById('downloadBarcodeSearchDataFullCsv').addEventListener('click', downloadBarcodeSearchDataFullAsCSV);
  
  // Add never-borrowed filter checkbox handler
  document.getElementById('excludeNeverBorrowedCheckbox').addEventListener('change', async (event) => {
    currentLibraryDataSort.excludeNeverBorrowed = event.target.checked;
    document.getElementById('libraryDataFilterStatus').textContent = 'Loading...';
    await loadLibraryDataWithFilters();
    document.getElementById('libraryDataFilterStatus').textContent = '';
  });
  
  // Add include deleted gardens checkbox handler
  const includeDeletedCheckbox = document.getElementById('includeDeletedGardensCheckbox');
  if (includeDeletedCheckbox) {
    includeDeletedCheckbox.addEventListener('change', () => {
      loadGardensData();
    });
  }
  
  // Add refresh button listeners
  const refreshGardensBtn = document.getElementById('refreshGardensBtn');
  if (refreshGardensBtn) {
    refreshGardensBtn.addEventListener('click', refreshGardensTable);
  }
  
  const refreshCropsBtn = document.getElementById('refreshCropsBtn');
  if (refreshCropsBtn) {
    refreshCropsBtn.addEventListener('click', refreshCropsTable);
  }
  
  const refreshCropDataBtn = document.getElementById('refreshCropDataBtn');
  if (refreshCropDataBtn) {
    refreshCropDataBtn.addEventListener('click', refreshCropDataTable);
  }
  
  // Add back button listeners
  const backToGardensBtn = document.getElementById('backToGardensBtn');
  if (backToGardensBtn) {
    backToGardensBtn.addEventListener('click', backToGardens);
  }
  
  const backToCropsBtn = document.getElementById('backToCropsBtn');
  if (backToCropsBtn) {
    backToCropsBtn.addEventListener('click', backToCrops);
  }
  
  // Track if data has been loaded
  let libraryDataLoaded = false;
  let topTitlesDataLoaded = false;
  let isbnDataLoaded = false;
  let barcodeSearchDataLoaded = false;
  
  // Global arrays for libraries and collections
  let libraries = [];
  let collections = [];
  
  // Check URL parameters for author, title, or barcode
  const urlParams = new URLSearchParams(window.location.search);
  const authorParam = urlParams.get('author');
  const titleParam = urlParams.get('title');
  const barcodeParam = urlParams.get('barcode');
  
  if (authorParam) {
    // If author parameter exists, load that author's details
    loadAuthorDetails(authorParam);
  } else if (titleParam) {
    // If title parameter exists, load that title's details
    loadTitleDetails(titleParam);
  } else if (barcodeParam) {
    // Redirect to the standalone item details page
    window.location.replace(`/item-details.html?barcode=${encodeURIComponent(barcodeParam)}`);
  } else {
    // Load library data on page load
    loadLibraryData();
  }
  
  // Handle browser back/forward navigation
  window.addEventListener('popstate', function(event) {
    const currentParams = new URLSearchParams(window.location.search);
    const authorParam = currentParams.get('author');
    const titleParam = currentParams.get('title');
    const barcodeParam = currentParams.get('barcode');
    
    if (authorParam) {
      loadAuthorDetails(authorParam, false);
    } else if (titleParam) {
      loadTitleDetails(titleParam, false);
    } else if (barcodeParam) {
      loadItemDetails(barcodeParam, false);
    } else {
      // Return to library data view
      setActiveInterface('lms');
      const libraryTab = document.getElementById('libraryDataBtn');
      if (libraryTab) {
        activateSectionTab(libraryTab);
      }
    }
  });

  // Initialise library upload handlers (defined in library-upload.js)
  if (window.LibraryUpload) LibraryUpload.setup();
});

// Check if user is authenticated
function applyUserRole(tenancy) {
  const role = tenancy?.role === 'admin' ? 'admin' : 'standard';
  document.documentElement.dataset.userRole = role;

  const roleIndicator = document.getElementById('userRoleIndicator');
  if (roleIndicator) {
    roleIndicator.textContent = role === 'admin' ? 'Admin' : 'Standard';
    roleIndicator.className = `user-role-indicator is-${role}`;
    roleIndicator.hidden = false;
  }

  document.querySelectorAll('[data-admin-only]').forEach((element) => {
    element.hidden = role !== 'admin';
  });
}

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

    applyUserRole(data.tenancy);
    
    // Optional: Display username and login time
    console.log('Logged in as:', data.username);
    console.log('Session active since:', data.loginTime);
    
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

const embeddedFrameLoaded = {
  bisacMapFrame: false,
  bisacKeywordsFrame: false,
  geoLocationsFrame: false,
  geoKeywordsFrame: false,
  deiCategoriesFrame: false,
  deiKeywordsFrame: false,
  collectionBisacFrame: false,
  collectionGeographyFrame: false,
  collectionDeiFrame: false,
  classificationAuditFrame: false,
  appDataLibraryCapacityFrame: false,
  appDataCapacityFloorplanFrame: false,
  appDataShoppingListsFrame: false,
  appDataShoppingListDetailFrame: false,
  appDataCollectionThresholdsFrame: false,
  appDataGardensFrame: false,
  bookClubsFrame: false,
  firebaseUsersFrame: false,
  myAccountFrame: false,
};

function notifyEmbeddedFrameResize(frameId) {
  const frame = document.getElementById(frameId);
  if (frame && frame.contentWindow) {
    try {
      frame.contentWindow.postMessage({ type: 'request-frame-resize' }, window.location.origin);
    } catch (_e) {
      // Ignore cross-window postMessage errors if any
    }
  }
}

function ensureEmbeddedFrameLoaded(frameId, src) {
  const frame = document.getElementById(frameId);
  if (!frame) return;
  if (embeddedFrameLoaded[frameId]) {
    notifyEmbeddedFrameResize(frameId);
    return;
  }
  frame.src = src;
  frame.style.height = 'auto';
  frame.style.minHeight = '0';
  frame.setAttribute('scrolling', 'no');
  embeddedFrameLoaded[frameId] = true;
}

window.addEventListener('resize', () => {
  Object.keys(embeddedFrameLoaded).forEach((frameId) => {
    if (embeddedFrameLoaded[frameId]) {
      notifyEmbeddedFrameResize(frameId);
    }
  });
});

window.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'resize-embedded-frame' || !data.frameId) return;
  if (event.origin && event.origin !== window.location.origin) return;

  const frame = document.getElementById(data.frameId);
  if (!frame) return;

  const height = Number(data.height) || 0;
  if (!height) return;

  const currentHeight = Number(frame.dataset.lastMeasuredHeight || 0) || 0;
  if (Math.abs(height - currentHeight) < 12) {
    if (!frame.style.height) {
      frame.style.height = `${height}px`;
    }
    return;
  }

  frame.dataset.lastMeasuredHeight = String(height);
  frame.style.height = `${height}px`;
  frame.style.minHeight = '0';
});

// Get counts and data for library books
// Shared filter state across all tables
let sharedFilterState = {
  libraries: ['all'],
  collections: ['all']
};

let currentLibraryDataSort = {
  sortBy: 'item_last_activity_date', // Default to most recent activity
  sortOrder: 'DESC',
  libraries: ['all'],
  collections: ['all'],
  excludeNeverBorrowed: true // Default to checked
};

let libraryTableSortingInitialized = false;

// State for ISBN data filtering
let currentIsbnSort = {
  libraries: ['all'],
  collections: ['all']
};

// State for Barcode Search data filtering
let currentBarcodeSearchSort = {
  libraries: ['all'],
  collections: ['all']
};

// State for Author Details filtering
let currentAuthorFilters = {
  libraries: ['all'],
  collections: ['all'],
  titles: ['all']
};

// Store full author data for client-side filtering
let currentAuthorFullData = {
  books: [],
  titles: []
};

// Track current author/title names for detail views
let currentAuthorName = '';
let currentTitleName = '';

// State for Crops Details filtering
let currentCropsFilters = {
  includeDeleted: false,
  type: ''
};

// State for Crop Data Details filtering
let currentCropDataFilters = {
  includeDeleted: false
};

// State for Title Details filtering
let currentTitleFilters = {
  libraries: ['all']
};

// Store full title data for client-side filtering
let currentTitleFullData = {
  items: []
};

async function loadLibraryData() {
  try {
    console.log("Loading library data...");
    
    // First fetch the count separately
    try {
      const countResponse = await fetch('/libraryData/count');
      const countData = await countResponse.json();
      
      // Update the count display
      document.getElementById('libraryTotalCount').textContent = countData.count || '0';
      
      // Update the most recent activity display
      if (countData.lastActivity) {
        const activityDate = new Date(countData.lastActivity);
        document.getElementById('libraryLastActivity').textContent = activityDate.toLocaleDateString('en-US', {
          year: 'numeric',
          month: 'short',
          day: 'numeric'
        });
      } else {
        document.getElementById('libraryLastActivity').textContent = 'N/A';
      }
    } catch (countErr) {
      console.error('Error fetching library count:', countErr);
      document.getElementById('libraryTotalCount').textContent = 'Error';
      document.getElementById('libraryLastActivity').textContent = 'Error';
    }
    
    // Load filter options
    await loadLibraryDataBadges();
    await loadCollectionDataBadges();
    
    // Set up sortable headers for numeric/date columns
    if (!libraryTableSortingInitialized) {
      setupLibraryTableSorting();
      libraryTableSortingInitialized = true;
    }

    // Load the data with current filters
    await loadLibraryDataWithFilters();
    
    // Mark as loaded
    libraryDataLoaded = true;
  } catch (error) {
    console.error('Error loading library data:', error);
    document.getElementById('resultsInfo').textContent = 'Error loading library data. See console for details.';
  }
}

// Load library data with current filter settings
async function loadLibraryDataWithFilters() {
  try {
    const filterStatus = document.getElementById('libraryDataFilterStatus');
    filterStatus.textContent = 'Loading...';
    
    // Build base URL with filters
    let filterParams = '';
    
    // Add libraries parameter (comma-separated for multiple)
    if (!currentLibraryDataSort.libraries.includes('all')) {
      filterParams = `libraries=${currentLibraryDataSort.libraries.map(lib => encodeURIComponent(lib)).join(',')}`;
    }
    
    // Add collections parameter (comma-separated for multiple)
    if (!currentLibraryDataSort.collections.includes('all')) {
      const collectionParams = `collections=${currentLibraryDataSort.collections.map(col => encodeURIComponent(col)).join(',')}`;
      filterParams = filterParams ? `${filterParams}&${collectionParams}` : collectionParams;
    }
    
    // Add never-borrowed exclusion parameter
    if (currentLibraryDataSort.excludeNeverBorrowed) {
      const neverBorrowedParam = 'excludeNeverBorrowed=true';
      filterParams = filterParams ? `${filterParams}&${neverBorrowedParam}` : neverBorrowedParam;
    }
    
    // Fetch filtered count and last activity
    const countUrl = `/libraryData/count${filterParams ? '?' + filterParams : ''}`;
    const countResponse = await fetch(countUrl);
    const countData = await countResponse.json();
    
    // Update the count display
    document.getElementById('libraryTotalCount').textContent = countData.count || '0';
    
    // Update the most recent activity display
    if (countData.lastActivity) {
      const activityDate = new Date(countData.lastActivity);
      document.getElementById('libraryLastActivity').textContent = activityDate.toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric'
      });
    } else {
      document.getElementById('libraryLastActivity').textContent = 'N/A';
    }
    
    // Update the earliest activity display
    if (countData.earliestActivity) {
      const earliestDate = new Date(countData.earliestActivity);
      if (earliestDate.getFullYear() >= 1901) {
        document.getElementById('libraryEarliestActivity').textContent = earliestDate.toLocaleDateString('en-US', {
          year: 'numeric',
          month: 'short',
          day: 'numeric'
        });
      } else {
        document.getElementById('libraryEarliestActivity').textContent = 'N/A';
      }
    } else {
      document.getElementById('libraryEarliestActivity').textContent = 'N/A';
    }
    
    // Fetch filtered data
    const dataUrl = `/libraryData/top-turnover?limit=50&sortBy=${currentLibraryDataSort.sortBy}&sortOrder=${currentLibraryDataSort.sortOrder}${filterParams ? '&' + filterParams : ''}`;
    const dataResponse = await fetch(dataUrl);
    const data = await dataResponse.json();
    
    // Display the data
    displayLibraryData(data);
    updateLibrarySortIndicators();
    
    filterStatus.textContent = '';
  } catch (error) {
    console.error('Error loading library data with filters:', error);
    document.getElementById('resultsInfo').textContent = 'Error loading library data. See console for details.';
    document.getElementById('libraryDataFilterStatus').textContent = 'Error';
  }
}

// Load libraries for the Library Data filter badges
async function loadLibraryDataBadges() {
  try {
    const response = await fetch('/libraryData/libraries');
    const libraries = await response.json();
    
    const container = document.querySelector('.library-data-badges-container');
    const currentActive = container.querySelector('.library-badge.active');
    const currentValue = currentActive ? currentActive.getAttribute('data-library') : 'all';
    
    // Clear existing badges except "All Libraries"
    const allLibrariesBadge = container.querySelector('[data-library="all"]');
    container.innerHTML = '';
    container.appendChild(allLibrariesBadge);
    
    // Add event listener to the "All Libraries" badge
    allLibrariesBadge.addEventListener('click', handleLibraryDataBadgeClick);
    
    // Add library badge options
    libraries.forEach(library => {
      const badge = document.createElement('div');
      badge.className = 'library-badge';
      badge.setAttribute('data-library', library);
      badge.textContent = library;
      badge.addEventListener('click', handleLibraryDataBadgeClick);
      container.appendChild(badge);
    });
    
    // Restore active selection or default to "all"
    const targetBadge = container.querySelector(`[data-library="${currentValue}"]`) || 
                       container.querySelector('[data-library="all"]');
    targetBadge.classList.add('active');
    
  } catch (error) {
    console.error('Error loading libraries:', error);
    document.getElementById('libraryDataFilterStatus').textContent = 'Error loading libraries';
  }
}

// Load collections for the Library Data filter badges
async function loadCollectionDataBadges() {
  try {
    const response = await fetch('/libraryData/collections');
    const collections = await response.json();
    
    const container = document.querySelector('.collection-data-badges-container');
    const currentActive = container.querySelector('.collection-badge.active');
    const currentValue = currentActive ? currentActive.getAttribute('data-collection') : 'all';
    
    // Clear existing badges except "All Collections"
    const allCollectionsBadge = container.querySelector('[data-collection="all"]');
    container.innerHTML = '';
    container.appendChild(allCollectionsBadge);
    
    // Add event listener to the "All Collections" badge
    allCollectionsBadge.addEventListener('click', handleCollectionDataBadgeClick);
    
    // Add collection badge options
    collections.forEach(collection => {
      const badge = document.createElement('div');
      badge.className = 'collection-badge';
      badge.setAttribute('data-collection', collection);
      badge.textContent = collection;
      badge.addEventListener('click', handleCollectionDataBadgeClick);
      container.appendChild(badge);
    });
    
    // Restore active selection or default to "all"
    const targetBadge = container.querySelector(`[data-collection="${currentValue}"]`) || 
                       container.querySelector('[data-collection="all"]');
    targetBadge.classList.add('active');
    
  } catch (error) {
    console.error('Error loading collections:', error);
    document.getElementById('collectionDataFilterStatus').textContent = 'Error loading collections';
  }
}

// Handle library badge click for Library Data section
async function handleLibraryDataBadgeClick(event) {
  const clickedBadge = event.target;
  const selectedLibrary = clickedBadge.getAttribute('data-library');
  const filterStatus = document.getElementById('libraryDataFilterStatus');
  const isCtrlClick = event.ctrlKey || event.metaKey;
  
  if (!isCtrlClick) {
    // Normal click - single selection
    document.querySelectorAll('.library-data-badges-container .library-badge').forEach(badge => {
      badge.classList.remove('active');
    });
    clickedBadge.classList.add('active');
    currentLibraryDataSort.libraries = [selectedLibrary];
  } else {
    // Ctrl+click - multi-selection
    if (selectedLibrary === 'all') {
      document.querySelectorAll('.library-data-badges-container .library-badge').forEach(badge => {
        badge.classList.remove('active');
      });
      clickedBadge.classList.add('active');
      currentLibraryDataSort.libraries = ['all'];
    } else {
      const isCurrentlyActive = clickedBadge.classList.contains('active');
      
      if (isCurrentlyActive) {
        clickedBadge.classList.remove('active');
        currentLibraryDataSort.libraries = currentLibraryDataSort.libraries.filter(lib => lib !== selectedLibrary);
        
        if (currentLibraryDataSort.libraries.length === 0 || currentLibraryDataSort.libraries.includes('all')) {
          document.querySelector('.library-data-badges-container [data-library="all"]').classList.add('active');
          currentLibraryDataSort.libraries = ['all'];
        }
      } else {
        clickedBadge.classList.add('active');
        
        if (currentLibraryDataSort.libraries.includes('all')) {
          document.querySelector('.library-data-badges-container [data-library="all"]').classList.remove('active');
          currentLibraryDataSort.libraries = [];
        }
        
        currentLibraryDataSort.libraries.push(selectedLibrary);
      }
    }
  }
  
  filterStatus.textContent = 'Loading...';
  await loadLibraryDataWithFilters();
  filterStatus.textContent = '';
  
  // Sync to shared state
  syncSharedFilterState();
}

// Handle collection badge click for Library Data section
async function handleCollectionDataBadgeClick(event) {
  const clickedBadge = event.target;
  const selectedCollection = clickedBadge.getAttribute('data-collection');
  const filterStatus = document.getElementById('collectionDataFilterStatus');
  const isCtrlClick = event.ctrlKey || event.metaKey;
  
  if (!isCtrlClick) {
    // Normal click - single selection
    document.querySelectorAll('.collection-data-badges-container .collection-badge').forEach(badge => {
      badge.classList.remove('active');
    });
    clickedBadge.classList.add('active');
    currentLibraryDataSort.collections = [selectedCollection];
  } else {
    // Ctrl+click - multi-selection
    if (selectedCollection === 'all') {
      document.querySelectorAll('.collection-data-badges-container .collection-badge').forEach(badge => {
        badge.classList.remove('active');
      });
      clickedBadge.classList.add('active');
      currentLibraryDataSort.collections = ['all'];
    } else {
      const isCurrentlyActive = clickedBadge.classList.contains('active');
      
      if (isCurrentlyActive) {
        clickedBadge.classList.remove('active');
        currentLibraryDataSort.collections = currentLibraryDataSort.collections.filter(col => col !== selectedCollection);
        
        if (currentLibraryDataSort.collections.length === 0 || currentLibraryDataSort.collections.includes('all')) {
          document.querySelector('.collection-data-badges-container [data-collection="all"]').classList.add('active');
          currentLibraryDataSort.collections = ['all'];
        }
      } else {
        clickedBadge.classList.add('active');
        
        if (currentLibraryDataSort.collections.includes('all')) {
          document.querySelector('.collection-data-badges-container [data-collection="all"]').classList.remove('active');
          currentLibraryDataSort.collections = [];
        }
        
        currentLibraryDataSort.collections.push(selectedCollection);
      }
    }
  }
  
  filterStatus.textContent = 'Loading...';
  await loadLibraryDataWithFilters();
  filterStatus.textContent = '';
  
  // Sync to shared state
  syncSharedFilterState();
}

// Sync shared filter state from Library Data sort
function syncSharedFilterState() {
  sharedFilterState.libraries = [...currentLibraryDataSort.libraries];
  sharedFilterState.collections = [...currentLibraryDataSort.collections];
}

// Load library badges for Author Details section
async function loadAuthorLibraryBadges(authorName) {
  try {
    const url = `/libraryData/libraries${authorName ? `?author=${encodeURIComponent(authorName)}` : ''}`;
    const response = await fetch(url);
    const libraries = await response.json();
    
    const container = document.querySelector('.author-library-badges-container');
    if (!container) return;
    
    const currentActive = container.querySelector('.library-badge.active');
    const currentValue = currentActive ? currentActive.getAttribute('data-library') : 'all';
    
    // Clear existing badges except "All Libraries"
    const allLibrariesBadge = container.querySelector('[data-library="all"]');
    container.innerHTML = '';
    container.appendChild(allLibrariesBadge);
    
    // Add event listener to the "All Libraries" badge
    allLibrariesBadge.addEventListener('click', handleAuthorLibraryBadgeClick);
    
    // Add library badge options
    libraries.forEach(library => {
      const badge = document.createElement('div');
      badge.className = 'library-badge';
      badge.setAttribute('data-library', library);
      badge.textContent = library;
      badge.addEventListener('click', handleAuthorLibraryBadgeClick);
      container.appendChild(badge);
    });
    
    // Restore active selection or default to "all"
    const targetBadge = container.querySelector(`[data-library="${currentValue}"]`) || 
                       container.querySelector('[data-library="all"]');
    targetBadge.classList.add('active');
    
  } catch (error) {
    console.error('Error loading libraries for author details:', error);
  }
}

// Load collection badges for Author Details section
async function loadAuthorCollectionBadges(authorName) {
  try {
    const url = `/libraryData/collections${authorName ? `?author=${encodeURIComponent(authorName)}` : ''}`;
    const response = await fetch(url);
    const collections = await response.json();
    
    const container = document.querySelector('.author-collection-badges-container');
    if (!container) return;
    
    const currentActive = container.querySelector('.collection-badge.active');
    const currentValue = currentActive ? currentActive.getAttribute('data-collection') : 'all';
    
    // Clear existing badges except "All Collections"
    const allCollectionsBadge = container.querySelector('[data-collection="all"]');
    container.innerHTML = '';
    container.appendChild(allCollectionsBadge);
    
    // Add event listener to the "All Collections" badge
    allCollectionsBadge.addEventListener('click', handleAuthorCollectionBadgeClick);
    
    // Add collection badge options
    collections.forEach(collection => {
      const badge = document.createElement('div');
      badge.className = 'collection-badge';
      badge.setAttribute('data-collection', collection);
      badge.textContent = collection;
      badge.addEventListener('click', handleAuthorCollectionBadgeClick);
      container.appendChild(badge);
    });
    
    // Restore active selection or default to "all"
    const targetBadge = container.querySelector(`[data-collection="${currentValue}"]`) || 
                       container.querySelector('[data-collection="all"]');
    targetBadge.classList.add('active');
    
  } catch (error) {
    console.error('Error loading collections for author details:', error);
  }
}

// Handle library badge click for Author Details section
function handleAuthorLibraryBadgeClick(event) {
  const clickedBadge = event.target;
  const selectedLibrary = clickedBadge.getAttribute('data-library');
  const filterStatus = document.getElementById('authorLibraryFilterStatus');
  const isCtrlClick = event.ctrlKey || event.metaKey;
  
  if (!isCtrlClick) {
    // Normal click - single selection
    document.querySelectorAll('.author-library-badges-container .library-badge').forEach(badge => {
      badge.classList.remove('active');
    });
    clickedBadge.classList.add('active');
    currentAuthorFilters.libraries = [selectedLibrary];
  } else {
    // Ctrl+click - multi-selection
    if (selectedLibrary === 'all') {
      document.querySelectorAll('.author-library-badges-container .library-badge').forEach(badge => {
        badge.classList.remove('active');
      });
      clickedBadge.classList.add('active');
      currentAuthorFilters.libraries = ['all'];
    } else {
      const isCurrentlyActive = clickedBadge.classList.contains('active');
      
      if (isCurrentlyActive) {
        clickedBadge.classList.remove('active');
        currentAuthorFilters.libraries = currentAuthorFilters.libraries.filter(lib => lib !== selectedLibrary);
        
        if (currentAuthorFilters.libraries.length === 0 || currentAuthorFilters.libraries.includes('all')) {
          document.querySelector('.author-library-badges-container [data-library="all"]').classList.add('active');
          currentAuthorFilters.libraries = ['all'];
        }
      } else {
        clickedBadge.classList.add('active');
        
        if (currentAuthorFilters.libraries.includes('all')) {
          document.querySelector('.author-library-badges-container [data-library="all"]').classList.remove('active');
          currentAuthorFilters.libraries = [];
        }
        
        currentAuthorFilters.libraries.push(selectedLibrary);
      }
    }
  }
  
  // Filter and re-display without network query
  filterStatus.textContent = '';
  applyAuthorDetailsClientFilters();
}

// Handle collection badge click for Author Details section
function handleAuthorCollectionBadgeClick(event) {
  const clickedBadge = event.target;
  const selectedCollection = clickedBadge.getAttribute('data-collection');
  const filterStatus = document.getElementById('authorCollectionFilterStatus');
  const isCtrlClick = event.ctrlKey || event.metaKey;
  
  if (!isCtrlClick) {
    // Normal click - single selection
    document.querySelectorAll('.author-collection-badges-container .collection-badge').forEach(badge => {
      badge.classList.remove('active');
    });
    clickedBadge.classList.add('active');
    currentAuthorFilters.collections = [selectedCollection];
  } else {
    // Ctrl+click - multi-selection
    if (selectedCollection === 'all') {
      document.querySelectorAll('.author-collection-badges-container .collection-badge').forEach(badge => {
        badge.classList.remove('active');
      });
      clickedBadge.classList.add('active');
      currentAuthorFilters.collections = ['all'];
    } else {
      const isCurrentlyActive = clickedBadge.classList.contains('active');
      
      if (isCurrentlyActive) {
        clickedBadge.classList.remove('active');
        currentAuthorFilters.collections = currentAuthorFilters.collections.filter(col => col !== selectedCollection);
        
        if (currentAuthorFilters.collections.length === 0 || currentAuthorFilters.collections.includes('all')) {
          document.querySelector('.author-collection-badges-container [data-collection="all"]').classList.add('active');
          currentAuthorFilters.collections = ['all'];
        }
      } else {
        clickedBadge.classList.add('active');
        
        if (currentAuthorFilters.collections.includes('all')) {
          document.querySelector('.author-collection-badges-container [data-collection="all"]').classList.remove('active');
          currentAuthorFilters.collections = [];
        }
        
        currentAuthorFilters.collections.push(selectedCollection);
      }
    }
  }
  
  // Filter and re-display without network query
  filterStatus.textContent = '';
  applyAuthorDetailsClientFilters();
}

// Load title badges for Author Details section
function loadAuthorTitleBadges(titles) {
  try {
    const container = document.querySelector('.author-title-badges-container');
    if (!container) return;
    
    const currentActive = container.querySelector('.title-badge.active');
    const currentValue = currentActive ? currentActive.getAttribute('data-title') : 'all';
    
    // Clear existing badges except "All Titles"
    const allTitlesBadge = container.querySelector('[data-title="all"]');
    container.innerHTML = '';
    container.appendChild(allTitlesBadge);
    
    // Add event listener to the "All Titles" badge
    allTitlesBadge.addEventListener('click', handleAuthorTitleBadgeClick);
    
    // Add title badge options
    if (Array.isArray(titles)) {
      titles.forEach(titleData => {
        const titleName = titleData.catalog_title || titleData;
        if (titleName) {
          const badge = document.createElement('div');
          badge.className = 'title-badge';
          badge.setAttribute('data-title', titleName);
          badge.textContent = titleName;
          badge.title = titleName; // Full title on hover
          badge.addEventListener('click', handleAuthorTitleBadgeClick);
          container.appendChild(badge);
        }
      });
    }
    
    // Restore active selection or default to "all"
    const targetBadge = container.querySelector(`[data-title="${currentValue}"]`) || 
                       container.querySelector('[data-title="all"]');
    targetBadge.classList.add('active');
    
  } catch (error) {
    console.error('Error loading titles for author details:', error);
  }
}

// Handle title badge click for Author Details section
function handleAuthorTitleBadgeClick(event) {
  const clickedBadge = event.target;
  const selectedTitle = clickedBadge.getAttribute('data-title');
  const filterStatus = document.getElementById('authorTitleFilterStatus');
  const isCtrlClick = event.ctrlKey || event.metaKey;
  
  if (!isCtrlClick) {
    // Normal click - single selection
    document.querySelectorAll('.author-title-badges-container .title-badge').forEach(badge => {
      badge.classList.remove('active');
    });
    clickedBadge.classList.add('active');
    currentAuthorFilters.titles = [selectedTitle];
  } else {
    // Ctrl+click - multi-selection
    if (selectedTitle === 'all') {
      document.querySelectorAll('.author-title-badges-container .title-badge').forEach(badge => {
        badge.classList.remove('active');
      });
      clickedBadge.classList.add('active');
      currentAuthorFilters.titles = ['all'];
    } else {
      const isCurrentlyActive = clickedBadge.classList.contains('active');
      
      if (isCurrentlyActive) {
        clickedBadge.classList.remove('active');
        currentAuthorFilters.titles = currentAuthorFilters.titles.filter(title => title !== selectedTitle);
        
        if (currentAuthorFilters.titles.length === 0 || currentAuthorFilters.titles.includes('all')) {
          document.querySelector('.author-title-badges-container [data-title="all"]').classList.add('active');
          currentAuthorFilters.titles = ['all'];
        }
      } else {
        clickedBadge.classList.add('active');
        
        if (currentAuthorFilters.titles.includes('all')) {
          document.querySelector('.author-title-badges-container [data-title="all"]').classList.remove('active');
          currentAuthorFilters.titles = [];
        }
        
        currentAuthorFilters.titles.push(selectedTitle);
      }
    }
  }
  
  // Filter and re-display without network query
  filterStatus.textContent = '';
  applyAuthorDetailsClientFilters();
}

// Load library badges for Title Details section
async function loadTitleLibraryBadges(titleName) {
  try {
    const url = `/libraryData/libraries`;
    const response = await fetch(url);
    const libraries = await response.json();
    
    // Filter libraries to only those present in current title data
    const librariesInTitle = new Set(
      currentTitleFullData.items.map(item => item.item_library_code).filter(Boolean)
    );
    const filteredLibraries = libraries.filter(lib => librariesInTitle.has(lib));
    
    const container = document.querySelector('.title-library-badges-container');
    if (!container) return;
    
    const currentActive = container.querySelector('.library-badge.active');
    const currentValue = currentActive ? currentActive.getAttribute('data-library') : 'all';
    
    // Clear existing badges except "All Libraries"
    const allLibrariesBadge = container.querySelector('[data-library="all"]');
    container.innerHTML = '';
    container.appendChild(allLibrariesBadge);
    
    // Add event listener to the "All Libraries" badge
    allLibrariesBadge.addEventListener('click', handleTitleLibraryBadgeClick);
    
    // Add library badge options
    filteredLibraries.forEach(library => {
      const badge = document.createElement('div');
      badge.className = 'library-badge';
      badge.setAttribute('data-library', library);
      badge.textContent = library;
      badge.addEventListener('click', handleTitleLibraryBadgeClick);
      container.appendChild(badge);
    });
    
    // Restore active selection or default to "all"
    const targetBadge = container.querySelector(`[data-library="${currentValue}"]`) || 
                       container.querySelector('[data-library="all"]');
    targetBadge.classList.add('active');
    
  } catch (error) {
    console.error('Error loading libraries for title details:', error);
  }
}


// Handle library badge click for Title Details section
function handleTitleLibraryBadgeClick(event) {
  const clickedBadge = event.target;
  const selectedLibrary = clickedBadge.getAttribute('data-library');
  const isCtrlClick = event.ctrlKey || event.metaKey;
  
  if (!isCtrlClick) {
    // Normal click - single selection
    document.querySelectorAll('.title-library-badges-container .library-badge').forEach(badge => {
      badge.classList.remove('active');
    });
    clickedBadge.classList.add('active');
    currentTitleFilters.libraries = [selectedLibrary];
  } else {
    // Ctrl+click - multi-selection
    if (selectedLibrary === 'all') {
      document.querySelectorAll('.title-library-badges-container .library-badge').forEach(badge => {
        badge.classList.remove('active');
      });
      clickedBadge.classList.add('active');
      currentTitleFilters.libraries = ['all'];
    } else {
      const isCurrentlyActive = clickedBadge.classList.contains('active');
      
      if (isCurrentlyActive) {
        clickedBadge.classList.remove('active');
        currentTitleFilters.libraries = currentTitleFilters.libraries.filter(lib => lib !== selectedLibrary);
        
        if (currentTitleFilters.libraries.length === 0 || currentTitleFilters.libraries.includes('all')) {
          document.querySelector('.title-library-badges-container [data-library="all"]').classList.add('active');
          currentTitleFilters.libraries = ['all'];
        }
      } else {
        clickedBadge.classList.add('active');
        
        if (currentTitleFilters.libraries.includes('all')) {
          document.querySelector('.title-library-badges-container [data-library="all"]').classList.remove('active');
          currentTitleFilters.libraries = [];
        }
        
        currentTitleFilters.libraries.push(selectedLibrary);
      }
    }
  }
  
  // Filter and re-display without network query
  applyTitleDetailsClientFilters();
}


// Apply all client-side filters and redisplay for Title Details
function applyTitleDetailsClientFilters() {
  let filteredItems = [...currentTitleFullData.items];
  
  // Apply library filter client-side
  if (!currentTitleFilters.libraries.includes('all') && currentTitleFilters.libraries.length > 0) {
    filteredItems = filteredItems.filter(item => 
      currentTitleFilters.libraries.includes(item.item_library_code)
    );
  }
  
  // Display filtered data
  displayTitleDetailsFiltered(filteredItems);
}

// Sync filters to ISBN section from shared state
function syncFiltersToIsbn() {
  currentIsbnSort.libraries = [...sharedFilterState.libraries];
  currentIsbnSort.collections = [...sharedFilterState.collections];
  updateIsbnBadgeUI();
}

// Sync filters to Barcode Search section from shared state
function syncFiltersToBarcodeSearch() {
  currentBarcodeSearchSort.libraries = [...sharedFilterState.libraries];
  currentBarcodeSearchSort.collections = [...sharedFilterState.collections];
  updateBarcodeSearchBadgeUI();
}

// Update ISBN badge UI based on current filter state
function updateIsbnBadgeUI() {
  // Update library badges
  document.querySelectorAll('.isbn-library-badges-container .library-badge').forEach(badge => {
    const library = badge.getAttribute('data-library');
    if (currentIsbnSort.libraries.includes(library)) {
      badge.classList.add('active');
    } else {
      badge.classList.remove('active');
    }
  });
  
  // Update collection badges
  document.querySelectorAll('.isbn-collection-badges-container .collection-badge').forEach(badge => {
    const collection = badge.getAttribute('data-collection');
    if (currentIsbnSort.collections.includes(collection)) {
      badge.classList.add('active');
    } else {
      badge.classList.remove('active');
    }
  });
}

// Update Barcode Search badge UI based on current filter state
function updateBarcodeSearchBadgeUI() {
  // Update library badges
  document.querySelectorAll('.barcode-search-library-badges-container .library-badge').forEach(badge => {
    const library = badge.getAttribute('data-library');
    if (currentBarcodeSearchSort.libraries.includes(library)) {
      badge.classList.add('active');
    } else {
      badge.classList.remove('active');
    }
  });
  
  // Update collection badges
  document.querySelectorAll('.barcode-search-collection-badges-container .collection-badge').forEach(badge => {
    const collection = badge.getAttribute('data-collection');
    if (currentBarcodeSearchSort.collections.includes(collection)) {
      badge.classList.add('active');
    } else {
      badge.classList.remove('active');
    }
  });
}

// Parse date in dd/mm/yyyy format to ISO format (yyyy-mm-dd)
function parseDateDDMMYYYY(dateValue) {
  if (!dateValue) return '';
  
  // Convert to string and trim
  const dateStr = String(dateValue).trim();
  
  // Handle dd/mm/yyyy format
  const parts = dateStr.split('/');
  if (parts.length === 3) {
    const day = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10);
    const year = parseInt(parts[2], 10);
    
    // Validate with stricter bounds checking (month 1-12, not 0-11)
    if (!isNaN(day) && !isNaN(month) && !isNaN(year) && 
        day >= 1 && day <= 31 && 
        month >= 1 && month <= 12 && 
        year >= 1900 && year <= 2100) {
      // Create date with 0-indexed month
      const d = new Date(year, month - 1, day);
      // Verify the date is valid (e.g., not 31st of February)
      if (d.getFullYear() === year && d.getMonth() === (month - 1) && d.getDate() === day) {
        const isoDate = d.toISOString().split('T')[0];
        console.log(`CSV Date conversion: ${dateValue} → ${isoDate} (day=${day}, month=${month}, year=${year})`);
        return isoDate;
      }
    }
  }
  
  console.warn(`CSV Date conversion failed for: ${dateValue}`);
  return ''; // Return empty string if parsing fails
}

function excelDateToISO(dateValue) {
  if (typeof dateValue === 'number') {
    // Excel's epoch starts at 1899-12-30
    const date = new Date(Date.UTC(1899, 11, 30) + dateValue * 86400000);
    const isoDate = date.toISOString().split('T')[0];
    console.log(`Date conversion (Excel number): ${dateValue} → ${isoDate}`);
    return isoDate;
  }
  if (typeof dateValue === 'string') {
    const dateStr = dateValue.trim();
    
    // First check if it's already in ISO format (yyyy-mm-dd)
    const isoRegex = /^(\d{4})-(\d{2})-(\d{2})$/;
    if (isoRegex.test(dateStr)) {
      console.log(`Date already in ISO format: ${dateStr}`);
      return dateStr;
    }
    
    // Handle dd/mm/yyyy format explicitly (common in Excel exports)
    const parts = dateStr.split('/');
    if (parts.length === 3) {
      const day = parseInt(parts[0], 10);
      const month = parseInt(parts[1], 10);
      const year = parseInt(parts[2], 10);
      
      // Validate with stricter bounds checking (month 1-12, not 0-11)
      if (!isNaN(day) && !isNaN(month) && !isNaN(year) && 
          day >= 1 && day <= 31 && 
          month >= 1 && month <= 12 && 
          year >= 1900 && year <= 2100) {
        // Create date with 0-indexed month
        const d = new Date(year, month - 1, day);
        // Verify the date is valid (e.g., not 31st of February)
        if (d.getFullYear() === year && d.getMonth() === (month - 1) && d.getDate() === day) {
          const isoDate = d.toISOString().split('T')[0];
          console.log(`Date conversion (dd/mm/yyyy): ${dateValue} → ${isoDate} (day=${day}, month=${month}, year=${year})`);
          return isoDate;
        }
      }
    }
  }
  console.warn(`Date conversion failed for: ${dateValue}`);
  return '';
}



// Set up click handlers for sortable library table headers
function setupLibraryTableSorting() {
  const sortableHeaders = [
    { element: document.querySelector('#resultsTable th:nth-child(14)'), sortBy: 'item_created_date' },
    { element: document.querySelector('#resultsTable th:nth-child(15)'), sortBy: 'item_last_activity_date' },
    { element: document.querySelector('#resultsTable th:nth-child(16)'), sortBy: 'item_legacy_total_charges' },
    { element: document.querySelector('#resultsTable th:nth-child(17)'), sortBy: 'item_price' },
    { element: document.querySelector('#resultsTable th:nth-child(18)'), sortBy: 'time_frame' },
    { element: document.querySelector('#resultsTable th:nth-child(19)'), sortBy: 'average_annual_turnover' }
  ];
  
  sortableHeaders.forEach(({ element, sortBy }) => {
    if (element) {
      element.setAttribute('data-sort', sortBy);
      element.style.cursor = 'pointer';
      element.style.userSelect = 'none';
      element.addEventListener('click', () => handleLibraryTableHeaderClick(sortBy));
      element.classList.add('sortable-header');
    }
  });
  
  updateLibrarySortIndicators();
}

// Handle library table header click for sorting
function handleLibraryTableHeaderClick(sortBy) {
  if (currentLibraryDataSort.sortBy === sortBy) {
    currentLibraryDataSort.sortOrder = currentLibraryDataSort.sortOrder === 'DESC' ? 'ASC' : 'DESC';
  } else {
    currentLibraryDataSort.sortBy = sortBy;
    currentLibraryDataSort.sortOrder = 'DESC';
  }
  
  loadLibraryDataWithFilters();
}

// Update sort indicators in library table headers
function updateLibrarySortIndicators() {
  document.querySelectorAll('#resultsTable .sort-indicator').forEach(indicator => {
    indicator.remove();
  });
  
  const headerCell = document.querySelector(`#resultsTable [data-sort="${currentLibraryDataSort.sortBy}"]`);
  if (headerCell) {
    const indicator = document.createElement('span');
    indicator.className = 'sort-indicator';
    indicator.textContent = currentLibraryDataSort.sortOrder === 'DESC' ? ' ↓' : ' ↑';
    headerCell.appendChild(indicator);
  }
}

// Get display text for library sort
function getLibrarySortDisplayText() {
  const sortDisplayNames = {
    item_created_date: 'created date',
    item_last_activity_date: 'last activity date',
    item_legacy_total_charges: 'total charges',
    item_price: 'price',
    time_frame: 'time frame',
    average_annual_turnover: 'average annual turnover'
  };
  
  const fieldText = sortDisplayNames[currentLibraryDataSort.sortBy] || 'last activity date';
  const orderText = currentLibraryDataSort.sortOrder === 'ASC' ? 'ascending' : 'descending';
  return `${fieldText} (${orderText})`;
}

// Display library book data in the table - updated for PostgreSQL lowercase property names
function displayLibraryData(data) {
  const resultsBody = document.getElementById('resultsBody');
  const resultsInfo = document.getElementById('resultsInfo');
  
  // Clear existing content
  resultsBody.innerHTML = '';
  
  if (Array.isArray(data) && data.length > 0) {
    // Build filter description
    let filterDesc = '';
    if (!currentLibraryDataSort.libraries.includes('all')) {
      filterDesc += ` filtered by libraries: ${currentLibraryDataSort.libraries.join(', ')}`;
    }
    if (!currentLibraryDataSort.collections.includes('all')) {
      filterDesc += ` filtered by collections: ${currentLibraryDataSort.collections.join(', ')}`;
    }
    if (currentLibraryDataSort.excludeNeverBorrowed) {
      filterDesc += ' (excluding never-borrowed items)';
    }
    
    const sortDesc = getLibrarySortDisplayText();
    resultsInfo.textContent = `Showing ${data.length} records sorted by ${sortDesc} (min 1 year of data)${filterDesc} of ${document.getElementById('libraryTotalCount').textContent} total records`;
    
    // Add rows to the table
    data.forEach(book => {
      const row = resultsBody.insertRow();
      
      // Format functions
      const formatDate = date => {
        if (!date) return 'N/A';
        const d = new Date(date);
        const day = String(d.getDate()).padStart(2, '0');
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const year = d.getFullYear();
        return `${day}/${month}/${year}`;
      };

      const formatCost = cost => {
        if (!cost || cost === 0) return '$0.00';
        return `$${parseFloat(cost).toFixed(2)}`;
      };

      const formatTimeFrame = days => {
        if (!days && days !== 0) return 'N/A';
        if (days === 0) return 'Today';
        if (days === 1) return '1 day';
        return `${days} days`;
      };

      const formatTurnover = turnover => {
        if (!turnover || turnover === 0) return '0 charges/year';
        return `${parseFloat(turnover).toFixed(1)} charges/year`;
      };

      const formatCharges = charges => {
        if (!charges && charges !== 0) return '0';
        return charges.toString();
      };

      const formatQuantity = quantity => {
        if (quantity === null || quantity === undefined || quantity === '') return '0';
        return quantity.toString();
      };
      
      const formatStatus = status => {
        // Add status-based styling
        const statusClass = status === 'AVAILABLE' ? 'status-available' : 
                           status === 'ON-LOAN' ? 'status-on-loan' : 
                           status === 'MISSING' ? 'status-missing' : 
                           status === 'LOST-ASSUM' ? 'status-lost' : '';
        return `<span class="status-badge ${statusClass}">${status || 'N/A'}</span>`;
      };
      
      // Add cells with all 19 columns - matching the table header order
      row.insertCell().textContent = book.item_library_code || 'N/A';

      // Make item_barcode clickable — opens barcode details
      const barcodeCell = row.insertCell();
      if (book.item_barcode) {
        const detailsUrl = `/item-details.html?barcode=${encodeURIComponent(book.item_barcode)}`;
        const barcodeLink = document.createElement('a');
        barcodeLink.href = detailsUrl;
        barcodeLink.className = 'book-title-link';
        barcodeLink.textContent = book.item_barcode;
        barcodeLink.style.fontFamily = 'monospace';
        barcodeCell.appendChild(barcodeLink);
      } else {
        barcodeCell.textContent = 'N/A';
      }
      row.insertCell().textContent = book.item_call_number || 'N/A';
      row.insertCell().textContent = book.item_collection || 'N/A';
      row.insertCell().textContent = book.item_type || 'N/A';
      
      // Status cell with special formatting
      const statusCell = row.insertCell();
      statusCell.innerHTML = formatStatus(book.item_status);
      
      // Make catalog_author clickable
      const authorCell = row.insertCell();
      if (book.catalog_author) {
        const authorLink = document.createElement('a');
        authorLink.href = '#';
        authorLink.className = 'book-author-link';
        authorLink.textContent = book.catalog_author;
        authorLink.onclick = (e) => {
          e.preventDefault();
          loadAuthorDetails(book.catalog_author);
        };
        authorCell.appendChild(authorLink);
      } else {
        authorCell.textContent = 'N/A';
      }
      
      // Make catalog_title clickable
      const titleCell = row.insertCell();
      const titleLink = document.createElement('a');
      if (book.item_barcode) {
        titleLink.href = `/item-details.html?barcode=${encodeURIComponent(book.item_barcode)}`;
      } else {
        titleLink.href = '#';
      }
      titleLink.className = 'book-title-link';
      titleLink.textContent = book.catalog_title || 'N/A';
      if (book.item_barcode) {
        titleLink.onclick = null;
      } else {
        titleLink.onclick = (e) => e.preventDefault();
      }
      titleCell.appendChild(titleLink);
      
      row.insertCell().textContent = book.item_category1 || 'N/A';
      row.insertCell().textContent = book.item_category2 || 'N/A';
      row.insertCell().textContent = book.item_category3 || 'N/A';
      row.insertCell().textContent = book.item_category4 || 'N/A';
      row.insertCell().textContent = book.item_category5 || 'N/A';
      row.insertCell().textContent = formatDate(book.item_created_date);
      row.insertCell().textContent = formatDate(book.item_last_activity_date);
      row.insertCell().textContent = formatCharges(book.item_legacy_total_charges);
      row.insertCell().textContent = formatCost(book.item_price);
      row.insertCell().textContent = formatTimeFrame(book.time_frame);
      row.insertCell().textContent = formatTurnover(book.average_annual_turnover);

      // BISAC cell
      const bisacCell = row.insertCell();
      if (book.bisac) {
        bisacCell.textContent = book.bisac;
        bisacCell.title = book.bisac;
        bisacCell.style.fontSize = '0.8rem';
      } else {
        const btn = document.createElement('button');
        btn.textContent = 'Get BISAC';
        btn.className = 'action-btn';
        btn.style.cssText = 'padding:0.2rem 0.5rem;font-size:0.75rem;margin:0;white-space:nowrap;';
        btn.onclick = () => getBisacForRow(book.item_barcode, bisacCell, btn);
        bisacCell.appendChild(btn);
      }

      // Geography cell
      const geoCell = row.insertCell();
      geoCell.textContent = book.geography || '';
      geoCell.style.fontSize = '0.8rem';

      // Library quantity cell
      row.insertCell().textContent = formatQuantity(book.library_quantity);
    });
  } else {
    resultsInfo.textContent = 'No library data available with at least 1 year of tracking data.';
  }
}

/**
 * Fetch and save BISAC classification for a single table row.
 * Updates the cell in-place on success.
 */
async function getBisacForRow(barcode, cell, btn) {
  btn.textContent = '...';
  btn.disabled = true;

  try {
    // 1. Look up classification
    const lookupRes = await fetch(`/api/bisac?barcode=${encodeURIComponent(barcode)}`);
    const lookupData = await lookupRes.json();

    if (!lookupRes.ok || !lookupData.bisac) {
      btn.textContent = 'Not found';
      btn.style.backgroundColor = 'var(--text-tertiary)';
      btn.title = lookupData.error || 'No BISAC classification available';
      btn.disabled = false;
      return;
    }

    // 2. Save to database
    const saveRes = await fetch(
      `/api/bisac?barcode=${encodeURIComponent(barcode)}&bisac=${encodeURIComponent(lookupData.bisac)}`,
      { method: 'PATCH' }
    );

    if (!saveRes.ok) {
      const saveData = await saveRes.json();
      btn.textContent = 'Save failed';
      btn.style.backgroundColor = 'var(--error-color, #ef4444)';
      btn.title = saveData.error || 'Failed to save';
      btn.disabled = false;
      return;
    }

    // 3. Update the cell to show the saved value
    cell.innerHTML = '';
    cell.textContent = lookupData.bisac;
    cell.title = `Matched on: ${lookupData.matched_on || 'N/A'}`;
    cell.style.fontSize = '0.8rem';

  } catch (err) {
    console.error('[BISAC] getBisacForRow error:', err);
    btn.textContent = 'Error';
    btn.style.backgroundColor = 'var(--error-color, #ef4444)';
    btn.title = err.message;
    btn.disabled = false;
  }
}

/**
 * Shared state for the running BISAC calculation job.
 */
let bisacJobId = null;
let bisacPollTimer = null;

/**
 * Format elapsed milliseconds as "Xm Ys" or "Xs".
 */
function formatElapsed(ms) {
  const secs = Math.round(ms / 1000);
  if (secs < 60) return `${secs}s`;
  return `${Math.floor(secs / 60)}m ${secs % 60}s`;
}

/**
 * Stop polling and clean up state.
 */
function stopBisacPolling() {
  if (bisacPollTimer) {
    clearTimeout(bisacPollTimer);
    bisacPollTimer = null;
  }
  bisacJobId = null;
}

/**
 * Re-enable both BISAC buttons and hide the progress bar.
 */
function resetBisacButtons() {
  const calcBtn  = document.getElementById('calculateBisacsBtn');
  const forceBtn = document.getElementById('forceCalculateBisacsBtn');
  const cancelBtn = document.getElementById('cancelBisacBtn');
  const progressContainer = document.getElementById('bisacCalcProgressContainer');
  if (calcBtn)  { calcBtn.disabled = false;  calcBtn.textContent  = 'Calculate all BISACs'; }
  if (forceBtn) { forceBtn.disabled = false; forceBtn.textContent = 'Recalculate all BISACs'; }
  if (cancelBtn) { cancelBtn.disabled = false; cancelBtn.textContent = 'Cancel'; }
  if (progressContainer) progressContainer.style.display = 'none';
}

/**
 * Poll for job status and update the UI.
 * @param {string} jobId
 * @param {number} pollCount — safety limit
 */
async function pollBisacJob(jobId, pollCount, onComplete) {
  if (pollCount > 300) {
    // 300 × 2s = 10 minutes — give up
    document.getElementById('bisacCalcResult').innerHTML =
      `<p style="color: var(--error-color, #ef4444)">Timed out waiting for result after 10 minutes. The job may still be running on the server — check server logs.</p>`;
    resetBisacButtons();
    stopBisacPolling();
    return;
  }

  try {
    const text = await fetch(`/api/bisac/calculate-all/status?jobId=${encodeURIComponent(jobId)}`).then(r => r.text());
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      // Non-JSON response — server error page
      document.getElementById('bisacCalcResult').innerHTML =
        `<p style="color: var(--error-color, #ef4444)">Warning: unexpected server response while polling: ${text.slice(0, 200)}</p>`;
      resetBisacButtons();
      stopBisacPolling();
      return;
    }

    const fill    = document.getElementById('bisacCalcProgressFill');
    const text_el = document.getElementById('bisacCalcProgressText');
    const result  = document.getElementById('bisacCalcResult');

    if (data.status === 'running') {
      const pct = data.totalChunks > 0 ? Math.round((data.currentChunk / data.totalChunks) * 100) : 0;
      if (fill)    fill.style.width = `${pct}%`;
      if (text_el) text_el.textContent = `${pct}%`;
      result.innerHTML =
        `<p style="color: var(--text-secondary)">` +
        `Chunk <strong>${data.currentChunk}</strong> of <strong>${data.totalChunks}</strong> — ` +
        `<strong>${data.updated}</strong> classified, <strong>${data.skipped}</strong> skipped — ` +
        `${formatElapsed(data.elapsed_ms)} elapsed</p>`;
      bisacPollTimer = setTimeout(() => pollBisacJob(jobId, pollCount + 1, onComplete), 2000);
      return;
    }

    // Job finished — show final result
    stopBisacPolling();

    if (data.status === 'complete') {
      if (fill)    fill.style.width = '100%';
      if (text_el) text_el.textContent = '100%';
      result.innerHTML =
        `<p><strong>Done</strong> (${formatElapsed(data.elapsed_ms)})</p>` +
        `<p>${data.force ? 'Total items processed' : 'Unclassified items found'}: <strong>${data.total}</strong></p>` +
        `<p>Successfully classified: <strong>${data.updated}</strong>` +
        ` <span style="color:var(--text-secondary);font-size:0.85rem">(${data.keyword_classified} via keywords, ${data.fallback_classified} via category fallback)</span></p>` +
        `<p>Skipped (no data): <strong>${data.skipped}</strong></p>`;
      resetBisacButtons();
      if (typeof loadLibraryDataWithFilters === 'function') loadLibraryDataWithFilters();
      if (typeof onComplete === 'function') onComplete(data);

    } else if (data.status === 'cancelled') {
      if (fill)    fill.style.width = `${data.totalChunks > 0 ? Math.round((data.currentChunk / data.totalChunks) * 100) : 0}%`;
      result.innerHTML =
        `<p><strong>Cancelled</strong> — ${data.updated} classified before cancellation` +
        ` (${formatElapsed(data.elapsed_ms)} elapsed)</p>`;
      resetBisacButtons();
      if (typeof onComplete === 'function') onComplete(data);

    } else if (data.status === 'error') {
      result.innerHTML =
        `<p style="color: var(--error-color, #ef4444)"><strong>Error:</strong> ${data.error || data.message || 'Unknown error'}</p>`;
      resetBisacButtons();
      if (typeof onComplete === 'function') onComplete(data);

    } else {
      // Job not found (404) or unexpected state
      result.innerHTML =
        `<p style="color: var(--error-color, #ef4444)">${data.error || `Unexpected job status: ${data.status}`}</p>`;
      resetBisacButtons();
      if (typeof onComplete === 'function') onComplete(data);
    }

  } catch (err) {
    // Transient network error — retry on next tick
    console.warn(`[BISAC] poll error (count=${pollCount}):`, err.message);
    bisacPollTimer = setTimeout(() => pollBisacJob(jobId, pollCount + 1, onComplete), 2000);
  }
}

/**
 * Start a BISAC calculation job and begin polling for progress.
 * @param {boolean} force — true = overwrite existing classifications
 * @param {HTMLButtonElement|null} btn — the triggering button (disabled while running); null when called programmatically
 * @param {string} runningLabel — innerHTML to show on button while running
 * @param {Function} [onComplete] — optional callback invoked with the final job data object
 */
async function startAndPollBisacJob(force, btn, runningLabel, onComplete) {
  const statusPanel       = document.getElementById('bisacCalcStatusPanel');
  const resultDiv         = document.getElementById('bisacCalcResult');
  const progressContainer = document.getElementById('bisacCalcProgressContainer');
  const fill              = document.getElementById('bisacCalcProgressFill');
  const text_el           = document.getElementById('bisacCalcProgressText');
  const calcBtn           = document.getElementById('calculateBisacsBtn');
  const forceBtn          = document.getElementById('forceCalculateBisacsBtn');

  // Disable both buttons while a job runs
  calcBtn.disabled  = true;
  forceBtn.disabled = true;
  if (btn) btn.innerHTML = runningLabel;

  statusPanel.style.display = 'block';
  progressContainer.style.display = 'block';
  if (fill)    fill.style.width = '0%';
  if (text_el) text_el.textContent = '0%';
  resultDiv.innerHTML = `<p style="color: var(--text-secondary)">Starting…</p>`;

  let rawText;
  try {
    const url = force ? '/api/bisac/calculate-all?force=true' : '/api/bisac/calculate-all';
    rawText = await fetch(url, { method: 'POST' }).then(r => r.text());
  } catch (err) {
    resultDiv.innerHTML = `<p style="color: var(--error-color, #ef4444)">Network error starting job: ${err.message}</p>`;
    resetBisacButtons();
    return;
  }

  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    // Non-JSON response — likely an IIS/proxy error page
    resultDiv.innerHTML =
      `<p style="color: var(--error-color, #ef4444)">Unexpected server response: ${rawText.slice(0, 200)}</p>`;
    resetBisacButtons();
    return;
  }

  // Already-complete case (total === 0)
  if (data.status === 'complete') {
    progressContainer.style.display = 'none';
    resultDiv.innerHTML = `<p>${data.message}</p>`;
    resetBisacButtons();
    return;
  }

  // Conflict — another job already running
  if (data.error && data.jobId) {
    progressContainer.style.display = 'none';
    resultDiv.innerHTML =
      `<p style="color: var(--error-color, #ef4444)">${data.error}</p>` +
      `<p style="color: var(--text-secondary); font-size: 0.9rem">Re-attaching to existing job…</p>`;
    bisacJobId = data.jobId;
    bisacPollTimer = setTimeout(() => pollBisacJob(bisacJobId, 0, onComplete), 2000);
    return;
  }

  // General error from server
  if (!data.jobId) {
    progressContainer.style.display = 'none';
    resultDiv.innerHTML =
      `<p style="color: var(--error-color, #ef4444)">${data.error || 'Failed to start job'}: ${data.details || ''}</p>`;
    resetBisacButtons();
    return;
  }

  bisacJobId = data.jobId;
  resultDiv.innerHTML =
    `<p style="color: var(--text-secondary)">Processing <strong>${data.total}</strong> items in <strong>${data.totalChunks}</strong> chunks…</p>`;
  bisacPollTimer = setTimeout(() => pollBisacJob(bisacJobId, 0, onComplete), 2000);
}

/**
 * Handle Cancel button click — requests the server to stop after the current chunk.
 */
async function handleCancelBisac() {
  if (!bisacJobId) return;
  const cancelBtn = document.getElementById('cancelBisacBtn');
  cancelBtn.disabled = true;
  cancelBtn.textContent = 'Cancelling…';
  try {
    await fetch(`/api/bisac/calculate-all/cancel?jobId=${encodeURIComponent(bisacJobId)}`, { method: 'POST' });
  } catch (err) {
    console.warn('[BISAC] cancel request failed:', err.message);
  }
}

/**
 * Calculate BISAC classifications for all unclassified items in the table.
 */
async function calculateAllBisacs() {
  await startAndPollBisacJob(false, document.getElementById('calculateBisacsBtn'),
    'Calculating…');
}

/**
 * Force-recalculate BISAC for every item in the table, including those already classified.
 */
async function forceCalculateAllBisacs() {
  if (!confirm('This will overwrite existing BISAC classifications for all items. Continue?')) return;
  await startAndPollBisacJob(true, document.getElementById('forceCalculateBisacsBtn'),
    'Recalculating…');
}

/**
 * Clear all BISAC values from the database.
 */
async function handleClearAllBisacs() {
  if (!confirm('This will remove ALL BISAC classifications from the database.\n\nRun "Calculate All BISACs" afterwards to reclassify.\n\nContinue?')) return;

  const btn = document.getElementById('clearAllBisacsBtn');
  const resultPanel = document.getElementById('bisacCalcStatusPanel');
  const resultDiv   = document.getElementById('bisacCalcResult');

  btn.disabled = true;
  btn.textContent = 'Clearing…';
  resultPanel.style.display = 'block';
  resultDiv.textContent = 'Clearing BISAC values…';

  try {
    const response = await fetch('/api/bisac/clear-all', { method: 'DELETE' });
    const data = await response.json();

    if (!response.ok) {
      resultDiv.textContent = `Error: ${data.error || 'Failed to clear BISACs.'}`;
      return;
    }

    resultDiv.textContent = `Cleared ${(data.cleared || 0).toLocaleString()} BISAC values. You can now run Calculate All BISACs to reclassify.`;
    await loadLibraryDataWithFilters();
  } catch (err) {
    console.error('Clear all BISACs error:', err);
    resultDiv.textContent = 'Network error — failed to clear BISACs.';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Clear all BISACs';
  }
}

// ============================================================
// Geographic Classification — batch calculate-all
// ============================================================

let geoJobId = null;
let geoPollTimer = null;

/**
 * Stop geo polling and clean up state.
 */
function stopGeoPolling() {
  if (geoPollTimer) {
    clearTimeout(geoPollTimer);
    geoPollTimer = null;
  }
  geoJobId = null;
}

/**
 * Re-enable both geo buttons and hide the progress bar.
 */
function resetGeoButtons() {
  const calcBtn  = document.getElementById('calculateGeoBtn');
  const forceBtn = document.getElementById('forceCalculateGeoBtn');
  const cancelBtn = document.getElementById('cancelGeoBtn');
  const progressContainer = document.getElementById('geoCalcProgressContainer');
  if (calcBtn)  { calcBtn.disabled = false;  calcBtn.textContent  = 'Calculate all geographies'; }
  if (forceBtn) { forceBtn.disabled = false; forceBtn.textContent = 'Recalculate all geographies'; }
  if (cancelBtn) { cancelBtn.disabled = false; cancelBtn.textContent = 'Cancel'; }
  if (progressContainer) progressContainer.style.display = 'none';
}

/**
 * Poll for geo job status and update the UI.
 */
async function pollGeoJob(jobId, pollCount, onComplete) {
  if (pollCount > 300) {
    document.getElementById('geoCalcResult').innerHTML =
      `<p style="color: var(--error-color, #ef4444)">Timed out waiting for result after 10 minutes.</p>`;
    resetGeoButtons();
    stopGeoPolling();
    return;
  }

  try {
    const text = await fetch(`/api/geographic/calculate-all/status?jobId=${encodeURIComponent(jobId)}`).then(r => r.text());
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      document.getElementById('geoCalcResult').innerHTML =
        `<p style="color: var(--error-color, #ef4444)">Unexpected server response: ${text.slice(0, 200)}</p>`;
      resetGeoButtons();
      stopGeoPolling();
      return;
    }

    const fill    = document.getElementById('geoCalcProgressFill');
    const text_el = document.getElementById('geoCalcProgressText');
    const result  = document.getElementById('geoCalcResult');

    if (data.status === 'running') {
      const pct = data.totalChunks > 0 ? Math.round((data.currentChunk / data.totalChunks) * 100) : 0;
      if (fill)    fill.style.width = `${pct}%`;
      if (text_el) text_el.textContent = `${pct}%`;
      result.innerHTML =
        `<p style="color: var(--text-secondary)">` +
        `Chunk <strong>${data.currentChunk}</strong> of <strong>${data.totalChunks}</strong> — ` +
        `<strong>${data.updated}</strong> classified, <strong>${data.skipped}</strong> skipped — ` +
        `${formatElapsed(data.elapsed_ms)} elapsed</p>`;
      geoPollTimer = setTimeout(() => pollGeoJob(jobId, pollCount + 1, onComplete), 2000);
      return;
    }

    stopGeoPolling();

    if (data.status === 'complete') {
      if (fill)    fill.style.width = '100%';
      if (text_el) text_el.textContent = '100%';
      result.innerHTML =
        `<p><strong>Done</strong> (${formatElapsed(data.elapsed_ms)})</p>` +
        `<p>${data.force ? 'Total items processed' : 'Unclassified items found'}: <strong>${data.total}</strong></p>` +
        `<p>Successfully classified: <strong>${data.updated}</strong></p>` +
        `<p>Skipped (no keyword match): <strong>${data.skipped}</strong></p>`;
      resetGeoButtons();
      if (typeof loadLibraryDataWithFilters === 'function') loadLibraryDataWithFilters();
      if (typeof onComplete === 'function') onComplete(data);

    } else if (data.status === 'cancelled') {
      result.innerHTML =
        `<p><strong>Cancelled</strong> — ${data.updated} classified before cancellation` +
        ` (${formatElapsed(data.elapsed_ms)} elapsed)</p>`;
      resetGeoButtons();
      if (typeof onComplete === 'function') onComplete(data);

    } else if (data.status === 'error') {
      result.innerHTML =
        `<p style="color: var(--error-color, #ef4444)"><strong>Error:</strong> ${data.error || 'Unknown error'}</p>`;
      resetGeoButtons();
      if (typeof onComplete === 'function') onComplete(data);

    } else {
      result.innerHTML =
        `<p style="color: var(--error-color, #ef4444)">${data.error || `Unexpected job status: ${data.status}`}</p>`;
      resetGeoButtons();
      if (typeof onComplete === 'function') onComplete(data);
    }

  } catch (err) {
    console.warn(`[GEO] poll error (count=${pollCount}):`, err.message);
    geoPollTimer = setTimeout(() => pollGeoJob(jobId, pollCount + 1, onComplete), 2000);
  }
}

/**
 * Start a geography calculation job and begin polling for progress.
 * @param {boolean} force — true = overwrite existing classifications
 * @param {HTMLButtonElement|null} btn — the triggering button; null when called programmatically
 * @param {string} runningLabel — innerHTML to show on button while running
 * @param {Function} [onComplete] — optional callback invoked with the final job data object
 */
async function startAndPollGeoJob(force, btn, runningLabel, onComplete) {
  const statusPanel       = document.getElementById('geoCalcStatusPanel');
  const resultDiv         = document.getElementById('geoCalcResult');
  const progressContainer = document.getElementById('geoCalcProgressContainer');
  const fill              = document.getElementById('geoCalcProgressFill');
  const text_el           = document.getElementById('geoCalcProgressText');
  const calcBtn           = document.getElementById('calculateGeoBtn');
  const forceBtn          = document.getElementById('forceCalculateGeoBtn');

  calcBtn.disabled  = true;
  forceBtn.disabled = true;
  if (btn) btn.innerHTML = runningLabel;

  statusPanel.style.display = 'block';
  progressContainer.style.display = 'block';
  if (fill)    fill.style.width = '0%';
  if (text_el) text_el.textContent = '0%';
  resultDiv.innerHTML = `<p style="color: var(--text-secondary)">Starting…</p>`;

  let rawText;
  try {
    const url = force ? '/api/geographic/calculate-all?force=true' : '/api/geographic/calculate-all';
    rawText = await fetch(url, { method: 'POST' }).then(r => r.text());
  } catch (err) {
    resultDiv.innerHTML = `<p style="color: var(--error-color, #ef4444)">Network error starting job: ${err.message}</p>`;
    resetGeoButtons();
    return;
  }

  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    resultDiv.innerHTML =
      `<p style="color: var(--error-color, #ef4444)">Unexpected server response: ${rawText.slice(0, 200)}</p>`;
    resetGeoButtons();
    return;
  }

  if (data.status === 'complete') {
    progressContainer.style.display = 'none';
    resultDiv.innerHTML = `<p>${data.message}</p>`;
    resetGeoButtons();
    return;
  }

  if (data.error && data.jobId) {
    progressContainer.style.display = 'none';
    resultDiv.innerHTML =
      `<p style="color: var(--error-color, #ef4444)">${data.error}</p>` +
      `<p style="color: var(--text-secondary); font-size: 0.9rem">Re-attaching to existing job…</p>`;
    geoJobId = data.jobId;
    geoPollTimer = setTimeout(() => pollGeoJob(geoJobId, 0, onComplete), 2000);
    return;
  }

  if (!data.jobId) {
    progressContainer.style.display = 'none';
    resultDiv.innerHTML =
      `<p style="color: var(--error-color, #ef4444)">${data.error || 'Failed to start job'}: ${data.details || ''}</p>`;
    resetGeoButtons();
    return;
  }

  geoJobId = data.jobId;
  resultDiv.innerHTML =
    `<p style="color: var(--text-secondary)">Processing <strong>${data.total}</strong> items in <strong>${data.totalChunks}</strong> chunks…</p>`;
  geoPollTimer = setTimeout(() => pollGeoJob(geoJobId, 0, onComplete), 2000);
}

/**
 * Handle Cancel button click for geo jobs.
 */
async function handleCancelGeo() {
  if (!geoJobId) return;
  const cancelBtn = document.getElementById('cancelGeoBtn');
  cancelBtn.disabled = true;
  cancelBtn.textContent = 'Cancelling…';
  try {
    await fetch(`/api/geographic/calculate-all/cancel?jobId=${encodeURIComponent(geoJobId)}`, { method: 'POST' });
  } catch (err) {
    console.warn('[GEO] cancel request failed:', err.message);
  }
}

/**
 * Calculate geographic classifications for all unclassified items.
 */
async function calculateAllGeographies() {
  await startAndPollGeoJob(false, document.getElementById('calculateGeoBtn'),
    'Calculating…');
}

/**
 * Force-recalculate geography for every item, including those already classified.
 */
async function forceCalculateAllGeographies() {
  if (!confirm('This will overwrite existing geographic classifications for all items. Continue?')) return;
  await startAndPollGeoJob(true, document.getElementById('forceCalculateGeoBtn'),
    'Recalculating…');
}

// ============================================================
// DEI Classification - batch calculate-all
// ============================================================

let deiJobId = null;
let deiPollTimer = null;

function stopDeiPolling() {
  if (deiPollTimer) {
    clearTimeout(deiPollTimer);
    deiPollTimer = null;
  }
  deiJobId = null;
}

function resetDeiButtons() {
  const calcBtn = document.getElementById('calculateDeiBtn');
  const forceBtn = document.getElementById('forceCalculateDeiBtn');
  const cancelBtn = document.getElementById('cancelDeiBtn');
  const progressContainer = document.getElementById('deiCalcProgressContainer');

  if (calcBtn) {
    calcBtn.disabled = false;
    calcBtn.textContent = 'Calculate all DEI categories';
  }
  if (forceBtn) {
    forceBtn.disabled = false;
    forceBtn.textContent = 'Recalculate all DEI categories';
  }
  if (cancelBtn) {
    cancelBtn.disabled = false;
    cancelBtn.textContent = 'Cancel';
  }
  if (progressContainer) {
    progressContainer.style.display = 'none';
  }
}

async function pollDeiJob(jobId, pollCount, onComplete) {
  if (pollCount > 300) {
    document.getElementById('deiCalcResult').innerHTML =
      '<p style="color: var(--error-color, #ef4444)">Timed out waiting for result after 10 minutes.</p>';
    resetDeiButtons();
    stopDeiPolling();
    return;
  }

  try {
    const text = await fetch(`/api/dei/calculate-all/status?jobId=${encodeURIComponent(jobId)}`).then(r => r.text());
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      document.getElementById('deiCalcResult').innerHTML =
        `<p style="color: var(--error-color, #ef4444)">Unexpected server response: ${text.slice(0, 200)}</p>`;
      resetDeiButtons();
      stopDeiPolling();
      return;
    }

    const fill = document.getElementById('deiCalcProgressFill');
    const textEl = document.getElementById('deiCalcProgressText');
    const result = document.getElementById('deiCalcResult');

    if (data.status === 'running') {
      const pct = data.totalChunks > 0 ? Math.round((data.currentChunk / data.totalChunks) * 100) : 0;
      if (fill) fill.style.width = `${pct}%`;
      if (textEl) textEl.textContent = `${pct}%`;

      result.innerHTML =
        `<p style="color: var(--text-secondary)">Chunk <strong>${data.currentChunk}</strong> of <strong>${data.totalChunks}</strong> — ` +
        `<strong>${data.updated}</strong> updated, <strong>${data.skipped}</strong> skipped, ` +
        `<strong>${data.categories_applied || 0}</strong> category rows saved — ${formatElapsed(data.elapsed_ms)} elapsed</p>`;

      deiPollTimer = setTimeout(() => pollDeiJob(jobId, pollCount + 1, onComplete), 2000);
      return;
    }

    stopDeiPolling();

    if (data.status === 'complete') {
      if (fill) fill.style.width = '100%';
      if (textEl) textEl.textContent = '100%';

      result.innerHTML =
        `<p><strong>Done</strong> (${formatElapsed(data.elapsed_ms)})</p>` +
        `<p>${data.force ? 'Total items processed' : 'Unclassified items found'}: <strong>${data.total}</strong></p>` +
        `<p>Items with DEI categories saved: <strong>${data.updated}</strong></p>` +
        `<p>Total DEI category rows saved: <strong>${data.categories_applied || 0}</strong></p>` +
        `<p>Skipped (no matches): <strong>${data.skipped}</strong></p>`;

      resetDeiButtons();
      if (typeof loadLibraryDataWithFilters === 'function') loadLibraryDataWithFilters();
      if (typeof onComplete === 'function') onComplete(data);
      return;
    }

    if (data.status === 'cancelled') {
      result.innerHTML =
        `<p><strong>Cancelled</strong> — ${data.updated} items updated, ${data.categories_applied || 0} category rows saved` +
        ` (${formatElapsed(data.elapsed_ms)} elapsed)</p>`;
      resetDeiButtons();
      if (typeof onComplete === 'function') onComplete(data);
      return;
    }

    if (data.status === 'error') {
      result.innerHTML =
        `<p style="color: var(--error-color, #ef4444)"><strong>Error:</strong> ${data.error || 'Unknown error'}</p>`;
      resetDeiButtons();
      if (typeof onComplete === 'function') onComplete(data);
      return;
    }

    result.innerHTML =
      `<p style="color: var(--error-color, #ef4444)">${data.error || `Unexpected job status: ${data.status}`}</p>`;
    resetDeiButtons();
    if (typeof onComplete === 'function') onComplete(data);
  } catch (err) {
    console.warn(`[DEI] poll error (count=${pollCount}):`, err.message);
    deiPollTimer = setTimeout(() => pollDeiJob(jobId, pollCount + 1, onComplete), 2000);
  }
}

async function startAndPollDeiJob(force, btn, runningLabel, onComplete) {
  const statusPanel = document.getElementById('deiCalcStatusPanel');
  const resultDiv = document.getElementById('deiCalcResult');
  const progressContainer = document.getElementById('deiCalcProgressContainer');
  const fill = document.getElementById('deiCalcProgressFill');
  const textEl = document.getElementById('deiCalcProgressText');
  const calcBtn = document.getElementById('calculateDeiBtn');
  const forceBtn = document.getElementById('forceCalculateDeiBtn');

  calcBtn.disabled = true;
  forceBtn.disabled = true;
  if (btn) btn.innerHTML = runningLabel;

  statusPanel.style.display = 'block';
  progressContainer.style.display = 'block';
  if (fill) fill.style.width = '0%';
  if (textEl) textEl.textContent = '0%';
  resultDiv.innerHTML = '<p style="color: var(--text-secondary)">Starting…</p>';

  let rawText;
  try {
    const url = force ? '/api/dei/calculate-all?force=true' : '/api/dei/calculate-all';
    rawText = await fetch(url, { method: 'POST' }).then(r => r.text());
  } catch (err) {
    resultDiv.innerHTML = `<p style="color: var(--error-color, #ef4444)">Network error starting job: ${err.message}</p>`;
    resetDeiButtons();
    return;
  }

  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    resultDiv.innerHTML =
      `<p style="color: var(--error-color, #ef4444)">Unexpected server response: ${rawText.slice(0, 200)}</p>`;
    resetDeiButtons();
    return;
  }

  if (data.status === 'complete') {
    progressContainer.style.display = 'none';
    resultDiv.innerHTML = `<p>${data.message}</p>`;
    resetDeiButtons();
    return;
  }

  if (data.error && data.jobId) {
    progressContainer.style.display = 'none';
    resultDiv.innerHTML =
      `<p style="color: var(--error-color, #ef4444)">${data.error}</p>` +
      '<p style="color: var(--text-secondary); font-size: 0.9rem">Re-attaching to existing job…</p>';
    deiJobId = data.jobId;
    deiPollTimer = setTimeout(() => pollDeiJob(deiJobId, 0, onComplete), 2000);
    return;
  }

  if (!data.jobId) {
    progressContainer.style.display = 'none';
    resultDiv.innerHTML =
      `<p style="color: var(--error-color, #ef4444)">${data.error || 'Failed to start job'}: ${data.details || ''}</p>`;
    resetDeiButtons();
    return;
  }

  deiJobId = data.jobId;
  resultDiv.innerHTML =
    `<p style="color: var(--text-secondary)">Processing <strong>${data.total}</strong> items in <strong>${data.totalChunks}</strong> chunks…</p>`;
  deiPollTimer = setTimeout(() => pollDeiJob(deiJobId, 0, onComplete), 2000);
}

async function handleCancelDei() {
  if (!deiJobId) return;
  const cancelBtn = document.getElementById('cancelDeiBtn');
  cancelBtn.disabled = true;
  cancelBtn.textContent = 'Cancelling…';
  try {
    await fetch(`/api/dei/calculate-all/cancel?jobId=${encodeURIComponent(deiJobId)}`, { method: 'POST' });
  } catch (err) {
    console.warn('[DEI] cancel request failed:', err.message);
  }
}

async function calculateAllDeiCategories() {
  await startAndPollDeiJob(false, document.getElementById('calculateDeiBtn'),
    'Calculating…');
}

async function forceCalculateAllDeiCategories() {
  if (!confirm('This will overwrite existing DEI categories for all items. Continue?')) return;
  await startAndPollDeiJob(true, document.getElementById('forceCalculateDeiBtn'),
    'Recalculating…');
}

// ============================================================
// Library Quantity Recalculation
// ============================================================

let quantityJobId = null;
let quantityPollTimer = null;

function stopQuantityPolling() {
  if (quantityPollTimer) {
    clearTimeout(quantityPollTimer);
    quantityPollTimer = null;
  }
  quantityJobId = null;
}

function resetQuantityButtons() {
  const calcBtn = document.getElementById('calculateQuantitiesBtn');
  const cancelBtn = document.getElementById('cancelQuantityBtn');
  const progressContainer = document.getElementById('quantityCalcProgressContainer');
  if (calcBtn) {
    calcBtn.disabled = false;
    calcBtn.textContent = 'Calculate quantities';
  }
  if (cancelBtn) {
    cancelBtn.disabled = false;
    cancelBtn.textContent = 'Cancel';
  }
  if (progressContainer) progressContainer.style.display = 'none';
}

async function pollQuantityJob(jobId, pollCount, onComplete) {
  if (pollCount > 600) {
    document.getElementById('quantityCalcResult').innerHTML =
      `<p style="color: var(--error-color, #ef4444)">Timed out waiting for quantity recalculation after 20 minutes.</p>`;
    resetQuantityButtons();
    stopQuantityPolling();
    return;
  }

  try {
    const text = await fetch(`/api/update-library-data/calculate-quantities/status?jobId=${encodeURIComponent(jobId)}`).then(r => r.text());
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      document.getElementById('quantityCalcResult').innerHTML =
        `<p style="color: var(--error-color, #ef4444)">Unexpected server response while polling: ${text.slice(0, 200)}</p>`;
      resetQuantityButtons();
      stopQuantityPolling();
      return;
    }

    const fill = document.getElementById('quantityCalcProgressFill');
    const textEl = document.getElementById('quantityCalcProgressText');
    const result = document.getElementById('quantityCalcResult');

    if (data.status === 'running') {
      const pct = data.totalChunks > 0 ? Math.round((data.currentChunk / data.totalChunks) * 100) : 0;
      if (fill) fill.style.width = `${pct}%`;
      if (textEl) textEl.textContent = `${pct}%`;
      result.innerHTML =
        `<p style="color: var(--text-secondary)">` +
        `Chunk <strong>${data.currentChunk}</strong> of <strong>${data.totalChunks}</strong> — ` +
        `<strong>${data.updated}</strong> rows updated — ${formatElapsed(data.elapsed_ms)} elapsed</p>`;
      quantityPollTimer = setTimeout(() => pollQuantityJob(jobId, pollCount + 1, onComplete), 2000);
      return;
    }

    stopQuantityPolling();

    if (data.status === 'complete') {
      if (fill) fill.style.width = '100%';
      if (textEl) textEl.textContent = '100%';
      result.innerHTML =
        `<p><strong>Done</strong> (${formatElapsed(data.elapsed_ms)})</p>` +
        `<p>Rows updated: <strong>${data.updated}</strong></p>`;
      resetQuantityButtons();
      if (typeof loadLibraryDataWithFilters === 'function') loadLibraryDataWithFilters();
      if (typeof onComplete === 'function') onComplete(data);
    } else if (data.status === 'cancelled') {
      result.innerHTML =
        `<p><strong>Cancelled</strong> — ${data.updated} rows updated before cancellation` +
        ` (${formatElapsed(data.elapsed_ms)} elapsed)</p>`;
      resetQuantityButtons();
      if (typeof onComplete === 'function') onComplete(data);
    } else if (data.status === 'error') {
      result.innerHTML =
        `<p style="color: var(--error-color, #ef4444)"><strong>Error:</strong> ${data.error || 'Unknown error'}</p>`;
      resetQuantityButtons();
      if (typeof onComplete === 'function') onComplete(data);
    } else {
      result.innerHTML =
        `<p style="color: var(--error-color, #ef4444)">${data.error || `Unexpected job status: ${data.status}`}</p>`;
      resetQuantityButtons();
      if (typeof onComplete === 'function') onComplete(data);
    }
  } catch (err) {
    console.warn(`[QUANTITY] poll error (count=${pollCount}):`, err.message);
    quantityPollTimer = setTimeout(() => pollQuantityJob(jobId, pollCount + 1, onComplete), 2000);
  }
}

async function startAndPollQuantityJob(btn, runningLabel, onComplete) {
  const statusPanel = document.getElementById('quantityCalcStatusPanel');
  const resultDiv = document.getElementById('quantityCalcResult');
  const progressContainer = document.getElementById('quantityCalcProgressContainer');
  const fill = document.getElementById('quantityCalcProgressFill');
  const textEl = document.getElementById('quantityCalcProgressText');
  const calcBtn = document.getElementById('calculateQuantitiesBtn');

  calcBtn.disabled = true;
  if (btn) btn.innerHTML = runningLabel;

  statusPanel.style.display = 'block';
  progressContainer.style.display = 'block';
  if (fill) fill.style.width = '0%';
  if (textEl) textEl.textContent = '0%';
  resultDiv.innerHTML = `<p style="color: var(--text-secondary)">Starting…</p>`;

  let rawText;
  try {
    rawText = await fetch('/api/update-library-data/calculate-quantities', { method: 'POST' }).then(r => r.text());
  } catch (err) {
    resultDiv.innerHTML = `<p style="color: var(--error-color, #ef4444)">Network error starting job: ${err.message}</p>`;
    resetQuantityButtons();
    return;
  }

  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    resultDiv.innerHTML = `<p style="color: var(--error-color, #ef4444)">Unexpected server response: ${rawText.slice(0, 200)}</p>`;
    resetQuantityButtons();
    return;
  }

  if (data.status === 'complete') {
    progressContainer.style.display = 'none';
    resultDiv.innerHTML = `<p>${data.message}</p>`;
    resetQuantityButtons();
    return;
  }

  if (data.error && data.jobId) {
    progressContainer.style.display = 'none';
    resultDiv.innerHTML =
      `<p style="color: var(--error-color, #ef4444)">${data.error}</p>` +
      `<p style="color: var(--text-secondary); font-size: 0.9rem">Re-attaching to existing job…</p>`;
    quantityJobId = data.jobId;
    quantityPollTimer = setTimeout(() => pollQuantityJob(quantityJobId, 0, onComplete), 2000);
    return;
  }

  if (!data.jobId) {
    progressContainer.style.display = 'none';
    resultDiv.innerHTML =
      `<p style="color: var(--error-color, #ef4444)">${data.error || 'Failed to start job'}: ${data.details || ''}</p>`;
    resetQuantityButtons();
    return;
  }

  quantityJobId = data.jobId;
  resultDiv.innerHTML =
    `<p style="color: var(--text-secondary)">Processing <strong>${data.total}</strong> records in <strong>${data.totalChunks}</strong> chunks…</p>`;
  quantityPollTimer = setTimeout(() => pollQuantityJob(quantityJobId, 0, onComplete), 2000);
}

async function calculateAllQuantities() {
  if (!confirm('This will recalculate library quantities for all records. Continue?')) return;
  await startAndPollQuantityJob(
    document.getElementById('calculateQuantitiesBtn'),
    'Calculating…'
  );
}

async function handleCancelQuantity() {
  if (!quantityJobId) return;
  const cancelBtn = document.getElementById('cancelQuantityBtn');
  cancelBtn.disabled = true;
  cancelBtn.textContent = 'Cancelling…';
  try {
    await fetch(`/api/update-library-data/calculate-quantities/cancel?jobId=${encodeURIComponent(quantityJobId)}`, { method: 'POST' });
  } catch (err) {
    console.warn('[QUANTITY] cancel request failed:', err.message);
  }
}

// Download library data as CSV
function downloadLibraryDataAsCSV() {
  const table = document.getElementById('resultsTable');
  const rows = table.querySelectorAll('tr');
  
  if (rows.length <= 1) {
    alert('No data to download');
    return;
  }
  
  let csvContent = '';
  
  // Process each row
  rows.forEach((row, rowIndex) => {
    const cols = row.querySelectorAll(rowIndex === 0 ? 'th' : 'td');
    const rowData = [];
    
    cols.forEach((col, colIndex) => {
      // Get text content and escape quotes
      let cellText = col.textContent.trim();
      // Capitalize headers in the first row
      if (rowIndex === 0) {
        cellText = capitalizeHeader(cellText);
      }
      // Remove any status badge HTML and get just the text
      cellText = cellText.replace(/\s+/g, ' ');
      // Escape quotes by doubling them
      cellText = cellText.replace(/"/g, '""');
      // Wrap in quotes if contains comma, quote, or newline
      if (cellText.includes(',') || cellText.includes('"') || cellText.includes('\n')) {
        cellText = `"${cellText}"`;
      }
      rowData.push(cellText);
    });
    
    csvContent += rowData.join(',') + '\n';
  });
  
  // Create blob and download
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  
  // Generate filename with timestamp and filter info
  const timestamp = new Date().toISOString().slice(0, 10);
  let filename = `library_data_${timestamp}`;
  
  if (!currentLibraryDataSort.libraries.includes('all')) {
    filename += `_${currentLibraryDataSort.libraries.join('-')}`;
  }
  if (!currentLibraryDataSort.collections.includes('all')) {
    filename += `_${currentLibraryDataSort.collections.join('-')}`;
  }
  
  filename += '.csv';
  
  // Create download link
  if (navigator.msSaveBlob) {
    // IE 10+
    navigator.msSaveBlob(blob, filename);
  } else {
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }
}

function createCsvDownloadBlob(rows, columns = null) {
  if (!Array.isArray(rows) || rows.length === 0) {
    const fallbackColumns = columns && columns.length ? columns : ['item_barcode'];
    return new Blob([`${fallbackColumns.join(',')}\n`], { type: 'text/csv;charset=utf-8;' });
  }

  const resolvedColumns = columns && columns.length
    ? columns.filter((key) => key && Object.prototype.hasOwnProperty.call(rows[0], key))
    : Array.from(new Set(rows.flatMap((row) => Object.keys(row))));

  const escapeValue = (value) => {
    const raw = value === null || value === undefined ? '' : String(value).trim();
    const escaped = raw.replace(/"/g, '""');
    return /[",\n]/.test(escaped) ? `"${escaped}"` : escaped;
  };

  const headerRow = resolvedColumns.map((column) => escapeValue(canonicalLibraryCsvHeader(column))).join(',');
  const bodyRows = rows.map((row) =>
    resolvedColumns
      .map((column) => escapeValue(normalizeCsvDownloadValue(column, row[column])))
      .join(',')
  );
  return new Blob([`${headerRow}\n${bodyRows.join('\n')}\n`], { type: 'text/csv;charset=utf-8;' });
}

function triggerCsvDownload(blob, filename) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function extractLibraryRelatedData() {
  const button = document.getElementById('extractLibraryRelatedDataBtn');
  const originalText = button.innerHTML;
  button.disabled = true;
  button.textContent = 'Extracting...';

  try {
    const payloadToSend = {
      libraries: !currentLibraryDataSort.libraries.includes('all') ? currentLibraryDataSort.libraries : [],
      collections: !currentLibraryDataSort.collections.includes('all') ? currentLibraryDataSort.collections : [],
      excludeNeverBorrowed: Boolean(currentLibraryDataSort.excludeNeverBorrowed),
      sortBy: currentLibraryDataSort.sortBy,
      sortOrder: currentLibraryDataSort.sortOrder
    };

    const response = await fetch('/libraryData/extract-related-data', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payloadToSend)
    });

    const payload = await response.json();

    if (!response.ok || !payload || payload.error) {
      throw new Error(payload && payload.details ? payload.details : (payload && payload.error) || 'Failed to extract related data.');
    }

    const bookDataColumns = [
      'item_library_code',
      'item_barcode',
      'item_call_number',
      'item_collection',
      'item_type',
      'item_status',
      'catalog_title',
      'catalog_author',
      'item_category1',
      'item_category2',
      'item_category3',
      'item_category4',
      'item_category5',
      'item_created_date',
      'item_last_activity_date',
      'item_legacy_total_charges',
      'item_price',
      'time_frame',
      'average_annual_turnover',
      'bisac',
      'geography',
      'library_quantity'
    ];

    const downloads = [
      { name: 'library_bookdatadev_filtered.csv', rows: payload.bookdata || [], columns: bookDataColumns },
      { name: 'library_isbndata_filtered.csv', rows: payload.isbn || [], columns: ['item_barcode', 'bib_marc_isbn', 'catalog_flex_id'] },
      { name: 'library_subjects_filtered.csv', rows: payload.subjects || [], columns: ['item_barcode', 'subject'] },
      { name: 'library_transactions_filtered.csv', rows: payload.transactions || [], columns: ['item_barcode', 'trans_stat_desc', 'trans_stat_date',       'trans_stat_station_library'] },
            { name: 'library_barcode_mapping.csv', rows: payload.barcodeMap || [], columns: ['original_barcode', 'random_barcode'] }
          ];

    const recordCount = Array.isArray(payload.bookdata) ? payload.bookdata.length : 0;
    if (recordCount === 0) {
      alert('No records match the current library filters for extraction.');
      return;
    }

    downloads.forEach(({ name, rows, columns }) => {
      const blob = createCsvDownloadBlob(rows, columns);
      triggerCsvDownload(blob, name);
    });

    alert(`Extracted full filtered data for ${recordCount} library records across 4 tables with randomised barcodes, plus a barcode mapping file.`);
  } catch (error) {
    console.error('Error extracting related library data:', error);
    alert(error.message || 'Failed to extract related library data.');
  } finally {
    button.disabled = false;
    button.innerHTML = originalText;
  }
}

// Download entire library data table as CSV (all records, not just visible 50)
async function downloadLibraryDataFullAsCSV() {
  // Build filter description for confirmation message
  let filterDesc = '';
  if (!currentLibraryDataSort.libraries.includes('all')) {
    filterDesc += `Libraries: ${currentLibraryDataSort.libraries.join(', ')}\n`;
  }
  if (!currentLibraryDataSort.collections.includes('all')) {
    filterDesc += `Collections: ${currentLibraryDataSort.collections.join(', ')}`;
  }
  
  const filterMessage = filterDesc ? `\n\nActive filters:\n${filterDesc}` : '\n\nNo filters applied - downloading ALL records.';
  
  // Get the filtered count to show in confirmation
  const totalRecords = document.getElementById('libraryTotalCount').textContent;
  
  const confirmMessage = `This will download ${totalRecords} records as CSV, which may be a large file (up to 70MB).${filterMessage}\n\nDo you want to continue?`;
  
  if (!confirm(confirmMessage)) {
    return;
  }
  
  // Show loading state
  const button = document.getElementById('downloadLibraryDataFullCsv');
  const originalText = button.innerHTML;
  button.textContent = 'Downloading...';
  button.disabled = true;
  
  try {
    // Build filter params
    let filterParams = '';
    
    if (!currentLibraryDataSort.libraries.includes('all')) {
      filterParams = `libraries=${currentLibraryDataSort.libraries.map(lib => encodeURIComponent(lib)).join(',')}`;
    }
    
    if (!currentLibraryDataSort.collections.includes('all')) {
      const collectionParams = `collections=${currentLibraryDataSort.collections.map(col => encodeURIComponent(col)).join(',')}`;
      filterParams = filterParams ? `${filterParams}&${collectionParams}` : collectionParams;
    }
    
    // Add never-borrowed exclusion parameter
    if (currentLibraryDataSort.excludeNeverBorrowed) {
      const neverBorrowedParam = 'excludeNeverBorrowed=true';
      filterParams = filterParams ? `${filterParams}&${neverBorrowedParam}` : neverBorrowedParam;
    }
    
    // Fetch all data (no limit)
    const dataUrl = `/libraryData/top-turnover?sortBy=${currentLibraryDataSort.sortBy}&sortOrder=${currentLibraryDataSort.sortOrder}${filterParams ? '&' + filterParams : ''}`;
    const dataResponse = await fetch(dataUrl);
    const data = await dataResponse.json();
    
    if (!Array.isArray(data) || data.length === 0) {
      alert('No data available to download');
      return;
    }
    
    // Build CSV content
    const headers = [
      'item_library_code', 'item_barcode', 'item_call_number', 'item_collection', 'item_type', 'item_status',
      'catalog_author', 'catalog_title', 'item_category1', 'item_category2', 'item_category3', 'item_category4', 'item_category5',
      'item_created_date', 'item_last_activity_date', 'item_legacy_total_charges', 'item_price', 'time_frame', 'average_annual_turnover'
    ];
    
    let csvContent = headers.map(h => capitalizeHeader(h)).join(',') + '\n';
    
    // Process each data row
    data.forEach(book => {
      const formatDate = date => {
        if (!date) return 'N/A';
        const d = new Date(date);
        const day = String(d.getDate()).padStart(2, '0');
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const year = d.getFullYear();
        return `${day}/${month}/${year}`;
      };
      
      const formatCost = cost => {
        if (!cost || cost === 0) return '0.00';
        return parseFloat(cost).toFixed(2);
      };
      
      const formatTimeFrame = days => {
        if (!days && days !== 0) return 'N/A';
        if (days === 0) return '0';
        return days.toString();
      };
      
      const formatTurnover = turnover => {
        if (!turnover || turnover === 0) return '0';
        return parseFloat(turnover).toFixed(1);
      };
      
      const escapeCSV = (value) => {
        if (value === null || value === undefined) return 'N/A';
        const str = String(value).trim();
        const escaped = str.replace(/"/g, '""');
        if (escaped.includes(',') || escaped.includes('"') || escaped.includes('\n')) {
          return `"${escaped}"`;
        }
        return escaped;
      };

      const formattedBarcode = book.item_barcode ? book.item_barcode : 'N/A';

      const rowData = [
        escapeCSV(book.item_library_code),
        escapeCSV(formattedBarcode),
        escapeCSV(book.item_call_number),
        escapeCSV(book.item_collection),
        escapeCSV(book.item_type),
        escapeCSV(book.item_status),
        escapeCSV(book.catalog_author),
        escapeCSV(book.catalog_title),
        escapeCSV(book.item_category1),
        escapeCSV(book.item_category2),
        escapeCSV(book.item_category3),
        escapeCSV(book.item_category4),
        escapeCSV(book.item_category5),
        formatDate(book.item_created_date),
        formatDate(book.item_last_activity_date),
        book.item_legacy_total_charges || '0',
        formatCost(book.item_price),
        formatTimeFrame(book.time_frame),
        formatTurnover(book.average_annual_turnover)
      ];
      
      csvContent += rowData.join(',') + '\n';
    });
    
    // Create blob and download
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    
    // Generate filename with timestamp and filter info
    const timestamp = new Date().toISOString().slice(0, 10);
    let filename = `library_data_full_${timestamp}`;
    
    if (!currentLibraryDataSort.libraries.includes('all')) {
      filename += `_${currentLibraryDataSort.libraries.join('-')}`;
    }
    if (!currentLibraryDataSort.collections.includes('all')) {
      filename += `_${currentLibraryDataSort.collections.join('-')}`;
    }
    if (currentLibraryDataSort.excludeNeverBorrowed) {
      filename += '_no-zero-charges';
    }
    
    filename += '.csv';
    
    // Create download link
    if (navigator.msSaveBlob) {
      // IE 10+
      navigator.msSaveBlob(blob, filename);
    } else {
      link.href = URL.createObjectURL(blob);
      link.download = filename;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
    
    alert(`Successfully downloaded ${data.length} records!`);
    
  } catch (error) {
    console.error('Error downloading full library data:', error);
    alert('Failed to download data. See console for details.');
  } finally {
    // Restore button state
    button.innerHTML = originalText;
    button.disabled = false;
  }
}

// Get ISBN data using the existing routes
async function loadIsbnData() {
  try {
    console.log("Loading ISBN data...");
    
    // Load filter badges first
    await loadIsbnLibraryBadges();
    await loadIsbnCollectionBadges();
    
    // Load data with current filters
    await loadIsbnDataWithFilters();
    
    // Mark as loaded
    isbnDataLoaded = true;
  } catch (error) {
    console.error('Error loading ISBN data:', error);
    document.getElementById('isbnResultsInfo').textContent = 'Error loading ISBN data. See console for details.';
  }
}

// Load ISBN data with current filter settings
async function loadIsbnDataWithFilters() {
  try {
    // Build filter parameters
    let filterParams = '';
    
    // Libraries
    if (!currentIsbnSort.libraries.includes('all')) {
      filterParams = `libraries=${currentIsbnSort.libraries.map(lib => encodeURIComponent(lib)).join(',')}`;
    }
    
    // Collections
    if (!currentIsbnSort.collections.includes('all')) {
      const collectionParams = `collections=${currentIsbnSort.collections.map(col => encodeURIComponent(col)).join(',')}`;
      filterParams = filterParams ? `${filterParams}&${collectionParams}` : collectionParams;
    }
    
    // Fetch count and unique stats with filters
    const countUrl = `/isbnLookup/count${filterParams ? '?' + filterParams : ''}`;
    const countResponse = await fetch(countUrl);
    const countData = await countResponse.json();
    
    // Update the count displays
    document.getElementById('isbnTotalCount').textContent = countData.count || '0';
    document.getElementById('isbnUniqueBarcodes').textContent = countData.uniqueBarcodes || '0';
    document.getElementById('isbnUniqueIsbns').textContent = countData.uniqueIsbns || '0';
    
    // Fetch top 50 records with filters
    const dataUrl = `/isbnLookup/all?limit=50${filterParams ? '&' + filterParams : ''}`;
    const dataResponse = await fetch(dataUrl);
    const data = await dataResponse.json();
    
    // Display the data
    displayIsbnData(data);
    
    // Update results info
    let filterInfo = 'Loading top 50 records';
    if (!currentIsbnSort.libraries.includes('all') || !currentIsbnSort.collections.includes('all')) {
      filterInfo += ' (filtered)';
    }
    document.getElementById('isbnResultsInfo').textContent = filterInfo + '...';
  } catch (error) {
    console.error('Error loading ISBN data with filters:', error);
    document.getElementById('isbnResultsInfo').textContent = 'Error loading ISBN data. See console for details.';
  }
}

// Load libraries for the ISBN filter badges
async function loadIsbnLibraryBadges() {
  try {
    const response = await fetch('/libraryData/libraries');
    const data = await response.json();
    
    const container = document.querySelector('.isbn-library-badges-container');
    
    // Keep the "All Libraries" badge and add library-specific badges
    const allBadge = container.querySelector('[data-library="all"]');
    container.innerHTML = '';
    container.appendChild(allBadge);
    
    // data is an array of strings, not objects
    data.forEach(libraryCode => {
      const badge = document.createElement('div');
      badge.className = 'library-badge';
      badge.setAttribute('data-library', libraryCode);
      badge.textContent = libraryCode;
      badge.addEventListener('click', handleIsbnLibraryBadgeClick);
      container.appendChild(badge);
    });
    
    // Re-attach click handler to "All" badge
    allBadge.addEventListener('click', handleIsbnLibraryBadgeClick);
  } catch (error) {
    console.error('Error loading ISBN library badges:', error);
  }
}

// Load collections for the ISBN filter badges
async function loadIsbnCollectionBadges() {
  try {
    const response = await fetch('/libraryData/collections');
    const data = await response.json();
    
    const container = document.querySelector('.isbn-collection-badges-container');
    
    // Keep the "All Collections" badge and add collection-specific badges
    const allBadge = container.querySelector('[data-collection="all"]');
    container.innerHTML = '';
    container.appendChild(allBadge);
    
    // data is an array of strings, not objects
    data.forEach(collectionCode => {
      const badge = document.createElement('div');
      badge.className = 'collection-badge';
      badge.setAttribute('data-collection', collectionCode);
      badge.textContent = collectionCode;
      badge.addEventListener('click', handleIsbnCollectionBadgeClick);
      container.appendChild(badge);
    });
    
    // Re-attach click handler to "All" badge
    allBadge.addEventListener('click', handleIsbnCollectionBadgeClick);
  } catch (error) {
    console.error('Error loading ISBN collection badges:', error);
  }
}

// Handle library badge click for ISBN section
async function handleIsbnLibraryBadgeClick(event) {
  const clickedLibrary = event.target.getAttribute('data-library');
  const isCtrlPressed = event.ctrlKey || event.metaKey;
  
  if (clickedLibrary === 'all') {
    // Reset to all libraries
    currentIsbnSort.libraries = ['all'];
    
    // Update UI
    document.querySelectorAll('.isbn-library-badges-container .library-badge').forEach(badge => {
      badge.classList.remove('active');
    });
    event.target.classList.add('active');
  } else {
    // Remove "All" from selection
    const allIndex = currentIsbnSort.libraries.indexOf('all');
    if (allIndex > -1) {
      currentIsbnSort.libraries = [];
      document.querySelector('.isbn-library-badges-container .library-badge[data-library="all"]').classList.remove('active');
    }
    
    if (isCtrlPressed) {
      // Multi-select mode
      const libIndex = currentIsbnSort.libraries.indexOf(clickedLibrary);
      if (libIndex > -1) {
        currentIsbnSort.libraries.splice(libIndex, 1);
        event.target.classList.remove('active');
      } else {
        currentIsbnSort.libraries.push(clickedLibrary);
        event.target.classList.add('active');
      }
      
      // If no libraries selected, reset to all
      if (currentIsbnSort.libraries.length === 0) {
        currentIsbnSort.libraries = ['all'];
        document.querySelector('.isbn-library-badges-container .library-badge[data-library="all"]').classList.add('active');
      }
    } else {
      // Single select mode
      currentIsbnSort.libraries = [clickedLibrary];
      
      // Update UI
      document.querySelectorAll('.isbn-library-badges-container .library-badge').forEach(badge => {
        badge.classList.remove('active');
      });
      event.target.classList.add('active');
    }
  }
  
  // Reload data with new filters
  await loadIsbnDataWithFilters();
  
  // Sync to shared state
  sharedFilterState.libraries = [...currentIsbnSort.libraries];
}

// Handle collection badge click for ISBN section
async function handleIsbnCollectionBadgeClick(event) {
  const clickedCollection = event.target.getAttribute('data-collection');
  const isCtrlPressed = event.ctrlKey || event.metaKey;
  
  if (clickedCollection === 'all') {
    // Reset to all collections
    currentIsbnSort.collections = ['all'];
    
    // Update UI
    document.querySelectorAll('.isbn-collection-badges-container .collection-badge').forEach(badge => {
      badge.classList.remove('active');
    });
    event.target.classList.add('active');
  } else {
    // Remove "All" from selection
    const allIndex = currentIsbnSort.collections.indexOf('all');
    if (allIndex > -1) {
      currentIsbnSort.collections = [];
      document.querySelector('.isbn-collection-badges-container .collection-badge[data-collection="all"]').classList.remove('active');
    }
    
    if (isCtrlPressed) {
      // Multi-select mode
      const colIndex = currentIsbnSort.collections.indexOf(clickedCollection);
      if (colIndex > -1) {
        currentIsbnSort.collections.splice(colIndex, 1);
        event.target.classList.remove('active');
      } else {
        currentIsbnSort.collections.push(clickedCollection);
        event.target.classList.add('active');
      }
      
      // If no collections selected, reset to all
      if (currentIsbnSort.collections.length === 0) {
        currentIsbnSort.collections = ['all'];
        document.querySelector('.isbn-collection-badges-container .collection-badge[data-collection="all"]').classList.add('active');
      }
    } else {
      // Single select mode
      currentIsbnSort.collections = [clickedCollection];
      
      // Update UI
      document.querySelectorAll('.isbn-collection-badges-container .collection-badge').forEach(badge => {
        badge.classList.remove('active');
      });
      event.target.classList.add('active');
    }
  }
  
  // Reload data with new filters
  await loadIsbnDataWithFilters();
}



// Download ISBN data as CSV (visible 50 records)
function downloadIsbnDataAsCSV() {
  const table = document.getElementById('isbnResults');
  const rows = table.querySelectorAll('tbody tr');
  
  if (rows.length === 0) {
    alert('No data to download');
    return;
  }
  
  // Build CSV content
  const headers = ['item_barcode', 'catalog_flex_id', 'bib_marc_isbn'];
  let csv = headers.map(h => capitalizeHeader(h)).join(',') + '\n';
  
  rows.forEach(row => {
    const cells = row.querySelectorAll('td');
    const cellValues = Array.from(cells).map(cell => cell.textContent.trim());
    
    // Format barcode (col 0) and ISBN (col 2) with ="..." to force text in Excel
    const barcode = cellValues[0] === 'N/A' ? cellValues[0] : `="${cellValues[0]}"`;
    const flexId = cellValues[1] && cellValues[1].includes(',') ? `"${cellValues[1].replace(/"/g, '""')}"` : cellValues[1];
    const isbn = cellValues[2] === 'N/A' ? cellValues[2] : `="${cellValues[2]}"`;
    
    csv += [barcode, flexId, isbn].join(',') + '\n';
  });
  
  // Create blob and download
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  
  link.setAttribute('href', url);
  link.setAttribute('download', `isbn_data_visible_${new Date().toISOString().split('T')[0]}.csv`);
  link.style.visibility = 'hidden';
  
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// Download full ISBN data as CSV
async function downloadIsbnDataFullAsCSV() {
  const totalCount = parseInt(document.getElementById('isbnTotalCount').textContent.replace(/,/g, ''));
  
  if (totalCount === 0) {
    alert('No data to download');
    return;
  }
  
  // Show confirmation for large downloads
  const sizeMB = (totalCount * 150 / 1024 / 1024).toFixed(2); // Rough estimate: 150 bytes per record
  const confirmMsg = `This will download ${totalCount.toLocaleString()} records (approximately ${sizeMB} MB). Continue?`;
  
  if (!confirm(confirmMsg)) {
    return;
  }
  
  const btn = document.getElementById('downloadIsbnDataFullCsv');
  const originalText = btn.textContent;
  btn.textContent = 'Downloading...';
  btn.disabled = true;
  
  try {
    // Build filter parameters
    let filterParams = '';
    
    // Libraries
    if (!currentIsbnSort.libraries.includes('all')) {
      filterParams = `libraries=${currentIsbnSort.libraries.map(lib => encodeURIComponent(lib)).join(',')}`;
    }
    
    // Collections
    if (!currentIsbnSort.collections.includes('all')) {
      const collectionParams = `collections=${currentIsbnSort.collections.map(col => encodeURIComponent(col)).join(',')}`;
      filterParams = filterParams ? `${filterParams}&${collectionParams}` : collectionParams;
    }
    
    // Fetch all data with filters (no limit)
    const url = `/isbnLookup/all${filterParams ? '?' + filterParams : ''}`;
    const response = await fetch(url);
    const data = await response.json();
    
    // Build CSV content with all records
    const headers = ['item_barcode', 'catalog_flex_id', 'bib_marc_isbn'];
    let csv = headers.map(h => capitalizeHeader(h)).join(',') + '\n';
    
    data.forEach(item => {
      const barcode = item.item_barcode || 'N/A';
      const flexId = item.catalog_flex_id || 'N/A';
      const isbn = item.bib_marc_isbn || 'N/A';
      
      // Format barcode and ISBN with ="..." to force text format in Excel
      const formattedBarcode = barcode === 'N/A' ? barcode : `="${barcode}"`;
      const formattedIsbn = isbn === 'N/A' ? isbn : `="${isbn}"`;
      
      const rowData = [
        formattedBarcode,
        flexId.includes(',') ? `"${flexId.replace(/"/g, '""')}"` : flexId,
        formattedIsbn
      ];
      csv += rowData.join(',') + '\n';
    });
    
    // Create blob and download
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url2 = URL.createObjectURL(blob);
    
    link.setAttribute('href', url2);
    link.setAttribute('download', `isbn_data_full_${new Date().toISOString().split('T')[0]}.csv`);
    link.style.visibility = 'hidden';
    
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    
  } catch (error) {
    console.error('Error downloading full ISBN data:', error);
    alert('Error downloading data. See console for details.');
  } finally {
    btn.textContent = originalText;
    btn.disabled = false;
  }
}

// Display ISBN data in the table
function displayIsbnData(data) {
  const resultsBody = document.getElementById('isbnResultsBody');
  const resultsInfo = document.getElementById('isbnResultsInfo');
  
  // Clear existing content
  resultsBody.innerHTML = '';
  
  if (Array.isArray(data) && data.length > 0) {
    resultsInfo.textContent = `Showing ${data.length} of ${document.getElementById('isbnTotalCount').textContent} total records`;
    
    // Add rows to the table
    data.forEach(item => {
      const row = resultsBody.insertRow();
      
      // Add cells with database column names
      row.insertCell().textContent = item.item_barcode || 'N/A';
      row.insertCell().textContent = item.catalog_flex_id || 'N/A';
      row.insertCell().textContent = item.bib_marc_isbn || 'N/A';
    });
  } else {
    resultsInfo.textContent = 'No ISBN data available.';
  }
}

// Get Barcode Search data
async function loadBarcodeSearchData() {
  try {
    console.log("Loading Barcode Search data...");
    
    // Load filter badges first
    await loadBarcodeSearchLibraryBadges();
    await loadBarcodeSearchCollectionBadges();
    
    // Load data with current filters
    await loadBarcodeSearchDataWithFilters();
    
    // Mark as loaded
    barcodeSearchDataLoaded = true;
  } catch (error) {
    console.error('Error loading Barcode Search data:', error);
    document.getElementById('barcodeSearchResultsInfo').textContent = 'Error loading Barcode Search data. See console for details.';
  }
}

// Load Barcode Search data with current filter settings
async function loadBarcodeSearchDataWithFilters() {
  try {
    // Build filter parameters
    let filterParams = '';
    
    // Libraries
    if (!currentBarcodeSearchSort.libraries.includes('all')) {
      filterParams = `libraries=${currentBarcodeSearchSort.libraries.map(lib => encodeURIComponent(lib)).join(',')}`;
    }
    
    // Collections
    if (!currentBarcodeSearchSort.collections.includes('all')) {
      const collectionParams = `collections=${currentBarcodeSearchSort.collections.map(col => encodeURIComponent(col)).join(',')}`;
      filterParams = filterParams ? `${filterParams}&${collectionParams}` : collectionParams;
    }
    
    // Fetch count and unique stats with filters
    const countUrl = `/barcodeSearch/count${filterParams ? '?' + filterParams : ''}`;
    const countResponse = await fetch(countUrl);
    const countData = await countResponse.json();
    
    // Update the count displays
    document.getElementById('barcodeSearchTotalCount').textContent = countData.count || '0';
    document.getElementById('barcodeSearchUniqueBarcodes').textContent = countData.uniqueBarcodes || '0';
    document.getElementById('barcodeSearchUniqueSubjects').textContent = countData.uniqueSubjects || '0';
    
    // Fetch top 50 records with filters
    const dataUrl = `/barcodeSearch/all?limit=50${filterParams ? '&' + filterParams : ''}`;
    const dataResponse = await fetch(dataUrl);
    const data = await dataResponse.json();
    
    // Display the data
    displayBarcodeSearchData(data);
    
    // Update results info
    let filterInfo = 'Loading top 50 records';
    if (!currentBarcodeSearchSort.libraries.includes('all') || !currentBarcodeSearchSort.collections.includes('all')) {
      filterInfo += ' (filtered)';
    }
    document.getElementById('barcodeSearchResultsInfo').textContent = filterInfo + '...';
  } catch (error) {
    console.error('Error loading Barcode Search data with filters:', error);
    document.getElementById('barcodeSearchResultsInfo').textContent = 'Error loading Barcode Search data. See console for details.';
  }
}

// Load libraries for the Barcode Search filter badges
async function loadBarcodeSearchLibraryBadges() {
  try {
    const response = await fetch('/libraryData/libraries');
    const data = await response.json();
    
    const container = document.querySelector('.barcode-search-library-badges-container');
    
    // Keep the "All Libraries" badge and add library-specific badges
    const allBadge = container.querySelector('[data-library="all"]');
    container.innerHTML = '';
    container.appendChild(allBadge);
    
    // data is an array of strings, not objects
    data.forEach(libraryCode => {
      const badge = document.createElement('div');
      badge.className = 'library-badge';
      badge.setAttribute('data-library', libraryCode);
      badge.textContent = libraryCode;
      badge.addEventListener('click', handleBarcodeSearchLibraryBadgeClick);
      container.appendChild(badge);
    });
    
    // Re-attach click handler to "All" badge
    allBadge.addEventListener('click', handleBarcodeSearchLibraryBadgeClick);
  } catch (error) {
    console.error('Error loading Barcode Search library badges:', error);
  }
}

// Load collections for the Barcode Search filter badges
async function loadBarcodeSearchCollectionBadges() {
  try {
    const response = await fetch('/libraryData/collections');
    const data = await response.json();
    
    const container = document.querySelector('.barcode-search-collection-badges-container');
    
    // Keep the "All Collections" badge and add collection-specific badges
    const allBadge = container.querySelector('[data-collection="all"]');
    container.innerHTML = '';
    container.appendChild(allBadge);
    
    // data is an array of strings, not objects
    data.forEach(collectionCode => {
      const badge = document.createElement('div');
      badge.className = 'collection-badge';
      badge.setAttribute('data-collection', collectionCode);
      badge.textContent = collectionCode;
      badge.addEventListener('click', handleBarcodeSearchCollectionBadgeClick);
      container.appendChild(badge);
    });
    
    // Re-attach click handler to "All" badge
    allBadge.addEventListener('click', handleBarcodeSearchCollectionBadgeClick);
  } catch (error) {
    console.error('Error loading Barcode Search collection badges:', error);
  }
}

// Handle library badge click for Barcode Search section
async function handleBarcodeSearchLibraryBadgeClick(event) {
  const clickedLibrary = event.target.getAttribute('data-library');
  const isCtrlPressed = event.ctrlKey || event.metaKey;
  
  if (clickedLibrary === 'all') {
    // Reset to all libraries
    currentBarcodeSearchSort.libraries = ['all'];
    
    // Update UI
    document.querySelectorAll('.barcode-search-library-badges-container .library-badge').forEach(badge => {
      badge.classList.remove('active');
    });
    event.target.classList.add('active');
  } else {
    // Remove "All" from selection
    const allIndex = currentBarcodeSearchSort.libraries.indexOf('all');
    if (allIndex > -1) {
      currentBarcodeSearchSort.libraries = [];
      document.querySelector('.barcode-search-library-badges-container .library-badge[data-library="all"]').classList.remove('active');
    }
    
    if (isCtrlPressed) {
      // Multi-select mode
      const libIndex = currentBarcodeSearchSort.libraries.indexOf(clickedLibrary);
      if (libIndex > -1) {
        currentBarcodeSearchSort.libraries.splice(libIndex, 1);
        event.target.classList.remove('active');
      } else {
        currentBarcodeSearchSort.libraries.push(clickedLibrary);
        event.target.classList.add('active');
      }
      
      // If no libraries selected, reset to all
      if (currentBarcodeSearchSort.libraries.length === 0) {
        currentBarcodeSearchSort.libraries = ['all'];
        document.querySelector('.barcode-search-library-badges-container .library-badge[data-library="all"]').classList.add('active');
      }
    } else {
      // Single select mode
      currentBarcodeSearchSort.libraries = [clickedLibrary];
      
      // Update UI
      document.querySelectorAll('.barcode-search-library-badges-container .library-badge').forEach(badge => {
        badge.classList.remove('active');
      });
      event.target.classList.add('active');
    }
  }
  
  // Reload data with new filters
  await loadBarcodeSearchDataWithFilters();
  
  // Sync to shared state
  sharedFilterState.libraries = [...currentBarcodeSearchSort.libraries];
}

// Handle collection badge click for Barcode Search section
async function handleBarcodeSearchCollectionBadgeClick(event) {
  const clickedCollection = event.target.getAttribute('data-collection');
  const isCtrlPressed = event.ctrlKey || event.metaKey;
  
  if (clickedCollection === 'all') {
    // Reset to all collections
    currentBarcodeSearchSort.collections = ['all'];
    
    // Update UI
    document.querySelectorAll('.barcode-search-collection-badges-container .collection-badge').forEach(badge => {
      badge.classList.remove('active');
    });
    event.target.classList.add('active');
  } else {
    // Remove "All" from selection
    const allIndex = currentBarcodeSearchSort.collections.indexOf('all');
    if (allIndex > -1) {
      currentBarcodeSearchSort.collections = [];
      document.querySelector('.barcode-search-collection-badges-container .collection-badge[data-collection="all"]').classList.remove('active');
    }
    
    if (isCtrlPressed) {
      // Multi-select mode
      const colIndex = currentBarcodeSearchSort.collections.indexOf(clickedCollection);
      if (colIndex > -1) {
        currentBarcodeSearchSort.collections.splice(colIndex, 1);
        event.target.classList.remove('active');
      } else {
        currentBarcodeSearchSort.collections.push(clickedCollection);
        event.target.classList.add('active');
      }
      
      // If no collections selected, reset to all
      if (currentBarcodeSearchSort.collections.length === 0) {
        currentBarcodeSearchSort.collections = ['all'];
        document.querySelector('.barcode-search-collection-badges-container .collection-badge[data-collection="all"]').classList.add('active');
      }
    } else {
      // Single select mode
      currentBarcodeSearchSort.collections = [clickedCollection];
      
      // Update UI
      document.querySelectorAll('.barcode-search-collection-badges-container .collection-badge').forEach(badge => {
        badge.classList.remove('active');
      });
      event.target.classList.add('active');
    }
  }
  
  // Reload data with new filters
  await loadBarcodeSearchDataWithFilters();
  
  // Sync to shared state
  sharedFilterState.collections = [...currentBarcodeSearchSort.collections];
}

// Display Barcode Search data in the table
function displayBarcodeSearchData(data) {
  const resultsBody = document.getElementById('barcodeSearchResultsBody');
  const resultsInfo = document.getElementById('barcodeSearchResultsInfo');
  
  // Clear existing content
  resultsBody.innerHTML = '';
  
  if (Array.isArray(data) && data.length > 0) {
    resultsInfo.textContent = `Showing ${data.length} of ${document.getElementById('barcodeSearchTotalCount').textContent} total records`;
    
    // Add rows to the table
    data.forEach(item => {
      const row = resultsBody.insertRow();
      
      // Add cells with database column names
      row.insertCell().textContent = item.item_barcode || 'N/A';
      row.insertCell().textContent = item.subject || 'N/A';
    });
  } else {
    resultsInfo.textContent = 'No Barcode Search data available.';
  }
}

// Download Barcode Search data as CSV (visible 50 records)
function downloadBarcodeSearchDataAsCSV() {
  const table = document.getElementById('barcodeSearchResultsTable');
  const rows = table.querySelectorAll('tbody tr');
  
  if (rows.length === 0) {
    alert('No data to download');
    return;
  }
  
  // Build CSV content
  const headers = ['item_barcode', 'subject'];
  let csv = headers.map(h => capitalizeHeader(h)).join(',') + '\n';
  
  rows.forEach(row => {
    const cells = row.querySelectorAll('td');
    const cellValues = Array.from(cells).map(cell => cell.textContent.trim());
    
    // Format barcode (col 0) with ="..." to force text in Excel
    const barcode = cellValues[0] === 'N/A' ? cellValues[0] : `="${cellValues[0]}"`;
    const subject = cellValues[1] && cellValues[1].includes(',') ? `"${cellValues[1].replace(/"/g, '""')}"` : cellValues[1];
    
    csv += [barcode, subject].join(',') + '\n';
  });
  
  // Create blob and download
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  
  link.setAttribute('href', url);
  link.setAttribute('download', `barcode_search_data_visible_${new Date().toISOString().split('T')[0]}.csv`);
  link.style.visibility = 'hidden';
  
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// Download full Barcode Search data as CSV
async function downloadBarcodeSearchDataFullAsCSV() {
  const totalCount = parseInt(document.getElementById('barcodeSearchTotalCount').textContent.replace(/,/g, ''));
  
  if (totalCount === 0) {
    alert('No data to download');
    return;
  }
  
  // Show confirmation for large downloads
  const sizeMB = (totalCount * 100 / 1024 / 1024).toFixed(2); // Rough estimate: 100 bytes per record
  const confirmMsg = `This will download ${totalCount.toLocaleString()} records (approximately ${sizeMB} MB). Continue?`;
  
  if (!confirm(confirmMsg)) {
    return;
  }
  
  const btn = document.getElementById('downloadBarcodeSearchDataFullCsv');
  const originalText = btn.textContent;
  btn.textContent = 'Downloading...';
  btn.disabled = true;
  
  try {
    // Build filter parameters
    let filterParams = '';
    
    // Libraries
    if (!currentBarcodeSearchSort.libraries.includes('all')) {
      filterParams = `libraries=${currentBarcodeSearchSort.libraries.map(lib => encodeURIComponent(lib)).join(',')}`;
    }
    
    // Collections
    if (!currentBarcodeSearchSort.collections.includes('all')) {
      const collectionParams = `collections=${currentBarcodeSearchSort.collections.map(col => encodeURIComponent(col)).join(',')}`;
      filterParams = filterParams ? `${filterParams}&${collectionParams}` : collectionParams;
    }
    
    // Fetch all data with filters (no limit)
    const url = `/barcodeSearch/all${filterParams ? '?' + filterParams : ''}`;
    const response = await fetch(url);
    const data = await response.json();
    
    // Build CSV content with all records
    const headers = ['item_barcode', 'subject'];
    let csv = headers.map(h => capitalizeHeader(h)).join(',') + '\n';
    
    data.forEach(item => {
      const barcode = item.item_barcode || 'N/A';
      const subject = item.subject || 'N/A';
      
      // Format barcode with ="..." to force text in Excel
      const formattedBarcode = barcode === 'N/A' ? barcode : `="${barcode}"`;
      const formattedSubject = subject.includes(',') ? `"${subject.replace(/"/g, '""')}"` : subject;
      
      csv += [formattedBarcode, formattedSubject].join(',') + '\n';
    });
    
    // Create blob and download
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url2 = URL.createObjectURL(blob);
    
    link.setAttribute('href', url2);
    link.setAttribute('download', `barcode_search_data_full_${new Date().toISOString().split('T')[0]}.csv`);
    link.style.visibility = 'hidden';
    
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    
  } catch (error) {
    console.error('Error downloading full Barcode Search data:', error);
    alert('Error downloading data. See console for details.');
  } finally {
    btn.textContent = originalText;
    btn.disabled = false;
  }
}

// Load shared filter options for the Top Titles section.
async function loadLibrariesFilter() {
  const response = await fetch('/libraryData/libraries');
  if (!response.ok) {
    throw new Error(`Failed to load libraries (${response.status})`);
  }
  window.libraries = await response.json();
}

// Load shared filter options for the Top Titles section.
async function loadCollectionsFilter() {
  const response = await fetch('/libraryData/collections');
  if (!response.ok) {
    throw new Error(`Failed to load collections (${response.status})`);
  }
  window.collections = await response.json();
}

// Track current sort state for titles
let currentTitleSort = {
  sortBy: 'total_charges',
  sortOrder: 'DESC',
  libraries: ['all'],
  collections: ['all']
};

// Get top titles data
async function loadTopTitlesData() {
  try {
    console.log("Loading top titles data...");
    
    // First load the libraries and collections for the filter badges
    await loadLibrariesFilter();
    await loadCollectionsFilter();
    
    // Setup library filter badges for titles
    setupTitleLibraryBadges();
    setupTitleCollectionBadges();
    
    // Set up table header click handlers
    setupTitleTableSorting();
    
    // Load data with current sort settings
    await loadTopTitlesWithSort();
    
    // Mark as loaded
    topTitlesDataLoaded = true;
  } catch (error) {
    console.error('Error loading top titles data:', error);
    document.getElementById('titlesResultsInfo').textContent = 'Error loading top titles data. See console for details.';
  }
}

// Set up click handlers for sortable table headers
function setupTitleTableSorting() {
  const sortableHeaders = [
    { element: document.querySelector('#titlesResultsTable th:nth-child(3)'), sortBy: 'total_copies' },
    { element: document.querySelector('#titlesResultsTable th:nth-child(4)'), sortBy: 'total_charges' },
    { element: document.querySelector('#titlesResultsTable th:nth-child(5)'), sortBy: 'available_for_loan' },
    { element: document.querySelector('#titlesResultsTable th:nth-child(6)'), sortBy: 'percentage_available' },
    { element: document.querySelector('#titlesResultsTable th:nth-child(7)'), sortBy: 'total_annual_turnover' },
    { element: document.querySelector('#titlesResultsTable th:nth-child(8)'), sortBy: 'avg_annual_turnover' },
    { element: document.querySelector('#titlesResultsTable th:nth-child(9)'), sortBy: 'avg_price' }
  ];
  
  sortableHeaders.forEach(({ element, sortBy }) => {
    if (element) {
      element.setAttribute('data-sort', sortBy);
      element.style.cursor = 'pointer';
      element.style.userSelect = 'none';
      element.addEventListener('click', () => handleTitleTableHeaderClick(sortBy));
      
      // Add visual indicator that it's clickable
      element.classList.add('sortable-header');
    }
  });
  
  // Initial sort indicators
  updateTitleSortIndicators();
}

// Handle table header click for sorting titles
function handleTitleTableHeaderClick(sortBy) {
  // Toggle sort order if clicking the same column, otherwise default to DESC
  if (currentTitleSort.sortBy === sortBy) {
    currentTitleSort.sortOrder = currentTitleSort.sortOrder === 'DESC' ? 'ASC' : 'DESC';
  } else {
    currentTitleSort.sortBy = sortBy;
    currentTitleSort.sortOrder = 'DESC';
  }
  
  loadTopTitlesWithSort();
}

// Load top titles with current sort settings
async function loadTopTitlesWithSort() {
  try {
    const filterStatus = document.getElementById('titlesLibraryFilterStatus');
    filterStatus.textContent = 'Loading...';
    
    // Build URL with multi-selection support
    let url = `/libraryData/top-titles?limit=50&sortBy=${currentTitleSort.sortBy}&sortOrder=${currentTitleSort.sortOrder}`;
    
    // Add libraries parameter (comma-separated for multiple)
    if (!currentTitleSort.libraries.includes('all')) {
      url += `&libraries=${currentTitleSort.libraries.map(lib => encodeURIComponent(lib)).join(',')}`;
    }
    
    // Add collections parameter (comma-separated for multiple)
    if (!currentTitleSort.collections.includes('all')) {
      url += `&collections=${currentTitleSort.collections.map(col => encodeURIComponent(col)).join(',')}`;
    }
    
    const dataResponse = await fetch(url);
    const data = await dataResponse.json();
    
    // Handle both old and new response formats
    const titlesData = data.titles || data;
    const sortBy = data.sortBy || currentTitleSort.sortBy;
    const sortOrder = data.sortOrder || currentTitleSort.sortOrder;
    const libraries = data.libraries || currentTitleSort.libraries;
    const collections = data.collections || currentTitleSort.collections;
    const earliestDate = data.earliest_date;
    const latestDate = data.latest_date;
    const totalTitles = data.total_titles;
    
    // Update current sort state from response
    currentTitleSort.sortBy = sortBy;
    currentTitleSort.sortOrder = sortOrder;
    currentTitleSort.libraries = libraries;
    currentTitleSort.collections = collections;
    
    // Display the filtered and sorted data
    displayTopTitlesData(titlesData, libraries, collections, earliestDate, latestDate, totalTitles);
    
    // Update sort indicators
    updateTitleSortIndicators();
    
    filterStatus.textContent = '';
  } catch (error) {
    console.error('Error loading filtered titles:', error);
    document.getElementById('titlesLibraryFilterStatus').textContent = 'Error loading data';
  }
}

// Update sort indicators in table headers for titles
function updateTitleSortIndicators() {
  // Remove all existing sort indicators
  document.querySelectorAll('#titlesResultsTable .sort-indicator').forEach(indicator => {
    indicator.remove();
  });
  
  // Add sort indicator to current sort column
  const sortableHeaders = {
    'total_copies': 'Total Copies',
    'total_charges': 'Total Checkouts',
    'available_for_loan': 'Available for Loan',
    'percentage_available': 'Percentage Available',
    'total_annual_turnover': 'Total Annual Turnover',
    'avg_annual_turnover': 'Avg Annual Turnover',
    'avg_price': 'Avg Price'
  };
  
  Object.keys(sortableHeaders).forEach(field => {
    const headerCell = document.querySelector(`#titlesResultsTable [data-sort="${field}"]`);
    if (headerCell) {
      if (field === currentTitleSort.sortBy) {
        const indicator = document.createElement('span');
        indicator.className = 'sort-indicator';
        indicator.textContent = currentTitleSort.sortOrder === 'DESC' ? ' ↓' : ' ↑';
        headerCell.appendChild(indicator);
      }
    }
  });
}

// Display top titles data in the table
function displayTopTitlesData(data, selectedLibraries = ['all'], selectedCollections = ['all'], earliestDate = null, latestDate = null, totalTitles = 0) {
  const resultsBody = document.getElementById('titlesResultsBody');
  const resultsInfo = document.getElementById('titlesResultsInfo');
  const totalCountElement = document.getElementById('titlesTotalCount');
  const earliestDateElement = document.getElementById('titlesEarliestDate');
  const latestDateElement = document.getElementById('titlesLatestDate');
  
  // Update stat boxes
  totalCountElement.textContent = totalTitles.toString();
  
  if (earliestDate && latestDate) {
    const formatActivityDate = date => {
      const d = new Date(date);
      return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    };
    
    earliestDateElement.textContent = formatActivityDate(earliestDate);
    latestDateElement.textContent = formatActivityDate(latestDate);
    earliestDateElement.title = new Date(earliestDate).toLocaleDateString();
    latestDateElement.title = new Date(latestDate).toLocaleDateString();
  } else {
    earliestDateElement.textContent = 'N/A';
    latestDateElement.textContent = 'N/A';
  }
  
  // Clear existing content
  resultsBody.innerHTML = '';
  
  if (Array.isArray(data) && data.length > 0) {
    
    // Format filter text for display
    const libraryText = selectedLibraries.includes('all') ? 'all libraries' : 
                       selectedLibraries.length === 1 ? `library: ${selectedLibraries[0]}` :
                       `libraries: ${selectedLibraries.join(', ')}`;
    
    const collectionText = selectedCollections.includes('all') ? 'all collections' : 
                          selectedCollections.length === 1 ? `collection: ${selectedCollections[0]}` :
                          `collections: ${selectedCollections.join(', ')}`;
    
    const sortText = getTitleSortDisplayText();
    resultsInfo.textContent = `Showing top ${data.length} title/author entries ${sortText} (min 1 year data per copy) for ${libraryText}, ${collectionText}`;
    
    // Add rows to the table
    data.forEach(title => {
      const row = resultsBody.insertRow();
      
      // Format numbers for display
      const formatNumber = num => {
        if (!num || num === 0) return '0';
        return parseFloat(num).toFixed(1);
      };

      const formatCurrency = cost => {
        if (!cost || cost === 0) return '$0.00';
        return `$${parseFloat(cost).toFixed(2)}`;
      };

      const formatInteger = num => {
        if (!num || num === 0) return '0';
        return parseInt(num).toString();
      };

      const createPercentageBar = (percentage) => {
        const percent = parseFloat(percentage) || 0;
        const barClass = percent >= 75 ? 'high' : percent >= 50 ? 'medium' : percent >= 25 ? 'low' : 'very-low';
        
        return `
          <div class="percentage-container">
            <div class="percentage-bar ${barClass}" style="width: ${percent}%"></div>
            <span class="percentage-text">${percent.toFixed(1)}%</span>
          </div>
        `;
      };

      // Create cells for each column
      const titleCell = row.insertCell();
      if (title.catalog_title) {
        const titleLink = document.createElement('span');
        titleLink.textContent = title.catalog_title;
        titleLink.className = 'book-title-link';
        titleLink.style.cursor = 'pointer';
        titleLink.addEventListener('click', () => {
          loadTitleDetails(title.catalog_title);
        });
        titleCell.appendChild(titleLink);
      } else {
        titleCell.textContent = 'Unknown';
      }

      const authorCell = row.insertCell();
      if (title.catalog_author) {
        const authorLink = document.createElement('span');
        authorLink.textContent = title.catalog_author;
        authorLink.className = 'book-author-link';
        authorLink.style.cursor = 'pointer';
        authorLink.addEventListener('click', () => {
          loadAuthorDetails(title.catalog_author);
        });
        authorCell.appendChild(authorLink);
      } else {
        authorCell.textContent = 'Unknown Author';
      }

      const otherCells = [
        formatInteger(title.total_copies),
        formatInteger(title.total_charges),
        formatInteger(title.available_for_loan),
        `<div class="percentage-cell">${createPercentageBar(title.percentage_available)}</div>`,
        formatCurrency(title.total_annual_turnover),
        formatNumber(title.avg_annual_turnover),
        formatCurrency(title.avg_price)
      ];

      otherCells.forEach((cellContent, index) => {
        const cell = row.insertCell();
        if (index === 3) {
          cell.innerHTML = cellContent;
        } else {
          cell.textContent = cellContent;
        }
      });
    });
  } else {
    resultsInfo.textContent = 'No titles found matching the current filters.';
  }
}

// Get display text for title sort
function getTitleSortDisplayText() {
  const sortDisplayNames = {
    'total_copies': 'by total copies',
    'total_charges': 'by total checkouts',
    'available_for_loan': 'by available for loan',
    'percentage_available': 'by percentage available',
    'total_annual_turnover': 'by total annual turnover',
    'avg_annual_turnover': 'by average annual turnover',
    'avg_price': 'by average price'
  };
  
  return sortDisplayNames[currentTitleSort.sortBy] || 'by total checkouts';
}

// Setup library badges for titles section
function setupTitleLibraryBadges() {
  const container = document.querySelector('.titles-library-badges-container');
  if (!container) return;
  
  // Keep the "All Libraries" badge and add library badges
  libraries.forEach(lib => {
    const badge = document.createElement('div');
    badge.className = 'library-badge';
    badge.setAttribute('data-library', lib);
    badge.textContent = lib;
    badge.addEventListener('click', handleTitleLibraryClick);
    container.appendChild(badge);
  });
}

// Setup collection badges for titles section
function setupTitleCollectionBadges() {
  const container = document.querySelector('.titles-collection-badges-container');
  if (!container) return;
  
  // Keep the "All Collections" badge and add collection badges
  collections.forEach(col => {
    const badge = document.createElement('div');
    badge.className = 'collection-badge';
    badge.setAttribute('data-collection', col);
    badge.textContent = col;
    badge.addEventListener('click', handleTitleCollectionClick);
    container.appendChild(badge);
  });
}

// Handle library badge click for titles
async function handleTitleLibraryClick(event) {
  const clickedBadge = event.target;
  const selectedLibrary = clickedBadge.getAttribute('data-library');
  const filterStatus = document.getElementById('titlesLibraryFilterStatus');
  const isCtrlClick = event.ctrlKey || event.metaKey;
  
  if (!isCtrlClick) {
    // Normal click - single selection
    document.querySelectorAll('.titles-library-badges-container .library-badge').forEach(badge => {
      badge.classList.remove('active');
    });
    
    if (selectedLibrary === 'all') {
      currentTitleSort.libraries = ['all'];
    } else {
      currentTitleSort.libraries = [selectedLibrary];
    }
    
    clickedBadge.classList.add('active');
  } else {
    // Ctrl+Click - multi-selection
    if (selectedLibrary === 'all') {
      if (currentTitleSort.libraries.includes('all')) {
        currentTitleSort.libraries = currentTitleSort.libraries.filter(lib => lib !== 'all');
      }
      
      if (currentTitleSort.libraries.length === 0 || currentTitleSort.libraries.includes('all')) {
        currentTitleSort.libraries = ['all'];
        document.querySelectorAll('.titles-library-badges-container .library-badge').forEach(badge => {
          badge.classList.remove('active');
        });
        document.querySelector('[data-library="all"]').classList.add('active');
      }
    } else {
      if (currentTitleSort.libraries.includes('all')) {
        currentTitleSort.libraries = [];
        document.querySelectorAll('.titles-library-badges-container .library-badge').forEach(badge => {
          badge.classList.remove('active');
        });
      }
      
      if (clickedBadge.classList.contains('active')) {
        currentTitleSort.libraries = currentTitleSort.libraries.filter(lib => lib !== selectedLibrary);
        clickedBadge.classList.remove('active');
      } else {
        currentTitleSort.libraries.push(selectedLibrary);
        clickedBadge.classList.add('active');
      }
      
      if (currentTitleSort.libraries.length === 0) {
        currentTitleSort.libraries = ['all'];
        document.querySelector('.titles-library-badges-container [data-library="all"]').classList.add('active');
      }
    }
  }
  
  filterStatus.textContent = 'Loading...';
  await loadTopTitlesWithSort();
  filterStatus.textContent = '';
}

// Handle collection badge click for titles
async function handleTitleCollectionClick(event) {
  const clickedBadge = event.target;
  const selectedCollection = clickedBadge.getAttribute('data-collection');
  const filterStatus = document.getElementById('titlesCollectionFilterStatus');
  const isCtrlClick = event.ctrlKey || event.metaKey;
  
  if (!isCtrlClick) {
    // Normal click - single selection
    document.querySelectorAll('.titles-collection-badges-container .collection-badge').forEach(badge => {
      badge.classList.remove('active');
    });
    
    if (selectedCollection === 'all') {
      currentTitleSort.collections = ['all'];
    } else {
      currentTitleSort.collections = [selectedCollection];
    }
    
    clickedBadge.classList.add('active');
  } else {
    // Ctrl+Click - multi-selection
    if (selectedCollection === 'all') {
      if (currentTitleSort.collections.includes('all')) {
        currentTitleSort.collections = currentTitleSort.collections.filter(col => col !== 'all');
      }
      
      if (currentTitleSort.collections.length === 0 || currentTitleSort.collections.includes('all')) {
        currentTitleSort.collections = ['all'];
        document.querySelectorAll('.titles-collection-badges-container .collection-badge').forEach(badge => {
          badge.classList.remove('active');
        });
        document.querySelector('[data-collection="all"]').classList.add('active');
      }
    } else {
      if (currentTitleSort.collections.includes('all')) {
        currentTitleSort.collections = [];
        document.querySelectorAll('.titles-collection-badges-container .collection-badge').forEach(badge => {
          badge.classList.remove('active');
        });
      }
      
      if (clickedBadge.classList.contains('active')) {
        currentTitleSort.collections = currentTitleSort.collections.filter(col => col !== selectedCollection);
        clickedBadge.classList.remove('active');
      } else {
        currentTitleSort.collections.push(selectedCollection);
        clickedBadge.classList.add('active');
      }
      
      if (currentTitleSort.collections.length === 0) {
        currentTitleSort.collections = ['all'];
        document.querySelector('.titles-collection-badges-container [data-collection="all"]').classList.add('active');
      }
    }
  }
  
  filterStatus.textContent = 'Loading...';
  await loadTopTitlesWithSort();
  filterStatus.textContent = '';
}

// Add event listener for CSV upload button
const updateFromCsvBtn = document.getElementById('updateFromCsvBtn');
if (updateFromCsvBtn) {
  updateFromCsvBtn.addEventListener('click', function() {
    // Trigger the hidden file input
    const csvInput = document.getElementById('csvFileInput');
    if (csvInput) {
      csvInput.click();
    }
  });
}

// Handle file selection
const csvFileInput = document.getElementById('csvFileInput');
if (csvFileInput) {
csvFileInput.addEventListener('change', function(event) {
  const file = event.target.files[0];
  if (!file) return;
  
  const uploadStatus = document.getElementById('uploadStatus');
  uploadStatus.textContent = 'Reading file...';
  
  // Check file extension to determine how to process it
  const fileExt = file.name.split('.').pop().toLowerCase();
  
  if (fileExt === 'csv') {
    // Handle CSV
    const reader = new FileReader();
    
    reader.onload = function(e) {
      const csvContent = e.target.result;
      uploadStatus.textContent = 'Processing CSV data...';
      
      // Parse CSV
      const records = parseCSV(csvContent);

      
      
      if (records.length === 0) {
        uploadStatus.textContent = 'Error: No valid data found in CSV file';
        return;
      }
      
      // Upload to server
      uploadCSVData(records);
    };
    
    reader.onerror = function() {
      uploadStatus.textContent = 'Error reading file';
    };
    
    reader.readAsText(file);
  } else if (fileExt === 'xlsx' || fileExt === 'xls') {
    // Handle Excel files
    const reader = new FileReader();
    
    reader.onload = function(e) {
      try {
        uploadStatus.textContent = 'Processing Excel data...';
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: 'array' });
        
        // Get the first sheet
        const firstSheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[firstSheetName];
        
        // Convert to JSON with raw: true to preserve ISBN values as strings
        const records = XLSX.utils.sheet_to_json(worksheet, { raw: true });

        records.forEach(record => {
          if (record.Item_Created_Date)
            record.Item_Created_Date = excelDateToISO(record.Item_Created_Date);
          if (record.Item_Last_Activity_Date)
            record.Item_Last_Activity_Date = excelDateToISO(record.Item_Last_Activity_Date);
        });
        
        if (records.length === 0) {
          uploadStatus.textContent = 'Error: No valid data found in Excel file';
          return;
        }
        
        // Check for required fields
        if (!records[0].hasOwnProperty('Bib_Marc_ISBN') || 
            !records[0].hasOwnProperty('Item_Barcode') || 
            !records[0].hasOwnProperty('Catalog_Flex_Id')) {
          uploadStatus.textContent = 'Error: Excel file must contain columns: Bib_Marc_ISBN, Item_Barcode, Catalog_Flex_Id';
          return;
        }
        
        // Upload to server
        uploadCSVData(records);
      } catch (error) {
        console.error('Error processing Excel file:', error);
        uploadStatus.textContent = 'Error processing Excel file. See console for details.';
      }
    };
    
    reader.onerror = function() {
      uploadStatus.textContent = 'Error reading file';
    };
    
    reader.readAsArrayBuffer(file);
  } else {
    uploadStatus.textContent = 'Error: Unsupported file format. Please use .csv, .xlsx, or .xls files.';
  }
});
}

// Enhanced CSV parser that handles multiple formats
function parseCSVLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;
  let i = 0;
  
  while (i < line.length) {
    const char = line[i];
    const nextChar = line[i + 1];
    
    if (char === '"') {
      if (!inQuotes) {
        // Start of quoted section
        inQuotes = true;
      } else if (nextChar === '"') {
        // Escaped quote (double quote)
        current += '"';
        i++; // Skip next quote
      } else {
        // End of quoted section
        inQuotes = false;
      }
    } else if (char === ',' && !inQuotes) {
      // Field separator outside quotes
      result.push(current.trim());
      current = '';
    } else {
      // Regular character
      current += char;
    }
    i++;
  }
  
  // Add the last field
  result.push(current.trim());
  return result;
}

// Robust CSV parser that handles multiple formats
function parseCSVContent(csvContent) {
  // Normalize line endings
  const normalizedContent = csvContent.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  
  // Split into lines and filter out empty ones
  const lines = normalizedContent.split('\n').filter(line => line.trim() !== '');
  
  if (lines.length < 2) return []; // Need at least header + 1 data row
  
  // Find the actual header row by looking for required fields
  let headerRowIndex = -1;
  let headers = [];
  
  // Try to find the header row by checking for known required fields
  for (let i = 0; i < Math.min(5, lines.length); i++) { // Check first 5 lines maximum
    const testHeaders = parseCSVLine(lines[i]);
    
    // Handle case where entire row is wrapped in quotes
    let actualHeaders = testHeaders;
    if (testHeaders.length === 1 && testHeaders[0].includes(',')) {
      actualHeaders = parseCSVLine(testHeaders[0]);
    }
    
    // Clean up headers (remove any remaining quotes)
    actualHeaders = actualHeaders.map(header => header.replace(/^["']|["']$/g, '').trim());
    
    // Check if this looks like a header row by looking for required fields
    const hasRequiredFields = actualHeaders.some(header => 
      header.includes('Item_Library_Code') || 
      header.includes('Item_Barcode') || 
      header.includes('Bib_Marc_ISBN') ||
      header.includes('Catalog_Flex_Id')
    );
    
    if (hasRequiredFields) {
      headerRowIndex = i;
      headers = actualHeaders;
      console.log(`Found header row at line ${i + 1}:`, headers);
      break;
    } else {
      console.log(`Skipping junk row ${i + 1}:`, actualHeaders.slice(0, 3).join(', ') + '...');
    }
  }
  
  // If no header row found, fall back to first line
  if (headerRowIndex === -1) {
    console.log('No clear header row found, using first line as headers');
    headerRowIndex = 0;
    headers = parseCSVLine(lines[0]);
    
    // Handle case where entire header row is wrapped in quotes
    if (headers.length === 1 && headers[0].includes(',')) {
      headers = parseCSVLine(headers[0]);
    }
    
    // Clean up headers (remove any remaining quotes)
    headers = headers.map(header => header.replace(/^["']|["']$/g, '').trim());
  }
  
  console.log('Final parsed headers:', headers);
  
  // Parse data rows starting after the header row
  const records = [];
  for (let i = headerRowIndex + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue; // Skip empty lines
    
    let values = parseCSVLine(line);
    
    // Handle case where entire row is wrapped in quotes
    if (values.length === 1 && values[0].includes(',')) {
      // Try parsing the content inside the quotes
      const rowContent = values[0];
      values = parseCSVLine(rowContent);
    }
    
    // Clean up values (remove any remaining quotes)
    values = values.map(value => value.replace(/^["']|["']$/g, '').trim());
    
    // Skip rows that don't have the expected number of columns
    if (values.length !== headers.length) {
      console.warn(`Warning: Row ${i+1} has ${values.length} columns but expected ${headers.length}. Row content: ${line.substring(0, 100)}...`);
      
      // Try to handle rows with fewer columns by padding with empty values
      while (values.length < headers.length) {
        values.push('');
      }
      
      // If still doesn't match, skip this row
      if (values.length !== headers.length) {
        continue;
      }
    }
    
    // Create record object
    const record = {};
    headers.forEach((header, index) => {
      record[header] = values[index] || '';
    });
    
    records.push(record);
  }
  
  return records;
}

// Parse CSV content into array of objects - Updated for better robustness
function parseCSV(csvContent) {
  try {
    const records = parseCSVContent(csvContent);
    
    if (records.length === 0) {
      console.error('No records found in CSV');
      return [];
    }
    
    // Check for required fields - Keep uppercase in the CSV check since that's what users will upload
    const firstRecord = records[0];
    const availableFields = Object.keys(firstRecord);
    
    console.log('Available fields in CSV:', availableFields);
    
    const requiredFields = ['Bib_Marc_ISBN', 'Item_Barcode', 'Catalog_Flex_Id'];
    const missingFields = requiredFields.filter(field => !availableFields.includes(field));
    
    if (missingFields.length > 0) {
      alert(`CSV file must contain columns: ${requiredFields.join(', ')}\n\nFound columns: ${availableFields.join(', ')}\n\nMissing: ${missingFields.join(', ')}`);
      return [];
    }
    
    console.log(`Successfully parsed ${records.length} records from CSV`);
    return records;
    
  } catch (error) {
    console.error('Error parsing CSV:', error);
    alert('Error parsing CSV file. Please check the file format and try again.');
    return [];
  }
}

// Parse Library CSV content into array of objects — moved to library-upload.js
// Thin shim so any remaining callers in this file still work.
function parseLibraryCSV(csvContent) {
  return LibraryUpload.parseLibraryCSV(csvContent);
}

// Upload CSV data to server
// Upload CSV data to server
async function uploadCSVData(records) {
  const uploadStatus = document.getElementById('uploadStatus');
  const progressContainer = document.getElementById('isbnProgressContainer');
  const progressFill = document.getElementById('isbnProgressFill');
  const progressText = document.getElementById('isbnProgressText');
  
  // Configure chunk size - adjust based on your dataset and network
  const chunkSize = 4000;
  const totalRecords = records.length;
  const chunks = [];
  
  // Split records into manageable chunks
  for (let i = 0; i < totalRecords; i += chunkSize) {
    chunks.push(records.slice(i, i + chunkSize));
  }
  
  uploadStatus.textContent = `Preparing ${totalRecords} records in ${chunks.length} chunks...`;
  
  // Show progress bar
  progressContainer.style.display = 'flex';
  progressFill.style.width = '0%';
  progressText.textContent = '0%';
  
  try {
    // Set a longer timeout controller
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 600000); // 10-minute timeout for larger uploads
    
    // Update to "processing" state
    progressFill.style.width = '5%';
    progressText.textContent = '5%';
    uploadStatus.textContent = 'Processing data...';
    
    // Allow UI to update before continuing
    await new Promise(resolve => setTimeout(resolve, 100));
    
    const startTime = new Date();
    let uploadedRecords = 0;
    
    // Process each chunk sequentially
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const isFirstChunk = i === 0;
      const isLastChunk = i === chunks.length - 1;
      
      // Calculate and update progress
      const chunkStartProgress = 5 + Math.floor((i / chunks.length) * 90);
      progressFill.style.width = `${chunkStartProgress}%`;
      progressText.textContent = `${chunkStartProgress}%`;
      uploadStatus.textContent = `Uploading chunk ${i+1} of ${chunks.length} (${chunk.length} records)...`;
      
      // Make the API call for this chunk
      try {
        const response = await fetch('/isbnLookup/upload-csv', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ 
            records: chunk,
            isFirstChunk,
            isLastChunk,
            chunkIndex: i,
            totalChunks: chunks.length
          }),
          signal: controller.signal
        });
        
        if (!response.ok) {
          throw new Error(`Server error: ${response.status}`);
        }
        
        const result = await response.json();
        
        if (!result.success) {
          throw new Error(result.error || 'Unknown server error');
        }
        
        // Track progress
        uploadedRecords += chunk.length;
        const progressPercent = 5 + Math.floor((uploadedRecords / totalRecords) * 90);
        progressFill.style.width = `${progressPercent}%`;
        progressText.textContent = `${progressPercent}%`;
        uploadStatus.textContent = `Processed ${uploadedRecords} of ${totalRecords} records (${Math.round((uploadedRecords/totalRecords)*100)}%)...`;
        
      } catch (chunkError) {
        console.error(`Error uploading chunk ${i+1}:`, chunkError);
        throw new Error(`Failed on chunk ${i+1}: ${chunkError.message}`);
      }
      
      // Small delay between chunks to prevent overwhelming the server
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    
    const endTime = new Date();
    const elapsedSeconds = Math.round((endTime - startTime) / 1000);
    
    // Clear the timeout
    clearTimeout(timeoutId);
    
    // Show complete
    progressFill.style.width = '100%';
    progressText.textContent = '100%';
    uploadStatus.textContent = `Success! ${totalRecords} records uploaded in ${elapsedSeconds} seconds.`;
    
    // Hide progress bar after a delay
    setTimeout(() => {
      progressContainer.style.display = 'none';
    }, 3000);
    
    // Reload the ISBN data to show the changes
    loadIsbnData();
    
  } catch (error) {
    // Show error state
    progressFill.style.backgroundColor = '#e74c3c';
    progressFill.style.width = '100%';
    progressText.textContent = 'Error';
    
    if (error.name === 'AbortError') {
      uploadStatus.textContent = 'Upload timed out. Try with fewer records or smaller chunks.';
    } else {
      console.error('Upload error:', error);
      uploadStatus.textContent = `Error: ${error.message}`;
    }
  }
}

// Library upload handlers are in library-upload.js (LibraryUpload.setup() called below)

// Add event listener for SharePoint upload buttons - Updated for hardcoded paths
const updateFromSharePointBtn = document.getElementById('updateFromSharePointBtn');
if (updateFromSharePointBtn) {
  updateFromSharePointBtn.addEventListener('click', function() {
    handleSharePointUpload('isbn');
  });
}

const updateLibraryFromSharePointBtn = document.getElementById('updateLibraryFromSharePointBtn');
if (updateLibraryFromSharePointBtn) {
  updateLibraryFromSharePointBtn.addEventListener('click', function() {
    handleSharePointUpload('library');
  });
}

// Handle SharePoint file upload - Updated to use dataType instead of fileName
async function handleSharePointUpload(dataType) {
  const uploadStatus = dataType === 'isbn' ? 
    document.getElementById('uploadStatus') : 
    document.getElementById('libraryUploadStatus');
  
  const progressContainer = dataType === 'isbn' ? 
    document.getElementById('isbnProgressContainer') : 
    document.getElementById('libraryProgressContainer');
  
  try {
    const fileTypeText = dataType === 'isbn' ? 'ISBN data' : 'library book data';
    uploadStatus.textContent = `Connecting to SharePoint and downloading ${fileTypeText}...`;
    
    // Request file from SharePoint via our server using dataType
    const response = await fetch('/api/sharepoint/download', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ 
        dataType: dataType
      })
    });
    
    if (!response.ok) {
      throw new Error(`SharePoint download failed: ${response.status}`);
    }
    
    const result = await response.json();
    
    if (!result.success) {
      throw new Error(result.error || 'Unknown SharePoint error');
    }
    
    uploadStatus.textContent = `Processing ${result.fileName} from SharePoint...`;
    
    // Parse the file content based on type - all files are CSV
    let records = [];
    if (dataType === 'isbn') {
      records = parseCSV(result.content);
    } else {
      records = parseLibraryCSV(result.content);
    }
    
    if (records.length === 0) {
      uploadStatus.textContent = 'Error: No valid data found in SharePoint file';
      return;
    }
    
    uploadStatus.textContent = `Found ${records.length} records. Starting upload...`;
    
    // Use existing upload functions
    if (dataType === 'isbn') {
      await uploadCSVData(records);
    } else {
      const autoClassify = document.getElementById('autoClassifyAfterUpload')?.checked ?? false;
      await LibraryUpload.upload(records, { autoClassify });
    }
    
  } catch (error) {
    console.error('SharePoint upload error:', error);
    uploadStatus.textContent = `SharePoint upload failed: ${error.message}`;
  }
}
// ===== BARCODE SEARCH DATA UPLOAD HANDLERS =====

// Add event listener for barcode CSV upload button
document.getElementById('updateBarcodeFromCsvBtn').addEventListener('click', function() {
  document.getElementById('barcodeDataFileInput').click();
});

// Handle barcode file selection
document.getElementById('barcodeDataFileInput').addEventListener('change', function(event) {
  const file = event.target.files[0];
  if (!file) return;
  
  const uploadStatus = document.getElementById('barcodeSearchUploadStatus');
  uploadStatus.textContent = 'Reading file...';
  
  const fileExt = file.name.split('.').pop().toLowerCase();
  
  if (fileExt === 'csv') {
    const reader = new FileReader();
    
    reader.onload = function(e) {
      const csvContent = e.target.result;
      uploadStatus.textContent = 'Processing CSV data...';
      
      // Parse CSV for barcode data (item_barcode, subject)
      try {
        const records = parseCSVContent(csvContent);
        
        if (records.length === 0) {
          uploadStatus.textContent = 'Error: No valid data found in CSV file';
          return;
        }
        
        // Validate barcode-specific fields
        const firstRecord = records[0];
        const keys = Object.keys(firstRecord);
        const hasBarcodeField = keys.some(k => k.toLowerCase().includes('barcode') || k === 'item_barcode');
        const hasSubjectField = keys.some(k => k.toLowerCase().includes('subject') || k === 'subject');
        
        if (!hasBarcodeField || !hasSubjectField) {
          uploadStatus.textContent = 'Error: CSV must contain columns: item_barcode and subject';
          return;
        }
        
        // Upload to server
        uploadBarcodeData(records);
      } catch (error) {
        console.error('Error parsing CSV:', error);
        uploadStatus.textContent = 'Error parsing CSV file';
      }
    };
    
    reader.onerror = function() {
      uploadStatus.textContent = 'Error reading file';
    };
    
    reader.readAsText(file);
  } else if (fileExt === 'xlsx' || fileExt === 'xls') {
    const reader = new FileReader();
    
    reader.onload = function(e) {
      try {
        uploadStatus.textContent = 'Processing Excel data...';
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: 'array' });
        
        const firstSheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[firstSheetName];
        const records = XLSX.utils.sheet_to_json(worksheet, { raw: true });
        
        if (records.length === 0) {
          uploadStatus.textContent = 'Error: No valid data found in Excel file';
          return;
        }
        
        // Check for required fields for barcode search table
        const firstRecord = records[0];
        const keys = Object.keys(firstRecord);
        const hasBarcodeField = keys.some(k => 
          k === 'item_barcode' || k === 'Item_Barcode' || k.toLowerCase().includes('barcode')
        );
        const hasSubjectField = keys.some(k => 
          k === 'subject' || k === 'Subject' || k.toLowerCase().includes('subject')
        );
        
        if (!hasBarcodeField || !hasSubjectField) {
          uploadStatus.textContent = 'Error: Excel file must contain columns: item_barcode and subject';
          return;
        }
        
        uploadBarcodeData(records);
      } catch (error) {
        console.error('Error processing Excel file:', error);
        uploadStatus.textContent = 'Error processing Excel file. See console for details.';
      }
    };
    
    reader.onerror = function() {
      uploadStatus.textContent = 'Error reading file';
    };
    
    reader.readAsArrayBuffer(file);
  } else {
    uploadStatus.textContent = 'Error: Unsupported file format. Please use .csv, .xlsx, or .xls files.';
  }
});

// Upload barcode data to server
async function uploadBarcodeData(records) {
  const uploadStatus = document.getElementById('barcodeSearchUploadStatus');
  const progressContainer = document.getElementById('barcodeSearchProgressContainer');
  const progressFill = document.getElementById('barcodeSearchProgressFill');
  const progressText = document.getElementById('barcodeSearchProgressText');
  
  uploadStatus.textContent = `Preparing ${records.length} barcode records...`;
  progressContainer.style.display = 'flex';
  progressFill.style.width = '0%';
  progressText.textContent = '0%';
  
  try {
    const startTime = new Date();
    
    progressFill.style.width = '50%';
    progressText.textContent = '50%';
    uploadStatus.textContent = 'Uploading barcode data...';
    
    // Convert records to CSV format for API
    const headers = Object.keys(records[0]);
    const csvLines = [headers.join(',')];
    records.forEach(record => {
      const values = headers.map(h => {
        const value = record[h] || '';
        // Escape values with quotes if they contain commas or quotes
        if (String(value).includes(',') || String(value).includes('"')) {
          return `"${String(value).replace(/"/g, '""')}"`;
        }
        return value;
      });
      csvLines.push(values.join(','));
    });
    const csvContent = csvLines.join('\n');
    
    const response = await fetch('/api/barcode/upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ csvContent })
    });
    
    if (!response.ok) {
      throw new Error(`Server error: ${response.status}`);
    }
    
    const result = await response.json();
    
    if (!result.success) {
      throw new Error(result.error || 'Unknown server error');
    }
    
    const endTime = new Date();
    const elapsedSeconds = Math.round((endTime - startTime) / 1000);
    
    progressFill.style.width = '100%';
    progressText.textContent = '100%';
    uploadStatus.textContent = `Success! ${result.recordsProcessed} barcode records uploaded in ${elapsedSeconds} seconds.`;
    
    setTimeout(() => {
      progressContainer.style.display = 'none';
    }, 3000);
    
    // Reload the barcode data to show the changes
    loadBarcodeSearchData();
    
  } catch (error) {
    progressFill.style.backgroundColor = '#e74c3c';
    progressFill.style.width = '100%';
    progressText.textContent = 'Error';
    
    console.error('Upload error:', error);
    uploadStatus.textContent = `Error: ${error.message}`;
  }
}


// ============================================
// ITEM DETAILS FUNCTIONALITY
// ============================================

// Navigate to the standalone item details page for a specific barcode
function loadItemDetails(barcode, updateUrl = true) {
  if (!barcode) {
    console.error('No barcode provided');
    return;
  }
  const detailsUrl = `/item-details.html?barcode=${encodeURIComponent(barcode)}`;
  window.location.href = detailsUrl;
}

// Display item details in the details section
function displayItemDetails(data, bisacData, geoData) {
  const { book, isbns, subjects, barcode, hasIsbnData, hasSubjectData } = data;

  // Hide placeholder message and show data
  document.getElementById('barcodeDetailsContent').style.display = 'none';
  document.getElementById('barcodeDetailsData').style.display = 'block';
  
  // Update summary stats
  document.getElementById('detailsBarcode').textContent = barcode;
  document.getElementById('detailsLibrary').textContent = book.item_library_code || 'N/A';
  
  const statusElement = document.getElementById('detailsStatus');
  const statusClass = book.item_status === 'AVAILABLE' ? 'status-available' : 
                     book.item_status === 'ON-LOAN' ? 'status-on-loan' : 
                     book.item_status === 'MISSING' ? 'status-missing' : 
                     book.item_status === 'LOST-ASSUM' ? 'status-lost' : '';
  statusElement.innerHTML = `<span class="status-badge ${statusClass}">${book.item_status || 'N/A'}</span>`;

  const activityElement = document.getElementById('detailsActivityRange');
  const createdDate = book.item_created_date ? new Date(book.item_created_date) : null;
  const lastActivityDate = book.item_last_activity_date ? new Date(book.item_last_activity_date) : null;
  const formatActivityDate = date => date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

  if (createdDate && !Number.isNaN(createdDate.getTime()) && lastActivityDate && !Number.isNaN(lastActivityDate.getTime())) {
    activityElement.textContent = `${formatActivityDate(createdDate)} - ${formatActivityDate(lastActivityDate)}`;
    activityElement.title = `Active from ${createdDate.toLocaleDateString()} to ${lastActivityDate.toLocaleDateString()}`;
  } else if (createdDate && !Number.isNaN(createdDate.getTime())) {
    activityElement.textContent = `${formatActivityDate(createdDate)} -`;
    activityElement.title = `Active from ${createdDate.toLocaleDateString()}`;
  } else if (lastActivityDate && !Number.isNaN(lastActivityDate.getTime())) {
    activityElement.textContent = `- ${formatActivityDate(lastActivityDate)}`;
    activityElement.title = `Active through ${lastActivityDate.toLocaleDateString()}`;
  } else {
    activityElement.textContent = 'N/A';
    activityElement.title = 'No activity data available';
  }
  
  // Setup copy link button
  const copyLinkBtn = document.getElementById('copyLinkBtn');
  copyLinkBtn.onclick = function() {
    const url = `${window.location.origin}${window.location.pathname}?barcode=${encodeURIComponent(barcode)}`;
    navigator.clipboard.writeText(url).then(() => {
      const originalText = copyLinkBtn.innerHTML;
      copyLinkBtn.textContent = 'Copied';
      copyLinkBtn.style.backgroundColor = 'var(--accent-primary)';
      setTimeout(() => {
        copyLinkBtn.innerHTML = originalText;
        copyLinkBtn.style.backgroundColor = '';
      }, 2000);
    }).catch(err => {
      console.error('Failed to copy:', err);
      alert('Failed to copy link. Please copy manually: ' + url);
    });
  };
  
  // Display book information table
  displayBookInformation(book);
  
  // Display ISBN data
  displayIsbnInformation(isbns, hasIsbnData);
  
  // Display subject data
  displaySubjectInformation(subjects, hasSubjectData);

  // Display BISAC classification
  displayBisacInformation(bisacData, barcode);

  // Display geographic location
  displayGeographicInformation(geoData, barcode);
}

// Display book information in a two-column table
function displayBookInformation(book) {
  const tbody = document.getElementById('detailsBookBody');
  tbody.innerHTML = '';
  
  const formatDate = date => {
    if (!date) return 'N/A';
    const d = new Date(date);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${day}/${month}/${year}`;
  };

  const formatCost = cost => {
    if (!cost || cost === 0) return '$0.00';
    return `$${parseFloat(cost).toFixed(2)}`;
  };

  const formatTurnover = turnover => {
    if (!turnover || turnover === 0) return '0 charges/year';
    return `${parseFloat(turnover).toFixed(1)} charges/year`;
  };
  
  // Define the fields to display
  const fields = [
    { label: 'Title', value: book.catalog_title || 'N/A' },
    { label: 'Author', value: book.catalog_author || 'N/A' },
    { label: 'Call Number', value: book.item_call_number || 'N/A' },
    { label: 'Collection', value: book.item_collection || 'N/A' },
    { label: 'Type', value: book.item_type || 'N/A' },
    { label: 'Status', value: book.item_status || 'N/A' },
    { label: 'Category 1', value: book.item_category1 || 'N/A' },
    { label: 'Category 2', value: book.item_category2 || 'N/A' },
    { label: 'Category 3', value: book.item_category3 || 'N/A' },
    { label: 'Category 4', value: book.item_category4 || 'N/A' },
    { label: 'Category 5', value: book.item_category5 || 'N/A' },
    { label: 'Created Date', value: formatDate(book.item_created_date) },
    { label: 'Last Activity Date', value: formatDate(book.item_last_activity_date) },
    { label: 'Total Charges', value: book.item_legacy_total_charges || '0' },
    { label: 'Price', value: formatCost(book.item_price) },
    { label: 'Days Since Creation', value: book.time_frame !== null ? `${book.time_frame} days` : 'N/A' },
    { label: 'Average Annual Turnover', value: formatTurnover(book.average_annual_turnover) }
  ];
  
  // Add each field as a row
  fields.forEach(field => {
    const row = tbody.insertRow();
    const fieldCell = row.insertCell();
    const valueCell = row.insertCell();
    
    fieldCell.textContent = field.label;
    fieldCell.style.fontWeight = '600';
    valueCell.textContent = field.value;
  });
}

// Display ISBN information
function displayIsbnInformation(isbns, hasIsbnData) {
  const tbody = document.getElementById('detailsIsbnBody');
  const info = document.getElementById('detailsIsbnInfo');
  tbody.innerHTML = '';
  
  if (!hasIsbnData || isbns.length === 0) {
    info.innerHTML = '<p class="no-data-message">No ISBN data available for this item.</p>';
    info.style.display = 'block';
    document.querySelector('#detailsIsbnTable').parentElement.style.display = 'none';
  } else {
    info.style.display = 'none';
    document.querySelector('#detailsIsbnTable').parentElement.style.display = 'block';
    
    // Add each ISBN as a separate row
    isbns.forEach(isbn => {
      const row = tbody.insertRow();
      row.insertCell().textContent = isbn.bib_marc_isbn || 'N/A';
      row.insertCell().textContent = isbn.catalog_flex_id || 'N/A';
    });
  }
}

// Display subject information
function displaySubjectInformation(subjects, hasSubjectData) {
  const tbody = document.getElementById('detailsSubjectBody');
  const info = document.getElementById('detailsSubjectInfo');
  tbody.innerHTML = '';
  
  if (!hasSubjectData || subjects.length === 0) {
    info.innerHTML = '<p class="no-data-message">No subject data available for this item.</p>';
    info.style.display = 'block';
    document.querySelector('#detailsSubjectTable').parentElement.style.display = 'none';
  } else {
    info.style.display = 'none';
    document.querySelector('#detailsSubjectTable').parentElement.style.display = 'block';
    
    // Add each subject as a separate row
    subjects.forEach(subject => {
      const row = tbody.insertRow();
      row.insertCell().textContent = subject.subject || 'N/A';
    });
  }
}

// Display BISAC classification
function displayBisacInformation(bisacData, barcode) {
  const info    = document.getElementById('detailsBisacInfo');
  const content = document.getElementById('detailsBisacContent');
  const tbody   = document.getElementById('detailsBisacBody');
  tbody.innerHTML = '';

  // Wire up the Get BISAC button
  const getBisacBtn = document.getElementById('detailsGetBisacBtn');
  if (getBisacBtn && barcode) {
    getBisacBtn.onclick = async function() {
      const btn = getBisacBtn;
      const originalText = btn.textContent;
      btn.textContent = '...';
      btn.disabled = true;

      try {
        // 1. Look up classification
        const lookupRes = await fetch(`/api/bisac?barcode=${encodeURIComponent(barcode)}`);
        const lookupData = await lookupRes.json();

        if (!lookupRes.ok || !lookupData.bisac) {
          btn.textContent = 'Not found';
          btn.style.backgroundColor = 'var(--text-tertiary)';
          btn.title = lookupData.error || 'No BISAC classification available';
          btn.disabled = false;
          setTimeout(() => { btn.textContent = originalText; btn.style.backgroundColor = ''; btn.title = ''; }, 3000);
          return;
        }

        // 2. Save to database
        const saveRes = await fetch(
          `/api/bisac?barcode=${encodeURIComponent(barcode)}&bisac=${encodeURIComponent(lookupData.bisac)}`,
          { method: 'PATCH' }
        );

        if (!saveRes.ok) {
          const saveData = await saveRes.json();
          btn.textContent = 'Save failed';
          btn.style.backgroundColor = 'var(--error-color, #ef4444)';
          btn.title = saveData.error || 'Failed to save';
          btn.disabled = false;
          setTimeout(() => { btn.textContent = originalText; btn.style.backgroundColor = ''; btn.title = ''; }, 3000);
          return;
        }

        // 3. Re-render the BISAC section with the fresh data
        btn.textContent = originalText;
        btn.disabled = false;
        displayBisacInformation(lookupData, barcode);

      } catch (err) {
        console.error('[BISAC] detailsGetBisacBtn error:', err);
        btn.textContent = 'Error';
        btn.style.backgroundColor = 'var(--error-color, #ef4444)';
        btn.title = err.message;
        btn.disabled = false;
        setTimeout(() => { btn.textContent = originalText; btn.style.backgroundColor = ''; btn.title = ''; }, 3000);
      }
    };
  }

  if (!bisacData || bisacData.error || !bisacData.bisac) {
    const msg = bisacData && bisacData.error ? bisacData.error : 'No BISAC classification available for this item.';
    info.innerHTML = `<p class="no-data-message">${msg}</p>`;
    info.style.display = 'block';
    content.style.display = 'none';
    return;
  }

  info.style.display = 'none';
  content.style.display = 'block';

  const confidenceColour = bisacData.confidence === 'high'   ? 'var(--accent-primary)'
                         : bisacData.confidence === 'medium' ? 'var(--warning-color, #f59e0b)'
                         : 'var(--text-tertiary)';

  // Build score detail HTML
  let scoreHtml = 'N/A';
  const sd = bisacData.score_detail;
  if (sd && typeof sd.winnerScore === 'number') {
    scoreHtml = `<strong>${sd.winnerScore}</strong> pt${sd.winnerScore !== 1 ? 's' : ''}`;

    // Other categories that scored > 0, excluding the winner
    const others = (sd.allScores || []).filter(e => e.category !== bisacData.bisac && e.score > 0);
    if (others.length > 0) {
      const otherList = others.map(e => {
        const catUrl = `/bisac-keywords.html?category=${encodeURIComponent(e.category)}`;
        return `<a href="${catUrl}" style="font-size:0.85em;color:var(--text-secondary);">${e.category}</a> <span style="font-size:0.85em;color:var(--text-tertiary);">(${e.score} pt${e.score !== 1 ? 's' : ''})</span>`;
      }).join('<br>');
      scoreHtml += `<br><span style="font-size:0.8em;color:var(--text-tertiary);">Other scores:</span><br>${otherList}`;
    } else {
      scoreHtml += `<br><span style="font-size:0.8em;color:var(--text-tertiary);">Only category to score</span>`;
    }
  }

  const bisacCategoryLink = bisacData.bisac
    ? `<a href="/bisac-keywords.html?category=${encodeURIComponent(bisacData.bisac)}" style="color:var(--accent-primary);font-weight:600;text-decoration:underline;">${bisacData.bisac}</a>`
    : 'N/A';

  const rows = [
    { label: 'BISAC Category', value: bisacCategoryLink },
    { label: 'BISAC Code',     value: bisacData.bisac_code || 'N/A' },
    {
      label: 'Confidence',
      value: `<span style="color:${confidenceColour};font-weight:600;text-transform:capitalize;">${bisacData.confidence || 'N/A'}</span>`
    },
    { label: 'Score',                value: scoreHtml },
    { label: 'Matched On Subject',   value: bisacData.matched_on || 'N/A' },
    { label: 'Item Type',            value: bisacData.item_type  || 'N/A' },
  ];

  rows.forEach(({ label, value }) => {
    const row = tbody.insertRow();
    const labelCell = row.insertCell();
    const valueCell = row.insertCell();
    labelCell.textContent = label;
    labelCell.style.fontWeight = '600';
    valueCell.innerHTML = value;
  });
}

// Display geographic location classification
function displayGeographicInformation(geoData, barcode) {
  const info    = document.getElementById('detailsGeoInfo');
  const content = document.getElementById('detailsGeoContent');
  const tbody   = document.getElementById('detailsGeoBody');
  tbody.innerHTML = '';

  // Wire up the Get Geography button
  const getGeoBtn = document.getElementById('detailsGetGeoBtn');
  if (getGeoBtn && barcode) {
    getGeoBtn.onclick = async function() {
      const btn = getGeoBtn;
      const originalText = btn.textContent;
      btn.textContent = '...';
      btn.disabled = true;

      try {
        // 1. Classify
        const lookupRes = await fetch(`/api/geographic/classify?barcode=${encodeURIComponent(barcode)}`);
        const lookupData = await lookupRes.json();

        if (!lookupRes.ok || !lookupData.location) {
          btn.textContent = 'Not found';
          btn.style.backgroundColor = 'var(--text-tertiary)';
          btn.title = lookupData.error || 'No geographic location could be determined';
          btn.disabled = false;
          setTimeout(() => { btn.textContent = originalText; btn.style.backgroundColor = ''; btn.title = ''; }, 3000);
          return;
        }

        // 2. Save to database
        const saveRes = await fetch(
          `/api/geographic/classify?barcode=${encodeURIComponent(barcode)}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ location: lookupData.location }),
          }
        );

        if (!saveRes.ok) {
          const saveData = await saveRes.json();
          btn.textContent = 'Save failed';
          btn.style.backgroundColor = 'var(--error-color, #ef4444)';
          btn.title = saveData.error || 'Failed to save';
          btn.disabled = false;
          setTimeout(() => { btn.textContent = originalText; btn.style.backgroundColor = ''; btn.title = ''; }, 3000);
          return;
        }

        // 3. Re-render the geographic section with fresh data
        btn.textContent = originalText;
        btn.disabled = false;
        displayGeographicInformation(lookupData, barcode);

      } catch (err) {
        console.error('[Geography] detailsGetGeoBtn error:', err);
        btn.textContent = 'Error';
        btn.style.backgroundColor = 'var(--error-color, #ef4444)';
        btn.title = err.message;
        btn.disabled = false;
        setTimeout(() => { btn.textContent = originalText; btn.style.backgroundColor = ''; btn.title = ''; }, 3000);
      }
    };
  }

  if (!geoData || geoData.error || !geoData.location) {
    const stored = geoData && geoData.stored_geography;
    const msg = geoData && geoData.error
      ? geoData.error
      : stored
        ? `No classification available — stored value: <strong>${stored}</strong>. Click "Get Geography" to recalculate.`
        : 'No geographic location classification available. Click "Get Geography" to calculate.';
    info.innerHTML = `<p class="no-data-message">${msg}</p>`;
    info.style.display = 'block';
    content.style.display = 'none';
    return;
  }

  info.style.display = 'none';
  content.style.display = 'block';

  const confidenceColour = geoData.confidence === 'high'   ? 'var(--accent-primary)'
                         : geoData.confidence === 'medium' ? 'var(--warning-color, #f59e0b)'
                         : 'var(--text-tertiary)';

  const locationLink = `<a href="/geo-keywords.html?location=${encodeURIComponent(geoData.location)}" `
    + `style="color:var(--accent-primary);font-weight:600;text-decoration:underline;">${geoData.location}</a>`;

  const matchedHtml = geoData.matched_keywords && geoData.matched_keywords.length > 0
    ? geoData.matched_keywords.join(', ')
    : 'N/A';

  const storedNote = geoData.stored_geography && geoData.stored_geography !== geoData.location
    ? ` <span style="font-size:0.8em;color:var(--text-tertiary);">(stored: ${geoData.stored_geography})</span>`
    : '';

  const rows = [
    { label: 'Location',          value: locationLink + storedNote },
    { label: 'Confidence',        value: `<span style="color:${confidenceColour};font-weight:600;text-transform:capitalize;">${geoData.confidence || 'N/A'}</span>` },
    { label: 'Matched Keywords',  value: matchedHtml },
    { label: 'Match Score',       value: geoData.match_count !== undefined ? String(geoData.match_count) : 'N/A' },
  ];

  rows.forEach(({ label, value }) => {
    const row = tbody.insertRow();
    const labelCell = row.insertCell();
    const valueCell = row.insertCell();
    labelCell.textContent = label;
    labelCell.style.fontWeight = '600';
    valueCell.innerHTML = value;
  });
}

// ============================================
// AUTHOR DETAILS FUNCTIONALITY
// ============================================

// Load detailed information for a specific author
async function loadAuthorDetails(authorName, updateUrl = true) {
  if (!authorName) {
    console.error('No author provided');
    return;
  }

  try {
    console.log(`Loading details for author: ${authorName}`);

    // Update URL with author parameter if requested
    if (updateUrl) {
      const newUrl = `${window.location.pathname}?author=${encodeURIComponent(authorName)}`;
      window.history.pushState({ author: authorName }, '', newUrl);
    }

    // Switch to Author Details section
    document.querySelectorAll('.nav-btn').forEach(btn => btn.classList.remove('active'));
    document.querySelectorAll('.section').forEach(section => section.classList.remove('active'));
    document.getElementById('authorDetailsSection').classList.add('active');

    // Set author name for display and filtering
    currentAuthorName = authorName;
    document.getElementById('authorDetailsName').textContent = authorName;

    // Show loading state
    const authorDetailsContent = document.getElementById('authorDetailsContent');
    authorDetailsContent.innerHTML = '<div class="no-selection-message"><p>Loading author details...</p></div>';
    authorDetailsContent.style.display = 'block';
    document.getElementById('authorDetailsData').style.display = 'none';

    // Load filter badges
    await loadAuthorLibraryBadges(authorName);
    await loadAuthorCollectionBadges(authorName);

    // Load data with current filters
    await loadAuthorDetailsWithFilters(authorName);
  } catch (error) {
    console.error('Error loading author details:', error);
    document.getElementById('authorDetailsContent').innerHTML =
      `<div class="no-selection-message"><p style="color: red;">Error loading author details: ${error.message}</p></div>`;
  }
}

// Load crop data
async function loadCropData(cropIdFilter = null) {
  try {
    console.log("Loading crop data...", cropIdFilter ? `Filtering by: ${cropIdFilter}` : 'No filter');
    
    // Check if we should include deleted items
    const includeDeletedCheckbox = document.getElementById('includeDeletedCropDataCheckbox');
    const includeDeleted = includeDeletedCheckbox ? includeDeletedCheckbox.checked : false;
    
    // Build query string for filtering
    const queryParts = [];
    if (cropIdFilter) {
      queryParts.push(`crop_id=${encodeURIComponent(cropIdFilter)}`);
    }
    if (includeDeleted) {
      queryParts.push('includeDeleted=true');
    }
    const queryString = queryParts.length > 0 ? `?${queryParts.join('&')}` : '';
    
    // Fetch count data
    const countResponse = await fetch(`/api/cropdata/count${queryString}`);
    const countData = await countResponse.json();
    
    // Fetch crop data
    const response = await fetch(`/api/cropdata${queryString}`);
    const data = await response.json();
    
    // Update info text
    const filterText = cropIdFilter ? ` (filtered by ${cropIdFilter})` : '';
    const deletedText = includeDeleted ? ' (including deleted)' : ' (active only)';
    document.getElementById('cropResultsInfo').textContent = 
      `Showing ${data.length} of ${countData.total} total crop records${filterText}${deletedText}`;
    
    // Display the data
    displayCropData(data);
    
    // Mark as loaded
    cropDataLoaded = true;
  } catch (error) {
    console.error('Error loading crop data:', error);
    document.getElementById('cropResultsInfo').textContent = 
      'Error loading crop data. See console for details.';
  }
}

// Set up event listeners for crop data section
  const includeDeletedCropDataCheckbox = document.getElementById('includeDeletedCropDataCheckbox');
  if (includeDeletedCropDataCheckbox) {
    includeDeletedCropDataCheckbox.addEventListener('change', () => {
      loadCropData();
    });
  }

// Generate random crop data for testing
function generateRandomCropData() {
  const authors = ['Smith, John', 'Jones, Sarah', 'Brown, Michael', 'Davis, Emily', 'Wilson, James'];
  const titles = ['The Great Adventure', 'Mystery of the Night', 'Tales of Wonder', 'Journey to the Unknown', 'Secrets Revealed'];
  const statuses = ['Available', 'On Loan', 'Processing', 'Reserved'];
  const libraryCodes = ['MAIN', 'BRANCH1', 'BRANCH2', 'MOBILE'];
  const collections = ['Adult Fiction', 'Young Adult', 'Children', 'Non-Fiction'];
  const types = ['Book', 'Large Print', 'Audio Book'];
  const itemStatuses = ['Available', 'On Loan', 'In Transit', 'On Hold'];
  
  // Generate random crop ID
  const randomCropId = 'CROP-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
  
  // Generate random date within last year
  const randomDate = new Date();
  randomDate.setDate(randomDate.getDate() - Math.floor(Math.random() * 365));
  
  // Populate form fields
  document.getElementById('cropIdInput').value = randomCropId;
  document.getElementById('authorInput').value = authors[Math.floor(Math.random() * authors.length)];
  document.getElementById('titleInput').value = titles[Math.floor(Math.random() * titles.length)];
  document.getElementById('statusInput').value = statuses[Math.floor(Math.random() * statuses.length)];
  document.getElementById('itemLibraryCodeInput').value = libraryCodes[Math.floor(Math.random() * libraryCodes.length)];
  document.getElementById('itemBarcodeInput').value = 'BC' + Math.floor(Math.random() * 1000000).toString().padStart(6, '0');
  document.getElementById('itemCollectionInput').value = collections[Math.floor(Math.random() * collections.length)];
  document.getElementById('itemTypeInput').value = types[Math.floor(Math.random() * types.length)];
  document.getElementById('itemStatusInput').value = itemStatuses[Math.floor(Math.random() * itemStatuses.length)];
  document.getElementById('itemLastActivityDateInput').value = randomDate.toISOString().split('T')[0];
  document.getElementById('itemLegacyTotalChargesInput').value = Math.floor(Math.random() * 50);
  document.getElementById('averageAnnualTurnoverInput').value = (Math.random() * 10).toFixed(2);
}

// Handle adding a new crop row
async function handleAddCropRow(event) {
  event.preventDefault();
  
  const submitBtn = event.target.querySelector('button[type="submit"]');
  const originalBtnText = submitBtn.textContent;
  
  try {
    // Disable submit button
    submitBtn.disabled = true;
    submitBtn.textContent = 'Adding...';
    
    // Get form data
    const formData = {
      crop_id: document.getElementById('cropIdInput').value,
      author: document.getElementById('authorInput').value,
      title: document.getElementById('titleInput').value,
      status: document.getElementById('statusInput').value,
      item_library_code: document.getElementById('itemLibraryCodeInput').value,
      item_barcode: document.getElementById('itemBarcodeInput').value,
      item_collection: document.getElementById('itemCollectionInput').value,
      item_type: document.getElementById('itemTypeInput').value,
      item_status: document.getElementById('itemStatusInput').value,
      item_last_activity_date: document.getElementById('itemLastActivityDateInput').value || null,
      item_legacy_total_charges: document.getElementById('itemLegacyTotalChargesInput').value || null,
      average_annual_turnover: document.getElementById('averageAnnualTurnoverInput').value || null
    };
    
    // Send POST request
    const response = await fetch('/api/cropdata', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(formData)
    });
    
    const result = await response.json();
    
    if (result.success) {
      // Clear form
      document.getElementById('cropDataForm').reset();
      
      // Reload data
      await loadCropData();
      
      // Show success message
      alert('Crop record added successfully!');
    } else {
      throw new Error(result.error || 'Failed to add crop record');
    }
    
  } catch (error) {
    console.error('Error adding crop record:', error);
    alert('Error adding crop record: ' + error.message);
  } finally {
    // Re-enable submit button
    submitBtn.disabled = false;
    submitBtn.textContent = originalBtnText;
  }
}

// Handle deleting a crop row
async function handleDeleteCropRow(cropId, itemBarcode) {
  if (!confirm(`Are you sure you want to delete crop data record with barcode "${itemBarcode}"?`)) {
    return;
  }
  
  try {
    // Send DELETE request with both crop_id and item_barcode
    const response = await fetch(`/api/cropdata/${encodeURIComponent(cropId)}/${encodeURIComponent(itemBarcode)}`, {
      method: 'DELETE'
    });
    
    const result = await response.json();
    
    if (result.success) {
      // Reload data
      await loadCropData();
      
      // Show success message
      alert('Crop record deleted successfully!');
    } else {
      throw new Error(result.error || 'Failed to delete crop record');
    }
    
  } catch (error) {
    console.error('Error deleting crop record:', error);
    alert('Error deleting crop record: ' + error.message);
  }
}

// Create a hover panel displaying book statistics
function createStatsHoverPanel(stats, event) {
  const panel = document.createElement('div');
  panel.className = 'stats-hover-panel';
  
  // Format dates
  const formatDate = (dateStr) => {
    if (!dateStr) return 'N/A';
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-AU', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
  };
  
  // Format currency
  const formatPrice = (price) => {
    if (price === null || price === undefined) return 'N/A';
    return '$' + parseFloat(price).toFixed(2);
  };
  
  // Format turnover
  const formatTurnover = (turnover) => {
    if (turnover === null || turnover === undefined) return '0.00';
    return parseFloat(turnover).toFixed(2);
  };
  
  // Build panel content
  panel.innerHTML = `
    <div class="stats-hover-header">
      <strong>Library Book Statistics</strong>
      <div class="stats-hover-barcode">${stats.item_barcode}</div>
    </div>
    <div class="stats-hover-content">
      <div class="stats-hover-row">
        <span class="stats-hover-label">Title:</span>
        <span class="stats-hover-value">${stats.catalog_title || 'Unknown'}</span>
      </div>
      <div class="stats-hover-row">
        <span class="stats-hover-label">Author:</span>
        <span class="stats-hover-value">${stats.catalog_author || 'Unknown'}</span>
      </div>
      <div class="stats-hover-row">
        <span class="stats-hover-label">Library:</span>
        <span class="stats-hover-value">${stats.item_library_code || 'N/A'}</span>
      </div>
      <div class="stats-hover-row">
        <span class="stats-hover-label">Collection:</span>
        <span class="stats-hover-value">${stats.item_collection || 'N/A'}</span>
      </div>
      <div class="stats-hover-row">
        <span class="stats-hover-label">Type:</span>
        <span class="stats-hover-value">${stats.item_type || 'N/A'}</span>
      </div>
      <div class="stats-hover-row">
        <span class="stats-hover-label">Status:</span>
        <span class="stats-hover-value">${stats.item_status || 'N/A'}</span>
      </div>
      <div class="stats-hover-divider"></div>
      <div class="stats-hover-row">
        <span class="stats-hover-label">Created:</span>
        <span class="stats-hover-value">${formatDate(stats.item_created_date)}</span>
      </div>
      <div class="stats-hover-row">
        <span class="stats-hover-label">Last Activity:</span>
        <span class="stats-hover-value">${formatDate(stats.item_last_activity_date)}</span>
      </div>
      <div class="stats-hover-row">
        <span class="stats-hover-label">Total Charges:</span>
        <span class="stats-hover-value">${stats.item_legacy_total_charges || '0'}</span>
      </div>
      <div class="stats-hover-row">
        <span class="stats-hover-label">Price:</span>
        <span class="stats-hover-value">${formatPrice(stats.item_price)}</span>
      </div>
      <div class="stats-hover-row">
        <span class="stats-hover-label">Time Frame:</span>
        <span class="stats-hover-value">${stats.time_frame || 'N/A'}</span>
      </div>
      <div class="stats-hover-row">
        <span class="stats-hover-label">Avg Annual Turnover:</span>
        <span class="stats-hover-value">${formatTurnover(stats.average_annual_turnover)}</span>
      </div>
    </div>
  `;
  
  // Position the panel near the cursor
  panel.style.position = 'fixed';
  panel.style.left = (event.clientX + 15) + 'px';
  panel.style.top = (event.clientY + 15) + 'px';
  
  // Adjust position if panel would go off screen
  setTimeout(() => {
    const rect = panel.getBoundingClientRect();
    if (rect.right > window.innerWidth) {
      panel.style.left = (window.innerWidth - rect.width - 10) + 'px';
    }
    if (rect.bottom > window.innerHeight) {
      panel.style.top = (window.innerHeight - rect.height - 10) + 'px';
    }
  }, 0);
  
  return panel;
}

// Display crop data in the table
function displayCropData(data) {
  const resultsTable = document.getElementById('cropResultsTable');
  const resultsBody = resultsTable.querySelector('tbody');
  
  // Clear existing rows
  resultsBody.innerHTML = '';
  
  // If no data, show a message
  if (!data || data.length === 0) {
    const row = resultsBody.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 30; // Updated for all columns including last_edited, user_selected, user_status, deleted
    cell.textContent = 'No crop data available';
    cell.style.textAlign = 'center';
    cell.style.padding = '2rem';
    return;
  }
  
  // Populate table rows
  data.forEach(record => {
    const row = resultsBody.insertRow();
    
    // Crop ID
    const cropIdCell = row.insertCell();
    cropIdCell.textContent = record.crop_id || '';
    
    // Author
    const authorCell = row.insertCell();
    authorCell.textContent = record.author || '';
    
    // Title
    const titleCell = row.insertCell();
    titleCell.textContent = record.title || '';
    
    // Cover (image thumbnail)
    const coverCell = row.insertCell();
    if (record.cover_url) {
      const img = document.createElement('img');
      img.src = record.cover_url;
      img.className = 'thumbnail-img';
      img.alt = 'Cover';
      img.addEventListener('click', () => window.open(record.cover_url, '_blank'));
      coverCell.appendChild(img);
    } else {
      coverCell.textContent = '';
    }
    
    // Notes
    const notesCell = row.insertCell();
    const noteText = record.notes || '';
    notesCell.textContent = noteText.length > 50 ? noteText.substring(0, 50) + '...' : noteText;
    notesCell.title = noteText; // Full text on hover
    
    // Status
    const statusCell = row.insertCell();
    statusCell.textContent = record.status || '';
    if (record.status) {
      statusCell.className = 'status-badge status-' + record.status.toLowerCase().replace(/\s+/g, '-');
    }
    
    // Library
    const libraryCell = row.insertCell();
    libraryCell.textContent = record.item_library_code || '';
    
    // Barcode
    const barcodeCell = row.insertCell();
    barcodeCell.textContent = record.item_barcode || '';
    barcodeCell.style.cursor = 'pointer';
    barcodeCell.style.color = 'var(--accent-primary)';
    barcodeCell.style.textDecoration = 'underline';
    barcodeCell.title = 'Hover to view book statistics';
    
    // Add hover functionality
    if (record.item_barcode) {
      let hoverTimeout;
      let statsPanel;
      
      barcodeCell.addEventListener('mouseenter', (e) => {
        // Delay the fetch slightly to avoid unnecessary requests
        hoverTimeout = setTimeout(async () => {
          try {
            console.log('Fetching stats for barcode:', record.item_barcode);
            // Fetch statistics from bookdatadev
            const response = await fetch(`/api/book/stats?barcode=${encodeURIComponent(record.item_barcode)}`);
            console.log('Stats response status:', response.status);
            const data = await response.json();
            console.log('Stats data received:', data);
            
            if (data.success && data.stats) {
              // Create and show stats panel
              statsPanel = createStatsHoverPanel(data.stats, e);
              document.body.appendChild(statsPanel);
              console.log('Stats panel created and appended');
            } else {
              console.warn('Stats fetch unsuccessful or no stats data:', data);
            }
          } catch (error) {
            console.error('Error fetching barcode stats:', error);
          }
        }, 300); // 300ms delay
      });
      
      barcodeCell.addEventListener('mouseleave', () => {
        // Clear timeout if mouse leaves before fetch
        if (hoverTimeout) {
          clearTimeout(hoverTimeout);
        }
        // Remove panel if it exists
        if (statsPanel && statsPanel.parentNode) {
          statsPanel.parentNode.removeChild(statsPanel);
          statsPanel = null;
        }
      });
    }
    
    // Call Number
    const callNumberCell = row.insertCell();
    callNumberCell.textContent = record.item_call_number || '';
    
    // Collection
    const collectionCell = row.insertCell();
    collectionCell.textContent = record.item_collection || '';
    
    // Type
    const typeCell = row.insertCell();
    typeCell.textContent = record.item_type || '';
    
    // Item Status
    const itemStatusCell = row.insertCell();
    itemStatusCell.textContent = record.item_status || '';
    
    // Catalog Author
    const catalogAuthorCell = row.insertCell();
    catalogAuthorCell.textContent = record.catalog_author || '';
    
    // Catalog Title
    const catalogTitleCell = row.insertCell();
    catalogTitleCell.textContent = record.catalog_title || '';
    
    // Category 1
    const category1Cell = row.insertCell();
    category1Cell.textContent = record.item_category1 || '';
    
    // Category 2
    const category2Cell = row.insertCell();
    category2Cell.textContent = record.item_category2 || '';
    
    // Category 3
    const category3Cell = row.insertCell();
    category3Cell.textContent = record.item_category3 || '';
    
    // Category 4
    const category4Cell = row.insertCell();
    category4Cell.textContent = record.item_category4 || '';
    
    // Category 5
    const category5Cell = row.insertCell();
    category5Cell.textContent = record.item_category5 || '';
    
    // Created Date
    const createdCell = row.insertCell();
    if (record.item_created_date) {
      const date = new Date(record.item_created_date);
      createdCell.textContent = date.toLocaleDateString('en-AU', {
        year: 'numeric',
        month: 'short',
        day: 'numeric'
      });
    } else {
      createdCell.textContent = '';
    }
    
    // Last Activity Date
    const lastActivityCell = row.insertCell();
    if (record.item_last_activity_date) {
      const date = new Date(record.item_last_activity_date);
      lastActivityCell.textContent = date.toLocaleDateString('en-AU', {
        year: 'numeric',
        month: 'short',
        day: 'numeric'
      });
    } else {
      lastActivityCell.textContent = '';
    }
    
    // Total Charges
    const chargesCell = row.insertCell();
    chargesCell.textContent = record.item_legacy_total_charges || '0';
    chargesCell.style.textAlign = 'right';
    
    // Price
    const priceCell = row.insertCell();
    if (record.item_price !== null && record.item_price !== undefined) {
      priceCell.textContent = '$' + parseFloat(record.item_price).toFixed(2);
    } else {
      priceCell.textContent = '';
    }
    priceCell.style.textAlign = 'right';
    
    // Time Frame
    const timeFrameCell = row.insertCell();
    timeFrameCell.textContent = record.time_frame || '';
    timeFrameCell.style.textAlign = 'right';
    
    // Average Annual Turnover
    const turnoverCell = row.insertCell();
    if (record.average_annual_turnover !== null && record.average_annual_turnover !== undefined) {
      turnoverCell.textContent = parseFloat(record.average_annual_turnover).toFixed(2);
    } else {
      turnoverCell.textContent = '0.00';
    }
    turnoverCell.style.textAlign = 'right';
    
    // Last Edited
    const lastEditedCell = row.insertCell();
    if (record.last_edited) {
      const date = new Date(record.last_edited);
      lastEditedCell.textContent = date.toLocaleString('en-AU', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } else {
      lastEditedCell.textContent = '';
    }
    
    // User Selected
    const userSelectedCell = row.insertCell();
    userSelectedCell.style.textAlign = 'center';
    if (record.user_selected !== null && record.user_selected !== undefined) {
      userSelectedCell.textContent = record.user_selected ? 'Yes' : 'No';
      userSelectedCell.style.color = record.user_selected ? 'var(--accent-success)' : 'var(--text-secondary)';
    } else {
      userSelectedCell.textContent = '';
    }
    
    // User Status
    const userStatusCell = row.insertCell();
    userStatusCell.textContent = record.user_status || '';
    if (record.user_status) {
      userStatusCell.className = 'status-badge status-' + record.user_status.toLowerCase().replace(/\s+/g, '-');
    }
    
    // Deleted
    const deletedCell = row.insertCell();
    deletedCell.style.textAlign = 'center';
    if (record.deleted !== null && record.deleted !== undefined) {
      deletedCell.textContent = record.deleted ? 'Yes' : 'No';
      deletedCell.style.color = record.deleted ? 'var(--text-error)' : 'var(--accent-success)';
      deletedCell.style.fontWeight = record.deleted ? 'bold' : 'normal';
    } else {
      deletedCell.textContent = '';
    }
    
    // Actions (Delete button)
    const actionsCell = row.insertCell();
    actionsCell.style.textAlign = 'center';
    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'delete-btn';
    deleteBtn.textContent = 'Delete';
    deleteBtn.addEventListener('click', () => handleDeleteCropRow(record.crop_id, record.item_barcode));
    actionsCell.appendChild(deleteBtn);
  });
}

// Load crops data
// Store all crops data for filtering/sorting
let allCropsData = [];
let currentCropSort = { column: 'edited_date', order: 'desc' };

async function loadCropsData() {
  try {
    console.log("Loading crops data...");
    
    // Check if we should include deleted crops
    const includeDeletedCheckbox = document.getElementById('includeDeletedCropsCheckbox');
    const includeDeleted = includeDeletedCheckbox ? includeDeletedCheckbox.checked : false;
    const queryString = includeDeleted ? '?includeDeleted=true' : '';
    
    // Fetch count data
    const countResponse = await fetch(`/api/crops/count${queryString}`);
    const countData = await countResponse.json();
    
    // Fetch all crops data
    const response = await fetch(`/api/crops${queryString}`);
    const data = await response.json();
    
    // Store all data for filtering/sorting
    allCropsData = data;
    
    // Populate type filter dropdown with unique types
    populateCropTypeFilter(data);
    
    // Apply filters and display
    applyFiltersAndDisplay();
    
    // Set up listeners
    setupCropsCheckboxListener();
    setupCropsFilterListeners();
    setupSelectAllCropsCheckbox();
    setupBatchDeleteCropsButton();
    
    // Mark as loaded
    cropsDataLoaded = true;
  } catch (error) {
    console.error('Error loading crops data:', error);
    document.getElementById('cropsResultsInfo').textContent = 
      'Error loading crops data. See console for details.';
  }
}

// Set up form event listeners for Crops
// Set up checkbox listener for including deleted crops
// Set up checkbox listener for including deleted crops
function setupCropsCheckboxListener() {
  const includeDeletedCheckbox = document.getElementById('includeDeletedCropsCheckbox');
  if (includeDeletedCheckbox && !includeDeletedCheckbox.hasAttribute('data-listener-added')) {
    includeDeletedCheckbox.addEventListener('change', loadCropsData);
    includeDeletedCheckbox.setAttribute('data-listener-added', 'true');
  }
}

// Populate type filter dropdown with unique types from data
function populateCropTypeFilter(data) {
  const typeFilter = document.getElementById('cropTypeFilter');
  if (!typeFilter) return;
  
  // Get unique types
  const types = [...new Set(data.map(crop => crop.type).filter(Boolean))].sort();
  
  // Clear existing options except "All"
  typeFilter.innerHTML = '<option value="">All</option>';
  
  // Add type options
  types.forEach(type => {
    const option = document.createElement('option');
    option.value = type;
    option.textContent = type;
    typeFilter.appendChild(option);
  });
}

// Set up filter and sort listeners
function setupCropsFilterListeners() {
  const typeFilter = document.getElementById('cropTypeFilter');
  
  if (typeFilter && !typeFilter.hasAttribute('data-listener-added')) {
    typeFilter.addEventListener('change', applyFiltersAndDisplay);
    typeFilter.setAttribute('data-listener-added', 'true');
  }
  
  // Set up sortable column headers
  const sortableHeaders = document.querySelectorAll('#cropsResultsTable th.sortable');
  sortableHeaders.forEach(header => {
    if (!header.hasAttribute('data-listener-added')) {
      header.addEventListener('click', () => {
        const sortColumn = header.getAttribute('data-sort');
        
        // Toggle order if clicking same column, otherwise default to desc (or asc for name)
        if (currentCropSort.column === sortColumn) {
          currentCropSort.order = currentCropSort.order === 'asc' ? 'desc' : 'asc';
        } else {
          currentCropSort.column = sortColumn;
          // Default to ascending for name, descending for others
          currentCropSort.order = sortColumn === 'name' ? 'asc' : 'desc';
        }
        
        applyFiltersAndDisplay();
      });
      header.setAttribute('data-listener-added', 'true');
    }
  });
}

// Apply filters and sorting, then display
function applyFiltersAndDisplay() {
  let filteredData = [...allCropsData];
  
  // Apply type filter
  const typeFilter = document.getElementById('cropTypeFilter');
  const selectedType = typeFilter ? typeFilter.value : '';
  if (selectedType) {
    filteredData = filteredData.filter(crop => crop.type === selectedType);
  }
  
  // Apply sorting based on current sort state
  const { column, order } = currentCropSort;
  const multiplier = order === 'asc' ? 1 : -1;
  
  filteredData.sort((a, b) => {
    let comparison = 0;
    
    switch (column) {
      case 'name':
      case 'type':
        comparison = (a[column] || '').localeCompare(b[column] || '');
        break;
      case 'created_date':
      case 'edited_date':
        comparison = new Date(a[column]) - new Date(b[column]);
        break;
      case 'book_count':
        comparison = parseInt(a.book_count || 0) - parseInt(b.book_count || 0);
        break;
      default:
        comparison = 0;
    }
    
    return comparison * multiplier;
  });
  
  // Update sort arrow indicators
  updateCropSortArrows();
  
  // Calculate total books
  const totalBooks = filteredData.reduce((sum, crop) => sum + parseInt(crop.book_count || 0), 0);
  
  // Update info text
  const includeDeleted = document.getElementById('includeDeletedCropsCheckbox')?.checked;
  const filterInfo = selectedType ? ` (filtered by type: ${selectedType})` : '';
  document.getElementById('cropsResultsInfo').textContent = 
    `Showing ${filteredData.length} of ${allCropsData.length} crops (${totalBooks} books)${filterInfo}`;
  
  // Display the data
  displayCropsData(filteredData);
}

// Update sort arrow indicators
function updateCropSortArrows() {
  // Clear all arrows
  document.querySelectorAll('#cropsResultsTable th.sortable').forEach(header => {
    const arrow = header.querySelector('.sort-arrow');
    if (arrow) {
      arrow.textContent = '';
      arrow.className = 'sort-arrow';
    }
  });
  
  // Set arrow for current sort column
  const currentHeader = document.querySelector(`#cropsResultsTable th.sortable[data-sort="${currentCropSort.column}"]`);
  if (currentHeader) {
    const arrow = currentHeader.querySelector('.sort-arrow');
    if (arrow) {
      arrow.textContent = currentCropSort.order === 'asc' ? ' ▲' : ' ▼';
      arrow.className = `sort-arrow active ${currentCropSort.order}`;
    }
  }
}

// Set up select all checkbox
function setupSelectAllCropsCheckbox() {
  const selectAllCheckbox = document.getElementById('selectAllCropsCheckbox');
  if (selectAllCheckbox && !selectAllCheckbox.hasAttribute('data-listener-added')) {
    selectAllCheckbox.addEventListener('change', (e) => {
      const checkboxes = document.querySelectorAll('.crop-select-checkbox');
      checkboxes.forEach(cb => {
        cb.checked = e.target.checked;
      });
      updateSelectedCropsCount();
    });
    selectAllCheckbox.setAttribute('data-listener-added', 'true');
  }
}

// Update selected crops count display
function updateSelectedCropsCount() {
  const checkboxes = document.querySelectorAll('.crop-select-checkbox');
  const checkedCount = Array.from(checkboxes).filter(cb => cb.checked).length;
  const countDisplay = document.getElementById('selectedCropsCount');
  const batchDeleteBtn = document.getElementById('batchDeleteCropsBtn');
  
  if (checkedCount > 0) {
    countDisplay.textContent = `${checkedCount} selected`;
    batchDeleteBtn.style.display = 'block';
  } else {
    countDisplay.textContent = '';
    batchDeleteBtn.style.display = 'none';
  }
  
  // Update select all checkbox state
  const selectAllCheckbox = document.getElementById('selectAllCropsCheckbox');
  if (selectAllCheckbox) {
    selectAllCheckbox.checked = checkedCount > 0 && checkedCount === checkboxes.length;
    selectAllCheckbox.indeterminate = checkedCount > 0 && checkedCount < checkboxes.length;
  }
}

// Set up batch delete button
function setupBatchDeleteCropsButton() {
  const batchDeleteBtn = document.getElementById('batchDeleteCropsBtn');
  if (batchDeleteBtn && !batchDeleteBtn.hasAttribute('data-listener-added')) {
    batchDeleteBtn.addEventListener('click', handleBatchDeleteCrops);
    batchDeleteBtn.setAttribute('data-listener-added', 'true');
  }
}

// Handle batch deletion of crops
async function handleBatchDeleteCrops() {
  const checkboxes = document.querySelectorAll('.crop-select-checkbox:checked');
  const cropIds = Array.from(checkboxes).map(cb => cb.dataset.cropId);
  
  if (cropIds.length === 0) {
    return;
  }
  
  if (!confirm(`Are you sure you want to delete ${cropIds.length} crop(s)? This will:\n- Mark the crop(s) as deleted\n- Delete all associated book records from cropdata`)) {
    return;
  }
  
  try {
    const response = await fetch('/api/crops/batch-delete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ crop_ids: cropIds })
    });
    
    const result = await response.json();
    
    if (result.success) {
      // Reload data
      await loadCropsData();
      
      // Show success message
      alert(`Successfully deleted ${result.crops_deleted} crop(s) and ${result.cropdata_deleted} book record(s)`);
    } else {
      throw new Error(result.error || 'Failed to delete crops');
    }
    
  } catch (error) {
    console.error('Error batch deleting crops:', error);
    alert('Error deleting crops: ' + error.message);
  }
}





// Handle deleting a crops row
async function handleRenameCrop(cropId, currentName) {
  const newName = prompt(`Enter new name for crop "${currentName}":`, currentName);
  
  if (newName === null || newName.trim() === '') {
    return; // User cancelled or entered empty name
  }
  
  if (newName === currentName) {
    return; // No change
  }
  
  try {
    // Send POST request with only crop_id and new name
    // The endpoint will preserve all other fields
    const response = await fetch('/api/crops', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        crop_id: cropId,
        name: newName.trim()
      })
    });
    
    const result = await response.json();
    
    if (result.success) {
      // Reload data
      await loadCropsData();
      
      // Show success message
      alert(`Crop renamed to "${newName.trim()}" successfully!`);
    } else {
      throw new Error(result.error || 'Failed to rename crop');
    }
    
  } catch (error) {
    console.error('Error renaming crop:', error);
    alert('Error renaming crop: ' + error.message);
  }
}

async function handleMoveCrop(cropId, currentGardenId) {
  try {
    // Fetch available gardens
    const response = await fetch('/api/gardens');
    const gardens = await response.json();
    
    // Filter out deleted gardens and current garden
    const availableGardens = gardens.filter(g => !g.deleted && g.garden_id !== currentGardenId);
    
    if (availableGardens.length === 0) {
      alert('No other gardens available to move this crop to.');
      return;
    }
    
    // Create selection dialog
    let message = `Select destination garden to move crop "${cropId}" to:\n\n`;
    availableGardens.forEach((g, idx) => {
      message += `${idx + 1}. ${g.name || g.garden_id} (ID: ${g.garden_id})\n`;
    });
    message += `\nEnter the number (1-${availableGardens.length}):`;
    
    const selection = prompt(message);
    
    if (selection === null) {
      return; // User cancelled
    }
    
    const selectionNum = parseInt(selection);
    if (isNaN(selectionNum) || selectionNum < 1 || selectionNum > availableGardens.length) {
      alert('Invalid selection. Please enter a valid number.');
      return;
    }
    
    const targetGarden = availableGardens[selectionNum - 1];
    
    // Confirm move
    if (!confirm(`Move crop "${cropId}" to garden "${targetGarden.name || targetGarden.garden_id}"?`)) {
      return;
    }
    
    // Send move request
    const moveResponse = await fetch('/api/crops/move', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        crop_id: cropId,
        new_garden_id: targetGarden.garden_id
      })
    });
    
    const result = await moveResponse.json();
    
    if (result.success) {
      // Reload data
      await loadCropsData();
      
      // Show success message
      alert(`Crop moved to garden "${targetGarden.name || targetGarden.garden_id}" successfully!`);
    } else {
      throw new Error(result.error || 'Failed to move crop');
    }
    
  } catch (error) {
    console.error('Error moving crop:', error);
    alert('Error moving crop: ' + error.message);
  }
}

async function handleCopyCrop(cropId, cropName) {
  try {
    // Fetch available gardens
    const response = await fetch('/api/gardens');
    const gardens = await response.json();
    
    // Filter out deleted gardens
    const availableGardens = gardens.filter(g => !g.deleted);
    
    if (availableGardens.length === 0) {
      alert('No gardens available to copy this crop to.');
      return;
    }
    
    // Create selection dialog
    let message = `Select destination garden to copy crop "${cropName}" (${cropId}) to:\n\n`;
    availableGardens.forEach((g, idx) => {
      message += `${idx + 1}. ${g.name || g.garden_id} (ID: ${g.garden_id})\n`;
    });
    message += `\nEnter the number (1-${availableGardens.length}):`;
    
    const selection = prompt(message);
    
    if (selection === null) {
      return; // User cancelled
    }
    
    const selectionNum = parseInt(selection);
    if (isNaN(selectionNum) || selectionNum < 1 || selectionNum > availableGardens.length) {
      alert('Invalid selection. Please enter a valid number.');
      return;
    }
    
    const targetGarden = availableGardens[selectionNum - 1];
    
    // Ask for new crop ID (optional)
    const newCropId = prompt(
      `Enter new crop ID for the copy (leave blank to auto-generate):\n\nSuggestion: ${cropId}_copy`,
      ''
    );
    
    if (newCropId === null) {
      return; // User cancelled
    }
    
    // Confirm copy
    const confirmMsg = `Copy crop "${cropName}" to garden "${targetGarden.name || targetGarden.garden_id}"?\n\nThis will create a new crop${newCropId ? ` with ID "${newCropId}"` : ''} and duplicate all associated book data.`;
    if (!confirm(confirmMsg)) {
      return;
    }
    
    // Send copy request
    const copyResponse = await fetch('/api/crops/copy', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        crop_id: cropId,
        new_garden_id: targetGarden.garden_id,
        new_crop_id: newCropId.trim() || undefined
      })
    });
    
    const result = await copyResponse.json();
    
    if (result.success) {
      // Reload data
      await loadCropsData();
      
      // Show success message
      alert(`Crop copied to garden "${targetGarden.name || targetGarden.garden_id}" successfully!\n\nNew crop ID: ${result.new_crop_id}\nItems copied: ${result.items_copied}`);
    } else {
      throw new Error(result.error || 'Failed to copy crop');
    }
    
  } catch (error) {
    console.error('Error copying crop:', error);
    alert('Error copying crop: ' + error.message);
  }
}

async function handleDeleteCropsRow(cropId) {
  if (!confirm(`Are you sure you want to delete crop "${cropId}"?`)) {
    return;
  }
  
  try {
    // Send DELETE request
    const response = await fetch(`/api/crops/${encodeURIComponent(cropId)}`, {
      method: 'DELETE'
    });
    
    const result = await response.json();
    
    if (result.success) {
      // Reload data
      await loadCropsData();
      
      // Show success message
      alert('Crop deleted successfully!');
    } else {
      throw new Error(result.error || 'Failed to delete crop');
    }
    
  } catch (error) {
    console.error('Error deleting crop:', error);
    alert('Error deleting crop: ' + error.message);
  }
}

// Display crops data in the table
function displayCropsData(data) {
  const resultsTable = document.getElementById('cropsResultsTable');
  const resultsBody = resultsTable.querySelector('tbody');
  
  // Clear existing rows
  resultsBody.innerHTML = '';
  
  // Reset select all checkbox
  const selectAllCheckbox = document.getElementById('selectAllCropsCheckbox');
  if (selectAllCheckbox) {
    selectAllCheckbox.checked = false;
  }
  
  // If no data, show a message
  if (!data || data.length === 0) {
    const row = resultsBody.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 11;
    cell.textContent = 'No crops available';
    cell.style.textAlign = 'center';
    cell.style.padding = '2rem';
    updateSelectedCropsCount();
    return;
  }
  
  // Populate table rows
  data.forEach(record => {
    const row = resultsTable.querySelector('tbody').insertRow();
    
    // Checkbox cell
    const checkboxCell = row.insertCell();
    checkboxCell.style.textAlign = 'center';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'crop-select-checkbox';
    checkbox.dataset.cropId = record.crop_id;
    checkbox.addEventListener('change', updateSelectedCropsCount);
    checkboxCell.appendChild(checkbox);
    
    // Crop ID (clickable to drill through to crop data)
    const cropIdCell = row.insertCell();
    const cropIdLink = document.createElement('button');
    cropIdLink.textContent = record.crop_id || '';
    cropIdLink.style.background = 'none';
    cropIdLink.style.border = 'none';
    cropIdLink.style.color = 'var(--accent-primary)';
    cropIdLink.style.textDecoration = 'underline';
    cropIdLink.style.cursor = 'pointer';
    cropIdLink.style.padding = '0';
    cropIdLink.addEventListener('click', () => {
      // Update URL with crop parameter
      const newUrl = window.location.pathname + '?crop=' + encodeURIComponent(record.crop_id);
      window.history.pushState({ crop: record.crop_id }, '', newUrl);
      
      // Switch to Crop Data section
      document.querySelectorAll('.nav-btn').forEach(btn => btn.classList.remove('active'));
      document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
      document.getElementById('cropDataBtn').classList.add('active');
      document.getElementById('cropDataSection').classList.add('active');
      
      // Load crop data filtered by this crop
      loadCropDataFiltered(record.crop_id);
    });
    cropIdCell.appendChild(cropIdLink);
    
    // Name
    const nameCell = row.insertCell();
    nameCell.textContent = record.name || '';
    
    // Type
    const typeCell = row.insertCell();
    typeCell.textContent = record.type || '';
    
    // Book Count
    const bookCountCell = row.insertCell();
    bookCountCell.textContent = record.book_count || '0';
    bookCountCell.style.textAlign = 'center';
    bookCountCell.style.fontWeight = 'bold';
    if (parseInt(record.book_count) > 0) {
      bookCountCell.style.color = 'var(--accent-primary)';
    }
    
    // Image URL (thumbnail)
    const imageCell = row.insertCell();
    if (record.image_url) {
      const img = document.createElement('img');
      img.src = record.image_url;
      img.className = 'thumbnail-img';
      img.alt = record.name || 'Crop';
      img.addEventListener('click', () => window.open(record.image_url, '_blank'));
      imageCell.appendChild(img);
    } else {
      imageCell.textContent = '';
    }
    
    // Garden ID
    const gardenIdCell = row.insertCell();
    gardenIdCell.textContent = record.garden_id || '';
    
    // Created Date
    const createdCell = row.insertCell();
    if (record.created_date) {
      const date = new Date(record.created_date);
      createdCell.textContent = date.toLocaleDateString('en-AU', {
        year: '2-digit',
        month: 'short',
        day: 'numeric'
      });
    } else {
      createdCell.textContent = '';
    }
    
    // Edited Date
    const editedCell = row.insertCell();
    if (record.edited_date) {
      const date = new Date(record.edited_date);
      editedCell.textContent = date.toLocaleString('en-AU', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      });
    } else {
      editedCell.textContent = '';
    }
    
    // Deleted (tombstone flag)
    const deletedCell = row.insertCell();
    deletedCell.textContent = record.deleted ? 'Deleted' : '';
    deletedCell.style.textAlign = 'center';
    if (record.deleted) {
      deletedCell.style.color = 'var(--text-tertiary)';
      deletedCell.style.fontWeight = 'bold';
    }
    
    // Actions (Rename, Move, Copy, and Delete buttons)
    const actionsCell = row.insertCell();
    actionsCell.style.textAlign = 'center';
    actionsCell.style.display = 'flex';
    actionsCell.style.gap = '0.25rem';
    actionsCell.style.justifyContent = 'center';
    actionsCell.style.flexWrap = 'wrap';
    
    const renameBtn = document.createElement('button');
    renameBtn.className = 'action-btn';
    renameBtn.textContent = 'Rename';
    renameBtn.style.padding = '0.25rem 0.5rem';
    renameBtn.style.fontSize = '0.85rem';
    renameBtn.addEventListener('click', () => handleRenameCrop(record.crop_id, record.name));
    actionsCell.appendChild(renameBtn);
    
    const moveBtn = document.createElement('button');
    moveBtn.className = 'action-btn';
    moveBtn.textContent = 'Move';
    moveBtn.style.padding = '0.25rem 0.5rem';
    moveBtn.style.fontSize = '0.85rem';
    moveBtn.addEventListener('click', () => handleMoveCrop(record.crop_id, record.garden_id));
    actionsCell.appendChild(moveBtn);
    
    const copyBtn = document.createElement('button');
    copyBtn.className = 'action-btn secondary';
    copyBtn.textContent = 'Copy';
    copyBtn.style.padding = '0.25rem 0.5rem';
    copyBtn.style.fontSize = '0.85rem';
    copyBtn.addEventListener('click', () => handleCopyCrop(record.crop_id, record.name));
    actionsCell.appendChild(copyBtn);
    
    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'delete-btn';
    deleteBtn.textContent = 'Delete';
    deleteBtn.style.padding = '0.25rem 0.5rem';
    deleteBtn.style.fontSize = '0.85rem';
    deleteBtn.addEventListener('click', () => handleDeleteCropsRow(record.crop_id));
    actionsCell.appendChild(deleteBtn);
  });
  
  // Initialize selection count display
  updateSelectedCropsCount();
}

// Load crops filtered by a specific garden
// Load crops filtered by a specific garden
async function loadCropsDataFiltered(gardenId) {
  try {
    console.log(`Loading crops for garden: ${gardenId}`);
    
    // Fetch crops data filtered by garden from the server
    const response = await fetch(`/api/crops?garden=${encodeURIComponent(gardenId)}`);
    const filteredCrops = await response.json();
    
    // Store data for filtering/sorting
    allCropsData = filteredCrops;
    
    // Populate type filter dropdown
    populateCropTypeFilter(filteredCrops);
    
    // Switch to crops section
    document.querySelectorAll('.nav-btn').forEach(btn => btn.classList.remove('active'));
    document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
    document.getElementById('cropsBtn').classList.add('active');
    document.getElementById('cropsSection').classList.add('active');
    
    // Apply filters and sort (this updates info text and displays data)
    applyFiltersAndDisplay();
    
    // Set up listeners
    setupCropsCheckboxListener();
    setupCropsFilterListeners();
    setupSelectAllCropsCheckbox();
    setupBatchDeleteCropsButton();
    
  } catch (error) {
    console.error('Error loading crops for garden:', error);
    document.getElementById('cropsResultsInfo').textContent = 
      'Error loading crops data. See console for details.';
  }
}

// Load crop data filtered by a specific crop
async function loadCropDataFiltered(cropId) {
  try {
    console.log(`Loading crop data for crop: ${cropId}`);
    
    // Call the existing loadCropData function with the crop ID
    await loadCropData(cropId);
    
  } catch (error) {
    console.error('Error loading crop data:', error);
    document.getElementById('cropResultsInfo').textContent = 
      'Error loading crop data. See console for details.';
  }
}

// Load author details with current filter settings
async function loadAuthorDetailsWithFilters(authorName) {
  try {
    // Fetch both books and titles from API (no library filter - load all data once)
    const [booksResponse, titlesResponse] = await Promise.all([
      fetch(`/libraryData/author-books/${encodeURIComponent(authorName)}`),
      fetch(`/libraryData/author-titles/${encodeURIComponent(authorName)}`)
    ]);

    if (!booksResponse.ok) {
      throw new Error(`Failed to fetch author books: ${booksResponse.status}`);
    }
    if (!titlesResponse.ok) {
      throw new Error(`Failed to fetch author titles: ${titlesResponse.status}`);
    }

    const booksData = await booksResponse.json();
    const titlesData = await titlesResponse.json();

    // Store full data for client-side filtering
    currentAuthorFullData.books = booksData.books || [];
    currentAuthorFullData.titles = titlesData.titles || [];

    // Load title badges from the titles data
    loadAuthorTitleBadges(titlesData.titles || []);

    // Apply client-side filters and display
    applyAuthorDetailsClientFilters();
  } catch (error) {
    console.error('Error loading author details with filters:', error);
    throw error;
  }
}

// Apply all client-side filters and redisplay
function applyAuthorDetailsClientFilters() {
  let filteredBooks = [...currentAuthorFullData.books];
  let filteredTitles = [...currentAuthorFullData.titles];
  
  // Apply library filter client-side
  if (!currentAuthorFilters.libraries.includes('all') && currentAuthorFilters.libraries.length > 0) {
    filteredBooks = filteredBooks.filter(book => 
      currentAuthorFilters.libraries.includes(book.item_library_code)
    );
  }
  
  // Apply collection filter client-side
  if (!currentAuthorFilters.collections.includes('all') && currentAuthorFilters.collections.length > 0) {
    filteredBooks = filteredBooks.filter(book => 
      currentAuthorFilters.collections.includes(book.item_collection)
    );
  }

  // If library/collection filters are active, narrow titles to those present in filtered books
  if (!currentAuthorFilters.libraries.includes('all') || !currentAuthorFilters.collections.includes('all')) {
    const allowedTitles = new Set(
      filteredBooks
        .map(book => book.catalog_title)
        .filter(Boolean)
    );
    filteredTitles = filteredTitles.filter(titleData => {
      const titleName = titleData.catalog_title || titleData;
      return allowedTitles.has(titleName);
    });
  }

  // Apply title filter client-side
  if (!currentAuthorFilters.titles.includes('all') && currentAuthorFilters.titles.length > 0) {
    filteredBooks = filteredBooks.filter(book => 
      currentAuthorFilters.titles.includes(book.catalog_title)
    );
    filteredTitles = filteredTitles.filter(title => 
      currentAuthorFilters.titles.includes(title.catalog_title)
    );
  }

  // Get the author name from state
  const authorName = currentAuthorName || document.getElementById('authorDetailsName').textContent || 'Unknown';
  
  // Display filtered data
  displayAuthorDetails(
    { books: filteredBooks, author: authorName },
    { titles: filteredTitles, author: authorName }
  );
}

// Display author details in the author details section
function displayAuthorDetails(booksData, titlesData) {
  const books = Array.isArray(booksData.books) ? booksData.books : [];
  const titles = Array.isArray(titlesData.titles) ? titlesData.titles : [];
  const authorName = booksData.author || titlesData.author || 'Unknown';

  // Hide the placeholder message and show data
  document.getElementById('authorDetailsContent').style.display = 'none';
  document.getElementById('authorDetailsData').style.display = 'block';

  // Update summary stats
  document.getElementById('authorDetailsName').textContent = authorName;
  document.getElementById('authorDetailsTotalBooks').textContent = books.length.toString();

  // Calculate unique titles
  const uniqueTitles = Array.from(new Set(books.map(book => book.catalog_title).filter(Boolean)));
  document.getElementById('authorDetailsUniqueTitles').textContent = uniqueTitles.length.toString();

  // Calculate activity range
  const activityDates = books
    .map(book => book.item_last_activity_date)
    .filter(date => date && date !== null);
  
  if (activityDates.length > 0) {
    const sortedDates = activityDates.map(d => new Date(d)).sort((a, b) => a - b);
    const earliestDate = sortedDates[0];
    const latestDate = sortedDates[sortedDates.length - 1];
    
    const formatActivityDate = (date) => {
      return date.toLocaleDateString('en-US', { 
        month: 'short', 
        year: 'numeric' 
      });
    };
    
    const activityRange = `${formatActivityDate(earliestDate)} - ${formatActivityDate(latestDate)}`;
    document.getElementById('authorDetailsActivityRange').textContent = activityRange;
    document.getElementById('authorDetailsActivityRange').title = `Active from ${earliestDate.toLocaleDateString()} to ${latestDate.toLocaleDateString()}`;
  } else {
    document.getElementById('authorDetailsActivityRange').textContent = 'N/A';
    document.getElementById('authorDetailsActivityRange').title = 'No activity data available';
  }

  const uniqueLibraries = Array.from(new Set(books.map(book => book.item_library_code).filter(Boolean)));
  const librariesValue = uniqueLibraries.length === 0 ? '0' : uniqueLibraries.length.toString();
  const librariesElement = document.getElementById('authorDetailsLibraries');
  librariesElement.textContent = librariesValue;
  librariesElement.title = uniqueLibraries.join(', ');

  const uniqueCollections = Array.from(new Set(books.map(book => book.item_collection).filter(Boolean)));
  const collectionsValue = uniqueCollections.length === 0 ? '0' : uniqueCollections.length.toString();
  const collectionsElement = document.getElementById('authorDetailsCollections');
  collectionsElement.textContent = collectionsValue;
  collectionsElement.title = uniqueCollections.join(', ');

  // Display titles table
  displayAuthorTitlesTable(titles, authorName);
}

// Display author titles grouped by title with statistics
function displayAuthorTitlesTable(titles, authorName) {
  const resultsBody = document.getElementById('authorTitlesBody');
  const resultsInfo = document.getElementById('authorTitlesResultsInfo');

  resultsBody.innerHTML = '';

  if (!Array.isArray(titles) || titles.length === 0) {
    resultsInfo.textContent = `No titles found for ${authorName}.`;
    return;
  }

  const totalCopies = titles.reduce((sum, title) => sum + parseInt(title.total_copies || 0), 0);
  const totalCheckouts = titles.reduce((sum, title) => sum + parseInt(title.total_charges || 0), 0);
  resultsInfo.textContent = `Showing ${titles.length} unique titles with ${totalCopies} total copies and ${totalCheckouts} total checkouts`;

  const formatNumber = num => {
    if (!num || num === 0) return '0';
    return parseFloat(num).toFixed(1);
  };

  const formatInteger = num => {
    if (!num || num === 0) return '0';
    return parseInt(num).toString();
  };

  const createPercentageBar = (percentage) => {
    const percent = parseFloat(percentage) || 0;
    const barClass = percent >= 75 ? 'high' : percent >= 50 ? 'medium' : percent >= 25 ? 'low' : 'very-low';
    
    return `
      <div class="percentage-container">
        <div class="percentage-bar ${barClass}" style="width: ${percent}%"></div>
        <span class="percentage-text">${percent.toFixed(1)}%</span>
      </div>
    `;
  };

  titles.forEach(title => {
    const row = resultsBody.insertRow();
    
    // Make title clickable
    const titleCell = row.insertCell();
    if (title.catalog_title) {
      const titleLink = document.createElement('span');
      titleLink.textContent = title.catalog_title;
      titleLink.className = 'book-title-link';
      titleLink.style.cursor = 'pointer';
      titleLink.addEventListener('click', () => {
        loadTitleDetails(title.catalog_title);
      });
      titleCell.appendChild(titleLink);
    } else {
      titleCell.textContent = 'N/A';
    }
    
    row.insertCell().textContent = formatInteger(title.total_copies);
    row.insertCell().textContent = formatInteger(title.total_charges);
    row.insertCell().textContent = formatNumber(title.avg_charges_per_copy);
    row.insertCell().textContent = formatInteger(title.available_for_loan);
    
    const percentCell = row.insertCell();
    percentCell.innerHTML = `<div class="percentage-cell">${createPercentageBar(title.percentage_available)}</div>`;
    
    // Display top libraries (top 3)
    const topLibsCell = row.insertCell();
    if (Array.isArray(title.top_libraries) && title.top_libraries.length > 0) {
      const topThree = title.top_libraries.slice(0, 3);
      const libraryText = topThree.map(lib => 
        `${lib.item_library_code} (${lib.copy_count} copies, ${lib.total_charges} checkouts)`
      ).join(', ');
      topLibsCell.textContent = libraryText;
      topLibsCell.title = libraryText; // Full text on hover
    } else {
      topLibsCell.textContent = 'N/A';
    }
  });
}

// Display author books in the table
function displayAuthorBooksTable(books, authorName) {
  const resultsBody = document.getElementById('authorDetailsBody');
  const resultsInfo = document.getElementById('authorDetailsResultsInfo');

  resultsBody.innerHTML = '';

  if (!Array.isArray(books) || books.length === 0) {
    resultsInfo.textContent = `No books found for ${authorName} with at least 1 year of tracking data.`;
    return;
  }

  const uniqueLibraries = Array.from(new Set(books.map(book => book.item_library_code).filter(Boolean)));
  resultsInfo.textContent = `Showing ${books.length} books by ${authorName} across ${uniqueLibraries.length} libraries (min 1 year data per book)`;

  const formatDate = date => {
    if (!date) return 'N/A';
    const d = new Date(date);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${day}/${month}/${year}`;
  };

  const formatCost = cost => {
    if (!cost || cost === 0) return '$0.00';
    return `$${parseFloat(cost).toFixed(2)}`;
  };

  const formatTimeFrame = days => {
    if (!days && days !== 0) return 'N/A';
    if (days === 0) return 'Today';
    if (days === 1) return '1 day';
    return `${days} days`;
  };

  const formatTurnover = turnover => {
    if (!turnover || turnover === 0) return '0 charges/year';
    return `${parseFloat(turnover).toFixed(1)} charges/year`;
  };

  const formatCharges = charges => {
    if (!charges && charges !== 0) return '0';
    return charges.toString();
  };

  const formatStatus = status => {
    const statusClass = status === 'AVAILABLE' ? 'status-available' :
                       status === 'ON-LOAN' ? 'status-on-loan' :
                       status === 'MISSING' ? 'status-missing' :
                       status === 'LOST-ASSUM' ? 'status-lost' : '';
    return `<span class="status-badge ${statusClass}">${status || 'N/A'}</span>`;
  };

  books.forEach(book => {
    const row = resultsBody.insertRow();
    row.insertCell().textContent = book.catalog_title || 'N/A';
    
    // Make barcode clickable to open item details
    const barcodeCell = row.insertCell();
    if (book.item_barcode) {
      const barcodeLink = document.createElement('a');
      barcodeLink.href = `/item-details.html?barcode=${encodeURIComponent(book.item_barcode)}`;
      barcodeLink.textContent = book.item_barcode;
      barcodeLink.className = 'book-author-link';
      barcodeCell.appendChild(barcodeLink);
    } else {
      barcodeCell.textContent = 'N/A';
    }
    
    row.insertCell().textContent = book.item_library_code || 'N/A';
    row.insertCell().textContent = book.item_collection || 'N/A';

    const statusCell = row.insertCell();
    statusCell.innerHTML = formatStatus(book.item_status);

    row.insertCell().textContent = formatCost(book.item_price);
    row.insertCell().textContent = formatDate(book.item_created_date);
    row.insertCell().textContent = formatCharges(book.item_legacy_total_charges);
    row.insertCell().textContent = formatTimeFrame(book.time_frame);
    row.insertCell().textContent = formatTurnover(book.average_annual_turnover);
  });
}
// Load title details when a title is clicked
async function loadTitleDetails(titleName, updateUrl = true) {
  if (!titleName) {
    console.error('No title provided');
    return;
  }

  try {
    console.log(`Loading details for title: ${titleName}`);

    // Update URL with title parameter if requested
    if (updateUrl) {
      const newUrl = `${window.location.pathname}?title=${encodeURIComponent(titleName)}`;
      window.history.pushState({ title: titleName }, '', newUrl);
    }

    // Switch to Title Details section
    document.querySelectorAll('.nav-btn').forEach(btn => btn.classList.remove('active'));
    document.querySelectorAll('.section').forEach(section => section.classList.remove('active'));
    document.getElementById('titleDetailsSection').classList.add('active');

    // Set title name for display and filtering
    currentTitleName = titleName;
    document.getElementById('titleDetailsName').textContent = titleName;

    // Show loading state
    const titleDetailsContent = document.getElementById('titleDetailsContent');
    titleDetailsContent.innerHTML = '<div class="no-selection-message"><p>Loading title details...</p></div>';
    titleDetailsContent.style.display = 'block';
    document.getElementById('titleDetailsData').style.display = 'none';

    // Fetch details from API
    const response = await fetch(`/libraryData/title-details/${encodeURIComponent(titleName)}`);

    if (!response.ok) {
      throw new Error(`Failed to fetch title details: ${response.status}`);
    }

    const data = await response.json();

    // Store data for client-side filtering
    currentTitleFullData.items = Array.isArray(data.items) ? data.items : [];
    
    // Reset filter state
    currentTitleFilters.libraries = ['all'];
    
    // Load filter badges
    await loadTitleLibraryBadges(titleName);
    
    // Apply initial filters and display
    applyTitleDetailsClientFilters();
    
  } catch (error) {
    console.error('Error loading title details:', error);
    document.getElementById('titleDetailsContent').innerHTML =
      `<div class="no-selection-message"><p style="color: red;">Error loading title details: ${error.message}</p></div>`;
  }
}

// Display title details with filtered items
function displayTitleDetailsFiltered(items) {
  // Hide placeholder, show data
  document.getElementById('titleDetailsContent').style.display = 'none';
  document.getElementById('titleDetailsData').style.display = 'block';

  const titleName = currentTitleName || document.getElementById('titleDetailsName').textContent || 'Unknown';
  document.getElementById('titleDetailsName').textContent = titleName;
  
  // Calculate summary statistics from filtered items
  const totalCopies = items.length;
  const totalCheckouts = items.reduce((sum, item) => sum + (item.item_legacy_total_charges || 0), 0);

  // Update summary stats
  document.getElementById('titleDetailsTotalCopies').textContent = totalCopies.toString();
  document.getElementById('titleDetailsTotalCheckouts').textContent = totalCheckouts.toString();

  // Update author and collection based on filtered items (get unique values from filtered data)
  const authors = Array.from(new Set(items.map(item => item.catalog_author).filter(Boolean)));
  const authorText = authors.length === 1 ? authors[0] : (authors.length > 1 ? `${authors.length} authors` : 'N/A');
  document.getElementById('titleDetailsAuthor').textContent = authorText;

  const collections = Array.from(new Set(items.map(item => item.item_collection).filter(Boolean)));
  const collectionText = collections.length === 1 ? collections[0] : (collections.length > 1 ? `${collections.length} collections` : 'N/A');
  document.getElementById('titleDetailsCollection').textContent = collectionText;

  const activityElement = document.getElementById('titleDetailsActivityRange');
  const activityDates = items
    .map(item => item.item_last_activity_date || item.item_created_date)
    .filter(date => date);

  if (activityDates.length > 0) {
    const sortedDates = activityDates.map(date => new Date(date)).filter(date => !Number.isNaN(date.getTime()))
      .sort((a, b) => a - b);
    if (sortedDates.length > 0) {
      const earliestDate = sortedDates[0];
      const latestDate = sortedDates[sortedDates.length - 1];
      const formatActivityDate = date => date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
      activityElement.textContent = `${formatActivityDate(earliestDate)} - ${formatActivityDate(latestDate)}`;
      activityElement.title = `Active from ${earliestDate.toLocaleDateString()} to ${latestDate.toLocaleDateString()}`;
    } else {
      activityElement.textContent = 'N/A';
      activityElement.title = 'No activity data available';
    }
  } else {
    activityElement.textContent = 'N/A';
    activityElement.title = 'No activity data available';
  }

  // Display library statistics with filtered items
  displayTitleLibraryStats(items, titleName);
  
  // Display items table with filtered items
  displayTitleItemsTable(items, titleName);
}

// Display title details in the title details section
function displayTitleDetails(data) {
  const items = Array.isArray(data.items) ? data.items : [];
  const titleName = data.title || 'Unknown';

  // Hide the placeholder message
  document.getElementById('titleDetailsContent').style.display = 'none';
  document.getElementById('titleDetailsData').style.display = 'block';

  // Update summary stats
  document.getElementById('titleDetailsName').textContent = titleName;
  const authorName = items.find(item => item.catalog_author)?.catalog_author || 'N/A';
  const collectionName = items.find(item => item.item_collection)?.item_collection || 'N/A';
  document.getElementById('titleDetailsAuthor').textContent = authorName;
  document.getElementById('titleDetailsCollection').textContent = collectionName;
  
  // Display filtered version
  displayTitleDetailsFiltered(items);
}

// Display title library statistics
function displayTitleLibraryStats(items, titleName) {
  const resultsBody = document.getElementById('titleLibraryBody');
  const resultsInfo = document.getElementById('titleLibraryResultsInfo');

  resultsBody.innerHTML = '';

  if (!Array.isArray(items) || items.length === 0) {
    resultsInfo.textContent = `No copies found for this title.`;
    return;
  }

  // Group by library
  const libraryStats = {};
  items.forEach(item => {
    const library = item.item_library_code || 'Unknown';
    if (!libraryStats[library]) {
      libraryStats[library] = {
        copies: 0,
        totalCheckouts: 0,
        available: 0
      };
    }
    libraryStats[library].copies++;
    libraryStats[library].totalCheckouts += item.item_legacy_total_charges || 0;
    if (['AVAILABLE'].includes(item.item_status)) {
      libraryStats[library].available++;
    }
  });

  // Convert to array and sort by checkouts
  const libraryArray = Object.entries(libraryStats).map(([library, stats]) => ({
    library,
    ...stats
  })).sort((a, b) => b.totalCheckouts - a.totalCheckouts);

  const uniqueLibraries = libraryArray.length;
  resultsInfo.textContent = `Showing ${items.length} copies across ${uniqueLibraries} libraries`;

  libraryArray.forEach(stat => {
    const row = resultsBody.insertRow();
    row.insertCell().textContent = stat.library;
    row.insertCell().textContent = stat.copies.toString();
    row.insertCell().textContent = stat.totalCheckouts.toString();
    
    const avgCheckouts = stat.copies > 0 ? (stat.totalCheckouts / stat.copies).toFixed(1): '0.0';
    row.insertCell().textContent = avgCheckouts;
  });
}

// Display title items in the table
function displayTitleItemsTable(items, titleName) {
  const resultsBody = document.getElementById('titleDetailsBody');
  const resultsInfo = document.getElementById('titleDetailsResultsInfo');

  resultsBody.innerHTML = '';

  if (!Array.isArray(items) || items.length === 0) {
    resultsInfo.textContent = `No items found for ${titleName}.`;
    return;
  }

  resultsInfo.textContent = `Showing all ${items.length} copies of "${titleName}"`;

  const formatDate = date => {
    if (!date) return 'N/A';
    const d = new Date(date);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${day}/${month}/${year}`;
  };

  const formatCost = cost => {
    if (!cost || cost === 0) return '$0.00';
    return `$${parseFloat(cost).toFixed(2)}`;
  };

  const formatTimeFrame = days => {
    if (!days && days !== 0) return 'N/A';
    if (days === 0) return 'Today';
    if (days === 1) return '1 day';
    return `${days} days`;
  };

  const formatTurnover = turnover => {
    if (!turnover || turnover === 0) return '0 charges/year';
    return `${parseFloat(turnover).toFixed(1)} charges/year`;
  };

  const formatCharges = charges => {
    if (!charges && charges !== 0) return '0';
    return charges.toString();
  };

  const formatStatus = status => {
    const statusClass = status === 'AVAILABLE' ? 'status-available' :
                       status === 'ON-LOAN' ? 'status-on-loan' :
                       status === 'MISSING' ? 'status-missing' :
                       status === 'LOST-ASSUM' ? 'status-lost' : '';
    return `<span class="status-badge ${statusClass}">${status || 'N/A'}</span>`;
  };

  items.forEach(item => {
    const row = resultsBody.insertRow();
    
    // Make barcode clickable to open item details
    const barcodeCell = row.insertCell();
    if (item.item_barcode) {
      const barcodeLink = document.createElement('a');
      barcodeLink.href = `/item-details.html?barcode=${encodeURIComponent(item.item_barcode)}`;
      barcodeLink.textContent = item.item_barcode;
      barcodeLink.className = 'book-author-link';
      barcodeCell.appendChild(barcodeLink);
    } else {
      barcodeCell.textContent = 'N/A';
    }
    
    row.insertCell().textContent = item.item_library_code || 'N/A';

    const statusCell = row.insertCell();
    statusCell.innerHTML = formatStatus(item.item_status);

    row.insertCell().textContent = formatCost(item.item_price);
    row.insertCell().textContent = formatDate(item.item_created_date);
    row.insertCell().textContent = formatDate(item.item_last_activity_date);
    row.insertCell().textContent = formatCharges(item.item_legacy_total_charges);
    row.insertCell().textContent = formatTimeFrame(item.time_frame);
    row.insertCell().textContent = formatTurnover(item.average_annual_turnover);
  });
}

// -------------------------------------------------------------------------
// BISAC Map viewer
// -------------------------------------------------------------------------

// (BISAC map moved to bisac-map.js and bisac-keywords.js)
