const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const express = require('express');
const sharp = require('sharp');
const createRoute = require('../routes/coverimagebyname');
const { proxyCoverImage, resolveCoverType } = require('../routes/coverimages');

async function withServer(router, run) {
  const app = express();
  app.use('/api/coverimagebyname', router);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${server.address().port}/api/coverimagebyname`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

function fakeGet({ status = 200, contentType = 'image/gif', data = Buffer.from('image bytes'), timeout = false, error = null } = {}) {
  return (url, callback) => {
    const request = new EventEmitter();
    request.setTimeout = (_ms, handler) => {
      if (timeout) setImmediate(handler);
    };
    request.destroy = () => {};
    if (error) {
      setImmediate(() => request.emit('error', error));
    } else if (!timeout) {
      const response = Readable.from([data]);
      response.statusCode = status;
      response.headers = { 'content-type': contentType };
      setImmediate(() => callback(response));
    }
    return request;
  };
}

test('cover-by-name validates title and returns the resolved image and requested size', async () => {
  const seen = [];
  const lookup = async title => {
    seen.push(title);
    return { found: true, data: { isbn: '9781234567890' } };
  };
  const proxy = (res, isbn, type) => {
    assert.equal(isbn, '9781234567890');
    assert.equal(type, 'SC.GIF');
    proxyCoverImage(res, isbn, type, false, fakeGet());
  };
  await withServer(createRoute(null, null, {}, { lookup, proxy }), async base => {
    assert.equal((await fetch(base)).status, 400);
    assert.equal((await fetch(base + '?title=%20')).status, 400);
    assert.equal((await fetch(base + '?title=a&title=b')).status, 400);
    const response = await fetch(base + '?title=The%20Hobbit%20%26%20friends&size=small');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/gif');
    assert.equal(await response.text(), 'image bytes');
    assert.deepEqual(seen, ['The Hobbit & friends']);
  });
});

test('cover-by-name reports missing ISBN, lookup failure and invalid upstream image', async () => {
  const lookup = async title => {
    if (title === 'Missing') return { found: true, data: { isbn: null } };
    if (title === 'Failure') throw new Error('lookup unavailable');
    return { found: true, data: { isbn: '9781234567890' } };
  };
  const proxy = (res, isbn, type) => proxyCoverImage(res, isbn, type, false, fakeGet({ contentType: 'text/html' }));
  await withServer(createRoute(null, null, {}, { lookup, proxy }), async base => {
    assert.equal((await fetch(base + '?title=Missing')).status, 404);
    assert.equal((await fetch(base + '?title=Failure')).status, 502);
    const invalid = await fetch(base + '?title=Other');
    assert.equal(invalid.status, 502);
    assert.equal((await invalid.json()).error_code, 'INVALID_COVER_IMAGE');
  });
});

test('shared image proxy handles upstream timeout and preserves size aliases', async () => {
  const lookup = async () => ({ found: true, data: { isbn: '9781234567890' } });
  const proxy = (res, isbn, type) => proxyCoverImage(res, isbn, type, false, fakeGet({ timeout: true }));
  await withServer(createRoute(null, null, {}, { lookup, proxy }), async base => {
    const response = await fetch(base + '?title=Timeout');
    assert.equal(response.status, 504);
    assert.match((await response.json()).error, /timed out/);
  });
  assert.equal(resolveCoverType({ size: 'medium' }), 'MC.GIF');
  assert.equal(resolveCoverType({ type: 'SC.GIF' }), 'SC.GIF');
  assert.equal(resolveCoverType({}), 'LC.GIF');
});

test('shared image proxy preserves metadata response and dimensions', async () => {
  const image = await sharp({
    create: { width: 3, height: 2, channels: 3, background: '#ff0000' }
  }).png().toBuffer();
  const lookup = async () => ({ found: true, data: { isbn: '9781234567890' } });
  const proxy = (res, isbn, type) =>
    proxyCoverImage(res, isbn, type, true, fakeGet({ data: image, contentType: 'image/png' }));
  await withServer(createRoute(null, null, {}, { lookup, proxy }), async base => {
    const response = await fetch(base + '?title=Metadata&size=medium');
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.isbn, '9781234567890');
    assert.equal(body.type, 'MC.GIF');
    assert.equal(body.format, 'png');
    assert.equal(body.width, 3);
    assert.equal(body.height, 2);
    assert.equal(body.size, image.length);
  });
});

test('concurrent requests for the same title share the metadata lookup', async () => {
  let count = 0;
  const lookup = async () => {
    count += 1;
    await new Promise(resolve => setTimeout(resolve, 40));
    return { found: true, data: { isbn: '9781234567890' } };
  };
  const proxy = res => res.type('image/gif').send('cover');
  await withServer(createRoute(null, null, {}, { lookup, proxy }), async base => {
    const responses = await Promise.all([
      fetch(base + '?title=Shared'), fetch(base + '?title=Shared'), fetch(base + '?title=Shared')
    ]);
    assert.deepEqual(responses.map(response => response.status), [200, 200, 200]);
    assert.equal(count, 1);
  });
});

test('default lookup resolves a title through the existing metadata provider pipeline', async () => {
  const originalFetch = global.fetch;
  const previousKey = process.env.ISBNDB_API_KEY;
  const cacheValues = new Map();
  const cache = {
    get: key => cacheValues.get(key),
    set: (key, value) => cacheValues.set(key, value)
  };
  process.env.ISBNDB_API_KEY = 'test-key';
  global.fetch = async url => {
    if (String(url).includes('/books/')) {
      return { ok: true, json: async () => ({ books: [{ title: 'The Hobbit', isbn13: '9781234567890' }] }) };
    }
    if (String(url).includes('/book/')) {
      return { ok: true, json: async () => ({ book: { title: 'The Hobbit', isbn13: '9781234567890' } }) };
    }
    throw new Error('Unexpected provider request');
  };
  try {
    const proxy = (res, isbn) => res.type('image/gif').send(isbn);
    await withServer(createRoute(null, null, cache, { proxy }), async base => {
      const response = await originalFetch(base + '?title=The%20Hobbit');
      assert.equal(response.status, 200);
      assert.equal(await response.text(), '9781234567890');
    });
  } finally {
    global.fetch = originalFetch;
    if (previousKey === undefined) delete process.env.ISBNDB_API_KEY;
    else process.env.ISBNDB_API_KEY = previousKey;
  }
});

test('title cover route limits concurrent requests for different titles', async () => {
  let active = 0;
  let peak = 0;
  const lookup = async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 20));
    active -= 1;
    return { found: true, data: { isbn: '9781234567890' } };
  };
  const proxy = res => res.type('image/gif').send('cover');
  await withServer(createRoute(null, null, {}, { lookup, proxy }), async base => {
    const responses = await Promise.all(Array.from({ length: 10 }, (_, index) =>
      fetch(base + '?title=Title' + index)));
    assert.ok(responses.every(response => response.status === 200));
    assert.equal(peak, 4);
  });
});
