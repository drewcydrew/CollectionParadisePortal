const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  // Cache successful lookups for 1 hour to avoid hammering external APIs
  const cacheMiddleware = (duration) => {
    return (req, res, next) => {
      const key = `book_meta_${req.url}`;
      const cachedResponse = cache.get(key);

      if (cachedResponse) {
        console.log(`Cache hit for: ${key}`);
        return res.json(cachedResponse);
      }

      const originalJson = res.json.bind(res);
      res.json = function(data) {
        if (res.statusCode === 200) {
          cache.set(key, data, duration);
          console.log(`Cached: ${key}`);
        }
        return originalJson(data);
      };

      next();
    };
  };

  /**
   * GET /api/book-search?title=<title>&author=<author>[&raw=true][&source=google|openlibrary]
   *
   * Fetches book metadata from external APIs using title and/or author search.
   * Strategy: try Google Books first; if it returns no results, fall back to Open Library.
   * Results are ranked by relevance (exact matches first).
   *
   * By default returns a normalised flat object array. Pass `raw=true` to receive
   * the full unmodified API responses instead.
   *
   * Normalised fields:
   *   isbn, title, subtitle, authors[], publisher, publishedDate, description,
   *   pageCount, categories[], coverUrl, language, previewLink, relevance_score, _source
   *
   * Environment variables (optional):
   *   GOOGLE_BOOKS_API_KEY  – Google Books API key. The route works without it
   *                           at the reduced unauthenticated rate limit.
   *
   * Examples:
   *   /api/book-search?title=harry+potter&author=rowling
   *   /api/book-search?title=the+hobbit&raw=true
   *   /api/book-search?author=tolkien&source=openlibrary
   */
  router.get('/', cacheMiddleware(3600), async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }

    const { title, author, raw, source } = req.query;
    const returnRaw = raw === 'true' || raw === '1';
    const forceSource = (source || '').toLowerCase(); // 'openlibrary' | 'google' | '' (default: try both)

    if (!title && !author) {
      return res.status(400).json({
        error: 'At least one of title or author query parameters is required',
        example: '/api/book-search?title=harry+potter&author=rowling',
      });
    }

    try {
      // ── 1. Google Books (skipped if source=openlibrary) ────────────────────
      if (forceSource !== 'openlibrary') {
        const googleData = await tryGoogleBooks(title, author);
        if (googleData && googleData.length > 0) {
          const payload = returnRaw
            ? googleData.map((item) => ({ ...item, _source: 'google_books' }))
            : googleData.map((item) => normaliseGoogleBooks(title, author, item));
          
          // Sort by relevance score (highest first)
          const sorted = payload.sort((a, b) => (b.relevance_score || 0) - (a.relevance_score || 0));
          
          return res.status(200).json({
            total: sorted.length,
            results: sorted,
            search: { title: title || null, author: author || null, source: 'google_books' },
          });
        }
      }

      // ── 2. Open Library (skipped if source=google) ─────────────────────────
      if (forceSource !== 'google') {
        const openLibraryData = await tryOpenLibrary(title, author);
        if (openLibraryData && openLibraryData.length > 0) {
          const payload = returnRaw
            ? openLibraryData.map((item) => ({ ...item, _source: 'open_library' }))
            : openLibraryData.map((item) => normaliseOpenLibrary(title, author, item));
          
          // Sort by relevance score (highest first)
          const sorted = payload.sort((a, b) => (b.relevance_score || 0) - (a.relevance_score || 0));
          
          return res.status(200).json({
            total: sorted.length,
            results: sorted,
            search: { title: title || null, author: author || null, source: 'open_library' },
          });
        }
      }

      // ── 3. Nothing found ───────────────────────────────────────────────────
      return res.status(404).json({
        error: 'No metadata found for the provided title and author',
        search: { title: title || null, author: author || null },
      });
    } catch (err) {
      console.error('book-search route error:', err);
      return res.status(500).json({
        error: 'An unexpected error occurred while fetching metadata',
        details: err.message,
      });
    }
  });

  /**
   * POST /api/book-search/bulk
   *
   * Fetches metadata for multiple title/author pairs in one request.
   * Body: { "searches": [{ "title": "...", "author": "..." }, ...], "raw": false }
   *
   * - Accepts up to 50 searches per request.
   * - Each search is sanitised and looked up independently (Google Books → Open Library).
   * - Reuses the same per-search cache as the individual GET endpoint.
   * - Results are returned in the same order as the input list.
   *
   * Response shape:
   * {
   *   total: N,
   *   found: N,
   *   notFound: N,
   *   results: [
   *     { title: "...", author: "...", found: true,  data: { results: [...], search: {...} } },
   *     { title: "...", author: "...", found: false, data: null },
   *     ...
   *   ]
   * }
   */
  router.post('/bulk', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }

    const { searches, raw, source } = req.body || {};
    const returnRaw = raw === true || raw === 'true' || raw === '1';
    const forceSource = (source || '').toLowerCase();

    if (!Array.isArray(searches) || searches.length === 0) {
      return res.status(400).json({
        error: '"searches" must be a non-empty array of {title, author} objects',
        example: { searches: [{ title: 'harry potter', author: 'rowling' }, { title: 'dune', author: 'herbert' }] },
      });
    }

    const MAX_BATCH = 50;
    if (searches.length > MAX_BATCH) {
      return res.status(400).json({
        error: `Maximum batch size is ${MAX_BATCH} searches per request`,
        received: searches.length,
      });
    }

    try {
      const results = await Promise.all(
        searches.map((search) => lookupBook(search.title, search.author, returnRaw, cache, forceSource))
      );

      const found = results.filter((r) => r.found).length;

      return res.status(200).json({
        total: results.length,
        found,
        notFound: results.length - found,
        results,
      });
    } catch (err) {
      console.error('book-search bulk route error:', err);
      return res.status(500).json({
        error: 'An unexpected error occurred during bulk lookup',
        details: err.message,
      });
    }
  });

  return router;
};

// ── Shared per-search lookup (used by both single and bulk endpoints) ──────

/**
 * Sanitise, cache-check, look up, and return metadata for one title/author pair.
 * Mirrors the logic in the GET / handler so both endpoints share cache entries.
 */
async function lookupBook(rawTitle, rawAuthor, returnRaw, cache, forceSource = '') {
  const title = String(rawTitle || '').trim();
  const author = String(rawAuthor || '').trim();

  if (!title && !author) {
    return { title, author, found: false, data: null, error: 'At least title or author required' };
  }

  // Reuse the same cache key format as the GET endpoint
  const cacheKey = `book_meta_/?title=${encodeURIComponent(title)}&author=${encodeURIComponent(author)}${returnRaw ? '&raw=true' : ''}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    console.log(`[Bulk] Cache hit for title="${title}" author="${author}"`);
    return { title, author, found: true, data: cached };
  }

  // Google Books (skipped if source=openlibrary)
  if (forceSource !== 'openlibrary') {
    const googleData = await tryGoogleBooks(title, author);
    if (googleData && googleData.length > 0) {
      const payload = returnRaw
        ? googleData.map((item) => ({ ...item, _source: 'google_books' }))
        : googleData.map((item) => normaliseGoogleBooks(title, author, item));
      
      const sorted = payload.sort((a, b) => (b.relevance_score || 0) - (a.relevance_score || 0));
      const data = {
        total: sorted.length,
        results: sorted,
        search: { title, author, source: 'google_books' },
      };
      cache.set(cacheKey, data, 3600);
      return { title, author, found: true, data };
    }
  }

  // Open Library (skipped if source=google)
  if (forceSource !== 'google') {
    const openLibraryData = await tryOpenLibrary(title, author);
    if (openLibraryData && openLibraryData.length > 0) {
      const payload = returnRaw
        ? openLibraryData.map((item) => ({ ...item, _source: 'open_library' }))
        : openLibraryData.map((item) => normaliseOpenLibrary(title, author, item));
      
      const sorted = payload.sort((a, b) => (b.relevance_score || 0) - (a.relevance_score || 0));
      const data = {
        total: sorted.length,
        results: sorted,
        search: { title, author, source: 'open_library' },
      };
      cache.set(cacheKey, data, 3600);
      return { title, author, found: true, data };
    }
  }

  return { title, author, found: false, data: null };
}

// ── Normalisers ───────────────────────────────────────────────────────────────

/**
 * Flatten a Google Books API volume result into the standard shape.
 * Compute a relevance score based on title/author match quality.
 */
function normaliseGoogleBooks(searchTitle, searchAuthor, volumeItem) {
  const info = volumeItem.volumeInfo || {};
  
  // Compute relevance score (0-100)
  const relevanceScore = computeRelevance(
    searchTitle,
    searchAuthor,
    info.title || '',
    (info.authors || []).join(', ')
  );

  return {
    isbn: extractIsbn(info.industryIdentifiers),
    title: info.title || null,
    subtitle: info.subtitle || null,
    authors: info.authors || [],
    publisher: info.publisher || null,
    publishedDate: info.publishedDate || null,
    description: info.description || null,
    pageCount: info.pageCount || null,
    categories: info.categories || [],
    language: info.language || null,
    coverUrl: (info.imageLinks && info.imageLinks.thumbnail) || null,
    previewLink: info.previewLink || null,
    relevance_score: relevanceScore,
    _source: 'google_books',
  };
}

/**
 * Flatten an Open Library search result into the standard shape.
 * Compute a relevance score based on title/author match quality.
 */
function normaliseOpenLibrary(searchTitle, searchAuthor, doc) {
  // Compute relevance score (0-100)
  const relevanceScore = computeRelevance(
    searchTitle,
    searchAuthor,
    doc.title || '',
    (doc.author_name || []).join(', ')
  );

  return {
    isbn: (doc.isbn && doc.isbn[0]) || null,
    title: doc.title || null,
    subtitle: doc.subtitle || null,
    authors: doc.author_name || [],
    publisher: (doc.publisher && doc.publisher[0]) || null,
    publishedDate: (doc.first_publish_year && String(doc.first_publish_year)) || null,
    description: doc.description || null,
    pageCount: doc.number_of_pages || null,
    categories: (doc.subject || []).slice(0, 10), // limit to first 10 subjects
    language: (doc.language && doc.language[0]) || null,
    coverUrl: (doc.cover_i && `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg`) || null,
    previewLink: (doc.key && `https://openlibrary.org${doc.key}`) || null,
    relevance_score: relevanceScore,
    _source: 'open_library',
  };
}

// ── Relevance Scoring ─────────────────────────────────────────────────────────

/**
 * Compute a relevance score (0-100) based on how well the result matches the search query.
 * Strategy:
 *   - Exact title match: +100 points (but only if both match exactly)
 *   - Title contains query: +50 points per word match
 *   - Author exact match: +50 points
 *   - Author contains query: +25 points per word match
 *   - Partial/substring match: +10 points
 */
function computeRelevance(searchTitle, searchAuthor, resultTitle, resultAuthor) {
  let score = 0;
  const maxScore = 100;

  const searchTitleLower = (searchTitle || '').toLowerCase().trim();
  const searchAuthorLower = (searchAuthor || '').toLowerCase().trim();
  const resultTitleLower = (resultTitle || '').toLowerCase().trim();
  const resultAuthorLower = (resultAuthor || '').toLowerCase().trim();

  // Title matching
  if (searchTitleLower) {
    if (resultTitleLower === searchTitleLower) {
      score += 100;
    } else if (resultTitleLower.includes(searchTitleLower)) {
      score += 50;
    } else {
      // Word-by-word matching
      const searchWords = searchTitleLower.split(/\s+/);
      const resultWords = resultTitleLower.split(/\s+/);
      const titleMatches = searchWords.filter((word) =>
        resultWords.some((rword) => rword.includes(word) || word.includes(rword))
      ).length;
      score += titleMatches * 10;
    }
  }

  // Author matching
  if (searchAuthorLower) {
    if (resultAuthorLower === searchAuthorLower) {
      score += 50;
    } else if (resultAuthorLower.includes(searchAuthorLower)) {
      score += 35;
    } else {
      // Word-by-word matching
      const searchWords = searchAuthorLower.split(/\s+/);
      const resultWords = resultAuthorLower.split(/\s+/);
      const authorMatches = searchWords.filter((word) =>
        resultWords.some((rword) => rword.includes(word) || word.includes(rword))
      ).length;
      score += authorMatches * 15;
    }
  }

  return Math.min(score, maxScore);
}

/**
 * Extract the first ISBN from the industryIdentifiers array (Google Books format).
 * Prefer ISBN-13, fall back to ISBN-10.
 */
function extractIsbn(industryIdentifiers) {
  if (!Array.isArray(industryIdentifiers) || industryIdentifiers.length === 0) {
    return null;
  }

  // Prefer ISBN-13
  const isbn13 = industryIdentifiers.find((id) => id.type === 'ISBN_13');
  if (isbn13) return isbn13.identifier;

  // Fall back to ISBN-10
  const isbn10 = industryIdentifiers.find((id) => id.type === 'ISBN_10');
  if (isbn10) return isbn10.identifier;

  // Return the first one if no explicit type matches
  return industryIdentifiers[0].identifier || null;
}

// ── Fetchers ──────────────────────────────────────────────────────────────────

/**
 * Search Google Books using title and author.
 * Returns an array of volume items (or null/empty array on failure).
 */
async function tryGoogleBooks(title, author) {
  try {
    const apiKey = process.env.GOOGLE_BOOKS_API_KEY || null;

    if (apiKey) {
      console.log(`[Google Books] API key present (length: ${apiKey.length}, prefix: ${apiKey.slice(0, 6)}...)`);
    } else {
      console.warn('[Google Books] No GOOGLE_BOOKS_API_KEY env var — using unauthenticated request (rate-limited)');
    }

    // Build query using intitle: and inauthor: operators
    let query = '';
    if (title) query += `intitle:${encodeURIComponent(title)}`;
    if (title && author) query += '+';
    if (author) query += `inauthor:${encodeURIComponent(author)}`;

    const keyParam = apiKey ? `&key=${encodeURIComponent(apiKey)}` : '';
    const url = `https://www.googleapis.com/books/v1/volumes?q=${query}${keyParam}`;
    console.log(`[Google Books] Request URL: ${url.replace(apiKey || '', apiKey ? '<KEY>' : '')}`);

    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });

    console.log(`[Google Books] HTTP status: ${response.status} ${response.statusText}`);

    if (!response.ok) {
      let errBody;
      try { errBody = await response.json(); } catch { errBody = await response.text().catch(() => '(unreadable)'); }
      console.warn('[Google Books] Error response body:', JSON.stringify(errBody));
      return null;
    }

    const data = await response.json();
    console.log(`[Google Books] totalItems: ${data.totalItems}`);

    if (!data.totalItems || data.totalItems === 0) {
      console.log(`[Google Books] No results for title="${title}" author="${author}"`);
      return null;
    }

    const firstTitle = data.items?.[0]?.volumeInfo?.title;
    console.log(`[Google Books] Success — ${data.items.length} results, first result title: "${firstTitle}"`);
    
    // Return first 10 results
    return data.items.slice(0, 10);
  } catch (err) {
    console.warn(`[Google Books] Fetch failed (${err.name}): ${err.message}`);
    return null;
  }
}

/**
 * Search Open Library using title and author.
 * Returns an array of docs (or null/empty array on failure).
 */
async function tryOpenLibrary(title, author) {
  try {
    const params = new URLSearchParams();
    if (title) params.append('title', title);
    if (author) params.append('author', author);
    params.append('limit', '10'); // Request up to 10 results
    
    const url = `https://openlibrary.org/search.json?${params.toString()}`;

    console.log(`[Open Library] Request URL: ${url}`);
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });

    if (!response.ok) {
      console.warn(`[Open Library] HTTP ${response.status}`);
      return null;
    }

    const data = await response.json();

    if (!data.docs || data.docs.length === 0) {
      console.log(`[Open Library] No results for title="${title}" author="${author}"`);
      return null;
    }

    console.log(`[Open Library] Success — ${data.docs.length} results`);
    return data.docs;
  } catch (err) {
    console.warn('[Open Library] Fetch failed:', err.message);
    return null;
  }
}
