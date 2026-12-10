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
    console.log('Fetching unique library codes from the database...');
    
    const query = `
      SELECT DISTINCT item_library_code 
      FROM ${TABLE}
      ORDER BY item_library_code
    `;

    const result = await pool.query(query);
    const libraryCodes = result.rows.map(row => row.item_library_code);
    
    res.status(200).json(libraryCodes);
  } catch (err) {
    console.error('PostgreSQL error:', err);
    res.status(500).json({
      error: 'An error occurred while fetching library codes.',
      details: err.message,
      code: err.code || 'UNKNOWN',
    });
  }
}