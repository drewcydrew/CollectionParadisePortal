// Route: /api/coverimagebybarcode
// Looks up the ISBN for a given barcode, then proxies the Syndetics cover image.
// No CORS headers are added to the response.
//
// Usage:
//   /api/coverimagebybarcode?barcode=30610000012345
//   /api/coverimagebybarcode?barcode=30610000012345&type=MC.GIF
//
// Syndetics image types:
//   SC.GIF  - small cover
//   MC.GIF  - medium cover
//   LC.GIF  - large cover (default)

const https = require('https');
const http = require('http');
const express = require('express');

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();

  router.get('/', async (req, res) => {
    const { barcode, type = 'LC.GIF' } = req.query;

    if (!barcode) {
      return res.status(400).json({
        error: 'Missing required parameter: barcode',
        usage: '/api/coverimagebybarcode?barcode=30610000012345',
        types: 'Optional &type= parameter: SC.GIF (small), MC.GIF (medium), LC.GIF (large, default)'
      });
    }

    try {
      // Look up the ISBN from isbndata using the barcode (same approach as resultsnew)
      const isbnQuery = `
        SELECT bib_marc_isbn
        FROM ${TABLES.ISBNTABLE}
        WHERE item_barcode = $1
        LIMIT 1
      `;
      const isbnResult = await pool.query(isbnQuery, [barcode]);

      if (isbnResult.rows.length === 0 || !isbnResult.rows[0].bib_marc_isbn) {
        return res.status(404).json({
          error: 'No ISBN found for the provided barcode',
          barcode
        });
      }

      const isbn = isbnResult.rows[0].bib_marc_isbn;
      console.log(`Cover image by barcode: barcode=${barcode} → isbn=${isbn}`);

      const syndeticsUrl = `https://syndetics.com/index.aspx?isbn=${encodeURIComponent(isbn)}/${encodeURIComponent(type)}`;
      console.log(`Proxying cover image: ${syndeticsUrl}`);

      const protocol = syndeticsUrl.startsWith('https') ? https : http;

      const proxyReq = protocol.get(syndeticsUrl, (proxyRes) => {
        res.status(proxyRes.statusCode);

        const contentType = proxyRes.headers['content-type'];
        if (contentType) {
          res.setHeader('Content-Type', contentType);
        }

        // Pipe image data directly — no CORS headers added
        proxyRes.pipe(res);
      });

      proxyReq.on('error', (err) => {
        console.error('Cover image proxy error:', err.message);
        res.status(502).json({
          error: 'Failed to retrieve cover image from Syndetics',
          details: err.message
        });
      });

      proxyReq.setTimeout(10000, () => {
        proxyReq.destroy();
        res.status(504).json({ error: 'Cover image request timed out' });
      });

    } catch (err) {
      console.error('Error in coverimagebybarcode:', err);
      res.status(500).json({
        error: 'An error occurred while looking up the barcode.',
        details: err.message
      });
    }
  });

  return router;
};
