const express = require('express');
const router = express.Router();

// In-memory pipeline job store (sufficient for a single-server deployment)
const jobs = {};
const quantityJobs = {};

function pruneOldJobs() {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const id of Object.keys(jobs)) {
    const j = jobs[id];
    if (j.startedAt < cutoff && j.status !== 'running') {
      delete jobs[id];
    }
  }
}

function pruneOldQuantityJobs() {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const id of Object.keys(quantityJobs)) {
    const j = quantityJobs[id];
    if (j.startedAt < cutoff && j.status !== 'running') {
      delete quantityJobs[id];
    }
  }
}

module.exports = function (pool, TABLES, cache, options = {}) {
  const internalPipelineToken = options.internalToken || process.env.INTERNAL_PIPELINE_TOKEN || null;

  function buildInternalHeaders(callerCookie) {
    const headers = { 'Content-Type': 'application/json' };
    if (internalPipelineToken) {
      headers['x-internal-pipeline-token'] = internalPipelineToken;
    }
    if (callerCookie) {
      headers['cookie'] = callerCookie;
    }
    return headers;
  }

  // ── SharePoint config ────────────────────────────────────────────────────
  // Same app registration as routes/sharepoint.js — override via env vars.
  const SP_CONFIG = {
    tenantId:     process.env.SHAREPOINT_TENANT_ID,
    clientId:     process.env.SHAREPOINT_CLIENT_ID,
    clientSecret: process.env.SHAREPOINT_CLIENT_SECRET,
  };

  const LIBRARY_FILE_PATH =
    process.env.LIBRARY_FILE_PATH ||
    '/sites/collectionparadise.com.au/Shared Documents/General/App Data/Converted/test-data.csv';

  const LIBRARY_METADATA_TABLE = 'dataset_sync_metadata';
  const LIBRARY_METADATA_KEY = 'library_book_data';

  async function ensureLibraryMetadataTable() {
    await pool.query(
      `
        CREATE TABLE IF NOT EXISTS ${LIBRARY_METADATA_TABLE} (
          dataset_key text PRIMARY KEY,
          last_updated timestamptz NOT NULL,
          uploaded_by text,
          record_count integer NOT NULL DEFAULT 0
        )
      `
    );
  }

  async function getCurrentLibraryCount() {
    const result = await pool.query(`SELECT COUNT(*)::integer AS total FROM ${TABLES.SEARCHTABLE}`);
    return Number(result.rows[0]?.total) || 0;
  }

  async function upsertLibraryMetadata({ uploadedBy, recordCount }) {
    await ensureLibraryMetadataTable();
    await pool.query(
      `
        INSERT INTO ${LIBRARY_METADATA_TABLE} (dataset_key, last_updated, uploaded_by, record_count)
        VALUES ($1, NOW(), $2, $3)
        ON CONFLICT (dataset_key)
        DO UPDATE SET
          last_updated = NOW(),
          uploaded_by = EXCLUDED.uploaded_by,
          record_count = EXCLUDED.record_count
      `,
      [LIBRARY_METADATA_KEY, uploadedBy || null, Number(recordCount) || 0]
    );
    cache.del('library:metadata');
  }

  // ── SharePoint download ──────────────────────────────────────────────────
  async function downloadFromSharePoint(filePath) {
    // Step 1: Access token via client-credentials flow
    const tokenResp = await fetch(
      `https://login.microsoftonline.com/${SP_CONFIG.tenantId}/oauth2/v2.0/token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id:     SP_CONFIG.clientId,
          client_secret: SP_CONFIG.clientSecret,
          scope:         'https://graph.microsoft.com/.default',
          grant_type:    'client_credentials',
        }),
      }
    );
    if (!tokenResp.ok) {
      const txt = await tokenResp.text();
      throw new Error(`SP token request failed (${tokenResp.status}): ${txt}`);
    }
    const { access_token } = await tokenResp.json();

    // Step 2: Resolve site ID
    const siteResp = await fetch(
      'https://graph.microsoft.com/v1.0/sites/netorg18996650.sharepoint.com:/sites/collectionparadise.com.au',
      { headers: { Authorization: `Bearer ${access_token}` } }
    );
    if (!siteResp.ok) {
      const txt = await siteResp.text();
      throw new Error(`SP site lookup failed (${siteResp.status}): ${txt}`);
    }
    const { id: siteId } = await siteResp.json();

    // Step 3: Download file content
    const relativePath = filePath.replace('/sites/collectionparadise.com.au/Shared Documents/', '');
    const fileResp = await fetch(
      `https://graph.microsoft.com/v1.0/sites/${siteId}/drive/root:/${relativePath}:/content`,
      { headers: { Authorization: `Bearer ${access_token}`, Accept: 'text/csv, text/plain' } }
    );
    if (!fileResp.ok) {
      const txt = await fileResp.text();
      throw new Error(`SP file download failed (${fileResp.status}): ${txt}`);
    }
    return fileResp.text();
  }

  // ── CSV parsing helpers ──────────────────────────────────────────────────
  function parseCSVLine(line) {
    const result = [];
    let current = '';
    let inQuotes = false;
    let i = 0;
    while (i < line.length) {
      const c = line[i];
      if (c === '"') {
        if (!inQuotes) {
          inQuotes = true;
        } else if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else if (c === ',' && !inQuotes) {
        result.push(current.trim());
        current = '';
      } else {
        current += c;
      }
      i++;
    }
    result.push(current.trim());
    return result;
  }

  function normalizeLibraryHeaderName(header) {
    return String(header || '')
      .replace(/^['"]|['"]$/g, '')
      .trim()
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .toLowerCase();
  }

  function canonicalLibraryHeaderName(header) {
    const normalized = normalizeLibraryHeaderName(header);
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
      library_quantity: 'Library_Quantity'
    };

    return mapping[normalized] || header;
  }

  function parseLibraryCSV(csvContent) {
    const lines = csvContent
      .replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      .split('\n').filter(l => l.trim() !== '');

    if (lines.length < 2) throw new Error('CSV file has fewer than 2 lines');

    // Find the header row (scan up to first 5 lines)
    let headerIdx = 0;
    let headers = [];
    for (let i = 0; i < Math.min(5, lines.length); i++) {
      const h = parseCSVLine(lines[i]).map(v => v.replace(/^["']|["']$/g, '').trim());
      if (h.some(v => normalizeLibraryHeaderName(v) === 'item_library_code' || normalizeLibraryHeaderName(v) === 'item_barcode')) {
        headerIdx = i;
        headers = h;
        break;
      }
    }
    if (headers.length === 0) {
      headers = parseCSVLine(lines[0]).map(v => v.replace(/^["']|["']$/g, '').trim());
    }

    const requiredFields = [
      'Item_Library_Code', 'Item_Barcode', 'Item_Call_Number',
      'Item_Collection', 'Item_Type', 'Item_Status',
      'Item_Category1', 'Item_Category2', 'Item_Category3',
      'Item_Category4', 'Item_Category5', 'Item_Created_Date',
      'Item_Last_Activity_Date', 'Item_Legacy_Total_Charges',
    ];
    const normalizedHeaders = headers.map(canonicalLibraryHeaderName);
    const missing = requiredFields.filter(f => !normalizedHeaders.includes(f));
    if (missing.length > 0) {
      throw new Error(`CSV is missing required columns: ${missing.join(', ')}`);
    }

    const records = [];
    for (let i = headerIdx + 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const values = parseCSVLine(line).map(v => v.replace(/^["']|["']$/g, '').trim());
      while (values.length < headers.length) values.push('');
      if (values.length !== headers.length) continue;
      const rec = {};
      headers.forEach((h, idx) => {
        const canonicalName = canonicalLibraryHeaderName(h);
        rec[canonicalName] = values[idx] || '';
      });
      records.push(rec);
    }
    return records;
  }

  // ── Database upload ──────────────────────────────────────────────────────
  function parseDate(dateStr) {
    if (!dateStr) return null;

    const trimmed = String(dateStr).trim();
    if (!trimmed) return null;

    const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].+)?$/i.exec(trimmed);
    if (iso) {
      const d = new Date(trimmed);
      if (!isNaN(d)) return d;
    }

    const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
    if (dmy) {
      const day = parseInt(dmy[1], 10);
      const month = parseInt(dmy[2], 10);
      const year = parseInt(dmy[3], 10);
      const d = new Date(year, month - 1, day);
      if (d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day) return d;
    }

    return null;
  }

  async function uploadRecords(records, job) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`TRUNCATE TABLE ${TABLES.SEARCHTABLE}`);

      const BATCH = 200;
      let inserted = 0;

      for (let i = 0; i < records.length; i += BATCH) {
        const batch = records.slice(i, i + BATCH);
        const libraryCodes = [], barcodes = [], callNumbers = [], collections = [];
        const types = [], statuses = [], titles = [], authors = [];
        const cat1 = [], cat2 = [], cat3 = [], cat4 = [], cat5 = [];
        const createdDates = [], lastActivityDates = [];
        const totalCharges = [], costs = [], timeFrames = [], annualTurnovers = [], libraryQuantities = [];

        for (const r of batch) {
          const fmtDate = d => { const p = parseDate(d); return p ? p.toISOString().split('T')[0] : null; };
          const charges = parseInt(r.Item_Legacy_Total_Charges) || 0;
          const cost = parseFloat(r.Item_Price) || 0;
          const createdDate = parseDate(r.Item_Created_Date);
          const tf = createdDate ? Math.max(0, Math.floor((Date.now() - createdDate.getTime()) / 86400000)) : 0;
          const aat = tf > 0 ? Math.round((charges / tf) * 365 * 100) / 100 : 0;

          libraryCodes.push(r.Item_Library_Code  || 'UNKNOWN');
          barcodes.push(r.Item_Barcode           || 'UNKNOWN');
          callNumbers.push(r.Item_Call_Number    || 'UNKNOWN');
          collections.push(r.Item_Collection     || 'UNKNOWN');
          types.push(r.Item_Type                 || 'UNKNOWN');
          statuses.push(r.Item_Status            || 'UNKNOWN');
          titles.push(r.Catalog_Title            || null);
          authors.push(r.Catalog_Author          || null);
          cat1.push(r.Item_Category1             || 'UNKNOWN');
          cat2.push(r.Item_Category2             || 'UNKNOWN');
          cat3.push(r.Item_Category3             || 'UNKNOWN');
          cat4.push(r.Item_Category4             || 'UNKNOWN');
          cat5.push(r.Item_Category5             || 'UNKNOWN');
          createdDates.push(fmtDate(r.Item_Created_Date));
          lastActivityDates.push(fmtDate(r.Item_Last_Activity_Date));
          totalCharges.push(charges);
          costs.push(cost);
          timeFrames.push(tf);
          annualTurnovers.push(aat);
          libraryQuantities.push(0);
        }

        await client.query(
          `INSERT INTO ${TABLES.SEARCHTABLE} (
             item_library_code, item_barcode, item_call_number, item_collection,
             item_type, item_status, catalog_title, catalog_author,
             item_category1, item_category2, item_category3, item_category4, item_category5,
             item_created_date, item_last_activity_date, item_legacy_total_charges,
             item_price, time_frame, average_annual_turnover, library_quantity
           )
           SELECT * FROM UNNEST (
             $1::text[],  $2::text[],  $3::text[],     $4::text[],  $5::text[],  $6::text[],
             $7::text[],  $8::text[],  $9::text[],     $10::text[], $11::text[], $12::text[], $13::text[],
             $14::date[], $15::date[], $16::integer[], $17::decimal[], $18::integer[], $19::decimal[], $20::integer[]
           )`,
          [
            libraryCodes, barcodes, callNumbers, collections, types, statuses,
            titles, authors, cat1, cat2, cat3, cat4, cat5,
            createdDates, lastActivityDates, totalCharges, costs, timeFrames, annualTurnovers, libraryQuantities,
          ]
        );

        inserted += batch.length;
        job.progress = { phase: 'db-upload', inserted, total: records.length };
      }

      job.progress = { phase: 'db-upload', step: 'library-quantity', inserted, total: records.length };
      await client.query(
        `WITH quantity_counts AS (
           SELECT
             item_library_code,
             LOWER(REGEXP_REPLACE(TRIM(COALESCE(catalog_author, '')), '\\s+', ' ', 'g')) AS norm_author,
             LOWER(REGEXP_REPLACE(TRIM(COALESCE(catalog_title, '')), '\\s+', ' ', 'g')) AS norm_title,
             COUNT(*)::integer AS quantity
           FROM ${TABLES.SEARCHTABLE}
           GROUP BY
             item_library_code,
             LOWER(REGEXP_REPLACE(TRIM(COALESCE(catalog_author, '')), '\\s+', ' ', 'g')),
             LOWER(REGEXP_REPLACE(TRIM(COALESCE(catalog_title, '')), '\\s+', ' ', 'g'))
         )
         UPDATE ${TABLES.SEARCHTABLE} target
         SET library_quantity = counts.quantity
         FROM quantity_counts counts
         WHERE target.item_library_code = counts.item_library_code
           AND LOWER(REGEXP_REPLACE(TRIM(COALESCE(target.catalog_author, '')), '\\s+', ' ', 'g')) = counts.norm_author
           AND LOWER(REGEXP_REPLACE(TRIM(COALESCE(target.catalog_title, '')), '\\s+', ' ', 'g')) = counts.norm_title`
      );

      await client.query('COMMIT');
      cache.flushAll();
      return inserted;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  // ── Classification polling ───────────────────────────────────────────────
  async function waitForJob(statusUrl, subJobId, label, parentJob, callerCookie) {
    const MAX_MS = 90 * 60 * 1000; // 90-minute cap
    const POLL_MS = 5000;
    const deadline = Date.now() + MAX_MS;
    const reqHeaders = buildInternalHeaders(callerCookie);

    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, POLL_MS));
      const resp = await fetch(`${statusUrl}?jobId=${subJobId}`, {
        headers: reqHeaders,
      });
      let data;
      try {
        data = await resp.json();
      } catch {
        throw new Error(`Invalid status response from ${label}.`);
      }
      if (!resp.ok) {
        throw new Error(data.error || `${label} status error (${resp.status})`);
      }
      parentJob.progress = { phase: label, subJobId, ...data };
      if (data.status === 'complete' || data.status === 'cancelled' || data.status === 'error') {
        return data;
      }
    }
    throw new Error(`Timed out waiting for ${label} job ${subJobId}`);
  }

  async function startAndTrackStage({ job, stage, base, startPath, statusPath, callerCookie }) {
    job.phase = stage;
    job.progress = { phase: stage, state: 'starting' };
    console.log(`[update-library] job ${job.id}: starting stage ${stage}`);

    let startData;
    let startStatus = 500;
    const reqHeaders = buildInternalHeaders(callerCookie);
    try {
      const startResp = await fetch(`${base}${startPath}`, {
        method: 'POST',
        headers: reqHeaders,
      });
      startStatus = startResp.status;
      const raw = await startResp.text();
      startData = raw ? JSON.parse(raw) : {};
    } catch (err) {
      console.error(`[update-library] job ${job.id}: stage ${stage} failed to start:`, err.message);
      return {
        stage,
        status: 'error',
        error: `Failed to start stage ${stage}: ${err.message}`
      };
    }

    // Existing running job conflict: re-attach when a jobId is provided.
    if (startData?.error && startData?.jobId) {
      try {
        const attached = await waitForJob(`${base}${statusPath}`, startData.jobId, stage, job, callerCookie);
        return { stage, ...attached };
      } catch (err) {
        return { stage, status: 'error', error: err.message };
      }
    }

    if (startStatus >= 400) {
      const errMsg = startData?.error || `Failed to start stage ${stage} (${startStatus})`;
      console.warn(`[update-library] job ${job.id}: stage ${stage} returned status ${startStatus}:`, startData);
      return {
        stage,
        status: 'error',
        error: errMsg
      };
    }

    if (startData?.jobId) {
      try {
        const stageData = await waitForJob(`${base}${statusPath}`, startData.jobId, stage, job, callerCookie);
        return { stage, ...stageData };
      } catch (err) {
        return { stage, status: 'error', error: err.message };
      }
    }

    // Some endpoints can return immediate complete without a jobId.
    if (startData?.status === 'complete') {
      job.progress = { phase: stage, ...startData };
      return { stage, ...startData };
    }

    return {
      stage,
      status: 'error',
      error: startData?.error || `Unexpected stage start response for ${stage}`
    };
  }

  async function finalizePipeline(job, { inserted, uploadedBy }) {
    const stageResults = Array.isArray(job.stageResults) ? job.stageResults : [];
    const failedStages = stageResults.filter((s) => s.status === 'error' || s.status === 'cancelled');
    const completedStages = stageResults.filter((s) => s.status === 'complete');

    job.completedAt = Date.now();
    job.phase = 'done';
    job.status = failedStages.length > 0 ? 'partial' : 'completed';
    job.result = {
      recordsInserted: inserted,
      completedStages: completedStages.map((s) => s.stage),
      failedStages: failedStages.map((s) => ({ stage: s.stage, status: s.status, error: s.error || s.message || null })),
      stageResults
    };
    job.progress = {
      phase: 'done',
      status: job.status,
      recordsInserted: inserted,
      completedStages: completedStages.map((s) => s.stage),
      failedStages: failedStages.map((s) => s.stage)
    };

    try {
      const libraryCount = await getCurrentLibraryCount();
      await upsertLibraryMetadata({ uploadedBy, recordCount: libraryCount });
    } catch (metaErr) {
      console.warn(`[update-library] job ${job.id}: metadata update failed: ${metaErr.message}`);
    }

    console.log(`[update-library] job ${job.id}: pipeline finished with status ${job.status}`);
  }

  // ── Full pipeline ────────────────────────────────────────
  async function runPipeline(job, localPort, options = {}) {
    const base = `http://127.0.0.1:${localPort}`;
    const source = options.source || 'sharepoint';
    const uploadedBy = options.uploadedBy || null;
    const callerCookie = options.callerCookie || null;
    job.stageResults = [];
    let inserted = 0;

    try {
      if (source === 'sharepoint') {
        // Phase 1 — SharePoint download
        job.phase = 'sharepoint-download';
        job.progress = { phase: 'sharepoint-download' };
        console.log(`[update-library] job ${job.id}: starting SharePoint download`);
        const csvContent = await downloadFromSharePoint(LIBRARY_FILE_PATH);

        // Phase 2 — Parse CSV
        job.phase = 'parsing';
        job.progress = { phase: 'parsing' };
        const records = parseLibraryCSV(csvContent);
        console.log(`[update-library] job ${job.id}: parsed ${records.length} records`);

        // Phase 3 — Upload to database
        job.phase = 'db-upload';
        job.progress = { phase: 'db-upload', inserted: 0, total: records.length };
        inserted = await uploadRecords(records, job);
        console.log(`[update-library] job ${job.id}: inserted ${inserted} records`);
      } else if (source === 'existing-table') {
        job.phase = 'db-upload';
        inserted = await getCurrentLibraryCount();
        job.progress = { phase: 'db-upload', inserted, total: inserted, skipped: true };
      } else {
        throw new Error(`Unsupported pipeline source: ${source}`);
      }

      const stageDefinitions = [
        {
          stage: 'bisac-classify',
          startPath: '/api/bisac/calculate-all?force=true',
          statusPath: '/api/bisac/calculate-all/status'
        },
        {
          stage: 'geo-classify',
          startPath: '/api/geographic/calculate-all?force=true',
          statusPath: '/api/geographic/calculate-all/status'
        },
        {
          stage: 'dei-classify',
          startPath: '/api/dei/calculate-all?force=true',
          statusPath: '/api/dei/calculate-all/status'
        },
        {
          stage: 'quantity-recalc',
          startPath: '/api/update-library-data/calculate-quantities',
          statusPath: '/api/update-library-data/calculate-quantities/status'
        }
      ];

      for (const stageDef of stageDefinitions) {
        const stageResult = await startAndTrackStage({
          job,
          stage: stageDef.stage,
          base,
          startPath: stageDef.startPath,
          statusPath: stageDef.statusPath,
          callerCookie,
        });
        job.stageResults.push(stageResult);
      }

      job.phase = 'finalizing';
      job.progress = { phase: 'finalizing' };
      await finalizePipeline(job, { inserted, uploadedBy });

    } catch (err) {
      job.status = 'failed';
      job.phase = 'error';
      job.error = err.message;
      job.completedAt = Date.now();
      console.error(`[update-library] job ${job.id} failed at phase "${job.phase}":`, err.message);
    }
  }

  function scheduleQuantityJobCleanup(jobId) {
    setTimeout(() => { delete quantityJobs[jobId]; }, 600_000);
  }

  async function runQuantityCalculation(jobId, CHUNK_SIZE) {
    const job = quantityJobs[jobId];
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      await client.query(
        `CREATE TEMP TABLE tmp_library_quantity_counts ON COMMIT DROP AS
         SELECT
           item_library_code,
           LOWER(REGEXP_REPLACE(TRIM(COALESCE(catalog_author, '')), '\\s+', ' ', 'g')) AS norm_author,
           LOWER(REGEXP_REPLACE(TRIM(COALESCE(catalog_title, '')), '\\s+', ' ', 'g')) AS norm_title,
           COUNT(*)::integer AS quantity
         FROM ${TABLES.SEARCHTABLE}
         GROUP BY
           item_library_code,
           LOWER(REGEXP_REPLACE(TRIM(COALESCE(catalog_author, '')), '\\s+', ' ', 'g')),
           LOWER(REGEXP_REPLACE(TRIM(COALESCE(catalog_title, '')), '\\s+', ' ', 'g'))`
      );

      for (let offset = 0; offset < job.total; offset += CHUNK_SIZE) {
        if (job.cancelled) {
          await client.query('ROLLBACK');
          job.status = 'cancelled';
          job.elapsed_ms = Date.now() - job.startedAt;
          job.message = `Cancelled after ${job.updated} rows updated.`;
          console.log(`[quantity] calculate job ${jobId}: cancelled`);
          scheduleQuantityJobCleanup(jobId);
          return;
        }

        const result = await client.query(
          `WITH rows_to_update AS (
             SELECT
               ctid,
               item_library_code,
               LOWER(REGEXP_REPLACE(TRIM(COALESCE(catalog_author, '')), '\\s+', ' ', 'g')) AS norm_author,
               LOWER(REGEXP_REPLACE(TRIM(COALESCE(catalog_title, '')), '\\s+', ' ', 'g')) AS norm_title
             FROM ${TABLES.SEARCHTABLE}
             ORDER BY item_barcode
             OFFSET $1 LIMIT $2
           )
           UPDATE ${TABLES.SEARCHTABLE} target
           SET library_quantity = counts.quantity
           FROM rows_to_update r
           JOIN tmp_library_quantity_counts counts
             ON counts.item_library_code = r.item_library_code
            AND counts.norm_author = r.norm_author
            AND counts.norm_title = r.norm_title
           WHERE target.ctid = r.ctid`,
          [offset, CHUNK_SIZE]
        );

        job.updated += result.rowCount;
        job.currentChunk = Math.floor(offset / CHUNK_SIZE) + 1;
        job.elapsed_ms = Date.now() - job.startedAt;
        console.log(`[quantity] calculate job ${jobId}: chunk ${job.currentChunk}/${job.totalChunks} - ${job.updated} updated`);
      }

      await client.query('COMMIT');

      const allKeys = cache.keys();
      const libraryDataKeys = allKeys.filter(k => k.startsWith('libraryData:/libraryData/top-turnover'));
      if (libraryDataKeys.length > 0) {
        cache.del(libraryDataKeys);
        console.log(`[quantity] calculate job ${jobId}: evicted ${libraryDataKeys.length} libraryData cache keys`);
      }

      job.status = 'complete';
      job.currentChunk = job.totalChunks;
      job.elapsed_ms = Date.now() - job.startedAt;
      job.message = `Processed ${job.total} records and updated ${job.updated} rows.`;
      console.log(`[quantity] calculate job ${jobId}: finished in ${job.elapsed_ms}ms`);
      scheduleQuantityJobCleanup(jobId);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      job.status = 'error';
      job.elapsed_ms = Date.now() - job.startedAt;
      job.error = err.message;
      job.message = `Failed after ${job.updated} rows updated: ${err.message}`;
      console.error(`[quantity] calculate job ${jobId} error:`, err);
      scheduleQuantityJobCleanup(jobId);
    } finally {
      client.release();
    }
  }

  // ── Routes ───────────────────────────────────────────────────────────────

  /**
   * POST /api/update-library-data
   *
   * Triggers a full headless library update pipeline:
   *   SharePoint download → DB upload → BISAC classify → Geographic classify
   *
   * Returns immediately (202 Accepted) with a jobId.
   * Poll GET /api/update-library-data/status?jobId=<id> to track progress.
   */
  router.post('/', async (req, res) => {
    pruneOldJobs();

    const localPort = req.socket?.localPort || process.env.PORT || 3001;
    const uploadedBy = req.session?.username
      || req.session?.firebase?.email
      || req.session?.firebase?.uid
      || null;
    const callerCookie = req.headers?.cookie || null;
    const jobId = `lib-update-${Date.now()}`;
    const job = {
      id: jobId,
      status: 'running',
      phase: 'queued',
      progress: {},
      startedAt: Date.now(),
      completedAt: null,
      result: null,
      error: null,
    };
    jobs[jobId] = job;

    // Fire and forget — respond immediately so Power Automate doesn't time out
    runPipeline(job, localPort, { source: 'sharepoint', uploadedBy, callerCookie }).catch(() => {});

    return res.status(202).json({
      success: true,
      jobId,
      statusUrl: `/api/update-library-data/status?jobId=${jobId}`,
      message: 'Library data update pipeline started.',
    });
  });

  /**
   * POST /api/update-library-data/run-classifications
   *
   * Runs BISAC, Geography, DEI and quantity recalculation against existing
   * table data and records pipeline completion metadata.
   */
  router.post('/run-classifications', async (req, res) => {
    pruneOldJobs();

    const localPort = req.socket?.localPort || process.env.PORT || 3001;
    const uploadedBy = req.session?.username
      || req.session?.firebase?.email
      || req.session?.firebase?.uid
      || null;
    const callerCookie = req.headers?.cookie || null;
    const jobId = `lib-update-${Date.now()}`;
    const job = {
      id: jobId,
      status: 'running',
      phase: 'queued',
      progress: {},
      startedAt: Date.now(),
      completedAt: null,
      result: null,
      error: null,
    };
    jobs[jobId] = job;

    runPipeline(job, localPort, { source: 'existing-table', uploadedBy, callerCookie }).catch(() => {});

    return res.status(202).json({
      success: true,
      jobId,
      statusUrl: `/api/update-library-data/status?jobId=${jobId}`,
      message: 'Library post-upload pipeline started.'
    });
  });

  /**
   * POST /api/update-library-data/calculate-quantities
   *
   * Recalculates library_quantity for all records in background and returns immediately.
   */
  router.post('/calculate-quantities', async (req, res) => {
    pruneOldQuantityJobs();

    const running = Object.values(quantityJobs).find(j => j.status === 'running');
    if (running) {
      return res.status(409).json({
        error: 'A quantity calculation is already in progress.',
        jobId: running.id,
        status: running.status,
        currentChunk: running.currentChunk,
        totalChunks: running.totalChunks,
      });
    }

    try {
      const countResult = await pool.query(`SELECT COUNT(*)::integer AS total FROM ${TABLES.SEARCHTABLE}`);
      const total = countResult.rows[0]?.total || 0;
      const CHUNK_SIZE = 5000;

      if (total === 0) {
        return res.json({
          jobId: null,
          status: 'complete',
          total: 0,
          totalChunks: 0,
          updated: 0,
          elapsed_ms: 0,
          message: 'No records found in the collection.',
        });
      }

      const jobId = `qty-${Date.now()}`;
      const totalChunks = Math.ceil(total / CHUNK_SIZE);
      quantityJobs[jobId] = {
        id: jobId,
        status: 'running',
        total,
        totalChunks,
        currentChunk: 0,
        updated: 0,
        startedAt: Date.now(),
        elapsed_ms: 0,
        error: null,
        message: null,
        cancelled: false,
      };

      console.log(`[quantity] calculate job ${jobId}: started - ${total} rows, ${totalChunks} chunks`);

      runQuantityCalculation(jobId, CHUNK_SIZE).catch(err => {
        console.error(`[quantity] unhandled runQuantityCalculation error for job ${jobId}:`, err);
      });

      return res.json({ jobId, status: 'started', total, totalChunks });
    } catch (err) {
      console.error('[quantity] calculate startup error:', err);
      return res.status(500).json({ error: 'Failed to start quantity calculation.', details: err.message });
    }
  });

  /**
   * GET /api/update-library-data/calculate-quantities/status?jobId=qty-xxx
   */
  router.get('/calculate-quantities/status', (req, res) => {
    const { jobId } = req.query;
    if (!jobId) {
      return res.status(400).json({ error: 'jobId query parameter is required.' });
    }
    const job = quantityJobs[jobId];
    if (!job) {
      return res.status(404).json({ error: 'Job not found. It may have completed and been cleaned up.', jobId });
    }
    return res.json({
      jobId: job.id,
      status: job.status,
      total: job.total,
      totalChunks: job.totalChunks,
      currentChunk: job.currentChunk,
      updated: job.updated,
      elapsed_ms: job.elapsed_ms,
      error: job.error,
      message: job.message,
    });
  });

  /**
   * POST /api/update-library-data/calculate-quantities/cancel
   */
  router.post('/calculate-quantities/cancel', (req, res) => {
    const jobId = req.body?.jobId || req.query.jobId;
    if (!jobId) {
      return res.status(400).json({ error: 'jobId is required.' });
    }
    const job = quantityJobs[jobId];
    if (!job) {
      return res.status(404).json({ error: 'Job not found.', jobId });
    }
    if (job.status !== 'running') {
      return res.status(409).json({ error: `Job is not running (status: ${job.status}).`, jobId });
    }
    job.cancelled = true;
    return res.json({ success: true, message: 'Cancellation requested.', jobId });
  });

  /**
   * GET /api/update-library-data/status?jobId=lib-update-xxx
   *
   * Returns the current state of a pipeline job.
   * No authentication required — jobId is the access token.
   */
  router.get('/status', (req, res) => {
    const { jobId } = req.query;
    if (!jobId) {
      return res.status(400).json({ error: 'jobId query parameter is required.' });
    }
    const job = jobs[jobId];
    if (!job) {
      return res.status(404).json({ error: `Job "${jobId}" not found.` });
    }
    return res.json({
      jobId:       job.id,
      status:      job.status,       // 'running' | 'completed' | 'partial' | 'failed'
      phase:       job.phase,        // current pipeline phase
      progress:    job.progress,     // phase-specific details
      startedAt:   new Date(job.startedAt).toISOString(),
      completedAt: job.completedAt ? new Date(job.completedAt).toISOString() : null,
      result:      job.result,
      error:       job.error,
    });
  });

  /**
   * GET /api/update-library-data/metadata
   * Returns Last updated details for Library Book Data.
   */
  router.get('/metadata', async (req, res) => {
    const cacheKey = 'library:metadata';
    const cachedData = cache.get(cacheKey);
    if (cachedData) {
      return res.json(cachedData);
    }

    try {
      await ensureLibraryMetadataTable();
      const result = await pool.query(
        `
          SELECT dataset_key, last_updated, uploaded_by, record_count
          FROM ${LIBRARY_METADATA_TABLE}
          WHERE dataset_key = $1
        `,
        [LIBRARY_METADATA_KEY]
      );

      let payload;
      if (result.rows.length === 0) {
        payload = {
          success: true,
          metadata: {
            datasetKey: LIBRARY_METADATA_KEY,
            lastUpdated: null,
            uploadedBy: null,
            recordCount: 0
          }
        };
      } else {
        const row = result.rows[0];
        payload = {
          success: true,
          metadata: {
            datasetKey: row.dataset_key,
            lastUpdated: row.last_updated,
            uploadedBy: row.uploaded_by,
            recordCount: Number(row.record_count) || 0
          }
        };
      }

      cache.set(cacheKey, payload, 300);
      return res.json(payload);
    } catch (err) {
      console.error('[update-library] metadata error:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to load library metadata.',
        details: err.message
      });
    }
  });

  return router;
};
