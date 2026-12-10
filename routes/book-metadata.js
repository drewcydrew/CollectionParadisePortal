const express = require('express');
const { lookupBooktopiaPrice, parsePriceEntry } = require('../lib/booktopia-price');

const CACHE_TTL_SECONDS = 3600;
const MAX_BATCH = 50;
const VALID_SOURCES = new Set(['', 'google', 'openlibrary']);

module.exports = function(_pool, _TABLES, cache, fetchImpl = globalThis.fetch) {
  const router = express.Router();

  router.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') return res.status(200).end();
    return next();
  });

  router.get('/', async (req, res) => {
    const options = parseOptions(req.query);
    if (!options.valid) {
      return res.status(400).json({ error: options.error });
    }

    const entry = normalizeEntry(req.query);
    const validationError = validateEntry(entry);
    if (validationError) {
      return res.status(400).json({
        error: validationError,
        example: '/api/book-metadata?isbn=9780141036144 or /api/book-metadata?title=The%20Hobbit',
      });
    }

    try {
      const result = await lookupMetadata(entry, options, cache, fetchImpl);
      if (!result.found) {
        return res.status(404).json({
          error: result.error,
          isbn: result.lookupType === 'isbn' ? result.isbn : null,
          search: result.lookupType === 'title'
            ? { title: result.title, author: result.author || null }
            : undefined,
        });
      }

      return res.status(200).json(result.data);
    } catch (error) {
      console.error('book-metadata route error:', error);
      return res.status(500).json({
        error: 'An unexpected error occurred while fetching metadata',
        details: error.message,
      });
    }
  });

  router.get('/bulk', async (req, res) => {
    const options = parseOptions(req.query);
    if (!options.valid) {
      return res.status(400).json({ error: options.error });
    }

    const parsedQuery = parseBulkQuery(req.query);
    if (!parsedQuery.valid) {
      return res.status(400).json({ error: parsedQuery.error });
    }

    if (parsedQuery.entries.length === 0) {
      return res.status(400).json({
        error: 'At least one "isbn" or "title" query parameter is required',
        example: '/api/book-metadata/bulk?isbn=9780141036144&isbn=9780007525492',
      });
    }

    if (parsedQuery.entries.length > MAX_BATCH) {
      return res.status(400).json({
        error: `Maximum batch size is ${MAX_BATCH} entries per request`,
        received: parsedQuery.entries.length,
      });
    }

    try {
      const results = await lookupBulkEntries(parsedQuery.entries, options, cache, fetchImpl);
      return res.status(200).json(bulkResponse(results));
    } catch (error) {
      console.error('book-metadata GET bulk route error:', error);
      return res.status(500).json({
        error: 'An unexpected error occurred during bulk metadata lookup',
        details: error.message,
      });
    }
  });

  router.post('/bulk', async (req, res) => {
    const body = req.body || {};
    const options = parseOptions(body);
    if (!options.valid) {
      return res.status(400).json({ error: options.error });
    }

    if (!Array.isArray(body.entries) || body.entries.length === 0) {
      return res.status(400).json({
        error: '"entries" must be a non-empty array of {isbn?, title?, author?} objects',
        example: { entries: [{ isbn: '9780141036144' }, { title: 'The Hobbit', author: 'Tolkien' }] },
      });
    }

    if (body.entries.length > MAX_BATCH) {
      return res.status(400).json({
        error: `Maximum batch size is ${MAX_BATCH} entries per request`,
        received: body.entries.length,
      });
    }

    try {
      const results = await lookupBulkEntries(body.entries, options, cache, fetchImpl);
      return res.status(200).json(bulkResponse(results));
    } catch (error) {
      console.error('book-metadata bulk route error:', error);
      return res.status(500).json({
        error: 'An unexpected error occurred during bulk metadata lookup',
        details: error.message,
      });
    }
  });

  return router;
};

function parseBulkQuery(query) {
  const fields = ['isbn', 'title', 'author'];
  const lists = {};

  for (const field of fields) {
    if (query[field] === undefined) continue;
    const values = Array.isArray(query[field]) ? query[field] : [query[field]];
    if (!values.every(value => typeof value === 'string')) {
      return { valid: false, error: `"${field}" must be a string or repeated string query parameter` };
    }
    lists[field] = values;
  }

  const lengths = Object.values(lists).map(values => values.length);
  if (new Set(lengths).size > 1) {
    return {
      valid: false,
      error: '"isbn", "title", and "author" query parameter lists must have matching lengths',
    };
  }

  const count = lengths[0] || 0;
  return {
    valid: true,
    entries: Array.from({ length: count }, (_, index) => ({
      isbn: lists.isbn?.[index],
      title: lists.title?.[index],
      author: lists.author?.[index],
    })),
  };
}

async function lookupBulkEntries(entries, options, cache, fetchImpl) {
  return Promise.all(entries.map(async rawEntry => {
    const entry = normalizeEntry(rawEntry);
    const validationError = validateEntry(entry);
    if (validationError) return failedEntry(entry, validationError);
    return lookupMetadata(entry, options, cache, fetchImpl);
  }));
}

function bulkResponse(results) {
  const found = results.filter(result => result.found).length;
  return {
    total: results.length,
    found,
    notFound: results.length - found,
    results,
  };
}

function parseOptions(input) {
  const raw = input?.raw;
  const includePrice = input?.includePrice;
  const source = String(input?.source || '').trim().toLowerCase();
  if (!VALID_SOURCES.has(source)) {
    return { valid: false, error: 'source must be either "google" or "openlibrary"' };
  }
  if (includePrice !== undefined
    && ![true, false, 1, 0, 'true', 'false', '1', '0'].includes(includePrice)) {
    return { valid: false, error: 'includePrice must be a boolean' };
  }
  return {
    valid: true,
    raw: raw === true || raw === 'true' || raw === '1',
    includePrice: includePrice === true || includePrice === 1
      || includePrice === 'true' || includePrice === '1',
    source,
  };
}

function cleanIsbn(value) {
  return String(value || '')
    .trim()
    .split(/[\s(]/)[0]
    .replace(/[^0-9Xx]/g, '')
    .toUpperCase();
}

function normalizeEntry(rawEntry) {
  const raw = rawEntry && typeof rawEntry === 'object' ? rawEntry : {};
  const suppliedIsbn = String(raw.isbn || '').trim();
  return {
    suppliedIsbn,
    isbn: cleanIsbn(suppliedIsbn),
    title: String(raw.title || '').trim(),
    author: String(raw.author || '').trim(),
  };
}

function validateEntry(entry) {
  if (entry.suppliedIsbn && !entry.isbn) return 'isbn must contain valid ISBN characters';
  if (!entry.suppliedIsbn && !entry.title) return 'isbn or title is required; author is optional';
  return null;
}

module.exports.lookupTitleMetadata = function(title, cache, fetchImpl = globalThis.fetch) {
  const entry = normalizeEntry({ title });
  const validationError = validateEntry(entry);
  if (validationError) throw new Error(validationError);
  return lookupMetadata(entry, { valid: true, source: '', raw: false, includePrice: false }, cache, fetchImpl);
};

function failedEntry(entry, error) {
  return {
    isbn: entry.isbn || entry.suppliedIsbn || null,
    title: entry.title || null,
    author: entry.author || null,
    lookupType: entry.suppliedIsbn ? 'isbn' : 'title',
    found: false,
    data: null,
    error,
  };
}

async function lookupMetadata(entry, options, cache, fetchImpl) {
  const lookupType = entry.suppliedIsbn ? 'isbn' : 'title';
  const cacheKey = buildCacheKey(entry, lookupType, options);
  const cached = cache.get(cacheKey);
  if (cached) {
    return {
      isbn: entry.isbn || null,
      title: entry.title || null,
      author: entry.author || null,
      lookupType,
      found: true,
      data: cached,
    };
  }

  const match = lookupType === 'isbn'
    ? await lookupByIsbn(entry.isbn, options, fetchImpl)
    : await lookupByTitle(entry.title, entry.author, options, fetchImpl);

  if (!match) {
    return {
      isbn: entry.isbn || null,
      title: entry.title || null,
      author: entry.author || null,
      lookupType,
      found: false,
      data: null,
      error: lookupType === 'isbn'
        ? 'No metadata found for the provided ISBN'
        : 'No metadata found for the provided title and author',
    };
  }

  const data = match;
  if (options.includePrice && !options.raw && data && data.isbn) {
    await preferBooktopiaPrice(data, fetchImpl);
  }

  cache.set(cacheKey, data, CACHE_TTL_SECONDS);
  return {
    isbn: entry.isbn || null,
    title: entry.title || null,
    author: entry.author || null,
    lookupType,
    found: true,
    data,
  };
}

async function preferBooktopiaPrice(data, fetchImpl) {
  const isbn = cleanIsbn(data.isbn);
  if (!isbn) return;

  const authors = Array.isArray(data.authors) ? data.authors.filter(author => typeof author === 'string') : [];
  const lookupInput = data.title && authors.length > 0
    ? { isbn, title: data.title, author: authors.join(' & ') }
    : isbn;
  const lookupEntry = parsePriceEntry(lookupInput);
  if (!lookupEntry) return;

  try {
    const result = await lookupBooktopiaPrice(lookupEntry, fetchImpl);
    if (result.lookupStatus !== 'verified' || result.priceAUD === null) return;

    const isbnDbPrimary = data.supplier;
    data.supplier = {
      currency: 'AUD',
      price: result.priceAUD,
      priceAUD: result.priceAUD,
      purchaseLink: result.purchaseLink,
      condition: 'New',
      merchant: 'Booktopia',
    };
    const isbnDbPrices = [
      ...(isbnDbPrimary && isbnDbPrimary.purchaseLink && isbnDbPrimary.price !== null
        ? [{ ...isbnDbPrimary }]
        : []),
      ...(Array.isArray(data.alternatesuppliers) ? data.alternatesuppliers : []),
    ];
    data.alternatesuppliers = isbnDbPrices;
  } catch (error) {
    console.warn(`[Booktopia] Price lookup failed for ISBN ${isbn} while resolving metadata: ${error.message}`);
  }
}

function buildCacheKey(entry, lookupType, options) {
  const source = options.source || 'auto';
  const raw = options.raw ? 'raw' : 'normalized';
  const price = options.includePrice ? 'with-price-booktopia-v1' : 'no-price';
  if (lookupType === 'isbn') {
    return `book_metadata:isbn:${entry.isbn}:${source}:${raw}:${price}`;
  }
  return `book_metadata:title:${entry.title.toLowerCase()}:${source}:${raw}:${price}`;
}

async function lookupByIsbn(isbn, options, fetchImpl = globalThis.fetch) {
  const isbnDbResponse = await fetchIsbnDb(isbn, options, fetchImpl);
  if (isbnDbResponse) {
    return options.raw
      ? { ...isbnDbResponse, _source: 'isbndb' }
      : normalizeIsbnDb(isbnDbResponse, isbn, options.includePrice);
  }

  if (options.source === 'google') {
    const googleResponse = await fetchGoogleBooks(`isbn:${isbn}`);
    const item = googleResponse?.items?.[0];
    if (item) return options.raw ? rawGoogle(item) : normalizeGoogle(item, isbn);
    return null;
  }

  const openLibraryResponse = await fetchOpenLibraryIsbn(isbn);
  const openLibraryEntry = openLibraryResponse?.[`ISBN:${isbn}`] || Object.values(openLibraryResponse || {})[0];
  if (!openLibraryEntry) return null;

  if (options.source === 'openlibrary') {
    return options.raw ? rawOpenLibrary(openLibraryEntry) : normalizeOpenLibraryBook(openLibraryEntry, isbn);
  }

  const title = typeof openLibraryEntry.title === 'string' ? openLibraryEntry.title.trim() : '';
  if (title) {
    const googleResponse = await fetchGoogleBooks(title);
    const items = googleResponse?.items || [];
    if (items.length > 0) {
      const item = selectBest(items, title, '', candidate => candidate.volumeInfo || {});
      return options.raw ? rawGoogle(item) : normalizeGoogle(item, isbn);
    }
  }

  return options.raw ? rawOpenLibrary(openLibraryEntry) : normalizeOpenLibraryBook(openLibraryEntry, isbn);
}

async function fetchIsbnDb(isbn, options, fetchImpl = globalThis.fetch) {
  const apiKey = process.env.ISBNDB_API_KEY;
  if (!apiKey) {
    console.warn('[ISBNdb] No ISBNDB_API_KEY env var — skipping ISBNdb lookup');
    return null;
  }

  try {
    const url = new URL(`https://api2.isbndb.com/book/${encodeURIComponent(isbn)}`);
    if (options.includePrice) url.searchParams.set('with_prices', 'true');
    const response = await fetchImpl(url.toString(), {
      headers: { Authorization: apiKey },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      console.warn(`[ISBNdb] Metadata lookup returned HTTP ${response.status}`);
      return null;
    }

    const payload = await response.json();
    const book = payload?.book;
    if (!book || typeof book !== 'object' || Array.isArray(book) || Object.keys(book).length === 0) {
      console.info(`[ISBNdb] No book found for ISBN ${isbn}`);
      return null;
    }

    return payload;
  } catch (error) {
    console.warn(`[ISBNdb] Metadata lookup failed: ${error.message}`);
    return null;
  }
}

function normalizeIsbnDb(data, isbn, includePrice) {
  return normalizeIsbnDbBook(data.book || {}, isbn, includePrice);
}

function normalizeIsbnDbBook(book, isbn, includePrice) {
  const supplierPrices = includePrice ? normalizeIsbnDbPrices(book.prices) : null;
  return normalizedMetadata({
    isbn: isbn || cleanIsbn(book.isbn13 || book.isbn || book.isbn10),
    title: book.title || book.title_long,
    authors: Array.isArray(book.authors) ? book.authors : [],
    publisher: book.publisher,
    publishedDate: book.date_published,
    description: book.synopsis || book.overview || book.excerpt,
    pageCount: book.pages,
    categories: Array.isArray(book.subjects) ? book.subjects : [],
    language: book.language,
    coverUrl: book.image,
    previewLink: book.url,
    ...(includePrice ? {
      supplier: supplierPrices.primary,
      alternatesuppliers: supplierPrices.alternates,
    } : {}),
    source: 'isbndb',
  });
}

function normalizeIsbnDbPrices(prices) {
  const validPrices = (Array.isArray(prices) ? prices : [])
    .map((price, index) => ({ price: normalizeIsbnDbPrice(price), index }))
    .filter(result => result.price);
  const primary = validPrices.find(result =>
    result.price.condition?.trim().toLowerCase() === 'new' && result.price.currency === 'AUD')
    || validPrices.find(result => result.price.condition?.trim().toLowerCase() === 'new')
    || validPrices[0];

  return {
    primary: primary
      ? {
        currency: primary.price.currency,
        price: primary.price.price,
        purchaseLink: primary.price.purchaseLink,
        condition: primary.price.condition,
        merchant: primary.price.merchant,
      }
      : { currency: null, price: null, purchaseLink: null },
    alternates: validPrices
      .filter(result => result.index !== primary?.index)
      .map(result => result.price),
  };
}

function normalizeIsbnDbPrice(price) {
  if (!price || typeof price !== 'object' || Array.isArray(price)
    || (typeof price.price !== 'number' && typeof price.price !== 'string')
    || typeof price.link !== 'string' || !price.link.trim()) {
    return null;
  }

  const amount = typeof price.price === 'number' ? price.price : Number(price.price.trim());
  const cents = Math.round(amount * 100);
  if ((typeof price.price === 'string' && !price.price.trim())
    || !Number.isFinite(amount) || amount < 0 || !Number.isSafeInteger(cents)) return null;
  const currency = typeof price.currency === 'string' ? price.currency.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/.test(currency)) return null;

  let purchaseUrl;
  try {
    purchaseUrl = new URL(price.link.trim());
  } catch {
    return null;
  }
  if ((purchaseUrl.protocol !== 'https:' && purchaseUrl.protocol !== 'http:')
    || !purchaseUrl.hostname) {
    return null;
  }

  return {
    currency,
    price: cents / 100,
    purchaseLink: purchaseUrl.href,
    condition: typeof price.condition === 'string' ? price.condition : null,
    merchant: typeof price.merchant === 'string' ? price.merchant : null,
  };
}

async function fetchIsbnDbBooks(query, options, fetchImpl = globalThis.fetch) {
  const apiKey = process.env.ISBNDB_API_KEY;
  if (!apiKey) {
    console.warn('[ISBNdb] No ISBNDB_API_KEY env var — skipping ISBNdb title search');
    return null;
  }

  try {
    const url = new URL(`https://api2.isbndb.com/books/${encodeURIComponent(query)}`);
    url.searchParams.set('column', 'title');
    url.searchParams.set('pageSize', '10');
    const response = await fetchImpl(url.toString(), {
      headers: { Authorization: apiKey },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      console.warn(`[ISBNdb] Title search returned HTTP ${response.status}`);
      return null;
    }

    const payload = await response.json();
    if (!Array.isArray(payload?.books)) {
      console.warn('[ISBNdb] Title search returned an invalid response');
      return null;
    }
    return payload;
  } catch (error) {
    console.warn(`[ISBNdb] Title search failed: ${error.message}`);
    return null;
  }
}

async function lookupByTitle(title, author, options, fetchImpl = globalThis.fetch) {
  const isbnDbResponse = await fetchIsbnDbBooks(title, options, fetchImpl);
  const isbnDbBooks = (isbnDbResponse?.books || [])
    .filter(book => book && typeof book === 'object' && !Array.isArray(book)
      && (typeof book.title === 'string' || typeof book.title_long === 'string')
      && cleanIsbn(book.isbn13 || book.isbn || book.isbn10));
  if (isbnDbBooks.length > 0) {
    const searchBook = selectBest(isbnDbBooks, title, author, candidate => ({
      title: candidate.title || candidate.title_long,
      authors: candidate.authors,
    }));
    const isbn = cleanIsbn(searchBook.isbn13 || searchBook.isbn || searchBook.isbn10);
    const isbnDbDetails = await fetchIsbnDb(isbn, options, fetchImpl);
    if (isbnDbDetails) {
      return options.raw
        ? { ...isbnDbDetails, _source: 'isbndb' }
        : normalizeIsbnDb(isbnDbDetails, isbn, options.includePrice);
    }
  }

  if (options.source !== 'openlibrary') {
    const googleResponse = await fetchGoogleBooks(title);
    const items = googleResponse?.items || [];
    if (items.length > 0) {
      const item = selectBest(items, title, author, candidate => candidate.volumeInfo || {});
      return options.raw ? rawGoogle(item) : normalizeGoogle(item);
    }
  }

  if (options.source !== 'google') {
    const openLibraryResponse = await fetchOpenLibraryTitle(title);
    const docs = openLibraryResponse?.docs || [];
    if (docs.length > 0) {
      const doc = selectBest(docs, title, author, candidate => ({
        title: candidate.title,
        authors: candidate.author_name,
      }));
      return options.raw ? rawOpenLibrary(doc) : normalizeOpenLibrarySearch(doc);
    }
  }

  return null;
}

function selectBest(items, title, author, getMetadata) {
  return [...items].sort((left, right) => {
    const leftMetadata = getMetadata(left);
    const rightMetadata = getMetadata(right);
    return relevanceScore(title, author, rightMetadata.title, rightMetadata.authors)
      - relevanceScore(title, author, leftMetadata.title, leftMetadata.authors);
  })[0];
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

function relevanceScore(searchTitle, searchAuthor, resultTitle, resultAuthors) {
  const title = normalizeComparable(searchTitle);
  const author = normalizeComparable(searchAuthor);
  const candidateTitle = normalizeComparable(resultTitle);
  const candidateAuthor = normalizeComparable(Array.isArray(resultAuthors) ? resultAuthors.join(' ') : resultAuthors);
  let score = 0;

  if (candidateTitle === title) score += 100;
  else if (candidateTitle.startsWith(`${title} `)) score += 75;
  else if (candidateTitle.includes(title)) score += 40;

  if (author) {
    if (candidateAuthor === author) score += 50;
    else if (candidateAuthor.includes(author) || author.includes(candidateAuthor)) score += 30;
    else {
      const authorWords = author.split(' ').filter(word => word.length > 1);
      score += authorWords.filter(word => candidateAuthor.includes(word)).length * 10;
    }
  }

  return score;
}

function rawGoogle(item) {
  return { ...item, _source: 'google_books' };
}

function rawOpenLibrary(item) {
  return { ...item, _source: 'open_library' };
}

function normalizeGoogle(item, requestedIsbn = null) {
  const info = item?.volumeInfo || {};
  return normalizedMetadata({
    isbn: requestedIsbn || extractGoogleIsbn(info.industryIdentifiers),
    title: info.title,
    subtitle: info.subtitle,
    authors: info.authors,
    publisher: info.publisher,
    publishedDate: info.publishedDate,
    description: info.description,
    pageCount: info.pageCount,
    categories: info.categories,
    language: info.language,
    coverUrl: info.imageLinks?.thumbnail,
    previewLink: info.previewLink,
    source: 'google_books',
  });
}

function normalizeOpenLibraryBook(entry, requestedIsbn) {
  return normalizedMetadata({
    isbn: requestedIsbn,
    title: entry.title,
    subtitle: entry.subtitle,
    authors: (entry.authors || []).map(author => author.name).filter(Boolean),
    publisher: entry.publishers?.[0]?.name,
    publishedDate: entry.publish_date,
    description: typeof entry.description === 'string' ? entry.description : entry.description?.value,
    pageCount: entry.number_of_pages,
    categories: (entry.subjects || []).map(subject => subject.name).filter(Boolean),
    language: entry.languages?.[0]?.key,
    coverUrl: entry.cover?.large || entry.cover?.medium || entry.cover?.small,
    previewLink: entry.url,
    source: 'open_library',
  });
}

function normalizeOpenLibrarySearch(doc) {
  return normalizedMetadata({
    isbn: doc.isbn?.[0],
    title: doc.title,
    subtitle: doc.subtitle,
    authors: doc.author_name,
    publisher: doc.publisher?.[0],
    publishedDate: doc.first_publish_year ? String(doc.first_publish_year) : null,
    description: typeof doc.description === 'string' ? doc.description : doc.description?.value,
    pageCount: doc.number_of_pages_median || doc.number_of_pages,
    categories: (doc.subject || []).slice(0, 10),
    language: doc.language?.[0],
    coverUrl: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg` : null,
    previewLink: doc.key ? `https://openlibrary.org${doc.key}` : null,
    source: 'open_library',
  });
}

function normalizedMetadata(metadata) {
  return {
    isbn: metadata.isbn || null,
    title: metadata.title || null,
    subtitle: metadata.subtitle || null,
    authors: metadata.authors || [],
    publisher: metadata.publisher || null,
    publishedDate: metadata.publishedDate || null,
    description: metadata.description || null,
    pageCount: metadata.pageCount || null,
    categories: metadata.categories || [],
    language: metadata.language || null,
    coverUrl: metadata.coverUrl || null,
    previewLink: metadata.previewLink || null,
    ...(metadata.supplier === undefined
      ? {}
      : { supplier: withLegacyPriceAUD(metadata.supplier) }),
    ...(metadata.alternatesuppliers === undefined
      ? {}
      : { alternatesuppliers: metadata.alternatesuppliers.map(withLegacyPriceAUD) }),
    _source: metadata.source,
  };
}

function withLegacyPriceAUD(supplier) {
  return { ...supplier, priceAUD: supplier.price };
}

function extractGoogleIsbn(identifiers) {
  if (!Array.isArray(identifiers)) return null;
  return identifiers.find(identifier => identifier.type === 'ISBN_13')?.identifier
    || identifiers.find(identifier => identifier.type === 'ISBN_10')?.identifier
    || identifiers[0]?.identifier
    || null;
}

async function fetchGoogleBooks(query) {
  const params = new URLSearchParams({ q: query, maxResults: '10' });
  if (process.env.GOOGLE_BOOKS_API_KEY) params.set('key', process.env.GOOGLE_BOOKS_API_KEY);
  const url = new URL(`https://www.googleapis.com/books/v1/volumes?${params}`);
  const loggedUrl = new URL(url);
  if (loggedUrl.searchParams.has('key')) loggedUrl.searchParams.set('key', '[REDACTED]');
  console.info(`[Google Books] Request URL: ${loggedUrl}`);
  return fetchJson(url.toString(), 'Google Books');
}

async function fetchOpenLibraryIsbn(isbn) {
  const params = new URLSearchParams({ bibkeys: `ISBN:${isbn}`, format: 'json', jscmd: 'data' });
  return fetchJson(`https://openlibrary.org/api/books?${params}`, 'Open Library');
}

async function fetchOpenLibraryTitle(title, author) {
  const params = new URLSearchParams({ title, limit: '10' });
  if (author) params.set('author', author);
  return fetchJson(`https://openlibrary.org/search.json?${params}`, 'Open Library');
}

async function fetchJson(url, providerName) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) {
      console.warn(`[${providerName}] Metadata lookup returned HTTP ${response.status}`);
      return null;
    }
    return await response.json();
  } catch (error) {
    console.warn(`[${providerName}] Metadata lookup failed: ${error.message}`);
    return null;
  }
}