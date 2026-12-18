const express = require('express');
const crypto = require('crypto');
const { Readable, pipeline } = require('stream');
const archiver = require('archiver');
const {
  DEFAULT_BATCH_SIZE,
  streamCsvFromQuery,
  fetchCursorBatches,
  formatIsoDateAsDmy
} = require('../lib/stream-csv-export');

// --- CSV formatting for "Download entire table" -----------------------------
// Mirrors the formatting the browser used when it built this file itself.

const LIBRARY_FULL_CSV_COLUMNS = [
  'item_library_code', 'item_barcode', 'item_call_number', 'item_collection', 'item_type', 'item_status',
  'catalog_author', 'catalog_title', 'item_category1', 'item_category2', 'item_category3', 'item_category4', 'item_category5',
  'item_created_date', 'item_last_activity_date', 'item_legacy_total_charges', 'item_price', 'time_frame', 'average_annual_turnover'
];

// snake_case to Title_Case, keeping "ISBN" upper case (same as the browser's capitalizeHeader).
function capitalizeHeader(header) {
  return header
    .split('_')
    .map((word) => (word.toLowerCase() === 'isbn'
      ? word.toUpperCase()
      : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()))
    .join('_');
}

function escapeLibraryCsvValue(value) {
  if (value === null || value === undefined) return 'N/A';
  const escaped = String(value).trim().replace(/"/g, '""');
  return /[,"\n]/.test(escaped) ? `"${escaped}"` : escaped;
}

function formatLibraryFullCsvRow(book) {
  const formatDate = (isoDate) => (isoDate ? formatIsoDateAsDmy(isoDate) : 'N/A');
  const formatCost = (cost) => (!cost || cost === 0 ? '0.00' : parseFloat(cost).toFixed(2));
  const formatTimeFrame = (days) => {
    if (!days && days !== 0) return 'N/A';
    if (days === 0) return '0';
    return days.toString();
  };
  const formatTurnover = (turnover) => (!turnover || turnover === 0 ? '0' : parseFloat(turnover).toFixed(1));

  return [
    escapeLibraryCsvValue(book.item_library_code),
    escapeLibraryCsvValue(book.item_barcode ? book.item_barcode : 'N/A'),
    escapeLibraryCsvValue(book.item_call_number),
    escapeLibraryCsvValue(book.item_collection),
    escapeLibraryCsvValue(book.item_type),
    escapeLibraryCsvValue(book.item_status),
    escapeLibraryCsvValue(book.catalog_author),
    escapeLibraryCsvValue(book.catalog_title),
    escapeLibraryCsvValue(book.item_category1),
    escapeLibraryCsvValue(book.item_category2),
    escapeLibraryCsvValue(book.item_category3),
    escapeLibraryCsvValue(book.item_category4),
    escapeLibraryCsvValue(book.item_category5),
    formatDate(book.item_created_date),
    formatDate(book.item_last_activity_date),
    String(book.item_legacy_total_charges || '0'),
    formatCost(book.item_price),
    formatTimeFrame(book.time_frame),
    formatTurnover(book.average_annual_turnover)
  ];
}

// --- CSV formatting for "Extract information" -------------------------------
// Mirrors the browser's createCsvDownloadBlob / canonicalLibraryCsvHeader.

const EXTRACT_CSV_HEADERS = {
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

function escapeExtractCsvValue(value) {
  const raw = value === null || value === undefined ? '' : String(value).trim();
  const escaped = raw.replace(/"/g, '""');
  return /[",\n]/.test(escaped) ? `"${escaped}"` : escaped;
}

function formatExtractCsvValue(column, value) {
  if (column.includes('date') && value !== null && value !== undefined && value !== '') {
    return escapeExtractCsvValue(formatIsoDateAsDmy(value));
  }
  return escapeExtractCsvValue(value);
}

// Builds a SELECT list that returns DATE columns as 'YYYY-MM-DD' text, so they
// are formatted from the stored calendar date with no timezone conversion.
function selectListFor(columns, dateColumns = []) {
  return columns
    .map((column) => (dateColumns.includes(column) ? `${column}::text AS ${column}` : column))
    .join(', ');
}

// Builds a unique random digit string of the same length for each barcode
function buildRandomBarcodeMap(barcodes) {
  const used = new Set(barcodes);
  const map = new Map();
  for (const original of barcodes) {
    const length = Math.max(original.length, 1);
    let candidate;
    do {
      candidate = Array.from({ length }, (_, i) => crypto.randomInt(i === 0 ? 1 : 0, 10)).join('');
    } while (used.has(candidate));
    used.add(candidate);
    map.set(original, candidate);
  }
  return map;
}
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  // Create caching middleware
  const cacheMiddleware = (duration) => {
    return (req, res, next) => {
      const cacheKey = `libraryData:${req.originalUrl}`;
      const cachedData = cache.get(cacheKey);
      
      if (cachedData) {
        console.log(`Cache hit for ${cacheKey}`);
        return res.json(cachedData);
      }
      
      const originalJson = res.json;
      res.json = function(data) {
        cache.set(cacheKey, data, duration);
        console.log(`Cached data for ${cacheKey} with TTL: ${duration}s`);
        return originalJson.call(this, data);
      };
      
      next();
    };
  };

  /**
   * GET /count
   * Returns the total count of library records
   * Optionally filter by libraries and collections
   */
  router.get('/count', cacheMiddleware(1800), async (req, res) => {
    try {
      const libraries = req.query.libraries ? req.query.libraries.split(',') : null;
      const collections = req.query.collections ? req.query.collections.split(',') : null;
      
      // Build WHERE clause
      let whereConditions = [];
      const queryParams = [];
      let paramCounter = 1;
      
      // Add library filter if specified
      if (libraries && libraries.length > 0) {
        const libraryPlaceholders = libraries.map(() => `$${paramCounter++}`).join(', ');
        whereConditions.push(`item_library_code IN (${libraryPlaceholders})`);
        queryParams.push(...libraries);
      }
      
      // Add collection filter if specified
      if (collections && collections.length > 0) {
        const collectionPlaceholders = collections.map(() => `$${paramCounter++}`).join(', ');
        whereConditions.push(`item_collection IN (${collectionPlaceholders})`);
        queryParams.push(...collections);
      }
      
      // Add never-borrowed exclusion filter if specified
      if (req.query.excludeNeverBorrowed === 'true') {
        whereConditions.push(`item_legacy_total_charges > 0`);
      }
      
      const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';
      
      // Query to count filtered records and get most recent activity date
      const result = await pool.query(`
        SELECT 
          COUNT(*) as count,
          MAX(item_last_activity_date) as last_activity,
          MIN(CASE WHEN item_last_activity_date >= '1901-01-01' THEN item_last_activity_date END) as earliest_activity
        FROM ${TABLES.SEARCHTABLE}
        ${whereClause}
      `, queryParams);
      
      // Return the count and last activity date
      res.json({ 
        count: parseInt(result.rows[0].count),
        lastActivity: result.rows[0].last_activity || null,
        earliestActivity: result.rows[0].earliest_activity || null
      });
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred while counting library records.',
        details: err.message
      });
    }
  });

  function parseDate(dateStr) {
    if (!dateStr || dateStr === '') return null;

    const trimmed = String(dateStr).trim();
    if (!trimmed) return null;

    // ISO dates and ISO datetimes, e.g. 2026-02-23 or 2026-02-23T00:00:00.000Z
    const isoRegex = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].+)?$/i;
    if (isoRegex.test(trimmed)) {
      const date = new Date(trimmed);
      if (!isNaN(date.getTime())) {
        return date;
      }
    }

    // Legacy day-first format: 24/06/2024
    const ddmmyyyyRegex = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
    if (ddmmyyyyRegex.test(trimmed)) {
      const [_, day, month, year] = ddmmyyyyRegex.exec(trimmed);
      const dayNum = parseInt(day, 10);
      const monthNum = parseInt(month, 10);
      const yearNum = parseInt(year, 10);

      if (dayNum >= 1 && dayNum <= 31 &&
          monthNum >= 1 && monthNum <= 12 &&
          yearNum >= 1900 && yearNum <= 2100) {
        const date = new Date(yearNum, monthNum - 1, dayNum);
        if (date.getFullYear() === yearNum &&
            date.getMonth() === (monthNum - 1) &&
            date.getDate() === dayNum) {
          return date;
        }
      }
    }

    console.warn(`Failed to parse date: ${dateStr}`);
    return null;
  }
  
 /**
 * POST /upload-csv
 * Uploads library data from CSV file and replaces existing data
 * Optimized for PostgreSQL
 */
router.post('/upload-csv', async (req, res) => {
  try {
    const { records, isFirstChunk = true, isLastChunk = true, chunkIndex = 0, totalChunks = 1 } = req.body;
    
    if (!Array.isArray(records) || records.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No valid records provided'
      });
    }
    
    console.log(`Processing library chunk ${chunkIndex + 1}/${totalChunks} with ${records.length} records...`);
    
    // Use static variable to track client across requests for chunked uploads
    if (!router.uploadClient) {
      router.uploadClient = null;
    }
    
    try {
      // For first chunk or if we don't have an active client
      if (isFirstChunk || !router.uploadClient) {
        // Get a client from pool
        router.uploadClient = await pool.connect();
        
        // Begin transaction
        await router.uploadClient.query('BEGIN');
        
        // Clear existing table only on first chunk
        if (isFirstChunk) {
          console.log("Clearing existing library data...");
          await router.uploadClient.query(`TRUNCATE TABLE ${TABLES.SEARCHTABLE} CASCADE`);
          console.log("Table cleared, beginning data upload...");
        }
      }
      
      // Use larger batches for better PostgreSQL performance
      const batchSize = 200; // Increased from 25 to 200
      let insertedCount = 0;
      
      // Process records in batches
      for (let i = 0; i < records.length; i += batchSize) {
        const batchStartTime = Date.now();
        const batch = records.slice(i, i + batchSize);
        const batchNum = Math.floor(i / batchSize) + 1;
        
        console.log(`Processing batch ${batchNum}/${Math.ceil(records.length/batchSize)} (${batch.length} records)`);
        
        // Prepare arrays for UNNEST batch insertion
        const libraryCodes = [];
        const barcodes = [];
        const callNumbers = [];
        const collections = [];
        const types = [];
        const statuses = [];
        const titles = [];
        const authors = [];
        const categories1 = [];
        const categories2 = [];
        const categories3 = [];
        const categories4 = [];
        const categories5 = [];
        const createdDates = [];
        const lastActivityDates = [];
        const totalCharges = [];
        const costs = [];
        const timeFrame = [];
        const averageAnnualTurnover = [];
        
        // Process each record in batch
        batch.forEach(record => {
          // Format dates consistently
          const formatDateToSql = (dateStr) => {
            const date = parseDate(dateStr);
            if (!date) {
              console.warn(`Invalid date received: ${dateStr}`);
              return null;
            }
            return date.toISOString().split('T')[0]; // YYYY-MM-DD format
          };

          // Calculate time frame in days
    const calculateTimeFrame = (createdDateStr) => {
      try {
        const createdDate = parseDate(createdDateStr);
        if (!createdDate) return 0;
        const today = new Date();
        const timeDifference = today.getTime() - createdDate.getTime();
        const daysDifference = Math.floor(timeDifference / (1000 * 3600 * 24));
        return daysDifference >= 0 ? daysDifference : 0; // Ensure non-negative
      } catch (e) {
        return 0; // Default to 0 if calculation fails
      }
    };

    const calculateAverageAnnualTurnover = (totalCharges, timeFrameDays) => {
      try {
        if (!timeFrameDays || timeFrameDays === 0) {
          return 0.00; // Avoid division by zero
        }
        
        // Calculate charges per day, then multiply by 365 for annual rate
        const chargesPerDay = totalCharges / timeFrameDays;
        const annualTurnover = chargesPerDay * 365;
        
        // Round to 2 decimal places
        return Math.round(annualTurnover * 100) / 100;
      } catch (e) {
        return 0.00; // Default to 0 if calculation fails
      }
    };
          
          // Parse charges safely
          let charges = 0;
          try {
            charges = record.Item_Legacy_Total_Charges ? parseInt(record.Item_Legacy_Total_Charges) : 0;
            if (isNaN(charges)) charges = 0;
          } catch (e) {
            charges = 0;
          }

          // Parse cost safely
        let cost = 0.00;
        try {
          cost = record.Item_Price ? parseFloat(record.Item_Price) : 0.00;
          if (isNaN(cost)) cost = 0.00;
        } catch (e) {
          cost = 0.00;
        }

        const timeFrameDays = calculateTimeFrame(record.Item_Created_Date);
    const annualTurnover = calculateAverageAnnualTurnover(charges, timeFrameDays);
          
          // Add data to arrays
          libraryCodes.push(record.Item_Library_Code || 'UNKNOWN');
          barcodes.push(record.Item_Barcode || 'UNKNOWN');
          callNumbers.push(record.Item_Call_Number || 'UNKNOWN');
          collections.push(record.Item_Collection || 'UNKNOWN');
          types.push(record.Item_Type || 'UNKNOWN');
          statuses.push(record.Item_Status || 'UNKNOWN');
          titles.push(record.Catalog_Title || null);
          authors.push(record.Catalog_Author || null);
          categories1.push(record.Item_Category1 || 'UNKNOWN');
          categories2.push(record.Item_Category2 || 'UNKNOWN');
          categories3.push(record.Item_Category3 || 'UNKNOWN');
          categories4.push(record.Item_Category4 || 'UNKNOWN');
          categories5.push(record.Item_Category5 || 'UNKNOWN');
          createdDates.push(formatDateToSql(record.Item_Created_Date));
          lastActivityDates.push(formatDateToSql(record.Item_Last_Activity_Date));
          totalCharges.push(charges);
          costs.push(cost);
          timeFrame.push(timeFrameDays);
          averageAnnualTurnover.push(annualTurnover); 
        });
        
        // All columns needed for the INSERT statement (lowercase for PostgreSQL)
        const allColumns = [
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
          'item_price' ,
          'time_frame',
          'average_annual_turnover'
          
        ].join(', ');
        
        // Use UNNEST for efficient bulk insert
        const insertQuery = `
          INSERT INTO ${TABLES.SEARCHTABLE} (${allColumns})
          SELECT * FROM UNNEST (
            $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], 
            $6::text[], $7::text[], $8::text[], $9::text[], $10::text[], 
            $11::text[], $12::text[], $13::text[], $14::date[], $15::date[], $16::integer[], $17::decimal[], $18::integer[], $19::decimal[]
          )
        `;
        
        try {
          await router.uploadClient.query(insertQuery, [
            libraryCodes, barcodes, callNumbers, collections, types,
            statuses, titles, authors, categories1, categories2,
            categories3, categories4, categories5, createdDates, lastActivityDates, totalCharges, costs, timeFrame, averageAnnualTurnover
          ]);
          
          insertedCount += batch.length;
          const batchTime = Date.now() - batchStartTime;
          console.log(`Batch ${batchNum} completed in ${batchTime}ms. Total inserted: ${insertedCount}`);
        } catch (err) {
          console.error('Batch insert error:', err);
          throw err;
        }
      }
      
      // Only commit and clean up on the last chunk
      if (isLastChunk) {
        console.log("All chunks processed. Committing transaction...");
        await router.uploadClient.query('COMMIT');
        
        // Release the client
        router.uploadClient.release();
        router.uploadClient = null;
        
        // Clear cache
        console.log("Clearing cache...");
        cache.flushAll();
        
        // Return success for final chunk
        console.log(`Successfully inserted all library records`);
        return res.json({
          success: true,
          insertedCount,
          message: `Final chunk processed. All library records inserted successfully.`,
          isComplete: true
        });
      } else {
        // Return success for intermediate chunk
        console.log(`Successfully inserted ${insertedCount} records in chunk ${chunkIndex + 1}/${totalChunks}`);
        return res.json({
          success: true,
          insertedCount,
          message: `Chunk ${chunkIndex + 1}/${totalChunks} processed successfully.`,
          isComplete: false
        });
      }
    } catch (err) {
      // Rollback on error
      console.error("Error during library data upload. Rolling back transaction...");
      if (router.uploadClient) {
        await router.uploadClient.query('ROLLBACK');
        router.uploadClient.release();
        router.uploadClient = null;
      }
      throw err;
    }
  } catch (err) {
    console.error('Library CSV upload error details:', err);
    res.status(500).json({
      success: false,
      error: 'An error occurred during library CSV upload.',
      details: err.message
    });
  }
});
  
  // Builds the item filter shared by the full-table export and the extract.
  function buildLibraryItemFilter({ libraries = [], collections = [], excludeNeverBorrowed = false }) {
    const whereConditions = [];
    const queryParams = [];
    let paramCounter = 1;

    if (libraries.length > 0) {
      const libraryPlaceholders = libraries.map(() => `$${paramCounter++}`).join(', ');
      whereConditions.push(`item_library_code IN (${libraryPlaceholders})`);
      queryParams.push(...libraries);
    }

    if (collections.length > 0) {
      const collectionPlaceholders = collections.map(() => `$${paramCounter++}`).join(', ');
      whereConditions.push(`item_collection IN (${collectionPlaceholders})`);
      queryParams.push(...collections);
    }

    if (excludeNeverBorrowed) {
      whereConditions.push(`item_legacy_total_charges > 0`);
    }

    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';
    return { whereClause, queryParams };
  }

  /**
   * POST /extract-related-data
   * Streams a ZIP of five CSVs for the filtered library items: the items, and
   * their ISBN, subject and transaction rows, all with randomised barcodes,
   * plus the original-to-random barcode mapping. Each CSV is read through a
   * database cursor and compressed as it goes, so memory stays flat however
   * many rows are involved.
   */
  router.post('/extract-related-data', async (req, res) => {
    const libraries = Array.isArray(req.body && req.body.libraries) ? req.body.libraries : [];
    const collections = Array.isArray(req.body && req.body.collections) ? req.body.collections : [];
    const excludeNeverBorrowed = req.body && req.body.excludeNeverBorrowed === true;
    const { whereClause, queryParams } = buildLibraryItemFilter({ libraries, collections, excludeNeverBorrowed });

    let client;
    let clientBroken = false;
    let aborted = false;
    const sources = [];

    try {
      client = await pool.connect();
      // One snapshot for every query, so all five files describe the same data.
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');

      const barcodeResult = await client.query(
        `SELECT item_barcode FROM ${TABLES.SEARCHTABLE} ${whereClause}`,
        queryParams
      );
      const recordCount = barcodeResult.rowCount;
      const uniqueBarcodes = [...new Set(barcodeResult.rows
        .map((row) => String(row.item_barcode || '').trim())
        .filter(Boolean))];

      if (uniqueBarcodes.length === 0) {
        await client.query('COMMIT');
        return res.json({ success: true, recordCount: 0 });
      }

      const barcodeMap = buildRandomBarcodeMap(uniqueBarcodes);
      const randomiseBarcode = (value) => {
        const key = String(value || '').trim();
        return barcodeMap.has(key) ? barcodeMap.get(key) : value;
      };

      const bookDataColumns = [
        'item_library_code', 'item_barcode', 'item_call_number', 'item_collection', 'item_type', 'item_status',
        'catalog_title', 'catalog_author', 'item_category1', 'item_category2', 'item_category3', 'item_category4',
        'item_category5', 'item_created_date', 'item_last_activity_date', 'item_legacy_total_charges', 'item_price',
        'time_frame', 'average_annual_turnover', 'bisac', 'geography', 'library_quantity'
      ];
      const transactionColumns = ['item_barcode', 'trans_stat_desc', 'trans_stat_date', 'trans_stat_station_library'];

      // Single array parameter avoids Postgres' 65,535 bind-parameter limit.
      const files = [
        {
          name: 'library_bookdatadev_filtered.csv',
          columns: bookDataColumns,
          text: `SELECT ${selectListFor(bookDataColumns, ['item_created_date', 'item_last_activity_date'])}
                 FROM ${TABLES.SEARCHTABLE}
                 ${whereClause}
                 ORDER BY ${TABLES.SEARCHTABLE}.item_last_activity_date DESC NULLS LAST`,
          params: queryParams
        },
        {
          name: 'library_isbndata_filtered.csv',
          columns: ['item_barcode', 'bib_marc_isbn', 'catalog_flex_id'],
          text: `SELECT item_barcode, bib_marc_isbn, catalog_flex_id
                 FROM ${TABLES.ISBNTABLE}
                 WHERE item_barcode = ANY($1::text[])`,
          params: [uniqueBarcodes]
        },
        {
          name: 'library_subjects_filtered.csv',
          columns: ['item_barcode', 'subject'],
          text: `SELECT item_barcode, subject
                 FROM barcodesearch
                 WHERE item_barcode = ANY($1::text[])`,
          params: [uniqueBarcodes]
        },
        {
          name: 'library_transactions_filtered.csv',
          columns: transactionColumns,
          text: `SELECT ${selectListFor(transactionColumns, ['trans_stat_date'])}
                 FROM transaction_history
                 WHERE item_barcode = ANY($1::text[])`,
          params: [uniqueBarcodes]
        }
      ];

      const headerRowFor = (columns) => columns.map((column) => escapeExtractCsvValue(
        EXTRACT_CSV_HEADERS[column] || capitalizeHeader(column)
      )).join(',');

      const formatRow = (columns, row) => columns.map((column) => formatExtractCsvValue(
        column,
        column === 'item_barcode' ? randomiseBarcode(row[column]) : row[column]
      )).join(',');

      async function* tableCsv(file, index) {
        let wroteHeader = false;
        const batches = fetchCursorBatches(client, {
          text: file.text,
          params: file.params,
          cursorName: `extract_cursor_${index}`
        });

        for await (const rows of batches) {
          if (aborted) return;
          if (!wroteHeader) {
            wroteHeader = true;
            yield headerRowFor(file.columns) + '\n';
          }
          yield rows.map((row) => formatRow(file.columns, row)).join('\n') + '\n';
        }

        if (!wroteHeader) {
          // Same as the old browser output for an empty table: raw column names.
          yield file.columns.join(',') + '\n';
        }
      }

      function* barcodeMappingCsv() {
        yield headerRowFor(['original_barcode', 'random_barcode']) + '\n';
        const entries = [...barcodeMap];
        for (let start = 0; start < entries.length; start += DEFAULT_BATCH_SIZE) {
          if (aborted) return;
          yield entries.slice(start, start + DEFAULT_BATCH_SIZE)
            .map(([original, random]) => `${escapeExtractCsvValue(original)},${escapeExtractCsvValue(random)}`)
            .join('\n') + '\n';
        }
      }

      const timestamp = new Date().toISOString().slice(0, 10);
      res.status(200);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="library_extract_${timestamp}.zip"`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Record-Count', String(recordCount));

      const archive = archiver('zip', { zlib: { level: 6 } });
      archive.on('warning', (warning) => console.warn('[libraryData/extract] Archive warning:', warning));

      // Each source reads one batch ahead and then waits while archiver compresses
      // the entries in order; the shared client runs their queries one at a time.
      files.forEach((file, index) => {
        const source = Readable.from(tableCsv(file, index), { objectMode: false });
        sources.push(source);
        archive.append(source, { name: file.name });
      });
      const mappingSource = Readable.from(barcodeMappingCsv(), { objectMode: false });
      sources.push(mappingSource);
      archive.append(mappingSource, { name: 'library_barcode_mapping.csv' });

      // Any source error is re-emitted on the archive, which fails the pipeline below.
      sources.forEach((source) => source.on('error', (error) => archive.emit('error', error)));

      const finished = new Promise((resolve, reject) => {
        pipeline(archive, res, (error) => (error ? reject(error) : resolve()));
      });
      // Failures surface through the pipeline; this only stops an unhandled rejection.
      archive.finalize().catch(() => {});
      await finished;

      await client.query('COMMIT');
      console.log(`[libraryData/extract] Streamed extract for ${recordCount} items (${archive.pointer()} bytes).`);
    } catch (error) {
      aborted = true;
      if (error && error.code === 'ERR_STREAM_PREMATURE_CLOSE') {
        console.warn('[libraryData/extract] Client disconnected; extract abandoned.');
      } else {
        console.error('Error extracting related library data:', error);
      }

      // Stop every source and wait for any query in flight to settle before
      // the connection goes back to the pool.
      sources.forEach((source) => source.destroy());
      await Promise.all(sources.map((source) => (source.closed
        ? null
        : new Promise((resolve) => source.once('close', resolve)))));

      clientBroken = true;
      if (client) {
        try {
          await client.query('ROLLBACK');
          clientBroken = false;
        } catch (rollbackError) {
          console.error('[libraryData/extract] Rollback failed:', rollbackError);
        }
      }

      if (!res.headersSent) {
        res.status(500).json({
          error: 'An error occurred while extracting related library data.',
          details: error.message
        });
      } else if (!res.destroyed) {
        res.destroy();
      }
    } finally {
      if (client) {
        client.release(clientBroken);
      }
    }
  });

  /**
   * GET /export-csv
   * Streams every library item matching the current filters as the
   * "Download entire table" CSV. Takes the same query parameters as /top-turnover.
   */
  router.get('/export-csv', async (req, res) => {
    const sortBy = req.query.sortBy || 'item_last_activity_date';
    const sortOrder = String(req.query.sortOrder || 'DESC').toUpperCase();
    const validSortFields = [
      'item_created_date',
      'item_last_activity_date',
      'item_legacy_total_charges',
      'item_price',
      'time_frame',
      'average_annual_turnover'
    ];

    if (!validSortFields.includes(sortBy)) {
      return res.status(400).json({ error: 'Invalid sortBy parameter', validOptions: validSortFields, provided: sortBy });
    }
    if (!['ASC', 'DESC'].includes(sortOrder)) {
      return res.status(400).json({ error: 'Invalid sortOrder parameter', validOptions: ['ASC', 'DESC'], provided: sortOrder });
    }

    const { whereClause, queryParams } = buildLibraryItemFilter({
      libraries: req.query.libraries ? req.query.libraries.split(',') : [],
      collections: req.query.collections ? req.query.collections.split(',') : [],
      excludeNeverBorrowed: req.query.excludeNeverBorrowed === 'true'
    });

    await streamCsvFromQuery({
      pool,
      res,
      text: `
        SELECT ${selectListFor(LIBRARY_FULL_CSV_COLUMNS, ['item_created_date', 'item_last_activity_date'])}
        FROM ${TABLES.SEARCHTABLE}
        ${whereClause}
        ORDER BY ${TABLES.SEARCHTABLE}.${sortBy} ${sortOrder} NULLS LAST
      `,
      params: queryParams,
      headers: LIBRARY_FULL_CSV_COLUMNS.map(capitalizeHeader),
      toRow: formatLibraryFullCsvRow,
      filename: `library_data_full_${new Date().toISOString().slice(0, 10)}.csv`,
      logLabel: 'libraryData/export-csv',
      onEmpty: (response) => response.status(404).json({ error: 'No data available to download' })
    });
  });

  /**
   * GET /top-turnover
   * Returns library records sorted by most recent activity (default) or annual turnover
   * Filters out items with less than 365 days of data for more accurate results
   * Optionally filter by libraries using ?libraries=LIB1,LIB2,LIB3
   * Optionally filter by collections using ?collections=COL1,COL2,COL3
  * Optionally sort by different criteria using ?sortBy=FIELD&sortOrder=ASC|DESC
   */
  router.get('/top-turnover', cacheMiddleware(900), async (req, res) => {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit) : null; // null = no limit (fetch all)
      const libraries = req.query.libraries ? req.query.libraries.split(',') : null;
      const collections = req.query.collections ? req.query.collections.split(',') : null;
      const sortBy = req.query.sortBy || 'item_last_activity_date';
      const sortOrder = (req.query.sortOrder || 'DESC').toUpperCase();
      
      // Validate sortBy parameter
      const validSortFields = {
        item_created_date: 'item_created_date',
        item_last_activity_date: 'item_last_activity_date',
        item_legacy_total_charges: 'item_legacy_total_charges',
        item_price: 'item_price',
        time_frame: 'time_frame',
        average_annual_turnover: 'average_annual_turnover'
      };
      if (!validSortFields[sortBy]) {
        return res.status(400).json({
          error: 'Invalid sortBy parameter',
          validOptions: Object.keys(validSortFields),
          provided: sortBy
        });
      }
      
      // Validate sortOrder parameter
      const validSortOrders = ['ASC', 'DESC'];
      if (!validSortOrders.includes(sortOrder)) {
        return res.status(400).json({
          error: 'Invalid sortOrder parameter',
          validOptions: validSortOrders,
          provided: sortOrder
        });
      }
      
      // Build the WHERE clause
      let whereConditions = [];
      const queryParams = [];
      let paramCounter = 1;
      
      // Add library filter if specified
      if (libraries && libraries.length > 0) {
        const libraryPlaceholders = libraries.map(() => `$${paramCounter++}`).join(', ');
        whereConditions.push(`item_library_code IN (${libraryPlaceholders})`);
        queryParams.push(...libraries);
      }
      
      // Add collection filter if specified
      if (collections && collections.length > 0) {
        const collectionPlaceholders = collections.map(() => `$${paramCounter++}`).join(', ');
        whereConditions.push(`item_collection IN (${collectionPlaceholders})`);
        queryParams.push(...collections);
      }
      
      // Add never-borrowed exclusion filter if specified
      if (req.query.excludeNeverBorrowed === 'true') {
        whereConditions.push(`item_legacy_total_charges > 0`);
      }
      
      // Build and execute query
      const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';
      const orderBy = `${validSortFields[sortBy]} ${sortOrder} NULLS LAST`;
      
      // Build query with optional LIMIT
      let query = `
        SELECT * FROM ${TABLES.SEARCHTABLE} 
        ${whereClause}
        ORDER BY ${orderBy}
      `;
      
      // Only add LIMIT if specified (allow fetching all records for full downloads)
      if (limit) {
        queryParams.push(limit);
        query += ` LIMIT $${paramCounter}`;
      }
      
      const result = await pool.query(query, queryParams);
      
      res.json(result.rows);
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred while fetching library records.',
        details: err.message
      });
    }
  });

  /**
   * GET /libraries
   * Returns a list of all unique libraries
   * Optionally filter by author using ?author=AUTHORNAME
   */
  router.get('/libraries', cacheMiddleware(3600), async (req, res) => {
    try {
      const author = req.query.author;
      let query = `
        SELECT DISTINCT item_library_code 
        FROM ${TABLES.SEARCHTABLE} 
        WHERE item_library_code IS NOT NULL 
        AND item_library_code != '' 
        AND item_library_code != 'UNKNOWN'
      `;
      let queryParams = [];

      if (author) {
        query += ` AND catalog_author = $1`;
        queryParams.push(author);
      }

      query += ` ORDER BY item_library_code ASC`;
      
      const result = await pool.query(query, queryParams);
      
      res.json(result.rows.map(row => row.item_library_code));
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred while fetching libraries.',
        details: err.message
      });
    }
  });

  /**
   * GET /collections
   * Returns a list of all unique collections
   * Optionally filter by author using ?author=AUTHORNAME
   */
  router.get('/collections', cacheMiddleware(3600), async (req, res) => {
    try {
      const author = req.query.author;
      let query = `
        SELECT DISTINCT item_collection 
        FROM ${TABLES.SEARCHTABLE} 
        WHERE item_collection IS NOT NULL 
        AND item_collection != '' 
        AND item_collection != 'UNKNOWN'
      `;
      let queryParams = [];

      if (author) {
        query += ` AND catalog_author = $1`;
        queryParams.push(author);
      }

      query += ` ORDER BY item_collection ASC`;
      
      const result = await pool.query(query, queryParams);
      
      res.json(result.rows.map(row => row.item_collection));
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred while fetching collections.',
        details: err.message
      });
    }
  });

  /**
   * GET /top-authors
   * Returns the top authors by total checkouts (total_charges)
   * Supports limit=all to return all authors matching the current filters
   * Only includes items with at least 365 days of data for accurate annual calculations
   * Optionally filter by libraries using ?libraries=LIB1,LIB2,LIB3
   * Optionally filter by collections using ?collections=COL1,COL2,COL3
   * Optionally sort by different criteria using ?sortBy=FIELD&sortOrder=ASC|DESC
   */
  router.get('/top-authors', cacheMiddleware(900), async (req, res) => {
    try {
      const limit = req.query.limit === 'all' ? null : parseInt(req.query.limit) || 50;
      const libraries = req.query.libraries ? req.query.libraries.split(',') : null;
      const collections = req.query.collections ? req.query.collections.split(',') : null;
      const ignoreNewerTitles = req.query.ignoreNewerTitles === 'true';
      const onlyItemsAddedWithinWindow = req.query.onlyItemsAddedWithinWindow === 'true';
      const checkoutYearsParam = req.query.checkoutYears === undefined
        ? '1'
        : String(req.query.checkoutYears);
      const checkoutYears = Number(checkoutYearsParam);
      if (!/^[1-9]\d*$/.test(checkoutYearsParam) || !Number.isSafeInteger(checkoutYears) ||
          checkoutYears > 2147483647) {
        return res.status(400).json({
          error: 'checkoutYears must be a positive whole number.'
        });
      }
      const stageThreeCheckoutYearsParam = req.query.stageThreeCheckoutYears === undefined
        ? '1'
        : String(req.query.stageThreeCheckoutYears);
      const stageThreeCheckoutYears = Number(stageThreeCheckoutYearsParam);
      if (!/^[1-9]\d*$/.test(stageThreeCheckoutYearsParam) ||
          !Number.isSafeInteger(stageThreeCheckoutYears) || stageThreeCheckoutYears > 2147483647) {
        return res.status(400).json({
          error: 'stageThreeCheckoutYears must be a positive whole number.'
        });
      }
      const sortBy = req.query.sortBy || 'total_charges';
      const sortOrder = req.query.sortOrder || 'DESC';
      
      // Validate sortBy parameter
      const validSortFields = {
        'total_books': 'author_stats.total_books',
        'total_charges': 'author_stats.total_charges',
        'window_checkouts': 'COALESCE(author_checkout_counts.window_checkouts, 0)',
        'available_for_loan': 'author_stats.available_for_loan',
        'total_annual_turnover': 'author_stats.total_annual_turnover',
        'avg_annual_turnover': 'author_stats.avg_annual_turnover',
        'avg_price': 'author_stats.avg_price',
        'percentage_available': 'author_stats.percentage_available'
      };
      
      if (!validSortFields[sortBy]) {
        return res.status(400).json({
          error: 'Invalid sortBy parameter',
          validOptions: Object.keys(validSortFields),
          provided: sortBy
        });
      }
      
      // Validate sortOrder parameter
      const validSortOrders = ['ASC', 'DESC'];
      if (!validSortOrders.includes(sortOrder.toUpperCase())) {
        return res.status(400).json({
          error: 'Invalid sortOrder parameter',
          validOptions: validSortOrders,
          provided: sortOrder
        });
      }
      
      // Build base WHERE clause for reuse
      let whereClause = `WHERE catalog_author IS NOT NULL AND catalog_author != ''`;
      let queryParams = [];
      let paramIndex = 1;
      
      // Add libraries filter if specified (multiple values with IN clause)
      if (libraries && libraries.length > 0) {
        const libraryPlaceholders = libraries.map((_, index) => `$${paramIndex + index}`).join(', ');
        whereClause += ` AND item_library_code IN (${libraryPlaceholders})`;
        queryParams.push(...libraries);
        paramIndex += libraries.length;
      }
      
      // Add collections filter if specified (multiple values with IN clause)
      if (collections && collections.length > 0) {
        const collectionPlaceholders = collections.map((_, index) => `$${paramIndex + index}`).join(', ');
        whereClause += ` AND item_collection IN (${collectionPlaceholders})`;
        queryParams.push(...collections);
        paramIndex += collections.length;
      }

      if (ignoreNewerTitles) {
        whereClause += ` AND (item_created_date IS NULL OR item_created_date <= CURRENT_DATE - INTERVAL '1 year')`;
      }

      if (onlyItemsAddedWithinWindow) {
        whereClause += ` AND item_created_date >= CASE
          WHEN $${paramIndex}::numeric > 10000 THEN '-infinity'::date
          ELSE CURRENT_DATE - ($${paramIndex}::integer * INTERVAL '1 year')
        END
          AND item_created_date < CURRENT_DATE + INTERVAL '1 day'`;
      }

      // Get date range and total author count
      const dateRangeResult = await pool.query(`
        SELECT 
          MIN(item_created_date) as earliest_date,
          MAX(item_last_activity_date) as latest_date,
          COUNT(DISTINCT catalog_author) as total_authors
        FROM ${TABLES.SEARCHTABLE}
        ${whereClause}
      `, onlyItemsAddedWithinWindow ? [...queryParams, checkoutYears] : queryParams);

      const { earliest_date, latest_date, total_authors } = dateRangeResult.rows[0];
      
      const checkoutYearsPlaceholder = `$${paramIndex}`;
      const stageThreeCheckoutYearsPlaceholder = `$${paramIndex + 1}`;
      const limitPlaceholder = `$${paramIndex + 2}`;
      const resultParams = [
        ...queryParams,
        checkoutYears,
        stageThreeCheckoutYears,
        limit === null ? total_authors || 0 : limit
      ];

      // Aggregate transaction events separately so each checkout is counted once per barcode.
      let query = `
        WITH filtered_items AS (
          SELECT catalog_author, item_barcode
          FROM ${TABLES.SEARCHTABLE}
          ${whereClause}
        ),
        author_barcodes AS (
          SELECT DISTINCT catalog_author, item_barcode
          FROM filtered_items
          WHERE item_barcode IS NOT NULL
        ),
        author_checkout_counts AS (
          SELECT
            ab.catalog_author,
            COUNT(*) FILTER (WHERE th.trans_stat_date >= CASE
              WHEN ${checkoutYearsPlaceholder}::numeric > 10000 THEN '-infinity'::date
              ELSE CURRENT_DATE - (${checkoutYearsPlaceholder}::integer * INTERVAL '1 year')
            END) AS window_checkouts,
            COUNT(*) FILTER (
              WHERE th.trans_stat_date >= CURRENT_DATE - INTERVAL '1 year'
            ) AS last_year_checkouts,
            COUNT(*) FILTER (
              WHERE th.trans_stat_date >= CURRENT_DATE - INTERVAL '3 years'
            ) AS last_three_year_checkouts,
            COUNT(*) FILTER (WHERE th.trans_stat_date >= CASE
              WHEN ${stageThreeCheckoutYearsPlaceholder}::numeric > 10000 THEN '-infinity'::date
              ELSE CURRENT_DATE - (${stageThreeCheckoutYearsPlaceholder}::integer * INTERVAL '1 year')
            END) AS stage_three_window_checkouts
          FROM author_barcodes ab
          INNER JOIN transaction_history th ON th.item_barcode = ab.item_barcode
          WHERE th.trans_stat_desc != 'Discharge Item'
            AND th.trans_stat_date >= CASE
              WHEN ${checkoutYearsPlaceholder}::numeric > 10000 OR
                   ${stageThreeCheckoutYearsPlaceholder}::numeric > 10000 THEN '-infinity'::date
              ELSE CURRENT_DATE - (GREATEST(
                ${checkoutYearsPlaceholder}::integer,
                ${stageThreeCheckoutYearsPlaceholder}::integer,
                3
              ) * INTERVAL '1 year')
            END
            AND th.trans_stat_date < CURRENT_DATE + INTERVAL '1 day'
          GROUP BY ab.catalog_author
        ),
        author_stats AS (
          SELECT
            catalog_author,
            COUNT(*) AS total_books,
            SUM(average_annual_turnover) AS total_annual_turnover,
            AVG(average_annual_turnover) AS avg_annual_turnover,
            SUM(item_legacy_total_charges) AS total_charges,
            AVG(item_price) AS avg_price,
            SUM(CASE WHEN item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM') THEN 1 ELSE 0 END) AS available_for_loan,
            ROUND(
              (SUM(CASE WHEN item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM') THEN 1 ELSE 0 END)::decimal / COUNT(*)) * 100,
              1
            ) AS percentage_available
          FROM ${TABLES.SEARCHTABLE}
          ${whereClause}
          GROUP BY catalog_author
        )
        SELECT
          author_stats.*,
          COALESCE(author_checkout_counts.window_checkouts, 0) AS window_checkouts,
          COALESCE(author_checkout_counts.last_year_checkouts, 0) AS last_year_checkouts,
          COALESCE(author_checkout_counts.last_three_year_checkouts, 0) AS last_three_year_checkouts,
          COALESCE(author_checkout_counts.stage_three_window_checkouts, 0) AS stage_three_window_checkouts
        FROM author_stats
        LEFT JOIN author_checkout_counts ON author_checkout_counts.catalog_author = author_stats.catalog_author
        ORDER BY ${validSortFields[sortBy]} ${sortOrder.toUpperCase()} NULLS LAST
        LIMIT ${limitPlaceholder}
      `;
      
      const result = await pool.query(query, resultParams);
      
      res.json({
        authors: result.rows,
        sortBy: sortBy,
        sortOrder: sortOrder.toUpperCase(),
        libraries: libraries || ['all'],
        collections: collections || ['all'],
        checkout_years: checkoutYears,
        stage_three_checkout_years: stageThreeCheckoutYears,
        earliest_date: earliest_date,
        latest_date: latest_date,
        total_authors: total_authors
      });
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred while fetching top authors.',
        details: err.message
      });
    }
  });

  /**
   * GET /author-books/:authorName
   * Returns all books by a specific author
   * Optionally filter by libraries and collections using comma-separated query values.
   * The legacy ?library=LIBRARYCODE parameter remains supported.
   */
  router.get('/author-books/:authorName', cacheMiddleware(900), async (req, res) => {
    try {
      const authorName = decodeURIComponent(req.params.authorName);
      const library = req.query.library;
      const parseFilterValues = value => (Array.isArray(value) ? value : value ? [value] : [])
        .flatMap(filterValue => String(filterValue).split(','))
        .map(filterValue => filterValue.trim())
        .filter(filterValue => filterValue && filterValue.toLowerCase() !== 'all');
      const libraries = parseFilterValues(
        req.query.libraries === undefined ? library : req.query.libraries
      );
      const collections = parseFilterValues(req.query.collections);
      const ignoreNewerTitles = req.query.ignoreNewerTitles === 'true';
      const checkoutYearsParam = req.query.checkoutYears === undefined
        ? '1'
        : String(req.query.checkoutYears);
      const checkoutYears = Number(checkoutYearsParam);
      if (!/^[1-9]\d*$/.test(checkoutYearsParam) || !Number.isSafeInteger(checkoutYears)) {
        return res.status(400).json({
          error: 'checkoutYears must be a positive whole number.'
        });
      }
      
      // Restrict transaction aggregation to barcodes in the filtered author result set.
      let query = `
        WITH filtered_books AS (
          SELECT
            catalog_title,
            catalog_author,
            item_barcode,
            item_library_code,
            item_collection,
            item_status,
            item_price,
            item_created_date,
            item_last_activity_date,
            item_legacy_total_charges,
            time_frame,
            average_annual_turnover
          FROM ${TABLES.SEARCHTABLE}
          WHERE catalog_author = $1
      `;
      
      let queryParams = [authorName];
      
      // Add selected library and collection filters.
      if (libraries.length > 0) {
        const libraryPlaceholders = libraries.map((_, index) => `$${queryParams.length + index + 1}`).join(', ');
        query += ` AND item_library_code IN (${libraryPlaceholders})`;
        queryParams.push(...libraries);
      }
      if (collections.length > 0) {
        const collectionPlaceholders = collections.map((_, index) => `$${queryParams.length + index + 1}`).join(', ');
        query += ` AND item_collection IN (${collectionPlaceholders})`;
        queryParams.push(...collections);
      }
      if (ignoreNewerTitles) {
        query += ` AND (item_created_date IS NULL OR item_created_date <= CURRENT_DATE - INTERVAL '1 year')`;
      }

      const checkoutYearsPlaceholder = `$${queryParams.length + 1}`;
      queryParams.push(checkoutYears);
      query += `
        ),
        transaction_counts AS (
          SELECT th.item_barcode, COUNT(*) AS recent_checkout_count
          FROM transaction_history th
          INNER JOIN (
            SELECT DISTINCT item_barcode
            FROM filtered_books
            WHERE item_barcode IS NOT NULL
          ) filtered_barcodes ON filtered_barcodes.item_barcode = th.item_barcode
          WHERE th.trans_stat_desc != 'Discharge Item'
            AND CASE
              WHEN ${checkoutYearsPlaceholder}::numeric >
                EXTRACT(YEAR FROM CURRENT_DATE) - EXTRACT(YEAR FROM th.trans_stat_date)
                THEN TRUE
              ELSE th.trans_stat_date >= CURRENT_DATE - (${checkoutYearsPlaceholder}::integer * INTERVAL '1 year')
            END
            AND th.trans_stat_date < CURRENT_DATE + INTERVAL '1 day'
          GROUP BY th.item_barcode
        )
        SELECT
          fb.catalog_title,
          fb.catalog_author,
          fb.item_barcode,
          fb.item_library_code,
          fb.item_collection,
          fb.item_status,
          fb.item_price,
          fb.item_created_date,
          fb.item_last_activity_date,
          fb.item_legacy_total_charges,
          fb.time_frame,
          fb.average_annual_turnover,
          COALESCE(tc.recent_checkout_count, 0) AS recent_checkout_count
        FROM filtered_books fb
        LEFT JOIN transaction_counts tc ON tc.item_barcode = fb.item_barcode
        ORDER BY fb.average_annual_turnover DESC NULLS LAST
      `;
      
      const result = await pool.query(query, queryParams);
      
      res.json({
        author: authorName,
        library: library || 'all',
        libraries: libraries.length > 0 ? libraries : ['all'],
        collections: collections.length > 0 ? collections : ['all'],
        checkout_years: checkoutYears,
        books: result.rows
      });
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred while fetching author books.',
        details: err.message
      });
    }
  });
  /**
   * GET /top-titles
   * Returns the top 50 titles by total checkouts (total_charges)
   * Only includes items with at least 365 days of data for accurate annual calculations
   * Optionally filter by libraries using ?libraries=LIB1,LIB2,LIB3
   * Optionally filter by collections using ?collections=COL1,COL2,COL3
   * Optionally sort by different criteria using ?sortBy=FIELD&sortOrder=ASC|DESC
   */
  router.get('/top-titles', cacheMiddleware(900), async (req, res) => {
    try {
      const limit = parseInt(req.query.limit) || 50;
      const libraries = req.query.libraries ? req.query.libraries.split(',') : null;
      const collections = req.query.collections ? req.query.collections.split(',') : null;
      const sortBy = req.query.sortBy || 'total_charges';
      const sortOrder = req.query.sortOrder || 'DESC';
      
      // Validate sortBy parameter
      const validSortFields = {
        'total_copies': 'COUNT(*)',
        'total_charges': 'SUM(item_legacy_total_charges)',
        'available_for_loan': 'SUM(CASE WHEN item_status NOT IN (\'ON-LOAN\', \'MISSING\', \'LOST-ASSUM\') THEN 1 ELSE 0 END)',
        'total_annual_turnover': 'SUM(average_annual_turnover)',
        'avg_annual_turnover': 'AVG(average_annual_turnover)',
        'avg_price': 'AVG(item_price)',
        'percentage_available': 'ROUND((SUM(CASE WHEN item_status NOT IN (\'ON-LOAN\', \'MISSING\', \'LOST-ASSUM\') THEN 1 ELSE 0 END)::decimal / COUNT(*)) * 100, 1)'
      };
      
      if (!validSortFields[sortBy]) {
        return res.status(400).json({
          error: 'Invalid sortBy parameter',
          validOptions: Object.keys(validSortFields),
          provided: sortBy
        });
      }
      
      // Validate sortOrder parameter
      const validSortOrders = ['ASC', 'DESC'];
      if (!validSortOrders.includes(sortOrder.toUpperCase())) {
        return res.status(400).json({
          error: 'Invalid sortOrder parameter',
          validOptions: validSortOrders,
          provided: sortOrder
        });
      }
      
      // Build WHERE clause for filters
      let whereClause = `
        WHERE catalog_title IS NOT NULL AND catalog_title != ''
        AND catalog_author IS NOT NULL AND catalog_author != ''
      `;
      let queryParams = [];
      let paramIndex = 1;
      
      // Add libraries filter if specified (multiple values with IN clause)
      if (libraries && libraries.length > 0) {
        const libraryPlaceholders = libraries.map((_, index) => `$${paramIndex + index}`).join(', ');
        whereClause += ` AND item_library_code IN (${libraryPlaceholders})`;
        queryParams.push(...libraries);
        paramIndex += libraries.length;
      }
      
      // Add collections filter if specified (multiple values with IN clause)
      if (collections && collections.length > 0) {
        const collectionPlaceholders = collections.map((_, index) => `$${paramIndex + index}`).join(', ');
        whereClause += ` AND item_collection IN (${collectionPlaceholders})`;
        queryParams.push(...collections);
        paramIndex += collections.length;
      }
      
      // Get date range and total title+author entry count
      const dateRangeResult = await pool.query(`
        SELECT 
          MIN(item_created_date) as earliest_date,
          MAX(item_last_activity_date) as latest_date,
          COUNT(DISTINCT (catalog_title, catalog_author)) as total_titles
        FROM ${TABLES.SEARCHTABLE}
        ${whereClause}
      `, queryParams);

      const { earliest_date, latest_date, total_titles } = dateRangeResult.rows[0];
      
      // Build the base query - grouping by title and author
      let query = `
        SELECT 
          catalog_title,
          catalog_author,
          COUNT(*) as total_copies,
          SUM(average_annual_turnover) as total_annual_turnover,
          AVG(average_annual_turnover) as avg_annual_turnover,
          SUM(item_legacy_total_charges) as total_charges,
          AVG(item_price) as avg_price,
          SUM(CASE WHEN item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM') THEN 1 ELSE 0 END) as available_for_loan,
          ROUND(
            (SUM(CASE WHEN item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM') THEN 1 ELSE 0 END)::decimal / COUNT(*)) * 100, 
            1
          ) as percentage_available
        FROM ${TABLES.SEARCHTABLE} 
        ${whereClause}
        GROUP BY catalog_title, catalog_author
        ORDER BY ${validSortFields[sortBy]} ${sortOrder.toUpperCase()} NULLS LAST 
        LIMIT $${paramIndex}
      `;
      queryParams.push(limit);
      
      const result = await pool.query(query, queryParams);
      
      res.json({
        titles: result.rows,
        sortBy: sortBy,
        sortOrder: sortOrder.toUpperCase(),
        libraries: libraries || ['all'],
        collections: collections || ['all'],
        earliest_date: earliest_date,
        latest_date: latest_date,
        total_titles: total_titles
      });
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred while fetching top titles.',
        details: err.message
      });
    }
  });

  /**
   * GET /author-titles/:authorName
   * Returns titles written by an author, grouped by title with statistics
   * Shows copy count, checkout count, and library distribution for each title
   * Optionally filter by library using ?library=LIBRARYCODE
   */
  router.get('/author-titles/:authorName', cacheMiddleware(900), async (req, res) => {
    try {
      const authorName = decodeURIComponent(req.params.authorName);
      const library = req.query.library;

      let query = `
        SELECT 
          catalog_title,
          COUNT(*) as total_copies,
          SUM(item_legacy_total_charges) as total_charges,
          AVG(item_legacy_total_charges) as avg_charges_per_copy,
          SUM(CASE WHEN item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM') THEN 1 ELSE 0 END) as available_for_loan,
          ROUND(
            (SUM(CASE WHEN item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM') THEN 1 ELSE 0 END)::decimal / COUNT(*)) * 100, 
            1
          ) as percentage_available,
          SUM(average_annual_turnover) as total_annual_turnover,
          AVG(average_annual_turnover) as avg_annual_turnover
        FROM ${TABLES.SEARCHTABLE}
        WHERE catalog_author = $1
      `;

      let queryParams = [authorName];
      let paramIndex = 2;

      if (library && library !== 'all') {
        query += ` AND item_library_code = $${paramIndex}`;
        queryParams.push(library);
        paramIndex++;
      }

      query += ` GROUP BY catalog_title ORDER BY total_charges DESC NULLS LAST`;

      const result = await pool.query(query, queryParams);

      // For each title, get top libraries
      const titlesWithLibraries = await Promise.all(
        result.rows.map(async (title) => {
          const libQuery = `
            SELECT 
              item_library_code,
              COUNT(*) as copy_count,
              SUM(item_legacy_total_charges) as total_charges
            FROM ${TABLES.SEARCHTABLE}
            WHERE catalog_author = $1 AND catalog_title = $2
            GROUP BY item_library_code
            ORDER BY total_charges DESC NULLS LAST
            LIMIT 5
          `;
          const libResult = await pool.query(libQuery, [authorName, title.catalog_title]);
          return {
            ...title,
            top_libraries: libResult.rows
          };
        })
      );

      res.json({
        author: authorName,
        library: library || 'all',
        titles: titlesWithLibraries
      });
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred while fetching author titles.',
        details: err.message
      });
    }
  });

  /**
   * GET /title-details/:titleName
   * Returns all copies/items of a specific title
   * Optionally filter by library using ?library=LIBRARYCODE
   */
  router.get('/title-details/:titleName', cacheMiddleware(900), async (req, res) => {
    try {
      const titleName = decodeURIComponent(req.params.titleName);
      const library = req.query.library;

      let query = `
        SELECT 
          catalog_title,
          catalog_author,
          item_barcode,
          item_library_code,
          item_collection,
          item_status,
          item_price,
          item_created_date,
          item_last_activity_date,
          item_legacy_total_charges,
          time_frame,
          average_annual_turnover
        FROM ${TABLES.SEARCHTABLE}
        WHERE catalog_title = $1
      `;

      let queryParams = [titleName];

      if (library && library !== 'all') {
        query += ` AND item_library_code = $2`;
        queryParams.push(library);
      }

      query += ` ORDER BY average_annual_turnover DESC NULLS LAST`;

      const result = await pool.query(query, queryParams);

      res.json({
        title: titleName,
        library: library || 'all',
        items: result.rows
      });
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred while fetching title details.',
        details: err.message
      });
    }
  });

  return router;
};