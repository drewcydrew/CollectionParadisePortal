// API endpoint to update ISBN data from SharePoint or uploaded CSV
// Syncs with the isbndata table

module.exports = function(pool, TABLES, cache) {
  const express = require('express');
  const router = express.Router();

  // SharePoint configuration
  const SHAREPOINT_CONFIG = {
    siteUrl: 'https://netorg18996650.sharepoint.com/sites/collectionparadise.com.au',
    libraryName: 'Shared Documents',
    clientId: process.env.SHAREPOINT_CLIENT_ID,
    clientSecret: process.env.SHAREPOINT_CLIENT_SECRET,
    tenantId: process.env.SHAREPOINT_TENANT_ID
  };

  const ISBN_FILE_PATH = '/sites/collectionparadise.com.au/Shared Documents/General/App Data/Converted/item report for Cm app - isbns.csv';
  const ISBNTABLE = 'isbndata';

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
  
  for (let i = 0; i < Math.min(5, lines.length); i++) {
    const testHeaders = parseCSVLine(lines[i]);
    let actualHeaders = testHeaders;
    
    if (testHeaders.length === 1 && testHeaders[0].includes(',')) {
      actualHeaders = parseCSVLine(testHeaders[0]);
    }
    
    actualHeaders = actualHeaders.map(header => header.replace(/^["']|["']$/g, '').trim());
    
    const hasRequiredFields = actualHeaders.some(header => 
      header.includes('Bib_Marc_ISBN') || 
      header.includes('Item_Barcode') || 
      header.includes('Catalog_Flex_Id')
    );
    
    if (hasRequiredFields) {
      headerRowIndex = i;
      headers = actualHeaders;
      break;
    }
  }
  
  if (headerRowIndex === -1) {
    headerRowIndex = 0;
    headers = parseCSVLine(lines[0]);
    
    if (headers.length === 1 && headers[0].includes(',')) {
      headers = parseCSVLine(headers[0]);
    }
    
    headers = headers.map(header => header.replace(/^["']|["']$/g, '').trim());
  }
  
  const records = [];
  for (let i = headerRowIndex + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    
    let values = parseCSVLine(line);
    
    if (values.length === 1 && values[0].includes(',')) {
      values = parseCSVLine(values[0]);
    }
    
    values = values.map(value => value.replace(/^["']|["']$/g, '').trim());
    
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

async function downloadFromSharePoint() {
  try {
    console.log('Getting SharePoint access token...');
    
    // Get access token
    const tokenResponse = await fetch(`https://login.microsoftonline.com/${SHAREPOINT_CONFIG.tenantId}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: SHAREPOINT_CONFIG.clientId,
        client_secret: SHAREPOINT_CONFIG.clientSecret,
        scope: 'https://graph.microsoft.com/.default',
        grant_type: 'client_credentials'
      })
    });
    
    if (!tokenResponse.ok) {
      const errorText = await tokenResponse.text();
      throw new Error(`Token request failed: ${tokenResponse.status} - ${errorText}`);
    }
    
    const tokenData = await tokenResponse.json();
    const accessToken = tokenData.access_token;
    
    // Get site ID
    const siteResponse = await fetch(`https://graph.microsoft.com/v1.0/sites/netorg18996650.sharepoint.com:/sites/collectionparadise.com.au`, {
      headers: { 'Authorization': `Bearer ${accessToken}` }
    });
    
    if (!siteResponse.ok) {
      throw new Error(`Failed to get site: ${siteResponse.status}`);
    }
    
    const siteData = await siteResponse.json();
    const siteId = siteData.id;
    
    // Download file
    const relativePath = ISBN_FILE_PATH.replace('/sites/collectionparadise.com.au/Shared Documents/', '');
    const fileUrl = `https://graph.microsoft.com/v1.0/sites/${siteId}/drive/root:/${relativePath}:/content`;
    
    const fileResponse = await fetch(fileUrl, {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Accept': 'text/csv, text/plain, application/octet-stream'
      }
    });
    
    if (!fileResponse.ok) {
      throw new Error(`File download failed: ${fileResponse.status}`);
    }
    
    const arrayBuffer = await fileResponse.arrayBuffer();
    const uint8Array = new Uint8Array(arrayBuffer);
    
    // Handle encoding detection
    let encoding = 'utf-8';
    let startIndex = 0;
    
    if (uint8Array.length >= 2 && uint8Array[0] === 0xFF && uint8Array[1] === 0xFE) {
      encoding = 'utf-16le';
      startIndex = 2;
    } else if (uint8Array.length >= 2 && uint8Array[0] === 0xFE && uint8Array[1] === 0xFF) {
      encoding = 'utf-16be';
      startIndex = 2;
    } else if (uint8Array.length >= 3 && uint8Array[0] === 0xEF && uint8Array[1] === 0xBB && uint8Array[2] === 0xBF) {
      encoding = 'utf-8';
      startIndex = 3;
    }
    
    const dataWithoutBOM = arrayBuffer.slice(startIndex);
    const textDecoder = new TextDecoder(encoding);
    const fileContent = textDecoder.decode(dataWithoutBOM);
    
    console.log('File downloaded successfully. Content length:', fileContent.length);
    return fileContent;
    
  } catch (error) {
    console.error('SharePoint download error:', error);
    throw error;
  }
}

  async function uploadToDatabase(records) {
    const client = await pool.connect();
    
    try {
      await client.query('BEGIN');
      
      console.log("Clearing existing ISBN data...");
      await client.query(`TRUNCATE TABLE ${ISBNTABLE}`);
      
      const batchSize = 200;
      let insertedCount = 0;
      
      for (let i = 0; i < records.length; i += batchSize) {
        const batch = records.slice(i, i + batchSize);
        
        const isbns = [];
        const barcodes = [];
        const flexIds = [];
        
        batch.forEach(record => {
          isbns.push(record.Bib_Marc_ISBN || null);
          barcodes.push(record.Item_Barcode || 'UNKNOWN');
          flexIds.push(record.Catalog_Flex_Id || null);
        });
        
        const insertQuery = `
          INSERT INTO ${ISBNTABLE} (bib_marc_isbn, item_barcode, catalog_flex_id)
          SELECT * FROM UNNEST ($1::text[], $2::text[], $3::text[])
        `;
        
        await client.query(insertQuery, [isbns, barcodes, flexIds]);
        
        insertedCount += batch.length;
        console.log(`Processed batch ${Math.floor(i/batchSize) + 1}. Total inserted: ${insertedCount}`);
      }
      
      await client.query('COMMIT');
      console.log(`Successfully inserted ${insertedCount} ISBN records`);
      return insertedCount;
      
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // POST endpoint to sync ISBN data from SharePoint
  router.post('/sync-sharepoint', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      console.log('Starting ISBN data update from SharePoint...');
      
      const csvContent = await downloadFromSharePoint();
      const records = parseCSVContent(csvContent);
      
      if (records.length === 0) {
        throw new Error('No valid records found in SharePoint file');
      }
      
      const firstRecord = records[0];
      const availableFields = Object.keys(firstRecord);
      const requiredFields = ['Bib_Marc_ISBN', 'Item_Barcode', 'Catalog_Flex_Id'];
      
      const missingFields = requiredFields.filter(field => !availableFields.includes(field));
      if (missingFields.length > 0) {
        throw new Error(`CSV file is missing required columns: ${missingFields.join(', ')}`);
      }
      
      console.log(`Parsed ${records.length} ISBN records from SharePoint file`);
      
      const insertedCount = await uploadToDatabase(records);
      
      res.status(200).json({
        success: true,
        message: 'ISBN data updated successfully from SharePoint',
        recordsProcessed: insertedCount,
        sourceFile: 'item report for Cm app - isbns.csv',
        timestamp: new Date().toISOString()
      });
      
    } catch (error) {
      console.error('ISBN data update error:', error);
      res.status(500).json({
        success: false,
        error: `ISBN data update failed: ${error.message}`,
        timestamp: new Date().toISOString()
      });
    }
  });

  // POST endpoint to upload ISBN data from CSV content
  router.post('/upload', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const { csvContent } = req.body;
      
      if (!csvContent) {
        return res.status(400).json({
          success: false,
          error: 'No CSV content provided'
        });
      }

      console.log('Parsing ISBN CSV content...');
      const records = parseCSVContent(csvContent);
      
      if (records.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'No valid records found in CSV file'
        });
      }

      const firstRecord = records[0];
      const availableFields = Object.keys(firstRecord);
      const requiredFields = ['Bib_Marc_ISBN', 'Item_Barcode', 'Catalog_Flex_Id'];
      
      const missingFields = requiredFields.filter(field => !availableFields.includes(field));
      if (missingFields.length > 0) {
        return res.status(400).json({
          success: false,
          error: `CSV file is missing required columns: ${missingFields.join(', ')}`,
          expectedFormat: {
            columns: requiredFields,
            description: 'CSV must contain these columns'
          }
        });
      }

      const insertedCount = await uploadToDatabase(records);
      
      res.json({
        success: true,
        message: 'ISBN data updated successfully',
        recordsProcessed: insertedCount,
        timestamp: new Date().toISOString()
      });
      
    } catch (error) {
      console.error('ISBN data upload error:', error);
      res.status(500).json({
        success: false,
        error: `ISBN data upload failed: ${error.message}`,
        timestamp: new Date().toISOString()
      });
    }
  });

  return router;
};
