const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  const { randomUUID } = require('crypto');
  const ISBN_METADATA_TABLE = 'dataset_sync_metadata';
  const ISBN_METADATA_KEY = 'isbns';
  const ISBN_UPLOAD_SESSION_TTL_MS = 15 * 60 * 1000;
  const activeIsbnUploads = new Map();

  // Create a caching middleware specifically for ISBN lookups
  const cacheMiddleware = (duration) => {
    return (req, res, next) => {
      const key = `isbn_${req.url}`;
      const cachedResponse = cache.get(key);
      
      if (cachedResponse) {
        console.log(`Cache hit for: ${key}`);
        return res.json(cachedResponse);
      }
      
      // Store the original send function
      const originalSend = res.send;
      
      // Override send to cache responses before sending
      res.send = function(body) {
        // Only cache successful responses
        if (res.statusCode === 200) {
          try {
            const data = JSON.parse(body);
            cache.set(key, data, duration);
            console.log(`Cached: ${key}`);
          } catch (error) {
            console.error('Error caching response:', error);
          }
        }
        
        // Call the original send function
        originalSend.call(this, body);
      };
      
      next();
    };
  };

  async function ensureIsbnMetadataTable(clientOrPool) {
    await clientOrPool.query(`
      CREATE TABLE IF NOT EXISTS ${ISBN_METADATA_TABLE} (
        dataset_key TEXT PRIMARY KEY,
        last_updated TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        uploaded_by TEXT,
        record_count INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
  }

  function clearIsbnLookupCache() {
    try {
      const keys = cache.keys().filter((key) => key.startsWith('isbn_'));
      if (keys.length > 0) {
        cache.del(keys);
      }
    } catch (error) {
      console.error('Failed clearing isbn cache keys:', error);
    }
  }

  function normalizeFieldName(field) {
    return String(field || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
  }

  function sanitizeIsbnField(value, maxLength = 255) {
    return String(value || '').trim().substring(0, maxLength);
  }

  function normalizeIsbnRecord(record) {
    if (!record || typeof record !== 'object') {
      return null;
    }

    const keys = Object.keys(record);
    const barcodeKey = keys.find((key) => {
      const normalized = normalizeFieldName(key);
      return normalized === 'item_barcode' || normalized === 'barcode' || normalized.includes('barcode');
    });

    const isbnKey = keys.find((key) => {
      const normalized = normalizeFieldName(key);
      return normalized === 'bib_marc_isbn' || normalized === 'isbn' || normalized.includes('isbn');
    });

    const flexKey = keys.find((key) => {
      const normalized = normalizeFieldName(key);
      return normalized === 'catalog_flex_id' || normalized.includes('flex');
    });

    const item_barcode = sanitizeIsbnField(barcodeKey ? record[barcodeKey] : '');
    const bib_marc_isbn = sanitizeIsbnField(isbnKey ? record[isbnKey] : '');
    const catalog_flex_id = sanitizeIsbnField(flexKey ? record[flexKey] : '');

    if (!item_barcode && !bib_marc_isbn && !catalog_flex_id) {
      return null;
    }

    return {
      item_barcode,
      bib_marc_isbn,
      catalog_flex_id
    };
  }

  async function clearIsbnUploadSession(uploadSessionId, rollbackFirst = false) {
    const session = activeIsbnUploads.get(uploadSessionId);
    if (!session) {
      return;
    }

    try {
      if (rollbackFirst && session.client) {
        await session.client.query('ROLLBACK');
      }
    } catch (error) {
      console.error(`[IsbnUpload] cleanup rollback failed for ${uploadSessionId}:`, error);
    }

    try {
      if (session.client) {
        session.client.release();
      }
    } catch (error) {
      console.error(`[IsbnUpload] cleanup release failed for ${uploadSessionId}:`, error);
    }

    activeIsbnUploads.delete(uploadSessionId);
  }

  async function cleanupStaleIsbnUploadSessions() {
    const now = Date.now();
    const staleSessionIds = [];

    activeIsbnUploads.forEach((session, uploadSessionId) => {
      if (now - session.lastActivityAt > ISBN_UPLOAD_SESSION_TTL_MS) {
        staleSessionIds.push(uploadSessionId);
      }
    });

    for (const uploadSessionId of staleSessionIds) {
      console.warn(`[IsbnUpload] Cleaning stale session ${uploadSessionId}`);
      await clearIsbnUploadSession(uploadSessionId, true);
    }
  }
/**
 * GET /lookup
 * Returns ISBN information for a given barcode
 * 
 * Required params: barcode (item barcode to lookup)
 * 
 * Examples:
 * /isbnLookup/lookup?barcode=234504363
 * 
 * Returns the barcode with an array of all associated ISBNs
 */
router.get('/lookup', cacheMiddleware(3600), async (req, res) => {
    try {
      const barcode = req.query.barcode;
      
      if (!barcode) {
        return res.status(400).json({
          error: 'Barcode parameter is required',
          example: '/isbnLookup/lookup?barcode=123456789'
        });
      }
      
      console.log(`Looking up ISBN for barcode: ${barcode}`);
      
      // Query for the item with the given barcode
      const query = `
        SELECT 
          item_barcode,
          bib_marc_isbn as isbn,
          catalog_flex_id
        FROM ${TABLES.ISBNTABLE}
        WHERE item_barcode = $1
      `;
      
      const result = await pool.query(query, [barcode]);
      
      if (result.rows.length === 0) {
        return res.status(404).json({
          error: 'No item found with the provided barcode',
          barcode: barcode
        });
      }
      
      // Create an array of ISBN objects, removing the duplicate barcode
      const isbns = result.rows.map(item => ({
        isbn: item.isbn,
        catalogFlexId: item.catalog_flex_id
      }));
      
      // Return the restructured data
      res.json({
        success: true,
        barcode: barcode,
        totalResults: isbns.length,
        isbns: isbns,
        lookupTime: new Date().toISOString()
      });
      
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred while looking up ISBN information.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  // GET /isbnLookup/items
  // Lightweight paged list endpoint for LMS ISBN display.
  router.get('/items', cacheMiddleware(900), async (req, res) => {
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
        barcode: 'item_barcode',
        isbn: 'bib_marc_isbn',
        flex: 'catalog_flex_id'
      };

      const selectedSortField = sortBy && validSortFields[sortBy] ? validSortFields[sortBy] : 'item_barcode';
      const selectedSortOrder = String(sortOrder || 'ASC').toUpperCase() === 'DESC' ? 'DESC' : 'ASC';

      const whereConditions = [];
      const params = [];

      if (q && String(q).trim()) {
        params.push(`%${String(q).trim()}%`);
        whereConditions.push(`(item_barcode ILIKE $${params.length} OR bib_marc_isbn ILIKE $${params.length})`);
      }

      const whereClause = whereConditions.length ? `WHERE ${whereConditions.join(' AND ')}` : '';

      const countQuery = `
        SELECT COUNT(*)::int AS total
        FROM ${TABLES.ISBNTABLE}
        ${whereClause}
      `;

      const countResult = await pool.query(countQuery, params);
      const total = countResult.rows[0]?.total || 0;

      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const safePage = Math.min(page, totalPages);
      const offset = (safePage - 1) * pageSize;

      const dataParams = [...params, pageSize, offset];
      const dataQuery = `
        SELECT item_barcode, catalog_flex_id, bib_marc_isbn
        FROM ${TABLES.ISBNTABLE}
        ${whereClause}
        ORDER BY ${selectedSortField} ${selectedSortOrder}, item_barcode ASC
        LIMIT $${dataParams.length - 1}
        OFFSET $${dataParams.length}
      `;

      const result = await pool.query(dataQuery, dataParams);

      return res.json({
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
          sortOrder: selectedSortOrder
        }
      });
    } catch (err) {
      console.error('PostgreSQL ISBN items error:', err);
      return res.status(500).json({
        error: 'An error occurred while fetching ISBN list.',
        details: err.message
      });
    }
  });

  // GET /isbnLookup/export
  // Unpaginated list for CSV export, honoring the same search/sort as /items.
  router.get('/export', async (req, res) => {
    try {
      const { q, sortBy, sortOrder } = req.query;

      const validSortFields = {
        barcode: 'item_barcode',
        isbn: 'bib_marc_isbn',
        flex: 'catalog_flex_id'
      };

      const selectedSortField = sortBy && validSortFields[sortBy] ? validSortFields[sortBy] : 'item_barcode';
      const selectedSortOrder = String(sortOrder || 'ASC').toUpperCase() === 'DESC' ? 'DESC' : 'ASC';

      const whereConditions = [];
      const params = [];

      if (q && String(q).trim()) {
        params.push(`%${String(q).trim()}%`);
        whereConditions.push(`(item_barcode ILIKE $${params.length} OR bib_marc_isbn ILIKE $${params.length})`);
      }

      const whereClause = whereConditions.length ? `WHERE ${whereConditions.join(' AND ')}` : '';

      const dataQuery = `
        SELECT item_barcode, catalog_flex_id, bib_marc_isbn
        FROM ${TABLES.ISBNTABLE}
        ${whereClause}
        ORDER BY ${selectedSortField} ${selectedSortOrder}, item_barcode ASC
      `;

      const result = await pool.query(dataQuery, params);

      return res.json({
        items: result.rows,
        total: result.rowCount
      });
    } catch (err) {
      console.error('PostgreSQL ISBN export error:', err);
      return res.status(500).json({
        error: 'An error occurred while exporting ISBN data.',
        details: err.message
      });
    }
  });

  // GET /isbnLookup/metadata
  // Returns ISBN dataset sync metadata.
  router.get('/metadata', async (req, res) => {
    const cacheKey = 'isbn:metadata';
    const cachedData = cache.get(cacheKey);
    if (cachedData) {
      return res.json(cachedData);
    }

    try {
      await ensureIsbnMetadataTable(pool);

      const result = await pool.query(
        `
          SELECT dataset_key, last_updated, uploaded_by, record_count
          FROM ${ISBN_METADATA_TABLE}
          WHERE dataset_key = $1
        `,
        [ISBN_METADATA_KEY]
      );

      let responseData;
      if (result.rows.length === 0) {
        responseData = {
          success: true,
          metadata: {
            datasetKey: ISBN_METADATA_KEY,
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
    } catch (err) {
      console.error('Error getting ISBN metadata:', err);
      return res.status(500).json({
        success: false,
        error: 'An error occurred while loading ISBN metadata.',
        details: err.message
      });
    }
  });

  router.get('/all', cacheMiddleware(1200), async (req, res) => {
  try {
    const limit = req.query.limit ? parseInt(req.query.limit) : null;
    const libraries = req.query.libraries ? req.query.libraries.split(',') : null;
    const collections = req.query.collections ? req.query.collections.split(',') : null;
    
    // Build WHERE clause for filtering
    let whereConditions = [];
    const queryParams = [];
    let paramCounter = 1;
    
    // Add library filter if specified
    if (libraries && libraries.length > 0) {
      const libraryPlaceholders = libraries.map(() => `$${paramCounter++}`).join(', ');
      whereConditions.push(`lib.item_library_code IN (${libraryPlaceholders})`);
      queryParams.push(...libraries);
    }
    
    // Add collection filter if specified
    if (collections && collections.length > 0) {
      const collectionPlaceholders = collections.map(() => `$${paramCounter++}`).join(', ');
      whereConditions.push(`lib.item_collection IN (${collectionPlaceholders})`);
      queryParams.push(...collections);
    }
    
    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';
    
    // Build query with optional JOIN and filters
    let query;
    if (whereConditions.length > 0) {
      // When filtering, use INNER JOIN to only show ISBNs that exist in filtered book data
      query = `
        SELECT DISTINCT
          isbn.item_barcode,
          isbn.catalog_flex_id,
          isbn.bib_marc_isbn
        FROM ${TABLES.ISBNTABLE} isbn
        INNER JOIN ${TABLES.SEARCHTABLE} lib ON isbn.item_barcode = lib.item_barcode
        ${whereClause}
        ORDER BY isbn.item_barcode
      `;
    } else {
      // No filters, return all ISBN data
      query = `
        SELECT 
          item_barcode,
          catalog_flex_id,
          bib_marc_isbn
        FROM ${TABLES.ISBNTABLE}
        ORDER BY item_barcode
      `;
    }
    
    // Only add LIMIT if specified
    if (limit) {
      queryParams.push(limit);
      query += ` LIMIT $${paramCounter}`;
    }
    
    const result = await pool.query(query, queryParams);
    res.json(result.rows);
  } catch (err) {
    console.error('PostgreSQL error details:', err);
    res.status(500).json({
      error: 'An error occurred while fetching ISBN records.',
      details: err.message
    });
  }
});

router.get('/count', cacheMiddleware(1800), async (req, res) => {
  try {
    const libraries = req.query.libraries ? req.query.libraries.split(',') : null;
    const collections = req.query.collections ? req.query.collections.split(',') : null;
    
    // Build WHERE clause for filtering
    let whereConditions = [];
    const queryParams = [];
    let paramCounter = 1;
    
    // Add library filter if specified
    if (libraries && libraries.length > 0) {
      const libraryPlaceholders = libraries.map(() => `$${paramCounter++}`).join(', ');
      whereConditions.push(`lib.item_library_code IN (${libraryPlaceholders})`);
      queryParams.push(...libraries);
    }
    
    // Add collection filter if specified
    if (collections && collections.length > 0) {
      const collectionPlaceholders = collections.map(() => `$${paramCounter++}`).join(', ');
      whereConditions.push(`lib.item_collection IN (${collectionPlaceholders})`);
      queryParams.push(...collections);
    }
    
    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';
    
    // Build query with optional JOIN and filters
    let query;
    if (whereConditions.length > 0) {
      // When filtering, count only ISBNs that exist in filtered book data
      query = `
        SELECT 
          COUNT(*) as count,
          COUNT(DISTINCT isbn.item_barcode) as unique_barcodes,
          COUNT(DISTINCT isbn.bib_marc_isbn) as unique_isbns
        FROM ${TABLES.ISBNTABLE} isbn
        INNER JOIN ${TABLES.SEARCHTABLE} lib ON isbn.item_barcode = lib.item_barcode
        ${whereClause}
      `;
    } else {
      // No filters, count all ISBN data
      query = `
        SELECT 
          COUNT(*) as count,
          COUNT(DISTINCT item_barcode) as unique_barcodes,
          COUNT(DISTINCT bib_marc_isbn) as unique_isbns
        FROM ${TABLES.ISBNTABLE}
      `;
    }
    
    const result = await pool.query(query, queryParams);
    
    // Return the counts
    res.json({ 
      count: parseInt(result.rows[0].count),
      uniqueBarcodes: parseInt(result.rows[0].unique_barcodes),
      uniqueIsbns: parseInt(result.rows[0].unique_isbns)
    });
  } catch (err) {
    console.error('PostgreSQL error details:', err);
    res.status(500).json({
      error: 'An error occurred while counting ISBN records.',
      details: err.message
    });
  }
});

/**
 * GET /bulk
 * Returns ISBN information for multiple barcodes in a batch
 * 
 * Required params: barcodes (comma-separated list of barcodes)
 * 
 * Examples:
 * /isbnLookup/bulk?barcodes=234504363,234504413
 * 
 * Returns information for all found barcodes and a list of any not found
 */
router.get('/bulk', cacheMiddleware(3600), async (req, res) => {
    try {
      const barcodesParam = req.query.barcodes;
      
      if (!barcodesParam) {
        return res.status(400).json({
          error: 'barcodes parameter is required',
          example: '/isbnLookup/bulk?barcodes=123456789,987654321'
        });
      }
      
      // Parse the comma-separated list of barcodes
      const barcodes = barcodesParam.split(',').map(b => b.trim());
      
      if (barcodes.length === 0) {
        return res.status(400).json({
          error: 'No valid barcodes provided',
          example: '/isbnLookup/bulk?barcodes=123456789,987654321'
        });
      }
      
      console.log(`Bulk ISBN lookup for ${barcodes.length} barcodes`);
      
      // Create a parameterized IN clause with positional parameters
      const placeholders = barcodes.map((_, i) => `$${i + 1}`).join(', ');
      
      const query = `
        SELECT 
          item_barcode,
          bib_marc_isbn as isbn,
          catalog_flex_id
        FROM ${TABLES.ISBNTABLE}
        WHERE item_barcode IN (${placeholders})
      `;
      
      const result = await pool.query(query, barcodes);
      
      // Group results by barcode
      const resultsByBarcode = {};
      
      result.rows.forEach(item => {
        const barcode = item.item_barcode;
        if (!resultsByBarcode[barcode]) {
          resultsByBarcode[barcode] = [];
        }
        resultsByBarcode[barcode].push({
          isbn: item.isbn,
          catalogFlexId: item.catalog_flex_id
        });
      });
      
      // Get the list of found barcodes
      const foundBarcodes = Object.keys(resultsByBarcode);
      
      // Find which barcodes weren't found
      const notFound = barcodes.filter(barcode => !foundBarcodes.includes(barcode));
      
      // Create a results array with the same structure as single lookup
      const results = foundBarcodes.map(barcode => ({
        barcode: barcode,
        totalResults: resultsByBarcode[barcode].length,
        isbns: resultsByBarcode[barcode]
      }));
      
      res.json({
        success: true,
        totalBarcodes: barcodes.length,
        foundBarcodes: foundBarcodes.length,
        notFoundBarcodes: notFound,
        results: results,
        lookupTime: new Date().toISOString()
      });
      
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred during bulk ISBN lookup.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

/**
 * POST /upload-csv
 * Replaces ISBN table content and updates metadata timestamp.
 */
router.post('/upload-csv', async (req, res) => {
  if (!req.session || !req.session.authenticated) {
    return res.status(401).json({
      success: false,
      error: 'Authentication required to upload ISBN data.'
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
    .map(normalizeIsbnRecord)
    .filter((record) => record !== null);

  if (normalizedRecords.length === 0) {
    return res.status(400).json({
      success: false,
      error: 'No valid records found. Required fields: item_barcode, bib_marc_isbn, or catalog_flex_id.'
    });
  }

  const uploadedBy = req.session.username
    || req.session.firebase?.email
    || req.session.firebase?.uid
    || 'authenticated-user';

  await cleanupStaleIsbnUploadSessions();

  let uploadSessionId = incomingUploadSessionId;
  let session = null;
  let client = null;

  try {
    if (isFirstChunk) {
      uploadSessionId = uploadSessionId || randomUUID();

      if (activeIsbnUploads.has(uploadSessionId)) {
        return res.status(409).json({
          success: false,
          error: 'Upload session already exists. Start with a new uploadSessionId.'
        });
      }

      client = await pool.connect();
      await client.query('BEGIN');
      await ensureIsbnMetadataTable(client);
      await client.query(`TRUNCATE TABLE ${TABLES.ISBNTABLE}`);

      session = {
        client,
        uploadedBy,
        totalChunks: normalizedTotalChunks,
        lastChunkIndex: -1,
        totalRecordsProcessed: 0,
        lastActivityAt: Date.now()
      };

      activeIsbnUploads.set(uploadSessionId, session);
    } else {
      if (!uploadSessionId) {
        return res.status(400).json({
          success: false,
          error: 'uploadSessionId is required for non-first chunks.'
        });
      }

      session = activeIsbnUploads.get(uploadSessionId);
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
      const isbns = batch.map((row) => row.bib_marc_isbn);
      const barcodes = batch.map((row) => row.item_barcode);
      const flexIds = batch.map((row) => row.catalog_flex_id);

      await client.query(
        `
          INSERT INTO ${TABLES.ISBNTABLE} (bib_marc_isbn, item_barcode, catalog_flex_id)
          SELECT * FROM UNNEST ($1::text[], $2::text[], $3::text[])
        `,
        [isbns, barcodes, flexIds]
      );

      insertedCount += batch.length;
    }

    session.lastChunkIndex = normalizedChunkIndex;
    session.totalRecordsProcessed += insertedCount;
    session.lastActivityAt = Date.now();

    if (isLastChunk) {
      await client.query(
        `
          INSERT INTO ${ISBN_METADATA_TABLE} (dataset_key, last_updated, uploaded_by, record_count, updated_at)
          VALUES ($1, NOW(), $2, $3, NOW())
          ON CONFLICT (dataset_key)
          DO UPDATE SET
            last_updated = EXCLUDED.last_updated,
            uploaded_by = EXCLUDED.uploaded_by,
            record_count = EXCLUDED.record_count,
            updated_at = EXCLUDED.updated_at
        `,
        [ISBN_METADATA_KEY, session.uploadedBy, session.totalRecordsProcessed]
      );

      await client.query('COMMIT');
      clearIsbnLookupCache();
      cache.del('isbn:metadata');
      await clearIsbnUploadSession(uploadSessionId, false);

      return res.json({
        success: true,
        uploadSessionId,
        chunkIndex: normalizedChunkIndex,
        totalChunks: normalizedTotalChunks,
        recordsInserted: insertedCount,
        totalRecordsProcessed: session.totalRecordsProcessed,
        isComplete: true,
        message: 'ISBN data updated successfully.',
        metadata: {
          datasetKey: ISBN_METADATA_KEY,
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
      await clearIsbnUploadSession(uploadSessionId, true);
    } else if (client) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('ISBN upload rollback error:', rollbackError);
      }
      client.release();
    }

    console.error('CSV upload error details:', err);
    return res.status(500).json({
      success: false,
      error: 'An error occurred during ISBN upload.',
      details: err.message
    });
  }
});

  return router;
};