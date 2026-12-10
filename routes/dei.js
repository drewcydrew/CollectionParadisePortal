// Route: /api/dei
// Manage DEI categories and keywords.
// Schema:
//   dei_categories(id serial primary key, name varchar(255) not null)
//   dei_keywords(id serial primary key, category_id integer not null, keyword varchar(255) not null)

const express = require('express');

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();

  const CATEGORY_LIST_KEY = 'dei:categories:list';
  const KEYWORD_LIST_PREFIX = 'dei:keywords:';
  const BOOKS_CACHE_PREFIX = 'dei:books:';
  const CLASSIFY_CACHE_PREFIX = 'dei:classify:';

  function requireAuth(req, res) {
    if (!req.session || !req.session.authenticated) {
      res.status(401).json({ error: 'Authentication required' });
      return false;
    }
    return true;
  }

  function parsePositiveInt(value) {
    const parsed = parseInt(String(value), 10);
    if (!Number.isInteger(parsed) || parsed <= 0) return null;
    return parsed;
  }

  function invalidateAllDeiCache() {
    if (!cache) return;

    cache.del(CATEGORY_LIST_KEY);

    const keys = cache.keys();
    const keywordKeys = keys.filter(k => k.startsWith(KEYWORD_LIST_PREFIX));
    if (keywordKeys.length > 0) {
      cache.del(keywordKeys);
    }
  }

  function invalidateCategoryKeywordsCache(categoryId) {
    if (!cache) return;
    cache.del(CATEGORY_LIST_KEY);
    cache.del(`${KEYWORD_LIST_PREFIX}${categoryId}`);
  }

  function invalidateClassifyCaches() {
    if (!cache) return;
    cache.del(`${KEYWORD_LIST_PREFIX}map`);
    const keys = cache.keys();
    const classifyKeys = keys.filter(k => k.startsWith(CLASSIFY_CACHE_PREFIX));
    if (classifyKeys.length > 0) {
      cache.del(classifyKeys);
    }
  }

  function invalidateBarcodeCaches(barcode) {
    if (!cache || !barcode) return;
    cache.del(`details:${barcode}`);
    cache.del(`${BOOKS_CACHE_PREFIX}${barcode}`);
    cache.del(`${CLASSIFY_CACHE_PREFIX}${barcode}`);
  }

  function normalizeText(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/[.,;:!?]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function confidenceFromScore(score) {
    if (score >= 4) return 'high';
    if (score >= 2) return 'medium';
    return 'low';
  }

  async function fetchStoredCategoriesForBarcode(barcode) {
    const result = await pool.query(
      `SELECT c.id AS category_id,
              b.dei_category AS category
         FROM dei_books b
         LEFT JOIN dei_categories c ON c.name = b.dei_category
        WHERE b.barcode = $1
        ORDER BY LOWER(b.dei_category), b.dei_category`,
      [barcode]
    );

    return result.rows.map(r => ({
      category_id: r.category_id,
      category: r.category,
    }));
  }

  async function fetchItemForClassification(barcode) {
    const result = await pool.query(
      `SELECT item_barcode,
              catalog_title,
              catalog_author,
              item_category1,
              item_category2,
              item_category3
         FROM ${TABLES.SEARCHTABLE}
        WHERE item_barcode = $1
        LIMIT 1`,
      [barcode]
    );
    return result.rows[0] || null;
  }

  async function fetchSubjectsForBarcode(barcode) {
    const result = await pool.query(
      `SELECT subject
         FROM barcodesearch
        WHERE item_barcode = $1
          AND subject IS NOT NULL`,
      [barcode]
    );

    return result.rows
      .map(r => String(r.subject || '').trim())
      .filter(Boolean);
  }

  async function fetchDeiKeywordMap() {
    const cacheKey = `${KEYWORD_LIST_PREFIX}map`;
    const cached = cache.get(cacheKey);
    if (cached) return cached;

    const result = await pool.query(
      `SELECT c.id AS category_id,
              c.name AS category,
              k.keyword
         FROM dei_keywords k
         INNER JOIN dei_categories c ON c.id = k.category_id
        ORDER BY c.name, k.keyword`
    );

    const rows = result.rows
      .map(r => ({
        category_id: r.category_id,
        category: r.category,
        keyword: String(r.keyword || '').trim(),
        normalizedKeyword: normalizeText(r.keyword),
      }))
      .filter(r => r.normalizedKeyword.length > 0);

    cache.set(cacheKey, rows, 600);
    return rows;
  }

  async function classifyBarcode(barcode) {
    const [book, rawSubjects, keywordMap, storedCategories] = await Promise.all([
      fetchItemForClassification(barcode),
      fetchSubjectsForBarcode(barcode),
      fetchDeiKeywordMap(),
      fetchStoredCategoriesForBarcode(barcode),
    ]);

    if (!book) {
      return { notFound: true };
    }

    const normalizedSubjects = rawSubjects
      .map(normalizeText)
      .filter(Boolean);

    const seenSubjects = new Set();
    const uniqueSubjects = [];
    normalizedSubjects.forEach(subject => {
      if (!seenSubjects.has(subject)) {
        seenSubjects.add(subject);
        uniqueSubjects.push(subject);
      }
    });

    const scoreMap = new Map();

    keywordMap.forEach(entry => {
      const hits = uniqueSubjects.filter(subject => subject.includes(entry.normalizedKeyword));
      if (hits.length === 0) return;

      if (!scoreMap.has(entry.category)) {
        scoreMap.set(entry.category, {
          category_id: entry.category_id,
          category: entry.category,
          score: 0,
          matchedKeywordSet: new Set(),
          matchedSubjectSet: new Set(),
        });
      }

      const bucket = scoreMap.get(entry.category);
      bucket.score += hits.length;
      bucket.matchedKeywordSet.add(entry.keyword);
      hits.forEach(hit => bucket.matchedSubjectSet.add(hit));
    });

    const matches = Array.from(scoreMap.values())
      .map(row => ({
        category_id: row.category_id,
        category: row.category,
        score: row.score,
        confidence: confidenceFromScore(row.score),
        matched_keywords: Array.from(row.matchedKeywordSet).sort((a, b) => a.localeCompare(b)),
        matched_subjects: Array.from(row.matchedSubjectSet).sort((a, b) => a.localeCompare(b)),
      }))
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.category.localeCompare(b.category);
      });

    const highestScore = matches.length > 0 ? matches[0].score : 0;
    const summaryConfidence = highestScore > 0 ? confidenceFromScore(highestScore) : 'none';

    return {
      notFound: false,
      barcode,
      confidence: summaryConfidence,
      subjects_count: uniqueSubjects.length,
      matches,
      stored_categories: storedCategories,
      book: {
        item_barcode: book.item_barcode,
        catalog_title: book.catalog_title,
        catalog_author: book.catalog_author,
        item_category1: book.item_category1,
        item_category2: book.item_category2,
        item_category3: book.item_category3,
      },
    };
  }

  // GET /api/dei/books/:barcode
  router.get('/books/:barcode', async (req, res) => {
    const barcode = String(req.params.barcode || '').trim();
    if (!barcode) {
      return res.status(400).json({ error: 'Barcode parameter is required.' });
    }

    const cacheKey = `${BOOKS_CACHE_PREFIX}${barcode}`;
    const cached = cache.get(cacheKey);
    if (cached) return res.json(cached);

    try {
      const categories = await fetchStoredCategoriesForBarcode(barcode);
      const payload = {
        barcode,
        stored_categories: categories,
        count: categories.length,
      };
      cache.set(cacheKey, payload, 600);
      return res.json(payload);
    } catch (err) {
      console.error('[dei] GET /books/:barcode error:', err);
      return res.status(500).json({ error: 'Failed to fetch stored DEI categories', details: err.message });
    }
  });

  // GET /api/dei/classify?barcode=...
  router.get('/classify', async (req, res) => {
    const barcode = String(req.query.barcode || '').trim();
    if (!barcode) {
      return res.status(400).json({ error: 'barcode parameter is required.' });
    }

    const cacheKey = `${CLASSIFY_CACHE_PREFIX}${barcode}`;
    const cached = cache.get(cacheKey);
    if (cached) return res.json(cached);

    try {
      const result = await classifyBarcode(barcode);
      if (result.notFound) {
        return res.status(404).json({ error: 'Item not found', barcode });
      }

      cache.set(cacheKey, result, 600);
      return res.json(result);
    } catch (err) {
      console.error('[dei] GET /classify error:', err);
      return res.status(500).json({ error: 'Failed to classify DEI categories', details: err.message });
    }
  });

  // PATCH /api/dei/classify?barcode=...
  // Replaces all saved categories in dei_books for barcode.
  router.patch('/classify', async (req, res) => {
    if (!requireAuth(req, res)) return;

    const barcode = String(req.query.barcode || req.body.barcode || '').trim();
    if (!barcode) {
      return res.status(400).json({ error: 'barcode parameter is required.' });
    }

    let categories = req.body.categories;
    if (!Array.isArray(categories)) {
      categories = [];
    }

    const normalizedCategories = [];
    const seen = new Set();
    for (const raw of categories) {
      const category = String(raw || '').trim();
      if (!category) continue;
      if (category.length > 255) {
        return res.status(400).json({ error: 'Category names must be 255 characters or fewer.' });
      }
      if (!seen.has(category.toLowerCase())) {
        seen.add(category.toLowerCase());
        normalizedCategories.push(category);
      }
    }

    try {
      const item = await fetchItemForClassification(barcode);
      if (!item) {
        return res.status(404).json({ error: 'Item not found.', barcode });
      }

      if (normalizedCategories.length > 0) {
        const validation = await pool.query(
          'SELECT name FROM dei_categories WHERE name = ANY($1::text[])',
          [normalizedCategories]
        );
        if (validation.rows.length !== normalizedCategories.length) {
          const validSet = new Set(validation.rows.map(r => r.name));
          const invalid = normalizedCategories.filter(name => !validSet.has(name));
          return res.status(400).json({
            error: 'One or more categories do not exist in dei_categories.',
            invalid_categories: invalid,
          });
        }
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('DELETE FROM dei_books WHERE barcode = $1', [barcode]);

        if (normalizedCategories.length > 0) {
          await client.query(
            `INSERT INTO dei_books (barcode, dei_category)
             SELECT $1::text, unnest($2::text[])
             ON CONFLICT (barcode, dei_category) DO NOTHING`,
            [barcode, normalizedCategories]
          );
        }

        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK');
        throw txErr;
      } finally {
        client.release();
      }

      invalidateBarcodeCaches(barcode);

      const storedCategories = await fetchStoredCategoriesForBarcode(barcode);
      return res.json({
        success: true,
        barcode,
        stored_categories: storedCategories,
        count: storedCategories.length,
      });
    } catch (err) {
      console.error('[dei] PATCH /classify error:', err);
      return res.status(500).json({ error: 'Failed to save DEI categories', details: err.message });
    }
  });

  // GET /api/dei/categories
  router.get('/categories', async (req, res) => {
    const cached = cache.get(CATEGORY_LIST_KEY);
    if (cached) return res.json(cached);

    try {
      const result = await pool.query(`
        SELECT c.id,
               c.name,
               COUNT(k.id)::int AS keyword_count
          FROM dei_categories c
          LEFT JOIN dei_keywords k ON k.category_id = c.id
         GROUP BY c.id, c.name
         ORDER BY LOWER(c.name), c.id
      `);

      const categories = result.rows.map(r => ({
        id: r.id,
        name: r.name,
        keyword_count: parseInt(r.keyword_count, 10),
      }));

      const payload = {
        categories,
        totalCategories: categories.length,
        totalKeywords: categories.reduce((sum, row) => sum + row.keyword_count, 0),
      };

      cache.set(CATEGORY_LIST_KEY, payload, 600);
      return res.json(payload);
    } catch (err) {
      console.error('[dei] GET /categories error:', err);
      return res.status(500).json({ error: 'Failed to fetch DEI categories', details: err.message });
    }
  });

  // POST /api/dei/categories
  router.post('/categories', async (req, res) => {
    if (!requireAuth(req, res)) return;

    const name = (req.body.name || '').trim();
    if (!name) {
      return res.status(400).json({ error: 'Category name is required.' });
    }
    if (name.length > 255) {
      return res.status(400).json({ error: 'Category name must be 255 characters or fewer.' });
    }

    try {
      const duplicate = await pool.query(
        'SELECT id FROM dei_categories WHERE LOWER(name) = LOWER($1) LIMIT 1',
        [name]
      );
      if (duplicate.rows.length > 0) {
        return res.status(409).json({ error: `Category "${name}" already exists.` });
      }

      const inserted = await pool.query(
        'INSERT INTO dei_categories(name) VALUES ($1) RETURNING id, name',
        [name]
      );

      invalidateAllDeiCache();
      invalidateClassifyCaches();
      return res.status(201).json({ success: true, category: inserted.rows[0] });
    } catch (err) {
      console.error('[dei] POST /categories error:', err);
      return res.status(500).json({ error: 'Failed to create DEI category', details: err.message });
    }
  });

  // PUT /api/dei/categories/:id
  router.put('/categories/:id', async (req, res) => {
    if (!requireAuth(req, res)) return;

    const categoryId = parsePositiveInt(req.params.id);
    if (!categoryId) {
      return res.status(400).json({ error: 'A valid category id is required.' });
    }

    const name = (req.body.name || '').trim();
    if (!name) {
      return res.status(400).json({ error: 'Category name is required.' });
    }
    if (name.length > 255) {
      return res.status(400).json({ error: 'Category name must be 255 characters or fewer.' });
    }

    try {
      const duplicate = await pool.query(
        'SELECT id FROM dei_categories WHERE LOWER(name) = LOWER($1) AND id <> $2 LIMIT 1',
        [name, categoryId]
      );
      if (duplicate.rows.length > 0) {
        return res.status(409).json({ error: `Category "${name}" already exists.` });
      }

      const updated = await pool.query(
        'UPDATE dei_categories SET name = $1 WHERE id = $2 RETURNING id, name',
        [name, categoryId]
      );

      if (updated.rowCount === 0) {
        return res.status(404).json({ error: 'Category not found.' });
      }

      invalidateCategoryKeywordsCache(categoryId);
      invalidateClassifyCaches();
      return res.json({ success: true, category: updated.rows[0] });
    } catch (err) {
      console.error('[dei] PUT /categories/:id error:', err);
      return res.status(500).json({ error: 'Failed to update DEI category', details: err.message });
    }
  });

  // DELETE /api/dei/categories/:id
  router.delete('/categories/:id', async (req, res) => {
    if (!requireAuth(req, res)) return;

    const categoryId = parsePositiveInt(req.params.id);
    if (!categoryId) {
      return res.status(400).json({ error: 'A valid category id is required.' });
    }

    try {
      const usage = await pool.query(
        'SELECT COUNT(*)::int AS keyword_count FROM dei_keywords WHERE category_id = $1',
        [categoryId]
      );
      const keywordCount = parseInt(usage.rows[0].keyword_count, 10);
      if (keywordCount > 0) {
        return res.status(409).json({
          error: `Cannot delete category while it still has ${keywordCount} keyword ${keywordCount === 1 ? 'entry' : 'entries'}.`,
        });
      }

      const deleted = await pool.query(
        'DELETE FROM dei_categories WHERE id = $1 RETURNING id',
        [categoryId]
      );

      if (deleted.rowCount === 0) {
        return res.status(404).json({ error: 'Category not found.' });
      }

      invalidateCategoryKeywordsCache(categoryId);
      invalidateClassifyCaches();
      return res.json({ success: true });
    } catch (err) {
      console.error('[dei] DELETE /categories/:id error:', err);
      return res.status(500).json({ error: 'Failed to delete DEI category', details: err.message });
    }
  });

  // GET /api/dei/keywords?categoryId=123
  router.get('/keywords', async (req, res) => {
    const categoryId = parsePositiveInt(req.query.categoryId);
    if (!categoryId) {
      return res.status(400).json({ error: 'A valid categoryId query parameter is required.' });
    }

    const cacheKey = `${KEYWORD_LIST_PREFIX}${categoryId}`;
    const cached = cache.get(cacheKey);
    if (cached) return res.json(cached);

    try {
      const result = await pool.query(
        `SELECT c.id AS category_id,
                c.name AS category_name,
                k.id,
                k.keyword
           FROM dei_categories c
           LEFT JOIN dei_keywords k ON k.category_id = c.id
          WHERE c.id = $1
          ORDER BY LOWER(k.keyword), k.id`,
        [categoryId]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Category not found.' });
      }

      const firstRow = result.rows[0];
      const keywords = result.rows
        .filter(r => r.id !== null)
        .map(r => ({ id: r.id, keyword: r.keyword }));

      const payload = {
        category: {
          id: firstRow.category_id,
          name: firstRow.category_name,
        },
        keywords,
        count: keywords.length,
      };

      cache.set(cacheKey, payload, 600);
      return res.json(payload);
    } catch (err) {
      console.error('[dei] GET /keywords error:', err);
      return res.status(500).json({ error: 'Failed to fetch DEI keywords', details: err.message });
    }
  });

  // POST /api/dei/keywords
  router.post('/keywords', async (req, res) => {
    if (!requireAuth(req, res)) return;

    const categoryId = parsePositiveInt(req.body.categoryId);
    const keyword = (req.body.keyword || '').trim();

    if (!categoryId) {
      return res.status(400).json({ error: 'A valid categoryId is required.' });
    }
    if (!keyword) {
      return res.status(400).json({ error: 'Keyword is required.' });
    }
    if (keyword.length > 255) {
      return res.status(400).json({ error: 'Keyword must be 255 characters or fewer.' });
    }

    try {
      const categoryCheck = await pool.query('SELECT id FROM dei_categories WHERE id = $1', [categoryId]);
      if (categoryCheck.rows.length === 0) {
        return res.status(404).json({ error: 'Category not found.' });
      }

      const duplicate = await pool.query(
        `SELECT id
           FROM dei_keywords
          WHERE category_id = $1
            AND LOWER(keyword) = LOWER($2)
          LIMIT 1`,
        [categoryId, keyword]
      );
      if (duplicate.rows.length > 0) {
        return res.status(409).json({ error: 'Keyword already exists in this category.' });
      }

      const inserted = await pool.query(
        'INSERT INTO dei_keywords(category_id, keyword) VALUES ($1, $2) RETURNING id, category_id, keyword',
        [categoryId, keyword]
      );

      invalidateCategoryKeywordsCache(categoryId);
      invalidateClassifyCaches();
      return res.status(201).json({ success: true, keyword: inserted.rows[0] });
    } catch (err) {
      console.error('[dei] POST /keywords error:', err);
      return res.status(500).json({ error: 'Failed to create DEI keyword', details: err.message });
    }
  });

  // POST /api/dei/keywords/batch
  router.post('/keywords/batch', async (req, res) => {
    if (!requireAuth(req, res)) return;

    const categoryId = parsePositiveInt(req.body.categoryId);
    const rawKeywords = Array.isArray(req.body.keywords) ? req.body.keywords : null;

    if (!categoryId) {
      return res.status(400).json({ error: 'A valid categoryId is required.' });
    }
    if (!rawKeywords || rawKeywords.length === 0) {
      return res.status(400).json({ error: 'At least one keyword is required.' });
    }
    if (rawKeywords.length > 500) {
      return res.status(400).json({ error: 'A maximum of 500 keywords can be saved at once.' });
    }

    const seenBatchKeywords = new Set();
    const invalid = [];
    const duplicateInBatch = [];
    const parsedKeywords = [];

    rawKeywords.forEach((rawKeyword, index) => {
      const keyword = String(rawKeyword || '').trim();
      if (!keyword) {
        invalid.push({ index, reason: 'empty' });
        return;
      }
      if (keyword.length > 255) {
        invalid.push({ index, keyword, reason: 'too_long' });
        return;
      }

      const normalized = keyword.toLowerCase();
      if (seenBatchKeywords.has(normalized)) {
        duplicateInBatch.push(keyword);
        return;
      }

      seenBatchKeywords.add(normalized);
      parsedKeywords.push(keyword);
    });

    if (parsedKeywords.length === 0) {
      return res.status(400).json({
        error: 'No valid keywords were provided.',
        summary: {
          received: rawKeywords.length,
          inserted: 0,
          skippedExisting: 0,
          skippedDuplicateInBatch: duplicateInBatch.length,
          skippedInvalid: invalid.length,
        },
        invalid,
      });
    }

    try {
      const categoryCheck = await pool.query('SELECT id FROM dei_categories WHERE id = $1', [categoryId]);
      if (categoryCheck.rows.length === 0) {
        return res.status(404).json({ error: 'Category not found.' });
      }

      const normalizedKeywords = parsedKeywords.map(keyword => keyword.toLowerCase());
      const existing = await pool.query(
        `SELECT keyword
           FROM dei_keywords
          WHERE category_id = $1
            AND LOWER(keyword) = ANY($2::text[])`,
        [categoryId, normalizedKeywords]
      );

      const existingSet = new Set(
        existing.rows.map(row => String(row.keyword || '').trim().toLowerCase())
      );
      const newKeywords = parsedKeywords.filter(keyword => !existingSet.has(keyword.toLowerCase()));

      let insertedCount = 0;
      if (newKeywords.length > 0) {
        const inserted = await pool.query(
          `INSERT INTO dei_keywords(category_id, keyword)
           SELECT $1, keyword
             FROM UNNEST($2::text[]) AS keyword`,
          [categoryId, newKeywords]
        );
        insertedCount = inserted.rowCount || 0;
      }

      invalidateCategoryKeywordsCache(categoryId);
      invalidateClassifyCaches();
      return res.status(201).json({
        success: true,
        summary: {
          received: rawKeywords.length,
          inserted: insertedCount,
          skippedExisting: parsedKeywords.length - newKeywords.length,
          skippedDuplicateInBatch: duplicateInBatch.length,
          skippedInvalid: invalid.length,
        },
        invalid,
      });
    } catch (err) {
      console.error('[dei] POST /keywords/batch error:', err);
      return res.status(500).json({ error: 'Failed to create DEI keywords', details: err.message });
    }
  });

  // PUT /api/dei/keywords/:id
  router.put('/keywords/:id', async (req, res) => {
    if (!requireAuth(req, res)) return;

    const keywordId = parsePositiveInt(req.params.id);
    const keyword = (req.body.keyword || '').trim();

    if (!keywordId) {
      return res.status(400).json({ error: 'A valid keyword id is required.' });
    }
    if (!keyword) {
      return res.status(400).json({ error: 'Keyword is required.' });
    }
    if (keyword.length > 255) {
      return res.status(400).json({ error: 'Keyword must be 255 characters or fewer.' });
    }

    try {
      const current = await pool.query(
        'SELECT id, category_id FROM dei_keywords WHERE id = $1',
        [keywordId]
      );
      if (current.rows.length === 0) {
        return res.status(404).json({ error: 'Keyword not found.' });
      }

      const categoryId = current.rows[0].category_id;

      const duplicate = await pool.query(
        `SELECT id
           FROM dei_keywords
          WHERE category_id = $1
            AND LOWER(keyword) = LOWER($2)
            AND id <> $3
          LIMIT 1`,
        [categoryId, keyword, keywordId]
      );
      if (duplicate.rows.length > 0) {
        return res.status(409).json({ error: 'Keyword already exists in this category.' });
      }

      const updated = await pool.query(
        'UPDATE dei_keywords SET keyword = $1 WHERE id = $2 RETURNING id, category_id, keyword',
        [keyword, keywordId]
      );

      invalidateCategoryKeywordsCache(categoryId);
      invalidateClassifyCaches();
      return res.json({ success: true, keyword: updated.rows[0] });
    } catch (err) {
      console.error('[dei] PUT /keywords/:id error:', err);
      return res.status(500).json({ error: 'Failed to update DEI keyword', details: err.message });
    }
  });

  // DELETE /api/dei/keywords/:id
  router.delete('/keywords/:id', async (req, res) => {
    if (!requireAuth(req, res)) return;

    const keywordId = parsePositiveInt(req.params.id);
    if (!keywordId) {
      return res.status(400).json({ error: 'A valid keyword id is required.' });
    }

    try {
      const deleted = await pool.query(
        'DELETE FROM dei_keywords WHERE id = $1 RETURNING id, category_id',
        [keywordId]
      );

      if (deleted.rowCount === 0) {
        return res.status(404).json({ error: 'Keyword not found.' });
      }

      invalidateCategoryKeywordsCache(deleted.rows[0].category_id);
      invalidateClassifyCaches();
      return res.json({ success: true });
    } catch (err) {
      console.error('[dei] DELETE /keywords/:id error:', err);
      return res.status(500).json({ error: 'Failed to delete DEI keyword', details: err.message });
    }
  });

  // DELETE /api/dei/keywords/all?categoryId=123
  router.delete('/keywords/all', async (req, res) => {
    if (!requireAuth(req, res)) return;

    const categoryId = parsePositiveInt(req.query.categoryId);
    if (!categoryId) {
      return res.status(400).json({ error: 'A valid categoryId query parameter is required.' });
    }

    try {
      const result = await pool.query(
        'DELETE FROM dei_keywords WHERE category_id = $1',
        [categoryId]
      );
      invalidateCategoryKeywordsCache(categoryId);
      invalidateClassifyCaches();
      return res.json({ success: true, deleted: result.rowCount });
    } catch (err) {
      console.error('[dei] DELETE /keywords/all error:', err);
      return res.status(500).json({ error: 'Failed to delete DEI keywords', details: err.message });
    }
  });

  // ---------------------------------------------------------------------------
  // Background-job store for calculate-all DEI classification.
  // Each entry: { id, status, force, total, totalChunks, currentChunk,
  //               updated, skipped, categoriesApplied, startedAt,
  //               elapsed_ms, error, message, cancelled }
  // Jobs are removed automatically 10 minutes after completion.
  // ---------------------------------------------------------------------------
  const deiJobs = {};

  function scheduleDeiJobCleanup(jobId) {
    setTimeout(() => {
      delete deiJobs[jobId];
    }, 600_000);
  }

  function classifyFromSubjects(subjects, keywordMap) {
    const uniqueSubjects = [];
    const subjectSeen = new Set();
    for (const raw of subjects || []) {
      const normal = normalizeText(raw);
      if (!normal || subjectSeen.has(normal)) continue;
      subjectSeen.add(normal);
      uniqueSubjects.push(normal);
    }

    const scoreMap = new Map();
    for (const entry of keywordMap) {
      const hits = uniqueSubjects.filter(subject => subject.includes(entry.normalizedKeyword));
      if (hits.length === 0) continue;

      if (!scoreMap.has(entry.category)) {
        scoreMap.set(entry.category, {
          category_id: entry.category_id,
          category: entry.category,
          score: 0,
        });
      }

      const bucket = scoreMap.get(entry.category);
      bucket.score += hits.length;
    }

    return Array.from(scoreMap.values())
      .map(row => ({
        category_id: row.category_id,
        category: row.category,
        score: row.score,
        confidence: confidenceFromScore(row.score),
      }))
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.category.localeCompare(b.category);
      });
  }

  async function runDeiCalculation(allBarcodes, jobId, chunkSize) {
    const job = deiJobs[jobId];
    try {
      const keywordMap = await fetchDeiKeywordMap();

      if (keywordMap.length === 0) {
        job.status = 'complete';
        job.elapsed_ms = Date.now() - job.startedAt;
        job.skipped = allBarcodes.length;
        job.message = 'No DEI keywords defined - nothing to classify.';
        scheduleDeiJobCleanup(jobId);
        return;
      }

      for (let i = 0; i < allBarcodes.length; i += chunkSize) {
        if (job.cancelled) {
          job.status = 'cancelled';
          job.elapsed_ms = Date.now() - job.startedAt;
          job.message = `Cancelled after ${job.updated} updated, ${job.skipped} skipped.`;
          scheduleDeiJobCleanup(jobId);
          return;
        }

        const chunk = allBarcodes.slice(i, i + chunkSize);

        const [bookResult, subjectResult] = await Promise.all([
          pool.query(
            `SELECT item_barcode
               FROM ${TABLES.SEARCHTABLE}
              WHERE item_barcode = ANY($1::text[])`,
            [chunk]
          ),
          pool.query(
            `SELECT item_barcode, subject
               FROM barcodesearch
              WHERE item_barcode = ANY($1::text[])
                AND subject IS NOT NULL`,
            [chunk]
          ),
        ]);

        const knownBarcodes = new Set(bookResult.rows.map(r => r.item_barcode));
        const subjectsByBarcode = {};
        for (const row of subjectResult.rows) {
          if (!subjectsByBarcode[row.item_barcode]) {
            subjectsByBarcode[row.item_barcode] = [];
          }
          subjectsByBarcode[row.item_barcode].push(String(row.subject || ''));
        }

        const processedBarcodes = [];
        const categoryRows = [];
        let chunkSkipped = 0;
        let chunkUpdated = 0;
        let chunkCategoryRows = 0;

        for (const barcode of chunk) {
          if (!knownBarcodes.has(barcode)) {
            chunkSkipped += 1;
            continue;
          }

          processedBarcodes.push(barcode);
          const matches = classifyFromSubjects(subjectsByBarcode[barcode] || [], keywordMap);

          if (matches.length === 0) {
            chunkSkipped += 1;
            continue;
          }

          chunkUpdated += 1;
          chunkCategoryRows += matches.length;
          for (const match of matches) {
            categoryRows.push({ barcode, category: match.category });
          }
        }

        if (processedBarcodes.length > 0) {
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            await client.query(
              'DELETE FROM dei_books WHERE barcode = ANY($1::text[])',
              [processedBarcodes]
            );

            if (categoryRows.length > 0) {
              const valuePlaceholders = categoryRows
                .map((_, idx) => `($${idx * 2 + 1}::text, $${idx * 2 + 2}::text)`)
                .join(', ');
              const flatValues = categoryRows.flatMap(row => [row.barcode, row.category]);
              await client.query(
                `INSERT INTO dei_books (barcode, dei_category)
                 VALUES ${valuePlaceholders}
                 ON CONFLICT (barcode, dei_category) DO NOTHING`,
                flatValues
              );
            }

            await client.query('COMMIT');
          } catch (txErr) {
            await client.query('ROLLBACK');
            throw txErr;
          } finally {
            client.release();
          }

          for (const barcode of processedBarcodes) {
            invalidateBarcodeCaches(barcode);
          }
        }

        job.updated += chunkUpdated;
        job.skipped += chunkSkipped;
        job.categoriesApplied += chunkCategoryRows;
        job.currentChunk = Math.floor(i / chunkSize) + 1;
        job.elapsed_ms = Date.now() - job.startedAt;
      }

      job.status = 'complete';
      job.currentChunk = job.totalChunks;
      job.elapsed_ms = Date.now() - job.startedAt;
      job.message = `Processed ${job.total} items: ${job.updated} updated, ${job.skipped} skipped, ${job.categoriesApplied} category rows saved.`;
      scheduleDeiJobCleanup(jobId);
    } catch (err) {
      console.error(`[dei] calculate-all job ${jobId} error:`, err);
      job.status = 'error';
      job.elapsed_ms = Date.now() - job.startedAt;
      job.error = err.message;
      job.message = `Failed after ${job.updated} updated: ${err.message}`;
      scheduleDeiJobCleanup(jobId);
    }
  }

  // POST /api/dei/calculate-all
  router.post('/calculate-all', async (req, res) => {
    if (!requireAuth(req, res)) return;

    const force = req.query.force === 'true' || req.body?.force === true;

    const running = Object.values(deiJobs).find(j => j.status === 'running');
    if (running) {
      return res.status(409).json({
        error: 'A DEI calculation is already in progress.',
        jobId: running.id,
        status: running.status,
        currentChunk: running.currentChunk,
        totalChunks: running.totalChunks,
      });
    }

    try {
      cache.del(`${KEYWORD_LIST_PREFIX}map`);

      const barcodeRes = await pool.query(
        force
          ? `SELECT item_barcode FROM ${TABLES.SEARCHTABLE}`
          : `SELECT s.item_barcode
               FROM ${TABLES.SEARCHTABLE} s
          LEFT JOIN dei_books d ON d.barcode = s.item_barcode
              WHERE d.barcode IS NULL`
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
          categories_applied: 0,
          elapsed_ms: 0,
          message: force
            ? 'No items found in the collection.'
            : 'All items already have saved DEI categories.',
        });
      }

      const jobId = `dei-${Date.now()}`;
      const totalChunks = Math.ceil(total / CHUNK_SIZE);
      deiJobs[jobId] = {
        id: jobId,
        status: 'running',
        force,
        total,
        totalChunks,
        currentChunk: 0,
        updated: 0,
        skipped: 0,
        categoriesApplied: 0,
        startedAt: Date.now(),
        elapsed_ms: 0,
        error: null,
        message: null,
        cancelled: false,
      };

      runDeiCalculation(allBarcodes, jobId, CHUNK_SIZE).catch(err => {
        console.error(`[dei] Unhandled runDeiCalculation error for job ${jobId}:`, err);
      });

      return res.json({ jobId, status: 'started', total, totalChunks });
    } catch (err) {
      console.error('[dei] calculate-all startup error:', err);
      return res.status(500).json({ error: 'Failed to start DEI calculation.', details: err.message });
    }
  });

  // GET /api/dei/calculate-all/status?jobId=dei-xxx
  router.get('/calculate-all/status', (req, res) => {
    const jobId = req.query.jobId;
    if (!jobId) {
      return res.status(400).json({ error: 'jobId query parameter is required.' });
    }

    const job = deiJobs[jobId];
    if (!job) {
      return res.status(404).json({ error: 'Job not found. It may have completed and been cleaned up.', jobId });
    }

    return res.json({
      jobId: job.id,
      status: job.status,
      force: job.force,
      total: job.total,
      totalChunks: job.totalChunks,
      currentChunk: job.currentChunk,
      updated: job.updated,
      skipped: job.skipped,
      categories_applied: job.categoriesApplied,
      elapsed_ms: job.elapsed_ms,
      error: job.error,
      message: job.message,
    });
  });

  // POST /api/dei/calculate-all/cancel
  router.post('/calculate-all/cancel', (req, res) => {
    if (!requireAuth(req, res)) return;

    const jobId = req.body?.jobId || req.query.jobId;
    if (!jobId) {
      return res.status(400).json({ error: 'jobId is required.' });
    }

    const job = deiJobs[jobId];
    if (!job) {
      return res.status(404).json({ error: 'Job not found.', jobId });
    }
    if (job.status !== 'running') {
      return res.status(409).json({ error: `Job is not running (status: ${job.status}).`, jobId });
    }

    job.cancelled = true;
    return res.json({ success: true, message: 'Cancellation requested.', jobId });
  });

  return router;
};
