const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'book-clubs.js'), 'utf8');

function createBookClubContext() {
  const context = {
    window: { addEventListener() {} },
    document: { addEventListener() {} }
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  return context;
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function setBookClubTitleCatalogue(context, titles) {
  vm.runInContext(`state.bookClubTitles = ${JSON.stringify(titles.map(title => ({ title, barcode: title + '-barcode' })))};
    state.bookClubTitleByKey = new Map(state.bookClubTitles.map(item => [item.title.toLocaleLowerCase(), item]));
    state.bookClubTitlesLoaded = true;`, context);
}

function makeAssignment(title, weekStart, weekEnd, startMonth, endMonth) {
  const [year, month] = endMonth.split('-').map(Number);
  const lastDay = new Date(year, month, 0).getDate();
  return {
    title,
    rank: 1,
    weekStart,
    weekEnd,
    dateStart: startMonth + '-01',
    dateEnd: endMonth + '-' + String(lastDay).padStart(2, '0')
  };
}

function makeResult(monthsPerBook, reassignmentMonths, assignments) {
  return {
    assignments,
    schedule: {
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      monthsPerBook,
      reassignmentMonths
    }
  };
}

test('calendar club ordering is optional, alphabetical and does not change plan order', () => {
  const context = createBookClubContext();
  vm.runInContext(`state.clubs = [
    {name: 'Zebra', preferences: {}}, {name: 'club 10', preferences: {}},
    {name: 'Alpha', preferences: {}}, {name: 'Club 2', preferences: {}}
  ];`, context);
  assert.deepEqual(plain(context.getPlanCalendarClubs()).map(club => club.name),
    ['Zebra', 'club 10', 'Alpha', 'Club 2']);
  vm.runInContext('state.planClubsAlphabetical = true', context);
  assert.deepEqual(plain(context.getPlanCalendarClubs()).map(club => club.name),
    ['Alpha', 'Club 2', 'club 10', 'Zebra']);
  assert.deepEqual(plain(vm.runInContext('state.clubs.map(club => club.name)', context)),
    ['Zebra', 'club 10', 'Alpha', 'Club 2']);
  vm.runInContext('state.planClubsAlphabetical = false', context);
  assert.deepEqual(plain(context.getPlanCalendarClubs()).map(club => club.name),
    ['Zebra', 'club 10', 'Alpha', 'Club 2']);
});

test('calendar alphabetical preference persists locally and defaults off for older state', () => {
  const context = createBookClubContext();
  let saved;
  context.localStorage = {
    setItem(key, value) { saved = value; },
    getItem() { return saved; }
  };
  vm.runInContext('state.planClubsAlphabetical = true', context);
  context.saveState();
  assert.equal(JSON.parse(saved).planClubsAlphabetical, true);
  vm.runInContext('state.planClubsAlphabetical = false', context);
  context.loadState();
  assert.equal(vm.runInContext('state.planClubsAlphabetical', context), true);
  const old = JSON.parse(saved);
  delete old.planClubsAlphabetical;
  saved = JSON.stringify(old);
  context.loadState();
  assert.equal(vm.runInContext('state.planClubsAlphabetical', context), false);
});

test('calendar index retains multi-month assignments and conflicts from every club', () => {
  const context = createBookClubContext();
  const result = makeResult(2, 0, {
    Visible: [makeAssignment('Shared', 1, 2, '2026-01', '2026-02')],
    Offscreen: [makeAssignment('Shared', 2, 3, '2026-02', '2026-03')],
    Empty: []
  });
  const index = context.buildPlanCalendarIndex(result, [1, 2, 3]);
  assert.equal(index.get(1).clubs.get('Visible')[0].title, 'Shared');
  assert.equal(index.get(2).clubs.get('Offscreen')[0].title, 'Shared');
  assert.equal(index.get(3).clubs.has('Visible'), false);
  assert.deepEqual(plain(context.getCalendarOccupancyConflicts(index.get(2).occupancy, 'Visible', 'Shared')), ['Offscreen']);
  assert.equal(index.get(1).occupancy.get('Shared').size, 1);
});

test('manual conflict validation includes a club outside the first batch', () => {
  const context = createBookClubContext();
  const clubs = Array.from({ length: 31 }, (_, i) => ({ name: 'Club ' + i, preferences: {} }));
  const result = makeResult(1, 0, { 'Club 30': [makeAssignment('Shared', 1, 1, '2026-01', '2026-01')] });
  vm.runInContext(`state.clubs = ${JSON.stringify(clubs)};
    state.lastAssignment = ${JSON.stringify(result)};`, context);
  setBookClubTitleCatalogue(context, ['Shared']);
  let message = '';
  context.setPlanStatus = text => { message = text; };
  assert.equal(context.setManualMonthAssignment('Club 0', 1, 'Shared'), false);
  assert.match(message, /Club 30/);
});

test('calendar appends one batch at a time and ignores a replaced view', () => {
  const context = createBookClubContext();
  const rows = [];
  const calendar = { appendChild(row) { rows.push(row); } };
  const loadMore = { hidden: true };
  context.document = {
    getElementById(id) { return id === 'planScheduleCalendar' ? calendar : loadMore; },
    createElement() { return { appendChild() {}, setAttribute() {}, addEventListener() {} }; }
  };
  context.createPlanCalendarCard = () => ({});
  context.updatePlanCalendarStatus = () => {};
  context.requestNotifyParentFrameHeight = () => {};
  vm.runInContext(`planCalendarView = {
    clubs: Array.from({length: 13}, (_, i) => ({name: 'Club ' + i})),
    monthIndexes: [1], rendered: 0
  };`, context);
  const original = vm.runInContext('planCalendarView', context);
  context.appendPlanCalendarBatch(original);
  assert.equal(rows.length, 6);
  assert.equal(loadMore.hidden, false);
  context.appendPlanCalendarBatch(original);
  assert.equal(rows.length, 12);
  vm.runInContext('planCalendarView = null', context);
  context.appendPlanCalendarBatch(original);
  assert.equal(rows.length, 12);
});

test('closed lower sections do not construct their expensive views', () => {
  const context = createBookClubContext();
  context.document.getElementById = id => {
    if (['preferencesSection', 'assignmentCardsSection', 'compactSection'].includes(id)) return { open: false };
    throw new Error('Closed section attempted to render ' + id);
  };
  context.renderPreferencesMatrix();
  context.renderAssignmentCards(makeResult(1, 0, {}));
  context.renderCompactInterrogationView(makeResult(1, 0, {}));
});

test('mid-plan start exposes only complete aligned periods remaining', () => {
  const context = createBookClubContext();
  const result = makeResult(1, 0, { Existing: [makeAssignment('January Book', 1, 1, '2026-01', '2026-01')] });
  const options = plain(context.getClubAdditionStartOptions(result));
  const mayStart = options.find(option => option.monthKey === '2026-05');

  assert.ok(mayStart);
  assert.equal(mayStart.slots.length, 8);
  assert.equal(mayStart.slots[0].weekStart, 5);
  assert.equal(mayStart.slots[7].monthKey, '2026-12');
});

test('multi-month plan start choices align with complete assignment periods', () => {
  const context = createBookClubContext();
  const result = makeResult(2, 0, { Existing: [makeAssignment('January Book', 1, 2, '2026-01', '2026-02')] });
  const options = plain(context.getClubAdditionStartOptions(result));

  assert.deepEqual(options.map(option => option.monthKey), ['2026-01', '2026-03', '2026-05', '2026-07', '2026-09', '2026-11']);
  assert.equal(options.find(option => option.monthKey === '2026-03').slots.length, 5);
});

test('ranked additions keep existing assignment rows unchanged and leave explicit gaps', () => {
  const context = createBookClubContext();
  const result = makeResult(1, 0, {
    Existing: [
      makeAssignment('January Book', 1, 1, '2026-01', '2026-01'),
      makeAssignment('Future Book', 10, 10, '2026-10', '2026-10')
    ]
  });
  const originalAssignments = plain(result.assignments);
  const startOption = plain(context.getClubAdditionStartOptions(result).find(option => option.monthKey === '2026-05'));
  const addition = plain(context.buildFrozenClubAssignments(result, 'New Club', [
    { title: 'Second Choice', rank: 2 },
    { title: 'First Choice', rank: 1 }
  ], startOption, 0));

  assert.deepEqual(plain(result.assignments), originalAssignments);
  assert.deepEqual(addition.assignments.Existing, originalAssignments.Existing);
  assert.deepEqual(addition.newAssignments.map(item => [item.title, item.weekStart, item.rank]), [
    ['First Choice', 5, 1],
    ['Second Choice', 6, 2]
  ]);
  assert.deepEqual(addition.unfilledMonthKeys, ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
});

test('title availability respects frozen assignment cooldowns', () => {
  const context = createBookClubContext();
  const result = makeResult(1, 2, {
    Existing: [makeAssignment('Shared Title', 5, 6, '2026-05', '2026-06')]
  });
  vm.runInContext("state.titles = ['Shared Title'];", context);
  const startOption = plain(context.getClubAdditionStartOptions(result).find(option => option.monthKey === '2026-05'));
  const available = plain(context.getClubAdditionAvailableTitles(result, startOption));

  assert.deepEqual(available.find(entry => entry.title === 'Shared Title').slots.map(slot => slot.weekStart), [9, 10, 11, 12]);
});

test('expanded club assignments and unfilled periods survive the existing plan save/load shape', () => {
  const context = createBookClubContext();
  const result = makeResult(1, 0, {
    Existing: [makeAssignment('January Book', 1, 1, '2026-01', '2026-01')],
    'New Club': [makeAssignment('New Book', 2, 2, '2026-02', '2026-02')]
  });
  result.clubStartMonths = { 'New Club': '2026-02' };
  result.unfilledPeriodsByClub = { 'New Club': ['2026-03'] };
  result.metricsByClub = { Existing: { points: 1, fairnessScore: 100 }, 'New Club': { points: 1, fairnessScore: 100 } };

  vm.runInContext(`
    state.planId = 7;
    state.clubs = [
      { name: 'Existing', preferences: {} },
      { name: 'New Club', preferences: { 'New Book': 1 } }
    ];
    state.titles = ['January Book', 'New Book'];
    state.lastAssignment = ${JSON.stringify(result)};
  `, context);

  const payload = plain(context.buildPlanPayload());
  assert.deepEqual(payload.last_assignment.unfilledPeriodsByClub, { 'New Club': ['2026-03'] });
  assert.deepEqual(payload.assignments.map(row => [row.club_name, row.title, row.assigned_date]), [
    ['Existing', 'January Book', '2026-01-01'],
    ['New Club', 'New Book', '2026-02-01']
  ]);
  const restored = plain(vm.runInContext(
    'migrateLastAssignmentShape(' + JSON.stringify(payload.last_assignment) + ')',
    context
  ));
  assert.deepEqual(restored.unfilledPeriodsByClub, { 'New Club': ['2026-03'] });
  assert.deepEqual(restored.assignments['New Club'][0], payload.last_assignment.assignments['New Club'][0]);
});

test('manual month edits split a multi-month assignment and mark the schedule for rebuild confirmation', () => {
  const context = createBookClubContext();
  const result = makeResult(3, 0, {
    Club: [makeAssignment('Long Book', 1, 3, '2026-01', '2026-03')]
  });
  vm.runInContext(`
    state.clubs = [{ name: 'Club', preferences: { 'Replacement Book': 2 } }];
    state.titles = ['Long Book', 'Replacement Book'];
    state.lastAssignment = ${JSON.stringify(result)};
    state.preferenceQty = 10;
  `, context);
  setBookClubTitleCatalogue(context, ['Replacement Book']);
  ['refreshPreferenceAssignmentIndicators', 'renderAssignmentCards', 'renderCompactInterrogationView', 'updateStats', 'syncPlanControls',
    'saveState', 'setPlanStatus', 'requestNotifyParentFrameHeight'].forEach((name) => {
    context[name] = () => {};
  });

  assert.equal(context.setManualMonthAssignment('Club', 2, 'Replacement Book'), true);

  const assignments = plain(vm.runInContext('state.lastAssignment.assignments.Club', context));
  assert.deepEqual(assignments.map(item => [item.title, item.weekStart, item.weekEnd]), [
    ['Long Book', 1, 1],
    ['Replacement Book', 2, 2],
    ['Long Book', 3, 3]
  ]);
  assert.equal(assignments[0].dateEnd, '2026-01-31');
  assert.equal(assignments[2].dateStart, '2026-03-01');
  assert.equal(vm.runInContext('state.lastAssignment.manualEdits', context), true);
  assert.equal(vm.runInContext('state.isDirty', context), true);
});

test('manual calendar assignments retain their edit marker and dates in the saved plan payload', () => {
  const context = createBookClubContext();
  const result = makeResult(1, 0, {
    Club: [makeAssignment('Manual Pick', 4, 4, '2026-04', '2026-04')]
  });
  result.manualEdits = true;
  vm.runInContext(`
    state.planId = 12;
    state.clubs = [{ name: 'Club', preferences: {} }];
    state.titles = ['Manual Pick'];
    state.lastAssignment = ${JSON.stringify(result)};
  `, context);
  setBookClubTitleCatalogue(context, ['Manual Pick', 'Shared', 'Own']);

  const payload = plain(context.buildPlanPayload());
  assert.equal(payload.last_assignment.manualEdits, true);
  assert.deepEqual(payload.assignments.map(row => [
    row.club_name, row.title, row.assigned_date, row.month_number, row.week_number, row.reference_barcode
  ]), [
    ['Club', 'Manual Pick', '2026-04-01', 4, 4, 'Manual Pick-barcode']
  ]);
  assert.deepEqual(payload.last_assignment.assignments.Club[0], {
    ...result.assignments.Club[0],
    month_number: 4,
    week_number: 4,
    reference_barcode: 'Manual Pick-barcode'
  });
  assert.equal(result.assignments.Club[0].month_number, undefined);

  const restored = plain(vm.runInContext(
    'migrateLastAssignmentShape(' + JSON.stringify(payload.last_assignment) + ')',
    context
  ));
  assert.equal(restored.manualEdits, true);
});

test('adding a calendar club creates an empty editable assignment row', () => {
  const context = createBookClubContext();
  const result = makeResult(1, 0, {
    Existing: [makeAssignment('January Book', 1, 1, '2026-01', '2026-01')]
  });
  const nameInput = { value: 'New Club', focus() {} };
  vm.runInContext(`
    state.clubs = [{ name: 'Existing', preferences: {} }];
    state.titles = ['January Book'];
    state.lastAssignment = ${JSON.stringify(result)};
  `, context);
  setBookClubTitleCatalogue(context, ['Replacement']);
  context.document.getElementById = id => id === 'planNewClubName' ? nameInput : null;
  ['renderPreferencesMatrix', 'renderPlanScheduleCalendar', 'renderAssignmentCards',
    'syncCompactInterrogationControls', 'renderCompactInterrogationView', 'updateStats',
    'syncPlanControls', 'saveState', 'setPlanStatus', 'requestNotifyParentFrameHeight'].forEach((name) => {
    context[name] = () => {};
  });

  context.addClubToPlanCalendar({ preventDefault() {} });

  assert.deepEqual(plain(vm.runInContext('state.clubs.map(club => club.name)', context)), ['Existing', 'New Club']);
  assert.deepEqual(plain(vm.runInContext('state.lastAssignment.assignments["New Club"]', context)), []);
  assert.equal(vm.runInContext('state.lastAssignment.manualEdits', context), true);
  assert.equal(nameInput.value, '');
});

test('removing a plan club keeps the schedule for other clubs and blocks removing the last club', () => {
  const context = createBookClubContext();
  const result = makeResult(1, 0, {
    Keep: [makeAssignment('January Book', 1, 1, '2026-01', '2026-01')],
    Gone: [makeAssignment('February Book', 5, 5, '2026-02', '2026-02')]
  });
  vm.runInContext(`
    state.clubs = [{ name: 'Keep', preferences: {} }, { name: 'Gone', preferences: {} }];
    state.lastAssignment = ${JSON.stringify(result)};
    state.lastAssignment.metricsByClub = { Keep: {}, Gone: {} };
    state.lastAssignment.unfilledPeriodsByClub = { Keep: [], Gone: [] };
    state.compactSelectedClub = 'Gone';
  `, context);
  ['renderPreferencesMatrix', 'renderPlanScheduleCalendar', 'renderAssignmentCards',
    'syncCompactInterrogationControls', 'renderCompactInterrogationView', 'updateStats',
    'syncPlanControls', 'saveState', 'setPlanStatus', 'requestNotifyParentFrameHeight'].forEach((name) => {
    context[name] = () => {};
  });

  context.removePlanClub('Gone');

  assert.deepEqual(plain(vm.runInContext('state.clubs.map(club => club.name)', context)), ['Keep']);
  assert.deepEqual(plain(vm.runInContext('Object.keys(state.lastAssignment.assignments)', context)), ['Keep']);
  assert.deepEqual(plain(vm.runInContext('Object.keys(state.lastAssignment.metricsByClub)', context)), ['Keep']);
  assert.equal(vm.runInContext('state.compactSelectedClub', context), '');
  assert.equal(vm.runInContext('state.lastAssignment.assignments.Keep.length', context), 1);
  assert.equal(vm.runInContext('state.isDirty', context), true);

  context.removePlanClub('Keep');
  assert.deepEqual(plain(vm.runInContext('state.clubs.map(club => club.name)', context)), ['Keep']);
});

test('matrix club delete removes the club from a built plan without clearing the schedule', () => {
  const context = createBookClubContext();
  const result = makeResult(1, 0, {
    Keep: [makeAssignment('January Book', 1, 1, '2026-01', '2026-01')],
    Gone: []
  });
  vm.runInContext(`
    state.clubs = [{ name: 'Keep', preferences: {} }, { name: 'Gone', preferences: {} }];
    state.lastAssignment = ${JSON.stringify(result)};
  `, context);
  ['renderPreferencesMatrix', 'renderPlanScheduleCalendar', 'renderAssignmentCards',
    'syncCompactInterrogationControls', 'renderCompactInterrogationView', 'updateStats',
    'syncPlanControls', 'saveState', 'setPlanStatus', 'requestNotifyParentFrameHeight', 'resetAssignmentOutputViews'].forEach((name) => {
    context[name] = () => {};
  });
  context.resetAssignmentOutputViews = () => assert.fail('Deleting a club must not clear the schedule');

  context.removeClubByName('Gone');

  assert.deepEqual(plain(vm.runInContext('state.clubs.map(club => club.name)', context)), ['Keep']);
  assert.ok(vm.runInContext('state.lastAssignment', context));
  assert.equal(vm.runInContext('"Gone" in state.lastAssignment.assignments', context), false);
});

test('correct titles renames legacy titles to exact BOOKCLUB titles and reports conflicts and unmatched titles', () => {
  const context = createBookClubContext();
  setBookClubTitleCatalogue(context, ['Apples Never Fall', 'Other Book', 'Shared Book']);
  const result = makeResult(1, 0, {
    Alpha: [
      makeAssignment('Apples never fall by Diane Moriarty (not in BOOKCLUB)', 1, 1, '2026-01', '2026-01'),
      makeAssignment('Other Book (not in BOOKCLUB)', 2, 2, '2026-02', '2026-02'),
      makeAssignment('Unknown Thing by Nobody', 3, 3, '2026-03', '2026-03'),
      makeAssignment('Other Book', 4, 4, '2026-04', '2026-04')
    ],
    Beta: [makeAssignment('Other Book', 1, 1, '2026-02', '2026-02')]
  });
  vm.runInContext(`state.clubs = [{ name: 'Alpha', preferences: {} }, { name: 'Beta', preferences: {} }];
    state.lastAssignment = ${JSON.stringify(result)};`, context);
  const statuses = [];
  ['renderPlanScheduleCalendar', 'renderAssignmentCards', 'renderCompactInterrogationView',
    'updateStats', 'syncPlanControls', 'saveState'].forEach((name) => {
    context[name] = () => {};
  });
  context.setPlanStatus = (message) => statuses.push(message);

  context.correctPlanTitles();

  const titles = plain(vm.runInContext('state.lastAssignment.assignments.Alpha.map(item => item.title)', context));
  assert.deepEqual(titles, [
    'Apples Never Fall',
    'Other Book (not in BOOKCLUB)',
    'Unknown Thing by Nobody',
    'Other Book'
  ]);
  assert.equal(vm.runInContext('state.lastAssignment.assignments.Beta[0].title', context), 'Other Book');
  assert.match(statuses[0], /Corrected 1 title\(s\)/);
  assert.match(statuses[0], /skipped due to same-month conflicts/);
  assert.match(statuses[0], /Unknown Thing by Nobody/);

  context.correctPlanTitles();
  assert.deepEqual(plain(vm.runInContext('state.lastAssignment.assignments.Alpha.map(item => item.title)', context)), titles);
});

test('correct titles approximate matching accepts clear near-matches and leaves ties unmatched', () => {
  const context = createBookClubContext();
  setBookClubTitleCatalogue(context, ['Apples Never Fall', 'The Dutch House', 'Shared Book', 'Shared Books']);
  const result = makeResult(1, 0, {
    Alpha: [
      makeAssignment('Apples Neer Fall by Diane Moriarty', 1, 1, '2026-01', '2026-01'),
      makeAssignment('Dutch Hôuse (not in BOOKCLUB)', 2, 2, '2026-02', '2026-02'),
      makeAssignment('Shared Bookz', 3, 3, '2026-03', '2026-03')
    ]
  });
  vm.runInContext(`state.clubs = [{ name: 'Alpha', preferences: {} }];
    state.lastAssignment = ${JSON.stringify(result)};`, context);
  const statuses = [];
  ['renderPlanScheduleCalendar', 'renderAssignmentCards', 'renderCompactInterrogationView',
    'updateStats', 'syncPlanControls', 'saveState'].forEach((name) => {
    context[name] = () => {};
  });
  context.setPlanStatus = (message) => statuses.push(message);

  context.correctPlanTitles();

  assert.deepEqual(plain(vm.runInContext('state.lastAssignment.assignments.Alpha.map(item => item.title)', context)), [
    'Apples Never Fall',
    'The Dutch House',
    'Shared Bookz'
  ]);
  assert.match(statuses[0], /2 matched by approximate spelling, please review/);
  assert.match(statuses[0], /Shared Bookz/);
});

test('correct titles matches formatting noise and subtitle differences but not short prefixes', () => {
  const context = createBookClubContext();
  setBookClubTitleCatalogue(context, ['Honeybee', 'Kin', 'Getting Away with Murder', 'Tell Me Why', 'Gone']);
  const result = makeResult(1, 0, {
    Alpha: [
      makeAssignment('Honeybee /', 1, 1, '2026-01', '2026-01'),
      makeAssignment('Kin [bookclub] /', 2, 2, '2026-02', '2026-02'),
      makeAssignment('Getting away with murder a memoir/', 3, 3, '2026-03', '2026-03'),
      makeAssignment('Tell me why : the story of my life and my music', 4, 4, '2026-04', '2026-04'),
      makeAssignment('Gone forever', 5, 5, '2026-05', '2026-05')
    ]
  });
  vm.runInContext(`state.clubs = [{ name: 'Alpha', preferences: {} }];
    state.lastAssignment = ${JSON.stringify(result)};`, context);
  ['renderPlanScheduleCalendar', 'renderAssignmentCards', 'renderCompactInterrogationView',
    'updateStats', 'syncPlanControls', 'saveState'].forEach((name) => {
    context[name] = () => {};
  });
  context.setPlanStatus = () => {};

  context.correctPlanTitles();

  assert.deepEqual(plain(vm.runInContext('state.lastAssignment.assignments.Alpha.map(item => item.title)', context)), [
    'Honeybee',
    'Kin',
    'Getting Away with Murder',
    'Tell Me Why',
    'Gone forever'
  ]);
});

test('unmatched correction titles are deduplicated and copied one per line', async () => {
  const context = createBookClubContext();
  setBookClubTitleCatalogue(context, ['Apples Never Fall']);
  const result = makeResult(1, 0, {
    Alpha: [
      makeAssignment('Unknown Thing by Nobody', 1, 1, '2026-01', '2026-01'),
      makeAssignment('Unknown Thing by Nobody', 2, 2, '2026-02', '2026-02'),
      makeAssignment('Another Missing Book', 3, 3, '2026-03', '2026-03')
    ]
  });
  vm.runInContext(`state.clubs = [{ name: 'Alpha', preferences: {} }];
    state.lastAssignment = ${JSON.stringify(result)};`, context);
  const statuses = [];
  const copied = [];
  context.navigator = { clipboard: { writeText: async (text) => { copied.push(text); } } };
  ['renderPlanScheduleCalendar', 'renderAssignmentCards', 'renderCompactInterrogationView',
    'updateStats', 'syncPlanControls', 'saveState'].forEach((name) => {
    context[name] = () => {};
  });
  context.setPlanStatus = (message) => statuses.push(message);

  context.correctPlanTitles();
  await context.copyUnmatchedCorrectionTitles();

  assert.deepEqual(copied, ['Unknown Thing by Nobody\nAnother Missing Book']);
  assert.match(statuses.at(-1), /Copied 2 unmatched title\(s\)/);
});

test('calendar availability uses every occupied month and all rows from other clubs', () => {
  const context = createBookClubContext();
  const result = makeResult(2, 4, {
    Alpha: [
      makeAssignment('First', 1, 1, '2026-01', '2026-01'),
      makeAssignment('Shared', 2, 4, '2026-02', '2026-04')
    ],
    Beta: [makeAssignment('Shared', 3, 3, '2026-03', '2026-03')],
    Gamma: [makeAssignment('Shared', 9, 9, '2026-09', '2026-09')]
  });

  assert.deepEqual(plain(context.getCalendarTitleConflicts(result, 'Beta', 3, 'Shared')), ['Alpha']);
  assert.deepEqual(plain(context.getCalendarTitleConflicts(result, 'Gamma', 3, 'Shared')), ['Alpha', 'Beta']);
  assert.deepEqual(plain(context.getCalendarTitleConflicts(result, 'Gamma', 5, 'Shared')), []);
  assert.deepEqual(plain(context.getCalendarTitleConflicts(result, 'Gamma', 9, 'Shared')), []);
});

test('calendar month bounds follow assignment dates when imported month numbers differ', () => {
  const context = createBookClubContext();
  const result = makeResult(2, 0, {
    Alpha: [makeAssignment('Dated', 12, 13, '2026-02', '2026-03')],
    Beta: []
  });
  assert.deepEqual(plain(context.getCalendarTitleConflicts(result, 'Beta', 2, 'Dated')), ['Alpha']);
  assert.deepEqual(plain(context.getCalendarTitleConflicts(result, 'Beta', 3, 'Dated')), ['Alpha']);
  assert.deepEqual(plain(context.getCalendarTitleConflicts(result, 'Beta', 12, 'Dated')), []);
});

test('manual conflict guard rejects stale choices without changing assignments', () => {
  const context = createBookClubContext();
  const result = makeResult(2, 0, {
    Alpha: [makeAssignment('Shared', 2, 3, '2026-02', '2026-03')],
    Beta: [makeAssignment('Original', 3, 3, '2026-03', '2026-03')]
  });
  vm.runInContext(`
    state.clubs = [{ name: 'Alpha', preferences: {} }, { name: 'Beta', preferences: {} }];
    state.titles = ['Shared', 'Original'];
    state.lastAssignment = ${JSON.stringify(result)};
    state.isDirty = false;
  `, context);
  setBookClubTitleCatalogue(context, ['Shared', 'Original']);
  let message = '';
  context.setPlanStatus = (text, isError) => { if (isError) message = text; };

  assert.equal(context.setManualMonthAssignment('Beta', 3, 'Shared'), false);
  assert.match(message, /Shared.*Alpha/);
  assert.deepEqual(plain(vm.runInContext('state.lastAssignment.assignments', context)), result.assignments);
  assert.equal(vm.runInContext('state.isDirty', context), false);
});

test('manual edits allow same-club reuse and ignore cooldowns in other months', () => {
  const context = createBookClubContext();
  const result = makeResult(1, 4, {
    Alpha: [makeAssignment('Shared', 1, 1, '2026-01', '2026-01')],
    Beta: [makeAssignment('Own', 1, 1, '2026-01', '2026-01')]
  });
  vm.runInContext(`
    state.clubs = [{ name: 'Alpha', preferences: {} }, { name: 'Beta', preferences: {} }];
    state.titles = ['Shared', 'Own'];
    state.lastAssignment = ${JSON.stringify(result)};
  `, context);
  setBookClubTitleCatalogue(context, ['Shared', 'Own']);
  ['refreshPreferenceAssignmentIndicators', 'renderAssignmentCards', 'renderCompactInterrogationView', 'updateStats', 'syncPlanControls',
    'saveState', 'setPlanStatus', 'requestNotifyParentFrameHeight'].forEach((name) => {
    context[name] = () => {};
  });
  assert.equal(context.setManualMonthAssignment('Beta', 2, 'Shared'), true);
  assert.equal(context.setManualMonthAssignment('Beta', 3, 'Own'), true);
  assert.equal(context.setManualMonthAssignment('Beta', 2, ''), true);
  assert.deepEqual(plain(vm.runInContext('state.lastAssignment.assignments.Beta.map(item => [item.title, item.weekStart])', context)), [
    ['Own', 1], ['Own', 3]
  ]);
});

test('existing conflicting plans survive save/load and can be resolved without changing other clubs', () => {
  const context = createBookClubContext();
  const result = makeResult(2, 0, {
    Alpha: [makeAssignment('Shared', 1, 2, '2026-01', '2026-02')],
    Beta: [makeAssignment('Shared', 2, 2, '2026-02', '2026-02')]
  });
  vm.runInContext(`
    state.planId = 3;
    state.clubs = [{ name: 'Alpha', preferences: {} }, { name: 'Beta', preferences: {} }];
    state.titles = ['Shared', 'Replacement'];
    state.lastAssignment = ${JSON.stringify(result)};
  `, context);
  setBookClubTitleCatalogue(context, ['Replacement']);
  const payload = plain(context.buildPlanPayload());
  const restored = plain(vm.runInContext(
    'migrateLastAssignmentShape(' + JSON.stringify(payload.last_assignment) + ')',
    context
  ));
  const expectedAssignments = Object.fromEntries(Object.entries(result.assignments).map(([clubName, items]) => [
    clubName,
    items.map(item => ({
      ...item,
      month_number: item.weekStart,
      week_number: item.weekStart,
      reference_barcode: null
    }))
  ]));
  assert.deepEqual(restored.assignments, expectedAssignments);
  assert.deepEqual(plain(context.getCalendarTitleConflicts(restored, 'Alpha', 2, 'Shared')), ['Beta']);
  vm.runInContext('state.lastAssignment = ' + JSON.stringify(restored), context);
  ['refreshPreferenceAssignmentIndicators', 'renderAssignmentCards', 'renderCompactInterrogationView', 'updateStats', 'syncPlanControls',
    'saveState', 'setPlanStatus', 'requestNotifyParentFrameHeight'].forEach((name) => {
    context[name] = () => {};
  });
  assert.equal(context.setManualMonthAssignment('Beta', 2, 'Replacement'), true);
  const updated = plain(vm.runInContext('state.lastAssignment', context));
  assert.deepEqual(updated.assignments.Alpha, expectedAssignments.Alpha);
  assert.deepEqual(plain(context.getCalendarTitleConflicts(updated, 'Alpha', 2, 'Shared')), []);
});

test('plan date range statistic follows the schedule and clears without a valid schedule', () => {
  const context = createBookClubContext();
  const elements = Object.fromEntries(
    ['bcClubCount', 'bcTitleCount', 'bcTargetCount', 'bcPlanDateRange'].map(id => [id, { textContent: '' }])
  );
  context.document.getElementById = id => elements[id];
  vm.runInContext('state.lastAssignment = null', context);
  context.updateStats();
  assert.equal(elements.bcPlanDateRange.textContent, 'No schedule');

  vm.runInContext(`
    state.lastAssignment = {
      assignments: {},
      schedule: { startDate: '2026-11-01', endDate: '2027-02-28' }
    };
  `, context);
  context.updateStats();
  assert.equal(elements.bcPlanDateRange.textContent, 'Nov 2026 – Feb 2027');

  vm.runInContext("state.lastAssignment.schedule.endDate = '2026-02-30'", context);
  context.updateStats();
  assert.equal(elements.bcPlanDateRange.textContent, 'No schedule');
  vm.runInContext("state.lastAssignment.schedule.endDate = '2026-10-31'", context);
  context.updateStats();
  assert.equal(elements.bcPlanDateRange.textContent, 'No schedule');
});

test('calendar cover requests deduplicate titles and retry failed lookups', async () => {
  const context = createBookClubContext();
  setBookClubTitleCatalogue(context, ['Title']);
  let calls = 0;
  const urls = [];
  context.fetch = async url => {
    urls.push(url);
    calls += 1;
    await new Promise(resolve => setTimeout(resolve, 5));
    if (calls === 1) return { ok: false, status: 502 };
    return {
      ok: true,
      headers: { get: () => 'image/gif' },
      blob: async () => 'cover bytes'
    };
  };
  await assert.rejects(Promise.all([context.getPlanCover('Title'), context.getPlanCover('Title')]), /502/);
  assert.equal(calls, 1);
  const results = await Promise.all([context.getPlanCover('Title'), context.getPlanCover('Title')]);
  assert.deepEqual(results, ['cover bytes', 'cover bytes']);
  assert.equal(await context.getPlanCover('Title'), 'cover bytes');
  assert.equal(calls, 2);
  assert.deepEqual(urls, [
    '/api/coverimagebybarcode?barcode=Title-barcode&type=MC.GIF',
    '/api/coverimagebybarcode?barcode=Title-barcode&type=MC.GIF'
  ]);
});

test('calendar cover requests limit simultaneous distinct-title fetches', async () => {
  const context = createBookClubContext();
  setBookClubTitleCatalogue(context, Array.from({ length: 10 }, (_, index) => 'Title ' + index));
  let active = 0;
  let peak = 0;
  context.fetch = async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active -= 1;
    return { ok: true, headers: { get: () => 'image/gif' }, blob: async () => 'cover' };
  };
  await Promise.all(Array.from({ length: 10 }, (_, index) => context.getPlanCover('Title ' + index)));
  assert.equal(peak, 4);
});

test('calendar cover fails clearly for a title without a BOOKCLUB barcode', async () => {
  const context = createBookClubContext();
  setBookClubTitleCatalogue(context, ['No barcode']);
  vm.runInContext("state.bookClubTitleByKey.get('no barcode').barcode = ''", context);
  let requests = 0;
  context.fetch = async () => { requests += 1; };
  await assert.rejects(context.getPlanCover('No barcode'), /No BOOKCLUB barcode/);
  assert.equal(requests, 0);
});

test('BOOKCLUB catalogue loading deduplicates titles and keeps titles without barcodes', async () => {
  const context = createBookClubContext();
  context.fetch = async () => ({
    ok: true,
    json: async () => ({
      titles: [
        { title: 'The Book', barcode: '' },
        { title: ' the book ', barcode: '987654321' },
        { title: 'Other', barcode: null }
      ]
    })
  });
  assert.equal(await context.loadBookClubTitleCatalogue(), true);
  assert.deepEqual(plain(vm.runInContext('state.bookClubTitles', context)), [
    { title: 'Other', barcode: '' }, { title: 'The Book', barcode: '987654321' }
  ]);
  assert.equal(context.getBookClubTitle('THE BOOK').barcode, '987654321');
});

test('adding a title accepts only canonical BOOKCLUB titles', () => {
  const context = createBookClubContext();
  setBookClubTitleCatalogue(context, ['The Catalogue Book']);
  vm.runInContext(`state.titles = [];`, context);
  ['clampPreferenceQtyToTitleCount', 'clampBooksPerClubToTitleCount', 'resetAssignmentOutputViews',
    'renderPreferencesMatrix', 'syncCompactInterrogationControls', 'updateStats', 'saveState'].forEach(name => {
    context[name] = () => {};
  });
  let status = '';
  context.setPreferencesStatus = message => { status = message; };
  assert.equal(context.addTitle('made up title'), false);
  assert.match(status, /not in BOOKCLUB/);
  assert.equal(context.addTitle('the catalogue book'), true);
  assert.deepEqual(plain(vm.runInContext('state.titles', context)), ['The Catalogue Book']);
});

test('preferences CSV imports canonicalize valid BOOKCLUB titles', async () => {
  const context = createBookClubContext();
  setBookClubTitleCatalogue(context, ['Canonical title']);
  context.readTextFile = async () => 'Title,Club A\ncanonical TITLE,1';
  ['clampPreferenceQtyToTitleCount', 'clampBooksPerClubToTitleCount', 'resetAssignmentOutputViews',
    'renderPreferencesMatrix', 'syncCompactInterrogationControls', 'updateStats', 'saveState',
    'setGlobalStatus'].forEach(name => { context[name] = () => {}; });
  context.setGlobalStatus = () => {};
  await context.importPreferencesCsvFromFile({});
  assert.deepEqual(plain(vm.runInContext('state.titles', context)), ['Canonical title']);
  assert.deepEqual(plain(vm.runInContext('state.clubs[0].preferences', context)), { 'Canonical title': 1 });
});

test('preferences CSV imports reject non-BOOKCLUB titles before changing state', async () => {
  const context = createBookClubContext();
  setBookClubTitleCatalogue(context, ['Allowed']);
  context.readTextFile = async () => 'Title,Club A\nAllowed,1\nUnknown,2';
  vm.runInContext(`state.titles = ['Original']; state.clubs = [{name:'Original Club', preferences:{}}];`, context);
  await assert.rejects(context.importPreferencesCsvFromFile({}), /Unknown.*not in BOOKCLUB.*row 3/);
  assert.deepEqual(plain(vm.runInContext('state.titles', context)), ['Original']);
  assert.deepEqual(plain(vm.runInContext('state.clubs.map(club => club.name)', context)), ['Original Club']);
});

test('assignment CSV imports reject non-BOOKCLUB titles before changing state', async () => {
  const context = createBookClubContext();
  setBookClubTitleCatalogue(context, ['Allowed']);
  context.readTextFile = async () =>
    'Club,Title,Rank,Assigned,Month,DateStart\nClub A,Allowed,1,true,1,2026-01-01\nClub A,Unknown,2,true,2,2026-02-01';
  vm.runInContext(`state.titles = ['Original']; state.clubs = [{name:'Original Club', preferences:{}}];`, context);
  await assert.rejects(context.importAssignmentsCsvFromFile({}), /Unknown.*not in BOOKCLUB.*row 3/);
  assert.deepEqual(plain(vm.runInContext('state.titles', context)), ['Original']);
  assert.deepEqual(plain(vm.runInContext('state.clubs.map(club => club.name)', context)), ['Original Club']);
});

test('assignment CSV imports canonicalize valid BOOKCLUB titles', async () => {
  const context = createBookClubContext();
  setBookClubTitleCatalogue(context, ['Canonical title']);
  context.readTextFile = async () =>
    'Club,Title,Rank,Assigned,Month,DateStart\nClub A,canonical TITLE,1,true,1,2026-01-01';
  ['clampPreferenceQtyToTitleCount', 'clampBooksPerClubToTitleCount', 'resetAssignmentOutputViews',
    'renderPreferencesMatrix', 'syncCompactInterrogationControls', 'updateStats', 'renderPlanScheduleCalendar',
    'renderAssignmentCards', 'renderCompactInterrogationView', 'saveState', 'requestNotifyParentFrameHeight',
    'setGlobalStatus', 'setPreferencesStatus'].forEach(name => { context[name] = () => {}; });
  await context.importAssignmentsCsvFromFile({});
  assert.deepEqual(plain(vm.runInContext('state.titles', context)), ['Canonical title']);
  assert.equal(vm.runInContext("state.lastAssignment.assignments['Club A'][0].title", context), 'Canonical title');
});

test('print schedule contains all months, all assignments, covers and safe text', () => {
  const context = createBookClubContext();
  const result = makeResult(2, 0, {
    'Club <One>': [
      makeAssignment('Book <A>', 1, 2, '2026-01', '2026-02'),
      makeAssignment('Book B', 2, 2, '2026-02', '2026-02')
    ],
    Other: [makeAssignment('Book <A>', 2, 2, '2026-02', '2026-02')]
  });
  result.schedule.endDate = '2028-02-29';
  const monthKeys = plain(context.getAssignmentScheduleMonthKeys(result));
  const html = context.buildPlanSchedulePrintHtml(
    result, monthKeys, ['Club <One>', 'Other'], 'Plan & name',
    new Map([['Book <A>', 'blob:test-cover']])
  );
  assert.equal(monthKeys.length, 26);
  assert.match(html, /Plan &amp; name/);
  assert.match(html, /Club &lt;One&gt;/);
  assert.match(html, /Feb 2028/);
  assert.match(html, /Book &lt;A&gt;/);
  assert.match(html, /Book B/);
  assert.match(html, /src="blob:test-cover"/);
  assert.match(html, /No cover/);
  assert.match(html, /Also assigned to: Other/);
  assert.match(html, /No assignment/);
});

test('print schedule reports missing schedules and blocked popups', async () => {
  const context = createBookClubContext();
  const messages = [];
  context.setPlanStatus = (message, error) => messages.push({ message, error });
  vm.runInContext('state.lastAssignment = null', context);
  await context.printPlanSchedule();
  assert.match(messages.pop().message, /before printing/);

  vm.runInContext(`state.lastAssignment = {
    assignments: {}, schedule: { startDate: '2026-01-01', endDate: '2026-02-28' }
  }`, context);
  context.window.open = () => null;
  await context.printPlanSchedule();
  assert.match(messages.pop().message, /pop-ups/);
});

test('print uses a snapshot of unsaved assignments and reports unavailable covers', async () => {
  const context = createBookClubContext();
  const messages = [];
  const written = [];
  let releaseCover;
  let printed = false;
  const popup = {
    closed: false,
    document: { open() {}, close() {}, write(html) { written.push(html); }, images: [] },
    addEventListener() {}, focus() {}, print() { printed = true; }
  };
  context.window.open = () => popup;
  context.setPlanStatus = message => messages.push(message);
  context.console = { warn() {}, error() {} };
  context.setTimeout = setTimeout;
  context.clearTimeout = clearTimeout;
  context.URL = { createObjectURL: () => 'blob:cover', revokeObjectURL() {} };
  context.getPlanCover = title => title === 'First'
    ? new Promise(resolve => { releaseCover = resolve; })
    : Promise.reject(new Error('Unavailable'));
  vm.runInContext(`state.clubs = [{ name: 'Club' }];
    state.planName = 'Original plan';
    state.lastAssignment = ${JSON.stringify(makeResult(1, 0, {
      Club: [
        makeAssignment('First', 1, 1, '2026-01', '2026-01'),
        makeAssignment('Second', 1, 1, '2026-01', '2026-01')
      ]
    }))};`, context);

  const printing = context.printPlanSchedule();
  vm.runInContext("state.lastAssignment.assignments.Club[0].title = 'Changed'; state.planName = 'Changed plan';", context);
  releaseCover({});
  await printing;

  assert.equal(printed, true);
  assert.match(written[1], /Original plan/);
  assert.match(written[1], /First/);
  assert.doesNotMatch(written[1], /Changed/);
  assert.match(written[1], /No cover/);
  assert.match(messages.at(-1), /Some covers were unavailable/);
});

test('print proceeds with placeholders when cover requests do not settle', async () => {
  const context = createBookClubContext();
  const messages = [];
  const written = [];
  let releaseCover;
  let createdUrls = 0;
  let printed = false;
  context.window.open = () => ({
    closed: false,
    document: { open() {}, close() {}, write(html) { written.push(html); }, images: [] },
    addEventListener() {}, focus() {}, print() { printed = true; }
  });
  context.setPlanStatus = message => messages.push(message);
  context.console = { warn() {}, error() {} };
  context.setTimeout = callback => { callback(); return 1; };
  context.clearTimeout = () => {};
  context.URL = { createObjectURL() { createdUrls++; return 'blob:late'; }, revokeObjectURL() {} };
  context.getPlanCover = () => new Promise(resolve => { releaseCover = resolve; });
  vm.runInContext(`state.clubs = [{ name: 'Club' }];
    state.lastAssignment = ${JSON.stringify(makeResult(1, 0, {
      Club: [makeAssignment('First', 1, 1, '2026-01', '2026-01')]
    }))};`, context);

  await context.printPlanSchedule();
  assert.equal(printed, true);
  assert.match(written[1], /No cover/);
  assert.match(messages.at(-1), /Some covers were unavailable/);
  releaseCover({});
  await Promise.resolve();
  assert.equal(createdUrls, 0);
});

test('print replaces broken images with placeholders and releases cover URLs on unload', async () => {
  const context = createBookClubContext();
  const messages = [];
  const revoked = [];
  let unload;
  let replacement;
  const image = { complete: true, naturalWidth: 0, replaceWith(node) { replacement = node; } };
  const popup = {
    closed: false,
    document: {
      open() {}, close() {}, write() {}, images: [image],
      createElement() { return {}; }
    },
    addEventListener(event, callback) { if (event === 'unload') unload = callback; },
    focus() {}, print() {}
  };
  context.window.open = () => popup;
  context.setPlanStatus = message => messages.push(message);
  context.console = { warn() {}, error() {} };
  context.setTimeout = setTimeout;
  context.clearTimeout = clearTimeout;
  context.URL = { createObjectURL: () => 'blob:cover', revokeObjectURL: url => revoked.push(url) };
  context.getPlanCover = async () => ({});
  vm.runInContext(`state.clubs = [{ name: 'Club' }];
    state.lastAssignment = ${JSON.stringify(makeResult(1, 0, {
      Club: [makeAssignment('First', 1, 1, '2026-01', '2026-01')]
    }))};`, context);

  await context.printPlanSchedule();
  assert.equal(replacement.textContent, 'No cover');
  assert.match(messages.at(-1), /Some covers were unavailable/);
  unload();
  assert.deepEqual(revoked, ['blob:cover']);
});

test('delete plan control is enabled only for the loaded saved plan', () => {
  const context = createBookClubContext();
  const select = { value: '' };
  const button = { disabled: false, title: '' };
  context.document.getElementById = id => id === 'savedPlansSelect'
    ? select
    : (id === 'deletePlanBtn' ? button : null);
  vm.runInContext(`state.planId = 8; state.savedPlans = [{ id: 8, name: 'Current' }];`, context);

  context.syncDeletePlanControl();
  assert.equal(button.disabled, true);
  select.value = '8';
  context.syncDeletePlanControl();
  assert.equal(button.disabled, false);
  select.value = '9';
  context.syncDeletePlanControl();
  assert.equal(button.disabled, true);
});

test('reset after deleting a plan clears saved content to the fresh page baseline', () => {
  const context = createBookClubContext();
  const checkbox = { checked: true };
  context.document.getElementById = id => id === 'planClubsAlphabetical' ? checkbox : null;
  context.getTodayYearMonth = () => '2026-11';
  let resetMessage = '';
  ['clampPreferenceQtyToTitleCount', 'clampBooksPerClubToTitleCount', 'clampMonthsPerBook',
    'clampReassignmentMonths', 'syncAssignmentStartMonthInput', 'syncCompactInterrogationControls',
    'renderPreferencesMatrix', 'saveState', 'syncPlanControls'].forEach(name => { context[name] = () => {}; });
  context.resetAssignmentOutputViews = message => { resetMessage = message; };
  vm.runInContext(`state.planId = 8;
    state.planName = 'Deleted';
    state.planDescription = 'Old description';
    state.clubs = [{ name: 'Old Club', preferences: { Old: 1 } }];
    state.titles = ['Old'];
    state.lastAssignment = { assignments: { 'Old Club': [] } };
    state.planClubsAlphabetical = true;
    state.isDirty = true;`, context);

  context.resetDeletedPlanToBaseline();

  assert.equal(vm.runInContext('state.planId', context), null);
  assert.equal(vm.runInContext('state.planName', context), 'Untitled book club plan');
  assert.equal(vm.runInContext('state.planDescription', context), '');
  assert.equal(vm.runInContext('state.lastAssignment', context), null);
  assert.deepEqual(plain(vm.runInContext('state.clubs.map(club => club.name)', context)),
    plain(vm.runInContext('SAMPLE_CLUBS', context)));
  assert.deepEqual(plain(vm.runInContext('state.titles', context)), plain(vm.runInContext('SAMPLE_TITLES', context)));
  assert.equal(vm.runInContext('state.assignmentStartMonth', context), '2026-11');
  assert.equal(vm.runInContext('state.planClubsAlphabetical', context), false);
  assert.equal(vm.runInContext('state.isDirty', context), false);
  assert.equal(checkbox.checked, false);
  assert.match(resetMessage, /Create or load a plan/);
});

test('delete plan confirms, deletes, refreshes the list and clears the page', async () => {
  const context = createBookClubContext();
  const status = { textContent: '', style: { color: '' } };
  const select = { value: '8' };
  const button = { disabled: false };
  const calls = [];
  let confirmResult = false;
  let resetCount = 0;
  context.document.getElementById = id => ({
    planStatus: status,
    savedPlansSelect: select,
    deletePlanBtn: button
  })[id] || null;
  context.window.confirm = message => {
    calls.push({ confirm: message });
    return confirmResult;
  };
  context.fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET' });
    return options.method === 'DELETE'
      ? { ok: true, json: async () => ({ deleted: true, id: 8 }) }
      : { ok: true, json: async () => ({ plans: [{ id: 9, name: 'Keep' }] }) };
  };
  context.resetDeletedPlanToBaseline = () => {
    resetCount += 1;
    vm.runInContext('state.planId = null', context);
  };
  context.syncPlanControls = () => {};
  context.syncDeletePlanControl = () => {};
  vm.runInContext(`state.planId = 8; state.planName = 'Remove me';
    state.savedPlans = [{ id: 8, name: 'Remove me' }, { id: 9, name: 'Keep' }];`, context);

  assert.equal(await context.deleteBookClubPlan(), false);
  assert.equal(calls.filter(call => call.method === 'DELETE').length, 0);
  assert.equal(vm.runInContext('state.planId', context), 8);

  confirmResult = true;
  assert.equal(await context.deleteBookClubPlan(), true);
  assert.equal(resetCount, 1);
  assert.ok(calls.some(call => call.url === '/api/book-club-plans/8' && call.method === 'DELETE'));
  assert.ok(calls.some(call => call.url === '/api/book-club-plans'));
  assert.deepEqual(plain(vm.runInContext('state.savedPlans', context)), [{ id: 9, name: 'Keep' }]);
  assert.match(calls.find(call => call.confirm).confirm, /Remove me/);
  assert.match(status.textContent, /deleted.*page has been cleared/i);
});

test('failed plan deletion leaves the loaded plan intact and reports the server error', async () => {
  const context = createBookClubContext();
  const status = { textContent: '', style: { color: '' } };
  const select = { value: '8' };
  context.document.getElementById = id => ({
    planStatus: status,
    savedPlansSelect: select
  })[id] || null;
  context.window.confirm = () => true;
  context.fetch = async () => ({
    ok: false,
    status: 500,
    json: async () => ({ error: 'Could not delete plan' })
  });
  context.console = { error() {} };
  context.resetDeletedPlanToBaseline = () => assert.fail('Failed deletion must not clear the page');
  context.syncDeletePlanControl = () => {};
  vm.runInContext(`state.planId = 8; state.savedPlans = [{ id: 8, name: 'Keep me' }];
    state.lastAssignment = { assignments: { Club: [] } };`, context);

  assert.equal(await context.deleteBookClubPlan(), false);
  assert.equal(vm.runInContext('state.planId', context), 8);
  assert.ok(vm.runInContext('state.lastAssignment', context));
  assert.deepEqual(plain(vm.runInContext('state.savedPlans', context)), [{ id: 8, name: 'Keep me' }]);
  assert.match(status.textContent, /Could not delete plan/);
});
