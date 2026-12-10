// Crop Data page JavaScript

// State
let currentGardenId = '';
let currentCropId = '';
let currentSource = 'gardens';
let currentEmbedMode = false;

function isEmbedded() {
  try {
    return window.self !== window.top;
  } catch (_error) {
    return false;
  }
}

function resolveSource(value) {
  return value === 'myaccount' ? 'myaccount' : 'gardens';
}

function navigateBackToSource() {
  if (currentSource === 'myaccount') {
    if (isEmbedded()) {
      window.parent.postMessage({
        type: 'embedded-tab-navigation',
        interfaceName: 'myaccount',
        tabId: 'myAccountBtn',
        src: '/my-account.html?embed=1'
      }, '*');
      return;
    }

    window.location.href = '/my-account.html';
    return;
  }

  if (isEmbedded()) {
    window.parent.postMessage({
      type: 'embedded-tab-navigation',
      interfaceName: 'appdata',
      tabId: 'appDataGardensBtn',
      src: '/gardens.html?embed=1'
    }, '*');
    return;
  }

  window.location.href = '/gardens.html';
}

function navigateToMainMenu() {
  if (isEmbedded()) {
    window.parent.postMessage({
      type: 'embedded-tab-navigation',
      interfaceName: 'myaccount',
      tabId: 'myAccountBtn',
      src: '/my-account.html?embed=1'
    }, '*');
    return;
  }

  window.location.href = '/';
}

let lastReportedFrameHeight = 0;
let resizeDebounceTimer = null;

function notifyParentFrameHeight(force = false) {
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
  if (!force && Math.abs(nextHeight - lastReportedFrameHeight) < 12) return;

  lastReportedFrameHeight = nextHeight;
  window.parent.postMessage({
    type: 'resize-embedded-frame',
    frameId: 'appDataGardensFrame',
    height: nextHeight,
  }, '*');
}

function requestNotifyParentFrameHeight(force = false, delay = 0) {
  if (resizeDebounceTimer) {
    clearTimeout(resizeDebounceTimer);
  }

  if (delay > 0) {
    resizeDebounceTimer = setTimeout(() => {
      notifyParentFrameHeight(force);
    }, delay);
    return;
  }

  notifyParentFrameHeight(force);
}

// Format a date value as a date string in AEST/AEDT (Australia/Sydney)
function formatDateAEST(value) {
  if (!value) return '';
  return new Date(value).toLocaleDateString('en-AU', { timeZone: 'Australia/Sydney' });
}

// Format a date value as a date+time string in AEST/AEDT (Australia/Sydney)
function formatDateTimeAEST(value) {
  if (!value) return '';
  return new Date(value).toLocaleString('en-AU', {
    timeZone: 'Australia/Sydney',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false
  });
}

// Handle logout
async function handleLogout() {
  try {
    const response = await fetch('/api/logout', {
      method: 'POST'
    });
    
    if (response.ok) {
      window.location.href = '/login.html';
    }
  } catch (error) {
    console.error('Error logging out:', error);
    alert('Error logging out. Please try again.');
  }
}

// Wait for DOM to be fully loaded
document.addEventListener('DOMContentLoaded', function() {
  // Add logout functionality
  const logoutBtn = document.getElementById('logoutBtn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', handleLogout);
  }

  // Set up back to crops buttons
  const backBtn1 = document.getElementById('backToCropsBtn');
  const backBtn2 = document.getElementById('backToCropsBtn2');
  if (backBtn1) {
    backBtn1.addEventListener('click', backToCrops);
  }
  if (backBtn2) {
    backBtn2.addEventListener('click', backToCrops);
  }

  const cropDataGardensBtn = document.getElementById('cropDataGardensBtn');
  if (cropDataGardensBtn) {
    cropDataGardensBtn.addEventListener('click', navigateBackToSource);
  }

  const cropDataMainMenuBtn = document.getElementById('cropDataMainMenuBtn');
  if (cropDataMainMenuBtn) {
    cropDataMainMenuBtn.addEventListener('click', navigateToMainMenu);
  }

  // Set up refresh button
  const refreshBtn = document.getElementById('refreshCropDataBtn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', refreshCropDataTable);
  }

  // Set up include deleted checkbox
  const includeDeletedCheckbox = document.getElementById('cropDataDetailsIncludeDeletedCheckbox');
  if (includeDeletedCheckbox) {
    includeDeletedCheckbox.addEventListener('change', loadCropDataDetails);
  }

  // Set up select all checkbox
  const selectAllCheckbox = document.getElementById('cropDataDetailsSelectAllCheckbox');
  if (selectAllCheckbox) {
    selectAllCheckbox.addEventListener('change', handleSelectAllBooks);
  }

  // Set up batch delete button
  const batchDeleteBtn = document.getElementById('cropDataDetailsBatchDeleteBtn');
  if (batchDeleteBtn) {
    batchDeleteBtn.addEventListener('click', handleBatchDeleteBooks);
  }

  // Get garden and crop from URL parameters
  const urlParams = new URLSearchParams(window.location.search);
  currentGardenId = urlParams.get('garden');
  currentCropId = urlParams.get('crop');
  currentSource = resolveSource(urlParams.get('source'));
  currentEmbedMode = urlParams.get('embed') === '1';

  if (currentGardenId && currentCropId) {
    // Load crop data
    loadCropDataDetails();
  } else {
    // No crop specified, show message
    document.getElementById('cropDataDetailsContent').style.display = 'block';
    document.getElementById('cropDataDetailsData').style.display = 'none';
  }
});

// Navigate back to crops page
function backToCrops() {
  if (currentGardenId) {
    const embedSuffix = currentEmbedMode ? '&embed=1' : '';
    window.location.href = `/crops.html?garden=${encodeURIComponent(currentGardenId)}&source=${encodeURIComponent(currentSource)}${embedSuffix}`;
  } else {
    navigateBackToSource();
  }
}

// Load crop data details from API
async function loadCropDataDetails() {
  if (!currentCropId) {
    console.error('No crop provided');
    return;
  }

  try {
    console.log(`Loading crop data for crop: ${currentCropId}`);

    // Update display
    document.getElementById('cropIdDisplay').textContent = currentCropId;
    document.getElementById('gardenIdDisplay').textContent = currentGardenId || 'Unknown';

    // Check if we should include deleted records
    const includeDeleted = document.getElementById('cropDataDetailsIncludeDeletedCheckbox')?.checked || false;
    const queryParam = includeDeleted ? `?crop_id=${encodeURIComponent(currentCropId)}&includeDeleted=true` : `?crop_id=${encodeURIComponent(currentCropId)}`;
    
    const response = await fetch(`/api/cropdata${queryParam}`);
    const cropDataItems = await response.json();

    // Show data section
    document.getElementById('cropDataDetailsContent').style.display = 'none';
    document.getElementById('cropDataDetailsData').style.display = 'block';

    // Update info text
    document.getElementById('cropDataDetailsResultsInfo').textContent = 
      `Showing ${cropDataItems.length} item(s) in crop: ${currentCropId}`;

    // Display crop data
    displayCropDataDetailsTable(cropDataItems);
    requestNotifyParentFrameHeight(true, 50);

  } catch (error) {
    console.error('Error loading crop data details:', error);
    document.getElementById('cropDataDetailsResultsInfo').textContent = 
      'Error loading crop data. See console for details.';
  }
}

// Display crop data in the details table
function displayCropDataDetailsTable(cropDataItems) {
  const resultsTable = document.getElementById('cropDataDetailsResultsTable');
  const resultsBody = resultsTable.querySelector('tbody');
  
  // Clear existing rows
  resultsBody.innerHTML = '';
  
  // If no data, show a message
  if (!cropDataItems || cropDataItems.length === 0) {
    const row = resultsBody.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 32; // Updated for checkbox + actions column
    cell.textContent = 'No crop data available for this crop';
    cell.style.textAlign = 'center';
    cell.style.padding = '2rem';
    return;
  }
  
  // Populate table rows
  cropDataItems.forEach(item => {
    const row = resultsBody.insertRow();
    
    // Checkbox
    const checkboxCell = row.insertCell();
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'cropdata-details-checkbox';
    checkbox.dataset.cropId = item.crop_id;
    checkbox.dataset.itemBarcode = item.item_barcode;
    checkbox.addEventListener('change', updateSelectedBooksCount);
    checkboxCell.appendChild(checkbox);
    
    // Crop ID
    const cropIdCell = row.insertCell();
    cropIdCell.textContent = item.crop_id || '';
    
    // Author
    const authorCell = row.insertCell();
    authorCell.textContent = item.author || '';
    
    // Title
    const titleCell = row.insertCell();
    titleCell.textContent = item.title || '';

    // ISBN
    const isbnCell = row.insertCell();
    isbnCell.textContent = item.isbn || '';
    
    // Cover (image thumbnail)
    const coverCell = row.insertCell();
    if (item.cover_url) {
      const img = document.createElement('img');
      img.src = item.cover_url;
      img.className = 'thumbnail-img';
      img.alt = 'Cover';
      img.style.maxWidth = '50px';
      img.style.maxHeight = '50px';
      img.style.cursor = 'pointer';
      img.addEventListener('click', () => window.open(item.cover_url, '_blank'));
      coverCell.appendChild(img);
    } else {
      coverCell.textContent = '';
    }
    
    // Notes
    const notesCell = row.insertCell();
    const noteText = item.notes || '';
    notesCell.textContent = noteText.length > 50 ? noteText.substring(0, 50) + '...' : noteText;
    notesCell.title = noteText; // Full text on hover
    
    // Status
    const statusCell = row.insertCell();
    statusCell.textContent = item.status || '';
    if (item.status) {
      statusCell.className = 'status-badge status-' + item.status.toLowerCase().replace(/\s+/g, '-');
    }
    
    // Remaining cells
    const remainingCells = [
      item.item_library_code,
      item.item_barcode,
      item.item_call_number,
      item.item_collection,
      item.item_type,
      item.item_status,
      item.catalog_author,
      item.catalog_title,
      item.item_category1,
      item.item_category2,
      item.item_category3,
      item.item_category4,
      item.item_category5,
      formatDateAEST(item.item_created_date),
      formatDateAEST(item.item_last_activity_date),
      item.item_legacy_total_charges,
      item.item_price,
      item.time_frame,
      item.average_annual_turnover,
      formatDateTimeAEST(item.last_edited),
      item.user_selected ? 'Yes' : 'No',
      item.user_status,
      item.deleted ? 'Yes' : 'No'
    ];
    
    remainingCells.forEach(cellValue => {
      const cell = row.insertCell();
      cell.textContent = cellValue || '';
    });
    
    // Actions column - Delete button
    const actionsCell = row.insertCell();
    actionsCell.style.textAlign = 'center';
    
    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'delete-btn';
    deleteBtn.textContent = 'Delete';
    deleteBtn.style.padding = '0.25rem 0.5rem';
    deleteBtn.style.fontSize = '0.85rem';
    deleteBtn.addEventListener('click', () => handleDeleteBook(item.crop_id, item.item_barcode));
    actionsCell.appendChild(deleteBtn);
    
    // Mark deleted rows with reduced opacity
    if (item.deleted) {
      row.style.opacity = '0.6';
    }
  });
  
  // Initialize selection count display
  updateSelectedBooksCount();
  requestNotifyParentFrameHeight(true, 50);
}

// Handle select all checkbox
function handleSelectAllBooks(e) {
  const checkboxes = document.querySelectorAll('.cropdata-details-checkbox');
  checkboxes.forEach(cb => {
    cb.checked = e.target.checked;
  });
  updateSelectedBooksCount();
}

// Update selected books count display
function updateSelectedBooksCount() {
  const checkboxes = document.querySelectorAll('.cropdata-details-checkbox:checked');
  const count = checkboxes.length;
  const countDisplay = document.getElementById('cropDataDetailsSelectedCount');
  const batchDeleteBtn = document.getElementById('cropDataDetailsBatchDeleteBtn');
  
  if (count > 0) {
    countDisplay.textContent = `${count} book(s) selected`;
    batchDeleteBtn.style.display = 'inline-block';
  } else {
    countDisplay.textContent = '';
    batchDeleteBtn.style.display = 'none';
  }
}

// Handle deleting a single book
async function handleDeleteBook(cropId, itemBarcode) {
  if (!confirm(`Are you sure you want to delete this book (Barcode: ${itemBarcode})?`)) {
    return;
  }
  
  try {
    // Send DELETE request to soft-delete the book
    const response = await fetch(`/api/cropdata/${encodeURIComponent(cropId)}/${encodeURIComponent(itemBarcode)}`, {
      method: 'DELETE'
    });
    
    const result = await response.json();
    
    if (result.success) {
      // Reload data
      await loadCropDataDetails();
      
      // Show success message
      alert('Book deleted successfully!');
    } else {
      throw new Error(result.error || 'Failed to delete book');
    }
    
  } catch (error) {
    console.error('Error deleting book:', error);
    alert('Error deleting book: ' + error.message);
  }
}

// Handle batch delete books
async function handleBatchDeleteBooks() {
  const checkboxes = document.querySelectorAll('.cropdata-details-checkbox:checked');
  
  if (checkboxes.length === 0) {
    return;
  }
  
  // Build array of records to delete
  const booksToDelete = Array.from(checkboxes).map(cb => ({
    crop_id: cb.dataset.cropId,
    item_barcode: cb.dataset.itemBarcode
  }));
  
  if (!confirm(`Are you sure you want to delete ${booksToDelete.length} book(s)?`)) {
    return;
  }
  
  try {
    // Use the delta sync endpoint with deleted flag
    // Build the records with deleted: true
    const records = booksToDelete.map(book => ({
      crop_id: book.crop_id,
      item_barcode: book.item_barcode,
      deleted: true,
      last_edited: new Date().toISOString()
    }));
    
    const response = await fetch('/api/cropdata/delta', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(records)
    });
    
    const result = await response.json();
    
    if (result.success) {
      // Reload data
      await loadCropDataDetails();
      
      // Show success message
      alert(`Successfully deleted ${booksToDelete.length} book(s)`);
    } else {
      throw new Error(result.error || 'Failed to delete books');
    }
    
  } catch (error) {
    console.error('Error batch deleting books:', error);
    alert('Error deleting books: ' + error.message);
  }
}

// Refresh crop data table without reloading the page
async function refreshCropDataTable() {
  try {
    document.getElementById('refreshCropDataBtn').disabled = true;
    document.getElementById('refreshCropDataBtn').textContent = '⏳ Refreshing...';
    
    await loadCropDataDetails();
    
    document.getElementById('refreshCropDataBtn').textContent = '🔄 Refresh';
    document.getElementById('refreshCropDataBtn').disabled = false;
  } catch (error) {
    console.error('Error refreshing crop data:', error);
    document.getElementById('refreshCropDataBtn').textContent = '🔄 Refresh';
    document.getElementById('refreshCropDataBtn').disabled = false;
  }
}
