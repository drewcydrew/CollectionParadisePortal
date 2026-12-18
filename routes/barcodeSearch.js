const express = require('express');
const { randomUUID } = require('crypto');
const {
  streamCsvFromQuery,
  escapeCsvValue,
  formatBarcodeForCsv
} = require('../lib/stream-csv-export');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  // Create a caching middleware
  const cacheMiddleware = (duration) => {
    return (req, res, next) => {
      const key = `barcodesearch_${req.url}`;
      const cachedResponse = cache.get(key);
      
      if (cachedResponse) {
        console.log(`Cache hit for: ${key}`);
        return res.json(cachedResponse);
      }
      
      const originalSend = res.send;
      
      res.send = function(body) {
        if (res.statusCode === 200) {
          try {
            const data = JSON.parse(body);
            cache.set(key, data, duration);
            console.log(`Cached: ${key}`);
          } catch (error) {
            console.error('Error caching response:', error);
          }
        }
        
        originalSend.call(this, body);
      };
      
      next();
    };
  };
  const SUBJECTS_METADATA_TABLE = 'dataset_sync_metadata';
  const SUBJECTS_METADATA_KEY = 'subjects';
  const SUBJECTS_UPLOAD_SESSION_TTL_MS = 15 * 60 * 1000;
  const activeSubjectsUploads = new Map();

  /**
   * GET /items
   * Lightweight endpoint for barcode + subject display with search and pagination.
   */
  router.get('/items', cacheMiddleware(900), async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }

    if (req.method !== 'GET') {
      res.status(405).json({ error: 'Method Not Allowed' });
      return;
    }

    try {
      const { q, sortBy, sortOrder } = req.query;

      const pageRaw = Number.parseInt(req.query.page, 10);
      const pageSizeRaw = Number.parseInt(req.query.pageSize, 10);
      const page = Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;
      const pageSize = Number.isInteger(pageSizeRaw) && pageSizeRaw > 0 ? pageSizeRaw : 25;

      if (pageSize > 200) {
        return res.status(400).json({
          error: 'pageSize cannot be greater than 200'
        });
      }

      const validSortFields = {
        barcode: 'bs.item_barcode',
        subject: 'bs.subject'
      };

      const sortField = sortBy && validSortFields[sortBy] ? validSortFields[sortBy] : 'bs.item_barcode';
      const orderDirection = sortOrder && String(sortOrder).toUpperCase() === 'DESC' ? 'DESC' : 'ASC';

      const params = [];
      const whereConditions = ['(bs.subject IS NULL OR LENGTH(bs.subject) <= 50)'];

      if (q && String(q).trim() !== '') {
        const queryText = `%${String(q).trim()}%`;
        params.push(queryText);
        whereConditions.push(`(bs.item_barcode ILIKE $${params.length} OR bs.subject ILIKE $${params.length})`);
      }

      const whereClause = `WHERE ${whereConditions.join(' AND ')}`;

      const countQuery = `
        SELECT COUNT(*)::int AS total
        FROM barcodesearch bs
        ${whereClause}
      `;

      const countResult = await pool.query(countQuery, params);
      const total = countResult.rows[0]?.total || 0;

      const offset = (page - 1) * pageSize;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const safePage = Math.min(page, totalPages);
      const safeOffset = (safePage - 1) * pageSize;

      params.push(pageSize);
      params.push(safeOffset);

      const dataQuery = `
        SELECT
          bs.item_barcode,
          bs.subject
        FROM barcodesearch bs
        ${whereClause}
        ORDER BY ${sortField} ${orderDirection} NULLS LAST
        LIMIT $${params.length - 1}
        OFFSET $${params.length}
      `;

      const result = await pool.query(dataQuery, params);

      res.json({
        success: true,
        items: result.rows,
        pagination: {
          page: safePage,
          pageSize,
          total,
          totalPages
        },
        search: {
          q: q || null,
          sortBy: sortBy || 'barcode',
          sortOrder: orderDirection
        }
      });
    } catch (err) {
      console.error('Error getting lightweight barcodesearch items:', err);
      res.status(500).json({
        error: 'An error occurred while retrieving barcode + subject items.',
        details: err.message
      });
    }
  });

  /**
   * GET /export
   * Streams every matching barcode + subject row as a CSV download, honoring the same search/sort as /items.
   */
  router.get('/export', async (req, res) => {
    const { q, sortBy, sortOrder } = req.query;

    const validSortFields = {
      barcode: 'bs.item_barcode',
      subject: 'bs.subject'
    };

    const sortField = sortBy && validSortFields[sortBy] ? validSortFields[sortBy] : 'bs.item_barcode';
    const orderDirection = sortOrder && String(sortOrder).toUpperCase() === 'DESC' ? 'DESC' : 'ASC';

    const params = [];
    const whereConditions = ['(bs.subject IS NULL OR LENGTH(bs.subject) <= 50)'];

    if (q && String(q).trim() !== '') {
      const queryText = `%${String(q).trim()}%`;
      params.push(queryText);
      whereConditions.push(`(bs.item_barcode ILIKE $${params.length} OR bs.subject ILIKE $${params.length})`);
    }

    const whereClause = `WHERE ${whereConditions.join(' AND ')}`;

    const dataQuery = `
      SELECT
        bs.item_barcode,
        bs.subject
      FROM barcodesearch bs
      ${whereClause}
      ORDER BY ${sortField} ${orderDirection} NULLS LAST
    `;

    const timestamp = new Date().toISOString().slice(0, 10);
    await streamCsvFromQuery({
      pool,
      res,
      text: dataQuery,
      params,
      headers: ['item_barcode', 'subject'],
      toRow: (row) => [
        formatBarcodeForCsv(row.item_barcode),
        escapeCsvValue(row.subject)
      ],
      filename: `subjects_data_full_${timestamp}.csv`,
      logLabel: 'barcodesearch/export'
    });
  });

  async function ensureSubjectsMetadataTable(clientOrPool) {
    await clientOrPool.query(`
      CREATE TABLE IF NOT EXISTS ${SUBJECTS_METADATA_TABLE} (
        dataset_key TEXT PRIMARY KEY,
        last_updated TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        uploaded_by TEXT,
        record_count INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
  }

  function clearBarcodeSearchCache() {
    try {
      const keys = cache.keys().filter((key) => key.startsWith('barcodesearch_'));
      if (keys.length > 0) {
        cache.del(keys);
      }
    } catch (error) {
      console.error('Failed clearing barcodesearch cache keys:', error);
    }
  }

  function normalizeSubjectRecord(record) {
    if (!record || typeof record !== 'object') {
      return null;
    }

    const availableFields = Object.keys(record);
    const barcodeField = availableFields.find((field) => {
      const lower = field.toLowerCase();
      return lower === 'item_barcode' || lower === 'barcode' || lower.includes('barcode');
    });

    const subjectField = availableFields.find((field) => {
      const lower = field.toLowerCase();
      return lower === 'subject' || lower.includes('subject');
    });

    if (!barcodeField || !subjectField) {
      return null;
    }

    const itemBarcode = String(record[barcodeField] || '').trim();
    const subject = String(record[subjectField] || '').trim();

    if (!itemBarcode && !subject) {
      return null;
    }

    return {
      item_barcode: itemBarcode || 'UNKNOWN',
      subject: subject || 'UNKNOWN'
    };
  }

  async function clearSubjectsUploadSession(uploadSessionId, rollbackFirst = false) {
    const session = activeSubjectsUploads.get(uploadSessionId);
    if (!session) {
      return;
    }

    try {
      if (rollbackFirst && session.client) {
        await session.client.query('ROLLBACK');
      }
    } catch (error) {
      console.error(`[SubjectsUpload] cleanup rollback failed for ${uploadSessionId}:`, error);
    }

    try {
      if (session.client) {
        session.client.release();
      }
    } catch (error) {
      console.error(`[SubjectsUpload] cleanup release failed for ${uploadSessionId}:`, error);
    }

    activeSubjectsUploads.delete(uploadSessionId);
  }

  async function cleanupStaleSubjectsUploadSessions() {
    const now = Date.now();
    const staleSessionIds = [];

    activeSubjectsUploads.forEach((session, uploadSessionId) => {
      if (now - session.lastActivityAt > SUBJECTS_UPLOAD_SESSION_TTL_MS) {
        staleSessionIds.push(uploadSessionId);
      }
    });

    for (const uploadSessionId of staleSessionIds) {
      console.warn(`[SubjectsUpload] Cleaning stale session ${uploadSessionId}`);
      await clearSubjectsUploadSession(uploadSessionId, true);
    }
  }

  /**
   * GET /metadata
   * Returns Subjects dataset sync metadata.
   */
  router.get('/metadata', cacheMiddleware(300), async (req, res) => {
    try {
      await ensureSubjectsMetadataTable(pool);

      const result = await pool.query(
        `
          SELECT dataset_key, last_updated, uploaded_by, record_count
          FROM ${SUBJECTS_METADATA_TABLE}
          WHERE dataset_key = $1
        `,
        [SUBJECTS_METADATA_KEY]
      );

      if (result.rows.length === 0) {
        return res.json({
          success: true,
          metadata: {
            datasetKey: SUBJECTS_METADATA_KEY,
            lastUpdated: null,
            uploadedBy: null,
            recordCount: 0
          }
        });
      }

      const row = result.rows[0];
      return res.json({
        success: true,
        metadata: {
          datasetKey: row.dataset_key,
          lastUpdated: row.last_updated,
          uploadedBy: row.uploaded_by,
          recordCount: Number(row.record_count) || 0
        }
      });
    } catch (err) {
      console.error('Error getting subjects metadata:', err);
      return res.status(500).json({
        error: 'An error occurred while loading subjects metadata.',
        details: err.message
      });
    }
  });

  /**
   * POST /upload-csv
   * Replaces Subjects table content and updates metadata timestamp.
   */
  router.post('/upload-csv', async (req, res) => {
    if (!req.session || !req.session.authenticated) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required to upload Subjects data.'
      });
    }

    const {
      records,
      uploadSessionId: incomingUploadSessionId,
      isFirstChunk,
      isLastChunk,
      chunkIndex,
      totalChunks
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

    const normalizedRecords = records
      .map(normalizeSubjectRecord)
      .filter((record) => record !== null);

    if (normalizedRecords.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No valid records found. Required fields: item_barcode and subject.'
      });
    }

    const uploadedBy = req.session.username
      || req.session.firebase?.email
      || req.session.firebase?.uid
      || 'authenticated-user';

    await cleanupStaleSubjectsUploadSessions();

    let uploadSessionId = incomingUploadSessionId;
    let session = null;
    let client = null;

    try {
      if (isFirstChunk) {
        uploadSessionId = uploadSessionId || randomUUID();

        if (activeSubjectsUploads.has(uploadSessionId)) {
          return res.status(409).json({
            success: false,
            error: 'Upload session already exists. Start with a new uploadSessionId.'
          });
        }

        client = await pool.connect();
        await client.query('BEGIN');
        await ensureSubjectsMetadataTable(client);
        await client.query('TRUNCATE TABLE barcodesearch');

        session = {
          client,
          uploadedBy,
          totalChunks: normalizedTotalChunks,
          lastChunkIndex: -1,
          totalRecordsProcessed: 0,
          lastActivityAt: Date.now()
        };

        activeSubjectsUploads.set(uploadSessionId, session);
      } else {
        if (!uploadSessionId) {
          return res.status(400).json({
            success: false,
            error: 'uploadSessionId is required for non-first chunks.'
          });
        }

        session = activeSubjectsUploads.get(uploadSessionId);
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
        const subjects = batch.map((row) => row.subject);

        await client.query(
          `
            INSERT INTO barcodesearch (item_barcode, subject)
            SELECT * FROM UNNEST ($1::text[], $2::text[])
          `,
          [barcodes, subjects]
        );

        insertedCount += batch.length;
      }

      session.lastChunkIndex = normalizedChunkIndex;
      session.totalRecordsProcessed += insertedCount;
      session.lastActivityAt = Date.now();

      if (isLastChunk) {
        await client.query(
          `
            INSERT INTO ${SUBJECTS_METADATA_TABLE} (dataset_key, last_updated, uploaded_by, record_count, updated_at)
            VALUES ($1, NOW(), $2, $3, NOW())
            ON CONFLICT (dataset_key)
            DO UPDATE SET
              last_updated = EXCLUDED.last_updated,
              uploaded_by = EXCLUDED.uploaded_by,
              record_count = EXCLUDED.record_count,
              updated_at = EXCLUDED.updated_at
          `,
          [SUBJECTS_METADATA_KEY, session.uploadedBy, session.totalRecordsProcessed]
        );

        await client.query('COMMIT');
        clearBarcodeSearchCache();
        await clearSubjectsUploadSession(uploadSessionId, false);

        return res.json({
          success: true,
          uploadSessionId,
          chunkIndex: normalizedChunkIndex,
          totalChunks: normalizedTotalChunks,
          recordsInserted: insertedCount,
          totalRecordsProcessed: session.totalRecordsProcessed,
          isComplete: true,
          message: 'Subjects updated successfully.',
          metadata: {
            datasetKey: SUBJECTS_METADATA_KEY,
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
    } catch (err) {
      if (uploadSessionId) {
        await clearSubjectsUploadSession(uploadSessionId, true);
      } else if (client) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          console.error('Subjects upload rollback error:', rollbackError);
        }
        client.release();
      }

      console.error('Subjects upload error:', err);
      return res.status(500).json({
        success: false,
        error: 'An error occurred while updating subjects.',
        details: err.message
      });
    }
  });

  /**
   * GET /
   * Search for barcodes with optional filters for author, title, subject, library, and collection
   */
  router.get('/', cacheMiddleware(1200), async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }

    if (req.method !== 'GET') {
      res.status(405).json({ error: 'Method Not Allowed' });
      return;
    }

    try {
      const { author, text, subject, library, collection, sortBy, sortOrder } = req.query;
      
      // Validate sortBy parameter - map to lowercase column names
      const validSortFields = {
        'title': 'b.catalog_title',
        'author': 'b.catalog_author', 
        'subject': 'bs.subject',
        'barcode': 'b.item_barcode',
        'library': 'b.item_library_code',
        'collection': 'b.item_collection'
      };
      
      const sortField = sortBy && validSortFields[sortBy] ? validSortFields[sortBy] : 'b.catalog_title';
      
      // Validate sortOrder parameter
      const validSortOrders = ['ASC', 'DESC'];
      const orderDirection = sortOrder && validSortOrders.includes(sortOrder.toUpperCase()) 
        ? sortOrder.toUpperCase() 
        : 'ASC';
      
      // Build WHERE clause based on provided parameters
      let whereConditions = [];
      let params = [];
      let paramIndex = 1;
      
      if (author) {
        // Split the author name into individual words for more flexible matching
        const authorWords = author.trim().split(/\s+/);
        let authorConditions = [];
        
        // Create a condition for each word in the author name
        authorWords.forEach((word) => {
          authorConditions.push(`b.catalog_author ILIKE $${paramIndex}`);
          params.push(`%${word}%`);
          paramIndex++;
        });
        
        // Add the combined author conditions to the WHERE clause
        whereConditions.push(`(${authorConditions.join(' AND ')})`);
      }
      
      if (text) {
        whereConditions.push(`b.catalog_title ILIKE $${paramIndex}`);
        params.push(`%${text}%`);
        paramIndex++;
      }
      
      if (subject) {
        whereConditions.push(`bs.subject ILIKE $${paramIndex}`);
        params.push(`%${subject}%`);
        paramIndex++;
      }

      // Add library filter if provided
      if (library) {
        // Check if library contains comma (array of values)
        if (library.includes(',')) {
          const libraryCodes = library.split(',').map(code => code.trim());
          const libraryPlaceholders = libraryCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
          whereConditions.push(`b.item_library_code IN (${libraryPlaceholders})`);
          params.push(...libraryCodes);
          paramIndex += libraryCodes.length;
        } else {
          whereConditions.push(`b.item_library_code = $${paramIndex}`);
          params.push(library);
          paramIndex++;
        }
      }

      // Add collection filter if provided (with array support)
      if (collection) {
        if (collection.includes(',')) {
          const collectionCodes = collection.split(',').map(code => code.trim());
          const collectionPlaceholders = collectionCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
          whereConditions.push(`b.item_collection IN (${collectionPlaceholders})`);
          params.push(...collectionCodes);
          paramIndex += collectionCodes.length;
        } else {
          whereConditions.push(`b.item_collection = $${paramIndex}`);
          params.push(collection);
          paramIndex++;
        }
      }

      // Exclude entries with overly long subject fields (more than 50 characters)
      whereConditions.push(`(bs.subject IS NULL OR LENGTH(bs.subject) <= 50)`);
      
      // Build the complete query with JOIN and DISTINCT to remove duplicate barcodes
      let query;
      
      if (whereConditions.length > 0) {
        const whereClause = whereConditions.join(' AND ');
        query = `
          SELECT * FROM (
            SELECT b.item_barcode, b.catalog_title, b.catalog_author, bs.subject,
                   (SELECT i.bib_marc_isbn FROM isbndata i WHERE i.item_barcode = b.item_barcode LIMIT 1) as isbn,
                   b.item_library_code, b.item_call_number, b.item_collection, b.item_type,
                   b.item_status, b.item_category1, b.item_category2, b.item_category3,
                   b.item_category4, b.item_category5, b.item_created_date, b.item_last_activity_date,
                   b.item_legacy_total_charges, b.item_price, b.time_frame, b.average_annual_turnover,
                   ROW_NUMBER() OVER (PARTITION BY b.item_barcode ORDER BY ${sortField} ${orderDirection} NULLS LAST) as rn
            FROM ${TABLES.SEARCHTABLE} b
            LEFT JOIN barcodesearch bs ON b.item_barcode = bs.item_barcode
            WHERE ${whereClause}
          ) ranked
          WHERE rn = 1
          ORDER BY ${sortField.replace('b.', '').replace('bs.', '')} ${orderDirection} NULLS LAST
          LIMIT 1000
        `;
      } else {
        // No parameters provided - return first 100 distinct barcodes with sorting
        query = `
          SELECT * FROM (
            SELECT b.item_barcode, b.catalog_title, b.catalog_author, bs.subject,
                   (SELECT i.bib_marc_isbn FROM isbndata i WHERE i.item_barcode = b.item_barcode LIMIT 1) as isbn,
                   b.item_library_code, b.item_call_number, b.item_collection, b.item_type,
                   b.item_status, b.item_category1, b.item_category2, b.item_category3,
                   b.item_category4, b.item_category5, b.item_created_date, b.item_last_activity_date,
                   b.item_legacy_total_charges, b.item_price, b.time_frame, b.average_annual_turnover,
                   ROW_NUMBER() OVER (PARTITION BY b.item_barcode ORDER BY ${sortField} ${orderDirection} NULLS LAST) as rn
            FROM ${TABLES.SEARCHTABLE} b
            LEFT JOIN barcodesearch bs ON b.item_barcode = bs.item_barcode
            WHERE (bs.subject IS NULL OR LENGTH(bs.subject) <= 50)
          ) ranked
          WHERE rn = 1
          ORDER BY ${sortField.replace('b.', '').replace('bs.', '')} ${orderDirection} NULLS LAST
          LIMIT 100
        `;
      }
      
      const result = await pool.query(query, params);
      
      if (result.rows.length === 0) {
        return res.status(404).json({
          error: 'No matching barcodes found',
          search: {
            author: author || null,
            text: text || null,
            subject: subject || null,
            library: library || null,
            collection: collection || null,
            sortBy: sortBy || 'title',
            sortOrder: orderDirection
          }
        });
      }

      // Extract unique barcodes from results
      const barcodes = result.rows.map(row => row.item_barcode);

      // Return the matching barcodes with search information
      res.status(200).json({
        count: result.rows.length,
        search: {
          author: author || null,
          text: text || null,
          subject: subject || null,
          library: library || null,
          collection: collection || null,
          sortBy: sortBy || 'title',
          sortOrder: orderDirection
        },
        validSortOptions: {
          sortBy: Object.keys(validSortFields),
          sortOrder: validSortOrders,
          examples: [
            '/api/barcodesearch?author=smith&library=MAIN&sortBy=author&sortOrder=ASC',
            '/api/barcodesearch?text=harry&collection=FICTION&sortBy=title&sortOrder=DESC',
            '/api/barcodesearch?subject=fiction&library=BRANCH&collection=ADULT&sortBy=subject&sortOrder=ASC'
          ]
        },
        barcodes: barcodes,
        details: result.rows
      });
    } catch (err) {
      console.error('Error getting barcode search data:', err);
      res.status(500).json({
        error: 'An error occurred while retrieving barcode search data.',
        details: err.message,
        validSortOptions: {
          sortBy: ['title', 'author', 'subject', 'barcode', 'library', 'collection'],
          sortOrder: ['ASC', 'DESC']
        }
      });
    }
  });

  /**
   * GET /all
   * Returns all barcode search records with optional limit
   * Supports same search parameters as main route
   */
  router.get('/all', cacheMiddleware(1200), async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }

    if (req.method !== 'GET') {
      res.status(405).json({ error: 'Method Not Allowed' });
      return;
    }

    try {
      const { author, text, subject, library, collection, sortBy, sortOrder } = req.query;
      const limit = req.query.limit ? parseInt(req.query.limit) : 1000;
      
      // Validate sortBy parameter
      const validSortFields = {
        'title': 'b.catalog_title',
        'author': 'b.catalog_author', 
        'subject': 'bs.subject',
        'barcode': 'b.item_barcode',
        'library': 'b.item_library_code',
        'collection': 'b.item_collection'
      };
      
      const sortField = sortBy && validSortFields[sortBy] ? validSortFields[sortBy] : 'b.item_barcode';
      
      // Validate sortOrder parameter
      const validSortOrders = ['ASC', 'DESC'];
      const orderDirection = sortOrder && validSortOrders.includes(sortOrder.toUpperCase()) 
        ? sortOrder.toUpperCase() 
        : 'ASC';
      
      // Build WHERE clause
      let whereConditions = [];
      let params = [];
      let paramIndex = 1;
      
      if (author) {
        const authorWords = author.trim().split(/\s+/);
        let authorConditions = [];
        authorWords.forEach((word) => {
          authorConditions.push(`b.catalog_author ILIKE $${paramIndex}`);
          params.push(`%${word}%`);
          paramIndex++;
        });
        whereConditions.push(`(${authorConditions.join(' AND ')})`);
      }
      
      if (text) {
        whereConditions.push(`b.catalog_title ILIKE $${paramIndex}`);
        params.push(`%${text}%`);
        paramIndex++;
      }
      
      if (subject) {
        whereConditions.push(`bs.subject ILIKE $${paramIndex}`);
        params.push(`%${subject}%`);
        paramIndex++;
      }

      if (library) {
        if (library.includes(',')) {
          const libraryCodes = library.split(',').map(code => code.trim());
          const libraryPlaceholders = libraryCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
          whereConditions.push(`b.item_library_code IN (${libraryPlaceholders})`);
          params.push(...libraryCodes);
          paramIndex += libraryCodes.length;
        } else {
          whereConditions.push(`b.item_library_code = $${paramIndex}`);
          params.push(library);
          paramIndex++;
        }
      }

      if (collection) {
        if (collection.includes(',')) {
          const collectionCodes = collection.split(',').map(code => code.trim());
          const collectionPlaceholders = collectionCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
          whereConditions.push(`b.item_collection IN (${collectionPlaceholders})`);
          params.push(...collectionCodes);
          paramIndex += collectionCodes.length;
        } else {
          whereConditions.push(`b.item_collection = $${paramIndex}`);
          params.push(collection);
          paramIndex++;
        }
      }

      whereConditions.push(`(bs.subject IS NULL OR LENGTH(bs.subject) <= 50)`);
      
      const whereClause = `WHERE ${whereConditions.join(' AND ')}`;
      
      const query = `
        SELECT * FROM (
          SELECT b.item_barcode, b.catalog_title, b.catalog_author, bs.subject,
                 (SELECT i.bib_marc_isbn FROM isbndata i WHERE i.item_barcode = b.item_barcode LIMIT 1) as isbn,
                 b.item_library_code, b.item_call_number, b.item_collection, b.item_type,
                 b.item_status, b.item_category1, b.item_category2, b.item_category3,
                 b.item_category4, b.item_category5, b.item_created_date, b.item_last_activity_date,
                 b.item_legacy_total_charges, b.item_price, b.time_frame, b.average_annual_turnover,
                 ROW_NUMBER() OVER (PARTITION BY b.item_barcode ORDER BY ${sortField} ${orderDirection} NULLS LAST) as rn
          FROM ${TABLES.SEARCHTABLE} b
          LEFT JOIN barcodesearch bs ON b.item_barcode = bs.item_barcode
          ${whereClause}
        ) ranked
        WHERE rn = 1
        ORDER BY ${sortField.replace('b.', '').replace('bs.', '')} ${orderDirection} NULLS LAST
        LIMIT $${paramIndex}
      `;
      
      params.push(limit);
      
      const result = await pool.query(query, params);
      
      const barcodes = result.rows.map(row => row.item_barcode);

      res.json({
        count: result.rows.length,
        search: {
          author: author || null,
          text: text || null,
          subject: subject || null,
          library: library || null,
          collection: collection || null,
          sortBy: sortBy || 'barcode',
          sortOrder: orderDirection
        },
        barcodes: barcodes,
        details: result.rows
      });
    } catch (err) {
      console.error('Error getting barcode search data:', err);
      res.status(500).json({
        error: 'An error occurred while retrieving barcode search data.',
        details: err.message
      });
    }
  });

  /**
   * GET /count
   * Returns count statistics for barcode search table
   * Supports same search parameters as main route
   */
  router.get('/count', cacheMiddleware(1800), async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }

    if (req.method !== 'GET') {
      res.status(405).json({ error: 'Method Not Allowed' });
      return;
    }

    try {
      const { author, text, subject, library, collection } = req.query;
      
      // Build WHERE clause
      let whereConditions = [];
      const queryParams = [];
      let paramCounter = 1;
      
      if (author) {
        const authorWords = author.trim().split(/\s+/);
        let authorConditions = [];
        authorWords.forEach((word) => {
          authorConditions.push(`b.catalog_author ILIKE $${paramCounter}`);
          queryParams.push(`%${word}%`);
          paramCounter++;
        });
        whereConditions.push(`(${authorConditions.join(' AND ')})`);
      }
      
      if (text) {
        whereConditions.push(`b.catalog_title ILIKE $${paramCounter}`);
        queryParams.push(`%${text}%`);
        paramCounter++;
      }
      
      if (subject) {
        whereConditions.push(`bs.subject ILIKE $${paramCounter}`);
        queryParams.push(`%${subject}%`);
        paramCounter++;
      }

      if (library) {
        if (library.includes(',')) {
          const libraryCodes = library.split(',').map(code => code.trim());
          const libraryPlaceholders = libraryCodes.map((_, index) => `$${paramCounter + index}`).join(', ');
          whereConditions.push(`b.item_library_code IN (${libraryPlaceholders})`);
          queryParams.push(...libraryCodes);
          paramCounter += libraryCodes.length;
        } else {
          whereConditions.push(`b.item_library_code = $${paramCounter}`);
          queryParams.push(library);
          paramCounter++;
        }
      }

      if (collection) {
        if (collection.includes(',')) {
          const collectionCodes = collection.split(',').map(code => code.trim());
          const collectionPlaceholders = collectionCodes.map((_, index) => `$${paramCounter + index}`).join(', ');
          whereConditions.push(`b.item_collection IN (${collectionPlaceholders})`);
          queryParams.push(...collectionCodes);
          paramCounter += collectionCodes.length;
        } else {
          whereConditions.push(`b.item_collection = $${paramCounter}`);
          queryParams.push(collection);
          paramCounter++;
        }
      }

      // Always exclude entries with overly long subject fields
      whereConditions.push(`(bs.subject IS NULL OR LENGTH(bs.subject) <= 50)`);
      
      const whereClause = `WHERE ${whereConditions.join(' AND ')}`;
      
      // Build query using efficient pattern
      const query = `
        SELECT 
          COUNT(DISTINCT b.item_barcode) as count,
          COUNT(DISTINCT b.item_barcode) as unique_barcodes,
          COUNT(DISTINCT bs.subject) as unique_subjects
        FROM ${TABLES.SEARCHTABLE} b
        LEFT JOIN barcodesearch bs ON b.item_barcode = bs.item_barcode
        ${whereClause}
      `;
      
      const result = await pool.query(query, queryParams);
      
      res.json({ 
        count: parseInt(result.rows[0].count),
        uniqueBarcodes: parseInt(result.rows[0].unique_barcodes),
        uniqueSubjects: parseInt(result.rows[0].unique_subjects),
        search: {
          author: author || null,
          text: text || null,
          subject: subject || null,
          library: library || null,
          collection: collection || null
        }
      });
    } catch (err) {
      console.error('Error counting barcode search records:', err);
      res.status(500).json({
        error: 'An error occurred while counting barcode search records.',
        details: err.message
      });
    }
  });

  return router;
};
