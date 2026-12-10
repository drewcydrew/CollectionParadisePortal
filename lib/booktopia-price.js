const MAX_RESPONSE_BYTES = 3_000_000;
const MAX_REDIRECTS = 4;
const REQUEST_TIMEOUT_MS = 15_000;
const BOOKTOPIA_HOST = 'www.booktopia.com.au';
const BOOKTOPIA_ORIGINS = new Set([
  'https://www.booktopia.com.au',
  'https://booktopia.com.au',
]);

function parseIsbnEntry(value) {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^([0-9Xx -]+?)(?:\s*\(([^()]*)\))?$/);
  if (!match) return null;

  const isbn = match[1].replace(/[\s-]/g, '').toUpperCase();
  const formatLabel = (match[2] || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const formatAliases = {
    hardback: 'hardback',
    hardcover: 'hardback',
    hbk: 'hardback',
    paperback: 'paperback',
    'paper back': 'paperback',
    pbk: 'paperback',
  };
  const requestedFormat = formatLabel ? formatAliases[formatLabel] : null;
  if (formatLabel && !requestedFormat) return null;

  if (/^\d{9}[\dX]$/.test(isbn)) {
    const checksum = [...isbn].reduce((sum, character, index) => {
      const digit = character === 'X' ? 10 : Number(character);
      return sum + digit * (10 - index);
    }, 0);
    return checksum % 11 === 0 ? { isbn, requestedFormat } : null;
  }

  if (/^\d{13}$/.test(isbn)) {
    const checksum = [...isbn].reduce((sum, character, index) => {
      return sum + Number(character) * (index % 2 === 0 ? 1 : 3);
    }, 0);
    return checksum % 10 === 0 ? { isbn, requestedFormat } : null;
  }

  return null;
}

function parsePriceEntry(value) {
  if (typeof value === 'string') {
    const parsed = parseIsbnEntry(value);
    return parsed ? { ...parsed, title: null, author: null } : null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  const parsed = parseIsbnEntry(value.isbn);
  const title = typeof value.title === 'string' ? value.title.trim() : '';
  const author = typeof value.author === 'string' ? value.author.trim() : '';
  if (!parsed || !title || title.length > 500 || !author || author.length > 250) return null;
  return { ...parsed, title, author };
}

function slugify(value) {
  return value.normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function buildBooktopiaUrl(entry) {
  const slug = entry.title && entry.author
    ? slugify(`${entry.title}-${entry.author}`)
    : '';
  const path = slug
    ? `/${slug}/book/${encodeURIComponent(entry.isbn)}.html`
    : `/book/${encodeURIComponent(entry.isbn)}.html`;
  return new URL(path, `https://${BOOKTOPIA_HOST}`).href;
}

function equivalentIsbns(isbn) {
  const values = new Set([isbn]);
  if (/^\d{9}[\dX]$/.test(isbn)) {
    const stem = `978${isbn.slice(0, 9)}`;
    const sum = [...stem].reduce((total, character, index) => {
      return total + Number(character) * (index % 2 === 0 ? 1 : 3);
    }, 0);
    values.add(`${stem}${(10 - (sum % 10)) % 10}`);
  } else if (/^978\d{10}$/.test(isbn)) {
    const stem = isbn.slice(3, 12);
    const sum = [...stem].reduce((total, character, index) => {
      return total + Number(character) * (10 - index);
    }, 0);
    const checkDigit = (11 - (sum % 11)) % 11;
    values.add(`${stem}${checkDigit === 10 ? 'X' : checkDigit}`);
  }
  return values;
}

function getProductRecords(value, products = []) {
  if (!value || typeof value !== 'object') return products;
  if (Array.isArray(value)) {
    for (const entry of value) getProductRecords(entry, products);
    return products;
  }

  const types = Array.isArray(value['@type']) ? value['@type'] : [value['@type']];
  if (types.some(type => type === 'Product' || type === 'Book')) products.push(value);
  if (value['@graph']) getProductRecords(value['@graph'], products);
  return products;
}

function productIsbnValues(product) {
  return [product.productID, product.isbn, product.gtin13, product.gtin]
    .filter(value => typeof value === 'string' || typeof value === 'number')
    .map(value => String(value).replace(/[\s-]/g, '').toUpperCase());
}

function findExactProduct(html, isbn) {
  const expectedIsbns = equivalentIsbns(isbn);
  const scriptPattern = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = scriptPattern.exec(html))) {
    try {
      const parsed = JSON.parse(match[1]);
      const product = getProductRecords(parsed)
        .find(entry => productIsbnValues(entry).some(value => expectedIsbns.has(value)));
      if (product) return product;
    } catch {
      // Continue to other structured-data blocks if a page has malformed JSON-LD.
    }
  }
  return null;
}

function parsePriceCents(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const text = String(value).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const amount = Number(text);
  if (!Number.isFinite(amount) || amount < 0) return null;
  const cents = Math.round(amount * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

function getBooktopiaPriceCents(product, isbn) {
  const offers = Array.isArray(product.offers)
    ? product.offers
    : product.offers && typeof product.offers === 'object'
      ? [product.offers]
      : [];

  for (const offer of offers) {
    if (!offer || typeof offer !== 'object' || offer.priceCurrency !== 'AUD') continue;
    if (offer.seller && typeof offer.seller.name === 'string'
      && offer.seller.name.toLowerCase() !== 'booktopia') continue;
    if (offer.url) {
      let offerUrl;
      try {
        offerUrl = new URL(offer.url);
      } catch {
        continue;
      }
      if (!BOOKTOPIA_ORIGINS.has(offerUrl.origin)) continue;
      const offerIsbn = offerUrl.pathname.match(/\/book\/([0-9Xx-]+)\.html$/);
      if (offerIsbn && !equivalentIsbns(isbn)
        .has(offerIsbn[1].replace(/-/g, '').toUpperCase())) continue;
    }
    const priceCents = parsePriceCents(offer.price);
    if (priceCents !== null) return priceCents;
  }
  return null;
}

function getAuthorName(product) {
  const authors = Array.isArray(product.author) ? product.author : [product.author];
  return authors
    .map(author => typeof author === 'string' ? author : author && author.name)
    .filter(name => typeof name === 'string' && name.trim())
    .map(name => name.trim())
    .join(' & ') || null;
}

async function fetchBooktopiaPage(url, fetchPage) {
  let currentUrl = new URL(url);
  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchPage(currentUrl.href, {
        headers: {
          accept: 'text/html,application/xhtml+xml',
          'user-agent': 'Mozilla/5.0 (compatible; CollectionParadisePriceLookup/1.0)',
        },
        redirect: 'manual',
        signal: controller.signal,
      });

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers && response.headers.get('location');
        if (!location) throw new Error('Booktopia redirected without a location.');
        currentUrl = new URL(location, currentUrl);
        if (!BOOKTOPIA_ORIGINS.has(currentUrl.origin)) {
          throw new Error('Booktopia redirected to an unexpected host.');
        }
        continue;
      }

      const html = response.ok ? await response.text() : null;
      if (html !== null && Buffer.byteLength(html, 'utf8') > MAX_RESPONSE_BYTES) {
        throw new Error('Booktopia product response exceeded the supported size.');
      }
      return { response, url: currentUrl.href, html };
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new Error('Booktopia returned too many redirects.');
}

async function lookupBooktopiaPrice(rawEntry, fetchPage = globalThis.fetch) {
  const entry = rawEntry && typeof rawEntry === 'object'
    && Object.hasOwn(rawEntry, 'requestedFormat') && typeof rawEntry.isbn === 'string'
    ? rawEntry
    : parsePriceEntry(rawEntry);
  if (!entry) throw new Error('A valid ISBN and optional title and author are required.');
  if (typeof fetchPage !== 'function') throw new Error('Booktopia price lookup is unavailable.');

  const { response, url, html } = await fetchBooktopiaPage(buildBooktopiaUrl(entry), fetchPage);
  if (response.status === 404) return { lookupStatus: 'not_found', entry };
  if (!response.ok) throw new Error(`Booktopia returned HTTP ${response.status}.`);

  const product = findExactProduct(html, entry.isbn);
  if (!product) return { lookupStatus: 'not_found', entry };

  const priceCents = getBooktopiaPriceCents(product, entry.isbn);
  const purchaseLink = new URL(url).href;
  return {
    lookupStatus: priceCents === null ? 'price_unavailable' : 'verified',
    entry,
    product,
    purchaseLink,
    priceCents,
    priceAUD: priceCents === null ? null : priceCents / 100,
    title: typeof product.name === 'string' ? product.name : entry.title,
    author: getAuthorName(product) || entry.author,
  };
}

module.exports = { lookupBooktopiaPrice, parsePriceEntry };
