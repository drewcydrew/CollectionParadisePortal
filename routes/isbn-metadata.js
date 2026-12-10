const express = require('express');

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();

  // Cache successful lookups for 1 hour to avoid hammering external APIs
  const cacheMiddleware = (duration) => {
    return (req, res, next) => {
      const key = `isbn_meta_${req.url}`;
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
   * GET /api/isbn-metadata?isbn=<isbn>[&raw=true]
   *
   * Fetches book metadata from ISBNdb for the given ISBN.
   * Legacy `source` query/body values are ignored; lookups always use ISBNdb.
   *
   * By default returns a normalised flat object. Pass `raw=true` to receive
   * the full unmodified API response instead.
   *
   * Normalised fields:
   *   isbn, title, authors[], publisher, publishedDate, description,
   *   pageCount, categories[], coverUrl, language, previewLink, _source
   *
   * Environment variables:
   *   ISBNDB_API_KEY – ISBNdb API v2 key. Without it, no metadata is returned.
   *
   * Examples:
   *   /api/isbn-metadata?isbn=9780141036144
   *   /api/isbn-metadata?isbn=9780141036144&raw=true
   */
  router.get('/', cacheMiddleware(3600), async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }

    const { isbn, raw } = req.query;
    const returnRaw = raw === 'true' || raw === '1';

    if (!isbn || !isbn.trim()) {
      return res.status(400).json({
        error: 'isbn query parameter is required',
        example: '/api/isbn-metadata?isbn=9780141036144',
      });
    }

    // Strip trailing annotations such as "(paperback)", "(hardcover)" etc.,
    // then remove hyphens and any remaining non-ISBN characters.
    // Valid ISBN chars are digits 0-9 and X (ISBN-10 check digit).
    const cleanIsbn = isbn.trim()
      .split(/[\s(]/)[0]           // take the first token before any space or '('
      .replace(/[^0-9Xx]/g, '')    // keep only digits and X
      .toUpperCase();              // normalise X to uppercase

    try {
      const payload = await fetchMetadata(cleanIsbn, returnRaw);
      if (payload) return res.status(200).json(payload);

      return res.status(404).json({
        error: 'No metadata found for the provided ISBN',
        isbn: cleanIsbn,
      });
    } catch (err) {
      console.error('isbn-metadata route error:', err);
      return res.status(500).json({
        error: 'An unexpected error occurred while fetching metadata',
        details: err.message,
      });
    }
  });

  /**
   * POST /api/isbn-metadata/bulk
   *
   * Fetches metadata for multiple ISBNs in one request.
   * Body: { "isbns": ["9780141036144", "9780007148578", ...], "raw": false }
   *
   * - Accepts up to 50 ISBNs per request.
   * - Each ISBN is sanitised and looked up independently through ISBNdb.
   * - Reuses the same per-ISBN cache as the individual GET endpoint.
   * - Results are returned in the same order as the input list.
   *
   * Response shape:
   * {
   *   total: N,
   *   found: N,
   *   notFound: N,
   *   results: [
   *     { isbn: "...", found: true,  data: { ...normalised fields... } },
   *     { isbn: "...", found: false, data: null },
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

    const { isbns, raw } = req.body || {};
    const returnRaw = raw === true || raw === 'true' || raw === '1';

    if (!Array.isArray(isbns) || isbns.length === 0) {
      return res.status(400).json({
        error: '"isbns" must be a non-empty array',
        example: { isbns: ['9780141036144', '9780007148578'] },
      });
    }

    const MAX_BATCH = 50;
    if (isbns.length > MAX_BATCH) {
      return res.status(400).json({
        error: `Maximum batch size is ${MAX_BATCH} ISBNs per request`,
        received: isbns.length,
      });
    }

    try {
      const results = await Promise.all(
        isbns.map((raw_isbn) => lookupIsbn(raw_isbn, returnRaw, cache))
      );

      const found = results.filter((r) => r.found).length;

      return res.status(200).json({
        total: results.length,
        found,
        notFound: results.length - found,
        results,
      });
    } catch (err) {
      console.error('isbn-metadata bulk route error:', err);
      return res.status(500).json({
        error: 'An unexpected error occurred during bulk lookup',
        details: err.message,
      });
    }
  });

  return router;
};

// ── Shared per-ISBN lookup (used by both single and bulk endpoints) ────────────

/**
 * Sanitise, cache-check, look up, and return metadata for one ISBN.
 * Mirrors the logic in the GET / handler so both endpoints share cache entries.
 */
async function lookupIsbn(rawIsbn, returnRaw, cache) {
  const cleanIsbn = String(rawIsbn || '')
    .trim()
    .split(/[\s(]/)[0]
    .replace(/[^0-9Xx]/g, '')
    .toUpperCase();

  if (!cleanIsbn) {
    return { isbn: String(rawIsbn).trim(), found: false, data: null, error: 'Invalid ISBN' };
  }

  // Reuse the same cache key format as the GET endpoint
  const cacheKey = `isbn_meta_/?isbn=${cleanIsbn}${returnRaw ? '&raw=true' : ''}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    console.log(`[Bulk] Cache hit for ISBN ${cleanIsbn}`);
    return { isbn: cleanIsbn, found: true, data: cached };
  }

  const data = await fetchMetadata(cleanIsbn, returnRaw);
  if (data) {
    cache.set(cacheKey, data, 3600);
    return { isbn: cleanIsbn, found: true, data };
  }

  return { isbn: cleanIsbn, found: false, data: null };
}

async function fetchMetadata(isbn, returnRaw) {
  const data = await tryIsbnDb(isbn);
  return data ? formatIsbnDb(isbn, data, returnRaw) : null;
}

// Google Books and Open Library helpers below are retained but not active.
function formatIsbnDb(isbn, data, returnRaw) {
  return returnRaw
    ? { ...data, _source: 'isbndb' }
    : normaliseIsbnDb(isbn, data);
}

function formatGoogleBooks(isbn, data, returnRaw, selectedItem) {
  return returnRaw
    ? { ...data, _source: 'google_books' }
    : normaliseGoogleBooks(isbn, data, selectedItem);
}

function formatOpenLibrary(isbn, data, returnRaw) {
  return returnRaw
    ? { ...data, _source: 'open_library' }
    : normaliseOpenLibrary(isbn, data);
}

function getOpenLibraryTitle(isbn, data) {
  if (!data) return '';
  const entry = data[`ISBN:${isbn}`] || Object.values(data)[0] || {};
  return entry && typeof entry === 'object' && typeof entry.title === 'string'
    ? entry.title.trim()
    : '';
}

function selectBestGoogleBook(items, title) {
  const normalizedTitle = normalizeComparable(title);
  return [...items].sort((left, right) => (
    titleRelevanceScore(right?.volumeInfo?.title, normalizedTitle)
    - titleRelevanceScore(left?.volumeInfo?.title, normalizedTitle)
  ))[0];
}

function titleRelevanceScore(candidateTitle, normalizedTitle) {
  const candidate = normalizeComparable(candidateTitle);
  if (candidate === normalizedTitle) return 100;
  if (candidate.startsWith(`${normalizedTitle} `)) return 75;
  if (candidate.includes(normalizedTitle)) return 40;
  return 0;
}

function normalizeComparable(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ── Normalisers ───────────────────────────────────────────────────────────────

/**
 * Flatten the ISBNdb API v2 book response into the standard metadata shape.
 */
function normaliseIsbnDb(isbn, data) {
  const book = data.book || {};

  return {
    isbn,
    title: book.title || book.title_long || null,
    subtitle: null,
    authors: Array.isArray(book.authors) ? book.authors : [],
    publisher: book.publisher || null,
    publishedDate: book.date_published || null,
    description: book.synopsis || book.overview || book.excerpt || null,
    pageCount: book.pages || null,
    categories: Array.isArray(book.subjects) ? book.subjects : [],
    language: book.language || null,
    coverUrl: book.image || null,
    previewLink: book.url || null,
    _source: 'isbndb',
  };
}

/**
 * Flatten a Google Books API response into the standard shape.
 * Uses the selected item, or the first result when no selection was needed.
 */
function normaliseGoogleBooks(isbn, data, selectedItem = data.items && data.items[0]) {
  const info = (selectedItem && selectedItem.volumeInfo) || {};

  return {
    isbn,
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
    _source: 'google_books',
  };
}

/**
 * Flatten an Open Library API response (jscmd=data) into the standard shape.
 * The response is keyed by "ISBN:<isbn>".
 */
function normaliseOpenLibrary(isbn, data) {
  const entry = data[`ISBN:${isbn}`] || Object.values(data)[0] || {};

  return {
    isbn,
    title: entry.title || null,
    subtitle: entry.subtitle || null,
    authors: (entry.authors || []).map((a) => a.name).filter(Boolean),
    publisher: (entry.publishers && entry.publishers[0] && entry.publishers[0].name) || null,
    publishedDate: entry.publish_date || null,
    description: typeof entry.description === 'string'
      ? entry.description
      : (entry.description && entry.description.value) || null,
    pageCount: entry.number_of_pages || null,
    categories: (entry.subjects || []).map((s) => s.name).filter(Boolean),
    language: (entry.languages && entry.languages[0] && entry.languages[0].key) || null,
    coverUrl: (entry.cover && (entry.cover.large || entry.cover.medium || entry.cover.small)) || null,
    previewLink: entry.url || null,
    _source: 'open_library',
  };
}

// ── Fetchers ──────────────────────────────────────────────────────────────────

async function tryIsbnDb(isbn) {
  const apiKey = process.env.ISBNDB_API_KEY;
  if (!apiKey) {
    console.warn('[ISBNdb] No ISBNDB_API_KEY env var — skipping ISBNdb lookup');
    return null;
  }

  try {
    const url = `https://api2.isbndb.com/book/${encodeURIComponent(isbn)}`;
    const response = await fetch(url, {
      headers: { Authorization: apiKey },
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      console.warn(`[ISBNdb] HTTP ${response.status} for ISBN ${isbn}`);
      return null;
    }

    const data = await response.json();
    if (!data || !data.book || typeof data.book !== 'object'
      || Array.isArray(data.book) || Object.keys(data.book).length === 0) {
      console.log(`[ISBNdb] No book found for ISBN ${isbn}`);
      return null;
    }

    return data;
  } catch (err) {
    console.warn(`[ISBNdb] Fetch failed (${err.name}): ${err.message}`);
    return null;
  }
}

async function tryGoogleBooks(query) {
  try {
    const apiKey = process.env.GOOGLE_BOOKS_API_KEY || null;

    if (apiKey) {
      console.log('[Google Books] API key configured');
    } else {
      console.warn('[Google Books] No GOOGLE_BOOKS_API_KEY env var — using unauthenticated request (rate-limited)');
    }

    const params = new URLSearchParams({ q: query, maxResults: '10' });
    if (apiKey) params.set('key', apiKey);
    const url = `https://www.googleapis.com/books/v1/volumes?${params}`;
    console.log(`[Google Books] Request URL: ${url.replace(apiKey || '', apiKey ? '<KEY>' : '')}`);

    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });

    console.log(`[Google Books] HTTP status: ${response.status} ${response.statusText}`);

    if (!response.ok) {
      // Read error body so we can see the exact API error message
      let errBody;
      try { errBody = await response.json(); } catch { errBody = await response.text().catch(() => '(unreadable)'); }
      console.warn('[Google Books] Error response body:', JSON.stringify(errBody));
      return null;
    }

    const data = await response.json();
    console.log(`[Google Books] totalItems: ${data.totalItems}`);

    if (!data.totalItems || data.totalItems === 0) {
      console.log(`[Google Books] No results for query "${query}"`);
      return null;
    }

    const firstTitle = data.items?.[0]?.volumeInfo?.title;
    console.log(`[Google Books] Success — first result title: "${firstTitle}"`);
    return data;
  } catch (err) {
    console.warn(`[Google Books] Fetch failed (${err.name}): ${err.message}`);
    return null;
  }
}

async function tryOpenLibrary(isbn) {
  try {
    const url = `https://openlibrary.org/api/books?bibkeys=ISBN:${encodeURIComponent(isbn)}&format=json&jscmd=data`;

    console.log(`Open Library lookup for ISBN: ${isbn}`);
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });

    if (!response.ok) {
      console.warn(`Open Library returned HTTP ${response.status}`);
      return null;
    }

    const data = await response.json();

    if (!data || Object.keys(data).length === 0) {
      console.log(`Open Library: no results for ISBN ${isbn}`);
      return null;
    }

    return data;
  } catch (err) {
    console.warn('Open Library lookup failed:', err.message);
    return null;
  }
}
