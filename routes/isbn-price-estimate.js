const express = require('express');
const { performance } = require('node:perf_hooks');
const { lookupBooktopiaPrice, parsePriceEntry } = require('../lib/booktopia-price');

const MAX_ITEMS = 50;
const LOOKUP_CONCURRENCY = 5;

function shapeUnpricedItem(entry, lookupStatus, purchaseLink = null, lookupMessage = null, title = null, author = null) {
  return {
    isbn: entry.isbn,
    title: title || entry.title,
    author: author || entry.author,
    lookupStatus,
    purchaseLinks: purchaseLink ? [purchaseLink] : [],
    confidence: 0,
    justification: lookupMessage || 'No exact Booktopia price was verified for this ISBN.',
    ...(lookupMessage && lookupStatus === 'error' ? { lookupMessage } : {}),
    ...(entry.requestedFormat ? { format: entry.requestedFormat } : {}),
  };
}

function shapeBooktopiaItem(result) {
  const { entry, lookupStatus, purchaseLink, title, author, priceAUD } = result;
  if (lookupStatus !== 'verified') {
    return shapeUnpricedItem(
      entry,
      lookupStatus,
      purchaseLink,
      lookupStatus === 'price_unavailable'
        ? 'The exact ISBN was found on Booktopia, but no current AUD price was listed.'
        : null,
      title,
      author
    );
  }

  return {
    isbn: entry.isbn,
    title,
    author,
    lookupStatus: 'verified',
    estimatedPriceAUD: priceAUD,
    purchaseLinks: [purchaseLink],
    confidence: 1,
    justification: 'Current AUD price verified on the Booktopia product page for the exact ISBN.',
    ...(entry.requestedFormat ? { format: entry.requestedFormat } : {}),
  };
}

async function mapWithConcurrency(entries, concurrency, callback) {
  const results = new Array(entries.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, entries.length) }, async () => {
    while (nextIndex < entries.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await callback(entries[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

module.exports = function(pool, TABLES, cache, fetchPage = globalThis.fetch) {
  const router = express.Router();

  const estimatePrices = async (entriesInput, res) => {
    const startedAt = performance.now();
    if (!Array.isArray(entriesInput) || entriesInput.length === 0) {
      return res.status(400).json({ detail: '"items" must be a non-empty array.' });
    }
    if (entriesInput.length > MAX_ITEMS) {
      return res.status(400).json({ detail: `A maximum of ${MAX_ITEMS} items is allowed.` });
    }

    const entries = entriesInput.map(parsePriceEntry);
    const invalidIndexes = entries.reduce((indexes, entry, index) => {
      if (!entry) indexes.push(index);
      return indexes;
    }, []);
    if (invalidIndexes.length > 0) {
      return res.status(400).json({
        detail: 'Each item must contain a valid ISBN and, when supplied as an object, a title and author.',
        invalidIndexes,
      });
    }
    if (typeof fetchPage !== 'function') {
      return res.status(503).json({ detail: 'Booktopia price lookup is unavailable in this runtime.' });
    }

    const lookupPromises = new Map();
    const items = await mapWithConcurrency(entries, LOOKUP_CONCURRENCY, async entry => {
      const key = `${entry.isbn}|${entry.title || ''}|${entry.author || ''}`;
      if (!lookupPromises.has(key)) {
        lookupPromises.set(key, lookupBooktopiaPrice(entry, fetchPage).then(shapeBooktopiaItem).catch(error => {
          console.error(`[ISBN price estimate] Booktopia lookup failed for ${entry.isbn}:`, error);
          return shapeUnpricedItem(
            entry,
            'error',
            null,
            'Booktopia could not be reached or its product data could not be read; no price was returned.'
          );
        }));
      }
      return lookupPromises.get(key);
    });

    const pricedItems = items.filter(item => Number.isFinite(item.estimatedPriceAUD));
    const totalEstimatedPriceCents = pricedItems.reduce((total, item) => {
      return total + Math.round(item.estimatedPriceAUD * 100);
    }, 0);
    if (!Number.isSafeInteger(totalEstimatedPriceCents)) {
      return res.status(500).json({ detail: 'The verified Booktopia price total exceeds the supported range.' });
    }

    const partialTotal = pricedItems.length !== items.length;
    return res.json({
      currency: 'AUD',
      items,
      pricedItemCount: pricedItems.length,
      totalItemCount: items.length,
      totalEstimatedPriceAUD: totalEstimatedPriceCents / 100,
      partialTotal,
      disclaimer: partialTotal
        ? 'Partial total: only items with a verified exact-ISBN Booktopia price are included. Prices may change.'
        : 'Prices are listed by Booktopia for ISBN-verified editions and may change.',
      executionTimeMs: Math.max(0, Math.round(performance.now() - startedAt)),
    });
  };

  router.get('/', async (req, res) => {
    if (req.query.isbns !== undefined && req.query.isbn !== undefined) {
      return res.status(400).json({ detail: 'Use either "isbns" or "isbn" query parameters, not both.' });
    }
    const queryValue = req.query.isbns !== undefined ? req.query.isbns : req.query.isbn;
    const entries = queryValue === undefined
      ? []
      : (Array.isArray(queryValue) ? queryValue : [queryValue])
        .flatMap(value => String(value).split(','));
    return estimatePrices(entries, res);
  });

  router.post('/', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (body.items !== undefined && body.isbns !== undefined) {
      return res.status(400).json({ detail: 'Use either "items" or "isbns", not both.' });
    }
    return estimatePrices(body.items !== undefined ? body.items : body.isbns, res);
  });

  return router;
};
