const express = require('express');
const fs = require('fs');
const path = require('path');

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();

  const FILES_DIR = path.join(__dirname, '..', 'public', 'catalogue-files');

  // List all HTML files in public/catalogue-files/
  router.get('/files', (req, res) => {
    if (!fs.existsSync(FILES_DIR)) {
      return res.json({ files: [] });
    }

    try {
      const files = fs.readdirSync(FILES_DIR)
        .filter(f => f.toLowerCase().endsWith('.html'))
        .map(filename => {
          const stat = fs.statSync(path.join(FILES_DIR, filename));
          return {
            filename,
            size: stat.size,
            modified: stat.mtime.toISOString(),
            url: `/catalogue-files/${encodeURIComponent(filename)}`
          };
        })
        .sort((a, b) => new Date(b.modified) - new Date(a.modified));

      res.json({ files });
    } catch (err) {
      console.error('Error listing catalogue files:', err);
      res.status(500).json({ error: 'Failed to list files' });
    }
  });

  return router;
};
