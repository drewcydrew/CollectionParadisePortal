const express = require('express');
const { performance } = require('node:perf_hooks');
const { lookupTitle } = require('../lib/hartog-supplier');

const MAX_TITLES = 50;
const MAX_TITLE_LENGTH = 300;
const MAX_CONCURRENT_LOOKUPS = 5;

function normalizeTitles(titles) {
  if (!Array.isArray(titles) || titles.length === 0) {
    return { error: '"titles" must be a non-empty array.' };
  }

  if (titles.length > MAX_TITLES) {
    return { error: `A maximum of ${MAX_TITLES} titles is allowed.` };
  }

  const normalized = [];
  for (let index = 0; index < titles.length; index += 1) {
    const title = titles[index];
    if (typeof title !== 'string' || !title.trim() || title.trim().length > MAX_TITLE_LENGTH) {
      return {
        error: `Every title must be a non-empty string of at most ${MAX_TITLE_LENGTH} characters.`,
        invalidIndexes: [index],
      };
    }
    normalized.push(title.trim());
  }

  return { titles: normalized };
}

module.exports = function(pool, TABLES, cache, fetchImpl = globalThis.fetch) {
  const router = express.Router();

  const estimate = async (titles, res) => {
    const startedAt = performance.now();
    const normalized = normalizeTitles(titles);
    if (normalized.error) {
      return res.status(400).json({
        detail: normalized.error,
        ...(normalized.invalidIndexes ? { invalidIndexes: normalized.invalidIndexes } : {}),
      });
    }

    try {
      const items = [];
      for (let index = 0; index < normalized.titles.length; index += MAX_CONCURRENT_LOOKUPS) {
        const batch = normalized.titles.slice(index, index + MAX_CONCURRENT_LOOKUPS);
        items.push(...await Promise.all(batch.map(title => lookupTitle(title, fetchImpl))));
      }
      return res.json({
        currency: 'AUD',
        items,
        executionTimeMs: Math.max(0, Math.round(performance.now() - startedAt)),
      });
    } catch (error) {
      console.error('[Supplier estimate] Harry Hartog lookup failed:', error);
      return res.status(502).json({ detail: 'Supplier price lookup failed.' });
    }
  };

  router.get('/', (req, res) => {
    if (req.query.titles !== undefined && req.query.title !== undefined) {
      return res.status(400).json({ detail: 'Use either "titles" or "title" query parameters, not both.' });
    }

    const pluralQuery = req.query.titles !== undefined;
    const queryValue = pluralQuery ? req.query.titles : req.query.title;
    const queryValues = queryValue === undefined
      ? []
      : (Array.isArray(queryValue) ? queryValue : [queryValue]);
    const titles = pluralQuery
      ? queryValues.flatMap(value => String(value).split(','))
      : queryValues.map(String);
    return estimate(titles, res);
  });

  router.post('/', (req, res) => estimate(req.body?.titles, res));

  return router;
};
