const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  const TABLE = TABLES.SEARCHTABLE;

  /**
   * Helper: run the availability query for a single search entry and return
   * the structured result object (or an error object).
   */
  async function lookupOne(entry, index) {
    let { author, title, collection } = entry;

    // Validate – at least one parameter required
    if (!author && !title && !collection) {
      return {
        index,
        entry,
        success: false,
        error: 'Missing required parameters. Provide at least author, title, or collection.'
      };
    }

    // Strip commas from author
    if (author && typeof author === 'string') {
      author = author.replace(/,/g, '').trim();
    }

    // Build WHERE conditions
    const conditions = [];
    const params = [];
    let paramIndex = 1;

    if (author && typeof author === 'string') {
      const authorParts = author.split(' ').filter(Boolean);
      if (authorParts.length >= 2) {
        const firstname = authorParts.slice(0, authorParts.length - 1).join(' ');
        const lastname = authorParts[authorParts.length - 1];
        conditions.push(
          `(catalog_author ILIKE $${paramIndex} OR catalog_author ILIKE $${paramIndex + 1} OR catalog_author ILIKE $${paramIndex + 2})`
        );
        params.push(`%${firstname} ${lastname}%`); // "firstname lastname"
        params.push(`%${lastname}, ${firstname}%`); // "lastname, firstname"
        params.push(`%${lastname}%`);               // just last name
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
      return {
        index,
        entry,
        success: false,
        error: 'No items found with the provided search criteria',
        searchCriteria: { author, title, collection }
      };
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

      if (!resultsByLibrary[library].collections[collectionName]) {
        resultsByLibrary[library].collections[collectionName] = {
          collection: collectionName,
          totalQuantity: 0,
          statusBreakdown: {}
        };
      }

      resultsByLibrary[library].collections[collectionName].totalQuantity += quantity;
      resultsByLibrary[library].collections[collectionName].statusBreakdown[status] = quantity;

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
          resultsByLibrary[library].statusBreakdown.available += quantity;
      }
    });

    const libraries = Object.values(resultsByLibrary).map(library => ({
      ...library,
      collections: Object.values(library.collections)
    }));

    return {
      index,
      entry,
      success: true,
      searchCriteria: { author, title, collection },
      matchingTitles: Array.from(bookTitles),
      matchingAuthors: Array.from(bookAuthors),
      totalQuantity,
      totalLibraries: libraries.length,
      libraries
    };
  }

  // POST /api/availabilityLookupBatch
  // Body: { entries: [{ author?, title?, collection? }, ...] }
  router.post('/', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }

    try {
      const { entries } = req.body;

      if (!Array.isArray(entries) || entries.length === 0) {
        return res.status(400).json({
          error: 'Request body must include a non-empty "entries" array.',
          usage: {
            method: 'POST',
            body: {
              entries: [
                { author: 'Fitzgerald', title: 'Great Gatsby' },
                { author: 'Orwell', collection: 'GENERAL' },
                { title: '1984' }
              ]
            }
          }
        });
      }

      const MAX_ENTRIES = 100;
      if (entries.length > MAX_ENTRIES) {
        return res.status(400).json({
          error: `Too many entries. Maximum allowed per request is ${MAX_ENTRIES}.`
        });
      }

      console.log(`Batch availability lookup: ${entries.length} entries`);

      // Run all lookups in parallel
      const results = await Promise.all(
        entries.map((entry, index) => lookupOne(entry, index))
      );

      const successCount = results.filter(r => r.success).length;
      const failureCount = results.length - successCount;

      return res.status(200).json({
        success: true,
        totalEntries: entries.length,
        successCount,
        failureCount,
        lookupTime: new Date().toISOString(),
        results
      });

    } catch (err) {
      console.error('PostgreSQL error (batch):', err);
      res.status(500).json({
        error: 'An error occurred while processing the batch availability lookup.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  return router;
};
