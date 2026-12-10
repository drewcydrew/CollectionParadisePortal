const SUPPLIER_ORIGIN = 'https://www.harryhartog.com.au';
const SUGGEST_PATH = '/search/suggest.json';
const REQUEST_TIMEOUT_MS = 10000;

function createSuggestUrl(title) {
  const url = new URL(SUGGEST_PATH, SUPPLIER_ORIGIN);
  url.searchParams.set('resources[type]', 'product');
  url.searchParams.set('resources[options][unavailable_products]', 'show');
  url.searchParams.set('q', title);
  return url;
}

function parseProduct(product) {
  if (!product || typeof product !== 'object'
    || typeof product.title !== 'string' || !product.title.trim()
    || (typeof product.price_max !== 'string' && typeof product.price_max !== 'number')
    || typeof product.url !== 'string') {
    throw new Error('Harry Hartog returned an invalid product result.');
  }

  const priceAUD = typeof product.price_max === 'number'
    ? product.price_max
    : Number(product.price_max.trim());
  const priceCents = Math.round(priceAUD * 100);
  if (!Number.isFinite(priceAUD) || priceAUD < 0 || !Number.isSafeInteger(priceCents)) {
    throw new Error('Harry Hartog returned an invalid product price.');
  }

  let purchaseUrl;
  try {
    purchaseUrl = new URL(product.url, SUPPLIER_ORIGIN);
  } catch {
    throw new Error('Harry Hartog returned an invalid product URL.');
  }

  if ((purchaseUrl.protocol !== 'https:' && purchaseUrl.protocol !== 'http:')
    || purchaseUrl.hostname !== new URL(SUPPLIER_ORIGIN).hostname
    || purchaseUrl.port) {
    throw new Error('Harry Hartog returned an invalid product URL.');
  }

  return {
    title: product.title.trim(),
    priceAUD: priceCents / 100,
    purchaseLink: purchaseUrl.href,
  };
}

async function lookupTitle(title, fetchImpl = globalThis.fetch) {
  const url = createSuggestUrl(title);
  console.info(`[Harry Hartog] Supplier lookup URL: ${url}`);
  const response = await fetchImpl(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Harry Hartog search returned HTTP ${response.status}.`);
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error('Harry Hartog returned invalid JSON.');
  }

  const products = payload?.resources?.results?.products;
  if (!Array.isArray(products)) {
    throw new Error('Harry Hartog returned an invalid search response.');
  }

  const firstProduct = products[0];
  return {
    queryTitle: title,
    ...(firstProduct ? parseProduct(firstProduct) : {
      title: null,
      priceAUD: null,
      purchaseLink: null,
    }),
  };
}

module.exports = { lookupTitle };
