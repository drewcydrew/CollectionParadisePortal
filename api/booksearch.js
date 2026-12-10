import { Pool } from 'pg';

const pool = new Pool({
  connectionString: process.env.DATABASE_URL, // Set this in your Vercel environment variables
  ssl: { rejectUnauthorized: true },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

const TABLE = 'bookdatadev'; // Replace with TABLES.SEARCHTABLE if you use config abstraction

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
    const { author, title, libraryCode, collectionCode, sortBy, sortOrder } = req.query;
    
    // Validate sortBy parameter
    const validSortFields = {
      'total_checkouts': 'item_legacy_total_charges',
      'last_activity': 'item_last_activity_date',
      'created_date': 'item_created_date',
      'title': 'catalog_title',
      'author': 'catalog_author'
    };
    
    const sortField = sortBy && validSortFields[sortBy] ? validSortFields[sortBy] : 'item_legacy_total_charges';
    
    // Validate sortOrder parameter
    const validSortOrders = ['ASC', 'DESC'];
    const orderDirection = sortOrder && validSortOrders.includes(sortOrder.toUpperCase()) 
      ? sortOrder.toUpperCase() 
      : 'DESC';
    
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
        authorConditions.push(`catalog_author ILIKE $${paramIndex}`);
        params.push(`%${word}%`);
        paramIndex++;
      });
      
      // Add the combined author conditions to the WHERE clause
      // Each word must be present in the author field
      whereConditions.push(`(${authorConditions.join(' AND ')})`);
    }
    
    if (title) {
      whereConditions.push(`catalog_title ILIKE $${paramIndex}`);
      params.push(`%${title}%`);
      paramIndex++;
    }
    
    // Add library code filter if provided
    if (libraryCode) {
      whereConditions.push(`item_library_code ILIKE $${paramIndex}`);
      params.push(`%${libraryCode}%`);
      paramIndex++;
    }
    
    // Add collection code filter if provided (with array support)
    if (collectionCode) {
      // Check if collectionCode contains comma (array of values)
      if (collectionCode.includes(',')) {
        const collectionCodes = collectionCode.split(',').map(code => code.trim());
        const collectionPlaceholders = collectionCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
        whereConditions.push(`item_collection IN (${collectionPlaceholders})`);
        params.push(...collectionCodes);
        paramIndex += collectionCodes.length;
      } else {
        whereConditions.push(`item_collection ILIKE $${paramIndex}`);
        params.push(`%${collectionCode}%`);
        paramIndex++;
      }
    }
    
    // Build the complete query with sorting
    let query;
    if (whereConditions.length > 0) {
      const whereClause = whereConditions.join(' AND ');
      query = `
        SELECT * FROM ${TABLE}
        WHERE ${whereClause}
        ORDER BY ${sortField} ${orderDirection} NULLS LAST
        LIMIT 100
      `;
    } else {
      // No parameters provided - return first 100 items with sorting
      query = `
        SELECT * FROM ${TABLE}
        ORDER BY ${sortField} ${orderDirection} NULLS LAST
        LIMIT 100
      `;
    }
    
    const searchParams = [];
    if (author) searchParams.push(`author=${author}`);
    if (title) searchParams.push(`title=${title}`);
    if (libraryCode) searchParams.push(`library=${libraryCode}`);
    if (collectionCode) searchParams.push(`collection=${collectionCode}`);
    if (sortBy) searchParams.push(`sortBy=${sortBy}`);
    if (sortOrder) searchParams.push(`sortOrder=${sortOrder}`);
    
    console.log(`Searching for books with params: ${searchParams.length > 0 ? searchParams.join(' ') : '[no parameters]'}`);
    console.log(`Executing query: ${query}`);
    
    const result = await pool.query(query, params);
    
    if (result.rows.length === 0) {
      return res.status(404).json({
        error: 'No matching books found',
        search: {
          author: author || null,
          title: title || null,
          libraryCode: libraryCode || null,
          collectionCode: collectionCode || null,
          sortBy: sortBy || 'total_checkouts',
          sortOrder: orderDirection
        }
      });
    }

    // Return the matching books with sorting information
    res.status(200).json({
      count: result.rows.length,
      search: {
        author: author || null,
        title: title || null,
        libraryCode: libraryCode || null,
        collectionCode: collectionCode || null,
        sortBy: sortBy || 'total_checkouts',
        sortOrder: orderDirection
      },
      validSortOptions: {
        sortBy: Object.keys(validSortFields),
        sortOrder: validSortOrders,
        examples: [
          '/api/booksearch?author=smith&sortBy=last_activity&sortOrder=DESC',
          '/api/booksearch?title=harry&sortBy=total_checkouts&sortOrder=ASC',
          '/api/booksearch?libraryCode=MAIN&sortBy=created_date&sortOrder=DESC'
        ]
      },
      results: result.rows
    });

  } catch (err) {
    // Log the full error details to help debug
    console.error('PostgreSQL error details:', err);
    
    // Send a more informative error response
    res.status(500).json({
      error: 'An error occurred while searching for books.',
      details: err.message,
      code: err.code || 'UNKNOWN',
      validSortOptions: {
        sortBy: ['total_checkouts', 'last_activity', 'created_date', 'title', 'author'],
        sortOrder: ['ASC', 'DESC']
      }
    });
  }
}
