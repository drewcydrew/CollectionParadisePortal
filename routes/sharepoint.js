const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  
  // SharePoint configuration
  const SHAREPOINT_CONFIG = {
    siteUrl: 'https://netorg18996650.sharepoint.com/sites/collectionparadise.com.au',
    libraryName: 'Shared Documents',
    clientId: process.env.SHAREPOINT_CLIENT_ID,
    clientSecret: process.env.SHAREPOINT_CLIENT_SECRET,
    tenantId: process.env.SHAREPOINT_TENANT_ID
  };
  
  // Default file mappings for each data type - hardcoded paths
  const DEFAULT_FILES = {
    'library': '/sites/collectionparadise.com.au/Shared Documents/General/App Data/Converted/item_table.csv',
    'isbn': '/sites/collectionparadise.com.au/Shared Documents/General/App Data/Converted/item report for Cm app - isbns.csv'
  };
  
  /**
   * POST /download
   * Downloads a file from SharePoint and returns its content
   * Now uses hardcoded file paths based on dataType
   */
  router.post('/download', async (req, res) => {
    try {
      const { dataType } = req.body;
      
      if (!dataType) {
        return res.status(400).json({
          success: false,
          error: 'Missing dataType parameter. Must be "library" or "isbn"'
        });
      }
      
      if (!DEFAULT_FILES[dataType]) {
        return res.status(404).json({
          success: false,
          error: `Unknown dataType: ${dataType}. Must be "library" or "isbn"`
        });
      }
      
      const filePath = DEFAULT_FILES[dataType];
      const fileName = filePath.split('/').pop(); // Extract filename for logging
      
      console.log(`Attempting to download ${dataType} data from SharePoint: ${fileName}`);
      
      // Production SharePoint integration - no fallback, fail if it doesn't work
      const fileContent = await downloadFromSharePoint(filePath);
      
      res.json({
        success: true,
        fileName: fileName,
        content: fileContent,
        source: 'sharepoint',
        dataType: dataType
      });
      
    } catch (error) {
      console.error('SharePoint download error:', error);
      res.status(500).json({
        success: false,
        error: `Failed to download from SharePoint: ${error.message}`
      });
    }
  });
  
  /**
   * GET /config
   * Returns SharePoint configuration (without secrets)
   */
  router.get('/config', (req, res) => {
    res.json({
      siteUrl: SHAREPOINT_CONFIG.siteUrl,
      libraryName: SHAREPOINT_CONFIG.libraryName,
      defaultFiles: DEFAULT_FILES,
      isProduction: process.env.NODE_ENV === 'production'
    });
  });
  
  // Production SharePoint integration using Microsoft Graph API
async function downloadFromSharePoint(filePath) {
  try {
    console.log('SharePoint Config:', {
      clientId: SHAREPOINT_CONFIG.clientId,
      tenantId: SHAREPOINT_CONFIG.tenantId,
      hasSecret: !!SHAREPOINT_CONFIG.clientSecret && SHAREPOINT_CONFIG.clientSecret !== 'your-client-secret'
    });
    
    // Step 1: Get access token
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
      console.error('Token response error:', errorText);
      throw new Error(`Token request failed: ${tokenResponse.status} ${tokenResponse.statusText} - ${errorText}`);
    }
    
    const tokenData = await tokenResponse.json();
    const accessToken = tokenData.access_token;
    
    // Step 2: Get the file using Microsoft Graph API
    // First, get the site ID
    const siteResponse = await fetch(`https://graph.microsoft.com/v1.0/sites/netorg18996650.sharepoint.com:/sites/collectionparadise.com.au`, {
      headers: {
        'Authorization': `Bearer ${accessToken}`
      }
    });
    
    if (!siteResponse.ok) {
      const errorText = await siteResponse.text();
      console.error('Site response error:', errorText);
      throw new Error(`Failed to get site: ${siteResponse.status} ${siteResponse.statusText}`);
    }
    
    const siteData = await siteResponse.json();
    const siteId = siteData.id;
    
    // Get the file using the site ID and file path
    const relativePath = filePath.replace('/sites/collectionparadise.com.au/Shared Documents/', '');
    const fileUrl = `https://graph.microsoft.com/v1.0/sites/${siteId}/drive/root:/${relativePath}:/content`;
    
    console.log('Attempting to download from:', fileUrl);
    console.log('Relative path:', relativePath);
    
    const fileResponse = await fetch(fileUrl, {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Accept': 'text/csv, text/plain, application/octet-stream'
      }
    });
    
    if (!fileResponse.ok) {
      const errorText = await fileResponse.text();
      console.error('File response error:', errorText);
      throw new Error(`File download failed: ${fileResponse.status} ${fileResponse.statusText} - ${errorText}`);
    }
    
    // Get the response as array buffer first to handle encoding properly
    const arrayBuffer = await fileResponse.arrayBuffer();
    const uint8Array = new Uint8Array(arrayBuffer);
    
    // Detect encoding by checking BOM (Byte Order Mark)
    let encoding = 'utf-8';
    let startIndex = 0;
    
    // Check for UTF-16 LE BOM (FF FE)
    if (uint8Array.length >= 2 && uint8Array[0] === 0xFF && uint8Array[1] === 0xFE) {
      encoding = 'utf-16le';
      startIndex = 2;
      console.log('Detected UTF-16 LE encoding with BOM');
    }
    // Check for UTF-16 BE BOM (FE FF)
    else if (uint8Array.length >= 2 && uint8Array[0] === 0xFE && uint8Array[1] === 0xFF) {
      encoding = 'utf-16be';
      startIndex = 2;
      console.log('Detected UTF-16 BE encoding with BOM');
    }
    // Check for UTF-8 BOM (EF BB BF)
    else if (uint8Array.length >= 3 && uint8Array[0] === 0xEF && uint8Array[1] === 0xBB && uint8Array[2] === 0xBF) {
      encoding = 'utf-8';
      startIndex = 3;
      console.log('Detected UTF-8 encoding with BOM');
    }
    else {
      console.log('No BOM detected, assuming UTF-8');
    }
    
    // Create a slice without the BOM
    const dataWithoutBOM = arrayBuffer.slice(startIndex);
    
    // Convert to text with the detected encoding
    const textDecoder = new TextDecoder(encoding);
    const fileContent = textDecoder.decode(dataWithoutBOM);
    
    console.log('File downloaded successfully. Content length:', fileContent.length);
    console.log('Encoding used:', encoding);
    console.log('First 200 characters:', fileContent.substring(0, 200));
    
    // Basic validation - check if it looks like CSV
    if (!fileContent.includes(',') && !fileContent.includes('\n')) {
      throw new Error('Downloaded content does not appear to be a valid CSV file');
    }
    
    return fileContent;
    
  } catch (error) {
    console.error('SharePoint API error:', error);
    throw new Error(`SharePoint download failed: ${error.message}`);
  }
}
  
  return router;
};