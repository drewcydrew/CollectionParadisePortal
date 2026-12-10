// GET /api/coverimagebyname?title=The%20Hobbit&size=small
// Resolves the title using book metadata, then streams its Syndetics cover.
const express = require('express');
const { lookupTitleMetadata } = require('./book-metadata');
const { proxyCoverImage, resolveCoverType } = require('./coverimages');

const MAX_ACTIVE = 4;
const MAX_WAITING = 100;

module.exports = function(pool, TABLES, cache, dependencies = {}) {
  const router = express.Router();
  const lookup = dependencies.lookup || lookupTitleMetadata;
  const proxy = dependencies.proxy || proxyCoverImage;
  const pendingLookups = new Map();
  const waiting = [];
  let active = 0;

  function drain() {
    while (active < MAX_ACTIVE && waiting.length) {
      const task = waiting.shift();
      if (task.res.destroyed) continue;
      active += 1;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        active -= 1;
        drain();
      };
      let resolvingMetadata = true;
      task.res.once('finish', () => { if (!resolvingMetadata) release(); });
      task.res.once('close', () => { if (!resolvingMetadata) release(); });
      task.run(() => {
        resolvingMetadata = false;
        if (task.res.destroyed || task.res.writableFinished) release();
      });
    }
  }

  router.get('/', (req, res) => {
    const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    if (!title) {
      return res.status(400).json({ error: 'A non-empty title is required', usage: '/api/coverimagebyname?title=The%20Hobbit' });
    }
    if (waiting.length >= MAX_WAITING) {
      return res.status(503).json({ error: 'Too many cover image requests; please retry' });
    }

    const task = {
      res,
      run: async (metadataFinished) => {
        try {
          const key = title.toLowerCase();
          let promise = pendingLookups.get(key);
          if (!promise) {
            promise = Promise.resolve().then(() => lookup(title, cache));
            pendingLookups.set(key, promise);
            const clearPending = () => {
              if (pendingLookups.get(key) === promise) pendingLookups.delete(key);
            };
            promise.then(clearPending, clearPending);
          }
          const result = await promise;
          metadataFinished();
          if (res.destroyed) return;
          const isbn = result && result.found && result.data && result.data.isbn;
          if (typeof isbn !== 'string' || !isbn.trim()) {
            return res.status(404).json({ error: 'No ISBN found for the provided title', title });
          }
          proxy(res, isbn.trim(), resolveCoverType(req.query));
        } catch (error) {
          metadataFinished();
          console.error('Cover image by title error:', error);
          if (!res.headersSent && !res.destroyed) {
            res.status(502).json({ error: 'Failed to retrieve cover image by title', details: error.message });
          } else if (!res.destroyed) {
            res.destroy(error);
          }
        }
      }
    };
    waiting.push(task);
    res.once('close', () => {
      const index = waiting.indexOf(task);
      if (index >= 0) waiting.splice(index, 1);
    });
    drain();
  });
  return router;
};
