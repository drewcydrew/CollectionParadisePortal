const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  const TABLE = TABLES.SEARCHTABLE;

  // GET /api/availabilityLookup
  router.get('/', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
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
      let { author, title, collection } = req.query; 

      if (!author && !title && !collection) {
        return res.status(400).json({
          error: 'Missing required parameters. Provide at least author, title, or collection.',
          usage: {
            authorOnly: '/api/availabilityLookup?author=Smith',
            titleOnly: '/api/availabilityLookup?title=Great%20Gatsby',
            collectionOnly: '/api/availabilityLookup?collection=GENERAL',
            authorAndTitle: '/api/availabilityLookup?author=Fitzgerald&title=Great%20Gatsby',
            authorTitleCollection: '/api/availabilityLookup?author=Fitzgerald&title=Great%20Gatsby&collection=GENERAL'
          }
        });
      }

      // Strip commas from author parameter
      if (author && typeof author === 'string') {
        author = author.replace(/,/g, '').trim();
      }

      console.log(`Availability lookup for author: "${author}", title: "${title}", collection: "${collection}"`);
      
      // Build WHERE conditions
      let conditions = [];
      let params = [];
      let paramIndex = 1;

      if (author && typeof author === 'string') {
        author = author.replace(/,/g, '').trim();
        const authorParts = author.split(' ').filter(Boolean);
        if (authorParts.length >= 2) {
          // Build patterns for both "firstname lastname" and "lastname, firstname"
          const firstname = authorParts.slice(0, authorParts.length - 1).join(' ');
          const lastname = authorParts[authorParts.length - 1];
          conditions.push(`(catalog_author ILIKE $${paramIndex} OR catalog_author ILIKE $${paramIndex + 1} OR catalog_author ILIKE $${paramIndex + 2})`);
          params.push(`%${firstname} ${lastname}%`);      // "firstname lastname"
          params.push(`%${lastname}, ${firstname}%`);     // "lastname, firstname"
          params.push(`%${lastname}%`);                   // Just last name
          paramIndex += 3;
        } else {
          conditions.push(`catalog_author ILIKE $${paramIndex}`);
          params.push(`%${author}%`);
          paramIndex++;
        }
      }

      if (title && title.trim().length > 0) {
        conditions.push(`catalog_title ILIKE $${paramIndex}`);
        params.push(`%${title.trim()}%`);
        paramIndex++;
      }

      if (collection && collection.trim().length > 0) {
        conditions.push(`item_collection ILIKE $${paramIndex}`);
        params.push(`%${collection.trim()}%`);
        paramIndex++;
      }

      console.log(conditions);

      const query = `
        SELECT 
          item_library_code,
          item_collection,
          item_status,
          catalog_author,
          catalog_title,
          COUNT(*) as quantity
        FROM ${TABLE}
        WHERE ${conditions.join(' AND ')}
        GROUP BY item_library_code, item_collection, item_status, catalog_author, catalog_title
        ORDER BY item_library_code, item_collection, item_status
      `;
      
      const result = await pool.query(query, params);
      
      if (result.rows.length === 0) {
        return res.status(404).json({
          error: 'No items found with the provided search criteria',
          searchCriteria: { author, title, collection }
        });
      }

      // Group results by library
      const resultsByLibrary = {};
      let totalQuantity = 0;
      const bookTitles = new Set();
      const bookAuthors = new Set();
      
      result.rows.forEach(row => {
        const library = row.item_library_code;
        const collectionName = row.item_collection;
        const status = row.item_status;
        const quantity = parseInt(row.quantity);
        
        totalQuantity += quantity;
        bookTitles.add(row.catalog_title);
        bookAuthors.add(row.catalog_author);
        
        if (!resultsByLibrary[library]) {
          resultsByLibrary[library] = {
            libraryCode: library,
            totalQuantity: 0,
            collections: {},
            statusBreakdown: {
              available: 0,
              onLoan: 0,
              missing: 0,
              lostAssumed: 0,
              other: 0
            }
          };
        }
        
        resultsByLibrary[library].totalQuantity += quantity;
        
        // Add to collection breakdown
        if (!resultsByLibrary[library].collections[collectionName]) {
          resultsByLibrary[library].collections[collectionName] = {
            collection: collectionName,
            totalQuantity: 0,
            statusBreakdown: {}
          };
        }
        
        resultsByLibrary[library].collections[collectionName].totalQuantity += quantity;
        resultsByLibrary[library].collections[collectionName].statusBreakdown[status] = quantity;
        
        // Add to library status breakdown
        switch (status) {
          case 'ON-LOAN':
            resultsByLibrary[library].statusBreakdown.onLoan += quantity;
            break;
          case 'MISSING':
            resultsByLibrary[library].statusBreakdown.missing += quantity;
            break;
          case 'LOST-ASSUM':
            resultsByLibrary[library].statusBreakdown.lostAssumed += quantity;
            break;
          default:
            if (status !== 'ON-LOAN' && status !== 'MISSING' && status !== 'LOST-ASSUM') {
              resultsByLibrary[library].statusBreakdown.available += quantity;
            } else {
              resultsByLibrary[library].statusBreakdown.other += quantity;
            }
        }
      });

      // Convert to array format
      const libraries = Object.values(resultsByLibrary).map(library => ({
        ...library,
        collections: Object.values(library.collections)
      }));

      return res.status(200).json({
        success: true,
        searchCriteria: { author, title, collection },
        matchingTitles: Array.from(bookTitles),
        matchingAuthors: Array.from(bookAuthors),
        totalQuantity: totalQuantity,
        totalLibraries: libraries.length,
        libraries: libraries,
        lookupTime: new Date().toISOString()
      });

    } catch (err) {
      console.error('PostgreSQL error:', err);
      res.status(500).json({
        error: 'An error occurred while processing availability lookup.',
        details: err.message,
        code: err.code || 'UNKNOWN',
      });
    }
  });

  return router;
};
