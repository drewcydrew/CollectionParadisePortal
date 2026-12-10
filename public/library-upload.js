// library-upload.js
// Handles all library book data upload functionality and triggers the
// full post-upload pipeline (BISAC, Geography, DEI, Quantities).
//
// Depends on globals in script.js:
//   parseCSVContent(text)            — shared CSV parser
//   parseDateDDMMYYYY(val)           — date normaliser
//   excelDateToISO(val)              — Excel serial date converter
//   loadLibraryData()

(function () {
  'use strict';

  const libraryUploadState = {
    metadata: {
      lastUpdated: null,
      uploadedBy: null,
      recordCount: 0,
    },
  };

  function formatLibraryTimestamp(value) {
    if (!value) return 'Never';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'Unknown';
    return date.toLocaleString();
  }

  function renderLibraryMetadata() {
    const el = document.getElementById('libraryLastUpdatedValue');
    if (!el) return;

    const { lastUpdated, uploadedBy, recordCount } = libraryUploadState.metadata;
    const stamp = formatLibraryTimestamp(lastUpdated);
    if (uploadedBy) {
      el.textContent = `${stamp} by ${uploadedBy} (${recordCount} records)`;
      return;
    }
    el.textContent = stamp;
  }

  async function loadLibraryMetadata() {
    try {
      const response = await fetch('/api/update-library-data/metadata');
      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload.error || 'Failed to load library metadata');
      }

      const metadata = payload.metadata || {};
      libraryUploadState.metadata = {
        lastUpdated: metadata.lastUpdated || null,
        uploadedBy: metadata.uploadedBy || null,
        recordCount: Number(metadata.recordCount) || 0,
      };
      renderLibraryMetadata();
    } catch (error) {
      console.error('Error loading library metadata:', error);
      libraryUploadState.metadata = { lastUpdated: null, uploadedBy: null, recordCount: 0 };
      renderLibraryMetadata();
    }
  }

  // -------------------------------------------------------------------------
  // parseLibraryCSV
  // Wraps the shared parseCSVContent() utility with library-specific
  // column validation.
  // -------------------------------------------------------------------------
  function parseLibraryCSV(csvContent) {
    try {
      const records = parseCSVContent(csvContent);

      if (records.length === 0) {
        console.error('No records found in library CSV');
        return [];
      }

      const firstRecord = records[0];
      const availableFields = Object.keys(firstRecord);
      console.log('Available fields in library CSV:', availableFields);

      const requiredFields = [
        'Item_Library_Code',
        'Item_Barcode',
        'Item_Call_Number',
        'Item_Collection',
        'Item_Type',
        'Item_Status',
        'Item_Category1',
        'Item_Category2',
        'Item_Category3',
        'Item_Category4',
        'Item_Category5',
        'Item_Created_Date',
        'Item_Last_Activity_Date',
        'Item_Legacy_Total_Charges',
      ];

      const missingFields = requiredFields.filter(f => !availableFields.includes(f));
      if (missingFields.length > 0) {
        alert(
          `CSV file is missing required columns:\n\n` +
          `Required: ${requiredFields.join(', ')}\n\n` +
          `Found: ${availableFields.join(', ')}\n\n` +
          `Missing: ${missingFields.join(', ')}`
        );
        return [];
      }

      console.log(`Successfully parsed ${records.length} library records from CSV`);
      return records;
    } catch (error) {
      console.error('Error parsing library CSV:', error);
      alert('Error parsing CSV file. Please check the file format and try again.');
      return [];
    }
  }

  // -------------------------------------------------------------------------
  // uploadLibraryCSVData
  // Uploads records in 2 000-record chunks, then runs the full server-side
  // post-upload pipeline.
  // -------------------------------------------------------------------------
  async function uploadLibraryCSVData(records) {

    const uploadStatus      = document.getElementById('libraryUploadStatus');
    const progressContainer = document.getElementById('libraryProgressContainer');
    const progressFill      = document.getElementById('libraryProgressFill');
    const progressText      = document.getElementById('libraryProgressText');

    const chunkSize    = 2000;
    const totalRecords = records.length;
    const chunks       = [];
    for (let i = 0; i < totalRecords; i += chunkSize) {
      chunks.push(records.slice(i, i + chunkSize));
    }

    uploadStatus.textContent = `Preparing ${totalRecords} records in ${chunks.length} chunks…`;

    progressContainer.style.display = 'flex';
    progressFill.style.width = '0%';
    progressText.textContent = '0%';

    try {
      const controller = new AbortController();
      const timeoutId  = setTimeout(() => controller.abort(), 600000); // 10 min

      progressFill.style.width = '5%';
      progressText.textContent = '5%';
      uploadStatus.textContent = 'Processing data…';

      await new Promise(resolve => setTimeout(resolve, 100));

      const startTime       = new Date();
      let uploadedRecords   = 0;

      for (let i = 0; i < chunks.length; i++) {
        const chunk        = chunks[i];
        const isFirstChunk = i === 0;
        const isLastChunk  = i === chunks.length - 1;

        const chunkStartProgress = 5 + Math.floor((i / chunks.length) * 90);
        progressFill.style.width  = `${chunkStartProgress}%`;
        progressText.textContent  = `${chunkStartProgress}%`;
        uploadStatus.textContent  = `Uploading chunk ${i + 1} of ${chunks.length} (${chunk.length} records)…`;

        const response = await fetch('/libraryData/upload-csv', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ records: chunk, isFirstChunk, isLastChunk, chunkIndex: i, totalChunks: chunks.length }),
          signal: controller.signal,
        });

        if (!response.ok) throw new Error(`Server error: ${response.status}`);

        const result = await response.json();
        if (!result.success) throw new Error(result.error || 'Unknown server error');

        uploadedRecords += chunk.length;
        const progressPercent = 5 + Math.floor((uploadedRecords / totalRecords) * 90);
        progressFill.style.width = `${progressPercent}%`;
        progressText.textContent = `${progressPercent}%`;
        uploadStatus.textContent =
          `Processed ${uploadedRecords} of ${totalRecords} records (${Math.round((uploadedRecords / totalRecords) * 100)}%)…`;

        await new Promise(resolve => setTimeout(resolve, 500));
      }

      const elapsed = Math.round((new Date() - startTime) / 1000);
      clearTimeout(timeoutId);

      progressFill.style.width = '100%';
      progressText.textContent = '100%';

      // Clear server-side cache
      try {
        await fetch('/api/clear-cache', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
      } catch (e) {
        console.warn('Failed to clear cache:', e);
      }

      // Collapse upload progress bar before pipeline orchestration begins
      setTimeout(() => { progressContainer.style.display = 'none'; }, 1500);

      uploadStatus.textContent = `Upload complete (${totalRecords} records, ${elapsed}s). Starting full pipeline…`;
      await runPostUploadPipeline(uploadStatus, totalRecords, elapsed);

    } catch (error) {
      progressFill.style.backgroundColor = '#e74c3c';
      progressFill.style.width            = '100%';
      progressText.textContent            = 'Error';

      if (error.name === 'AbortError') {
        uploadStatus.textContent = 'Upload timed out. Try with fewer records or smaller chunks.';
      } else {
        console.error('Upload error:', error);
        uploadStatus.textContent = `Error: ${error.message}`;
      }
    }
  }

  // -------------------------------------------------------------------------
  // runPostUploadPipeline
  // Starts /api/update-library-data/run-classifications and polls until
  // completion. The backend runs BISAC, Geography, DEI and Quantities.
  // -------------------------------------------------------------------------
  async function runPostUploadPipeline(uploadStatus, totalRecords, uploadSeconds) {
    let startPayload;
    try {
      const startResponse = await fetch('/api/update-library-data/run-classifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      });

      startPayload = await startResponse.json();
      if (!startResponse.ok || !startPayload.jobId) {
        throw new Error(startPayload.error || 'Failed to start pipeline');
      }
    } catch (error) {
      uploadStatus.textContent = `Upload complete, but failed to start pipeline: ${error.message}`;
      return;
    }

    const jobId = startPayload.jobId;
    const stageLabels = {
      'bisac-classify': 'BISAC classification',
      'geo-classify': 'Geography classification',
      'dei-classify': 'DEI classification',
      'quantity-recalc': 'Quantity recalculation',
      finalizing: 'Finalizing metadata',
      done: 'Complete',
    };

    while (true) {
      await new Promise((resolve) => setTimeout(resolve, 2000));

      let statusPayload;
      try {
        const statusResponse = await fetch(`/api/update-library-data/status?jobId=${encodeURIComponent(jobId)}`);
        statusPayload = await statusResponse.json();
        if (!statusResponse.ok) {
          throw new Error(statusPayload.error || 'Failed to poll pipeline status');
        }
      } catch (error) {
        uploadStatus.textContent = `Pipeline polling error: ${error.message}`;
        return;
      }

      const currentStage = statusPayload.phase || 'running';
      const label = stageLabels[currentStage] || currentStage;
      uploadStatus.textContent = `Upload complete (${totalRecords} records, ${uploadSeconds}s). Running: ${label}…`;

      if (statusPayload.status === 'running') {
        continue;
      }

      if (statusPayload.status === 'completed') {
        uploadStatus.textContent = `✅ Upload + full pipeline completed (${totalRecords} records, ${uploadSeconds}s).`;
        uploadStatus.title = '';
      } else if (statusPayload.status === 'partial') {
        const failedStages = statusPayload.result?.failedStages || [];
        console.warn('[pipeline] Pipeline completed with partial failures:', failedStages);
        const failedStageNames = failedStages
          .map((s) => s.stage)
          .filter(Boolean)
          .join(', ');
        const failedSummary = failedStages
          .map((s) => `${s.stage}${s.error ? `: ${s.error}` : ''}`)
          .join('; ');
        uploadStatus.textContent =
          `⚠️ Upload completed and pipeline finished with partial failures${failedStageNames ? ` (${failedStageNames})` : ''}.`;
        if (failedSummary) {
          uploadStatus.title = failedSummary;
        }
      } else {
        console.error('[pipeline] Pipeline failed:', statusPayload);
        uploadStatus.textContent = `Upload completed, but pipeline failed: ${statusPayload.error || 'Unknown error'}`;
        uploadStatus.title = statusPayload.error || '';
      }

      if (typeof loadLibraryDataWithFilters === 'function') {
        loadLibraryDataWithFilters();
      } else {
        loadLibraryData();
      }
      await loadLibraryMetadata();
      return;
    }
  }

  // -------------------------------------------------------------------------
  // setup
  // Wires the file-input and CSV-button handlers. Called from DOMContentLoaded
  // in script.js after this file has loaded.
  // -------------------------------------------------------------------------
  function setup() {
    // ---- "Update Table Data" button → open file picker ------------------
    document.getElementById('updateLibraryFromCsvBtn').addEventListener('click', function () {
      document.getElementById('libraryDataFileInput').click();
    });

    // ---- File input change handler --------------------------------------
    document.getElementById('libraryDataFileInput').addEventListener('change', function (event) {
      const file = event.target.files[0];
      if (!file) return;

      // Reset input so re-selecting the same file triggers change again
      event.target.value = '';

      const uploadStatus = document.getElementById('libraryUploadStatus');
      uploadStatus.textContent = 'Reading file…';

      const fileExt  = file.name.split('.').pop().toLowerCase();

      if (fileExt === 'csv') {
        const reader   = new FileReader();
        reader.onload  = function (e) {
          uploadStatus.textContent = 'Processing CSV data…';
          const records = parseLibraryCSV(e.target.result);

          records.forEach(record => {
            if (record.Item_Created_Date)
              record.Item_Created_Date = parseDateDDMMYYYY(record.Item_Created_Date);
            if (record.Item_Last_Activity_Date)
              record.Item_Last_Activity_Date = parseDateDDMMYYYY(record.Item_Last_Activity_Date);
          });

          if (records.length === 0) { uploadStatus.textContent = 'Error: No valid data found in CSV file'; return; }
          uploadLibraryCSVData(records);
        };
        reader.onerror = function () { uploadStatus.textContent = 'Error reading file'; };
        reader.readAsText(file);

      } else if (fileExt === 'xlsx' || fileExt === 'xls') {
        const reader   = new FileReader();
        reader.onload  = function (e) {
          try {
            uploadStatus.textContent = 'Processing Excel data…';
            const data      = new Uint8Array(e.target.result);
            const workbook  = XLSX.read(data, { type: 'array' });
            const worksheet = workbook.Sheets[workbook.SheetNames[0]];
            const records   = XLSX.utils.sheet_to_json(worksheet, { raw: true });

            records.forEach(record => {
              if (record.Item_Created_Date)       record.Item_Created_Date       = excelDateToISO(record.Item_Created_Date);
              if (record.Item_Last_Activity_Date) record.Item_Last_Activity_Date = excelDateToISO(record.Item_Last_Activity_Date);
            });

            if (records.length === 0) { uploadStatus.textContent = 'Error: No valid data found in Excel file'; return; }

            const requiredFields = [
              'Item_Library_Code', 'Item_Barcode', 'Item_Call_Number', 'Item_Collection',
              'Item_Type', 'Item_Status', 'Item_Category1', 'Item_Category2', 'Item_Category3',
              'Item_Category4', 'Item_Category5', 'Item_Created_Date', 'Item_Last_Activity_Date',
              'Item_Legacy_Total_Charges', 'Item_Price',
            ];
            const missingFields = requiredFields.filter(f => !records[0].hasOwnProperty(f));
            if (missingFields.length > 0) {
              uploadStatus.textContent = `Error: Excel file missing required columns: ${missingFields.join(', ')}`;
              return;
            }

            uploadLibraryCSVData(records);
          } catch (error) {
            console.error('Error processing Excel file:', error);
            uploadStatus.textContent = 'Error processing Excel file. See console for details.';
          }
        };
        reader.onerror = function () { uploadStatus.textContent = 'Error reading file'; };
        reader.readAsArrayBuffer(file);

      } else {
        uploadStatus.textContent = 'Error: Unsupported file format. Please use .csv, .xlsx, or .xls files.';
      }
    });

    loadLibraryMetadata();
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------
  window.LibraryUpload = {
    setup,
    upload: uploadLibraryCSVData,  // Called by handleSharePointUpload in script.js
    parseLibraryCSV,               // Exposed for SharePoint path
    refreshMetadata: loadLibraryMetadata,
  };

}());
