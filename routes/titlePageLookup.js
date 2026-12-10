const express = require('express');
const zlib = require('zlib');

const MAX_RESULTS = 10;
const FETCH_TIMEOUT_MS = 8000;

// ONIX ProductAvailability codes treated as "orderable/in stock" (ONIX 3.0 List 65).
const AVAILABLE_CODES = new Set(['20', '21']);

function decodeXml(text) {
  return text
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function firstMatch(xml, pattern) {
  const m = xml.match(pattern);
  return m ? decodeXml(m[1]) : null;
}

function parseOnixProduct(block) {
  const authors = [];
  const contributorRe = /<Contributor>([\s\S]*?)<\/Contributor>/g;
  let c;
  while ((c = contributorRe.exec(block)) !== null) {
    const name = firstMatch(c[1], /<(?:PersonName|PersonNameInverted|CorporateName)[^>]*>([\s\S]*?)<\/(?:PersonName|PersonNameInverted|CorporateName)>/);
    if (name) authors.push(name);
  }

  const suppliers = [];
  const supplyRe = /<SupplyDetail>([\s\S]*?)<\/SupplyDetail>/g;
  let s;
  while ((s = supplyRe.exec(block)) !== null) {
    const code = firstMatch(s[1], /<ProductAvailability>([^<]+)<\/ProductAvailability>/);
    const onHand = firstMatch(s[1], /<OnHand>([^<]+)<\/OnHand>/);
    const onOrder = firstMatch(s[1], /<OnOrder>([^<]+)<\/OnOrder>/);
    const prices = [];
    const priceRe = /<Price>([\s\S]*?)<\/Price>/g;
    let p;
    while ((p = priceRe.exec(s[1])) !== null) {
      prices.push({
        amount: firstMatch(p[1], /<PriceAmount>([^<]+)<\/PriceAmount>/),
        currency: firstMatch(p[1], /<CurrencyCode>([^<]+)<\/CurrencyCode>/),
        countries: firstMatch(p[1], /<CountriesIncluded>([^<]+)<\/CountriesIncluded>/),
      });
    }
    suppliers.push({
      supplier: firstMatch(s[1], /<SupplierName>([\s\S]*?)<\/SupplierName>/),
      availabilityCode: code,
      available: code !== null && AVAILABLE_CODES.has(code),
      onHand: onHand !== null ? Number(onHand) : null,
      onOrder: onOrder !== null ? Number(onOrder) : null,
      supplyDate: firstMatch(s[1], /<SupplyDate>[\s\S]*?<Date[^>]*>([^<]+)<\/Date>/),
      packQuantity: firstMatch(s[1], /<PackQuantity>([^<]+)<\/PackQuantity>/),
      returnsCode: firstMatch(s[1], /<ReturnsCode>([^<]+)<\/ReturnsCode>/),
      price: firstMatch(s[1], /<PriceAmount>([^<]+)<\/PriceAmount>/),
      currency: firstMatch(s[1], /<CurrencyCode>([^<]+)<\/CurrencyCode>/),
      prices,
    });
  }

  const description = firstMatch(
    block,
    /<TextContent>\s*<TextType>03<\/TextType>[\s\S]*?<Text[^>]*>([\s\S]*?)<\/Text>/
  );
  const pages = firstMatch(block, /<NumberOfPages>(\d+)<\/NumberOfPages>/);

  return {
    isbn13: firstMatch(block, /<ProductIdentifier>\s*<ProductIDType>15<\/ProductIDType>\s*<IDValue>([^<]+)<\/IDValue>/),
    title: firstMatch(block, /<TitleText[^>]*>([\s\S]*?)<\/TitleText>/),
    authors,
    publisher: firstMatch(block, /<PublisherName>([\s\S]*?)<\/PublisherName>/),
    publishedDate: firstMatch(
      block,
      /<PublishingDateRole>01<\/PublishingDateRole>\s*<Date[^>]*>([^<]+)<\/Date>/
    ),
    format: firstMatch(block, /<ProductForm>([^<]+)<\/ProductForm>/),
    pageCount: pages ? Number(pages) : null,
    description,
    availability: {
      ...summariseAvailability(suppliers),
      status: firstMatch(block, /<MarketPublishingStatus>([^<]+)<\/MarketPublishingStatus>/),
      suppliers,
    },
  };
}

// Summarises supply data across suppliers. Prices are AUD only, as the route serves Australian bookstores.
function summariseAvailability(suppliers) {
  const sum = (key) => suppliers.reduce((total, x) => total + (x[key] || 0), 0);
  const ausPrice = suppliers.flatMap((x) => x.prices).find((p) => p.currency === 'AUD');
  return {
    available: suppliers.some((x) => x.available),
    orderable: suppliers.some((x) => x.available),
    inStock: sum('onHand') > 0,
    totalOnHand: sum('onHand'),
    totalOnOrder: sum('onOrder'),
    primaryPrice: ausPrice ? ausPrice.amount : null,
    currency: ausPrice ? ausPrice.currency : null,
  };
}

// Returns every <Product> record in an ONIX 3.0 message.
function parseOnix(xml) {
  const products = [];
  const productRe = /<Product>([\s\S]*?)<\/Product>/g;
  let m;
  while ((m = productRe.exec(xml)) !== null) {
    products.push(parseOnixProduct(m[1]));
  }
  return products;
}

function bufferToText(buf) {
  // onix3url may be gzipped (.xml.gz); detect via magic bytes.
  const isGzip = buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b;
  return (isGzip ? zlib.gunzipSync(buf) : buf).toString('utf8');
}

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();

  /**
   * GET /api/titlePageLookup?isbn=<isbn13>
   * GET /api/titlePageLookup?q=<search term>
   * Optional: &raw=true returns the unmodified search response alongside results.
   *
   * Searches the TitlePage bookseller API, then downloads each matching
   * title's ONIX 3.0 record (onix3url) to read metadata and supply/availability.
   *
   * Availability: each result has an `availability` summary (available, orderable,
   * inStock, totalOnHand, totalOnOrder, primaryPrice and currency (AUD), status) plus
   * per-supplier detail. The top-level `availability` repeats the summary for results[0].
   *
   * Environment variables:
   *   TITLEPAGE_API_KEY      – bookstore API token, sent in the Authorization header.
   *   TITLEPAGE_API_BASE_URL – full Search endpoint URL, e.g. https://report.titlepage.com/ReST/v1/search
   *
   * Examples:
   *   /api/titlePageLookup?isbn=9780141036144
   *   /api/titlePageLookup?q=the%20secret%20garden
   */
  router.get('/', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }

    const { isbn, q } = req.query;
    const hasIsbn = typeof isbn === 'string' && isbn.trim() !== '';
    const hasQ = typeof q === 'string' && q.trim() !== '';

    if (hasIsbn === hasQ) {
      return res.status(400).json({
        error: 'Provide exactly one of isbn or q',
        example: '/api/titlePageLookup?isbn=9780141036144',
      });
    }

    const apiKey = process.env.TITLEPAGE_API_KEY;
    const baseUrl = process.env.TITLEPAGE_API_BASE_URL;
    if (!apiKey || !baseUrl) {
      return res.status(503).json({
        error: 'TitlePage is not configured',
        missing: [
          !apiKey && 'TITLEPAGE_API_KEY',
          !baseUrl && 'TITLEPAGE_API_BASE_URL',
        ].filter(Boolean),
      });
    }

    // Keep only digits and X from ISBN input, as isbn-metadata does.
    const cleanIsbn = hasIsbn
      ? isbn.trim().split(/[\s(]/)[0].replace(/[^0-9Xx]/g, '').toUpperCase()
      : null;
    if (hasIsbn && !cleanIsbn) {
      return res.status(400).json({ error: 'isbn must contain digits' });
    }

    const returnRaw = req.query.raw === 'true' || req.query.raw === '1';
    const cacheKey = `titlepage_${cleanIsbn ? `isbn_${cleanIsbn}` : `q_${q.trim().toLowerCase()}`}_${returnRaw}`;
    const cached = cache.get(cacheKey);
    if (cached) return res.status(200).json(cached);

    const searchUrl = new URL(baseUrl);
    if (cleanIsbn) {
      searchUrl.searchParams.set('ISBN13', cleanIsbn);
    } else {
      searchUrl.searchParams.set('keyword', q.trim());
    }
    searchUrl.searchParams.set('pageSize', String(MAX_RESULTS));
    searchUrl.searchParams.set('pageNum', '1');

    try {
      const searchRes = await fetch(searchUrl, {
        headers: { Authorization: `Token ${apiKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (searchRes.status === 401 || searchRes.status === 403) {
        return res.status(502).json({ error: 'TitlePage rejected the API key', status: searchRes.status });
      }
      if (!searchRes.ok) {
        return res.status(502).json({ error: 'TitlePage search failed', status: searchRes.status });
      }

      const searchBody = await searchRes.json();
      const hits = Array.isArray(searchBody.results) ? searchBody.results.slice(0, MAX_RESULTS) : [];

      if (hits.length === 0) {
        return res.status(404).json({
          error: 'No titles found on TitlePage',
          query: cleanIsbn ? { isbn: cleanIsbn } : { q: q.trim() },
        });
      }

      const results = await Promise.all(hits.map(async (hit) => {
        const base = {
          isbn13: hit['ISBN-13'] != null ? String(hit['ISBN-13']) : null,
          title: hit.title || null,
          onixUrl: hit['onix-url'] || null,
        };
        if (!base.onixUrl) return { ...base, onixError: 'No ONIX record URL returned' };

        try {
          const onixRes = await fetch(base.onixUrl, {
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
          if (!onixRes.ok) {
            return { ...base, onixError: `ONIX download failed (${onixRes.status})` };
          }
          const xml = bufferToText(Buffer.from(await onixRes.arrayBuffer()));
          const [product] = parseOnix(xml);
          return product ? { ...base, ...product } : { ...base, onixError: 'No product found in ONIX record' };
        } catch (err) {
          return { ...base, onixError: err.message };
        }
      }));

      const payload = {
        query: cleanIsbn ? { isbn: cleanIsbn } : { q: q.trim() },
        count: results.length,
        availability: results[0].availability || null,
        results,
        _source: 'titlepage',
      };
      if (returnRaw) {
        payload.raw = searchBody;
      }

      cache.set(cacheKey, payload, 3600);
      return res.status(200).json(payload);
    } catch (err) {
      console.error('TitlePage lookup error:', err.name, err.message);
      return res.status(503).json({ error: 'TitlePage lookup unavailable', detail: err.message });
    }
  });

  return router;
};
