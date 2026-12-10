import { Pool } from 'pg';

const pool = new Pool({
  connectionString: process.env.DATABASE_URL, // Set this in your Vercel environment variables
  ssl: { rejectUnauthorized: true },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

const TABLE = 'bookdatadev'; // Primary table with catalog and library data
const BARCODE_TABLE = 'barcodesearch'; // Joined table for subject filtering

export default async function handler(req, res) {

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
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
    
    // Build the WHERE clause based on provided parameters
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

    // Add collection filter if provided (with array support like in resultsnew.js)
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
    const joinClause = `
      FROM ${TABLE} b
      LEFT JOIN ${BARCODE_TABLE} bs ON b.item_barcode = bs.item_barcode
    `;
    
    if (whereConditions.length > 0) {
      const whereClause = whereConditions.join(' AND ');
      query = `
        SELECT * FROM (
          SELECT b.item_barcode, b.catalog_title, b.catalog_author, bs.subject,
                 b.item_library_code, b.item_call_number, b.item_collection, b.item_type,
                 b.item_status, b.item_category1, b.item_category2, b.item_category3,
                 b.item_category4, b.item_category5, b.item_created_date, b.item_last_activity_date,
                 b.item_legacy_total_charges, b.item_price, b.time_frame, b.average_annual_turnover,
                 ROW_NUMBER() OVER (PARTITION BY b.item_barcode ORDER BY ${sortField} ${orderDirection} NULLS LAST) as rn
          FROM ${TABLE} b
          LEFT JOIN ${BARCODE_TABLE} bs ON b.item_barcode = bs.item_barcode
          WHERE ${whereClause}
        ) ranked
        WHERE rn = 1
        ORDER BY ${sortField.replace('b.', '').replace('bs.', '')} ${orderDirection} NULLS LAST
        LIMIT 100
      `;
    } else {
      // No parameters provided - return first 100 distinct barcodes with sorting
      query = `
        SELECT * FROM (
          SELECT b.item_barcode, b.catalog_title, b.catalog_author, bs.subject,
                 b.item_library_code, b.item_call_number, b.item_collection, b.item_type,
                 b.item_status, b.item_category1, b.item_category2, b.item_category3,
                 b.item_category4, b.item_category5, b.item_created_date, b.item_last_activity_date,
                 b.item_legacy_total_charges, b.item_price, b.time_frame, b.average_annual_turnover,
                 ROW_NUMBER() OVER (PARTITION BY b.item_barcode ORDER BY ${sortField} ${orderDirection} NULLS LAST) as rn
          FROM ${TABLE} b
          LEFT JOIN ${BARCODE_TABLE} bs ON b.item_barcode = bs.item_barcode
          WHERE (bs.subject IS NULL OR LENGTH(bs.subject) <= 50)
        ) ranked
        WHERE rn = 1
        ORDER BY ${sortField.replace('b.', '').replace('bs.', '')} ${orderDirection} NULLS LAST
        LIMIT 100
      `;
    }
    
    const searchParams = [];
    if (author) searchParams.push(`author=${author}`);
    if (text) searchParams.push(`text=${text}`);
    if (subject) searchParams.push(`subject=${subject}`);
    if (library) searchParams.push(`library=${library}`);
    if (collection) searchParams.push(`collection=${collection}`);
    if (sortBy) searchParams.push(`sortBy=${sortBy}`);
    if (sortOrder) searchParams.push(`sortOrder=${sortOrder}`);
    
    console.log(`Searching for barcodes with params: ${searchParams.length > 0 ? searchParams.join(' ') : '[no parameters]'}`);
    console.log(`Executing query: ${query}`);
    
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

    // Extract unique barcodes from results - use lowercase property names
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
    // Log the full error details to help debug
    console.error('PostgreSQL error details:', err);
    
    // Send a more informative error response
    res.status(500).json({
      error: 'An error occurred while searching for barcodes.',
      details: err.message,
      code: err.code || 'UNKNOWN',
      validSortOptions: {
        sortBy: ['title', 'author', 'subject', 'barcode', 'library', 'collection'],
        sortOrder: ['ASC', 'DESC']
      }
    });
  }
}
