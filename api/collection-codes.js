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

  const { libraryCode } = req.query;

  try {
    let query;
    let params = [];

    if (libraryCode) {
      console.log(`Fetching collection codes for library: ${libraryCode}`);
      query = `
        SELECT DISTINCT item_collection 
        FROM ${TABLE}
        WHERE item_library_code ILIKE $1
        ORDER BY item_collection
      `;
      params = [`%${libraryCode}%`];
    } else {
      console.log('Fetching all unique collection codes from the database...');
      query = `
        SELECT DISTINCT item_collection 
        FROM ${TABLE}
        ORDER BY item_collection
      `;
    }

    const result = await pool.query(query, params);
    const collectionCodes = result.rows.map(row => row.item_collection);
    res.status(200).json(collectionCodes);
  } catch (err) {
    console.error('PostgreSQL error:', err);
    res.status(500).json({
      error: 'Failed to fetch collection codes',
      details: err.message,
      code: err.code || 'UNKNOWN',
    });
  }
}
