// Route for fetching and updating transaction history.
module.exports = function(pool, TABLES, cache) {
  const express = require('express');
  const { randomUUID } = require('crypto');
  const {
    streamCsvFromQuery,
    escapeCsvValue,
    formatBarcodeForCsv,
    formatIsoDateForCsv
  } = require('../lib/stream-csv-export');
  const router = express.Router();

  const TRANSACTIONS_METADATA_TABLE = 'dataset_sync_metadata';
  const TRANSACTIONS_METADATA_KEY = 'transactions';
  const TRANSACTIONS_UPLOAD_SESSION_TTL_MS = 15 * 60 * 1000;
  const activeTransactionsUploads = new Map();

  async function ensureTransactionsMetadataTable(clientOrPool) {
    await clientOrPool.query(`
      CREATE TABLE IF NOT EXISTS ${TRANSACTIONS_METADATA_TABLE} (
        dataset_key TEXT PRIMARY KEY,
        last_updated TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        uploaded_by TEXT,
        record_count INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
  }

  function clearTransactionHistoryCache() {
    try {
      const keys = cache.keys().filter((key) =>
        key.startsWith('transaction-history:') || key.startsWith('transaction-location-codes:')
      );
      if (keys.length > 0) {
        cache.del(keys);
      }
    } catch (error) {
      console.error('Failed clearing transaction-history cache keys:', error);
    }
  }

  function excelSerialToIsoDate(serial) {
    const epoch = Date.UTC(1899, 11, 30);
    const ms = Math.round(Number(serial) * 24 * 60 * 60 * 1000);
    const date = new Date(epoch + ms);
    if (Number.isNaN(date.getTime())) {
      return '';
    }

    const year = date.getUTCFullYear();
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    const day = String(date.getUTCDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function normalizeFieldName(field) {
    return String(field || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
  }

  function toIsoDateFromParts(year, month, day) {
    const y = Number(year);
    const m = Number(month);
    const d = Number(day);

    if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) {
      return '';
    }

    if (m < 1 || m > 12 || d < 1 || d > 31) {
      return '';
    }

    const date = new Date(Date.UTC(y, m - 1, d));
    if (
      Number.isNaN(date.getTime())
      || date.getUTCFullYear() !== y
      || date.getUTCMonth() !== m - 1
      || date.getUTCDate() !== d
    ) {
      return '';
    }

    const mm = String(m).padStart(2, '0');
    const dd = String(d).padStart(2, '0');
    return `${y}-${mm}-${dd}`;
  }

  function normalizeTransactionDate(value) {
    if (value === null || value === undefined) {
      return '';
    }

    if (value instanceof Date) {
      if (Number.isNaN(value.getTime())) {
        return '';
      }
      return toIsoDateFromParts(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
    }

    if (typeof value === 'number' && Number.isFinite(value)) {
      return excelSerialToIsoDate(value);
    }

    const text = String(value).trim();
    if (!text) {
      return '';
    }

    if (/^\d+(\.\d+)?$/.test(text)) {
      return excelSerialToIsoDate(Number(text));
    }

    const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoMatch) {
      return toIsoDateFromParts(isoMatch[1], isoMatch[2], isoMatch[3]);
    }

    const dayFirstMatch = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (dayFirstMatch) {
      return toIsoDateFromParts(dayFirstMatch[3], dayFirstMatch[2], dayFirstMatch[1]);
    }

    const compactMatch = text.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (compactMatch) {
      return toIsoDateFromParts(compactMatch[1], compactMatch[2], compactMatch[3]);
    }

    const isoDatePrefix = text.match(/^(\d{4})-(\d{2})-(\d{2})[T\s].*$/);
    if (isoDatePrefix) {
      return toIsoDateFromParts(isoDatePrefix[1], isoDatePrefix[2], isoDatePrefix[3]);
    }

    const parsedDate = new Date(text);
    if (!Number.isNaN(parsedDate.getTime())) {
      return toIsoDateFromParts(parsedDate.getUTCFullYear(), parsedDate.getUTCMonth() + 1, parsedDate.getUTCDate());
    }

    return '';
  }

  function normalizeTransactionRecord(record) {
    if (!record || typeof record !== 'object') {
      return null;
    }

    const availableFields = Object.keys(record);
    const barcodeField = availableFields.find((field) => {
      const normalized = normalizeFieldName(field);
      return normalized === 'item_barcode' || normalized === 'barcode' || normalized.includes('barcode');
    });

    const statusField = availableFields.find((field) => {
      const normalized = normalizeFieldName(field);
      return normalized === 'trans_stat_desc' || normalized === 'status' || normalized.includes('trans_stat_desc') || normalized.includes('status');
    });

    const explicitDateField = availableFields.find((field) => {
      const normalized = normalizeFieldName(field);
      return normalized === 'trans_stat_date' || normalized === 'date';
    });

    const locationField = availableFields.find((field) => {
      const normalized = normalizeFieldName(field);
      return normalized === 'trans_stat_station_library'
        || normalized.includes('station_library')
        || normalized.includes('location');
    });

    let dateField = explicitDateField;
    if (!dateField) {
      const dateLikeFields = availableFields.filter((field) => {
        const normalized = normalizeFieldName(field);
        return normalized.includes('date') || normalized.includes('trans_stat');
      });

      dateField = dateLikeFields.find((field) => normalizeTransactionDate(record[field])) || null;
    }

    if (!barcodeField || !statusField || !dateField) {
      return null;
    }

    const item_barcode = String(record[barcodeField] || '').trim();
    const trans_stat_desc = String(record[statusField] || '').trim();
    const trans_stat_date = normalizeTransactionDate(record[dateField]);
    const trans_stat_station_library = locationField ? (String(record[locationField] || '').trim() || null) : null;

    if (!item_barcode || !trans_stat_desc || !trans_stat_date) {
      return null;
    }

    return {
      item_barcode,
      trans_stat_desc,
      trans_stat_date,
      trans_stat_station_library
    };
  }

  async function clearTransactionsUploadSession(uploadSessionId, rollbackFirst = false) {
    const session = activeTransactionsUploads.get(uploadSessionId);
    if (!session) {
      return;
    }

    try {
      if (rollbackFirst && session.client) {
        await session.client.query('ROLLBACK');
      }
    } catch (error) {
      console.error(`[TransactionsUpload] cleanup rollback failed for ${uploadSessionId}:`, error);
    }

    try {
      if (session.client) {
        session.client.release();
      }
    } catch (error) {
      console.error(`[TransactionsUpload] cleanup release failed for ${uploadSessionId}:`, error);
    }

    activeTransactionsUploads.delete(uploadSessionId);
  }

  async function cleanupStaleTransactionsUploadSessions() {
    const now = Date.now();
    const staleSessionIds = [];

    activeTransactionsUploads.forEach((session, uploadSessionId) => {
      if (now - session.lastActivityAt > TRANSACTIONS_UPLOAD_SESSION_TTL_MS) {
        staleSessionIds.push(uploadSessionId);
      }
    });

    for (const uploadSessionId of staleSessionIds) {
      console.warn(`[TransactionsUpload] Cleaning stale session ${uploadSessionId}`);
      await clearTransactionsUploadSession(uploadSessionId, true);
    }
  }

  // GET /api/transaction-history/items
  // Returns paginated transaction rows with optional search and sorting.
  router.get('/items', async (req, res) => {
    try {
      const {
        q,
        sortBy,
        sortOrder,
        page: pageParam,
        pageSize: pageSizeParam
      } = req.query;

      const page = Number.parseInt(pageParam, 10) || 1;
      const pageSize = Number.parseInt(pageSizeParam, 10) || 25;

      if (!Number.isInteger(page) || page < 1) {
        return res.status(400).json({ error: 'page must be a positive integer' });
      }

      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200) {
        return res.status(400).json({ error: 'pageSize must be an integer between 1 and 200' });
      }

      const validSortFields = {
        date: 'trans_stat_date',
        barcode: 'item_barcode',
        status: 'trans_stat_desc'
      };

      const selectedSortField = sortBy && validSortFields[sortBy] ? validSortFields[sortBy] : 'trans_stat_date';
      const selectedSortOrder = String(sortOrder || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

      const whereConditions = [];
      const params = [];

      if (q && String(q).trim()) {
        params.push(`%${String(q).trim()}%`);
        whereConditions.push(`(item_barcode ILIKE $${params.length} OR trans_stat_desc ILIKE $${params.length})`);
      }

      const whereClause = whereConditions.length ? `WHERE ${whereConditions.join(' AND ')}` : '';
      const cacheKey = `transaction-history:items:${req.originalUrl}`;
      const cachedData = cache.get(cacheKey);
      if (cachedData) {
        return res.json(cachedData);
      }

      const countQuery = `
        SELECT COUNT(*)::int AS total
        FROM transaction_history
        ${whereClause}
      `;

      const countResult = await pool.query(countQuery, params);
      const total = countResult.rows[0]?.total || 0;

      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const safePage = Math.min(page, totalPages);
      const offset = (safePage - 1) * pageSize;

      const dataParams = [...params, pageSize, offset];
      const dataQuery = `
        SELECT item_barcode, trans_stat_desc, trans_stat_date
        FROM transaction_history
        ${whereClause}
        ORDER BY ${selectedSortField} ${selectedSortOrder}, item_barcode ASC
        LIMIT $${dataParams.length - 1}
        OFFSET $${dataParams.length}
      `;

      const dataResult = await pool.query(dataQuery, dataParams);

      const responseData = {
        items: dataResult.rows,
        pagination: {
          page: safePage,
          pageSize,
          total,
          totalPages
        },
        search: {
          q: q || null,
          sortBy: sortBy || 'date',
          sortOrder: selectedSortOrder
        }
      };

      cache.set(cacheKey, responseData, 600);
      return res.json(responseData);
    } catch (error) {
      console.error('Transaction history list error:', error);
      return res.status(500).json({
        error: 'Failed to fetch transaction history list',
        message: error.message
      });
    }
  });

  // GET /api/transaction-history/export
  // Streams every matching transaction as a CSV download, honoring the same search/sort as /items.
  router.get('/export', async (req, res) => {
    const { q, sortBy, sortOrder } = req.query;

    const validSortFields = {
      date: 'trans_stat_date',
      barcode: 'item_barcode',
      status: 'trans_stat_desc'
    };

    const selectedSortField = sortBy && validSortFields[sortBy] ? validSortFields[sortBy] : 'trans_stat_date';
    const selectedSortOrder = String(sortOrder || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    const whereConditions = [];
    const params = [];

    if (q && String(q).trim()) {
      params.push(`%${String(q).trim()}%`);
      whereConditions.push(`(item_barcode ILIKE $${params.length} OR trans_stat_desc ILIKE $${params.length})`);
    }

    const whereClause = whereConditions.length ? `WHERE ${whereConditions.join(' AND ')}` : '';

    const dataQuery = `
      SELECT item_barcode, trans_stat_desc, trans_stat_date::text AS trans_stat_day
      FROM transaction_history
      ${whereClause}
      ORDER BY ${selectedSortField} ${selectedSortOrder}, item_barcode ASC
    `;

    const timestamp = new Date().toISOString().slice(0, 10);
    await streamCsvFromQuery({
      pool,
      res,
      text: dataQuery,
      params,
      headers: ['item_barcode', 'trans_stat_desc', 'trans_stat_date'],
      toRow: (row) => [
        formatBarcodeForCsv(row.item_barcode),
        escapeCsvValue(row.trans_stat_desc),
        escapeCsvValue(formatIsoDateForCsv(row.trans_stat_day))
      ],
      filename: `transactions_data_full_${timestamp}.csv`,
      logLabel: 'transaction-history/export'
    });
  });

  // GET /api/transaction-history/metadata
  // Returns transaction dataset sync metadata.
  router.get('/metadata', async (req, res) => {
    const cacheKey = 'transaction-history:metadata';
    const cachedData = cache.get(cacheKey);
    if (cachedData) {
      return res.json(cachedData);
    }

    try {
      await ensureTransactionsMetadataTable(pool);

      const result = await pool.query(
        `
          SELECT dataset_key, last_updated, uploaded_by, record_count
          FROM ${TRANSACTIONS_METADATA_TABLE}
          WHERE dataset_key = $1
        `,
        [TRANSACTIONS_METADATA_KEY]
      );

      let responseData;
      if (result.rows.length === 0) {
        responseData = {
          success: true,
          metadata: {
            datasetKey: TRANSACTIONS_METADATA_KEY,
            lastUpdated: null,
            uploadedBy: null,
            recordCount: 0
          }
        };
      } else {
        const row = result.rows[0];
        responseData = {
          success: true,
          metadata: {
            datasetKey: row.dataset_key,
            lastUpdated: row.last_updated,
            uploadedBy: row.uploaded_by,
            recordCount: Number(row.record_count) || 0
          }
        };
      }

      cache.set(cacheKey, responseData, 300);
      return res.json(responseData);
    } catch (error) {
      console.error('Transaction metadata error:', error);
      return res.status(500).json({
        error: 'Failed to load transaction metadata',
        message: error.message
      });
    }
  });

  // POST /api/transaction-history/upload-csv
  // Replaces (default) or appends to transaction history table content in a chunked atomic upload.
  router.post('/upload-csv', async (req, res) => {
    if (!req.session || !req.session.authenticated) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required to upload transactions data.'
      });
    }

    const {
      records,
      uploadSessionId: incomingUploadSessionId,
      isFirstChunk,
      isLastChunk,
      chunkIndex,
      totalChunks,
      mode
    } = req.body || {};

    if (!Array.isArray(records) || records.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No records provided. Expected a non-empty records array.'
      });
    }

    const normalizedChunkIndex = Number.parseInt(chunkIndex, 10);
    const normalizedTotalChunks = Number.parseInt(totalChunks, 10);

    if (!Number.isInteger(normalizedChunkIndex) || normalizedChunkIndex < 0) {
      return res.status(400).json({
        success: false,
        error: 'chunkIndex must be a non-negative integer.'
      });
    }

    if (!Number.isInteger(normalizedTotalChunks) || normalizedTotalChunks < 1) {
      return res.status(400).json({
        success: false,
        error: 'totalChunks must be an integer greater than 0.'
      });
    }

    if (typeof isFirstChunk !== 'boolean' || typeof isLastChunk !== 'boolean') {
      return res.status(400).json({
        success: false,
        error: 'isFirstChunk and isLastChunk must be boolean values.'
      });
    }

    if (isFirstChunk && normalizedChunkIndex !== 0) {
      return res.status(400).json({
        success: false,
        error: 'First chunk must have chunkIndex = 0.'
      });
    }

    if (isLastChunk && normalizedChunkIndex !== normalizedTotalChunks - 1) {
      return res.status(400).json({
        success: false,
        error: 'Last chunk index must equal totalChunks - 1.'
      });
    }

    if (mode !== undefined && mode !== 'replace' && mode !== 'append') {
      return res.status(400).json({
        success: false,
        error: 'mode must be either "replace" or "append".'
      });
    }

    const uploadMode = mode === 'append' ? 'append' : 'replace';

    const normalizedRecords = records
      .map(normalizeTransactionRecord)
      .filter((record) => record !== null);

    if (normalizedRecords.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No valid records found. Required fields: item_barcode, trans_stat_desc, trans_stat_date.'
      });
    }

    const uploadedBy = req.session.username
      || req.session.firebase?.email
      || req.session.firebase?.uid
      || 'authenticated-user';

    await cleanupStaleTransactionsUploadSessions();

    let uploadSessionId = incomingUploadSessionId;
    let session = null;
    let client = null;

    try {
      if (isFirstChunk) {
        uploadSessionId = uploadSessionId || randomUUID();

        if (activeTransactionsUploads.has(uploadSessionId)) {
          return res.status(409).json({
            success: false,
            error: 'Upload session already exists. Start with a new uploadSessionId.'
          });
        }

        client = await pool.connect();
        await client.query('BEGIN');
        await ensureTransactionsMetadataTable(client);
        if (uploadMode === 'replace') {
          await client.query('TRUNCATE TABLE transaction_history');
        }

        session = {
          client,
          uploadedBy,
          mode: uploadMode,
          totalChunks: normalizedTotalChunks,
          lastChunkIndex: -1,
          totalRecordsProcessed: 0,
          lastActivityAt: Date.now()
        };

        activeTransactionsUploads.set(uploadSessionId, session);
      } else {
        if (!uploadSessionId) {
          return res.status(400).json({
            success: false,
            error: 'uploadSessionId is required for non-first chunks.'
          });
        }

        session = activeTransactionsUploads.get(uploadSessionId);
        if (!session) {
          return res.status(404).json({
            success: false,
            error: 'Upload session not found or expired. Restart the upload.'
          });
        }

        if (session.totalChunks !== normalizedTotalChunks) {
          return res.status(400).json({
            success: false,
            error: 'totalChunks does not match the active upload session.'
          });
        }

        if (normalizedChunkIndex !== session.lastChunkIndex + 1) {
          return res.status(409).json({
            success: false,
            error: `Unexpected chunk order. Expected chunkIndex ${session.lastChunkIndex + 1}.`
          });
        }

        client = session.client;
      }

      const batchSize = 500;
      let insertedCount = 0;

      for (let index = 0; index < normalizedRecords.length; index += batchSize) {
        const batch = normalizedRecords.slice(index, index + batchSize);
        const barcodes = batch.map((row) => row.item_barcode);
        const statuses = batch.map((row) => row.trans_stat_desc);
        const dates = batch.map((row) => row.trans_stat_date);
        const locations = batch.map((row) => row.trans_stat_station_library);

        await client.query(
          `
            INSERT INTO transaction_history (item_barcode, trans_stat_desc, trans_stat_date, trans_stat_station_library)
            SELECT * FROM UNNEST ($1::text[], $2::text[], $3::date[], $4::text[])
          `,
          [barcodes, statuses, dates, locations]
        );

        insertedCount += batch.length;
      }

      session.lastChunkIndex = normalizedChunkIndex;
      session.totalRecordsProcessed += insertedCount;
      session.lastActivityAt = Date.now();

      if (isLastChunk) {
        const countResult = await client.query('SELECT COUNT(*)::int AS count FROM transaction_history');
        const tableRecordCount = countResult.rows[0].count;

        await client.query(
          `
            INSERT INTO ${TRANSACTIONS_METADATA_TABLE} (dataset_key, last_updated, uploaded_by, record_count, updated_at)
            VALUES ($1, NOW(), $2, $3, NOW())
            ON CONFLICT (dataset_key)
            DO UPDATE SET
              last_updated = EXCLUDED.last_updated,
              uploaded_by = EXCLUDED.uploaded_by,
              record_count = EXCLUDED.record_count,
              updated_at = EXCLUDED.updated_at
          `,
          [TRANSACTIONS_METADATA_KEY, session.uploadedBy, tableRecordCount]
        );

        await client.query('COMMIT');
        clearTransactionHistoryCache();
        await clearTransactionsUploadSession(uploadSessionId, false);

        return res.json({
          success: true,
          uploadSessionId,
          chunkIndex: normalizedChunkIndex,
          totalChunks: normalizedTotalChunks,
          recordsInserted: insertedCount,
          totalRecordsProcessed: session.totalRecordsProcessed,
          isComplete: true,
          message: session.mode === 'append'
            ? 'Transactions appended successfully.'
            : 'Transactions updated successfully.',
          metadata: {
            datasetKey: TRANSACTIONS_METADATA_KEY,
            lastUpdated: new Date().toISOString(),
            uploadedBy: session.uploadedBy
          }
        });
      }

      return res.json({
        success: true,
        uploadSessionId,
        chunkIndex: normalizedChunkIndex,
        totalChunks: normalizedTotalChunks,
        recordsInserted: insertedCount,
        totalRecordsProcessed: session.totalRecordsProcessed,
        isComplete: false,
        message: `Chunk ${normalizedChunkIndex + 1}/${normalizedTotalChunks} processed.`
      });
    } catch (error) {
      if (uploadSessionId) {
        await clearTransactionsUploadSession(uploadSessionId, true);
      } else if (client) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          console.error('Transactions upload rollback error:', rollbackError);
        }
        client.release();
      }

      console.error('Transactions upload error:', error);
      return res.status(500).json({
        success: false,
        error: 'Failed to upload transactions data.',
        details: error.message
      });
    }
  });

  // GET /api/transaction-history/:barcode
  // Returns all transaction history entries for a specific barcode, ordered by date ascending
  router.get('/:barcode', async (req, res) => {
    try {
      const { barcode } = req.params;

      if (!barcode) {
        return res.status(400).json({ error: 'Barcode parameter is required' });
      }

      const cacheKey = `transaction-history:${barcode}`;
      const cachedData = cache.get(cacheKey);

      if (cachedData) {
        console.log(`Cache hit for transaction-history: ${barcode}`);
        return res.json(cachedData);
      }

      const query = `
        SELECT trans_stat_desc, trans_stat_date, trans_stat_station_library
        FROM transaction_history
        WHERE item_barcode = $1
        ORDER BY trans_stat_date ASC
      `;

      const result = await pool.query(query, [barcode]);

      const responseData = {
        barcode,
        transactions: result.rows,
        total: result.rows.length
      };

      cache.set(cacheKey, responseData, 600);

      res.json(responseData);

    } catch (error) {
      console.error('Transaction history lookup error:', error);
      res.status(500).json({
        error: 'Failed to fetch transaction history',
        message: error.message
      });
    }
  });

  return router;
};
