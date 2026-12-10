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
  // Set CORS headers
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
    const { barcode, action = 'details' } = req.query;
    
    if (!barcode) {
      return res.status(400).json({
        error: 'Barcode parameter is required',
        usage: {
          details: '/api/booklookupdetails?barcode=12345678',
          status: '/api/booklookupdetails?barcode=12345678&action=status'
        }
      });
    }

    if (action === 'status') {
      // Return simplified status information
      console.log(`Fetching status for barcode: ${barcode}`);

      const query = `
        SELECT 
          item_barcode,
          catalog_title as item_title,
          item_status,
          item_library_code,
          item_collection,
          item_last_activity_date,
          item_legacy_total_charges,
          item_created_date
        FROM ${TABLE}
        WHERE item_barcode = $1
      `;

      const result = await pool.query(query, [barcode]);
      
      if (result.rows.length === 0) {
        return res.status(404).json({
          error: 'Item not found',
          barcode: barcode
        });
      }

      const item = result.rows[0];
      
      // Calculate additional metrics
      const now = new Date();
      const createdDate = new Date(item.item_created_date);
      const lastActivityDate = new Date(item.item_last_activity_date);
      
      // Age in years
      const ageYears = Math.floor((now - createdDate) / (365 * 24 * 60 * 60 * 1000));
      
      // Inactivity in months
      const inactiveMonths = Math.floor((now - lastActivityDate) / (30 * 24 * 60 * 60 * 1000));

      return res.status(200).json({
        barcode: item.item_barcode,
        title: item.item_title,
        status: item.item_status,
        location: {
          library: item.item_library_code,
          collection: item.item_collection
        },
        metrics: {
          age_years: ageYears,
          inactive_months: inactiveMonths,
          total_charges: item.item_legacy_total_charges
        },
        dates: {
          created: item.item_created_date,
          last_activity: item.item_last_activity_date
        }
      });
    }

    // Default action: return full details
    console.log(`Fetching item details for barcode: ${barcode}`);

    const query = `
      SELECT * FROM ${TABLE}
      WHERE item_barcode = $1
    `;

    const result = await pool.query(query, [barcode]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({
        error: 'Item not found',
        barcode: barcode
      });
    }

    // Return the full item details
    return res.status(200).json({
      item: result.rows[0],
      barcode: barcode
    });

  } catch (err) {
    console.error('PostgreSQL error details:', err);
    res.status(500).json({
      error: 'An error occurred while fetching item details.',
      details: err.message,
      code: err.code || 'UNKNOWN',
      usage: {
        details: '/api/booklookupdetails?barcode=12345678',
        status: '/api/booklookupdetails?barcode=12345678&action=status'
      }
    });
  }
}
