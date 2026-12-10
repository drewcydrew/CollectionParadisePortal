const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {

  // Helper functions for parsing CSV content (server-side versions)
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
        header.includes('Bib_Marc_ISBN') ||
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

  function parseLibraryCSVContent(csvContent) {
    const records = parseCSVContent(csvContent);
    
    if (records.length === 0) {
      throw new Error('No records found in library CSV');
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
    
    console.log(`Successfully parsed ${records.length} library records from CSV`);
    return records;
  }

  function parseISBNCSVContent(csvContent) {
    const records = parseCSVContent(csvContent);
    
    if (records.length === 0) {
      throw new Error('No records found in ISBN CSV');
    }
    
    const firstRecord = records[0];
    const availableFields = Object.keys(firstRecord);
    
    const requiredFields = ['Bib_Marc_ISBN', 'Item_Barcode', 'Catalog_Flex_Id'];
    const missingFields = requiredFields.filter(field => !availableFields.includes(field));
    
    if (missingFields.length > 0) {
      throw new Error(`CSV file must contain columns: ${requiredFields.join(', ')}`);
    }
    
    console.log(`Successfully parsed ${records.length} ISBN records from CSV`);
    return records;
  }

  /**
   * POST /library
   * Headless endpoint to update library data from SharePoint
   */
  router.post('/library', async (req, res) => {
    try {
      console.log('Headless library data update initiated...');
      
      // Step 1: Download from SharePoint
      const downloadResponse = await fetch(`${req.protocol}://${req.get('host')}/api/sharepoint/download`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ 
          dataType: 'library'
        })
      });
      
      if (!downloadResponse.ok) {
        throw new Error(`SharePoint download failed: ${downloadResponse.status}`);
      }
      
      const downloadResult = await downloadResponse.json();
      
      if (!downloadResult.success) {
        throw new Error(downloadResult.error || 'SharePoint download failed');
      }
      
      console.log(`Downloaded ${downloadResult.fileName} from SharePoint`);
      
      // Step 2: Parse the CSV content
      const csvContent = downloadResult.content;
      const records = parseLibraryCSVContent(csvContent);
      
      if (records.length === 0) {
        throw new Error('No valid records found in SharePoint file');
      }
      
      console.log(`Parsed ${records.length} library records from SharePoint file`);
      
      // Step 3: Upload to database in single operation
      const uploadResponse = await fetch(`${req.protocol}://${req.get('host')}/libraryData/upload-csv`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ 
          records: records,
          isFirstChunk: true,
          isLastChunk: true,
          chunkIndex: 0,
          totalChunks: 1
        })
      });
      
      if (!uploadResponse.ok) {
        throw new Error(`Database upload failed: ${uploadResponse.status}`);
      }
      
      const uploadResult = await uploadResponse.json();
      
      if (!uploadResult.success) {
        throw new Error(uploadResult.error || 'Database upload failed');
      }
      
      console.log('Library data update completed successfully');
      
      res.json({
        success: true,
        message: 'Library data updated successfully from SharePoint',
        recordsProcessed: records.length,
        sourceFile: downloadResult.fileName,
        timestamp: new Date().toISOString()
      });
      
    } catch (error) {
      console.error('Headless library data update error:', error);
      res.status(500).json({
        success: false,
        error: `Library data update failed: ${error.message}`,
        timestamp: new Date().toISOString()
      });
    }
  });

  /**
   * POST /isbn
   * Headless endpoint to update ISBN data from SharePoint
   */
  router.post('/isbn', async (req, res) => {
    try {
      console.log('Headless ISBN data update initiated...');
      
      // Step 1: Download from SharePoint
      const downloadResponse = await fetch(`${req.protocol}://${req.get('host')}/api/sharepoint/download`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ 
          dataType: 'isbn'
        })
      });
      
      if (!downloadResponse.ok) {
        throw new Error(`SharePoint download failed: ${downloadResponse.status}`);
      }
      
      const downloadResult = await downloadResponse.json();
      
      if (!downloadResult.success) {
        throw new Error(downloadResult.error || 'SharePoint download failed');
      }
      
      console.log(`Downloaded ${downloadResult.fileName} from SharePoint`);
      
      // Step 2: Parse the CSV content
      const csvContent = downloadResult.content;
      const records = parseISBNCSVContent(csvContent);
      
      if (records.length === 0) {
        throw new Error('No valid records found in SharePoint file');
      }
      
      console.log(`Parsed ${records.length} ISBN records from SharePoint file`);
      
      // Step 3: Upload to database in single operation
      const uploadResponse = await fetch(`${req.protocol}://${req.get('host')}/isbnLookup/upload-csv`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ 
          records: records,
          isFirstChunk: true,
          isLastChunk: true,
          chunkIndex: 0,
          totalChunks: 1
        })
      });
      
      if (!uploadResponse.ok) {
        throw new Error(`Database upload failed: ${uploadResponse.status}`);
      }
      
      const uploadResult = await uploadResponse.json();
      
      if (!uploadResult.success) {
        throw new Error(uploadResult.error || 'Database upload failed');
      }
      
      console.log('ISBN data update completed successfully');
      
      res.json({
        success: true,
        message: 'ISBN data updated successfully from SharePoint',
        recordsProcessed: records.length,
        sourceFile: downloadResult.fileName,
        timestamp: new Date().toISOString()
      });
      
    } catch (error) {
      console.error('Headless ISBN data update error:', error);
      res.status(500).json({
        success: false,
        error: `ISBN data update failed: ${error.message}`,
        timestamp: new Date().toISOString()
      });
    }
  });

  return router;
};
