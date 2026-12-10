// API endpoint to update barcode search data from uploaded CSV/Excel files
// Handles updates to the barcodesearch table (item_barcode, subject)

module.exports = function(pool, TABLES) {
  const express = require('express');
  const router = express.Router();

  // CSV parsing utilities
  function parseCSVLine(line) {
    const result = [];
    let current = '';
    let inQuotes = false;
    let i = 0;
    
    while (i < line.length) {
      const char = line[i];
      const nextChar = line[i + 1];
      
      if (char === '"') {
        if (!inQuotes) {
          inQuotes = true;
        } else if (nextChar === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else if (char === ',' && !inQuotes) {
        result.push(current.trim());
        current = '';
      } else {
        current += char;
      }
      i++;
    }
    
    result.push(current.trim());
    return result;
  }

  function parseCSVContent(csvContent) {
    const normalizedContent = csvContent.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = normalizedContent.split('\n').filter(line => line.trim() !== '');
    
    if (lines.length < 2) return [];
    
    let headerRowIndex = -1;
    let headers = [];
    
    // Try to find header row in first 5 lines
    for (let i = 0; i < Math.min(5, lines.length); i++) {
      const testHeaders = parseCSVLine(lines[i]);
      let actualHeaders = testHeaders;
      
      if (testHeaders.length === 1 && testHeaders[0].includes(',')) {
        actualHeaders = parseCSVLine(testHeaders[0]);
      }
      
      actualHeaders = actualHeaders.map(header => header.replace(/^["']|["']$/g, '').trim());
      
      // Check for required barcode search fields
      const hasRequiredFields = actualHeaders.some(header => 
        header.includes('Item_Barcode') || header.includes('item_barcode') ||
        header.includes('Subject') || header.includes('subject')
      );
      
      if (hasRequiredFields) {
        headerRowIndex = i;
        headers = actualHeaders;
        break;
      }
    }
    
    // If no header row found, assume first line is headers
    if (headerRowIndex === -1) {
      headerRowIndex = 0;
      headers = parseCSVLine(lines[0]);
      
      if (headers.length === 1 && headers[0].includes(',')) {
        headers = parseCSVLine(headers[0]);
      }
      
      headers = headers.map(header => header.replace(/^["']|["']$/g, '').trim());
    }
    
    // Parse data rows
    const records = [];
    for (let i = headerRowIndex + 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      
      let values = parseCSVLine(line);
      
      if (values.length === 1 && values[0].includes(',')) {
        values = parseCSVLine(values[0]);
      }
      
      values = values.map(value => value.replace(/^["']|["']$/g, '').trim());
      
      // Pad values if needed
      if (values.length !== headers.length) {
        while (values.length < headers.length) {
          values.push('');
        }
        
        if (values.length !== headers.length) {
          continue;
        }
      }
      
      const record = {};
      headers.forEach((header, index) => {
        record[header] = values[index] || '';
      });
      
      records.push(record);
    }
    
    return records;
  }

  // POST endpoint to handle barcode data upload
  router.post('/upload', async (req, res) => {
    try {
      const { csvContent } = req.body;
      
      if (!csvContent) {
        return res.status(400).json({
          success: false,
          error: 'No CSV content provided'
        });
      }

      console.log('Parsing barcode CSV content...');
      const records = parseCSVContent(csvContent);
      
      if (records.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'No valid records found in CSV file'
        });
      }

      // Validate required fields (case-insensitive)
      const firstRecord = records[0];
      const availableFields = Object.keys(firstRecord);
      
      // Find the actual field names (handle case variations)
      // Prioritize exact column names: item_barcode and subject
      let barcodeField = availableFields.find(f => 
        f === 'item_barcode' || 
        f === 'Item_Barcode' || 
        f === 'ITEM_BARCODE' ||
        f.toLowerCase().includes('barcode')
      );
      let subjectField = availableFields.find(f => 
        f === 'subject' || 
        f === 'Subject' || 
        f === 'SUBJECT' ||
        f.toLowerCase().includes('subject')
      );

      if (!barcodeField || !subjectField) {
        return res.status(400).json({
          success: false,
          error: `CSV file is missing required columns. Found: ${availableFields.join(', ')}. Required: item_barcode and subject`,
          expectedFormat: {
            columns: ['item_barcode', 'subject'],
            description: 'CSV must contain exactly these two columns (case-insensitive)'
          }
        });
      }

      console.log(`Found ${records.length} barcode records. Fields: ${barcodeField}, ${subjectField}`);

      // Connect to database and perform update
      const client = await pool.connect();
      
      try {
        await client.query('BEGIN');
        
        console.log("Clearing existing barcode search data...");
        await client.query(`TRUNCATE TABLE barcodesearch`);
        
        const batchSize = 200;
        let insertedCount = 0;
        
        for (let i = 0; i < records.length; i += batchSize) {
          const batch = records.slice(i, i + batchSize);
          
          const barcodes = [];
          const subjects = [];
          
          batch.forEach(record => {
            const barcode = record[barcodeField] || '';
            const subject = record[subjectField] || '';
            
            // Ensure values are strings and trim whitespace
            barcodes.push(String(barcode).trim() || 'UNKNOWN');
            subjects.push(String(subject).trim() || 'UNKNOWN');
          });
          
          const insertQuery = `
            INSERT INTO barcodesearch (item_barcode, subject)
            SELECT * FROM UNNEST ($1::text[], $2::text[])
          `;
          
          await client.query(insertQuery, [barcodes, subjects]);
          
          insertedCount += batch.length;
          console.log(`Processed batch ${Math.floor(i/batchSize) + 1}. Total inserted: ${insertedCount}`);
        }
        
        await client.query('COMMIT');
        console.log(`Successfully inserted ${insertedCount} barcode records`);
        
        res.json({
          success: true,
          message: 'Barcode data updated successfully',
          recordsProcessed: insertedCount,
          timestamp: new Date().toISOString()
        });
        
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
      
    } catch (error) {
      console.error('Barcode data update error:', error);
      res.status(500).json({
        success: false,
        error: `Barcode data update failed: ${error.message}`,
        timestamp: new Date().toISOString()
      });
    }
  });

  return router;
};
