import { Pool } from 'pg';

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: true },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

const TABLE = 'bookdatadev';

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
    const { barcodes } = req.query;

    if (!barcodes) {
      return res.status(400).json({
        error: 'Missing required barcodes parameter',
        usage: {
          singleLookup: '/api/barcodeLookup?barcodes=123456789',
          bulkLookup: '/api/barcodeLookup?barcodes=123456789,987654321,555666777'
        }
      });
    }

    // Handle barcode lookup (single or bulk)
    const barcodeList = barcodes.split(',').map(b => b.trim()).filter(b => b.length > 0);
    
    if (barcodeList.length === 0) {
      return res.status(400).json({
        error: 'No valid barcodes provided',
        example: '/api/barcodeLookup?barcodes=123456789,987654321'
      });
    }
    
    console.log(`Barcode lookup for ${barcodeList.length} barcode(s): ${barcodeList.join(', ')}`);
    
    // Create parameterized IN clause
    const placeholders = barcodeList.map((_, i) => `$${i + 1}`).join(', ');
    
    const query = `
      SELECT * FROM ${TABLE}
      WHERE item_barcode IN (${placeholders})
      ORDER BY item_created_date DESC
    `;
    
    const result = await pool.query(query, barcodeList);
    
    // Group results by barcode
    const resultsByBarcode = {};
    
    result.rows.forEach(item => {
      const barcodeKey = item.item_barcode;
      if (!resultsByBarcode[barcodeKey]) {
        resultsByBarcode[barcodeKey] = [];
      }
      resultsByBarcode[barcodeKey].push(item);
    });
    
    // Get found and not found barcodes
    const foundBarcodes = Object.keys(resultsByBarcode);
    const notFound = barcodeList.filter(bc => !foundBarcodes.includes(bc));
    
    // Create results array with status breakdown for each barcode
    const results = foundBarcodes.map(bc => {
      const items = resultsByBarcode[bc];
      
      // Get counts by status for this barcode's items
      const onLoanItems = items.filter(item => item.item_status === 'ON-LOAN');
      const missingItems = items.filter(item => item.item_status === 'MISSING');
      const lostAssumedItems = items.filter(item => item.item_status === 'LOST-ASSUM');
      const availableItems = items.filter(item => 
        item.item_status !== 'ON-LOAN' && 
        item.item_status !== 'MISSING' && 
        item.item_status !== 'LOST-ASSUM'
      );

      return {
        barcode: bc,
        totalItems: items.length,
        statusBreakdown: {
          onLoan: onLoanItems.length,
          missing: missingItems.length,
          lostAssumed: lostAssumedItems.length,
          available: availableItems.length
        },
        items: items
      };
    });
    
    return res.status(200).json({
      success: true,
      totalBarcodes: barcodeList.length,
      foundBarcodes: foundBarcodes.length,
      notFoundBarcodes: notFound.length,
      notFound: notFound,
      results: results,
      lookupTime: new Date().toISOString()
    });

  } catch (err) {
    console.error('PostgreSQL error:', err);
    res.status(500).json({
      error: 'An error occurred while processing barcode lookup.',
      details: err.message,
      code: err.code || 'UNKNOWN',
    });
  }
}