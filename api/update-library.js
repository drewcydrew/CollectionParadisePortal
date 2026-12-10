// API endpoint to update library data from SharePoint or uploaded CSV
// Syncs with the bookdatadev table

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

  const LIBRARY_FILE_PATH = '/sites/collectionparadise.com.au/Shared Documents/General/App Data/Converted/data update for CP.csv';
  const SEARCHTABLE = TABLES.SEARCHTABLE || 'bookdatadev';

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
      header.includes('Item_Library_Code') || 
      header.includes('Item_Barcode') || 
      header.includes('Item_Call_Number')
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

function parseDate(dateStr) {
  if (!dateStr) return new Date();
  
  const ddmmyyyyRegex = /^(\d{2})\/(\d{2})\/(\d{4})$/;
  if (ddmmyyyyRegex.test(dateStr)) {
    const [_, day, month, year] = ddmmyyyyRegex.exec(dateStr);
    return new Date(year, month - 1, day);
  }
  
  const date = new Date(dateStr);
  if (!isNaN(date.getTime())) {
    return date;
  }
  
  return new Date();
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
    const relativePath = LIBRARY_FILE_PATH.replace('/sites/collectionparadise.com.au/Shared Documents/', '');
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
    
    console.log("Clearing existing library data...");
    await client.query(`TRUNCATE TABLE ${SEARCHTABLE}`);
    
    const batchSize = 200;
    let insertedCount = 0;
    
    for (let i = 0; i < records.length; i += batchSize) {
      const batch = records.slice(i, i + batchSize);
      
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
      
      batch.forEach(record => {
        const formatDateToSql = (dateStr) => {
          const date = parseDate(dateStr);
          return date.toISOString().split('T')[0];
        };

        const calculateTimeFrame = (createdDateStr) => {
          try {
            const createdDate = parseDate(createdDateStr);
            const today = new Date();
            const timeDifference = today.getTime() - createdDate.getTime();
            const daysDifference = Math.floor(timeDifference / (1000 * 3600 * 24));
            return daysDifference >= 0 ? daysDifference : 0;
          } catch (e) {
            return 0;
          }
        };

        const calculateAverageAnnualTurnover = (totalCharges, timeFrameDays) => {
          try {
            if (!timeFrameDays || timeFrameDays === 0) {
              return 0.00;
            }
            
            const chargesPerDay = totalCharges / timeFrameDays;
            const annualTurnover = chargesPerDay * 365;
            
            return Math.round(annualTurnover * 100) / 100;
          } catch (e) {
            return 0.00;
          }
        };
        
        let charges = 0;
        try {
          charges = record.Item_Legacy_Total_Charges ? parseInt(record.Item_Legacy_Total_Charges) : 0;
          if (isNaN(charges)) charges = 0;
        } catch (e) {
          charges = 0;
        }

        let cost = 0.00;
        try {
          cost = record.Item_Price ? parseFloat(record.Item_Price) : 0.00;
          if (isNaN(cost)) cost = 0.00;
        } catch (e) {
          cost = 0.00;
        }

        const timeFrameDays = calculateTimeFrame(record.Item_Created_Date);
        const annualTurnover = calculateAverageAnnualTurnover(charges, timeFrameDays);
        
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
      
      const allColumns = [
        'item_library_code', 'item_barcode', 'item_call_number',
        'item_collection', 'item_type', 'item_status',
        'catalog_title', 'catalog_author', 'item_category1',
        'item_category2', 'item_category3', 'item_category4',
        'item_category5', 'item_created_date', 'item_last_activity_date',
        'item_legacy_total_charges', 'item_price', 'time_frame',
        'average_annual_turnover'
      ].join(', ');
      
      const insertQuery = `
        INSERT INTO ${SEARCHTABLE} (${allColumns})
        SELECT * FROM UNNEST (
          $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], 
          $6::text[], $7::text[], $8::text[], $9::text[], $10::text[], 
          $11::text[], $12::text[], $13::text[], $14::date[], $15::date[], 
          $16::integer[], $17::decimal[], $18::integer[], $19::decimal[]
        )
      `;
      
      await client.query(insertQuery, [
        libraryCodes, barcodes, callNumbers, collections, types,
        statuses, titles, authors, categories1, categories2,
        categories3, categories4, categories5, createdDates, 
        lastActivityDates, totalCharges, costs, timeFrame, averageAnnualTurnover
      ]);
      
      insertedCount += batch.length;
      console.log(`Processed batch ${Math.floor(i/batchSize) + 1}. Total inserted: ${insertedCount}`);
    }
    
    await client.query('COMMIT');
    console.log(`Successfully inserted ${insertedCount} library records`);
    return insertedCount;
    
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  }

  // POST endpoint to sync library data from SharePoint
  router.post('/sync-sharepoint', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      console.log('Starting library data update from SharePoint...');
      
      const csvContent = await downloadFromSharePoint();
      const records = parseCSVContent(csvContent);
      
      if (records.length === 0) {
        throw new Error('No valid records found in SharePoint file');
      }
      
      const firstRecord = records[0];
      const availableFields = Object.keys(firstRecord);
      const requiredFields = [
        'Item_Library_Code', 'Item_Barcode', 'Item_Call_Number',
        'Item_Collection', 'Item_Type', 'Item_Status',
        'Item_Category1', 'Item_Category2', 'Item_Category3',
        'Item_Category4', 'Item_Category5', 'Item_Created_Date',
        'Item_Last_Activity_Date', 'Item_Legacy_Total_Charges'
      ];
      
      const missingFields = requiredFields.filter(field => !availableFields.includes(field));
      if (missingFields.length > 0) {
        throw new Error(`CSV file is missing required columns: ${missingFields.join(', ')}`);
      }
      
      console.log(`Parsed ${records.length} library records from SharePoint file`);
      
      const insertedCount = await uploadToDatabase(records);
      
      res.status(200).json({
        success: true,
        message: 'Library data updated successfully from SharePoint',
        recordsProcessed: insertedCount,
        sourceFile: 'data update for CP.csv',
        timestamp: new Date().toISOString()
      });
      
    } catch (error) {
      console.error('Library data update error:', error);
      res.status(500).json({
        success: false,
        error: `Library data update failed: ${error.message}`,
        timestamp: new Date().toISOString()
      });
    }
  });

  return router;
};
