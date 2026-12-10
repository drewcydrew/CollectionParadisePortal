const express = require('express');

/**
 * /api/simple-search
 *
 * Finds works in the catalogue from a title and (optionally) an author.
 *
 *   GET /api/simple-search?title=Love Match&author=Clare Fletcher&libraryCode=..&collectionCode=..&limit=8
 *   GET /api/simple-search?query=Love Match - Clare Fletcher        (legacy form, still supported)
 *
 * Results are grouped to one row per work (normalised title + author), so multiple
 * copies of the same book don't crowd out other matches. Each row is a
 * representative copy plus copy_count, library_count, match_quality and match_score.
 *
 * Search runs in tiers and stops at the first tier with results:
 *   1. title_author: every title word in the title AND the author's surname in the author
 *   2. title:        every title word in the title
 *   3. partial:      most title words appear in the title (or, with no author given,
 *                    in the title or author), author words only boost the score
 */
module.exports = function(pool, TABLES, cache) {
  const router = express.Router();
  const TABLE = TABLES.SEARCHTABLE || 'bookdatadev';
  const DEFAULT_LIMIT = 8;
  const MAX_LIMIT = 20;
  const MAX_TOKENS = 20;
  const PARTIAL_TOKEN_RATIO = 0.7;
  const TIERS = ['title_author', 'title', 'partial'];
  // Filler words that OCR often adds or drops ("The Halfway House" vs "Halfway house /").
  // They are not required matches unless the title has nothing else.
  const STOPWORDS = new Set(['the', 'a', 'an', 'of', 'and', 'to', 'in', 'on', 'for', 'at', 'by', 'or']);

  function removeDiacritics(value) {
    return String(value || '')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '');
  }

  /** Lowercase, accents removed, every run of non letters/digits collapsed to one space. */
  function normalizeWords(value) {
    return removeDiacritics(value)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  }

  function uniqueWords(text, minLength) {
    return Array.from(new Set(text.split(' ').filter((word) => word.length >= minLength)));
  }

  function parseLegacyQuery(query) {
    const source = String(query || '').trim();
    const delimiterIndex = source.lastIndexOf(' - ');
    if (delimiterIndex < 0) {
      return { title: source, author: '' };
    }

    return {
      title: source.slice(0, delimiterIndex).trim(),
      author: source.slice(delimiterIndex + 3).trim()
    };
  }

  /**
   * Works out the author's surname. "Fletcher, Clare" (catalogue order) uses the
   * part before the comma; "Clare Fletcher" uses the last word.
   */
  function parseAuthor(rawAuthor) {
    const source = String(rawAuthor || '').trim();
    const words = uniqueWords(normalizeWords(source), 2).filter((word) => !/^\d+$/.test(word));
    if (words.length === 0) {
      return { surname: null, otherWords: [] };
    }

    let surname = words[words.length - 1];
    if (source.includes(',')) {
      const beforeComma = uniqueWords(normalizeWords(source.split(',')[0]), 2);
      if (beforeComma.length > 0) {
        surname = beforeComma[beforeComma.length - 1];
      }
    }

    return {
      surname,
      otherWords: words.filter((word) => word !== surname)
    };
  }

  function parseSearchInput(reqQuery) {
    const hasStructured = Boolean(String(reqQuery.title || '').trim() || String(reqQuery.author || '').trim());
    const { title, author } = hasStructured
      ? { title: String(reqQuery.title || '').trim(), author: String(reqQuery.author || '').trim() }
      : parseLegacyQuery(reqQuery.query);

    const normalizedTitle = normalizeWords(title);
    const allWords = uniqueWords(normalizedTitle, 1);
    const significantWords = allWords.filter((word) => word.length >= 2 && !STOPWORDS.has(word));
    const titleTokens = significantWords.length > 0 ? significantWords : allWords;

    return {
      title,
      author,
      normalizedTitle,
      titleTokens: titleTokens.slice(0, MAX_TOKENS),
      ...parseAuthor(author)
    };
  }

  function parseLimit(value) {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed) || parsed < 1) {
      return DEFAULT_LIMIT;
    }
    return Math.min(parsed, MAX_LIMIT);
  }

  function buildLibraryOrCollectionCondition(value, columnName, ctx, useUnaccent) {
    if (!value || !String(value).trim()) {
      return;
    }

    if (String(value).includes(',')) {
      const codes = String(value)
        .split(',')
        .map((code) => code.trim())
        .filter((code) => code.length > 0);

      if (codes.length > 0) {
        const placeholders = codes.map((code) => ctx.add(code)).join(', ');
        ctx.conditions.push(`${columnName} IN (${placeholders})`);
      }
      return;
    }

    const param = ctx.add(`%${String(value).trim()}%`);
    if (useUnaccent) {
      ctx.conditions.push(`unaccent(COALESCE(${columnName}, '')) ILIKE unaccent(${param})`);
    } else {
      ctx.conditions.push(`${columnName} ILIKE ${param}`);
    }
  }

  function buildSearchQuery(parsed, filters, useUnaccent, tier) {
    const params = [];
    const ctx = {
      conditions: [],
      add(value) {
        params.push(value);
        return `$${params.length}`;
      }
    };

    buildLibraryOrCollectionCondition(filters.libraryCode, 'item_library_code', ctx, useUnaccent);
    buildLibraryOrCollectionCondition(filters.collectionCode, 'item_collection', ctx, useUnaccent);

    const wrap = (expr) => (useUnaccent ? `unaccent(${expr})` : expr);
    // Same normalisation as normalizeWords(), done in SQL. Catalogue values such as
    // "Love match /" and "Fletcher, Clare," become "love match" and "fletcher clare".
    const titleNorm = `TRIM(REGEXP_REPLACE(LOWER(${wrap("COALESCE(catalog_title, '')")}), '[^[:alnum:]]+', ' ', 'g'))`;
    const authorNorm = `TRIM(REGEXP_REPLACE(LOWER(${wrap("COALESCE(catalog_author, '')")}), '[^[:alnum:]]+', ' ', 'g'))`;
    // Grouping key for the author ignores digits, so "Smith, Jo, 1970-" and "Smith, Jo," match.
    const authorKey = `TRIM(REGEXP_REPLACE(LOWER(${wrap("COALESCE(catalog_author, '')")}), '[^[:alpha:]]+', ' ', 'g'))`;
    const paddedTitle = `(' ' || ${titleNorm} || ' ')`;
    const paddedAuthor = `(' ' || ${authorNorm} || ' ')`;

    const titleWordHit = (token) => `${paddedTitle} LIKE ${ctx.add(`% ${token} %`)}`;
    const titleSubstringHit = (token) => `${titleNorm} LIKE ${ctx.add(`%${token}%`)}`;
    const authorWordHit = (word) => `${paddedAuthor} LIKE ${ctx.add(`% ${word} %`)}`;

    const scoreParts = [];

    if (tier === 'partial') {
      const allowAuthorField = !parsed.surname;
      const hitExprs = parsed.titleTokens.map((token) => {
        const titleHit = titleSubstringHit(token);
        return allowAuthorField
          ? `(${titleHit} OR ${authorNorm} LIKE ${ctx.add(`%${token}%`)})`
          : `(${titleHit})`;
      });
      const hitCount = hitExprs.map((expr) => `CASE WHEN ${expr} THEN 1 ELSE 0 END`).join(' + ');
      const threshold = Math.max(1, Math.ceil(parsed.titleTokens.length * PARTIAL_TOKEN_RATIO));
      ctx.conditions.push(`(${hitCount}) >= ${ctx.add(threshold)}`);
      scoreParts.push(`(${hitCount})`);
    } else {
      parsed.titleTokens.forEach((token) => {
        ctx.conditions.push(titleWordHit(token));
      });
      scoreParts.push(String(parsed.titleTokens.length * 2));
    }

    if (tier === 'title_author') {
      ctx.conditions.push(authorWordHit(parsed.surname));
    }

    if (parsed.normalizedTitle) {
      const exactParam = ctx.add(parsed.normalizedTitle);
      scoreParts.push(`CASE WHEN ${titleNorm} = ${exactParam} THEN 5 WHEN ${titleNorm} LIKE (${exactParam} || ' %') THEN 3 ELSE 0 END`);
    }

    if (parsed.surname) {
      scoreParts.push(`CASE WHEN ${authorWordHit(parsed.surname)} THEN 3 ELSE 0 END`);
    }
    parsed.otherWords.forEach((word) => {
      scoreParts.push(`CASE WHEN ${authorWordHit(word)} THEN 1 ELSE 0 END`);
    });

    const limitParam = ctx.add(filters.limit);
    const whereClause = ctx.conditions.length > 0 ? ctx.conditions.join(' AND ') : 'TRUE';

    const queryText = `
      WITH matched AS (
        SELECT
          item_barcode,
          catalog_title,
          catalog_author,
          item_status,
          item_library_code,
          item_collection,
          item_last_activity_date,
          item_created_date,
          item_legacy_total_charges,
          ${titleNorm} AS title_key,
          ${authorKey} AS author_key,
          (${scoreParts.join(' + ')}) AS match_score
        FROM ${TABLE}
        WHERE ${whereClause}
      ),
      ranked AS (
        SELECT
          matched.*,
          ROW_NUMBER() OVER (
            PARTITION BY title_key, author_key
            ORDER BY
              match_score DESC,
              CASE WHEN item_status = 'ON-LOAN' THEN 1 ELSE 0 END,
              item_last_activity_date DESC NULLS LAST,
              item_barcode
          ) AS rn
        FROM matched
      ),
      grouped AS (
        SELECT
          title_key,
          author_key,
          COUNT(*) AS copy_count,
          COUNT(DISTINCT item_library_code) AS library_count,
          MAX(match_score) AS best_score,
          SUM(COALESCE(item_legacy_total_charges, 0)) AS total_charges
        FROM matched
        GROUP BY title_key, author_key
      )
      SELECT
        ranked.item_barcode,
        ranked.catalog_title,
        ranked.catalog_author,
        ranked.item_status,
        ranked.item_library_code,
        ranked.item_collection,
        ranked.item_last_activity_date,
        ranked.item_created_date,
        ranked.item_legacy_total_charges,
        grouped.copy_count::int AS copy_count,
        grouped.library_count::int AS library_count,
        grouped.best_score AS match_score
      FROM ranked
      JOIN grouped USING (title_key, author_key)
      WHERE ranked.rn = 1
      ORDER BY grouped.best_score DESC, grouped.total_charges DESC, ranked.catalog_title ASC
      LIMIT ${limitParam}
    `;

    return { queryText, params };
  }

  function tiersFor(parsed) {
    return TIERS.filter((tier) => tier !== 'title_author' || Boolean(parsed.surname));
  }

  async function runTiers(parsed, filters, useUnaccent) {
    for (const tier of tiersFor(parsed)) {
      const { queryText, params } = buildSearchQuery(parsed, filters, useUnaccent, tier);
      const result = await pool.query(queryText, params);
      if (result.rows.length > 0) {
        return { rows: result.rows, tier };
      }
    }
    return { rows: [], tier: null };
  }

  async function runSearch(parsed, filters) {
    try {
      const result = await runTiers(parsed, filters, true);
      return { ...result, unaccent: true };
    } catch (err) {
      const isUnaccentMissing = err && err.code === '42883' && /unaccent/i.test(err.message || '');
      if (!isUnaccentMissing) {
        throw err;
      }
    }

    const result = await runTiers(parsed, filters, false);
    return { ...result, unaccent: false };
  }

  router.get('/', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    const usage = '/api/simple-search?title=book title&author=book author (or ?query=book title - book author)';

    try {
      const { libraryCode, collectionCode } = req.query;
      const parsed = parseSearchInput(req.query);
      const filters = { libraryCode, collectionCode, limit: parseLimit(req.query.limit) };

      if (!parsed.normalizedTitle) {
        return res.status(400).json({ error: 'Missing required title', usage });
      }

      if (parsed.titleTokens.length === 0) {
        return res.status(400).json({ error: 'No searchable terms found in title', query: parsed.title, usage });
      }

      const searchResult = await runSearch(parsed, filters);
      console.log(`simple-search tier=${searchResult.tier || 'none'} unaccent=${searchResult.unaccent ? 'on' : 'off'} titleTokens=${parsed.titleTokens.length} surname=${parsed.surname ? 'yes' : 'no'}`);

      const responseBase = {
        query: [parsed.title, parsed.author].filter(Boolean).join(' - '),
        filters: {
          libraryCode: libraryCode || null,
          collectionCode: collectionCode || null
        },
        parsed: {
          title: parsed.title,
          author: parsed.author || null,
          tokens: parsed.titleTokens,
          surname: parsed.surname
        }
      };

      if (searchResult.rows.length === 0) {
        return res.status(404).json({ error: 'No matching books found', ...responseBase });
      }

      const results = searchResult.rows.map((row) => ({
        ...row,
        match_quality: searchResult.tier
      }));

      return res.status(200).json({
        count: results.length,
        matchQuality: searchResult.tier,
        ...responseBase,
        results
      });
    } catch (err) {
      console.error('simple-search error:', err);
      return res.status(500).json({
        error: 'An error occurred while searching for books.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  return router;
};
