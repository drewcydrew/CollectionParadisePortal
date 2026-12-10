const express = require('express');
const { buildReaderProfileEvidence } = require('../lib/reader-profile-evidence');

const CACHE_TTL_SECONDS = 300;

function parseCodes(value) {
  if (value === undefined || value === null || value === '') return [];
  const parts = Array.isArray(value) ? value : String(value).split(',');
  return [...new Set(parts.map(part => String(part).trim().toLowerCase()).filter(Boolean))];
}

// GET /api/reader-profile-evidence?collectionCode=a,b&libraryCode=x&topTitleCount=100&topAuthorCount=25&recentMonths=24&sections=totals,distributions
module.exports = function(pool, TABLES, cache) {
  const router = express.Router();

  router.get('/', async (req, res) => {
    const collectionCodes = parseCodes(req.query.collectionCode);
    const libraryCodes = parseCodes(req.query.libraryCode);
    if (collectionCodes.length === 0) {
      return res.status(400).json({ error: 'collectionCode is required.' });
    }
    if ([...collectionCodes, ...libraryCodes].some(code => code.length > 50)) {
      return res.status(400).json({ error: 'Code values must be 50 characters or fewer.' });
    }
    const sections = parseCodes(req.query.sections);

    const cacheKey = `reader-profile-evidence:${JSON.stringify({
      collectionCodes,
      libraryCodes,
      topTitleCount: req.query.topTitleCount,
      topAuthorCount: req.query.topAuthorCount,
      recentMonths: req.query.recentMonths
    })}`;

    try {
      let evidence = cache && cache.get(cacheKey);
      if (!evidence) {
        evidence = await buildReaderProfileEvidence(pool, TABLES, {
          collectionCodes,
          libraryCodes,
          topTitleCount: req.query.topTitleCount,
          topAuthorCount: req.query.topAuthorCount,
          recentMonths: req.query.recentMonths
        });
        if (cache) cache.set(cacheKey, evidence, CACHE_TTL_SECONDS);
      }

      if (sections.length > 0) {
        const picked = { scope: evidence.scope, warnings: evidence.warnings };
        for (const section of Object.keys(evidence)) {
          if (sections.includes(section.toLowerCase())) picked[section] = evidence[section];
        }
        return res.json(picked);
      }
      return res.json(evidence);
    } catch (error) {
      console.error('reader-profile-evidence error:', error);
      return res.status(500).json({ error: 'Could not build reader profile evidence.' });
    }
  });

  return router;
};
