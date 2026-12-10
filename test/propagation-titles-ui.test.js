const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'propagation-titles.js'), 'utf8');
const htmlSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'propagation-titles.html'), 'utf8');
const functions = source.slice(0, source.indexOf("\ndocument.getElementById('propagationProfileForm').addEventListener"));

function createHarness() {
  const elements = new Map();
  const labels = new Map();
  const frames = [];
  const messages = [];
  const documentListeners = new Map();
  const windowListeners = new Map();
  const previews = { '.propagation-draft-state': [], '.propagation-draft-summary': [] };
  let observed;
  const document = {
    activeElement: null,
    getElementById: id => {
      if (!elements.has(id)) {
        const element = new Element('div');
        element.id = id;
        elements.set(id, element);
      }
      return elements.get(id);
    },
    createElement: tag => new Element(tag),
    createTextNode: text => ({ textContent: text }),
    querySelector: selector => {
      if (!labels.has(selector)) labels.set(selector, new Element('label'));
      return labels.get(selector);
    },
    querySelectorAll: selector => previews[selector] || [],
    addEventListener: (type, listener) => documentListeners.set(type, listener)
  };
  class Element {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attributes = {};
      this.listeners = new Map();
      this.style = {};
      this.value = '';
      this.textContent = '';
      this.disabled = false;
      this.selected = false;
      this.hidden = false;
      this.bottom = 480;
    }
    get options() { return this.children; }
    get selectedOptions() { return this.options.filter(option => option.selected); }
    append(...children) {
      children.forEach(child => {
        child.parentElement = this;
        this.children.push(child);
      });
    }
    replaceChildren(...children) {
      this.children = [];
      this.append(...children);
    }
    insertAdjacentElement(_position, element) { this.adjacent = element; }
    setAttribute(name, value) { this.attributes[name] = value; }
    getAttribute(name) { return this.attributes[name]; }
    addEventListener(type, listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(listener);
    }
    dispatchEvent(event) {
      if (!event.target) event.target = this;
      for (const listener of this.listeners.get(event.type) || []) listener(event);
    }
    querySelectorAll(selector) {
      return this.children.flatMap(child => {
        if (child.tagName === 'INPUT') {
          return selector.includes(':not(:disabled)') && child.disabled ? [] : [child];
        }
        return child.querySelectorAll ? child.querySelectorAll(selector) : [];
      });
    }
    contains(element) {
      return element === this || this.children.some(child => child === element ||
        (child.contains && child.contains(element)));
    }
    focus() { document.activeElement = this; }
    getBoundingClientRect() { return { bottom: this.bottom }; }
  }
  const parent = { postMessage: (data, origin) => messages.push({ data, origin }) };
  const window = {
    location: { search: '?embed=1', origin: 'http://localhost' },
    parent,
    scrollY: 0,
    requestAnimationFrame: callback => frames.push(callback),
    addEventListener: (type, listener) => windowListeners.set(type, listener)
  };
  const context = vm.createContext({
    document, window, URLSearchParams, Event: class {
      constructor(type) { this.type = type; }
    },
    Option: class extends Element {
      constructor(text, value) {
        super('option');
        this.textContent = text;
        this.value = value;
      }
    },
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; observed = this; }
      observe(element) { this.element = element; }
    }
  });
  vm.runInContext(functions, context);
  const run = code => vm.runInContext(code, context);
  const get = document.getElementById;
  const flush = () => {
    while (frames.length) frames.shift()();
  };
  return {
    context, document, window, get, run, flush, frames, messages, previews,
    documentListeners, windowListeners, get observed() { return observed; }
  };
}

function enhance(h, id = 'propagationCollectionCode') {
  h.get(id).setAttribute('aria-describedby', `${id}Status`);
  h.run(`enhancePropagationCodeSelect(document.getElementById('${id}'), 'Codes', 'Select codes')`);
  const [trigger, options] = h.get(id).adjacent.children;
  return { trigger, options, wrapper: h.get(id).adjacent };
}

function keyboard(key) {
  return { type: 'keydown', key, preventDefault() { this.prevented = true; } };
}

test('code dropdowns preserve canonical multi-selection, summaries, focus, and disabled state', () => {
  const h = createHarness();
  const select = h.get('propagationCollectionCode');
  h.run("populateCodeSelect(document.getElementById('propagationCollectionCode'), ['FIC', 'HISTORY', 'SCIENCE'])");
  const { trigger, options, wrapper } = enhance(h);
  assert.equal(select.hidden, true);
  assert.equal(trigger.children[0].textContent, 'Select codes');
  assert.equal(options.hidden, true);
  trigger.dispatchEvent({ type: 'click' });
  for (const checkbox of options.querySelectorAll('input')) {
    checkbox.checked = true;
    checkbox.dispatchEvent({ type: 'change' });
  }
  assert.deepEqual(select.selectedOptions.map(option => option.value), ['FIC', 'HISTORY', 'SCIENCE']);
  assert.equal(trigger.children[0].textContent, 'FIC, HISTORY +1 more');
  assert.equal(trigger.getAttribute('aria-label'), 'Codes: FIC, HISTORY, SCIENCE');
  assert.equal(options.hidden, false);
  wrapper.dispatchEvent(keyboard('Home'));
  assert.equal(h.document.activeElement.value, 'FIC');
  wrapper.dispatchEvent(keyboard('ArrowDown'));
  assert.equal(h.document.activeElement.value, 'HISTORY');
  wrapper.dispatchEvent(keyboard('End'));
  assert.equal(h.document.activeElement.value, 'SCIENCE');
  wrapper.dispatchEvent(keyboard('Escape'));
  assert.equal(options.hidden, true);
  assert.equal(h.document.activeElement, trigger);
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  trigger.dispatchEvent({ type: 'click' });
  h.documentListeners.get('pointerdown')({ target: h.get('outside') });
  assert.equal(options.hidden, true);
  select.disabled = true;
  h.run("refreshPropagationCodeDropdown(document.getElementById('propagationCollectionCode'))");
  assert.equal(trigger.disabled, true);
  assert.ok(options.querySelectorAll('input').every(input => input.disabled));
});

test('collection reload keeps valid selections and only the latest response, with explicit errors', async () => {
  const h = createHarness();
  h.run("populateCodeSelect(document.getElementById('propagationCollectionCode'), ['FIC', 'SCIENCE'], ['FIC', 'SCIENCE'])");
  h.run("populateCodeSelect(document.getElementById('propagationLibraryCode'), ['MAIN'], ['MAIN'])");
  const { trigger, options } = enhance(h);
  const requests = [];
  h.context.fetch = url => new Promise(resolve => requests.push({ url, resolve }));
  const first = h.run('loadPropagationCollections()');
  assert.equal(trigger.disabled, true);
  assert.equal(requests[0].url, '/api/collection-codes?libraryCode=MAIN');
  const second = h.run('loadPropagationCollections()');
  requests[1].resolve({ ok: true, json: async () => ['FIC', 'HISTORY'] });
  await second;
  requests[0].resolve({ ok: true, json: async () => ['SCIENCE'] });
  await first;
  assert.equal(trigger.disabled, false);
  assert.deepEqual(h.get('propagationCollectionCode').selectedOptions.map(option => option.value), ['FIC']);
  assert.equal(trigger.children[0].textContent, 'FIC');
  assert.deepEqual(options.querySelectorAll('input').map(input => input.value), ['FIC', 'HISTORY']);
  const failure = h.run('loadPropagationCollections()');
  requests[2].resolve({ ok: false, status: 503 });
  await failure;
  assert.equal(trigger.disabled, true);
  assert.equal(options.querySelectorAll('input').length, 0);
  assert.match(h.get('propagationCollectionStatus').textContent, /Could not load collection codes.*503/);
});

test('empty collections and failed library loading stay disabled with visible explanations', async () => {
  const h = createHarness();
  const collections = enhance(h);
  const libraries = enhance(h, 'propagationLibraryCode');
  h.context.fetch = async () => ({ ok: true, json: async () => [] });
  await h.run('loadPropagationCollections()');
  assert.equal(collections.trigger.disabled, true);
  assert.match(h.get('propagationCollectionStatus').textContent, /No collections are available/);
  h.context.fetch = async () => ({ ok: false, status: 500 });
  await h.run('initializePropagationCodeSelects()');
  assert.equal(libraries.trigger.disabled, true);
  assert.match(h.get('propagationLibraryStatus').textContent, /Could not load library codes.*500/);
  assert.match(h.get('propagationCollectionStatus').textContent, /cannot be loaded/);
});

test('intrinsic iframe sizing grows, shrinks, coalesces, and accepts only same-origin parent requests', () => {
  const h = createHarness();
  h.run('initializePropagationSizing(); scheduleFrameHeightUpdate(); scheduleFrameHeightUpdate()');
  assert.equal(h.observed.element, h.get('propagationContent'));
  assert.equal(h.frames.length, 1);
  h.flush();
  assert.equal(h.messages[0].data.height, 496);
  assert.equal(h.messages[0].origin, 'http://localhost');
  h.get('propagationContent').bottom = 1300;
  h.observed.callback();
  h.flush();
  assert.equal(h.messages[1].data.height, 1316);
  h.get('propagationContent').bottom = 400;
  h.observed.callback();
  h.flush();
  assert.equal(h.messages[2].data.height, 416);
  h.observed.callback();
  h.flush();
  assert.equal(h.messages.length, 3);
  const listener = h.windowListeners.get('message');
  listener({ source: h.window.parent, origin: 'http://untrusted', data: { type: 'request-frame-resize' } });
  listener({ source: {}, origin: 'http://localhost', data: { type: 'request-frame-resize' } });
  h.flush();
  assert.equal(h.messages.length, 3);
  listener({ source: h.window.parent, origin: 'http://localhost', data: { type: 'request-frame-resize' } });
  h.flush();
  assert.equal(h.messages.length, 4);
  assert.equal(h.messages[3].data.height, 416);
  h.window.location.search = '';
  h.get('propagationContent').bottom = 1000;
  h.run('notifyPropagationFrameHeight()');
  assert.equal(h.messages.length, 4);
});

test('resize event fallbacks remain available without ResizeObserver', () => {
  const h = createHarness();
  h.context.ResizeObserver = undefined;
  h.run('initializePropagationSizing()');
  h.documentListeners.get('toggle')();
  h.documentListeners.get('input')();
  h.documentListeners.get('pointerup')();
  h.windowListeners.get('resize')();
  assert.equal(h.frames.length, 1);
  h.flush();
  assert.equal(h.messages[0].data.height, 496);
});

function setupDraft(h) {
  h.context.draft = {
    summary: 'History readers',
    libraryCodes: ['MAIN'],
    collectionCodes: ['FIC'],
    subtopics: [{ name: 'History', percent: 100, description: 'Historical titles' }],
    readerCharacteristics: [], circulationInsights: [], collectionGaps: []
  };
  h.run('getProfileDraft = () => draft');
  const values = {
    propagationTopTitleCount: '100', propagationRecentMonths: '24', propagationTitleCount: '20', propagationRecentYears: '2',
    propagationTopAuthorCount: '25',
    propagationRecentPercent: '25', propagationForthcomingPercent: '25',
    propagationFoundationalPercent: '25', propagationGapsPercent: '25',
    propagationProfileModel: 'gpt-6-luna', propagationRecommendationModel: 'gpt-6-luna',
    propagationProfilePrompt: 'Profile prompt', propagationRecommendationPrompt: 'Recommendation prompt'
  };
  for (const [id, value] of Object.entries(values)) h.get(id).value = value;
  h.run("populateCodeSelect(document.getElementById('propagationLibraryCode'), ['MAIN'], ['MAIN'])");
  h.run("populateCodeSelect(document.getElementById('propagationCollectionCode'), ['FIC'], ['FIC'])");
}

test('compact controls retain both request shapes and reveal pending JSON or invalid draft fields', () => {
  const h = createHarness();
  setupDraft(h);
  h.context.draft.libraryCodes = ['PROFILE-LIB'];
  h.context.draft.collectionCodes = ['PROFILE-COLLECTION'];
  assert.deepEqual(JSON.parse(JSON.stringify(h.run("buildRequestBody('profile')"))), {
    action: 'profile', collectionCode: ['FIC'], topTitleCount: 100, topAuthorCount: 25, recentMonths: 24,
    libraryCode: ['MAIN'], profileModel: 'gpt-6-luna', profilePrompt: 'Profile prompt'
  });
  h.get('propagationTopAuthorCount').value = '0';
  assert.equal(h.run("buildRequestBody('profile')").topAuthorCount, 0);
  h.get('propagationTopAuthorCount').value = '25';
  const recommendations = JSON.parse(JSON.stringify(h.run("buildRequestBody('recommendations')")));
  assert.deepEqual(recommendations, {
    action: 'recommendations', topTitleCount: 100,
    recommendationModel: 'gpt-6-luna', recommendationPrompt: 'Recommendation prompt',
    titleCount: 20, recentYears: 2,
    categoryMix: { recent: 25, forthcoming: 25, foundational: 25, gaps: 25 },
    readerProfile: h.context.draft
  });

  h.context.draft.libraryCodes = ['MAIN', 'EAST'];
  const scopedRecommendations = JSON.parse(JSON.stringify(h.run("buildRequestBody('recommendations')")));
  assert.deepEqual(scopedRecommendations.readerProfile.libraryCodes, ['MAIN', 'EAST']);
  assert.equal(Object.hasOwn(scopedRecommendations, 'libraryCode'), false);
  assert.equal(Object.hasOwn(scopedRecommendations, 'collectionCode'), false);
  const advanced = h.document.createElement('details');
  advanced.append(h.get('propagationProfileJson'));
  h.run('advancedProfileJsonDirty = true');
  assert.throws(() => h.run("buildRequestBody('recommendations')"), /Apply your advanced JSON/);
  assert.equal(advanced.open, true);
  assert.equal(h.document.activeElement, h.get('propagationProfileJson'));
  h.run('advancedProfileJsonDirty = false');
  h.context.draft.subtopics = [];
  assert.throws(() => h.run("buildRequestBody('recommendations')"), /Add at least one subtopic/);
  assert.equal(h.document.activeElement, h.get('propagationProfileSummaryInput'));
  h.run('promptDefaultsLoaded = true');
  h.get('propagationProfilePrompt').value = '';
  assert.throws(() => h.run("buildRequestBody('profile')"), /Reader-profile prompt cannot be empty/);
  assert.equal(h.document.activeElement, h.get('propagationProfilePrompt'));
  h.get('propagationRecommendationPrompt').value = '';
  assert.throws(() => h.run("buildRequestBody('recommendations')"), /Recommendation prompt cannot be empty/);
  assert.equal(h.document.activeElement, h.get('propagationRecommendationPrompt'));
});

test('dropdown scope is read only when generating a profile and does not rewrite profile JSON', async () => {
  const h = createHarness();
  setupDraft(h);
  h.run("populateCodeSelect(document.getElementById('propagationLibraryCode'), ['MAIN', 'EAST'], ['MAIN'])");
  h.get('propagationProfileJson').value = JSON.stringify(h.context.draft, null, 2);
  h.context.fetch = async url => {
    assert.equal(url, '/api/collection-codes?libraryCode=EAST');
    return { ok: true, json: async () => ['SCIENCE'] };
  };
  h.run('initializePropagationScopeListeners()');

  const librarySelect = h.get('propagationLibraryCode');
  librarySelect.options.forEach(option => { option.selected = option.value === 'EAST'; });
  librarySelect.dispatchEvent({ type: 'change' });
  const collectionSelect = h.get('propagationCollectionCode');
  collectionSelect.options.forEach(option => { option.selected = false; });
  collectionSelect.dispatchEvent({ type: 'change' });
  await new Promise(resolve => setImmediate(resolve));
  collectionSelect.options.forEach(option => { option.selected = option.value === 'SCIENCE'; });

  const profile = JSON.parse(h.get('propagationProfileJson').value);
  assert.deepEqual(profile.libraryCodes, ['MAIN']);
  assert.deepEqual(profile.collectionCodes, ['FIC']);
  const profileRequest = JSON.parse(JSON.stringify(h.run("buildRequestBody('profile')")));
  assert.deepEqual(profileRequest.libraryCode, ['EAST']);
  assert.deepEqual(profileRequest.collectionCode, ['SCIENCE']);
  const recommendationRequest = JSON.parse(JSON.stringify(h.run("buildRequestBody('recommendations')")));
  assert.deepEqual(recommendationRequest.readerProfile.libraryCodes, ['MAIN']);
  assert.deepEqual(recommendationRequest.readerProfile.collectionCodes, ['FIC']);
});

test('profile evidence controls include titles, authors, and the demand window side by side', () => {
  assert.match(htmlSource, /id="propagationTopTitleCount" type="number" min="0" max="200"/);
  assert.match(htmlSource, /id="propagationTopAuthorCount" type="number" min="0" max="50" step="1" value="25"/);
  assert.match(htmlSource, /id="propagationRecentMonths" type="number" min="1" max="120"/);
  assert.match(htmlSource, /grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
});

test('recommendation settings summarize equal and custom percentages without changing values', () => {
  const h = createHarness();
  setupDraft(h);
  h.run('updatePropagationMixSummary()');
  assert.equal(h.get('propagationMixSummary').textContent, '(25% each)');
  h.get('propagationRecentPercent').value = '40';
  h.get('propagationGapsPercent').value = '10';
  h.run('updatePropagationMixSummary()');
  assert.equal(h.get('propagationMixSummary').textContent, '(40% / 25% / 25% / 10%)');
  assert.equal(h.get('propagationMixSummary').title, 'Recent: 40%, Forthcoming: 25%, Foundational: 25%, Gaps: 10%');
});

test('recommendations require collection scope on the active profile', () => {
  const h = createHarness();
  setupDraft(h);
  h.context.draft.collectionCodes = [];
  assert.throws(
    () => h.run("buildRequestBody('recommendations')"),
    /Assign at least one collection code to this reader profile/
  );
});

test('loading profile scope preserves codes absent from refreshed dropdown options', async () => {
  const h = createHarness();
  h.get('propagationProfileJson').value = JSON.stringify({
    summary: 'History readers',
    libraryCodes: ['OLDLIB'],
    collectionCodes: ['ARCHIVE'],
    subtopics: [{ name: 'History', percent: 100, description: 'Historical titles' }]
  });
  h.context.fetch = async url => {
    assert.equal(url, '/api/collection-codes?libraryCode=OLDLIB');
    return { ok: true, json: async () => ['FIC'] };
  };
  h.run("populateCodeSelect(document.getElementById('propagationLibraryCode'), ['MAIN'])");
  h.run('profileCodeOptionsLoaded = true');

  await h.run("setProfileScope({libraryCodes: ['OLDLIB'], collectionCodes: ['ARCHIVE']})");

  const savedJson = JSON.parse(h.get('propagationProfileJson').value);
  assert.deepEqual(savedJson.libraryCodes, ['OLDLIB']);
  assert.deepEqual(savedJson.collectionCodes, ['ARCHIVE']);
  assert.deepEqual(
    JSON.parse(JSON.stringify(h.run("selectedValues(document.getElementById('propagationLibraryCode'))"))),
    ['OLDLIB']
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(h.run("selectedValues(document.getElementById('propagationCollectionCode'))"))),
    ['ARCHIVE']
  );
  assert.match(h.get('propagationCollectionStatus').textContent, /profile scope is preserved/);
});

test('interest bar helpers keep totals at 100 and move share only between neighbours', () => {
  const h = createHarness();
  const run = code => JSON.parse(JSON.stringify(h.run(code)));
  assert.deepEqual(run('normalisePercentList([50, 30, 10])'), [56, 33, 11]);
  assert.equal(run('normalisePercentList([1, 1, 1])').reduce((a, b) => a + b, 0), 100);
  assert.deepEqual(run('moveBoundary([40, 30, 30], 0, 10)'), [50, 20, 30]);
  assert.deepEqual(run('moveBoundary([40, 30, 30], 0, 500)'), [69, 1, 30]);
  assert.deepEqual(run('moveBoundary([40, 30, 30], 1, -500)'), [40, 1, 59]);
});

test('profile preview shows the full summary and a segmented bar with handles', () => {
  const h = createHarness();
  setupDraft(h);
  h.context.draft.summary = 'Long profile summary '.repeat(30);
  h.context.draft.subtopics = [
    { name: 'History', percent: 60, description: 'Past' },
    { name: 'Science', percent: 40, description: 'Facts' }
  ];
  h.run('updateProfilePreview()');
  assert.equal(h.get('propagationOverviewSummary').textContent, h.context.draft.summary);
  const [bar, legend] = h.get('propagationInterestBar').children;
  const segments = bar.children.filter(node => node.tagName === 'BUTTON');
  const handles = bar.children.filter(node => node.attributes.role === 'slider');
  assert.deepEqual(segments.map(node => node.style.width), ['60%', '40%']);
  assert.equal(handles.length, 1);
  assert.equal(handles[0].attributes['aria-valuenow'], '60');
  assert.equal(legend.children.length, 2);
});

test('recommended titles render full details with category accents inside the recommendation panel', () => {
  const h = createHarness();
  h.run(`renderTitles([
    { title: 'Recent title', author: 'A. Author', isbn: '123', category: 'Recent', subtopic: 'History', publicationDate: '2025', rationale: 'Fits the readers.' },
    { title: 'Gap title', category: 'Collection gaps', rationale: 'Fills a gap.' },
    { title: 'Other title', category: 'Other' }
  ])`);
  const cards = h.get('propagationTitleCards').children;
  assert.deepEqual(cards.map(card => card.className), [
    'propagation-title-card category-recent',
    'propagation-title-card category-gaps',
    'propagation-title-card'
  ]);
  assert.equal(cards[0].children[0].textContent, 'Recent title');
  assert.equal(cards[0].children[1].textContent, 'A. Author');
  assert.deepEqual(cards[0].children[2].children.map(node => node.textContent), [
    'ISBN', '123', 'Category', 'Recent', 'Subtopic', 'History', 'Published', '2025'
  ]);
  assert.deepEqual(cards[0].children[3].children.map(node => node.textContent), [
    'Why it fits: ', 'Fits the readers.'
  ]);
  assert.equal(h.get('propagationTitlesHeading').textContent, 'Recommended Titles (3)');

  const recommendationPanelStart = htmlSource.indexOf('aria-labelledby="propagationRecommendationHeading"');
  const resultsStart = htmlSource.indexOf('id="propagationResults"');
  const recommendationPanel = htmlSource.slice(recommendationPanelStart, resultsStart);
  assert.ok(recommendationPanel.includes('id="propagationCategoryMixBar"'));
  assert.ok(recommendationPanel.includes('id="propagationTitleCards"'));
  assert.ok(recommendationPanel.includes('id="propagationSaveListBtn"'));
  assert.match(recommendationPanel, /id="propagationCategoryMixBar"[^>]*><\/div>\s*<section id="propagationRecommendedTitles"/);
});

test('bar notes totals other than 100 and offers normalisation', () => {
  const h = createHarness();
  setupDraft(h);
  h.context.draft.subtopics = [
    { name: 'A', percent: 20, description: '' },
    { name: 'B', percent: 20, description: '' }
  ];
  h.run('updateProfilePreview()');
  const note = h.get('propagationInterestBar').children.at(-1);
  assert.match(note.textContent, /Total is 40%/);
  assert.ok(note.children.some(node => node.textContent === 'Normalise to 100%'));
});

test('insight cards group entries by type, track the draft and reveal the editor entry', () => {
  const h = createHarness();
  setupDraft(h);
  h.context.draft.readerCharacteristics = ['Loyal series readers', 'Prefer print'];
  h.context.draft.collectionGaps = ['Few recent travel titles'];
  h.run('updateProfilePreview()');
  const groups = h.get('propagationInsightCards').children;
  assert.deepEqual(groups.map(g => g.className), [
    'propagation-insight-group insight-readers', 'propagation-insight-group insight-gaps'
  ]);
  assert.equal(groups[0].children[0].textContent, 'Reader characteristics (2)');
  assert.deepEqual(groups[0].children[1].children.map(c => c.textContent), ['Loyal series readers', 'Prefer print']);
  h.context.draft.readerCharacteristics = [];
  h.context.draft.collectionGaps = [];
  h.run('updateProfilePreview()');
  assert.equal(h.get('propagationInsightCards').children.length, 0);
  h.run("renderInsightCards(document.getElementById('propagationProfileLists'), { circulationInsights: ['Steady all year'] })");
  const used = h.get('propagationProfileLists').children[0];
  assert.equal(used.children[1].children[0].tagName, 'DIV');
});

test('both panel previews track the shared saved draft, unsaved edits, and pending JSON', () => {
  const h = createHarness();
  setupDraft(h);
  for (const selector of Object.keys(h.previews)) {
    h.previews[selector] = [h.document.createElement('p'), h.document.createElement('p')];
  }
  h.get('propagationSavedProfileName').value = 'History profile';
  h.run("currentSavedProfileId = 1; savedProfileSnapshot = JSON.stringify({name: 'History profile', details: getProfileDraft()}); updateProfilePreview()");
  assert.ok(h.previews['.propagation-draft-state'].every(el => el.textContent === 'Saved profile: History profile'));
  h.context.draft.summary = 'Updated history readers';
  h.run('updateProfilePreview()');
  assert.ok(h.previews['.propagation-draft-state'].every(el => el.textContent === 'Unsaved changes: History profile'));
  assert.ok(h.previews['.propagation-draft-summary'].every(el => el.textContent.includes('Updated history readers')));
  h.run('advancedProfileJsonDirty = true; updateProfilePreview()');
  assert.ok(h.previews['.propagation-draft-state'].every(el => el.textContent.includes('JSON edits not applied')));
  h.context.draft.summary = 'Long profile summary '.repeat(30);
  h.run('updateProfilePreview()');
  assert.equal(h.previews['.propagation-draft-summary'][0].textContent.length, 80);
  assert.match(h.previews['.propagation-draft-summary'][0].title, /Long profile summary/);
});
