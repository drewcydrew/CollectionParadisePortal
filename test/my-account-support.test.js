const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/my-account.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../public/my-account.html'), 'utf8');

function createPage() {
  const messages = [];
  const window = {
    location: { origin: 'http://localhost', search: '?embed=1' }, scrollY: 0,
    parent: { postMessage: (message, origin) => messages.push({ message, origin }) },
    setTimeout() {}, clearTimeout() {}, addEventListener() {}
  };
  window.self = window;
  window.top = window.parent;
  const main = { scrollHeight: 400, getBoundingClientRect: () => ({ top: 0, height: 400 }) };
  const context = vm.createContext({
    window, URLSearchParams, console,
    document: {
      addEventListener() {}, getElementById: () => null,
      querySelector: selector => selector === 'main' ? main : null,
      body: { scrollHeight: 50000 }, documentElement: { scrollHeight: 50000 }
    }
  });
  vm.runInContext(source, context);
  return { window, messages, main, context };
}

test('My Account no longer renders the support request form or submits support tickets', () => {
  assert.doesNotMatch(html, /my-account-support|supportRequestHeading|supportRequestForm/);
  assert.doesNotMatch(source, /submitSupportRequest|supportRequestForm|\/api\/support-tickets/);
});

test('frame measurement ignores viewport-inflated body height and avoids duplicate reports', () => {
  const page = createPage();
  page.context.notifyParentFrameHeight();
  page.context.notifyParentFrameHeight();
  assert.equal(page.messages.length, 1);
  assert.equal(page.messages[0].message.height, 424);
  assert.equal(page.messages[0].origin, 'http://localhost');
  page.main.scrollHeight = 600;
  page.context.notifyParentFrameHeight();
  assert.equal(page.messages[1].message.height, 624);
  page.main.scrollHeight = 400;
  page.context.notifyParentFrameHeight();
  assert.equal(page.messages[2].message.height, 424);
});