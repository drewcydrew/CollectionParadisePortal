const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  const cacheMiddleware = (duration) => {
    return (req, res, next) => {
      const key = `trove_meta_${req.url}`;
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
   * GET /api/trove-lookup?q=<search-term>[&raw=true][&preview=true]
   *
   * Searches the Trove book category and returns normalized work records.
   * Pass raw=true to return the unmodified Trove response payload.
   */
  router.get('/', cacheMiddleware(3600), async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }

    const { q, raw, preview } = req.query;
    const returnRaw = raw === 'true' || raw === '1';
    const previewMode = parsePreviewFlag(preview);
    const searchTerm = String(q || '').trim();

    if (!searchTerm) {
      return res.status(400).json({
        error: 'q query parameter is required',
        example: '/api/trove-lookup?q=harry+potter',
      });
    }

    try {
      const troveResponse = await tryTroveSearch(searchTerm, { preview: previewMode });
      if (troveResponse && troveResponse.ok === false) {
        return res.status(troveResponse.statusCode).json(troveResponse.body);
      }

      const troveData = troveResponse;
      const filteredTroveData = Array.isArray(troveData)
        ? troveData.filter((item) => !isExcludedTroveType(item))
        : [];

      if (filteredTroveData.length > 0) {
        let payload = returnRaw
          ? filteredTroveData.map((item) => ({ ...item, _source: 'trove' }))
          : filteredTroveData.map((item) => normaliseTroveRecord(searchTerm, item));

        if (!returnRaw && previewMode) {
          payload = payload.map((item) => toPreviewTroveRecord(item));
        }

        const sorted = payload.sort((a, b) => (b.relevance_score || 0) - (a.relevance_score || 0));

        return res.status(200).json({
          total: sorted.length,
          results: sorted,
          search: {
            q: searchTerm,
            category: 'book',
            source: 'trove',
            preview: previewMode,
          },
        });
      }

      return res.status(404).json({
        error: 'No metadata found for the provided search term',
        search: { q: searchTerm },
      });
    } catch (err) {
      console.error('trove-lookup route error:', err);
      return res.status(500).json({
        error: 'An unexpected error occurred while fetching metadata',
        details: err.message,
      });
    }
  });

  /**
   * POST /api/trove-lookup/bulk
   *
   * Accepts a list of search terms and returns Trove metadata for each item.
   */
  router.post('/bulk', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }

    const { searches, raw, preview } = req.body || {};
    const returnRaw = raw === true || raw === 'true' || raw === '1';
    const previewMode = parsePreviewFlag(preview);

    if (!Array.isArray(searches) || searches.length === 0) {
      return res.status(400).json({
        error: '"searches" must be a non-empty array of search terms',
        example: { searches: ['harry potter', 'lord of the rings'] },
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
        searches.map((searchTerm) =>
          lookupTroveSearch(searchTerm, returnRaw, cache, {
            preview: previewMode,
          })
        )
      );

      const found = results.filter((result) => result.found).length;

      return res.status(200).json({
        total: results.length,
        found,
        notFound: results.length - found,
        preview: previewMode,
        results,
      });
    } catch (err) {
      console.error('trove-lookup bulk route error:', err);
      return res.status(500).json({
        error: 'An unexpected error occurred during bulk lookup',
        details: err.message,
      });
    }
  });

  return router;
};

async function lookupTroveSearch(rawSearchTerm, returnRaw, cache, options = {}) {
  const previewMode = options.preview === true;
  const searchTerm = String(rawSearchTerm || '').trim();

  if (!searchTerm) {
    return { q: searchTerm, found: false, data: null, error: 'Search term is required' };
  }

  const cacheKey = `trove_meta_/?q=${encodeURIComponent(searchTerm)}${returnRaw ? '&raw=true' : ''}${previewMode ? '&preview=true' : ''}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    console.log(`[Bulk] Cache hit for query="${searchTerm}"`);
    return { q: searchTerm, found: true, data: cached };
  }

  const troveResponse = await tryTroveSearch(searchTerm, { preview: previewMode });
  if (troveResponse && troveResponse.ok === false) {
    return {
      q: searchTerm,
      found: false,
      data: null,
      error: troveResponse.body?.error || 'Trove lookup failed',
      error_code: troveResponse.body?.error_code || 'TROVE_LOOKUP_FAILED',
      statusCode: troveResponse.statusCode,
    };
  }

  const troveData = troveResponse;
  const filteredTroveData = Array.isArray(troveData)
    ? troveData.filter((item) => !isExcludedTroveType(item))
    : [];

  if (filteredTroveData.length > 0) {
    let payload = returnRaw
      ? filteredTroveData.map((item) => ({ ...item, _source: 'trove' }))
      : filteredTroveData.map((item) => normaliseTroveRecord(searchTerm, item));

    if (!returnRaw && previewMode) {
      payload = payload.map((item) => toPreviewTroveRecord(item));
    }

    const sorted = payload.sort((a, b) => (b.relevance_score || 0) - (a.relevance_score || 0));
    const data = {
      total: sorted.length,
      results: sorted,
      search: {
        q: searchTerm,
        category: 'book',
        source: 'trove',
        preview: previewMode,
      },
    };

    cache.set(cacheKey, data, 3600);
    return { q: searchTerm, found: true, data };
  }

  return { q: searchTerm, found: false, data: null };
}

function isExcludedTroveType(record) {
  const types = Array.isArray(record && record.type) ? record.type : [];
  const excludedTypes = new Set([
    'article',
    'article/journal or magazine article',
    'government publication',
    'archived website',
    'video',
    'video/captioned',
  ]);

  return types.some((typeValue) => {
    const normalized = String(typeValue || '').toLowerCase().replace(/\s+/g, ' ').trim();
    return excludedTypes.has(normalized);
  });
}

function parsePreviewFlag(value) {
  if (value === undefined || value === null || value === '') {
    return false;
  }

  return value === true || value === 'true' || value === '1';
}

function normaliseTroveRecord(searchTerm, record) {
  const contributors = Array.isArray(record.contributor) ? record.contributor : [];
  const snippets = Array.isArray(record.snippet) ? record.snippet : [];
  const types = Array.isArray(record.type) ? record.type : [];
  const isbns = extractIsbnsFromWork(record);
  const thumbnailUrl = isbns.length > 0
    ? `https://collection-paradise-dev-server.onrender.com/api/coverimages?isbn=${encodeURIComponent(isbns[0])}`
    : null;
  const relevanceScore = typeof record?.relevance?.score === 'number'
    ? record.relevance.score
    : 0;

  return {
    troveId: record.id || null,
    title: record.title || null,
    authors: contributors,
    issued: record.issued || null,
    type: types[0] || null,
    snippet: snippets.length > 0 ? stripHtmlTags(snippets[0]) : null,
    thumbnailUrl,
    troveUrl: record.troveUrl || null,
    workUrl: record.url || null,
    holdingsCount: record.holdingsCount || null,
    versionCount: record.versionCount || null,
    hasCorrections: record.hasCorrections || null,
    isbns,
    relevance_score: relevanceScore,
    relevance_value: record?.relevance?.value || null,
    search_term: searchTerm,
    _source: 'trove',
  };
}

function toPreviewTroveRecord(record) {
  return {
    troveId: record.troveId,
    title: record.title,
    authors: record.authors,
    thumbnailUrl: record.thumbnailUrl,
    isbns: record.isbns,
    troveUrl: record.troveUrl,
    relevance_score: record.relevance_score,
    _source: record._source,
  };
}

function extractIsbnsFromWork(work) {
  const candidates = [];
  const topLevelIdentifiers = Array.isArray(work && work.identifier) ? work.identifier : [];
  candidates.push(...extractIsbnCandidates(topLevelIdentifiers));

  const versions = toArray(work && work.version);
  for (const version of versions) {
    const records = toArray(version && version.record);
    for (const record of records) {
      const metadata = record && record.metadata;
      const dcs = toArray(metadata && metadata.dc);

      for (const dc of dcs) {
        const nestedIdentifiers = toArray(dc && dc.identifier);
        candidates.push(...extractIsbnCandidates(nestedIdentifiers));
      }
    }
  }

  const seen = new Set();
  const normalised = [];

  for (const candidate of candidates) {
    const clean = normaliseIsbnCandidate(candidate);
    if (!clean || seen.has(clean)) {
      continue;
    }

    seen.add(clean);
    normalised.push(clean);
  }

  return normalised;
}

function extractIsbnCandidates(identifiers) {
  const candidates = [];

  for (const identifier of identifiers) {
    if (!identifier || typeof identifier !== 'object') {
      continue;
    }

    const type = String(identifier.type || '').toLowerCase();
    const rawValue = typeof identifier.value === 'string' ? identifier.value : null;
    if (!rawValue) {
      continue;
    }

    if (type && !type.includes('isbn')) {
      continue;
    }

    const parts = rawValue
      .split('|')
      .map((part) => part.trim())
      .filter(Boolean);

    if (parts.length > 0) {
      candidates.push(...parts);
    }
  }

  return candidates;
}

function normaliseIsbnCandidate(value) {
  const token = String(value || '')
    .trim()
    .split(/[\s(]/)[0]
    .replace(/[^0-9Xx]/g, '')
    .toUpperCase();

  if (token.length !== 10 && token.length !== 13) {
    return null;
  }

  return token;
}

function toArray(value) {
  if (Array.isArray(value)) {
    return value;
  }

  return value ? [value] : [];
}

function stripHtmlTags(value) {
  return String(value || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim() || null;
}

async function tryTroveSearch(searchTerm, options = {}) {
  try {
    const apiKey = process.env.TROVE_API_KEY || null;
    const previewMode = options.preview === true;
    const resultCount = previewMode ? 5 : 20;

    /*if (!apiKey) {
      throw new Error('TROVE_API_KEY environment variable is required');
    }*/

    const params = new URLSearchParams();
    params.append('key', 'CLy75CN3HwK7n2ZKkVa8qE3oIrBLRSR3');
    params.append('category', 'book');
    params.append('q', searchTerm);
    params.append('include', 'workversions');
    params.append('encoding', 'json');
    params.append('n', resultCount);

    const url = `https://api.trove.nla.gov.au/v3/result?${params.toString()}`;
    console.log(`[Trove] Request URL: ${url.replace(apiKey, '<KEY>')}`);

    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });

    console.log(`[Trove] HTTP status: ${response.status} ${response.statusText}`);

    if (!response.ok) {
      let errBody;
      try {
        errBody = await response.json();
      } catch {
        errBody = await response.text().catch(() => '(unreadable)');
      }

      console.warn('[Trove] Error response body:', JSON.stringify(errBody));
      const statusCode = response.status === 429 || isQuotaErrorBody(errBody)
        ? 429
        : response.status >= 500
          ? 502
          : response.status === 401 || response.status === 403
            ? 502
            : response.status;

      return {
        ok: false,
        statusCode,
        body: buildTroveFailureBody(statusCode, errBody, searchTerm),
      };
    }

    const data = await response.json();
    const workRecords = data?.category?.[0]?.records?.work;

    if (!Array.isArray(workRecords) || workRecords.length === 0) {
      console.log(`[Trove] No results for query="${searchTerm}"`);
      return null;
    }

    console.log(`[Trove] Success — ${workRecords.length} results`);
    return workRecords.slice(0, 50);
  } catch (err) {
    const isTimeout = err && (err.name === 'TimeoutError' || err.code === 'TimeoutError');
    console.warn(`[Trove] Fetch failed (${err.name}): ${err.message}`);

    return {
      ok: false,
      statusCode: isTimeout ? 504 : 502,
      body: {
        error: isTimeout
          ? 'Trove lookup timed out'
          : 'An unexpected error occurred while fetching metadata',
        error_code: isTimeout ? 'TROVE_TIMEOUT' : 'TROVE_UPSTREAM_ERROR',
        details: err.message,
        search: { q: searchTerm },
      },
    };
  }
}

function isQuotaErrorBody(body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body || {});
  return /quota|rate limit|too many requests|exceeded/i.test(text);
}

function buildTroveFailureBody(statusCode, errBody, searchTerm) {
  const isQuota = statusCode === 429 || isQuotaErrorBody(errBody);
  return {
    error: isQuota
      ? 'Trove API quota has been exceeded'
      : statusCode === 504
        ? 'Trove lookup timed out'
        : 'Trove lookup failed',
    error_code: isQuota
      ? 'TROVE_QUOTA_EXCEEDED'
      : statusCode === 504
        ? 'TROVE_TIMEOUT'
        : 'TROVE_UPSTREAM_ERROR',
    details: typeof errBody === 'string' ? errBody : errBody || null,
    search: { q: searchTerm },
  };
}