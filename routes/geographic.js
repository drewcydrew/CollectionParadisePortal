// Route: /api/geographic
// Manages geographic_locations and location_keywords tables.
// GET endpoints are public; POST/DELETE require session authentication.
//
// Endpoints:
//   GET    /api/geographic/locations              — all locations + keyword counts
//   POST   /api/geographic/locations              — add location { location }
//   DELETE /api/geographic/locations/:location    — delete location (blocked if has keywords)
//   GET    /api/geographic/keywords?location=xxx  — keywords for one location
//   POST   /api/geographic/keywords               — add keyword { location, keyword }
//   POST   /api/geographic/keywords/batch         — bulk add { location, keywords: [...] }
//   DELETE /api/geographic/keywords               — delete one { location, keyword } in body
//   DELETE /api/geographic/keywords/all           — delete all for location (?location=xxx)
//   POST   /api/geographic/reload                 — flush in-memory cache

const express = require('express');

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();

  const CACHE_KEY = 'geo:locations';

  // ---- Auth helper ----
  function requireAuth(req, res) {
    if (!req.session || !req.session.authenticated) {
      res.status(401).json({ error: 'Authentication required' });
      return false;
    }
    return true;
  }

  // ---- GET /locations ----
  // Returns all locations with keyword counts.
  router.get('/locations', async (req, res) => {
    const cached = cache.get(CACHE_KEY);
    if (cached) return res.json(cached);

    try {
      const result = await pool.query(`
        SELECT gl.location,
               COUNT(lk.keyword) AS keyword_count
        FROM geographic_locations gl
        LEFT JOIN location_keywords lk ON gl.location = lk.location
        GROUP BY gl.location
        ORDER BY gl.location
      `);

      const locations = result.rows.map(r => ({
        location: r.location,
        keyword_count: parseInt(r.keyword_count, 10),
      }));

      const data = {
        locations,
        total: locations.reduce((sum, r) => sum + r.keyword_count, 0),
      };

      cache.set(CACHE_KEY, data, 600);
      return res.json(data);
    } catch (err) {
      console.error('[geographic] GET /locations error:', err);
      return res.status(500).json({ error: 'Failed to fetch locations', details: err.message });
    }
  });

  // ---- POST /locations ----
  // Add a new location. Body: { location }
  router.post('/locations', async (req, res) => {
    if (!requireAuth(req, res)) return;

    const location = (req.body.location || '').trim();
    if (!location) {
      return res.status(400).json({ error: 'Location name is required.' });
    }
    if (location.length > 255) {
      return res.status(400).json({ error: 'Location name must be 255 characters or fewer.' });
    }

    try {
      await pool.query(
        'INSERT INTO geographic_locations(location) VALUES ($1)',
        [location]
      );
      cache.del(CACHE_KEY);
      return res.status(201).json({ success: true, location });
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: `Location "${location}" already exists.` });
      }
      console.error('[geographic] POST /locations error:', err);
      return res.status(500).json({ error: 'Failed to add location', details: err.message });
    }
  });

  // ---- DELETE /locations/:location ----
  // Delete a location. Blocked if it still has keywords.
  router.delete('/locations/:location', async (req, res) => {
    if (!requireAuth(req, res)) return;

    const location = decodeURIComponent(req.params.location);

    try {
      const check = await pool.query(
        'SELECT COUNT(*) AS cnt FROM location_keywords WHERE location = $1',
        [location]
      );
      const cnt = parseInt(check.rows[0].cnt, 10);
      if (cnt > 0) {
        return res.status(409).json({
          error: `Cannot delete "${location}" — it still has ${cnt} keyword ${cnt === 1 ? 'entry' : 'entries'}. Remove all keywords first.`,
        });
      }

      const result = await pool.query(
        'DELETE FROM geographic_locations WHERE location = $1',
        [location]
      );
      if (result.rowCount === 0) {
        return res.status(404).json({ error: 'Location not found.' });
      }

      cache.del(CACHE_KEY);
      return res.json({ success: true });
    } catch (err) {
      console.error('[geographic] DELETE /locations/:location error:', err);
      return res.status(500).json({ error: 'Failed to delete location', details: err.message });
    }
  });

  // ---- GET /keywords?location=xxx ----
  // Returns all keywords for a location.
  router.get('/keywords', async (req, res) => {
    const location = (req.query.location || '').trim();
    if (!location) {
      return res.status(400).json({ error: 'location parameter is required.' });
    }

    try {
      const result = await pool.query(
        'SELECT keyword FROM location_keywords WHERE location = $1 ORDER BY keyword',
        [location]
      );
      return res.json({
        location,
        keywords: result.rows.map(r => r.keyword),
        count: result.rows.length,
      });
    } catch (err) {
      console.error('[geographic] GET /keywords error:', err);
      return res.status(500).json({ error: 'Failed to fetch keywords', details: err.message });
    }
  });

  // ---- POST /keywords/batch ----
  // Bulk insert keywords for a location. Body: { location, keywords: [...] }
  // Must be defined BEFORE /keywords to avoid ambiguity.
  router.post('/keywords/batch', async (req, res) => {
    if (!requireAuth(req, res)) return;

    const location = (req.body.location || '').trim();
    const keywords = req.body.keywords;

    if (!location) return res.status(400).json({ error: 'location is required.' });
    if (!Array.isArray(keywords) || keywords.length === 0) {
      return res.status(400).json({ error: 'keywords array is required.' });
    }
    if (keywords.length > 500) {
      return res.status(400).json({ error: 'Cannot import more than 500 keywords at once.' });
    }

    // Validate each keyword
    const cleaned = keywords.map(k => String(k).trim()).filter(k => k.length > 0 && k.length <= 50);
    if (cleaned.length === 0) {
      return res.status(400).json({ error: 'No valid keywords after validation.' });
    }

    try {
      // Use unnest for bulk insert; ON CONFLICT DO NOTHING skips duplicates
      await pool.query(
        `INSERT INTO location_keywords(location, keyword)
         SELECT $1, unnest($2::text[])
         ON CONFLICT DO NOTHING`,
        [location, cleaned]
      );
      cache.del(CACHE_KEY);
      cache.del(KW_MAP_KEY);
      return res.status(201).json({ success: true, inserted: cleaned.length });
    } catch (err) {
      console.error('[geographic] POST /keywords/batch error:', err);
      return res.status(500).json({ error: 'Failed to import keywords', details: err.message });
    }
  });

  // ---- POST /keywords ----
  // Add a single keyword. Body: { location, keyword }
  router.post('/keywords', async (req, res) => {
    if (!requireAuth(req, res)) return;

    const location = (req.body.location || '').trim();
    const keyword  = (req.body.keyword  || '').trim();

    if (!location) return res.status(400).json({ error: 'location is required.' });
    if (!keyword)  return res.status(400).json({ error: 'keyword is required.' });
    if (keyword.length > 50) {
      return res.status(400).json({ error: 'keyword must be 50 characters or fewer.' });
    }

    try {
      await pool.query(
        'INSERT INTO location_keywords(location, keyword) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [location, keyword]
      );
      cache.del(CACHE_KEY);
      cache.del(KW_MAP_KEY);
      return res.status(201).json({ success: true, location, keyword });
    } catch (err) {
      console.error('[geographic] POST /keywords error:', err);
      return res.status(500).json({ error: 'Failed to add keyword', details: err.message });
    }
  });

  // ---- DELETE /keywords/all?location=xxx ----
  // Delete ALL keywords for a location.
  router.delete('/keywords/all', async (req, res) => {
    if (!requireAuth(req, res)) return;

    const location = (req.query.location || '').trim();
    if (!location) return res.status(400).json({ error: 'location parameter is required.' });

    try {
      const result = await pool.query(
        'DELETE FROM location_keywords WHERE location = $1',
        [location]
      );
      cache.del(CACHE_KEY);
      cache.del(KW_MAP_KEY);
      return res.json({ success: true, deleted: result.rowCount });
    } catch (err) {
      console.error('[geographic] DELETE /keywords/all error:', err);
      return res.status(500).json({ error: 'Failed to delete keywords', details: err.message });
    }
  });

  // ---- DELETE /keywords ----
  // Delete one keyword. Body: { location, keyword }
  router.delete('/keywords', async (req, res) => {
    if (!requireAuth(req, res)) return;

    const location = (req.body.location || '').trim();
    const keyword  = (req.body.keyword  || '').trim();

    if (!location || !keyword) {
      return res.status(400).json({ error: 'location and keyword are required.' });
    }

    try {
      const result = await pool.query(
        'DELETE FROM location_keywords WHERE location = $1 AND keyword = $2',
        [location, keyword]
      );
      if (result.rowCount === 0) {
        return res.status(404).json({ error: 'Keyword not found.' });
      }
      cache.del(CACHE_KEY);
      cache.del(KW_MAP_KEY);
      return res.json({ success: true });
    } catch (err) {
      console.error('[geographic] DELETE /keywords error:', err);
      return res.status(500).json({ error: 'Failed to delete keyword', details: err.message });
    }
  });

  // ---- Keyword map for classification ----
  // A flat array of { location, keyword } rows cached separately from the
  // locations list so that editing keywords (which calls cache.del(CACHE_KEY))
  // also invalidates this map.
  const KW_MAP_KEY = 'geo:keywords:flat';

  async function getKeywordMap() {
    const cached = cache.get(KW_MAP_KEY);
    if (cached) return cached;
    const result = await pool.query(
      'SELECT location, keyword FROM location_keywords ORDER BY location, keyword'
    );
    cache.set(KW_MAP_KEY, result.rows, 600);
    return result.rows;
  }

  // ---- GET /classify?barcode=xxx ----
  // Score subjects + title/author/categories against location_keywords and
  // return the best-matching location (or null when no keywords match).
  router.get('/classify', async (req, res) => {
    const barcode = (req.query.barcode || '').trim();
    if (!barcode) return res.status(400).json({ error: 'barcode parameter is required.' });

    try {
      const [bookResult, subjectResult] = await Promise.all([
        pool.query(
          `SELECT item_barcode, catalog_title, catalog_author,
                  item_category1, item_category2, item_category3, geography
           FROM ${TABLES.SEARCHTABLE} WHERE item_barcode = $1`,
          [barcode]
        ),
        pool.query('SELECT subject FROM barcodesearch WHERE item_barcode = $1', [barcode]),
      ]);

      if (bookResult.rows.length === 0) {
        return res.status(404).json({ error: 'Item not found', barcode });
      }

      const book     = bookResult.rows[0];
      const subjects = subjectResult.rows.map(r => r.subject).filter(Boolean);
      const kwMap    = await getKeywordMap();

      if (kwMap.length === 0) {
        return res.json({
          location: null, confidence: 'none',
          matched_keywords: [], match_count: 0,
          stored_geography: book.geography || null,
          subjects, book, query: 'barcode',
        });
      }

      // Text fields searched with lower weight (title, author, categories)
      const textFields = [
        book.catalog_title, book.catalog_author,
        book.item_category1, book.item_category2, book.item_category3,
      ].filter(Boolean).map(t => t.toLowerCase());

      const locationScores   = {};
      const locationMatched  = {}; // location → Set<keyword>

      for (const { location, keyword } of kwMap) {
        const kw = keyword.toLowerCase();
        let score = 0;

        // Subjects: 2 pts each (stop at first matching subject per keyword)
        for (const s of subjects) {
          if (s.toLowerCase().includes(kw)) { score += 2; break; }
        }

        // Title/author/categories: 1 pt (stop at first match)
        for (const t of textFields) {
          if (t.includes(kw)) { score += 1; break; }
        }

        if (score > 0) {
          locationScores[location]  = (locationScores[location]  || 0) + score;
          if (!locationMatched[location]) locationMatched[location] = new Set();
          locationMatched[location].add(keyword);
        }
      }

      let bestLocation = null;
      let bestScore    = 0;
      for (const [loc, score] of Object.entries(locationScores)) {
        if (score > bestScore) { bestScore = score; bestLocation = loc; }
      }

      const confidence      = bestScore >= 4 ? 'high' : bestScore >= 1 ? 'medium' : 'none';
      const matchedKeywords = bestLocation
        ? Array.from(locationMatched[bestLocation] || []).sort()
        : [];

      return res.json({
        location: bestLocation,
        confidence,
        matched_keywords: matchedKeywords,
        match_count: bestScore,
        stored_geography: book.geography || null,
        subjects,
        book,
        query: 'barcode',
      });
    } catch (err) {
      console.error('[geographic] GET /classify error:', err);
      return res.status(500).json({ error: 'Failed to classify geography', details: err.message });
    }
  });

  // ---- PATCH /classify?barcode=xxx ----
  // Save the geography value to bookdatadev. Body: { location }
  // Pass an empty location string to clear the field.
  router.patch('/classify', async (req, res) => {
    if (!requireAuth(req, res)) return;

    const barcode  = (req.query.barcode  || '').trim();
    const location = (req.body.location  !== undefined ? req.body.location : (req.query.location || '')).trim();

    if (!barcode) return res.status(400).json({ error: 'barcode parameter is required.' });

    try {
      const result = await pool.query(
        `UPDATE ${TABLES.SEARCHTABLE} SET geography = $1 WHERE item_barcode = $2`,
        [location || null, barcode]
      );
      if (result.rowCount === 0) {
        return res.status(404).json({ error: 'Item not found.' });
      }
      // Invalidate the details cache so the next page load shows the saved value.
      cache.del(`details:${barcode}`);
      return res.json({ success: true, barcode, location: location || null });
    } catch (err) {
      console.error('[geographic] PATCH /classify error:', err);
      return res.status(500).json({ error: 'Failed to save geography', details: err.message });
    }
  });

  // ---- POST /reload ----
  // Flush in-memory cache (both locations list and keyword map).
  router.post('/reload', async (req, res) => {
    cache.del(CACHE_KEY);
    cache.del(KW_MAP_KEY);
    return res.json({ success: true, message: 'Geographic locations cache cleared.' });
  });

  // ---------------------------------------------------------------------------
  // Background-job store for the calculate-all operation.
  // Each entry: { id, status, force, total, totalChunks, currentChunk,
  //               updated, skipped, startedAt, elapsed_ms, error, message, cancelled }
  // Jobs are removed automatically 10 minutes after they finish.
  // ---------------------------------------------------------------------------
  const geoJobs = {};

  function scheduleGeoJobCleanup(jobId) {
    setTimeout(() => { delete geoJobs[jobId]; }, 600_000);
  }

  /**
   * Core chunk-processing loop. Runs in the background (not awaited by the
   * HTTP handler) so the initial POST can return immediately.
   */
  async function runGeoCalculation(allBarcodes, jobId, CHUNK_SIZE) {
    const job = geoJobs[jobId];

    try {
      // Load keyword map once for the entire job
      const kwMap = await getKeywordMap();

      if (kwMap.length === 0) {
        job.status = 'complete';
        job.elapsed_ms = Date.now() - job.startedAt;
        job.skipped = allBarcodes.length;
        job.message = 'No location keywords defined — nothing to classify.';
        console.log(`[GEO] calculate-all job ${jobId}: no keywords, skipped all`);
        scheduleGeoJobCleanup(jobId);
        return;
      }

      for (let i = 0; i < allBarcodes.length; i += CHUNK_SIZE) {
        if (job.cancelled) {
          job.status = 'cancelled';
          job.elapsed_ms = Date.now() - job.startedAt;
          job.message = `Cancelled after ${job.updated} classified, ${job.skipped} skipped.`;
          console.log(`[GEO] calculate-all job ${jobId}: cancelled`);
          scheduleGeoJobCleanup(jobId);
          return;
        }

        const chunk = allBarcodes.slice(i, i + CHUNK_SIZE);

        // Fetch book data and subjects for this chunk in parallel
        const [bookResult, subjectResult] = await Promise.all([
          pool.query(
            `SELECT item_barcode, catalog_title, catalog_author,
                    item_category1, item_category2, item_category3
             FROM ${TABLES.SEARCHTABLE} WHERE item_barcode = ANY($1::text[])`,
            [chunk]
          ),
          pool.query(
            'SELECT item_barcode, subject FROM barcodesearch WHERE item_barcode = ANY($1::text[])',
            [chunk]
          ),
        ]);

        // Build subject map per barcode
        const subjectsByBarcode = {};
        for (const row of subjectResult.rows) {
          if (!subjectsByBarcode[row.item_barcode]) subjectsByBarcode[row.item_barcode] = [];
          if (row.subject) subjectsByBarcode[row.item_barcode].push(row.subject);
        }

        const toUpdate = [];
        let chunkSkipped = 0;

        for (const book of bookResult.rows) {
          const subjects = subjectsByBarcode[book.item_barcode] || [];
          const textFields = [
            book.catalog_title, book.catalog_author,
            book.item_category1, book.item_category2, book.item_category3,
          ].filter(Boolean).map(t => t.toLowerCase());

          const locationScores = {};

          for (const { location, keyword } of kwMap) {
            const kw = keyword.toLowerCase();
            let score = 0;

            for (const s of subjects) {
              if (s.toLowerCase().includes(kw)) { score += 2; break; }
            }
            for (const t of textFields) {
              if (t.includes(kw)) { score += 1; break; }
            }

            if (score > 0) {
              locationScores[location] = (locationScores[location] || 0) + score;
            }
          }

          let bestLocation = null;
          let bestScore = 0;
          for (const [loc, score] of Object.entries(locationScores)) {
            if (score > bestScore) { bestScore = score; bestLocation = loc; }
          }

          if (bestLocation) {
            toUpdate.push({ barcode: book.item_barcode, location: bestLocation });
          } else {
            chunkSkipped++;
          }
        }

        job.skipped += chunkSkipped;

        if (toUpdate.length > 0) {
          const valuePlaceholders = toUpdate
            .map((_, idx) => `($${idx * 2 + 1}::text, $${idx * 2 + 2}::text)`)
            .join(', ');
          const flatValues = toUpdate.flatMap(r => [r.barcode, r.location]);

          await pool.query(
            `UPDATE ${TABLES.SEARCHTABLE} SET geography = v.geography
             FROM (VALUES ${valuePlaceholders}) AS v(item_barcode, geography)
             WHERE ${TABLES.SEARCHTABLE}.item_barcode = v.item_barcode`,
            flatValues
          );

          job.updated += toUpdate.length;
        }

        job.currentChunk = Math.floor(i / CHUNK_SIZE) + 1;
        job.elapsed_ms = Date.now() - job.startedAt;
        console.log(`[GEO] calculate-all job ${jobId}: chunk ${job.currentChunk}/${job.totalChunks} — ${job.updated} updated`);
      }

      // Flush libraryData cache entries so the table reloads with fresh geography values
      if (job.updated > 0) {
        const allKeys = cache.keys();
        const libraryDataKeys = allKeys.filter(k => k.startsWith('libraryData:/libraryData/top-turnover'));
        if (libraryDataKeys.length > 0) {
          cache.del(libraryDataKeys);
          console.log(`[GEO] calculate-all: evicted ${libraryDataKeys.length} libraryData cache entries`);
        }
      }

      job.status = 'complete';
      job.currentChunk = job.totalChunks;
      job.elapsed_ms = Date.now() - job.startedAt;
      job.message = `Processed ${job.total} items: ${job.updated} classified, ${job.skipped} skipped.`;
      console.log(`[GEO] calculate-all job ${jobId}: finished — ${job.updated} updated, ${job.skipped} skipped in ${job.elapsed_ms}ms`);
      scheduleGeoJobCleanup(jobId);

    } catch (err) {
      console.error(`[GEO] calculate-all job ${jobId} error:`, err);
      job.status = 'error';
      job.elapsed_ms = Date.now() - job.startedAt;
      job.error = err.message;
      job.message = `Failed after ${job.updated} classified: ${err.message}`;
      scheduleGeoJobCleanup(jobId);
    }
  }

  /**
   * POST /api/geographic/calculate-all
   * Starts a background geography classification job and returns immediately
   * with a jobId. Progress can be tracked via GET /calculate-all/status.
   */
  router.post('/calculate-all', async (req, res) => {
    const force = req.query.force === 'true' || req.body?.force === true;

    // Reject if a job is already running
    const running = Object.values(geoJobs).find(j => j.status === 'running');
    if (running) {
      return res.status(409).json({
        error: 'A geography calculation is already in progress.',
        jobId: running.id,
        status: running.status,
        currentChunk: running.currentChunk,
        totalChunks: running.totalChunks,
      });
    }

    try {
      const barcodeRes = await pool.query(
        force
          ? `SELECT item_barcode FROM ${TABLES.SEARCHTABLE}`
          : `SELECT item_barcode FROM ${TABLES.SEARCHTABLE} WHERE geography IS NULL OR geography = ''`
      );
      const allBarcodes = barcodeRes.rows.map(r => r.item_barcode);
      const total = allBarcodes.length;
      const CHUNK_SIZE = 500;

      if (total === 0) {
        return res.json({
          jobId: null,
          status: 'complete',
          total: 0,
          totalChunks: 0,
          updated: 0,
          skipped: 0,
          elapsed_ms: 0,
          message: force
            ? 'No items found in the collection.'
            : 'All items already have geographic classifications.',
        });
      }

      const jobId = `geo-${Date.now()}`;
      const totalChunks = Math.ceil(total / CHUNK_SIZE);
      geoJobs[jobId] = {
        id: jobId,
        status: 'running',
        force,
        total,
        totalChunks,
        currentChunk: 0,
        updated: 0,
        skipped: 0,
        startedAt: Date.now(),
        elapsed_ms: 0,
        error: null,
        message: null,
        cancelled: false,
      };

      console.log(`[GEO] calculate-all job ${jobId}: started — ${total} ${force ? 'total' : 'unclassified'} items, ${totalChunks} chunks`);

      // Always reload the keyword map so any edits since last run are picked up
      cache.del(KW_MAP_KEY);

      // Fire and forget
      runGeoCalculation(allBarcodes, jobId, CHUNK_SIZE).catch(err => {
        console.error(`[GEO] Unhandled runGeoCalculation error for job ${jobId}:`, err);
      });

      return res.json({ jobId, status: 'started', total, totalChunks });

    } catch (err) {
      console.error('[GEO] calculate-all startup error:', err);
      return res.status(500).json({ error: 'Failed to start geography calculation.', details: err.message });
    }
  });

  /**
   * GET /api/geographic/calculate-all/status?jobId=geo-xxx
   * Returns the current state of a background calculation job.
   */
  router.get('/calculate-all/status', (req, res) => {
    const { jobId } = req.query;
    if (!jobId) {
      return res.status(400).json({ error: 'jobId query parameter is required.' });
    }
    const job = geoJobs[jobId];
    if (!job) {
      return res.status(404).json({ error: 'Job not found. It may have completed and been cleaned up.', jobId });
    }
    return res.json({
      jobId:        job.id,
      status:       job.status,
      force:        job.force,
      total:        job.total,
      totalChunks:  job.totalChunks,
      currentChunk: job.currentChunk,
      updated:      job.updated,
      skipped:      job.skipped,
      elapsed_ms:   job.elapsed_ms,
      error:        job.error,
      message:      job.message,
    });
  });

  /**
   * POST /api/geographic/calculate-all/cancel
   * Requests cancellation of a running job. The loop stops after the current chunk.
   */
  router.post('/calculate-all/cancel', (req, res) => {
    const jobId = req.body?.jobId || req.query.jobId;
    if (!jobId) {
      return res.status(400).json({ error: 'jobId is required.' });
    }
    const job = geoJobs[jobId];
    if (!job) {
      return res.status(404).json({ error: 'Job not found.', jobId });
    }
    if (job.status !== 'running') {
      return res.status(400).json({ error: `Job is not running (status: ${job.status}).`, jobId });
    }
    job.cancelled = true;
    return res.json({ success: true, message: 'Cancellation requested.', jobId });
  });

  return router;
};
