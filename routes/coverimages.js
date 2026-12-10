// GET /api/coverimages?isbn=...&size=small|medium|large
// Legacy type=SC.GIF|MC.GIF|LC.GIF and meta=true remain supported.
const express = require('express');
const https = require('https');
const sharp = require('sharp');

function resolveCoverType(query) {
  const sizeMap = { small: 'SC.GIF', medium: 'MC.GIF', large: 'LC.GIF' };
  const size = typeof query.size === 'string' ? query.size.trim().toLowerCase() : '';
  if (sizeMap[size]) return sizeMap[size];
  if (typeof query.type === 'string' && query.type.trim()) return query.type.trim();
  return 'LC.GIF';
}

function proxyCoverImage(res, isbn, type, metaRequested = false, get = https.get) {
  const syndeticsUrl = `https://syndetics.com/index.aspx?isbn=${encodeURIComponent(isbn)}/${encodeURIComponent(type)}`;
  console.log(`Cover image proxy request: ${syndeticsUrl}${metaRequested ? ' [meta]' : ''}`);
  let timedOut = false;
  const proxyReq = get(syndeticsUrl, (proxyRes) => {
    const contentType = proxyRes.headers['content-type'];
    const isSuccess = proxyRes.statusCode >= 200 && proxyRes.statusCode < 300;
    const isImage = typeof contentType === 'string' && contentType.toLowerCase().startsWith('image/');
    if (!isSuccess || !isImage) {
      proxyRes.resume();
      if (!res.headersSent && !res.destroyed) {
        res.status(502).json({
          error: 'Syndetics did not return a valid image',
          error_code: 'INVALID_COVER_IMAGE',
          statusCode: proxyRes.statusCode,
          contentType: contentType || null
        });
      }
      return;
    }

    proxyRes.on('error', (error) => {
      console.error('Cover image stream error:', error.message);
      if (!res.headersSent && !res.destroyed) {
        res.status(502).json({ error: 'Failed to retrieve cover image from Syndetics', details: error.message });
      } else if (!res.destroyed) {
        res.destroy(error);
      }
    });

    if (metaRequested) {
      const chunks = [];
      proxyRes.on('data', chunk => chunks.push(chunk));
      proxyRes.on('end', async () => {
        try {
          const imageBuffer = Buffer.concat(chunks);
          const metadata = await sharp(imageBuffer).metadata();
          if (res.destroyed) return;
          res.status(200).json({
            isbn: String(isbn), type: String(type), format: metadata.format || null,
            width: metadata.width || null, height: metadata.height || null,
            size: imageBuffer.length, contentType: contentType || null, source: syndeticsUrl
          });
        } catch (error) {
          console.error('Cover image metadata extraction failed:', error.message);
          if (!res.headersSent && !res.destroyed) {
            res.status(502).json({
              error: 'Failed to read cover image dimensions',
              error_code: 'INVALID_COVER_IMAGE_METADATA', details: error.message
            });
          }
        }
      });
      return;
    }

    res.status(proxyRes.statusCode);
    res.setHeader('Content-Type', contentType);
    proxyRes.pipe(res);
  });

  proxyReq.on('error', (error) => {
    if (timedOut) return;
    console.error('Cover image proxy error:', error.message);
    if (!res.headersSent && !res.destroyed) {
      res.status(502).json({ error: 'Failed to retrieve cover image from Syndetics', details: error.message });
    } else if (!res.destroyed) {
      res.destroy(error);
    }
  });
  proxyReq.setTimeout(10000, () => {
    timedOut = true;
    if (!res.headersSent && !res.destroyed) {
      res.status(504).json({ error: 'Cover image request timed out' });
    } else if (!res.destroyed) {
      res.destroy();
    }
    proxyReq.destroy();
  });
  res.once('close', () => {
    if (!res.writableFinished) proxyReq.destroy();
  });
}

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();
  router.get('/', (req, res) => {
    if (!req.query.isbn) {
      return res.status(400).json({
        error: 'Missing required parameter: isbn',
        usage: '/api/coverimages?isbn=9781444832495',
        types: 'Optional query params: &size=small|medium|large or &type=SC.GIF|MC.GIF|LC.GIF. Default is large.'
      });
    }
    const metaRequested = ['true', '1', 'yes', 'y', 'on'].includes(String(req.query.meta || '').toLowerCase());
    proxyCoverImage(res, String(req.query.isbn), resolveCoverType(req.query), metaRequested);
  });
  return router;
};

module.exports.resolveCoverType = resolveCoverType;
module.exports.proxyCoverImage = proxyCoverImage;
