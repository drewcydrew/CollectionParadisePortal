const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  const cacheMiddleware = (duration) => {
    return (req, res, next) => {
      const key = `trove_detail_${req.url}`;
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
   * GET /api/trove-detail/:id[?raw=true]
   *
   * Fetches a Trove work by id and includes holdings.
   */
  router.get('/:id', cacheMiddleware(3600), async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }

    const troveId = String(req.params.id || req.query.id || '').trim();
    const returnRaw = req.query.raw === 'true' || req.query.raw === '1';

    if (!troveId) {
      return res.status(400).json({
        error: 'Trove id is required',
        example: '/api/trove-detail/224974666',
      });
    }

    try {
      const troveWork = await tryTroveDetail(troveId);

      if (!troveWork) {
        return res.status(404).json({
          error: 'No Trove detail found for the provided id',
          troveId,
        });
      }

      const nucLookup = returnRaw
        ? new Map()
        : await fetchNucLookup(pool, TABLES, troveWork);
      const isbns = extractIsbnsFromWork(troveWork);
      const primaryIsbn = selectPrimaryIsbn(isbns);
      const coverBaseUrl = resolvePublicBaseUrl();
      const coverThumbnailUrl = buildCoverThumbnailUrl(coverBaseUrl, primaryIsbn);
      const identifierThumbnailUrl = extractThumbnailUrl(
        Array.isArray(troveWork && troveWork.identifier) ? troveWork.identifier : []
      );
      const author = selectPrimaryAuthor(troveWork && troveWork.contributor);
      const publicationYear = derivePublicationYear(troveWork && troveWork.issued);
      const subjects = extractSubjectsFromWork(troveWork);

      const payload = returnRaw
        ? {
            ...troveWork,
            author,
            publicationYear,
            subjects,
            isbn: primaryIsbn,
            isbns,
            thumbnailUrl: coverThumbnailUrl || identifierThumbnailUrl,
            _source: 'trove',
          }
        : normaliseTroveDetail(troveWork, nucLookup, coverBaseUrl);

      return res.status(200).json({
        troveId,
        result: payload,
        search: { id: troveId, source: 'trove' },
      });
    } catch (err) {
      console.error('trove-detail route error:', err);
      return res.status(500).json({
        error: 'An unexpected error occurred while fetching Trove detail',
        details: err.message,
      });
    }
  });

  return router;
};

function normaliseTroveDetail(work, nucLookup, coverBaseUrl) {
  const contributors = Array.isArray(work.contributor) ? work.contributor : [];
  const primaryAuthor = selectPrimaryAuthor(work && work.contributor);
  const publicationYear = derivePublicationYear(work && work.issued);
  const types = Array.isArray(work.type) ? work.type : [];
  const series = Array.isArray(work.isPartOf)
    ? work.isPartOf
        .map((item) => item && item.value)
        .filter(Boolean)
    : [];
  const subjects = extractSubjectsFromWork(work);
  const identifiers = Array.isArray(work.identifier) ? work.identifier : [];
  const isbns = extractIsbnsFromWork(work);
  const primaryIsbn = selectPrimaryIsbn(isbns);
  const coverThumbnailUrl = buildCoverThumbnailUrl(coverBaseUrl, primaryIsbn);
  const identifierThumbnailUrl = extractThumbnailUrl(identifiers);
  const holdings = Array.isArray(work.holding)
    ? work.holding.map((holding) => normaliseHolding(holding, nucLookup))
    : [];

  return {
    troveId: work.id || null,
    title: work.title || null,
    author: primaryAuthor,
    contributors,
    contributor: contributors,
    issued: work.issued || null,
    publicationYear,
    types,
    type: types[0] || null,
    subjects,
    series,
    seriesDetails: Array.isArray(work.isPartOf) ? work.isPartOf : [],
    hasCorrections: work.hasCorrections || null,
    holdingsCount: work.holdingsCount || null,
    versionCount: work.versionCount || null,
    troveUrl: work.troveUrl || null,
    workUrl: work.url || null,
    isbn: primaryIsbn,
    isbns,
    identifiers,
    thumbnailUrl: coverThumbnailUrl || identifierThumbnailUrl,
    holdings,
    holdingCount: holdings.length,
    _source: 'trove',
  };
}

function resolvePublicBaseUrl() {
  const rawBase =
    process.env.PUBLIC_BASE_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    'https://collection-paradise-dev-server.onrender.com';

  return String(rawBase).replace(/\/+$/, '');
}

function buildCoverThumbnailUrl(baseUrl, isbn) {
  if (!isbn) {
    return null;
  }

  return `${baseUrl}/api/coverimages?isbn=${encodeURIComponent(String(isbn))}`;
}

function normaliseHolding(holding, nucLookup) {
  const callNumbers = Array.isArray(holding.callNumber)
    ? holding.callNumber.map((item) => ({
        localIdentifier: item && item.localIdentifier ? item.localIdentifier : null,
        value: item && item.value ? item.value : null,
      }))
    : [];

  const nucCode = holding.nuc || null;
  const nucKey = nucCode ? String(nucCode).trim() : null;
  const nucDetails = nucKey && nucLookup instanceof Map ? nucLookup.get(nucKey) || null : null;

  return {
    nuc: nucKey,
    libraryLongName: nucDetails ? nucDetails.name : null,
    libraryLocation: nucDetails ? nucDetails.location : null,
    nucDetails,
    contributor: holding.contributor || null,
    contributorId: extractContributorId(holding.contributor),
    url: normaliseHoldingUrl(holding.url),
    urlType: holding.url && holding.url.type ? holding.url.type : null,
    urlValue: holding.url && holding.url.value ? holding.url.value : null,
    callNumbers,
    localIdentifiers: callNumbers
      .map((item) => item.localIdentifier)
      .filter(Boolean),
    values: callNumbers
      .map((item) => item.value)
      .filter(Boolean),
  };
}

async function fetchNucLookup(pool, TABLES, work) {
  const holdings = Array.isArray(work && work.holding) ? work.holding : [];
  const nucCodes = [...new Set(
    holdings
      .map((holding) => (holding && holding.nuc ? String(holding.nuc).trim() : ''))
      .filter(Boolean)
  )];

  if (nucCodes.length === 0) {
    return new Map();
  }

  const placeholders = nucCodes.map((_, index) => `$${index + 1}`).join(', ');
  const query = `
    SELECT
      code,
      name,
      location,
      geocoded_location,
      address
    FROM ${TABLES.NUCS}
    WHERE code IN (${placeholders})
  `;

  const result = await pool.query(query, nucCodes);
  const lookup = new Map();

  for (const row of result.rows) {
    if (!row || !row.code) continue;
    const code = String(row.code).trim();
    lookup.set(code, {
      code,
      name: row.name || null,
      location: row.location || null,
      geocodedLocation: row.geocoded_location || null,
      address: row.address || null,
    });
  }

  return lookup;
}

function extractThumbnailUrl(identifiers) {
  const thumbnail = identifiers.find((item) => item && item.linktype === 'thumbnail' && item.value);
  return thumbnail ? thumbnail.value : null;
}

function extractContributorId(contributor) {
  if (typeof contributor !== 'string') {
    return null;
  }

  const match = contributor.match(/\/v3\/contributor\/([^/?#]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

function normaliseHoldingUrl(url) {
  if (!url || typeof url !== 'object') {
    return null;
  }

  return url.value || null;
}

function extractSubjectsFromWork(work) {
  const candidates = [];

  for (const subject of toArray(work && work.subject)) {
    const value = extractTextValue(subject);
    if (value) {
      candidates.push(value);
    }
  }

  const versions = toArray(work && work.version);
  for (const version of versions) {
    const records = toArray(version && version.record);
    for (const record of records) {
      const metadata = record && record.metadata;
      const dcs = toArray(metadata && metadata.dc);

      for (const dc of dcs) {
        for (const subject of toArray(dc && dc.subject)) {
          const value = extractTextValue(subject);
          if (value) {
            candidates.push(value);
          }
        }
      }
    }
  }

  const seen = new Set();
  const subjects = [];

  for (const candidate of candidates) {
    const normalised = normaliseSubject(candidate);
    if (!normalised || seen.has(normalised)) {
      continue;
    }

    seen.add(normalised);
    subjects.push(normalised);
  }

  return subjects;
}

function selectPrimaryAuthor(contributorField) {
  for (const contributor of toArray(contributorField)) {
    const value = extractTextValue(contributor);
    if (value) {
      return value;
    }
  }

  return null;
}

function derivePublicationYear(issued) {
  const value = extractTextValue(issued);
  if (!value) {
    return null;
  }

  const match = value.match(/\b(\d{4})\b/);
  return match ? match[1] : null;
}

function extractTextValue(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || null;
  }

  if (!value || typeof value !== 'object') {
    return null;
  }

  if (typeof value.value === 'string') {
    const trimmedValue = value.value.trim();
    if (trimmedValue) {
      return trimmedValue;
    }
  }

  if (typeof value.name === 'string') {
    const trimmedName = value.name.trim();
    if (trimmedName) {
      return trimmedName;
    }
  }

  return null;
}

function normaliseSubject(subject) {
  const trimmed = String(subject || '').trim();
  if (!trimmed) {
    return null;
  }

  return trimmed.replace(/\s+/g, ' ');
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

function selectPrimaryIsbn(isbns) {
  if (!Array.isArray(isbns) || isbns.length === 0) {
    return null;
  }

  const isbn13 = isbns.find((value) => typeof value === 'string' && value.length === 13);
  return isbn13 || isbns[0] || null;
}

function toArray(value) {
  if (Array.isArray(value)) {
    return value;
  }

  return value ? [value] : [];
}

async function tryTroveDetail(troveId) {
  try {
    const apiKey = process.env.TROVE_API_KEY || null;

    if (!apiKey) {
      throw new Error('TROVE_API_KEY environment variable is required');
    }

    const params = new URLSearchParams();
    params.append('key', apiKey);
    params.append('include', 'holdings');
    params.append('encoding', 'json');

    const url = `https://api.trove.nla.gov.au/v3/work/${encodeURIComponent(troveId)}?${params.toString()}&recLevel=full&include=all`;
    console.log(`[Trove Detail] Request URL: ${url.replace(apiKey, '<KEY>')}`);

    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });

    console.log(`[Trove Detail] HTTP status: ${response.status} ${response.statusText}`);

    if (!response.ok) {
      let errBody;
      try {
        errBody = await response.json();
      } catch {
        errBody = await response.text().catch(() => '(unreadable)');
      }

      console.warn('[Trove Detail] Error response body:', JSON.stringify(errBody));
      return null;
    }

    const data = await response.json();
    if (!data || !data.id) {
      return null;
    }

    return data;
  } catch (err) {
    console.warn(`[Trove Detail] Fetch failed (${err.name}): ${err.message}`);
    return null;
  }
}