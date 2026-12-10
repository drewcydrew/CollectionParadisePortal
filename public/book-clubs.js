// Book Clubs demo page
// Manual preference entry + basic fairness-first assignment with title reuse.

const STORAGE_KEY = 'book-clubs-demo-v1';
const MAX_PREFERENCE_QTY = 50;
const MAX_WEEKS_PER_CLUB = 52;
const MAX_MONTHS_PER_BOOK = 24;
const MAX_REASSIGNMENT_MONTHS = 24;
const MAX_COMPACT_MONTHS = 24;

const SAMPLE_TITLES = [
  'Small great things',
  'Room for a stranger',
  'Where the crawdads sing',
  'Nine Perfect Strangers',
  'The Paris library',
  "Cilka's journey",
  'The wife and the widow',
  'The world that we knew',
  'Whisper network',
  'Six minutes',
  'The yield',
  'Sisters under the rising sun',
  'The book of two ways',
  'Your own kind of girl a memoir',
  'The Weekend',
  'Grown ups'
];

const SAMPLE_CLUBS = [
  'Club 1', 'Club 2', 'Club 3', 'Club 4', 'Club 5',
  'Club 6', 'Club 7', 'Club 8', 'Club 9', 'Club 10'
];

const SAMPLE_PREF_ROWS = [
  { title: 'Small great things', vals: { 'Club 1': 16 } },
  { title: 'Room for a stranger', vals: { 'Club 3': 16, 'Club 10': 11 } },
  { title: 'Where the crawdads sing', vals: { 'Club 1': 1, 'Club 4': 16 } },
  { title: 'Nine Perfect Strangers', vals: { 'Club 3': 1, 'Club 6': 16, 'Club 10': 5 } },
  { title: 'The Paris library', vals: { 'Club 1': 15, 'Club 4': 1, 'Club 7': 16 } },
  { title: "Cilka's journey", vals: { 'Club 3': 15, 'Club 6': 1, 'Club 9': 16 } },
  { title: 'The wife and the widow', vals: { 'Club 2': 16, 'Club 4': 15, 'Club 7': 1 } },
  { title: 'The world that we knew', vals: { 'Club 1': 14, 'Club 6': 15, 'Club 9': 1, 'Club 10': 10 } },
  { title: 'Whisper network', vals: { 'Club 2': 1, 'Club 3': 14, 'Club 5': 16, 'Club 7': 15 } },
  { title: 'Six minutes', vals: { 'Club 4': 14, 'Club 9': 15 } },
  { title: 'The yield', vals: { 'Club 1': 2, 'Club 2': 15, 'Club 5': 1, 'Club 6': 14, 'Club 8': 16, 'Club 10': 6 } },
  { title: 'Sisters under the rising sun', vals: { 'Club 3': 2, 'Club 7': 14, 'Club 10': 7 } },
  { title: 'The book of two ways', vals: { 'Club 4': 2, 'Club 5': 15, 'Club 8': 1, 'Club 9': 14, 'Club 10': 9 } },
  { title: 'Your own kind of girl a memoir', vals: { 'Club 1': 13, 'Club 2': 14, 'Club 5': 2, 'Club 10': 18 } },
  { title: 'The Weekend', vals: { 'Club 3': 13, 'Club 7': 2, 'Club 8': 15 } },
  { title: 'Grown ups', vals: { 'Club 4': 13, 'Club 5': 14, 'Club 9': 2 } }
];

const state = {
  titles: [...SAMPLE_TITLES],
  clubs: SAMPLE_CLUBS.map(name => ({
    name,
    preferences: {}
  })),
  selectedClub: SAMPLE_CLUBS[0],
  preferenceQty: 16,
  booksPerClub: 10,
  monthsPerBook: 1,
  reassignmentMonths: 0,
  assignmentStartMonth: '',
  weeksPerBook: 4,
  reassignmentWeeks: 0,
  assignmentStartDate: '',
  compactFilterMode: 'title',
  compactSelectedTitle: '',
  compactSelectedClub: '',
  planClubsAlphabetical: false,
  bookClubTitles: [],
  bookClubTitleByKey: new Map(),
  bookClubTitlesLoaded: false,
  lastUnmatchedCorrectionTitles: [],
  lastAssignment: null,
  planId: null,
  planName: 'Untitled book club plan',
  planDescription: '',
  planStatus: 'draft',
  savedPlans: [],
  isDirty: false
};

const preferenceEditIntent = new Map();
const planCoverCache = new Map();
const planCoverQueue = [];
const MAX_PLAN_COVER_CACHE = 100;
const MAX_PLAN_COVER_REQUESTS = 4;
const PLAN_CALENDAR_BATCH_SIZE = 6;
let activePlanCoverRequests = 0;
let planCoverObserver = null;
let planCalendarObserver = null;
let planCalendarView = null;

function isEmbedded() {
  try {
    return window.self !== window.top && new URLSearchParams(window.location.search).get('embed') === '1';
  } catch (_error) {
    return false;
  }
}

function navigateToMainMenu() {
  if (isEmbedded()) {
    window.parent.postMessage({
      type: 'embedded-tab-navigation',
      interfaceName: 'bookclubs',
      tabId: 'bookClubsBtn'
    }, '*');
    return;
  }

  window.location.href = '/';
}

let lastReportedFrameHeight = 0;
let resizeDebounceTimer = null;

function getContentHeight() {
  const main = document.querySelector('main');
  if (main) {
    const rect = main.getBoundingClientRect();
    const style = window.getComputedStyle(main);
    const margin = (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
    return Math.ceil(Math.max(rect.height + margin, main.scrollHeight));
  }
  const section = document.querySelector('.section.active') || document.querySelector('.section');
  if (section) {
    const rect = section.getBoundingClientRect();
    const style = window.getComputedStyle(section);
    const margin = (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
    return Math.ceil(Math.max(rect.height + margin, section.scrollHeight));
  }
  return 0;
}

function notifyParentFrameHeight(force = false) {
  if (window === window.parent) return;

  const contentHeight = getContentHeight();
  if (!contentHeight) return;

  const nextHeight = Math.ceil(contentHeight + 20);
  if (!force && Math.abs(nextHeight - lastReportedFrameHeight) < 8) return;
  if (lastReportedFrameHeight === nextHeight) return;

  lastReportedFrameHeight = nextHeight;
  window.parent.postMessage({
    type: 'resize-embedded-frame',
    frameId: 'bookClubsFrame',
    height: nextHeight,
  }, '*');
}

function requestNotifyParentFrameHeight(force = false, delay = 0) {
  if (resizeDebounceTimer) {
    clearTimeout(resizeDebounceTimer);
    resizeDebounceTimer = null;
  }
  if (delay <= 0) {
    notifyParentFrameHeight(force);
  } else {
    resizeDebounceTimer = setTimeout(() => notifyParentFrameHeight(force), delay);
  }
}

function getClubByName(name) {
  return state.clubs.find(c => c.name === name) || null;
}

function getBookClubTitle(rawTitle) {
  const key = String(rawTitle || '').trim().toLocaleLowerCase();
  return key ? state.bookClubTitleByKey.get(key) || null : null;
}

function requireBookClubTitle(rawTitle, rowNumber) {
  if (!state.bookClubTitlesLoaded) {
    throw new Error('The BOOKCLUB title list is unavailable. Reload the title list and try again.');
  }
  const title = getBookClubTitle(rawTitle);
  if (!title) {
    throw new Error('Title "' + String(rawTitle || '').trim() + '" is not in BOOKCLUB' +
      (rowNumber ? ' at row ' + rowNumber : '') + '.');
  }
  return title.title;
}

async function loadBookClubTitleCatalogue() {
  state.bookClubTitlesLoaded = false;
  state.bookClubTitles = [];
  state.bookClubTitleByKey = new Map();
  try {
    const response = await fetch('/api/book-club-titles');
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Failed to load BOOKCLUB titles.');
    if (!data || !Array.isArray(data.titles)) throw new Error('BOOKCLUB title response was invalid.');

    const titlesByKey = new Map();
    data.titles.forEach((item) => {
      if (!item || typeof item.title !== 'string' || !item.title.trim()) return;
      const title = item.title.trim();
      const key = title.toLocaleLowerCase();
      if (!titlesByKey.has(key)) {
        titlesByKey.set(key, {
          title,
          barcode: typeof item.barcode === 'string' && item.barcode.trim() ? item.barcode.trim() : ''
        });
      } else if (!titlesByKey.get(key).barcode && typeof item.barcode === 'string' && item.barcode.trim()) {
        titlesByKey.get(key).barcode = item.barcode.trim();
      }
    });

    state.bookClubTitles = Array.from(titlesByKey.values())
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
    state.bookClubTitleByKey = titlesByKey;
    state.bookClubTitlesLoaded = true;
    return true;
  } catch (error) {
    console.error('Failed to load BOOKCLUB title catalogue:', error);
    setPreferencesStatus('Unable to load BOOKCLUB titles. New title selections are unavailable; reload the page to retry.', true);
    setPlanStatus('Unable to load BOOKCLUB titles. Existing assignments remain available, but new title selections are unavailable.', true);
    return false;
  }
}

function saveState() {
  const normalizedStartIso = normalizeAssignmentStartDate(state.assignmentStartMonth || state.assignmentStartDate);
  const normalizedStartMonth = normalizedStartIso.slice(0, 7);
  const normalizedMonthsPerBook = Math.max(1, Math.min(MAX_MONTHS_PER_BOOK, Number(state.monthsPerBook) || 1));
  const normalizedReassignmentMonths = Math.max(0, Math.min(MAX_REASSIGNMENT_MONTHS, Number(state.reassignmentMonths) || 0));
  const payload = {
    titles: state.titles,
    clubs: state.clubs,
    selectedClub: state.selectedClub,
    preferenceQty: state.preferenceQty,
    booksPerClub: state.booksPerClub,
    monthsPerBook: normalizedMonthsPerBook,
    reassignmentMonths: normalizedReassignmentMonths,
    assignmentStartMonth: normalizedStartMonth,
    weeksPerBook: normalizedMonthsPerBook * 4,
    reassignmentWeeks: normalizedReassignmentMonths * 4,
    assignmentStartDate: normalizedStartIso,
    compactFilterMode: state.compactFilterMode,
    compactSelectedTitle: state.compactSelectedTitle,
    compactSelectedClub: state.compactSelectedClub,
    planClubsAlphabetical: state.planClubsAlphabetical,
    lastAssignment: state.lastAssignment,
    planId: state.planId,
    planName: state.planName,
    planDescription: state.planDescription,
    planStatus: state.planStatus
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
}

function getTodayIsoDate() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return String(now.getFullYear()) + '-' + month + '-' + day;
}

function getTodayYearMonth() {
  return getTodayIsoDate().slice(0, 7);
}

function normalizeAssignmentStartDate(rawDate) {
  const value = String(rawDate || '').trim();
  if (/^\d{4}-\d{2}$/.test(value)) {
    return value + '-01';
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return getTodayYearMonth() + '-01';
  }

  const parsed = new Date(value + 'T00:00:00');
  if (Number.isNaN(parsed.getTime())) {
    return getTodayYearMonth() + '-01';
  }

  const yyyyMm = String(parsed.getFullYear()) + '-' + String(parsed.getMonth() + 1).padStart(2, '0');
  return yyyyMm + '-01';
}

function normalizeAssignmentStartMonth(rawMonth) {
  const value = String(rawMonth || '').trim();
  if (!/^\d{4}-\d{2}$/.test(value)) {
    return getTodayYearMonth();
  }

  const parsed = new Date(value + '-01T00:00:00');
  if (Number.isNaN(parsed.getTime())) {
    return getTodayYearMonth();
  }

  return value;
}

function setPlanStatus(message, isError = false) {
  const el = document.getElementById('planStatus');
  if (!el) return;
  el.textContent = message || '';
  el.style.color = isError ? 'var(--error-color, #ef4444)' : 'var(--text-secondary)';
}

function syncDeletePlanControl() {
  const deletePlanBtn = document.getElementById('deletePlanBtn');
  if (!deletePlanBtn) return;
  const savedPlansSelect = document.getElementById('savedPlansSelect');
  const selectedId = savedPlansSelect && savedPlansSelect.value
    ? Number(savedPlansSelect.value)
    : null;
  const isCurrentSavedPlan = Number.isInteger(state.planId) &&
    selectedId === state.planId &&
    state.savedPlans.some(plan => Number(plan.id) === state.planId);
  deletePlanBtn.disabled = !isCurrentSavedPlan;
  deletePlanBtn.title = isCurrentSavedPlan
    ? 'Permanently delete the selected saved plan'
    : 'Select and load a saved plan to delete it';
}

function syncPlanControls() {
  const planNameInput = document.getElementById('planNameInput');
  const planDescriptionInput = document.getElementById('planDescriptionInput');
  if (planNameInput) planNameInput.value = state.planName || '';
  if (planDescriptionInput) planDescriptionInput.value = state.planDescription || '';
  const planAddClubBtn = document.getElementById('planAddClubBtn');
  if (planAddClubBtn) {
    const canAddClub = Boolean(state.lastAssignment && state.lastAssignment.schedule);
    planAddClubBtn.disabled = !canAddClub;
    planAddClubBtn.title = canAddClub
      ? 'Add a club, then assign titles to its months in the calendar'
      : 'Rebuild the schedule first';
  }
  const correctTitlesBtn = document.getElementById('correctTitlesBtn');
  if (correctTitlesBtn) {
    const canCorrect = Boolean(state.lastAssignment && state.lastAssignment.schedule && state.bookClubTitlesLoaded);
    correctTitlesBtn.disabled = !canCorrect;
    correctTitlesBtn.title = canCorrect
      ? 'Replace legacy titles (e.g. "Title by Author" or "(not in BOOKCLUB)") with exact BOOKCLUB titles'
      : 'Rebuild the schedule and wait for the BOOKCLUB titles to load first';
  }
  const copyUnmatchedBtn = document.getElementById('copyUnmatchedTitlesBtn');
  if (copyUnmatchedBtn) {
    const hasUnmatched = state.lastUnmatchedCorrectionTitles.length > 0;
    copyUnmatchedBtn.disabled = !hasUnmatched;
    copyUnmatchedBtn.title = hasUnmatched
      ? 'Copy the titles from the last Correct Titles run that had no BOOKCLUB match'
      : 'Run Correct Titles first; this enables when unmatched titles are found';
  }

  const savedPlansSelect = document.getElementById('savedPlansSelect');
  if (!savedPlansSelect) {
    syncDeletePlanControl();
    return;
  }
  const currentValue = String(state.planId || '');
  savedPlansSelect.innerHTML = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = state.planId ? 'Current plan' : 'Select a saved plan';
  savedPlansSelect.appendChild(placeholder);

  state.savedPlans.forEach((plan) => {
    const option = document.createElement('option');
    option.value = String(plan.id);
    option.textContent = plan.name || `Plan ${plan.id}`;
    if (String(plan.id) === currentValue) {
      option.selected = true;
    }
    savedPlansSelect.appendChild(option);
  });
  syncDeletePlanControl();
}

function getAssignmentMonthNumber(item) {
  const candidates = [
    item && item.month_number,
    item && item.monthNumber,
    item && item.week_number,
    item && item.weekNumber,
    item && item.weekStart
  ];
  const monthNumber = candidates.find(value => Number.isInteger(value) && value >= 1);
  return monthNumber || 1;
}

function getAssignmentReferenceBarcode(item) {
  const catalogueEntry = getBookClubTitle(item && item.title);
  const catalogueBarcode = catalogueEntry && catalogueEntry.barcode;
  const existingBarcode = item && (item.reference_barcode || item.referenceBarcode);
  return catalogueBarcode || (typeof existingBarcode === 'string' ? existingBarcode.trim() : '') || null;
}

function buildPlanPayload() {
  const normalizedMonthsPerBook = Math.max(1, Math.min(MAX_MONTHS_PER_BOOK, Number(state.monthsPerBook) || 1));
  const normalizedReassignmentMonths = Math.max(0, Math.min(MAX_REASSIGNMENT_MONTHS, Number(state.reassignmentMonths) || 0));
  const normalizedStartIso = normalizeAssignmentStartDate(state.assignmentStartMonth || state.assignmentStartDate);
  const normalizedStartMonth = normalizedStartIso.slice(0, 7);
  const lastAssignment = state.lastAssignment && state.lastAssignment.assignments
    ? {
        ...state.lastAssignment,
        assignments: Object.fromEntries(
          Object.entries(state.lastAssignment.assignments).map(([clubName, items]) => [
            clubName,
            (Array.isArray(items) ? items : []).map((item) => {
              const monthNumber = getAssignmentMonthNumber(item);
              return {
                ...item,
                month_number: monthNumber,
                week_number: monthNumber,
                reference_barcode: getAssignmentReferenceBarcode(item)
              };
            })
          ])
        )
      }
    : state.lastAssignment;

  return {
    id: state.planId || undefined,
    name: state.planName || 'Untitled book club plan',
    description: state.planDescription || '',
    status: state.planStatus || 'draft',
    created_by: null,
    settings: {
      preferenceQty: state.preferenceQty,
      booksPerClub: state.booksPerClub,
      monthsPerBook: normalizedMonthsPerBook,
      reassignmentMonths: normalizedReassignmentMonths,
      assignmentStartMonth: normalizedStartMonth,
      weeksPerBook: normalizedMonthsPerBook * 4,
      reassignmentWeeks: normalizedReassignmentMonths * 4,
      assignmentStartDate: normalizedStartIso,
      compactFilterMode: state.compactFilterMode,
      compactSelectedTitle: state.compactSelectedTitle,
      compactSelectedClub: state.compactSelectedClub
    },
    clubs: state.clubs,
    titles: state.titles,
    preferences: Object.fromEntries(state.clubs.map((club) => [club.name, club.preferences || {}])),
    last_assignment: lastAssignment,
    assignments: lastAssignment && lastAssignment.assignments
      ? Object.entries(lastAssignment.assignments).flatMap(([clubName, items]) => (Array.isArray(items) ? items : []).map((item) => ({
          club_name: clubName,
          title: item.title,
          assigned_date: item.dateStart || item.assignedDate || item.assigned_date || null,
          month_number: getAssignmentMonthNumber(item),
          week_number: getAssignmentMonthNumber(item),
          reference_barcode: getAssignmentReferenceBarcode(item),
          notes: item.notes || null
        })))
      : []
  };
}

async function saveBookClubPlan() {
  try {
    const payload = buildPlanPayload();
    const method = state.planId ? 'PUT' : 'POST';
    const url = state.planId ? `/api/book-club-plans/${state.planId}` : '/api/book-club-plans';

    const response = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || 'Failed to save plan');
    }

    if (data.plan && data.plan.id) {
      state.planId = Number(data.plan.id);
      state.planName = data.plan.name || state.planName;
      state.planDescription = data.plan.description || '';
      state.planStatus = data.plan.status || 'draft';
      state.isDirty = false;
      saveState();
      syncPlanControls();
      await loadBookClubPlans();
      setPlanStatus('Plan saved successfully.', false);
      return true;
    }

    throw new Error('The server did not return a saved plan');
  } catch (error) {
    console.error('Failed to save book club plan:', error);
    setPlanStatus(error.message || 'Unable to save plan.', true);
    return false;
  }
}

async function loadBookClubPlans() {
  try {
    const response = await fetch('/api/book-club-plans');
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || 'Failed to load plans');
    }
    state.savedPlans = Array.isArray(data.plans) ? data.plans : [];
    syncPlanControls();
    return state.savedPlans;
  } catch (error) {
    console.error('Failed to load book club plans:', error);
    return [];
  }
}

function resetDeletedPlanToBaseline() {
  state.titles = [...SAMPLE_TITLES];
  state.clubs = SAMPLE_CLUBS.map(name => ({ name, preferences: {} }));
  state.selectedClub = state.clubs[0] ? state.clubs[0].name : '';
  state.preferenceQty = 16;
  state.booksPerClub = 10;
  state.monthsPerBook = 1;
  state.reassignmentMonths = 0;
  state.assignmentStartMonth = getTodayYearMonth();
  state.assignmentStartDate = normalizeAssignmentStartDate(state.assignmentStartMonth);
  state.weeksPerBook = 4;
  state.reassignmentWeeks = 0;
  state.compactFilterMode = 'title';
  state.compactSelectedTitle = '';
  state.compactSelectedClub = '';
  state.planClubsAlphabetical = false;
  state.lastAssignment = null;
  state.planId = null;
  state.planName = 'Untitled book club plan';
  state.planDescription = '';
  state.planStatus = 'draft';
  state.isDirty = false;

  clampPreferenceQtyToTitleCount();
  clampBooksPerClubToTitleCount();
  clampMonthsPerBook();
  clampReassignmentMonths();
  syncAssignmentStartMonthInput();
  syncCompactInterrogationControls();
  const alphabeticalCheckbox = document.getElementById('planClubsAlphabetical');
  if (alphabeticalCheckbox) alphabeticalCheckbox.checked = false;
  renderPreferencesMatrix();
  resetAssignmentOutputViews('Create or load a plan to save your work.');
  saveState();
  syncPlanControls();
}

async function deleteBookClubPlan() {
  const selectedPlanId = Number(state.planId);
  const savedPlansSelect = document.getElementById('savedPlansSelect');
  const selectedId = savedPlansSelect && savedPlansSelect.value
    ? Number(savedPlansSelect.value)
    : null;
  const plan = state.savedPlans.find(item => Number(item.id) === selectedPlanId);

  if (!Number.isInteger(selectedPlanId) || selectedPlanId <= 0 ||
      selectedId !== selectedPlanId || !plan) {
    setPlanStatus('Select and load a saved plan before deleting it.', true);
    return false;
  }

  const planName = plan.name || `Plan ${selectedPlanId}`;
  if (!window.confirm(`Delete the saved plan "${planName}" and its assignments? This cannot be undone.`)) {
    return false;
  }

  const deletePlanBtn = document.getElementById('deletePlanBtn');
  if (deletePlanBtn) deletePlanBtn.disabled = true;

  try {
    const response = await fetch(`/api/book-club-plans/${selectedPlanId}`, { method: 'DELETE' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || 'Failed to delete plan');
    }
    if (data.deleted !== true || Number(data.id) !== selectedPlanId) {
      throw new Error('The server did not confirm plan deletion.');
    }

    state.savedPlans = state.savedPlans.filter(item => Number(item.id) !== selectedPlanId);
    resetDeletedPlanToBaseline();
    await loadBookClubPlans();
    setPlanStatus(`Plan "${planName}" deleted. The page has been cleared.`, false);
    return true;
  } catch (error) {
    console.error('Failed to delete book club plan:', error);
    setPlanStatus(error.message || 'Unable to delete plan.', true);
    return false;
  } finally {
    syncDeletePlanControl();
  }
}

async function loadBookClubPlan(planId) {
  try {
    const response = await fetch(`/api/book-club-plans/${planId}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || 'Failed to load plan');
    }

    const plan = data.plan || null;
    if (!plan) {
      throw new Error('Plan payload was empty');
    }

    state.planId = Number(plan.id);
    state.planName = plan.name || 'Untitled book club plan';
    state.planDescription = plan.description || '';
    state.planStatus = plan.status || 'draft';

    const incomingSettings = plan.settings || {};
    state.preferenceQty = Number.isInteger(incomingSettings.preferenceQty)
      ? incomingSettings.preferenceQty
      : state.preferenceQty;
    state.booksPerClub = Number.isInteger(incomingSettings.booksPerClub)
      ? incomingSettings.booksPerClub
      : state.booksPerClub;
    const incomingMonthsPerBook = Number(incomingSettings.monthsPerBook);
    const incomingWeeksPerBook = Number(incomingSettings.weeksPerBook);
    const derivedMonthsPerBook = Number.isInteger(incomingMonthsPerBook)
      ? incomingMonthsPerBook
      : (Number.isInteger(incomingWeeksPerBook) ? Math.max(1, Math.round(incomingWeeksPerBook / 4)) : state.monthsPerBook);
    state.monthsPerBook = Math.max(1, Math.min(MAX_MONTHS_PER_BOOK, derivedMonthsPerBook || 1));

    const incomingReassignmentMonths = Number(incomingSettings.reassignmentMonths);
    const incomingReassignmentWeeks = Number(incomingSettings.reassignmentWeeks);
    const derivedReassignmentMonths = Number.isInteger(incomingReassignmentMonths)
      ? incomingReassignmentMonths
      : (Number.isInteger(incomingReassignmentWeeks) ? Math.max(0, Math.round(incomingReassignmentWeeks / 4)) : state.reassignmentMonths);
    state.reassignmentMonths = Math.max(0, Math.min(MAX_REASSIGNMENT_MONTHS, derivedReassignmentMonths || 0));

    const startMonthRaw = incomingSettings.assignmentStartMonth || incomingSettings.assignmentStartDate || state.assignmentStartMonth;
    state.assignmentStartMonth = normalizeAssignmentStartMonth(startMonthRaw);
    state.assignmentStartDate = normalizeAssignmentStartDate(state.assignmentStartMonth);
    state.weeksPerBook = state.monthsPerBook * 4;
    state.reassignmentWeeks = state.reassignmentMonths * 4;
    state.compactFilterMode = incomingSettings.compactFilterMode === 'club' ? 'club' : 'title';
    state.compactSelectedTitle = typeof incomingSettings.compactSelectedTitle === 'string'
      ? incomingSettings.compactSelectedTitle
      : '';
    state.compactSelectedClub = typeof incomingSettings.compactSelectedClub === 'string'
      ? incomingSettings.compactSelectedClub
      : '';

    if (Array.isArray(plan.clubs)) {
      state.clubs = plan.clubs.filter(c => c && typeof c.name === 'string' && c.name.trim()).map(c => ({
        name: c.name.trim(),
        preferences: c.preferences && typeof c.preferences === 'object' ? c.preferences : {}
      }));
    }

    if (state.clubs.length === 0) {
      state.clubs = SAMPLE_CLUBS.map(name => ({ name, preferences: {} }));
    }

    if (Array.isArray(plan.titles)) {
      state.titles = plan.titles.filter(Boolean);
    }
    if (state.titles.length === 0) {
      state.titles = [...SAMPLE_TITLES];
    }

    state.selectedClub = state.clubs[0] ? state.clubs[0].name : state.selectedClub;

    if (plan.preferences && typeof plan.preferences === 'object') {
      const normalizedPrefs = {};
      Object.entries(plan.preferences).forEach(([clubName, prefs]) => {
        if (prefs && typeof prefs === 'object') {
          normalizedPrefs[clubName] = prefs;
        }
      });
      state.clubs.forEach((club) => {
        club.preferences = normalizedPrefs[club.name] || {};
      });
    }

    state.lastAssignment = plan.last_assignment && plan.last_assignment.assignments
      ? migrateLastAssignmentShape(plan.last_assignment)
      : null;

    clampPreferenceQtyToTitleCount();
    clampBooksPerClubToTitleCount();
    clampMonthsPerBook();
    clampReassignmentMonths();
    syncAssignmentStartMonthInput();
    syncCompactInterrogationControls();
    renderPreferencesMatrix();
    updateStats();
    if (state.lastAssignment) {
      renderAssignmentCards(state.lastAssignment);
      renderPlanScheduleCalendar(state.lastAssignment);
      renderCompactInterrogationView(state.lastAssignment);
    } else {
      renderPlanScheduleCalendar(null);
      renderCompactInterrogationView(null, 'Run assignment, then choose Book or Club to render all compact timelines.');
    }
    saveState();
    syncPlanControls();
    requestNotifyParentFrameHeight(true, 50);
    setPlanStatus(`Loaded plan "${state.planName}".`, false);
    return true;
  } catch (error) {
    console.error('Failed to load book club plan:', error);
    syncPlanControls();
    setPlanStatus(error.message || 'Unable to load plan.', true);
    return false;
  }
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.titles) || !Array.isArray(parsed.clubs)) return;

    state.titles = parsed.titles.filter(Boolean);
    if (state.titles.length === 0) state.titles = [...SAMPLE_TITLES];

    state.clubs = parsed.clubs
      .filter(c => c && typeof c.name === 'string' && c.name.trim())
      .map(c => ({
        name: c.name.trim(),
        preferences: c.preferences && typeof c.preferences === 'object' ? c.preferences : {}
      }));

    if (state.clubs.length === 0) {
      state.clubs = SAMPLE_CLUBS.map(name => ({ name, preferences: {} }));
    }

    state.selectedClub = parsed.selectedClub && getClubByName(parsed.selectedClub)
      ? parsed.selectedClub
      : state.clubs[0].name;

    const preferenceQty = Number(parsed.preferenceQty);
    state.preferenceQty = Number.isInteger(preferenceQty)
      ? Math.max(1, Math.min(MAX_PREFERENCE_QTY, preferenceQty))
      : 16;

    const target = Number(parsed.booksPerClub);
    state.booksPerClub = Number.isInteger(target) ? Math.max(1, Math.min(state.titles.length, target)) : 10;

    const monthsPerBookRaw = Number(parsed.monthsPerBook);
    const weeksRaw = Number(parsed.weeksPerBook);
    const legacyWeeksRaw = Number(parsed.weeksPerClub);
    const derivedMonthsPerBook = Number.isInteger(monthsPerBookRaw)
      ? monthsPerBookRaw
      : (Number.isInteger(weeksRaw) ? Math.max(1, Math.round(weeksRaw / 4)) : (Number.isInteger(legacyWeeksRaw) ? Math.max(1, Math.round(legacyWeeksRaw / 4)) : 1));
    state.monthsPerBook = Math.max(1, Math.min(MAX_MONTHS_PER_BOOK, derivedMonthsPerBook));

    const reassignmentMonthsRaw = Number(parsed.reassignmentMonths);
    const reassignmentWeeksRaw = Number(parsed.reassignmentWeeks);
    const derivedReassignmentMonths = Number.isInteger(reassignmentMonthsRaw)
      ? reassignmentMonthsRaw
      : (Number.isInteger(reassignmentWeeksRaw) ? Math.max(0, Math.round(reassignmentWeeksRaw / 4)) : 0);
    state.reassignmentMonths = Math.max(0, Math.min(MAX_REASSIGNMENT_MONTHS, derivedReassignmentMonths));

    state.assignmentStartMonth = normalizeAssignmentStartMonth(parsed.assignmentStartMonth || parsed.assignmentStartDate);
    state.assignmentStartDate = normalizeAssignmentStartDate(state.assignmentStartMonth);
    state.weeksPerBook = state.monthsPerBook * 4;
    state.reassignmentWeeks = state.reassignmentMonths * 4;
    state.compactFilterMode = parsed.compactFilterMode === 'club' ? 'club' : 'title';
    state.compactSelectedTitle = typeof parsed.compactSelectedTitle === 'string'
      ? parsed.compactSelectedTitle
      : '';
    state.compactSelectedClub = typeof parsed.compactSelectedClub === 'string'
      ? parsed.compactSelectedClub
      : '';
    state.planClubsAlphabetical = parsed.planClubsAlphabetical === true;

    if (parsed.lastAssignment && parsed.lastAssignment.assignments) {
      state.lastAssignment = migrateLastAssignmentShape(parsed.lastAssignment);
    }

    state.planId = parsed.planId || null;
    state.planName = typeof parsed.planName === 'string' && parsed.planName.trim()
      ? parsed.planName.trim()
      : 'Untitled book club plan';
    state.planDescription = typeof parsed.planDescription === 'string' ? parsed.planDescription : '';
    state.planStatus = typeof parsed.planStatus === 'string' && parsed.planStatus.trim()
      ? parsed.planStatus
      : 'draft';

    ensureCompactSelectionValidity();
  } catch (error) {
    console.warn('Failed to load Book Clubs state:', error);
  }
}

function csvEscape(value) {
  const str = String(value == null ? '' : value);
  if (/[",\n\r]/.test(str)) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

function toCsv(rows) {
  return rows.map(row => row.map(csvEscape).join(',')).join('\r\n');
}

function parseCsv(text) {
  const input = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let value = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    const next = input[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        value += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        value += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      continue;
    }

    if (ch === ',') {
      row.push(value.trim());
      value = '';
      continue;
    }

    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && next === '\n') i += 1;
      row.push(value.trim());
      value = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
      continue;
    }

    value += ch;
  }

  row.push(value.trim());
  if (row.length > 1 || row[0] !== '') rows.push(row);

  return rows;
}

function downloadCsv(filename, rows) {
  const csv = toCsv(rows);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function readTextFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
    reader.readAsText(file);
  });
}

function setGlobalStatus(message, isError = false) {
  const el = document.getElementById('bcGlobalStatus');
  el.textContent = message || '';
  el.style.color = isError ? 'var(--error-color, #ef4444)' : 'var(--text-secondary)';
}

function setPreferencesStatus(message, isError = false) {
  const el = document.getElementById('preferencesStatus');
  el.textContent = message || '';
  el.style.color = isError ? 'var(--error-color, #ef4444)' : 'var(--text-secondary)';
}

function updateStats() {
  document.getElementById('bcClubCount').textContent = state.clubs.length;
  document.getElementById('bcTitleCount').textContent = state.titles.length;
  document.getElementById('bcTargetCount').textContent = state.booksPerClub;

  const schedule = state.lastAssignment && state.lastAssignment.schedule;
  const start = schedule && parseIsoDate(schedule.startDate);
  const end = schedule && parseIsoDate(schedule.endDate);
  const validRange = start && end &&
    toIsoDate(start) === schedule.startDate && toIsoDate(end) === schedule.endDate && start <= end;
  document.getElementById('bcPlanDateRange').textContent = validRange
    ? formatAssignmentMonth(schedule.startDate.slice(0, 7)) + ' – ' + formatAssignmentMonth(schedule.endDate.slice(0, 7))
    : 'No schedule';
}

function getRankHeatColor(rank, maxRank) {
  if (!Number.isInteger(rank) || rank < 1 || rank > maxRank) return '';
  const t = maxRank <= 1 ? 0 : (rank - 1) / (maxRank - 1);
  const hue = 120 - (120 * t);
  const sat = 65;
  const light = 84 - (42 * t);
  return 'hsl(' + hue.toFixed(0) + ' ' + sat + '% ' + light.toFixed(0) + '%)';
}

function hslToRgb(h, s, l) {
  const hue = ((h % 360) + 360) % 360 / 360;
  const saturation = Math.max(0, Math.min(1, s));
  const lightness = Math.max(0, Math.min(1, l));

  const hueToRgb = (p, q, t) => {
    let temp = t;
    if (temp < 0) temp += 1;
    if (temp > 1) temp -= 1;
    if (temp < 1 / 6) return p + (q - p) * 6 * temp;
    if (temp < 1 / 2) return q;
    if (temp < 2 / 3) return p + (q - p) * (2 / 3 - temp) * 6;
    return p;
  };

  const q = lightness < 0.5
    ? lightness * (1 + saturation)
    : lightness + saturation - lightness * saturation;
  const p = 2 * lightness - q;

  return {
    r: Math.round(hueToRgb(p, q, hue + 1 / 3) * 255),
    g: Math.round(hueToRgb(p, q, hue) * 255),
    b: Math.round(hueToRgb(p, q, hue - 1 / 3) * 255)
  };
}

function getReadableTextColor(backgroundColor) {
  const normalized = String(backgroundColor || '').trim();
  if (!normalized || normalized === 'transparent' || normalized === '') {
    return '#111827';
  }

  const hslMatch = normalized.match(/hsl\(\s*(\d+)\s+(\d+)%\s+(\d+)%\s*\)/i);
  if (hslMatch) {
    const [, h, s, l] = hslMatch.map(Number);
    const rgb = hslToRgb(h, s / 100, l / 100);
    const luminance = (0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b) / 255;
    return luminance > 0.62 ? '#111827' : '#f9fafb';
  }

  const rgbMatch = normalized.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) {
    const [, r, g, b] = rgbMatch.map(Number);
    const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    return luminance > 0.62 ? '#111827' : '#f9fafb';
  }

  return '#111827';
}

function getAssignmentLookup() {
  const set = new Set();
  const assignments = state.lastAssignment && state.lastAssignment.assignments
    ? state.lastAssignment.assignments
    : null;

  if (!assignments) return set;

  Object.entries(assignments).forEach(([clubName, items]) => {
    (items || []).forEach((item) => {
      if (item && item.title) {
        set.add(clubName + '||' + item.title);
      }
    });
  });

  return set;
}

function resetAssignmentOutputViews(message, preserveSchedule = false) {
  if (preserveSchedule && state.lastAssignment) {
    renderPlanScheduleCalendar(state.lastAssignment);
    renderAssignmentCards(state.lastAssignment);
    renderCompactInterrogationView(state.lastAssignment);
    setGlobalStatus(message || 'Assignment settings changed. Rebuild the schedule to apply the new rules.', false);
    return;
  }

  state.lastAssignment = null;
  document.getElementById('assignmentCards').innerHTML = '';
  renderPlanScheduleCalendar(null);
  renderConflicts(null);
  renderCompactInterrogationView(null, message || 'Run assignment to view compact interrogation timeline.');
  syncPlanControls();
  updateStats();
  requestNotifyParentFrameHeight(true, 50);
}

function clampBooksPerClubToTitleCount() {
  const max = Math.max(1, state.titles.length);
  state.booksPerClub = Math.min(Math.max(1, state.booksPerClub), max);
  const input = document.getElementById('booksPerClubInput');
  if (input) {
    input.max = String(max);
    input.value = state.booksPerClub;
  }
}

function clampMonthsPerBook() {
  state.monthsPerBook = Math.max(1, Math.min(MAX_MONTHS_PER_BOOK, Number(state.monthsPerBook) || 1));
  state.weeksPerBook = state.monthsPerBook * 4;
  const input = document.getElementById('monthsPerBookInput');
  if (input) {
    input.max = String(MAX_MONTHS_PER_BOOK);
    input.value = String(state.monthsPerBook);
  }
}

function clampReassignmentMonths() {
  state.reassignmentMonths = Math.max(0, Math.min(MAX_REASSIGNMENT_MONTHS, Number(state.reassignmentMonths) || 0));
  state.reassignmentWeeks = state.reassignmentMonths * 4;
  const input = document.getElementById('reassignmentMonthsInput');
  if (input) {
    input.max = String(MAX_REASSIGNMENT_MONTHS);
    input.value = String(state.reassignmentMonths);
  }
}

function syncAssignmentStartMonthInput() {
  state.assignmentStartMonth = normalizeAssignmentStartMonth(state.assignmentStartMonth || state.assignmentStartDate);
  state.assignmentStartDate = normalizeAssignmentStartDate(state.assignmentStartMonth);
  const input = document.getElementById('assignmentStartMonthInput');
  if (input) {
    input.value = state.assignmentStartMonth;
  }
}

function clampWeeksPerBook() {
  clampMonthsPerBook();
}

function clampReassignmentWeeks() {
  clampReassignmentMonths();
}

function syncAssignmentStartDateInput() {
  syncAssignmentStartMonthInput();
}

function getEffectivePreferenceQty() {
  const titleCount = Math.max(1, state.titles.length);
  return Math.max(1, Math.min(state.preferenceQty, titleCount));
}

function syncPreferenceRangeUI() {
  const minText = '1';
  const maxText = String(getEffectivePreferenceQty());

  const rangeMin = document.getElementById('preferenceRangeMin');
  const rangeMax = document.getElementById('preferenceRangeMax');
  const legendMin = document.getElementById('legendRangeMin');
  const legendMax = document.getElementById('legendRangeMax');

  if (rangeMin) rangeMin.textContent = minText;
  if (rangeMax) rangeMax.textContent = maxText;
  if (legendMin) legendMin.textContent = minText;
  if (legendMax) legendMax.textContent = maxText;
}

function clampPreferenceQtyToTitleCount() {
  const maxByTitles = Math.max(1, state.titles.length);
  state.preferenceQty = Math.max(1, Math.min(MAX_PREFERENCE_QTY, maxByTitles, state.preferenceQty));

  const input = document.getElementById('preferenceQtyInput');
  if (input) {
    input.max = String(Math.min(MAX_PREFERENCE_QTY, maxByTitles));
    input.value = String(state.preferenceQty);
  }

  syncPreferenceRangeUI();
}

function rerenderAssignmentOutputsIfPresent() {
  if (!state.lastAssignment) return;
  renderAssignmentCards(state.lastAssignment);
  renderCompactInterrogationView(state.lastAssignment);
}

function remapLastAssignmentTitle(oldTitle, newTitle) {
  if (!state.lastAssignment || !state.lastAssignment.assignments) return;

  Object.values(state.lastAssignment.assignments).forEach((items) => {
    (items || []).forEach((item) => {
      if (item && item.title === oldTitle) {
        item.title = newTitle;
      }
    });
  });

  if (state.lastAssignment.usageCount) {
    const oldCount = Number(state.lastAssignment.usageCount[oldTitle] || 0);
    const newCount = Number(state.lastAssignment.usageCount[newTitle] || 0);
    if (oldTitle !== newTitle) {
      state.lastAssignment.usageCount[newTitle] = newCount + oldCount;
      delete state.lastAssignment.usageCount[oldTitle];
    }
  }

  if (state.lastAssignment.bookTimeline) {
    const existing = state.lastAssignment.bookTimeline[oldTitle] || [];
    const incoming = state.lastAssignment.bookTimeline[newTitle] || [];
    if (oldTitle !== newTitle) {
      state.lastAssignment.bookTimeline[newTitle] = [...incoming, ...existing];
      delete state.lastAssignment.bookTimeline[oldTitle];
    }
  }

  if (state.compactSelectedTitle === oldTitle) {
    state.compactSelectedTitle = newTitle;
  }
}

function remapLastAssignmentClub(oldClubName, newClubName) {
  if (!state.lastAssignment || !state.lastAssignment.assignments) return;
  if (oldClubName === newClubName) return;

  const assignments = state.lastAssignment.assignments;
  if (!Object.prototype.hasOwnProperty.call(assignments, oldClubName)) return;

  assignments[newClubName] = assignments[oldClubName] || [];
  delete assignments[oldClubName];

  if (state.lastAssignment.metricsByClub && Object.prototype.hasOwnProperty.call(state.lastAssignment.metricsByClub, oldClubName)) {
    state.lastAssignment.metricsByClub[newClubName] = state.lastAssignment.metricsByClub[oldClubName];
    delete state.lastAssignment.metricsByClub[oldClubName];
  }

  if (state.lastAssignment.bookTimeline) {
    Object.values(state.lastAssignment.bookTimeline).forEach((entries) => {
      (entries || []).forEach((entry) => {
        if (entry.clubName === oldClubName) {
          entry.clubName = newClubName;
        }
      });
    });
  }

  if (state.compactSelectedClub === oldClubName) {
    state.compactSelectedClub = newClubName;
  }
}

function renameTitleByName(oldTitle, rawNewTitle) {
  const catalogueTitle = getBookClubTitle(rawNewTitle);
  if (!catalogueTitle) {
    setPreferencesStatus('Titles can only be renamed to a title in the BOOKCLUB collection.', true);
    return false;
  }
  const newTitle = catalogueTitle.title;
  const oldIdx = state.titles.findIndex(t => t === oldTitle);
  if (oldIdx < 0) return false;

  if (!newTitle) {
    setPreferencesStatus('Enter a title name first.', true);
    return false;
  }

  const duplicate = state.titles.some((title, idx) => {
    return idx !== oldIdx && title.toLowerCase() === newTitle.toLowerCase();
  });
  if (duplicate) {
    setPreferencesStatus('A title with that name already exists.', true);
    return false;
  }

  if (newTitle === oldTitle) {
    return true;
  }

  state.titles[oldIdx] = newTitle;
  state.clubs.forEach((club) => {
    if (Object.prototype.hasOwnProperty.call(club.preferences, oldTitle)) {
      club.preferences[newTitle] = club.preferences[oldTitle];
      delete club.preferences[oldTitle];
    }
  });

  remapLastAssignmentTitle(oldTitle, newTitle);
  clampPreferenceQtyToTitleCount();
  clampBooksPerClubToTitleCount();
  renderPreferencesMatrix();
  rerenderAssignmentOutputsIfPresent();
  updateStats();
  saveState();
  setPreferencesStatus('Renamed title: ' + oldTitle + ' -> ' + newTitle, false);
  return true;
}

function renameClubByName(oldClubName, rawNewClubName) {
  const newClubName = String(rawNewClubName || '').trim();
  const oldIdx = state.clubs.findIndex(c => c.name === oldClubName);
  if (oldIdx < 0) return false;

  if (!newClubName) {
    setPreferencesStatus('Enter a club name first.', true);
    return false;
  }

  const duplicate = state.clubs.some((club, idx) => {
    return idx !== oldIdx && club.name.toLowerCase() === newClubName.toLowerCase();
  });
  if (duplicate) {
    setPreferencesStatus('A club with that name already exists.', true);
    return false;
  }

  if (newClubName === oldClubName) {
    return true;
  }

  state.clubs[oldIdx].name = newClubName;
  if (state.selectedClub === oldClubName) {
    state.selectedClub = newClubName;
  }

  remapLastAssignmentClub(oldClubName, newClubName);
  renderPreferencesMatrix();
  rerenderAssignmentOutputsIfPresent();
  updateStats();
  saveState();
  setPreferencesStatus('Renamed club: ' + oldClubName + ' -> ' + newClubName, false);
  return true;
}

function beginInlineRename(labelEl, type, oldName) {
  const container = labelEl.parentElement;
  if (!container || container.querySelector('.inline-header-input')) return;

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'matrix-inline-input inline-header-input';
  input.value = oldName;
  input.setAttribute('aria-label', type === 'club' ? 'Rename club' : 'Rename title');

  labelEl.style.display = 'none';
  container.insertBefore(input, labelEl.nextSibling);

  let complete = false;
  const closeEditor = () => {
    complete = true;
    input.remove();
    labelEl.style.display = '';
  };

  const commit = () => {
    if (complete) return;
    const next = String(input.value || '').trim();
    if (!next) {
      setPreferencesStatus('Name cannot be empty.', true);
      setTimeout(() => input.focus(), 0);
      return;
    }

    if (next === oldName) {
      closeEditor();
      return;
    }

    const ok = type === 'club'
      ? renameClubByName(oldName, next)
      : renameTitleByName(oldName, next);

    if (!ok) {
      setTimeout(() => input.focus(), 0);
      return;
    }

    complete = true;
  };

  const cancel = () => {
    if (complete) return;
    closeEditor();
  };

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancel();
    }
  });

  input.addEventListener('blur', () => {
    commit();
  });

  input.focus();
  input.select();
}

function wireInlineAddInput(input, type) {
  let handling = false;

  const commit = () => {
    if (handling) return;
    const value = String(input.value || '').trim();
    if (!value) return;

    handling = true;
    const ok = type === 'club' ? addClub(value) : addTitle(value);
    handling = false;

    if (!ok) {
      setTimeout(() => input.focus(), 0);
    }
  };

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      input.value = '';
      input.blur();
    }
  });

  input.addEventListener('blur', () => {
    commit();
  });
}

function addTitle(rawTitle) {
  let title;
  try {
    title = requireBookClubTitle(rawTitle);
  } catch (error) {
    setPreferencesStatus(error.message, true);
    return false;
  }

  const exists = state.titles.some(t => t.toLowerCase() === title.toLowerCase());
  if (exists) {
    setPreferencesStatus('A title with that name already exists.', true);
    return false;
  }

  state.titles.push(title);
  clampPreferenceQtyToTitleCount();
  clampBooksPerClubToTitleCount();
  resetAssignmentOutputViews('Titles changed. Run Assign Books to recalculate assignments.');
  renderPreferencesMatrix();
  syncCompactInterrogationControls();
  updateStats();
  saveState();
  setPreferencesStatus('Added title: ' + title, false);
  return true;
}

function removeTitleByName(title) {
  if (state.titles.length <= 1) {
    setPreferencesStatus('At least one title is required.', true);
    return;
  }

  const idx = state.titles.findIndex(t => t === title);
  if (idx < 0) return;

  const removed = state.titles[idx];
  state.titles.splice(idx, 1);

  state.clubs.forEach((club) => {
    delete club.preferences[removed];
  });

  clampPreferenceQtyToTitleCount();
  clampBooksPerClubToTitleCount();
  if (state.compactSelectedTitle === removed) {
    state.compactSelectedTitle = '';
  }
  resetAssignmentOutputViews('Titles changed. Run Assign Books to recalculate assignments.');
  renderPreferencesMatrix();
  syncCompactInterrogationControls();
  updateStats();
  saveState();
  setPreferencesStatus('Removed title: ' + removed, false);
}

function promptAddTitle() {
  const raw = window.prompt('New title name');
  if (raw == null) return;
  addTitle(raw);
}

function exportPreferencesCsv() {
  const header = ['Title', ...state.clubs.map(c => c.name)];
  const rows = [header];

  state.titles.forEach((title) => {
    const row = [title];
    state.clubs.forEach((club) => {
      const rank = club.preferences[title];
      row.push(Number.isInteger(rank) ? String(rank) : '');
    });
    rows.push(row);
  });

  downloadCsv('book-clubs-preferences.csv', rows);
  setGlobalStatus('Exported preferences CSV.', false);
}

function exportAssignmentsCsv() {
  const rows = [['Club', 'Title', 'Rank', 'Assigned', 'Month', 'DateStart']];
  const assignments = state.lastAssignment && state.lastAssignment.assignments
    ? state.lastAssignment.assignments
    : {};

  Object.entries(assignments).forEach(([clubName, items]) => {
    (items || []).forEach((item) => {
      rows.push([
        clubName,
        item && item.title ? item.title : '',
        item && Number.isInteger(item.rank) ? String(item.rank) : '',
        'true',
        item && Number.isInteger(item.weekStart) ? String(item.weekStart) : '',
        item && item.dateStart ? String(item.dateStart) : ''
      ]);
    });
  });

  downloadCsv('book-clubs-assignments.csv', rows);
  setGlobalStatus('Exported assignments CSV.', false);
}

function getAssignmentScheduleMonthKeys(result) {
  if (!result || !result.schedule) return [];

  const startIso = String(result.schedule.startDate || '');
  const endIso = String(result.schedule.endDate || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso) || !/^\d{4}-\d{2}-\d{2}$/.test(endIso)) return [];

  const start = parseIsoDate(startIso);
  const end = parseIsoDate(endIso);
  if (!start || !end) return [];

  const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
  const endMonth = new Date(end.getFullYear(), end.getMonth(), 1);
  if (cursor > endMonth) return [];

  const monthKeys = [];
  while (cursor <= endMonth) {
    monthKeys.push(String(cursor.getFullYear()) + '-' + String(cursor.getMonth() + 1).padStart(2, '0'));
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return monthKeys;
}

function getAssignmentExportClubNames(assignments) {
  const clubNames = state.clubs.map((club) => club.name);
  const knownClubs = new Set(clubNames);

  Object.keys(assignments || {}).forEach((clubName) => {
    if (!knownClubs.has(clubName)) {
      clubNames.push(clubName);
      knownClubs.add(clubName);
    }
  });

  return clubNames;
}

function getAssignmentExportContext() {
  const result = state.lastAssignment;
  if (!result || !result.assignments || !result.schedule) {
    setGlobalStatus('Run Assign Books before exporting assignment views.', true);
    return null;
  }

  const monthKeys = getAssignmentScheduleMonthKeys(result);
  if (monthKeys.length === 0) {
    setGlobalStatus('The current assignment schedule has no valid date range to export.', true);
    return null;
  }

  const assignments = result.assignments;
  const hasAssignments = Object.values(assignments).some(items => Array.isArray(items) && items.length > 0);
  if (!hasAssignments) {
    setGlobalStatus('There are no assignments to export. Run Assign Books first.', true);
    return null;
  }

  return {
    result,
    monthKeys,
    clubNames: getAssignmentExportClubNames(assignments)
  };
}

function formatAssignmentMonth(monthKey) {
  const parts = monthKey.split('-');
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  return new Date(year, month - 1, 1).toLocaleDateString('en-AU', {
    month: 'short',
    year: 'numeric'
  });
}

function buildUnpivotedAssignmentRows(result, monthKeys, clubNames) {
  const titlesByMonth = new Map(monthKeys.map(monthKey => [monthKey, new Map()]));

  Object.entries(result.assignments).forEach(([clubName, items]) => {
    if (!Array.isArray(items)) return;

    items.forEach((item) => {
      if (!item || !item.title) return;
      const startMonth = String(item.dateStart || '').slice(0, 7);
      const endMonth = String(item.dateEnd || '').slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(startMonth) || !/^\d{4}-\d{2}$/.test(endMonth) || startMonth > endMonth) return;

      monthKeys.forEach((monthKey) => {
        if (monthKey < startMonth || monthKey > endMonth) return;

        const monthTitles = titlesByMonth.get(monthKey);
        const assignedTitles = monthTitles.get(clubName) || [];
        if (!assignedTitles.includes(item.title)) {
          assignedTitles.push(item.title);
          monthTitles.set(clubName, assignedTitles);
        }
      });
    });
  });

  return [
    ['Month', ...clubNames],
    ...monthKeys.map((monthKey) => {
      const monthTitles = titlesByMonth.get(monthKey);
      return [
        formatAssignmentMonth(monthKey),
        ...clubNames.map(clubName => (monthTitles.get(clubName) || []).join('; '))
      ];
    })
  ];
}

function exportUnpivotedAssignmentsCsv() {
  const context = getAssignmentExportContext();
  if (!context) return;

  const rows = buildUnpivotedAssignmentRows(context.result, context.monthKeys, context.clubNames);
  downloadCsv('book-clubs-assignments-unpivoted.csv', rows);
  setGlobalStatus('Exported unpivoted assignments CSV.', false);
}

function buildAssignmentsCalendarPrintHtml(result, monthKeys, clubNames) {
  const pageGroups = [];

  clubNames.forEach((clubName) => {
    const entriesByDay = buildCompactEntriesByDay(result, 'club', clubName);
    for (let startIndex = 0; startIndex < monthKeys.length; startIndex += 12) {
      const pageMonthKeys = monthKeys.slice(startIndex, startIndex + 12);
      const firstMonth = formatAssignmentMonth(pageMonthKeys[0]);
      const lastMonth = formatAssignmentMonth(pageMonthKeys[pageMonthKeys.length - 1]);
      const monthCards = pageMonthKeys.map((monthKey) => {
        const entry = entriesByDay[monthKey] && entriesByDay[monthKey].entry
          ? entriesByDay[monthKey].entry
          : null;

        const assignment = entry
          ? '<div class="book-title" style="border-color:' + getBookColor(entry.title) + ';">' +
              escapeHtml(entry.title) +
            '</div>' +
            '<div class="priority">' +
              (Number.isInteger(entry.rank) ? ('Priority ' + entry.rank) : 'Priority unranked') +
            '</div>'
          : '<div class="no-assignment">No assignment</div>';

        return '<article class="month-card">' +
          '<h3>' + escapeHtml(formatAssignmentMonth(monthKey)) + '</h3>' +
          assignment +
        '</article>';
      }).join('');

      pageGroups.push(
        '<section class="club-page">' +
          '<h2>' + escapeHtml(clubName) + '</h2>' +
          '<p class="page-period">' + escapeHtml(firstMonth + ' – ' + lastMonth) + '</p>' +
          '<div class="month-grid">' + monthCards + '</div>' +
        '</section>'
      );
    }
  });

  const pages = pageGroups.map((page, index) => {
    const pageBreak = index < pageGroups.length - 1 ? ' page-break' : '';
    return page.replace('<section class="club-page">', '<section class="club-page' + pageBreak + '">');
  }).join('');
  const schedule = result.schedule;

  return '<!DOCTYPE html>' +
    '<html lang="en">' +
      '<head>' +
        '<meta charset="UTF-8">' +
        '<meta name="viewport" content="width=device-width, initial-scale=1.0">' +
        '<title>Book Club Assignment Calendar</title>' +
        '<style>' +
          '@page { size: portrait; margin: 10mm; }' +
          '* { box-sizing: border-box; }' +
          'body { margin: 0; color: #171717; font-family: Arial, sans-serif; font-size: 11pt; }' +
          '.print-header { margin-bottom: 5mm; }' +
          '.print-header h1 { margin: 0 0 2mm; font-size: 20pt; }' +
          '.print-header p { margin: 0; color: #4b5563; font-size: 10pt; }' +
          '.club-page { min-height: 250mm; padding-top: 2mm; }' +
          '.club-page.page-break { break-after: page; page-break-after: always; }' +
          '.club-page h2 { margin: 0 0 1mm; padding-bottom: 1mm; border-bottom: 1px solid #9ca3af; font-size: 16pt; }' +
          '.page-period { margin: 0 0 3mm; color: #4b5563; font-size: 9pt; }' +
          '.month-grid { display: grid;           grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 3mm; }' +
                    '.month-card { min-height: 50mm; padding: 3mm; border: 1px solid #9ca3af; border-radius: 2mm; break-inside: avoid; page-break-inside: avoid; }' +
          '.month-card h3 { margin: 0 0 3mm; font-size: 11pt; }' +
          '.book-title { padding: 1mm 0 1mm 2mm; border-left: 3px solid #2563eb; font-weight: 700; overflow-wrap: anywhere; }' +
          '.priority { margin-top: 2mm; color: #4b5563; font-size: 9pt; }' +
          '.no-assignment { color: #6b7280; font-size: 9pt; font-style: italic; }' +
          '@media screen { body { max-width: 1100px; margin: 0 auto; padding: 24px; } .club-page.page-break { margin-bottom: 28px; border-bottom: 2px dashed #9ca3af; } }' +
        '</style>' +
      '</head>' +
      '<body>' +
        '<header class="print-header">' +
          '<h1>Book Club Assignment Calendar</h1>' +
          '<p>Schedule: ' + escapeHtml(String(schedule.startDate || '')) + ' to ' + escapeHtml(String(schedule.endDate || '')) + '</p>' +
        '</header>' +
        pages +
      '</body>' +
    '</html>';
}

function printAssignmentsCalendar() {
  const context = getAssignmentExportContext();
  if (!context) return;

  const printWindow = window.open('', '_blank');
  if (!printWindow) {
    setGlobalStatus('Unable to open the print view. Allow pop-ups for this page and try again.', true);
    return;
  }

  printWindow.opener = null;
  printWindow.document.open();
  printWindow.document.write(buildAssignmentsCalendarPrintHtml(
    context.result,
    context.monthKeys,
    context.clubNames
  ));
  printWindow.document.close();
  printWindow.focus();
  setGlobalStatus('Choose Save as PDF in the assignment calendar print dialog.', false);
  printWindow.print();
}

function buildPlanSchedulePrintHtml(result, monthKeys, clubNames, planName, coverUrls) {
  const sections = [];
  clubNames.forEach((clubName) => {
    for (let offset = 0; offset < monthKeys.length; offset += 6) {
      const group = monthKeys.slice(offset, offset + 6);
      const cards = group.map((monthKey) => {
        const monthIndex = getAssignmentMonthIndex(
          result.schedule.startDate,
          parseIsoDate(monthKey + '-01')
        );
        const items = getCalendarMonthAssignments(result, clubName, monthIndex);
        const content = items.length ? items.map((item) => {
          const title = String(item.title || 'Untitled assignment');
          const coverUrl = coverUrls.get(title);
          const cover = coverUrl
            ? '<img class="cover" src="' + escapeHtml(coverUrl) + '" alt="">'
            : '<div class="cover unavailable">No cover</div>';
          const conflicts = getCalendarTitleConflicts(result, clubName, monthIndex, item.title);
          return '<div class="book">' + cover +
            '<div class="book-title">' + escapeHtml(title) + '</div>' +
            (conflicts.length ? '<div class="conflict">Also assigned to: ' + escapeHtml(conflicts.join(', ')) + '</div>' : '') +
            '</div>';
        }).join('') : '<p class="empty">No assignment</p>';
        return '<article class="month"><h3>' + escapeHtml(formatAssignmentMonth(monthKey)) +
          '</h3>' + content + '</article>';
      }).join('');
      sections.push('<section class="club-page"><h2>' + escapeHtml(clubName) +
        '</h2><p class="period">' + escapeHtml(formatAssignmentMonth(group[0]) + ' – ' +
          formatAssignmentMonth(group[group.length - 1])) + '</p><div class="months">' +
        cards + '</div></section>');
    }
  });

  return '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">' +
    '<title>' + escapeHtml(planName) + ' - Schedule</title><style>' +
    '@page { size: portrait; margin: 10mm; }' +
    '* { box-sizing: border-box; } body { margin: 0; color: #171717; font: 10pt Arial, sans-serif; }' +
    'header { margin-bottom: 4mm; } h1 { margin: 0 0 2mm; font-size: 19pt; }' +
    'header p, .period { margin: 0 0 3mm; color: #4b5563; }' +
    '.club-page + .club-page { break-before: page; page-break-before: always; }' +
    'h2 { margin: 0 0 2mm; font-size: 15pt; }' +
    '.months { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 3mm; align-items: start; }' +
    '.month { border: 1px solid #9ca3af; border-radius: 2mm; padding: 2mm; break-inside: avoid; page-break-inside: avoid; }' +
    '.month h3 { margin: 0 0 2mm; text-align: center; font-size: 10pt; }' +
    '.book { margin-bottom: 3mm; break-inside: avoid; page-break-inside: avoid; }' +
    '.book:last-child { margin-bottom: 0; }' +
    '.cover { display: block; width: 100%; height: 45mm; object-fit: contain; }' +
    '.unavailable { display: flex; align-items: center; justify-content: center; border: 1px dashed #9ca3af; color: #4b5563; }' +
    '.book-title { margin-top: 2mm; font-weight: bold; overflow-wrap: anywhere; }' +
    '.conflict { color: #9b1c1c; font-size: 9pt; overflow-wrap: anywhere; }' +
    '.empty { color: #4b5563; }' +
    '@media screen { body { max-width: 800px; margin: auto; padding: 20px; } .club-page { margin-bottom: 24px; } }' +
    '</style></head><body><header><h1>' + escapeHtml(planName) + '</h1><p>Schedule: ' +
    escapeHtml(String(result.schedule.startDate || '')) + ' to ' +
    escapeHtml(String(result.schedule.endDate || '')) + '</p></header>' +
    sections.join('') + '</body></html>';
}

async function printPlanSchedule() {
  const result = state.lastAssignment;
  const monthKeys = getAssignmentScheduleMonthKeys(result);
  if (!result || !result.assignments || monthKeys.length === 0) {
    setPlanStatus('Create or load a schedule before printing.', true);
    return;
  }
  const printWindow = window.open('', '_blank');
  if (!printWindow) {
    setPlanStatus('Unable to open the print view. Allow pop-ups for this page and try again.', true);
    return;
  }
  const coverUrls = new Map();
  const revokeCovers = () => coverUrls.forEach((url) => URL.revokeObjectURL(url));
  try {
    printWindow.opener = null;
    printWindow.document.open();
    printWindow.document.write('<!DOCTYPE html><title>Preparing schedule</title><p>Preparing schedule for printing…</p>');
    printWindow.document.close();
    const snapshot = JSON.parse(JSON.stringify(result));
    const clubNames = getAssignmentExportClubNames(snapshot.assignments);
    const planName = state.planName || 'Book Club Schedule';
    const titles = new Set();
    clubNames.forEach((clubName) => {
      monthKeys.forEach((monthKey) => {
        const index = getAssignmentMonthIndex(snapshot.schedule.startDate, parseIsoDate(monthKey + '-01'));
        getCalendarMonthAssignments(snapshot, clubName, index).forEach((item) => {
          if (item.title) titles.add(item.title);
        });
      });
    });
    setPlanStatus('Preparing covers for the print view…', false);
    const covers = new Map();
    let timer;
    const loading = Promise.all(Array.from(titles, async (title) => {
      try {
        covers.set(title, await getPlanCover(title));
      } catch (error) {
        console.warn('Unable to load cover for print:', title, error);
      }
    }));
    await Promise.race([loading, new Promise(resolve => { timer = setTimeout(resolve, 15000); })]);
    clearTimeout(timer);
    if (printWindow.closed) {
      setPlanStatus('The print view was closed before it was ready.', true);
      return;
    }
    covers.forEach((blob, title) => coverUrls.set(title, URL.createObjectURL(blob)));
    printWindow.document.open();
    printWindow.document.write(buildPlanSchedulePrintHtml(snapshot, monthKeys, clubNames, planName, coverUrls));
    printWindow.document.close();
    const images = Array.from(printWindow.document.images);
    const imageLoading = Promise.all(images.map((image) => {
      if (image.complete) return Promise.resolve();
      return new Promise((resolve) => {
        image.addEventListener('load', resolve, { once: true });
        image.addEventListener('error', resolve, { once: true });
      });
    }));
    await Promise.race([imageLoading, new Promise(resolve => { timer = setTimeout(resolve, 5000); })]);
    clearTimeout(timer);
    const failedImages = images.filter(image => !image.naturalWidth);
    failedImages.forEach((image) => {
      const placeholder = printWindow.document.createElement('div');
      placeholder.className = 'cover unavailable';
      placeholder.textContent = 'No cover';
      image.replaceWith(placeholder);
    });
    if (printWindow.closed) {
      revokeCovers();
      setPlanStatus('The print view was closed before it was ready.', true);
      return;
    }
    printWindow.addEventListener('unload', revokeCovers, { once: true });
    printWindow.focus();
    const missingCovers = coverUrls.size < titles.size || failedImages.length > 0;
    setPlanStatus((missingCovers ? 'Some covers were unavailable. ' : '') +
      'Choose Save as PDF in the schedule print dialog.', false);
    printWindow.print();
  } catch (error) {
    revokeCovers();
    console.error('Unable to prepare schedule print view:', error);
    setPlanStatus('Unable to prepare the schedule print view. Please try again.', true);
  }
}

async function importPreferencesCsvFromFile(file) {
  const text = await readTextFile(file);
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('CSV must include a header and at least one data row.');

  const header = rows[0];
  if (String(header[0] || '').toLowerCase() !== 'title') {
    throw new Error('Preferences CSV must start with a Title column.');
  }

  const clubNames = header.slice(1).map(name => String(name || '').trim()).filter(Boolean);
  if (clubNames.length === 0) {
    throw new Error('Preferences CSV must include at least one club column.');
  }

  const duplicateClub = clubNames.find((name, idx) =>
    clubNames.findIndex(n => n.toLowerCase() === name.toLowerCase()) !== idx
  );
  if (duplicateClub) {
    throw new Error('Duplicate club column found: ' + duplicateClub);
  }

  const titles = [];
  const clubs = clubNames.map(name => ({ name, preferences: {} }));
  let maxRankInCsv = 0;
  let hasAnyRank = false;

  rows.slice(1).forEach((row, rowIdx) => {
    const rawTitle = String(row[0] || '').trim();
    if (!rawTitle) return;
    const title = requireBookClubTitle(rawTitle, rowIdx + 2);
    if (titles.some(t => t.toLowerCase() === title.toLowerCase())) {
      throw new Error('Duplicate title in CSV: ' + title);
    }
    titles.push(title);

    clubs.forEach((club, clubIdx) => {
      const raw = String(row[clubIdx + 1] || '').trim();
      if (!raw) return;
      const rank = Number(raw);
      if (!Number.isInteger(rank)) {
        throw new Error('Invalid rank at row ' + (rowIdx + 2) + ' for ' + club.name + '.');
      }
      hasAnyRank = true;
      if (rank > maxRankInCsv) {
        maxRankInCsv = rank;
      }
      club.preferences[title] = rank;
    });
  });

  if (titles.length === 0) {
    throw new Error('Preferences CSV did not include any non-empty titles.');
  }

  const maxAllowedRank = Math.min(MAX_PREFERENCE_QTY, titles.length);
  clubs.forEach((club) => {
    Object.entries(club.preferences).forEach(([title, rank]) => {
      if (!Number.isInteger(rank) || rank < 1 || rank > maxAllowedRank) {
        throw new Error('Out-of-range rank for ' + club.name + ' / ' + title + '. Allowed range is 1-' + maxAllowedRank + '.');
      }
    });

    const seen = new Set();
    titles.forEach((title) => {
      const rank = club.preferences[title];
      if (!Number.isInteger(rank)) return;
      if (seen.has(rank)) {
        throw new Error(club.name + ' has duplicate rank ' + rank + ' in imported CSV.');
      }
      seen.add(rank);
    });
  });

  state.titles = titles;
  state.clubs = clubs;
  state.compactSelectedTitle = '';
  state.compactSelectedClub = '';
  const maxByTitles = Math.min(MAX_PREFERENCE_QTY, titles.length);
  const nextPreferenceQty = hasAnyRank ? maxRankInCsv : titles.length;
  state.preferenceQty = Math.max(1, Math.min(maxByTitles, nextPreferenceQty));
  clampPreferenceQtyToTitleCount();
  clampBooksPerClubToTitleCount();
  resetAssignmentOutputViews('Preferences CSV imported. Rebuild the schedule to apply the new rules.', true);
  renderPreferencesMatrix();
  syncCompactInterrogationControls();
  updateStats();
  saveState();
  setGlobalStatus(
    'Imported preferences CSV (' + titles.length + ' titles, ' + clubs.length +
    ' clubs). Preference qty set to ' + state.preferenceQty + '.',
    false
  );
}

function parseBooleanLike(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'n') return false;
  return true;
}

function parseIsoDateOrThrow(rawDate, rowNumber) {
  const value = String(rawDate || '').trim();
  if (!value) {
    throw new Error('Invalid DateStart at row ' + rowNumber + '.');
  }

  // Accept yyyy-mm-dd directly.
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsedIso = new Date(value + 'T00:00:00');
    if (Number.isNaN(parsedIso.getTime())) {
      throw new Error('Invalid DateStart at row ' + rowNumber + '.');
    }

    const normalizedIso = toIsoDate(parsedIso);
    if (normalizedIso !== value) {
      throw new Error('Invalid DateStart at row ' + rowNumber + '.');
    }

    return normalizedIso;
  }

  // Also accept d/m/yyyy or dd/mm/yyyy and normalize to yyyy-mm-dd.
  const dmyMatch = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);

    if (!Number.isInteger(day) || !Number.isInteger(month) || !Number.isInteger(year)) {
      throw new Error('Invalid DateStart at row ' + rowNumber + '.');
    }
    if (month < 1 || month > 12 || day < 1 || day > 31) {
      throw new Error('Invalid DateStart at row ' + rowNumber + '.');
    }

    const isoCandidate = String(year) + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
    const parsedDmy = new Date(isoCandidate + 'T00:00:00');
    if (Number.isNaN(parsedDmy.getTime())) {
      throw new Error('Invalid DateStart at row ' + rowNumber + '.');
    }

    const normalizedDmy = toIsoDate(parsedDmy);
    if (normalizedDmy !== isoCandidate) {
      throw new Error('Invalid DateStart at row ' + rowNumber + '.');
    }

    return normalizedDmy;
  }

  throw new Error('Invalid DateStart at row ' + rowNumber + '. Expected yyyy-mm-dd or d/m/yyyy.');
}

async function importAssignmentsCsvFromFile(file) {
  const text = await readTextFile(file);
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('CSV must include a header and at least one data row.');

  const header = rows[0].map((value) => String(value || '').trim().toLowerCase());
  const requiredColumns = ['club', 'title', 'rank', 'assigned', 'month', 'datestart'];
  const missingColumns = requiredColumns.filter((column) => !header.includes(column));
  if (missingColumns.length > 0) {
    throw new Error('Assignments CSV missing required columns: ' + missingColumns.join(', ') + '.');
  }

  const clubIndex = header.indexOf('club');
  const titleIndex = header.indexOf('title');
  const rankIndex = header.indexOf('rank');
  const assignedIndex = header.indexOf('assigned');
  const monthIndex = header.indexOf('month');
  const dateStartIndex = header.indexOf('datestart');

  const durationMonths = Math.max(1, Math.min(MAX_MONTHS_PER_BOOK, Number(state.monthsPerBook) || 1));
  const clubsByKey = new Map();
  const titlesByKey = new Map();
  const orderedClubs = [];
  const orderedTitles = [];
  const assignmentsByClub = {};
  const duplicateSlotCounts = new Map();
  let maxRankInCsv = 0;
  let hasAnyRank = false;
  let importedRowCount = 0;

  rows.slice(1).forEach((row, rowIdx) => {
    const rowNumber = rowIdx + 2;
    const assignedValue = row[assignedIndex];
    if (!parseBooleanLike(assignedValue)) {
      return;
    }

    const clubRaw = String(row[clubIndex] || '').trim();
    const titleRaw = String(row[titleIndex] || '').trim();
    if (!clubRaw) {
      throw new Error('Missing Club value at row ' + rowNumber + '.');
    }
    if (!titleRaw) {
      throw new Error('Missing Title value at row ' + rowNumber + '.');
    }

    const clubKey = clubRaw.toLowerCase();
    const titleName = requireBookClubTitle(titleRaw, rowNumber);
    const titleKey = titleName.toLocaleLowerCase();
    const clubName = clubsByKey.get(clubKey) || clubRaw;
    const canonicalTitle = titlesByKey.get(titleKey) || titleName;

    if (!clubsByKey.has(clubKey)) {
      clubsByKey.set(clubKey, clubName);
      orderedClubs.push(clubName);
      assignmentsByClub[clubName] = [];
    }
    if (!titlesByKey.has(titleKey)) {
      titlesByKey.set(titleKey, canonicalTitle);
      orderedTitles.push(canonicalTitle);
    }

    const monthRaw = String(row[monthIndex] || '').trim();
    const monthValue = Number(monthRaw);
    if (!Number.isInteger(monthValue) || monthValue < 1) {
      throw new Error('Invalid Month at row ' + rowNumber + '. Expected integer >= 1.');
    }

    const dateStart = parseIsoDateOrThrow(row[dateStartIndex], rowNumber);
    const weekStart = monthValue;
    const weekEnd = weekStart + durationMonths - 1;
    const dateEnd = endOfMonthIsoDate(addMonthsIsoDate(dateStart, durationMonths - 1));

    let rank = null;
    const rankRaw = String(row[rankIndex] || '').trim();
    if (rankRaw) {
      const parsedRank = Number(rankRaw);
      if (!Number.isInteger(parsedRank) || parsedRank < 1) {
        throw new Error('Invalid Rank at row ' + rowNumber + '. Expected integer >= 1 or blank.');
      }
      rank = parsedRank;
      hasAnyRank = true;
      if (rank > maxRankInCsv) {
        maxRankInCsv = rank;
      }
    }

    const slotKey = clubKey + '||' + String(weekStart);
    duplicateSlotCounts.set(slotKey, (duplicateSlotCounts.get(slotKey) || 0) + 1);

    assignmentsByClub[clubName].push({
      title: canonicalTitle,
      rank,
      weekStart,
      weekEnd,
      dateStart,
      dateEnd
    });
    importedRowCount += 1;
  });

  if (importedRowCount === 0) {
    throw new Error('No assigned rows found. Ensure Assigned is true (or leave it blank).');
  }

  if (orderedClubs.length === 0 || orderedTitles.length === 0) {
    throw new Error('Assignments CSV did not include valid Club/Title values.');
  }

  const maxAllowedRank = Math.min(MAX_PREFERENCE_QTY, orderedTitles.length);
  Object.entries(assignmentsByClub).forEach(([clubName, items]) => {
    items.forEach((item) => {
      if (!Number.isInteger(item.rank)) return;
      if (item.rank < 1 || item.rank > maxAllowedRank) {
        throw new Error('Out-of-range rank for ' + clubName + ' / ' + item.title + '. Allowed range is 1-' + maxAllowedRank + '.');
      }
    });
    items.sort((a, b) => a.weekStart - b.weekStart || a.title.localeCompare(b.title));
  });

  state.clubs = orderedClubs.map((name) => ({ name, preferences: {} }));
  state.titles = orderedTitles;
  state.selectedClub = state.clubs[0] ? state.clubs[0].name : '';
  state.compactSelectedTitle = '';
  state.compactSelectedClub = '';

  const maxByTitles = Math.min(MAX_PREFERENCE_QTY, state.titles.length);
  const nextPreferenceQty = hasAnyRank ? maxRankInCsv : state.titles.length;
  state.preferenceQty = Math.max(1, Math.min(maxByTitles, nextPreferenceQty));
  clampPreferenceQtyToTitleCount();
  clampBooksPerClubToTitleCount();

  const allItems = Object.values(assignmentsByClub).flatMap((items) => items || []);
  const startDate = allItems.reduce((minDate, item) => {
    if (!minDate || item.dateStart < minDate) return item.dateStart;
    return minDate;
  }, '');
  const endDate = allItems.reduce((maxDate, item) => {
    if (!maxDate || item.dateEnd > maxDate) return item.dateEnd;
    return maxDate;
  }, '');
  const maxPeriod = allItems.reduce((maxValue, item) => {
    return Number.isInteger(item.weekEnd) && item.weekEnd > maxValue ? item.weekEnd : maxValue;
  }, 0);

  const maxRankForScore = getEffectivePreferenceQty();
  const metricsByClub = {};
  state.clubs.forEach((club) => {
    const items = assignmentsByClub[club.name] || [];
    metricsByClub[club.name] = calculateClubScore(items, maxRankForScore);
  });

  state.lastAssignment = {
    assignments: assignmentsByClub,
    metricsByClub,
    bookTimeline: buildBookTimeline(assignmentsByClub),
    schedule: {
      startDate: startDate || normalizeAssignmentStartDate(state.assignmentStartMonth || state.assignmentStartDate),
      weeksPerBook: durationMonths,
      monthsPerBook: durationMonths,
      maxWeek: maxPeriod,
      maxPeriod,
      reassignmentWeeks: state.reassignmentMonths,
      reassignmentMonths: state.reassignmentMonths,
      endDate: endDate || startDate || normalizeAssignmentStartDate(state.assignmentStartMonth || state.assignmentStartDate)
    }
  };

  renderPreferencesMatrix();
  updateStats();
  syncCompactInterrogationControls();
  renderPlanScheduleCalendar(state.lastAssignment);
  renderAssignmentCards(state.lastAssignment);
  renderCompactInterrogationView(state.lastAssignment);
  saveState();
  requestNotifyParentFrameHeight(true, 50);

  const duplicateSlots = Array.from(duplicateSlotCounts.values()).filter((count) => count > 1).length;
  const duplicateNote = duplicateSlots > 0
    ? ' Warning: ' + duplicateSlots + ' duplicate club-month slot(s) found.'
    : '';

  setGlobalStatus(
    'Imported assignments CSV (' + importedRowCount + ' rows, ' + state.clubs.length + ' clubs, ' + state.titles.length + ' titles).' + duplicateNote,
    false
  );
  setPreferencesStatus('Rebuilt matrix from imported assignments.', false);
}

function computeDuplicateRanks(club) {
  const rankToTitles = {};

  for (const title of state.titles) {
    const rank = club.preferences[title];
    if (!Number.isInteger(rank)) continue;
    if (!rankToTitles[rank]) rankToTitles[rank] = [];
    rankToTitles[rank].push(title);
  }

  const duplicates = new Set();
  Object.values(rankToTitles).forEach((titles) => {
    if (titles.length > 1) {
      titles.forEach(title => duplicates.add(title));
    }
  });

  return duplicates;
}

function getPreferenceIntentKey(input) {
  return String(input.dataset.club || '') + '||' + String(input.dataset.title || '');
}

function setPreferenceIntent(input, intent) {
  preferenceEditIntent.set(getPreferenceIntentKey(input), intent);
}

function consumePreferenceIntent(input) {
  const key = getPreferenceIntentKey(input);
  const intent = preferenceEditIntent.get(key) || null;
  preferenceEditIntent.delete(key);
  return intent;
}

function handlePreferenceInputKeydown(event) {
  const input = event.currentTarget;
  if (event.key === 'ArrowUp') {
    setPreferenceIntent(input, { source: 'arrow', direction: 'up' });
    return;
  }
  if (event.key === 'ArrowDown') {
    setPreferenceIntent(input, { source: 'arrow', direction: 'down' });
    return;
  }

  setPreferenceIntent(input, { source: 'typing' });
}

function handlePreferenceInputPointerDown(event) {
  const input = event.currentTarget;
  const spinnerZonePx = 20;
  const x = event.offsetX;
  const y = event.offsetY;

  if (x >= input.clientWidth - spinnerZonePx) {
    const direction = y <= input.clientHeight / 2 ? 'up' : 'down';
    setPreferenceIntent(input, { source: 'arrow', direction });
    return;
  }

  setPreferenceIntent(input, { source: 'typing' });
}

function findTitleByRank(club, rank, excludeTitle) {
  for (const title of state.titles) {
    if (title === excludeTitle) continue;
    if (club.preferences[title] === rank) return title;
  }
  return null;
}

function applyArrowPreferenceChange(club, title, direction, maxPreferenceRank) {
  const currentRank = club.preferences[title];

  if (!Number.isInteger(currentRank)) {
    const displacedTitle = findTitleByRank(club, maxPreferenceRank, title);
    club.preferences[title] = maxPreferenceRank;
    if (displacedTitle) {
      delete club.preferences[displacedTitle];
    }
    return;
  }

  const targetRank = direction === 'up'
    ? Math.min(maxPreferenceRank, currentRank + 1)
    : Math.max(1, currentRank - 1);

  if (targetRank === currentRank) return;

  const displacedTitle = findTitleByRank(club, targetRank, title);
  club.preferences[title] = targetRank;
  if (displacedTitle) {
    club.preferences[displacedTitle] = currentRank;
  }
}

function renderPreferencesMatrix() {
  const section = document.getElementById('preferencesSection');
  if (section && !section.open) return;
  const headRow = document.getElementById('preferencesHeadRow');
  const body = document.getElementById('preferencesBody');
  const assignedLookup = getAssignmentLookup();
  const maxPreferenceRank = getEffectivePreferenceQty();

  while (headRow.children.length > 1) {
    headRow.removeChild(headRow.lastChild);
  }

  state.clubs.forEach((club) => {
    const th = document.createElement('th');

    const wrap = document.createElement('div');
    wrap.className = 'matrix-club-head';

    const name = document.createElement('span');
    name.className = 'matrix-club-name';
    name.textContent = club.name;
    name.title = 'Click to rename';
    name.addEventListener('click', () => beginInlineRename(name, 'club', club.name));

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'matrix-delete-btn';
    del.title = 'Delete ' + club.name;
    del.setAttribute('aria-label', 'Delete ' + club.name);
    del.textContent = 'x';
    del.addEventListener('click', () => removeClubByName(club.name));

    wrap.appendChild(name);
    wrap.appendChild(del);
    th.appendChild(wrap);
    headRow.appendChild(th);
  });

  const addClubTh = document.createElement('th');
  addClubTh.className = 'matrix-add-cell';
  const addClubInput = document.createElement('input');
  addClubInput.type = 'text';
  addClubInput.className = 'matrix-inline-input matrix-add-input';
  addClubInput.placeholder = 'Add club...';
  addClubInput.setAttribute('aria-label', 'Add club');
  wireInlineAddInput(addClubInput, 'club');
  addClubTh.appendChild(addClubInput);
  headRow.appendChild(addClubTh);

  body.innerHTML = '';

  if (state.clubs.length === 0) {
    body.innerHTML = '<tr><td colspan="' + (state.clubs.length + 2) + '">No clubs configured.</td></tr>';
    return;
  }

  state.titles.forEach((title) => {
    const tr = body.insertRow();
    const titleCell = tr.insertCell();
    const titleWrap = document.createElement('div');
    titleWrap.className = 'matrix-title-cell';

    const titleText = document.createElement('span');
    titleText.className = 'matrix-title-name';
    titleText.textContent = title;
    titleText.title = getBookClubTitle(title)
      ? 'Title from the BOOKCLUB collection'
      : 'Legacy title retained from a saved plan';

    const titleDelete = document.createElement('button');
    titleDelete.type = 'button';
    titleDelete.className = 'matrix-title-delete';
    titleDelete.title = 'Delete title ' + title;
    titleDelete.setAttribute('aria-label', 'Delete title ' + title);
    titleDelete.textContent = 'x';
    titleDelete.addEventListener('click', () => removeTitleByName(title));

    titleWrap.appendChild(titleText);
    titleWrap.appendChild(titleDelete);
    titleCell.appendChild(titleWrap);

    state.clubs.forEach((club) => {
      const rankCell = tr.insertCell();

      const wrap = document.createElement('div');
      wrap.className = 'preference-cell';

      const input = document.createElement('input');
      input.type = 'number';
      input.className = 'preference-input';
      input.min = '1';
      input.max = String(maxPreferenceRank);
      input.dataset.title = title;
      input.dataset.club = club.name;

      const current = club.preferences[title];
      input.value = Number.isInteger(current) ? String(current) : '';

      input.addEventListener('change', handleMatrixCellChange);
      input.addEventListener('keydown', handlePreferenceInputKeydown);
      input.addEventListener('pointerdown', handlePreferenceInputPointerDown);

      const key = club.name + '||' + title;
      if (assignedLookup.has(key)) {
        wrap.classList.add('assigned');
        const tick = document.createElement('span');
        tick.className = 'assignment-tick';
        tick.textContent = '✓';
        tick.title = 'Assigned';
        wrap.appendChild(tick);
      }

      wrap.appendChild(input);
      rankCell.appendChild(wrap);
    });

    const addColumnSpacer = tr.insertCell();
    addColumnSpacer.className = 'matrix-add-cell';
    addColumnSpacer.innerHTML = '&nbsp;';
  });

  const addTitleRow = body.insertRow();
  const addTitleCell = addTitleRow.insertCell();
  addTitleCell.className = 'matrix-add-cell';
  const existingTitles = new Set(state.titles.map(item => item.toLocaleLowerCase()));
  const availableBookClubTitles = state.bookClubTitles.filter(item =>
    !existingTitles.has(item.title.toLocaleLowerCase())
  );
  const addTitleSelect = document.createElement('select');
  addTitleSelect.className = 'matrix-inline-input matrix-add-input';
  addTitleSelect.setAttribute('aria-label', 'Choose a title from the BOOKCLUB collection');
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = !state.bookClubTitlesLoaded
    ? 'BOOKCLUB titles unavailable'
    : state.bookClubTitles.length === 0
      ? 'No BOOKCLUB titles found'
      : availableBookClubTitles.length === 0
        ? 'All BOOKCLUB titles added'
        : 'Select a BOOKCLUB title...';
  addTitleSelect.appendChild(placeholder);
  availableBookClubTitles.forEach((item) => {
    const option = document.createElement('option');
    option.value = item.title;
    option.textContent = item.title;
    addTitleSelect.appendChild(option);
  });
  addTitleCell.appendChild(addTitleSelect);
  const addTitleButton = document.createElement('button');
  addTitleButton.type = 'button';
  addTitleButton.className = 'action-btn secondary';
  addTitleButton.textContent = 'Add title';
  addTitleButton.disabled = !state.bookClubTitlesLoaded || availableBookClubTitles.length === 0;
  addTitleButton.addEventListener('click', () => {
    addTitle(addTitleSelect.value);
  });
  addTitleCell.appendChild(addTitleButton);

  for (let i = 0; i < state.clubs.length + 1; i += 1) {
    const spacer = addTitleRow.insertCell();
    spacer.className = 'matrix-add-cell';
    spacer.innerHTML = '&nbsp;';
  }

  updateMatrixValidation();
}

function handleMatrixCellChange(event) {
  const input = event.currentTarget;
  const title = input.dataset.title;
  const clubName = input.dataset.club;
  const club = getClubByName(clubName);
  if (!club) return;

  const maxPreferenceRank = getEffectivePreferenceQty();
  const intent = consumePreferenceIntent(input);

  if (intent && intent.source === 'arrow') {
    applyArrowPreferenceChange(club, title, intent.direction, maxPreferenceRank);

    if (state.lastAssignment) {
      resetAssignmentOutputViews('Preferences changed. Rebuild the schedule to refresh results.', true);
    }

    saveState();
    updateStats();
    renderPreferencesMatrix();
    return;
  }

  const raw = String(input.value || '').trim();
  if (raw === '') {
    delete club.preferences[title];
  } else {
    const num = Number(raw);
    if (Number.isInteger(num) && num >= 1 && num <= maxPreferenceRank) {
      club.preferences[title] = num;
    } else {
      delete club.preferences[title];
      input.value = '';
    }
  }

  if (state.lastAssignment) {
    resetAssignmentOutputViews('Preferences changed. Rebuild the schedule to refresh results.', true);
  }

  saveState();
  updateStats();
  renderPreferencesMatrix();
}

function updateMatrixValidation() {
  const inputs = [...document.querySelectorAll('.preference-input')];
  const assignedLookup = getAssignmentLookup();
  const maxPreferenceRank = getEffectivePreferenceQty();
  inputs.forEach(input => input.classList.remove('invalid'));

  const issues = [];

  state.clubs.forEach((club) => {
    const duplicates = computeDuplicateRanks(club);
    const invalidTitles = new Set([...duplicates]);

    state.titles.forEach((title) => {
      const rank = club.preferences[title];
      if (rank == null) return;
      if (!Number.isInteger(rank) || rank < 1 || rank > maxPreferenceRank) {
        invalidTitles.add(title);
      }
    });

    if (duplicates.size > 0) {
      issues.push(club.name + ' has duplicate ranks');
    }

    inputs.forEach((input) => {
      if (input.dataset.club === club.name && invalidTitles.has(input.dataset.title)) {
        input.classList.add('invalid');
      }

      if (input.dataset.club === club.name) {
        const wrapper = input.closest('.preference-cell');
        if (!wrapper) return;

        const rank = club.preferences[input.dataset.title];
        const color = getRankHeatColor(rank, maxPreferenceRank);
        wrapper.style.backgroundColor = color || 'transparent';
        const textColor = getReadableTextColor(color || 'transparent');
        wrapper.style.color = textColor;
        input.style.color = textColor;
        input.style.fontWeight = '700';

        const key = club.name + '||' + input.dataset.title;
        const assigned = assignedLookup.has(key);
        wrapper.classList.toggle('assigned', assigned);
        wrapper.title = assigned
          ? 'Priority ' + (Number.isInteger(rank) ? rank : 'unranked') + ' · Assigned'
          : Number.isInteger(rank)
            ? 'Priority ' + rank
            : 'Unranked';
      }
    });
  });

  if (issues.length > 0) {
    setPreferencesStatus(issues.join('; '), true);
  } else {
    setPreferencesStatus('All preferences valid. Editing saved.', false);
  }
}

function validateClubPreferences(club) {
  const maxPreferenceRank = getEffectivePreferenceQty();
  const seen = new Set();
  for (const title of state.titles) {
    const rank = club.preferences[title];
    if (rank == null) continue;
    if (!Number.isInteger(rank) || rank < 1 || rank > maxPreferenceRank) {
      return { ok: false, message: club.name + ' has an invalid rank for "' + title + '".' };
    }
    if (seen.has(rank)) {
      return { ok: false, message: club.name + ' has duplicate rank ' + rank + '. Each rank must be unique per club.' };
    }
    seen.add(rank);
  }
  return { ok: true, message: '' };
}

function validateAllClubs() {
  for (const club of state.clubs) {
    const valid = validateClubPreferences(club);
    if (!valid.ok) return valid;
  }
  return { ok: true, message: '' };
}

function preferenceRank(club, title) {
  const rank = club.preferences[title];
  return Number.isInteger(rank) ? rank : 99;
}

function isPreferredRank(rank, maxPreferenceRank) {
  return Number.isInteger(rank) && rank >= 1 && rank <= maxPreferenceRank;
}

function getPreferredTitlesForClub(club, maxPreferenceRank) {
  return state.titles
    .map((title) => ({ title, rank: preferenceRank(club, title) }))
    .filter((entry) => isPreferredRank(entry.rank, maxPreferenceRank))
    .sort((a, b) => a.rank - b.rank || a.title.localeCompare(b.title));
}

function buildOpenTitleDemandMap(assignmentsByClub, maxPreferenceRank, targetPerClub) {
  const demandByTitle = {};

  state.clubs.forEach((club) => {
    const items = assignmentsByClub[club.name] || [];
    if (items.length >= targetPerClub) return;

    const assignedTitleSet = new Set(items.map((item) => item.title));
    const openPreferred = getPreferredTitlesForClub(club, maxPreferenceRank)
      .filter((entry) => !assignedTitleSet.has(entry.title));

    openPreferred.forEach((entry) => {
      const existing = demandByTitle[entry.title];
      if (!existing) {
        demandByTitle[entry.title] = { bestRank: entry.rank, demandCount: 1 };
        return;
      }

      existing.bestRank = Math.min(existing.bestRank, entry.rank);
      existing.demandCount += 1;
    });
  });

  return demandByTitle;
}

function canPlaceTitleInWindow(assignmentsByClub, title, weekStart, weekEnd, reassignmentWeeks, skipItem) {
  for (const items of Object.values(assignmentsByClub)) {
    for (const item of (items || [])) {
      if (!item || item === skipItem) continue;
      if (item.title !== title) continue;
      if (!Number.isInteger(item.weekStart) || !Number.isInteger(item.weekEnd)) continue;

      const overlapsCooldown = weekStart <= (item.weekEnd + reassignmentWeeks)
        && item.weekStart <= (weekEnd + reassignmentWeeks);
      if (overlapsCooldown) return false;
    }
  }
  return true;
}

function canPlaceTitleAgainstOtherClubs(assignmentsByClub, clubName, title, weekStart, weekEnd, reassignmentWeeks) {
  for (const [otherClubName, items] of Object.entries(assignmentsByClub)) {
    if (otherClubName === clubName) continue;

    for (const item of (items || [])) {
      if (!item || item.title !== title) continue;
      if (!Number.isInteger(item.weekStart) || !Number.isInteger(item.weekEnd)) continue;

      const overlapsCooldown = weekStart <= (item.weekEnd + reassignmentWeeks)
        && item.weekStart <= (weekEnd + reassignmentWeeks);
      if (overlapsCooldown) return false;
    }
  }

  return true;
}

function getDesiredTitlesForClub(club, maxPreferenceRank, targetPerClub) {
  return getPreferredTitlesForClub(club, maxPreferenceRank).slice(0, Math.max(0, targetPerClub));
}

function getClubRankMap(club, maxPreferenceRank) {
  const rankByTitle = {};
  state.titles.forEach((title) => {
    const rank = preferenceRank(club, title);
    if (isPreferredRank(rank, maxPreferenceRank)) {
      rankByTitle[title] = rank;
    }
  });
  return rankByTitle;
}

function canPlaceTitleAgainstOtherClubsWithScenario(
  assignmentsByClub,
  scenarioClubName,
  scenarioItems,
  targetClubName,
  title,
  weekStart,
  weekEnd,
  reassignmentWeeks
) {
  for (const [otherClubName, sourceItems] of Object.entries(assignmentsByClub)) {
    if (otherClubName === targetClubName) continue;
    const items = otherClubName === scenarioClubName ? scenarioItems : (sourceItems || []);

    for (const item of items) {
      if (!item || item.title !== title) continue;
      if (!Number.isInteger(item.weekStart) || !Number.isInteger(item.weekEnd)) continue;

      const overlapsCooldown = weekStart <= (item.weekEnd + reassignmentWeeks)
        && item.weekStart <= (weekEnd + reassignmentWeeks);
      if (overlapsCooldown) return false;
    }
  }

  return true;
}

function countDownstreamBlockedDemand(
  assignmentsByClub,
  scenarioClubName,
  scenarioItems,
  arrangedTitles,
  reassignmentWeeks,
  maxPreferenceRank
) {
  const blocked = { count: 0, weighted: 0 };

  const desiredByClub = {};
  state.clubs.forEach((club) => {
    desiredByClub[club.name] = getClubRankMap(club, maxPreferenceRank);
  });

  const arrangedTitleSetByClub = {};
  Object.entries(assignmentsByClub).forEach(([clubName, items]) => {
    if (clubName === scenarioClubName) {
      arrangedTitleSetByClub[clubName] = new Set(arrangedTitles);
      return;
    }
    arrangedTitleSetByClub[clubName] = new Set((items || []).map((item) => item.title));
  });

  scenarioItems.forEach((slot, idx) => {
    const title = arrangedTitles[idx];
    if (!title) return;
    if (!Number.isInteger(slot.weekEnd)) return;

    const minNextWeek = slot.weekEnd + reassignmentWeeks + 1;

    state.clubs.forEach((otherClub) => {
      if (otherClub.name === scenarioClubName) return;
      const otherDesired = desiredByClub[otherClub.name] || {};
      const otherRank = otherDesired[title];
      if (!Number.isInteger(otherRank)) return;

      // If the other club already has this title assigned, this slot timing does not block new coverage.
      if (arrangedTitleSetByClub[otherClub.name] && arrangedTitleSetByClub[otherClub.name].has(title)) {
        return;
      }

      const otherItems = assignmentsByClub[otherClub.name] || [];
      let hasFutureSlot = false;
      for (const otherSlot of otherItems) {
        if (!otherSlot || !Number.isInteger(otherSlot.weekStart) || !Number.isInteger(otherSlot.weekEnd)) continue;
        if (otherSlot.weekStart < minNextWeek) continue;

        if (canPlaceTitleAgainstOtherClubsWithScenario(
          assignmentsByClub,
          scenarioClubName,
          scenarioItems,
          otherClub.name,
          title,
          otherSlot.weekStart,
          otherSlot.weekEnd,
          reassignmentWeeks
        )) {
          hasFutureSlot = true;
          break;
        }
      }

      if (!hasFutureSlot) {
        blocked.count += 1;
        blocked.weighted += (maxPreferenceRank + 1 - otherRank);
      }
    });
  });

  return blocked;
}

function computeClubArrangementScore(
  assignmentsByClub,
  club,
  scenarioItems,
  arrangedTitles,
  desiredRankByTitle,
  maxPreferenceRank,
  reassignmentWeeks
) {
  let desiredHits = 0;
  let preferredHits = 0;
  let rankPoints = 0;

  arrangedTitles.forEach((title) => {
    const desiredRank = desiredRankByTitle[title];
    if (Number.isInteger(desiredRank)) {
      desiredHits += 1;
      rankPoints += (500 - desiredRank);
      preferredHits += 1;
      return;
    }

    const rank = preferenceRank(club, title);
    if (isPreferredRank(rank, maxPreferenceRank)) {
      preferredHits += 1;
      rankPoints += (200 - rank);
    }
  });

  const downstreamBlocked = countDownstreamBlockedDemand(
    assignmentsByClub,
    club.name,
    scenarioItems,
    arrangedTitles,
    reassignmentWeeks,
    maxPreferenceRank
  );

  return {
    desiredHits,
    preferredHits,
    rankPoints,
    blockedCount: downstreamBlocked.count,
    blockedWeight: downstreamBlocked.weighted
  };
}

function isBetterClubArrangement(candidateScore, bestScore) {
  if (!bestScore) return true;
  if (candidateScore.desiredHits !== bestScore.desiredHits) {
    return candidateScore.desiredHits > bestScore.desiredHits;
  }
  if (candidateScore.preferredHits !== bestScore.preferredHits) {
    return candidateScore.preferredHits > bestScore.preferredHits;
  }
  if (candidateScore.blockedWeight !== bestScore.blockedWeight) {
    return candidateScore.blockedWeight < bestScore.blockedWeight;
  }
  if (candidateScore.blockedCount !== bestScore.blockedCount) {
    return candidateScore.blockedCount < bestScore.blockedCount;
  }
  return candidateScore.rankPoints > bestScore.rankPoints;
}

function optimizeClubSlotArrangement(assignmentsByClub, club, maxPreferenceRank, reassignmentWeeks, targetPerClub) {
  const items = assignmentsByClub[club.name] || [];
  if (items.length <= 1) {
    return { changedSlots: 0, preferredGain: 0, blockedDemandRelief: 0 };
  }

  const desired = getDesiredTitlesForClub(club, maxPreferenceRank, targetPerClub);
  if (desired.length === 0) {
    return { changedSlots: 0, preferredGain: 0, blockedDemandRelief: 0 };
  }

  const desiredRankByTitle = {};
  desired.forEach((entry) => {
    desiredRankByTitle[entry.title] = entry.rank;
  });

  const slotCount = items.length;
  const currentTitles = items.map((item) => item.title);
  const candidateTitles = [...new Set([
    ...currentTitles,
    ...desired.map((entry) => entry.title)
  ])];

  // Guardrails: keep search bounded for large scenarios.
  if (slotCount > 10 || candidateTitles.length > 14) {
    return { changedSlots: 0, preferredGain: 0, blockedDemandRelief: 0, skippedBoundedSearch: true };
  }

  const slots = items.map((item, idx) => ({
    idx,
    weekStart: item.weekStart,
    weekEnd: item.weekEnd
  }));

  const optionsBySlot = slots.map((slot) => candidateTitles.filter((title) => canPlaceTitleAgainstOtherClubs(
    assignmentsByClub,
    club.name,
    title,
    slot.weekStart,
    slot.weekEnd,
    reassignmentWeeks
  )));

  if (optionsBySlot.some((options) => options.length === 0)) {
    return { changedSlots: 0, preferredGain: 0, blockedDemandRelief: 0, skippedBoundedSearch: false };
  }

  const slotOrder = slots
    .map((slot, pos) => ({ pos, count: optionsBySlot[pos].length }))
    .sort((a, b) => a.count - b.count || a.pos - b.pos)
    .map((entry) => entry.pos);

  const currentScore = computeClubArrangementScore(
    assignmentsByClub,
    club,
    items,
    currentTitles,
    desiredRankByTitle,
    maxPreferenceRank,
    reassignmentWeeks
  );
  let bestTitles = currentTitles.slice();
  let bestScore = currentScore;

  const usedTitles = new Set();
  const workingTitles = new Array(slotCount).fill(null);

  function search(depth) {
    if (depth >= slotOrder.length) {
      const arrangedTitles = workingTitles.slice();
      const scenarioItems = slots.map((slot, idx) => ({
        ...slot,
        title: arrangedTitles[idx]
      }));
      const score = computeClubArrangementScore(
        assignmentsByClub,
        club,
        scenarioItems,
        arrangedTitles,
        desiredRankByTitle,
        maxPreferenceRank,
        reassignmentWeeks
      );
      if (isBetterClubArrangement(score, bestScore)) {
        bestScore = score;
        bestTitles = arrangedTitles;
      }
      return;
    }

    const slotPos = slotOrder[depth];
    const options = optionsBySlot[slotPos];
    for (const title of options) {
      if (usedTitles.has(title)) continue;
      usedTitles.add(title);
      workingTitles[slotPos] = title;
      search(depth + 1);
      workingTitles[slotPos] = null;
      usedTitles.delete(title);
    }
  }

  search(0);

  if (!isBetterClubArrangement(bestScore, currentScore)) {
    return { changedSlots: 0, preferredGain: 0, blockedDemandRelief: 0, skippedBoundedSearch: false };
  }

  let changedSlots = 0;
  for (let i = 0; i < items.length; i += 1) {
    const newTitle = bestTitles[i];
    if (items[i].title !== newTitle) {
      changedSlots += 1;
    }
    items[i].title = newTitle;
    items[i].rank = preferenceRank(club, newTitle);
  }

  const preferredGain = Math.max(0, bestScore.desiredHits - currentScore.desiredHits);
  const blockedDemandRelief = Math.max(0, currentScore.blockedWeight - bestScore.blockedWeight);
  return { changedSlots, preferredGain, blockedDemandRelief, skippedBoundedSearch: false };
}

function countDesiredHitsForClub(club, items, maxPreferenceRank, targetPerClub) {
  const desired = getDesiredTitlesForClub(club, maxPreferenceRank, targetPerClub);
  const desiredSet = new Set(desired.map((entry) => entry.title));
  return (items || []).reduce((sum, item) => sum + (desiredSet.has(item.title) ? 1 : 0), 0);
}

function findBestReplacementSlotForTitle(assignmentsByClub, club, title, reassignmentWeeks, maxPreferenceRank) {
  const items = assignmentsByClub[club.name] || [];
  const assignedSet = new Set(items.map((item) => item.title));
  if (assignedSet.has(title)) return null;

  let bestIdx = -1;
  let bestRank = -1;

  for (let i = 0; i < items.length; i += 1) {
    const slot = items[i];
    if (!slot || !Number.isInteger(slot.weekStart) || !Number.isInteger(slot.weekEnd)) continue;
    if (!canPlaceTitleInWindow(assignmentsByClub, title, slot.weekStart, slot.weekEnd, reassignmentWeeks, slot)) {
      continue;
    }

    const replacedRank = preferenceRank(club, slot.title);
    if (replacedRank > bestRank) {
      bestRank = replacedRank;
      bestIdx = i;
    }
  }

  if (bestIdx < 0) return null;
  return { index: bestIdx, replacedRank: bestRank };
}

function buildMissingDesiredRequests(assignmentsByClub, maxPreferenceRank, targetPerClub) {
  const requests = [];

  state.clubs.forEach((club) => {
    const desired = getDesiredTitlesForClub(club, maxPreferenceRank, targetPerClub);
    const assignedSet = new Set((assignmentsByClub[club.name] || []).map((item) => item.title));

    desired.forEach((entry) => {
      if (!assignedSet.has(entry.title)) {
        requests.push({ clubName: club.name, title: entry.title, rank: entry.rank });
      }
    });
  });

  return requests.sort((a, b) => a.rank - b.rank || a.clubName.localeCompare(b.clubName) || a.title.localeCompare(b.title));
}

function tryRepairSingleMissingDesired(assignmentsByClub, request, maxPreferenceRank, reassignmentWeeks, targetPerClub) {
  const consumerClub = state.clubs.find((club) => club.name === request.clubName);
  if (!consumerClub) return { changedSlots: 0, preferredGain: 0, repaired: false };

  const consumerItems = assignmentsByClub[consumerClub.name] || [];
  const beforeConsumerHits = countDesiredHitsForClub(consumerClub, consumerItems, maxPreferenceRank, targetPerClub);

  const directSlot = findBestReplacementSlotForTitle(
    assignmentsByClub,
    consumerClub,
    request.title,
    reassignmentWeeks,
    maxPreferenceRank
  );

  if (directSlot) {
    const slot = consumerItems[directSlot.index];
    slot.title = request.title;
    slot.rank = preferenceRank(consumerClub, request.title);
    const afterConsumerHits = countDesiredHitsForClub(consumerClub, consumerItems, maxPreferenceRank, targetPerClub);
    return {
      changedSlots: 1,
      preferredGain: Math.max(0, afterConsumerHits - beforeConsumerHits),
      repaired: true
    };
  }

  const holderCandidates = [];
  state.clubs.forEach((club) => {
    if (club.name === consumerClub.name) return;
    const items = assignmentsByClub[club.name] || [];
    items.forEach((item, idx) => {
      if (item && item.title === request.title) {
        holderCandidates.push({ club, index: idx });
      }
    });
  });

  for (const holderCandidate of holderCandidates) {
    const holderClub = holderCandidate.club;
    const holderItems = assignmentsByClub[holderClub.name] || [];
    const holderIdx = holderCandidate.index;
    const holderSlot = holderItems[holderIdx];
    if (!holderSlot) continue;

    const beforeHolderHits = countDesiredHitsForClub(holderClub, holderItems, maxPreferenceRank, targetPerClub);

    for (let altIdx = 0; altIdx < holderItems.length; altIdx += 1) {
      if (altIdx === holderIdx) continue;
      const altSlot = holderItems[altIdx];
      if (!altSlot) continue;

      const altTitle = altSlot.title;
      const canMoveRequestedToAlt = canPlaceTitleAgainstOtherClubs(
        assignmentsByClub,
        holderClub.name,
        request.title,
        altSlot.weekStart,
        altSlot.weekEnd,
        reassignmentWeeks
      );
      const canMoveAltToRequested = canPlaceTitleAgainstOtherClubs(
        assignmentsByClub,
        holderClub.name,
        altTitle,
        holderSlot.weekStart,
        holderSlot.weekEnd,
        reassignmentWeeks
      );

      if (!canMoveRequestedToAlt || !canMoveAltToRequested) {
        continue;
      }

      // Tentative holder swap.
      holderSlot.title = altTitle;
      holderSlot.rank = preferenceRank(holderClub, altTitle);
      altSlot.title = request.title;
      altSlot.rank = preferenceRank(holderClub, request.title);

      const afterHolderHits = countDesiredHitsForClub(holderClub, holderItems, maxPreferenceRank, targetPerClub);
      if (afterHolderHits < beforeHolderHits) {
        // Revert and skip if donor coverage gets worse.
        altSlot.title = altTitle;
        altSlot.rank = preferenceRank(holderClub, altTitle);
        holderSlot.title = request.title;
        holderSlot.rank = preferenceRank(holderClub, request.title);
        continue;
      }

      const nowFeasible = findBestReplacementSlotForTitle(
        assignmentsByClub,
        consumerClub,
        request.title,
        reassignmentWeeks,
        maxPreferenceRank
      );

      if (!nowFeasible) {
        // Revert if consumer still cannot place this title.
        altSlot.title = altTitle;
        altSlot.rank = preferenceRank(holderClub, altTitle);
        holderSlot.title = request.title;
        holderSlot.rank = preferenceRank(holderClub, request.title);
        continue;
      }

      const consumerSlot = consumerItems[nowFeasible.index];
      consumerSlot.title = request.title;
      consumerSlot.rank = preferenceRank(consumerClub, request.title);

      const afterConsumerHits = countDesiredHitsForClub(consumerClub, consumerItems, maxPreferenceRank, targetPerClub);
      const preferredGain = Math.max(0, afterConsumerHits - beforeConsumerHits)
        + Math.max(0, afterHolderHits - beforeHolderHits);

      return {
        changedSlots: 3,
        preferredGain,
        repaired: true
      };
    }
  }

  return { changedSlots: 0, preferredGain: 0, repaired: false };
}

function repairMissingDesiredTitles(assignmentsByClub, maxPreferenceRank, reassignmentWeeks, targetPerClub) {
  let changedSlots = 0;
  let preferredGain = 0;
  const maxRounds = Math.max(1, state.clubs.length * Math.max(1, targetPerClub));

  for (let round = 0; round < maxRounds; round += 1) {
    const requests = buildMissingDesiredRequests(assignmentsByClub, maxPreferenceRank, targetPerClub);
    if (requests.length === 0) break;

    let repairedOne = false;
    for (const request of requests) {
      const result = tryRepairSingleMissingDesired(
        assignmentsByClub,
        request,
        maxPreferenceRank,
        reassignmentWeeks,
        targetPerClub
      );

      if (result.repaired) {
        changedSlots += result.changedSlots;
        preferredGain += result.preferredGain;
        repairedOne = true;
        break;
      }
    }

    if (!repairedOne) break;
  }

  return { changedSlots, preferredGain };
}

function recomputeUsageCountFromAssignments(assignmentsByClub, usageCount) {
  Object.keys(usageCount).forEach((title) => {
    usageCount[title] = 0;
  });

  Object.values(assignmentsByClub).forEach((items) => {
    (items || []).forEach((item) => {
      if (!item || !item.title) return;
      usageCount[item.title] = (usageCount[item.title] || 0) + 1;
    });
  });
}

function improveAssignmentsWithPreferredSwaps(assignmentsByClub, maxPreferenceRank, reassignmentWeeks, usageCount, targetPerClub) {
  let changedSlots = 0;
  let preferredGain = 0;
  let boundedSearchSkips = 0;
  let blockedDemandRelief = 0;
  const maxPasses = Math.max(1, state.clubs.length * 2);

  for (let pass = 0; pass < maxPasses; pass += 1) {
    let changedThisPass = 0;

    state.clubs.forEach((club) => {
      const result = optimizeClubSlotArrangement(
        assignmentsByClub,
        club,
        maxPreferenceRank,
        reassignmentWeeks,
        targetPerClub
      );
      changedSlots += result.changedSlots;
      preferredGain += result.preferredGain;
      blockedDemandRelief += Math.max(0, result.blockedDemandRelief || 0);
      changedThisPass += result.changedSlots;
      if (result.skippedBoundedSearch) {
        boundedSearchSkips += 1;
      }
    });

    if (changedThisPass === 0) {
      break;
    }
  }

  const repaired = repairMissingDesiredTitles(
    assignmentsByClub,
    maxPreferenceRank,
    reassignmentWeeks,
    targetPerClub
  );
  changedSlots += repaired.changedSlots;
  preferredGain += repaired.preferredGain;

  recomputeUsageCountFromAssignments(assignmentsByClub, usageCount);
  return { swaps: changedSlots, preferredGain, boundedSearchSkips, blockedDemandRelief };
}

function buildAssignmentDiagnostics(assignmentsByClub, maxPreferenceRank, targetPerClub) {
  const byClub = {};
  let totalPreferredRequested = 0;
  let totalPreferredAssigned = 0;
  let totalTopThreeAssigned = 0;
  let totalFallbackAssigned = 0;

  state.clubs.forEach((club) => {
    const items = assignmentsByClub[club.name] || [];
    const preferred = getPreferredTitlesForClub(club, maxPreferenceRank);
    const preferredSet = new Set(preferred.map((entry) => entry.title));
    const topThreeSet = new Set(preferred.slice(0, 3).map((entry) => entry.title));

    const preferredRequested = Math.min(preferred.length, targetPerClub);
    const preferredAssigned = items.filter((item) => preferredSet.has(item.title)).length;
    const topThreeAssigned = items.filter((item) => topThreeSet.has(item.title)).length;
    const fallbackAssigned = Math.max(0, items.length - preferredAssigned);

    byClub[club.name] = {
      preferredRequested,
      preferredAssigned,
      topThreeAssigned,
      fallbackAssigned
    };

    totalPreferredRequested += preferredRequested;
    totalPreferredAssigned += preferredAssigned;
    totalTopThreeAssigned += topThreeAssigned;
    totalFallbackAssigned += fallbackAssigned;
  });

  return {
    byClub,
    totalPreferredRequested,
    totalPreferredAssigned,
    totalTopThreeAssigned,
    totalFallbackAssigned
  };
}

function averageAssignedRank(items) {
  const ranked = items.filter(i => Number.isInteger(i.rank) && i.rank <= 98);
  if (ranked.length === 0) return null;
  const sum = ranked.reduce((acc, item) => acc + item.rank, 0);
  return sum / ranked.length;
}

function addDaysIsoDate(startIsoDate, daysToAdd) {
  const base = new Date(startIsoDate + 'T00:00:00');
  if (Number.isNaN(base.getTime())) return getTodayIsoDate();
  base.setDate(base.getDate() + daysToAdd);
  const month = String(base.getMonth() + 1).padStart(2, '0');
  const day = String(base.getDate()).padStart(2, '0');
  return String(base.getFullYear()) + '-' + month + '-' + day;
}

function addMonthsIsoDate(startIsoDate, monthsToAdd) {
  const base = new Date(startIsoDate + 'T00:00:00');
  if (Number.isNaN(base.getTime())) return getTodayYearMonth() + '-01';

  const target = new Date(base.getFullYear(), base.getMonth() + monthsToAdd, 1);
  const month = String(target.getMonth() + 1).padStart(2, '0');
  const day = String(target.getDate()).padStart(2, '0');
  return String(target.getFullYear()) + '-' + month + '-' + day;
}

function endOfMonthIsoDate(startIsoDate) {
  const base = new Date(startIsoDate + 'T00:00:00');
  if (Number.isNaN(base.getTime())) return getTodayIsoDate();
  const end = new Date(base.getFullYear(), base.getMonth() + 1, 0);
  const month = String(end.getMonth() + 1).padStart(2, '0');
  const day = String(end.getDate()).padStart(2, '0');
  return String(end.getFullYear()) + '-' + month + '-' + day;
}

function calculateClubScore(items, maxRank) {
  if (!items || items.length === 0 || maxRank < 1) {
    return { points: 0, fairnessScore: 0 };
  }

  let points = 0;
  items.forEach((item) => {
    if (!item || !Number.isInteger(item.rank)) return;
    if (item.rank < 1 || item.rank > maxRank) return;
    points += (maxRank - item.rank + 1);
  });

  let maxPoints = 0;
  for (let i = 0; i < items.length; i += 1) {
    maxPoints += Math.max(0, maxRank - i);
  }

  const fairnessScore = maxPoints > 0
    ? Math.min(100, Math.round((points / maxPoints) * 100))
    : 0;
  return { points, fairnessScore };
}

function migrateLastAssignmentShape(lastAssignment) {
  if (!lastAssignment || !lastAssignment.assignments) return null;

  const migrated = lastAssignment;
  const allItems = Object.values(migrated.assignments).flatMap(items => items || []);
  const needsSchedule = allItems.some(item => !item || !Number.isInteger(item.weekStart) || !Number.isInteger(item.weekEnd));

  if (needsSchedule) {
    migrated.schedule = applyScheduleToAssignments(migrated.assignments, state.monthsPerBook, state.assignmentStartDate);
  }

  if (!migrated.schedule) {
    migrated.schedule = applyScheduleToAssignments(migrated.assignments, state.monthsPerBook, state.assignmentStartDate);
  }

  migrated.bookTimeline = buildBookTimeline(migrated.assignments);

  if (!migrated.metricsByClub) {
    migrated.metricsByClub = {};
    const maxRank = getEffectivePreferenceQty();
    state.clubs.forEach((club) => {
      const items = migrated.assignments[club.name] || [];
      migrated.metricsByClub[club.name] = calculateClubScore(items, maxRank);
    });
  }

  return migrated;
}

function applyScheduleToAssignments(assignmentsByClub, monthsPerBook, startDateIso) {
  const normalizedMonths = Math.max(1, Math.min(MAX_MONTHS_PER_BOOK, Number(monthsPerBook) || 1));
  const normalizedStart = normalizeAssignmentStartDate(startDateIso);
  let maxPeriod = 0;

  Object.values(assignmentsByClub).forEach((items) => {
    items.forEach((item, idx) => {
      const weekStart = (idx * normalizedMonths) + 1;
      const weekEnd = weekStart + normalizedMonths - 1;
      item.weekStart = weekStart;
      item.weekEnd = weekEnd;
      item.dateStart = addMonthsIsoDate(normalizedStart, weekStart - 1);
      item.dateEnd = endOfMonthIsoDate(addMonthsIsoDate(normalizedStart, weekEnd - 1));
      if (weekEnd > maxPeriod) {
        maxPeriod = weekEnd;
      }
    });
  });

  const endDate = maxPeriod > 0
    ? endOfMonthIsoDate(addMonthsIsoDate(normalizedStart, maxPeriod - 1))
    : normalizedStart;

  return {
    startDate: normalizedStart,
    weeksPerBook: normalizedMonths,
    monthsPerBook: normalizedMonths,
    maxWeek: maxPeriod,
    maxPeriod,
    reassignmentWeeks: state.reassignmentMonths,
    reassignmentMonths: state.reassignmentMonths,
    endDate
  };
}

function buildBookTimeline(assignmentsByClub) {
  const timeline = {};

  Object.entries(assignmentsByClub).forEach(([clubName, items]) => {
    (items || []).forEach((item) => {
      if (!item || !item.title) return;
      if (!timeline[item.title]) timeline[item.title] = [];
      timeline[item.title].push({
        clubName,
        rank: item.rank,
        weekStart: item.weekStart,
        weekEnd: item.weekEnd,
        dateStart: item.dateStart,
        dateEnd: item.dateEnd
      });
    });
  });

  Object.values(timeline).forEach((entries) => {
    entries.sort((a, b) => a.weekStart - b.weekStart || a.clubName.localeCompare(b.clubName));
  });

  return timeline;
}

function findTitleOverlapIssues(assignmentsByClub) {
  const reassignmentWeeks = Math.max(0, Math.min(MAX_REASSIGNMENT_MONTHS, Number(state.reassignmentMonths) || 0));
  const byTitle = {};

  Object.entries(assignmentsByClub).forEach(([clubName, items]) => {
    (items || []).forEach((item) => {
      if (!item || !item.title || !Number.isInteger(item.weekStart) || !Number.isInteger(item.weekEnd)) return;
      if (!byTitle[item.title]) byTitle[item.title] = [];
      byTitle[item.title].push({
        clubName,
        weekStart: item.weekStart,
        weekEnd: item.weekEnd
      });
    });
  });

  const issues = [];
  Object.entries(byTitle).forEach(([title, blocks]) => {
    blocks.sort((a, b) => a.weekStart - b.weekStart || a.clubName.localeCompare(b.clubName));
    for (let i = 1; i < blocks.length; i += 1) {
      const prev = blocks[i - 1];
      const current = blocks[i];
      if (current.weekStart <= (prev.weekEnd + reassignmentWeeks)) {
        issues.push({
          title,
          firstClub: prev.clubName,
          secondClub: current.clubName,
          weekStart: current.weekStart,
          weekEnd: prev.weekEnd + reassignmentWeeks
        });
      }
    }
  });

  return issues;
}

// ── Phase 1: allocate titles to clubs ──────────────────────────────────────

function computeMinPositionGap(reassignmentWeeks, weeksPerBook) {
  // Minimum position index gap so two clubs' cooldowns don't overlap
  if (reassignmentWeeks === 0) return 1;
  return 1 + Math.ceil(reassignmentWeeks / weeksPerBook);
}

function allocateTitlesToClubs(target, maxPreferenceRank, minGap) {
  const readingLists = {};
  state.clubs.forEach(club => { readingLists[club.name] = []; });

  // Max clubs that can feasibly share one title given the position-gap constraint
  const maxShares = Math.max(1, Math.floor((target - 1) / minGap) + 1);
  const titleShareCount = {};

  // Assign preferred titles in ascending rank order; all clubs may share the same title
  const triples = [];
  state.clubs.forEach(club => {
    getPreferredTitlesForClub(club, maxPreferenceRank).forEach(({ title, rank }) => {
      triples.push({ clubName: club.name, title, rank });
    });
  });
  triples.sort((a, b) => a.rank - b.rank || a.clubName.localeCompare(b.clubName));

  triples.forEach(({ clubName, title }) => {
    const list = readingLists[clubName];
    if (list.length >= target) return;
    if (list.includes(title)) return;
    const shares = titleShareCount[title] || 0;
    if (shares >= maxShares) return;
    list.push(title);
    titleShareCount[title] = shares + 1;
  });

  // Build unmet-demand map for poach-avoidance in backup selection
  const unmetDemand = {};
  state.clubs.forEach(c => {
    const cList = new Set(readingLists[c.name]);
    getPreferredTitlesForClub(c, maxPreferenceRank).forEach(({ title: t }) => {
      if (!cList.has(t)) unmetDemand[t] = (unmetDemand[t] || 0) + 1;
    });
  });

  // Fill remaining slots with backup titles
  state.clubs.forEach(club => {
    const list = readingLists[club.name];
    if (list.length >= target) return;
    const assignedSet = new Set(list);

    const usageMap = {};
    Object.values(readingLists).forEach(l => {
      l.forEach(t => { usageMap[t] = (usageMap[t] || 0) + 1; });
    });

    const candidates = state.titles
      .filter(t => !assignedSet.has(t) && (titleShareCount[t] || 0) < maxShares)
      .sort((a, b) =>
        (unmetDemand[a] || 0) - (unmetDemand[b] || 0) ||
        (usageMap[a] || 0) - (usageMap[b] || 0) ||
        a.localeCompare(b)
      );

    for (const t of candidates) {
      if (list.length >= target) break;
      list.push(t);
      titleShareCount[t] = (titleShareCount[t] || 0) + 1;
    }
  });

  return readingLists;
}

// ── Phase 2: CSP position assignment ──────────────────────────────────────

function cspForwardCheck(domains, assigned, clubName, title, pos, titleToClubs, minGap) {
  const prunedValues = [];

  // All-different within club: remove pos from every other title's domain in this club
  const clubDomains = domains[clubName];
  if (clubDomains) {
    for (const otherTitle of Object.keys(clubDomains)) {
      if (otherTitle === title) continue;
      if (assigned[clubName][otherTitle] !== undefined) continue;
      const dom = clubDomains[otherTitle];
      if (dom && dom.has(pos)) {
        dom.delete(pos);
        prunedValues.push({ clubName, title: otherTitle, pos });
      }
    }
  }

  // Gap constraint: remove positions within minGap of pos for other clubs sharing this title
  for (const otherClub of (titleToClubs[title] || [])) {
    if (otherClub === clubName) continue;
    if (assigned[otherClub][title] !== undefined) continue;
    const dom = domains[otherClub] && domains[otherClub][title];
    if (!dom) continue;
    for (let forbidden = pos - minGap + 1; forbidden <= pos + minGap - 1; forbidden++) {
      if (dom.has(forbidden)) {
        dom.delete(forbidden);
        prunedValues.push({ clubName: otherClub, title, pos: forbidden });
      }
    }
  }

  // Fail early if any domain just became empty
  const checked = new Set();
  let failed = false;
  for (const { clubName: cn, title: t } of prunedValues) {
    const key = `${cn}\0${t}`;
    if (checked.has(key)) continue;
    checked.add(key);
    if (domains[cn][t] && domains[cn][t].size === 0) { failed = true; break; }
  }

  return { failed, prunedValues };
}

function undoCspPruning(domains, prunedValues) {
  for (let i = prunedValues.length - 1; i >= 0; i -= 1) {
    const { clubName, title, pos } = prunedValues[i];
    if (domains[clubName] && domains[clubName][title]) {
      domains[clubName][title].add(pos);
    }
  }
}

function btSearch(variables, idx, assigned, domains, titleToClubs, minGap, ctx) {
  if (idx === variables.length) return true;
  ctx.iterations += 1;
  if (ctx.iterations > 200000) return null;

  const { clubName, title, preferredPos } = variables[idx];
  const dom = domains[clubName][title];

  // Try positions in rank-preference order (closest to preferredPos first)
  const orderedValues = Array.from(dom).sort((a, b) =>
    Math.abs(a - preferredPos) - Math.abs(b - preferredPos) || a - b
  );

  for (const pos of orderedValues) {
    assigned[clubName][title] = pos;
    const check = cspForwardCheck(domains, assigned, clubName, title, pos, titleToClubs, minGap);

    if (!check.failed) {
      const result = btSearch(variables, idx + 1, assigned, domains, titleToClubs, minGap, ctx);
      if (result !== null) {
        undoCspPruning(domains, check.prunedValues);
        return result;
      }
    }

    undoCspPruning(domains, check.prunedValues);
    delete assigned[clubName][title];
  }

  return null;
}

function backtrackPositionAssignment(readingLists, minGap, target) {
  if (target === 0) {
    return Object.fromEntries(Object.keys(readingLists).map(k => [k, {}]));
  }

  const titleToClubs = {};
  Object.entries(readingLists).forEach(([clubName, titles]) => {
    titles.forEach(title => {
      if (!titleToClubs[title]) titleToClubs[title] = [];
      titleToClubs[title].push(clubName);
    });
  });

  const variables = [];
  const domains = {};
  const assigned = {};

  Object.entries(readingLists).forEach(([clubName, titles]) => {
    domains[clubName] = {};
    assigned[clubName] = {};
    titles.forEach((title, idx) => {
      domains[clubName][title] = new Set(Array.from({ length: target }, (_, i) => i));
      variables.push({ clubName, title, preferredPos: idx });
    });
  });

  // Most-constrained (shared by most clubs) first; then by preferred position
  variables.sort((a, b) => {
    const aShare = (titleToClubs[a.title] || []).length;
    const bShare = (titleToClubs[b.title] || []).length;
    if (aShare !== bShare) return bShare - aShare;
    if (a.preferredPos !== b.preferredPos) return a.preferredPos - b.preferredPos;
    return a.clubName.localeCompare(b.clubName);
  });

  const ctx = { iterations: 0 };
  const found = btSearch(variables, 0, assigned, domains, titleToClubs, minGap, ctx);
  return found !== null ? assigned : null;
}

function buildScheduleFromPositions(positionMap, readingLists, maxPreferenceRank, monthsPerBook, normalizedStart) {
  const assignmentsByClub = {};

  state.clubs.forEach(club => {
    const titles = readingLists[club.name] || [];
    const posMap = positionMap[club.name] || {};

    const slots = titles
      .filter(title => posMap[title] !== undefined)
      .map(title => ({ title, pos: posMap[title], rank: preferenceRank(club, title) }))
      .sort((a, b) => a.pos - b.pos);

    assignmentsByClub[club.name] = slots.map(({ title, rank, pos }) => {
      const weekStart = pos * monthsPerBook + 1;
      const weekEnd = weekStart + monthsPerBook - 1;
      return {
        title, rank, weekStart, weekEnd,
        dateStart: addMonthsIsoDate(normalizedStart, weekStart - 1),
        dateEnd: endOfMonthIsoDate(addMonthsIsoDate(normalizedStart, weekEnd - 1))
      };
    });
  });

  return assignmentsByClub;
}

function buildAssignments() {
  const target = Math.min(state.booksPerClub, state.titles.length);
  const weeksPerBook = Math.max(1, Math.min(MAX_MONTHS_PER_BOOK, Number(state.monthsPerBook) || 1));
  const reassignmentWeeks = Math.max(0, Math.min(MAX_REASSIGNMENT_MONTHS, Number(state.reassignmentMonths) || 0));
  const maxPreferenceRank = getEffectivePreferenceQty();
  const normalizedStart = normalizeAssignmentStartDate(state.assignmentStartMonth || state.assignmentStartDate);

  // ── Two-phase CSP path (≤10 books/club, ≤14 titles) ──────────────────────
  if (target > 0 && target <= 10 && state.titles.length <= 14) {
    const minGap = computeMinPositionGap(reassignmentWeeks, weeksPerBook);
    const readingLists = allocateTitlesToClubs(target, maxPreferenceRank, minGap);
    const positionMap = backtrackPositionAssignment(readingLists, minGap, target);
    if (positionMap) {
      const usageCount = {};
      state.titles.forEach(title => { usageCount[title] = 0; });
      const assignments = buildScheduleFromPositions(positionMap, readingLists, maxPreferenceRank, weeksPerBook, normalizedStart);
      recomputeUsageCountFromAssignments(assignments, usageCount);
      const improvement = { swaps: 0, preferredGain: 0, boundedSearchSkips: 0, blockedDemandRelief: 0 };
      const assignmentDiagnostics = buildAssignmentDiagnostics(assignments, maxPreferenceRank, target);
      const maxWeek = Object.values(assignments)
        .flatMap(items => items || [])
        .reduce((max, item) => Math.max(max, Number(item && item.weekEnd) || 0), 0);
      const schedule = {
        startDate: normalizedStart,
        weeksPerBook,
        monthsPerBook: weeksPerBook,
        reassignmentWeeks,
        reassignmentMonths: reassignmentWeeks,
        maxWeek,
        maxPeriod: maxWeek,
        endDate: maxWeek > 0 ? endOfMonthIsoDate(addMonthsIsoDate(normalizedStart, maxWeek - 1)) : normalizedStart
      };
      const metricsByClub = {};
      state.clubs.forEach(club => {
        metricsByClub[club.name] = calculateClubScore(assignments[club.name] || [], maxPreferenceRank);
      });
      return {
        assignments, usageCount, metricsByClub, schedule,
        bookTimeline: buildBookTimeline(assignments),
        overlapIssues: findTitleOverlapIssues(assignments),
        assignmentDiagnostics, improvement
      };
    }
  }
  // ── Greedy fallback (large inputs or CSP failure) ──────────────────────────

  const assignments = {};
  const usageCount = {};
  const fairnessScore = {};
  const clubNextStartWeek = {};
  const titleNextFreeWeek = {};

  state.titles.forEach(title => {
    usageCount[title] = 0;
    titleNextFreeWeek[title] = 1;
  });

  state.clubs.forEach(club => {
    assignments[club.name] = [];
    fairnessScore[club.name] = 0;
    clubNextStartWeek[club.name] = 1;
  });

  let pendingSlots = state.clubs.length * target;
  let safetyCounter = 0;
  const safetyLimit = Math.max(1000, pendingSlots * Math.max(10, state.titles.length * 4));

  while (pendingSlots > 0 && safetyCounter < safetyLimit) {
    safetyCounter += 1;

    const queue = state.clubs
      .filter(club => assignments[club.name].length < target)
      .sort((a, b) => {
        const aStart = clubNextStartWeek[a.name];
        const bStart = clubNextStartWeek[b.name];
        if (aStart !== bStart) return aStart - bStart;

        const aAssigned = assignments[a.name].length;
        const bAssigned = assignments[b.name].length;
        if (aAssigned !== bAssigned) return aAssigned - bAssigned;

        const aScore = fairnessScore[a.name];
        const bScore = fairnessScore[b.name];
        if (aScore !== bScore) return aScore - bScore;

        return a.name.localeCompare(b.name);
      });

    if (queue.length === 0) break;

    const openTitleDemand = buildOpenTitleDemandMap(assignments, maxPreferenceRank, target);

    const club = queue[0];
    const current = assignments[club.name];
    const slotStart = clubNextStartWeek[club.name];
    const assignedTitleSet = new Set(current.map(item => item.title));
    let bestChoice = null;

    state.titles.forEach(title => {
      if (assignedTitleSet.has(title)) return;
      if (titleNextFreeWeek[title] > slotStart) return;

      const rank = preferenceRank(club, title);
      const isPreferred = isPreferredRank(rank, maxPreferenceRank);
      const usagePenalty = usageCount[title] * 0.15;
      const demand = openTitleDemand[title] || null;
      let poachPenalty = 0;

      if (demand) {
        if (!isPreferred) {
          poachPenalty = 40 + (Math.max(0, demand.demandCount - 1) * 0.5);
        } else if (rank > demand.bestRank) {
          poachPenalty = ((rank - demand.bestRank) * 2)
            + (Math.max(0, demand.demandCount - 1) * 0.35);
        }
      }

      const effectiveScore = rank + usagePenalty + poachPenalty;
      const candidate = {
        title,
        rank,
        effectiveScore,
        usage: usageCount[title],
        isPreferred,
        poachPenalty
      };

      if (!bestChoice) {
        bestChoice = candidate;
        return;
      }

      if (candidate.effectiveScore < bestChoice.effectiveScore) {
        bestChoice = candidate;
        return;
      }

      if (candidate.effectiveScore === bestChoice.effectiveScore) {
        if (candidate.rank < bestChoice.rank) {
          bestChoice = candidate;
          return;
        }
        if (candidate.rank === bestChoice.rank && candidate.usage < bestChoice.usage) {
          bestChoice = candidate;
          return;
        }
        if (candidate.rank === bestChoice.rank && candidate.usage === bestChoice.usage) {
          if (candidate.title.localeCompare(bestChoice.title) < 0) bestChoice = candidate;
        }
      }
    });

    if (!bestChoice) {
      const nextPossibleWeeks = state.titles
        .filter(title => !assignedTitleSet.has(title))
        .map(title => titleNextFreeWeek[title])
        .filter(week => Number.isInteger(week) && week > slotStart);

      if (nextPossibleWeeks.length === 0) {
        break;
      }

      clubNextStartWeek[club.name] = Math.min(...nextPossibleWeeks);
      continue;
    }

    const weekStart = slotStart;
    const weekEnd = weekStart + weeksPerBook - 1;
    current.push({
      title: bestChoice.title,
      rank: bestChoice.rank,
      weekStart,
      weekEnd,
      dateStart: addMonthsIsoDate(normalizedStart, weekStart - 1),
      dateEnd: endOfMonthIsoDate(addMonthsIsoDate(normalizedStart, weekEnd - 1))
    });

    pendingSlots -= 1;
    usageCount[bestChoice.title] += 1;
    fairnessScore[club.name] += (100 - bestChoice.rank);
    titleNextFreeWeek[bestChoice.title] = weekEnd + reassignmentWeeks + 1;
    clubNextStartWeek[club.name] = weekEnd + 1;
  }

  const improvement = improveAssignmentsWithPreferredSwaps(
    assignments,
    maxPreferenceRank,
    reassignmentWeeks,
    usageCount,
    target
  );

  const assignmentDiagnostics = buildAssignmentDiagnostics(assignments, maxPreferenceRank, target);

  const maxWeek = Object.values(assignments)
    .flatMap(items => items || [])
    .reduce((max, item) => Math.max(max, Number(item && item.weekEnd) || 0), 0);

  const schedule = {
    startDate: normalizedStart,
    weeksPerBook,
    monthsPerBook: weeksPerBook,
    reassignmentWeeks,
    reassignmentMonths: reassignmentWeeks,
    maxWeek,
    maxPeriod: maxWeek,
    endDate: maxWeek > 0 ? endOfMonthIsoDate(addMonthsIsoDate(normalizedStart, maxWeek - 1)) : normalizedStart
  };

  const maxRank = maxPreferenceRank;
  const metricsByClub = {};
  state.clubs.forEach((club) => {
    const items = assignments[club.name] || [];
    metricsByClub[club.name] = calculateClubScore(items, maxRank);
  });

  const bookTimeline = buildBookTimeline(assignments);
  const overlapIssues = findTitleOverlapIssues(assignments);

  return {
    assignments,
    usageCount,
    metricsByClub,
    schedule,
    bookTimeline,
    overlapIssues,
    assignmentDiagnostics,
    improvement
  };
}

function buildContestedTitles(assignments) {
  const interests = {};
  const maxPreferenceRank = getEffectivePreferenceQty();

  state.titles.forEach(title => {
    interests[title] = [];
  });

  state.clubs.forEach(club => {
    state.titles.forEach(title => {
      const rank = club.preferences[title];
      if (Number.isInteger(rank) && rank <= maxPreferenceRank) {
        interests[title].push({ club: club.name, rank });
      }
    });
  });

  const contested = Object.entries(interests)
    .filter(([, clubRanks]) => clubRanks.length > 1)
    .map(([title, clubRanks]) => {
      const best = Math.min(...clubRanks.map(i => i.rank));
      const assignedTo = Object.entries(assignments)
        .filter(([, items]) => items.some(item => item.title === title))
        .map(([clubName]) => clubName);

      return {
        title,
        clubRanks,
        bestRank: best,
        assignedTo
      };
    })
    .sort((a, b) => a.bestRank - b.bestRank || a.title.localeCompare(b.title));

  return contested;
}

function renderSummary(result) {
  const summaryBody = document.getElementById('summaryBody');
  summaryBody.innerHTML = '';

  const { assignments, metricsByClub } = result;
  let total = 0;

  state.clubs.forEach(club => {
    const items = assignments[club.name] || [];
    total += items.length;

    const avg = averageAssignedRank(items);
    const top5 = items.filter(i => i.rank <= 5).length;

    const row = summaryBody.insertRow();
    row.insertCell().textContent = club.name;

    const assignedCell = row.insertCell();
    assignedCell.style.textAlign = 'center';
    assignedCell.textContent = String(items.length);

    const avgCell = row.insertCell();
    avgCell.style.textAlign = 'center';
    avgCell.textContent = avg == null ? 'N/A' : avg.toFixed(2);

    const top5Cell = row.insertCell();
    top5Cell.style.textAlign = 'center';
    top5Cell.textContent = String(top5);

    const metrics = metricsByClub && metricsByClub[club.name]
      ? metricsByClub[club.name]
      : { fairnessScore: 0, points: 0 };

    const scoreCell = row.insertCell();
    scoreCell.style.textAlign = 'center';
    scoreCell.textContent = String(metrics.fairnessScore);

    const pointsCell = row.insertCell();
    pointsCell.style.textAlign = 'center';
    pointsCell.textContent = String(metrics.points);
  });

  const scheduleText = result.schedule
    ? (' Scheduled from ' + result.schedule.startDate + ' to ' + result.schedule.endDate +
      ' across ' + result.schedule.maxWeek + ' month(s) at ' + (result.schedule.monthsPerBook || result.schedule.weeksPerBook) + ' month(s) per book.')
    : '';

  document.getElementById('summaryInfo').textContent =
    'Assigned ' + total + ' books across ' + state.clubs.length + ' clubs.' + scheduleText;
}

function renderAssignmentCards(result) {
  const section = document.getElementById('assignmentCardsSection');
  if (section && !section.open) return;
  const container = document.getElementById('assignmentCards');
  container.innerHTML = '';
  if (!result || !result.assignments) return;
  const maxRankForScore = getEffectivePreferenceQty();

  state.clubs.forEach(club => {
    const card = document.createElement('div');
    card.className = 'assignment-card';

    const h4 = document.createElement('h4');
    h4.textContent = club.name;
    card.appendChild(h4);

    const metrics = result.metricsByClub && result.metricsByClub[club.name]
      ? result.metricsByClub[club.name]
      : { points: 0, fairnessScore: 0 };

    const fairness = document.createElement('div');
    fairness.className = 'assignment-fairness';
    fairness.innerHTML =
      'Fairness Score: <span class="score-pill">' + String(metrics.fairnessScore) + '%</span>' +
      ' Points: <span class="score-pill">' + String(metrics.points) + '</span>';
    card.appendChild(fairness);

    const list = document.createElement('ul');
    const items = result.assignments[club.name] || [];

    if (items.length === 0) {
      const empty = document.createElement('li');
      empty.textContent = 'No assignments';
      list.appendChild(empty);
    } else {
      items
        .slice()
        .sort((a, b) => {
          const aw = Number.isInteger(a.weekStart) ? a.weekStart : 99999;
          const bw = Number.isInteger(b.weekStart) ? b.weekStart : 99999;
          return aw - bw || a.rank - b.rank || a.title.localeCompare(b.title);
        })
        .forEach(item => {
          const itemRank = Number.isInteger(item.rank) ? item.rank : null;
          const itemPoints = itemRank && itemRank >= 1 && itemRank <= maxRankForScore
            ? (maxRankForScore - itemRank + 1)
            : 0;

          const li = document.createElement('li');
          li.innerHTML =
            '<span>' + escapeHtml(item.title) + '</span>' +
            '<span class="score-pill">priority ' + (item.rank <= 98 ? item.rank : 'unranked') + '</span>' +
            '<span class="score-pill">score ' + itemPoints + '</span>';
          list.appendChild(li);
        });
    }

    card.appendChild(list);
    const unfilledPeriods = result.unfilledPeriodsByClub && result.unfilledPeriodsByClub[club.name]
      ? result.unfilledPeriodsByClub[club.name]
      : [];
    if (unfilledPeriods.length > 0) {
      const unfilled = document.createElement('div');
      unfilled.className = 'assignment-unfilled';
      unfilled.textContent = 'Unfilled periods: ' + unfilledPeriods
        .map(monthKey => formatAssignmentMonth(monthKey))
        .join(', ');
      card.appendChild(unfilled);
    }
    container.appendChild(card);
  });
}

function toIsoDate(dateObj) {
  const year = String(dateObj.getFullYear());
  const month = String(dateObj.getMonth() + 1).padStart(2, '0');
  const day = String(dateObj.getDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}

function getBookColor(title) {
  let hash = 0;
  const name = String(title || '');
  for (let i = 0; i < name.length; i += 1) {
    hash = ((hash << 5) - hash) + name.charCodeAt(i);
    hash |= 0;
  }
  const hue = Math.abs(hash) % 360;
  return 'hsl(' + hue + ' 62% 42%)';
}

function getClubColor(clubName) {
  let hash = 0;
  const name = String(clubName || '');
  for (let i = 0; i < name.length; i += 1) {
    hash = ((hash << 5) - hash) + name.charCodeAt(i);
    hash |= 0;
  }
  // Spread nearby hashes across the full wheel so similarly named clubs stay distinct.
  const hue = (Math.abs(hash) * 137.508) % 360;
  return 'hsl(' + hue + ' 56% 44%)';
}

function parseIsoDate(isoDate) {
  const parsed = new Date(String(isoDate || '') + 'T00:00:00');
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function getAssignedCompactTitles() {
  if (!state.lastAssignment || !state.lastAssignment.bookTimeline) return [];

  return Object.entries(state.lastAssignment.bookTimeline)
    .filter(([, entries]) => Array.isArray(entries) && entries.length > 0)
    .map(([title]) => title)
    .sort((a, b) => a.localeCompare(b));
}

function ensureCompactSelectionValidity() {
  const availableTitles = getAssignedCompactTitles();
  if (!availableTitles.includes(state.compactSelectedTitle)) {
    state.compactSelectedTitle = availableTitles[0] || '';
  }

  const clubExists = state.clubs.some(club => club.name === state.compactSelectedClub);
  if (!clubExists) {
    state.compactSelectedClub = state.clubs[0] ? state.clubs[0].name : '';
  }
}

function getCompactSelectionValue() {
  return state.compactFilterMode === 'club' ? state.compactSelectedClub : state.compactSelectedTitle;
}

function getShortCompactLabel(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (text.length <= 12) return text;
  return text.slice(0, 11) + '...';
}

function syncCompactInterrogationControls() {
  const modeSelect = document.getElementById('compactFilterMode');
  if (!modeSelect) return;

  modeSelect.value = state.compactFilterMode;
}

function buildCompactEntriesByDay(result, mode, selected) {
  const byDay = {};
  if (!result || !result.assignments) return byDay;
  if (!selected) return byDay;

  const sourceEntries = [];

  if (mode === 'club') {
    const items = result.assignments[selected] || [];
    items.forEach((item) => {
      if (!item || !item.title || !item.dateStart || !item.dateEnd) return;
      sourceEntries.push({
        title: item.title,
        clubName: selected,
        rank: item.rank,
        weekStart: item.weekStart,
        weekEnd: item.weekEnd,
        dateStart: item.dateStart,
        dateEnd: item.dateEnd
      });
    });
  } else {
    const timeline = result.bookTimeline && result.bookTimeline[selected]
      ? result.bookTimeline[selected]
      : [];
    timeline.forEach((entry) => {
      if (!entry || !entry.clubName || !entry.dateStart || !entry.dateEnd) return;
      sourceEntries.push({
        title: selected,
        clubName: entry.clubName,
        rank: entry.rank,
        weekStart: entry.weekStart,
        weekEnd: entry.weekEnd,
        dateStart: entry.dateStart,
        dateEnd: entry.dateEnd
      });
    });
  }

  sourceEntries
    .sort((a, b) => {
      const aStart = Number.isInteger(a.weekStart) ? a.weekStart : 99999;
      const bStart = Number.isInteger(b.weekStart) ? b.weekStart : 99999;
      return aStart - bStart || a.clubName.localeCompare(b.clubName) || a.title.localeCompare(b.title);
    })
    .forEach((entry) => {
      const startIso = String(entry.dateStart || '');
      const endIso = String(entry.dateEnd || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso) || !/^\d{4}-\d{2}-\d{2}$/.test(endIso)) return;

      let monthIso = startIso.slice(0, 7) + '-01';
      const endMonthIso = endIso.slice(0, 7) + '-01';

      while (monthIso <= endMonthIso) {
        const monthKey = monthIso.slice(0, 7);
        if (!byDay[monthKey]) {
          byDay[monthKey] = {};
        }
        if (!byDay[monthKey].entry) {
          byDay[monthKey].entry = entry;
        }
        monthIso = addMonthsIsoDate(monthIso, 1);
      }
    });

  if (mode === 'title') {
    const reassignmentWeeks = Math.max(
      0,
      Math.min(MAX_REASSIGNMENT_MONTHS, Number(result.schedule && (result.schedule.reassignmentMonths ?? result.schedule.reassignmentWeeks)) || 0)
    );

    if (reassignmentWeeks > 0) {
      sourceEntries.forEach((entry) => {
        if (!entry || !entry.dateEnd) return;

        const sourceEndMonthIso = String(entry.dateEnd).slice(0, 7) + '-01';
        const cooldownStartIso = addMonthsIsoDate(sourceEndMonthIso, 1);
        const cooldownEndIso = addMonthsIsoDate(sourceEndMonthIso, reassignmentWeeks);
        const availableFromIso = addMonthsIsoDate(sourceEndMonthIso, reassignmentWeeks + 1);

        let monthIso = cooldownStartIso;
        while (monthIso <= cooldownEndIso) {
          const monthKey = monthIso.slice(0, 7);
          if (!byDay[monthKey]) {
            byDay[monthKey] = {};
          }
          if (!byDay[monthKey].entry && !byDay[monthKey].cooldown) {
            byDay[monthKey].cooldown = {
              title: entry.title,
              previousClubName: entry.clubName,
              cooldownStart: cooldownStartIso.slice(0, 7),
              cooldownEnd: cooldownEndIso.slice(0, 7),
              availableFrom: availableFromIso.slice(0, 7)
            };
          }
          monthIso = addMonthsIsoDate(monthIso, 1);
        }
      });
    }
  }

  return byDay;
}

function getCompactMonthStarts(result) {
  if (!result || !result.schedule) return [];

  const start = parseIsoDate(result.schedule.startDate);
  const end = parseIsoDate(result.schedule.endDate);
  if (!start || !end) return [];

  const months = [];
  const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
  const endMonth = new Date(end.getFullYear(), end.getMonth(), 1);

  while (cursor <= endMonth && months.length < MAX_COMPACT_MONTHS) {
    months.push(new Date(cursor.getFullYear(), cursor.getMonth(), 1));
    cursor.setMonth(cursor.getMonth() + 1);
  }

  return months;
}

function getAssignmentMonthIndex(scheduleStart, monthDate) {
  const start = parseIsoDate(scheduleStart);
  if (!start || !monthDate) return null;
  return (monthDate.getFullYear() - start.getFullYear()) * 12 +
    monthDate.getMonth() - start.getMonth() + 1;
}

function getCalendarAssignmentBounds(item, scheduleStart) {
  if (!item || typeof item !== 'object') return null;

  const startDate = parseIsoDate(item.dateStart || item.assignedDate || item.assigned_date || '');
  const endDate = parseIsoDate(item.dateEnd || '');
  const dateStartIndex = startDate ? getAssignmentMonthIndex(scheduleStart, startDate) : null;
  const dateEndIndex = endDate ? getAssignmentMonthIndex(scheduleStart, endDate) : null;
  const start = Number.isInteger(dateStartIndex) ? dateStartIndex : item.weekStart;
  let end = Number.isInteger(dateEndIndex) ? dateEndIndex : item.weekEnd;
  if (!endDate && Number.isInteger(dateStartIndex) && Number.isInteger(item.weekStart) && Number.isInteger(item.weekEnd)) {
    end = dateStartIndex + item.weekEnd - item.weekStart;
  } else if (!Number.isInteger(end)) {
    end = start;
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || end < start) return null;
  return { start, end };
}

function getCalendarMonthAssignments(result, clubName, monthIndex) {
  const assignments = result.assignments[clubName];
  if (!Array.isArray(assignments)) return [];
  return assignments.filter((item) => {
    const bounds = getCalendarAssignmentBounds(item, result.schedule.startDate);
    return bounds && monthIndex >= bounds.start && monthIndex <= bounds.end;
  });
}

function getCalendarMonthOccupancy(result, monthIndex) {
  const occupancy = new Map();
  Object.keys(result.assignments).forEach((clubName) => {
    getCalendarMonthAssignments(result, clubName, monthIndex).forEach((item) => {
      if (!item.title) return;
      if (!occupancy.has(item.title)) occupancy.set(item.title, new Set());
      occupancy.get(item.title).add(clubName);
    });
  });
  return occupancy;
}

function getCalendarOccupancyConflicts(occupancy, clubName, title) {
  return Array.from(occupancy.get(title) || []).filter((otherClub) => otherClub !== clubName);
}

function getCalendarTitleConflicts(result, clubName, monthIndex, title) {
  return getCalendarOccupancyConflicts(getCalendarMonthOccupancy(result, monthIndex), clubName, title);
}

function buildPlanCalendarIndex(result, monthIndexes) {
  const months = new Map(monthIndexes.map(index => [index, { clubs: new Map(), occupancy: new Map() }]));
  Object.entries(result.assignments).forEach(([clubName, assignments]) => {
    if (!Array.isArray(assignments)) return;
    assignments.forEach((item) => {
      const bounds = getCalendarAssignmentBounds(item, result.schedule.startDate);
      if (!bounds) return;
      months.forEach((month, index) => {
        if (index < bounds.start || index > bounds.end) return;
        if (!month.clubs.has(clubName)) month.clubs.set(clubName, []);
        month.clubs.get(clubName).push(item);
        if (!item.title) return;
        if (!month.occupancy.has(item.title)) month.occupancy.set(item.title, new Set());
        month.occupancy.get(item.title).add(clubName);
      });
    });
  });
  return months;
}

function drainPlanCoverQueue() {
  while (activePlanCoverRequests < MAX_PLAN_COVER_REQUESTS && planCoverQueue.length) {
    const task = planCoverQueue.shift();
    activePlanCoverRequests += 1;
    fetch('/api/coverimagebybarcode?barcode=' + encodeURIComponent(task.barcode) + '&type=MC.GIF')
      .then((response) => {
        if (!response.ok) throw new Error('Cover request returned HTTP ' + response.status);
        const contentType = response.headers.get('content-type') || '';
        if (!contentType.toLowerCase().startsWith('image/')) throw new Error('Cover response is not an image');
        return response.blob();
      })
      .then(task.resolve, task.reject)
      .finally(() => {
        activePlanCoverRequests -= 1;
        drainPlanCoverQueue();
      });
  }
}

function getPlanCover(title) {
  const catalogueTitle = getBookClubTitle(title);
  if (!catalogueTitle || !catalogueTitle.barcode) {
    return Promise.reject(new Error('No BOOKCLUB barcode is available for "' + title + '".'));
  }
  const cacheKey = catalogueTitle.title;
  const cached = planCoverCache.get(cacheKey);
  if (cached) {
    planCoverCache.delete(cacheKey);
    planCoverCache.set(cacheKey, cached);
    return cached.promise;
  }

  const entry = { settled: false };
  entry.promise = new Promise((resolve, reject) => {
    planCoverQueue.push({ title: cacheKey, barcode: catalogueTitle.barcode, resolve, reject });
    drainPlanCoverQueue();
  }).then((blob) => {
    entry.settled = true;
    while (planCoverCache.size > MAX_PLAN_COVER_CACHE) {
      const oldest = Array.from(planCoverCache).find(([, candidate]) => candidate.settled);
      if (!oldest) break;
      planCoverCache.delete(oldest[0]);
    }
    return blob;
  }, (error) => {
    if (planCoverCache.get(cacheKey) === entry) planCoverCache.delete(cacheKey);
    throw error;
  });
  planCoverCache.set(cacheKey, entry);
  return entry.promise;
}

function loadPlanCover(cover) {
  const title = cover.dataset.title;
  getPlanCover(title).then((blob) => {
    if (!cover.isConnected || cover.dataset.title !== title) return;
    const image = document.createElement('img');
    const objectUrl = URL.createObjectURL(blob);
    image.alt = '';
    image.loading = 'lazy';
    image.width = 160;
    image.height = 240;
    image.addEventListener('load', () => URL.revokeObjectURL(objectUrl), { once: true });
    image.addEventListener('error', () => {
      URL.revokeObjectURL(objectUrl);
      const catalogueTitle = getBookClubTitle(title);
      if (catalogueTitle) planCoverCache.delete(catalogueTitle.title);
      cover.textContent = 'No cover';
      cover.title = 'Cover image unavailable for ' + title;
      console.warn('Unable to decode cover image for ' + title);
    }, { once: true });
    image.src = objectUrl;
    cover.textContent = '';
    cover.appendChild(image);
  }).catch((error) => {
    console.warn('Unable to load cover image for ' + title + ':', error.message);
    if (cover.isConnected && cover.dataset.title === title) {
      cover.textContent = 'No cover';
      cover.title = 'Cover image unavailable for ' + title;
    }
  });
}

function createPlanCover(title) {
  const cover = document.createElement('span');
  cover.className = 'plan-calendar-cover';
  cover.setAttribute('aria-hidden', 'true');
  cover.dataset.title = title;
  cover.textContent = 'Loading';
  if (typeof IntersectionObserver === 'undefined') {
    loadPlanCover(cover);
  } else {
    if (!planCoverObserver) {
      planCoverObserver = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          planCoverObserver.unobserve(entry.target);
          loadPlanCover(entry.target);
        });
      }, { rootMargin: '100px' });
    }
    planCoverObserver.observe(cover);
  }
  return cover;
}

function openPlanCalendarEditor(card, button, clubName, monthIndex, monthLabel) {
  const calendar = document.getElementById('planScheduleCalendar');
  const existingEditor = calendar.querySelector('.plan-calendar-editor');
  if (existingEditor) {
    const previousButton = existingEditor.previousElementSibling;
    if (previousButton) previousButton.setAttribute('aria-expanded', 'false');
    existingEditor.remove();
  }

  const result = state.lastAssignment;
  if (!result || !result.schedule || !result.assignments) {
    setPlanStatus('The current schedule is no longer available.', true);
    return;
  }

  const currentItems = getCalendarMonthAssignments(result, clubName, monthIndex);
  const currentTitle = currentItems.length ? currentItems[0].title : '';
  const occupancy = getCalendarMonthOccupancy(result, monthIndex);
  const editor = document.createElement('form');
  editor.className = 'plan-calendar-editor';
  const label = document.createElement('label');
  label.textContent = 'Choose a title';
  const select = document.createElement('select');
  select.setAttribute('aria-label', 'Title for ' + clubName + ', ' + monthLabel);
  const emptyOption = document.createElement('option');
  emptyOption.value = '';
  emptyOption.textContent = 'No assignment';
  select.appendChild(emptyOption);

  const titles = state.bookClubTitles.map(item => item.title);
  currentItems.forEach((item) => {
    if (item.title && !titles.includes(item.title)) titles.push(item.title);
  });
  titles.forEach((title) => {
    const catalogueTitle = getBookClubTitle(title);
    const conflicts = getCalendarOccupancyConflicts(occupancy, clubName, title);
    const option = document.createElement('option');
    option.value = title;
    option.textContent = title + (!catalogueTitle ? ' (not in BOOKCLUB)' : '') +
      (conflicts.length ? ' (assigned to ' + conflicts.join(', ') + ')' : '');
    option.disabled = (!catalogueTitle ||
      (conflicts.length > 0 && title !== currentTitle));
    select.appendChild(option);
  });
  select.value = currentTitle;
  label.appendChild(select);
  editor.appendChild(label);

  const error = document.createElement('div');
  error.className = 'plan-calendar-conflict';
  error.setAttribute('role', 'alert');
  editor.appendChild(error);
  const actions = document.createElement('div');
  actions.className = 'plan-calendar-editor-actions';
  const apply = document.createElement('button');
  apply.type = 'submit';
  apply.className = 'action-btn';
  apply.textContent = 'Apply';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'action-btn secondary';
  cancel.textContent = 'Cancel';
  actions.appendChild(apply);
  actions.appendChild(cancel);
  editor.appendChild(actions);

  function closeEditor() {
    editor.remove();
    button.setAttribute('aria-expanded', 'false');
    button.focus();
  }
  cancel.addEventListener('click', closeEditor);
  editor.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeEditor();
    }
  });
  editor.addEventListener('submit', (event) => {
    event.preventDefault();
    if (state.lastAssignment !== result) {
      error.textContent = 'The schedule changed. Close this editor and try again.';
      return;
    }
    const current = getCalendarMonthAssignments(result, clubName, monthIndex);
    if ((current.length ? current[0].title : '') === select.value) {
      closeEditor();
      return;
    }
    if (!setManualMonthAssignment(clubName, monthIndex, select.value)) {
      error.textContent = document.getElementById('planStatus').textContent;
      return;
    }
    refreshPlanCalendarMonth(result, monthIndex);
    const nextButton = calendar.querySelector(
      'button[data-club-index="' + button.dataset.clubIndex + '"][data-month-index="' + monthIndex + '"]'
    );
    if (nextButton) nextButton.focus();
  });
  card.appendChild(editor);
  button.setAttribute('aria-expanded', 'true');
  select.focus();
}

function renderPlanScheduleCalendar(result) {
  const calendar = document.getElementById('planScheduleCalendar');
  const status = document.getElementById('planCalendarStatus');
  const loadMore = document.getElementById('loadMorePlanClubsBtn');
  if (!calendar || !status) return;

  if (planCalendarObserver) {
    planCalendarObserver.disconnect();
    planCalendarObserver = null;
  }
  planCalendarView = null;
  if (loadMore) loadMore.hidden = true;
  if (planCoverObserver) {
    calendar.querySelectorAll('.plan-calendar-cover').forEach((cover) => planCoverObserver.unobserve(cover));
  }
  calendar.innerHTML = '';
  if (!result || !result.assignments || !result.schedule) {
    status.textContent = 'Rebuild the schedule below to create a schedule, then add clubs and edit assignments here.';
    return;
  }

  const months = getCompactMonthStarts(result);
  if (months.length === 0) {
    status.textContent = 'This plan has no valid schedule months to display.';
    return;
  }

  const scheduleStart = String(result.schedule.startDate || '');
  const monthIndexes = months.map((monthStart) => getAssignmentMonthIndex(scheduleStart, monthStart));
  const view = {
    result, months, monthIndexes, index: buildPlanCalendarIndex(result, monthIndexes),
    clubs: getPlanCalendarClubs(), rendered: 0
  };
  planCalendarView = view;
  appendPlanCalendarBatch(view);
  if (loadMore && view.rendered < view.clubs.length && typeof IntersectionObserver !== 'undefined') {
    planCalendarObserver = new IntersectionObserver((entries) => {
      if (entries.some(entry => entry.isIntersecting) && planCalendarView === view) {
        appendPlanCalendarBatch(view);
      }
    }, { rootMargin: '200px' });
    planCalendarObserver.observe(loadMore);
  }
}

function getPlanCalendarClubs() {
  const clubs = state.clubs.slice();
  if (state.planClubsAlphabetical) {
    clubs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  }
  return clubs;
}

function appendPlanCalendarBatch(view) {
  if (planCalendarView !== view) return;
  const calendar = document.getElementById('planScheduleCalendar');
  const loadMore = document.getElementById('loadMorePlanClubsBtn');
  const end = Math.min(view.rendered + PLAN_CALENDAR_BATCH_SIZE, view.clubs.length);
  for (let clubIndex = view.rendered; clubIndex < end; clubIndex += 1) {
    const club = view.clubs[clubIndex];
    const row = document.createElement('div');
    row.className = 'plan-calendar-row';
    const clubHead = document.createElement('div');
    clubHead.className = 'plan-calendar-club-head';
    const clubHeading = document.createElement('h4');
    clubHeading.className = 'compact-entity-title';
    clubHeading.textContent = 'Club: ' + club.name;
    const deleteClubBtn = document.createElement('button');
    deleteClubBtn.type = 'button';
    deleteClubBtn.className = 'matrix-delete-btn';
    deleteClubBtn.title = 'Delete ' + club.name;
    deleteClubBtn.setAttribute('aria-label', 'Delete ' + club.name);
    deleteClubBtn.textContent = 'x';
    deleteClubBtn.addEventListener('click', () => {
      if (!window.confirm('Delete "' + club.name + '" from this plan? Save Plan to keep the change.')) return;
      removePlanClub(club.name);
    });
    clubHead.appendChild(clubHeading);
    clubHead.appendChild(deleteClubBtn);
    row.appendChild(clubHead);
    const monthGrid = document.createElement('div');
    monthGrid.className = 'plan-calendar-months';

    view.monthIndexes.forEach((monthIndex, monthColumn) => {
      monthGrid.appendChild(createPlanCalendarCard(view, club, clubIndex, monthIndex, monthColumn));
    });
    row.appendChild(monthGrid);
    calendar.appendChild(row);
  }
  view.rendered = end;
  if (loadMore) {
    loadMore.hidden = end >= view.clubs.length;
    if (loadMore.hidden) {
      if (planCalendarObserver) planCalendarObserver.disconnect();
      if (document.activeElement === loadMore) {
        const buttons = calendar.querySelectorAll('.plan-calendar-cell');
        if (buttons.length) buttons[buttons.length - 1].focus();
      }
    } else if (planCalendarObserver) {
      planCalendarObserver.unobserve(loadMore);
      planCalendarObserver.observe(loadMore);
    }
  }
  updatePlanCalendarStatus(view);
  requestNotifyParentFrameHeight(true, 50);
}

function createPlanCalendarCard(view, club, clubIndex, monthIndex, monthColumn) {
  const month = view.months[monthColumn];
  const monthLabel = month.toLocaleDateString('en-AU', { month: 'long', year: 'numeric' });
  const card = document.createElement('div');
  card.className = 'compact-month-card plan-calendar-card';
  const heading = document.createElement('div');
  heading.className = 'compact-month-title';
  heading.textContent = month.toLocaleDateString('en-AU', { month: 'short', year: 'numeric' });
  card.appendChild(heading);

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'compact-day plan-calendar-cell';
  button.dataset.clubIndex = String(clubIndex);
  button.dataset.monthIndex = String(monthIndex);
  button.setAttribute('aria-expanded', 'false');
  const content = document.createElement('span');
  content.className = 'plan-calendar-content';
  const labels = document.createElement('span');
  labels.className = 'plan-calendar-titles';
  const monthData = view.index.get(monthIndex);
  const items = monthData.clubs.get(club.name) || [];
  const descriptions = [];
  if (items.length === 0) {
    labels.textContent = 'No assignment';
    descriptions.push('No assignment');
  }
  items.forEach((item) => {
    const titleRow = document.createElement('span');
    titleRow.className = 'plan-calendar-title-row';
    if (item.title) titleRow.appendChild(createPlanCover(item.title));
    const titleDetails = document.createElement('span');
    titleDetails.className = 'plan-calendar-titles';
    const title = document.createElement('span');
    title.className = 'compact-day-label';
    title.textContent = item.title || 'Untitled assignment';
    if (item.title) title.style.backgroundColor = getBookColor(item.title);
    titleDetails.appendChild(title);
    descriptions.push(item.title || 'Untitled assignment');
    const conflicts = getCalendarOccupancyConflicts(monthData.occupancy, club.name, item.title);
    if (conflicts.length) {
      const warning = document.createElement('span');
      warning.className = 'plan-calendar-conflict';
      warning.textContent = 'Also assigned to: ' + conflicts.join(', ');
      titleDetails.appendChild(warning);
      descriptions.push('Conflict: also assigned to ' + conflicts.join(', '));
    }
    titleRow.appendChild(titleDetails);
    labels.appendChild(titleRow);
  });
  content.appendChild(labels);
  button.appendChild(content);
  const hint = document.createElement('span');
  hint.className = 'plan-calendar-edit-hint';
  hint.textContent = 'Select to edit';
  button.appendChild(hint);
  button.setAttribute('aria-label', club.name + ', ' + monthLabel + ': ' + descriptions.join('. ') + '. Select to edit.');
  button.addEventListener('click', () => {
    if (button.getAttribute('aria-expanded') === 'true') {
      const editor = card.querySelector('.plan-calendar-editor');
      if (editor) editor.remove();
      button.setAttribute('aria-expanded', 'false');
    } else {
      openPlanCalendarEditor(card, button, club.name, monthIndex, monthLabel);
    }
  });
  card.appendChild(button);
  return card;
}

function updatePlanCalendarStatus(view) {
  const status = document.getElementById('planCalendarStatus');
  const cappedText = view.months.length >= MAX_COMPACT_MONTHS ? ' (display capped at 24 months)' : '';
  const totalAssignments = Object.values(view.result.assignments)
    .reduce((count, items) => count + (Array.isArray(items) ? items.length : 0), 0);
  const hasConflicts = Array.from(view.index.values()).some(month =>
    Array.from(month.occupancy.values()).some(clubs => clubs.size > 1));
  status.textContent = 'Showing ' + view.rendered + ' of ' + view.clubs.length + ' club(s) across ' +
    view.months.length + ' month(s), with ' + totalAssignments + ' assignment period(s).' + cappedText +
    (hasConflicts ? ' Conflicting assignments are marked in the calendar.' : '') +
    ' Manual edits ignore cooldowns. Save Plan to keep your changes.';
}

function refreshPlanCalendarMonth(result, monthIndex) {
  const view = planCalendarView;
  if (!view || view.result !== result) {
    renderPlanScheduleCalendar(result);
    return;
  }
  const calendar = document.getElementById('planScheduleCalendar');
  const monthColumn = view.monthIndexes.indexOf(monthIndex);
  if (monthColumn < 0) return;
  calendar.querySelectorAll('button[data-month-index="' + monthIndex + '"]').forEach((button) => {
    const clubIndex = Number(button.dataset.clubIndex);
    const oldCard = button.parentElement;
    if (planCoverObserver) {
      oldCard.querySelectorAll('.plan-calendar-cover').forEach(cover => planCoverObserver.unobserve(cover));
    }
    oldCard.replaceWith(createPlanCalendarCard(view, view.clubs[clubIndex], clubIndex, monthIndex, monthColumn));
  });
  updatePlanCalendarStatus(view);
}

function refreshPreferenceAssignmentIndicators(clubName, titles) {
  const section = document.getElementById('preferencesSection');
  if (!section || !section.open) return;
  const assigned = new Set((state.lastAssignment.assignments[clubName] || []).map(item => item.title));
  document.querySelectorAll('#preferencesBody input.preference-input').forEach((input) => {
    if (input.dataset.club !== clubName || !titles.has(input.dataset.title)) return;
    const cell = input.parentElement;
    const tick = cell.querySelector('.assignment-tick');
    const isAssigned = assigned.has(input.dataset.title);
    cell.classList.toggle('assigned', isAssigned);
    if (isAssigned && !tick) {
      const marker = document.createElement('span');
      marker.className = 'assignment-tick';
      marker.textContent = '✓';
      marker.title = 'Assigned';
      cell.insertBefore(marker, input);
    } else if (!isAssigned && tick) {
      tick.remove();
    }
  });
}

function setManualMonthAssignment(clubName, monthIndex, title) {
  const result = state.lastAssignment;
  if (!result || !result.assignments || !result.schedule) return false;
  if (!Number.isInteger(monthIndex) || monthIndex < 1) return false;

  const scheduleStart = String(result.schedule.startDate || '');
  const assignments = Array.isArray(result.assignments[clubName])
    ? result.assignments[clubName]
    : [];
  const currentItem = assignments.find((item) => {
    const bounds = getCalendarAssignmentBounds(item, scheduleStart);
    return bounds && monthIndex >= bounds.start && monthIndex <= bounds.end;
  });
  if ((currentItem ? currentItem.title : '') === title) return false;

  if (title) {
    const catalogueTitle = getBookClubTitle(title);
    if (!catalogueTitle) {
      setPlanStatus('Cannot assign "' + title + '": choose a title from the BOOKCLUB collection.', true);
      return false;
    }
    title = catalogueTitle.title;
  }

  const conflicts = getCalendarTitleConflicts(result, clubName, monthIndex, title);
  if (conflicts.length) {
    setPlanStatus('Cannot assign "' + title + '": it is already assigned to ' +
      conflicts.join(', ') + ' in this month.', true);
    return false;
  }

  const nextAssignments = [];
  const affectedTitles = new Set(title ? [title] : []);
  assignments.forEach((item) => {
    const bounds = getCalendarAssignmentBounds(item, scheduleStart);
    if (!bounds || monthIndex < bounds.start || monthIndex > bounds.end) {
      nextAssignments.push({ ...item });
      return;
    }

    if (item.title) affectedTitles.add(item.title);
    if (bounds.start < monthIndex) {
      const segmentEnd = monthIndex - 1;
      nextAssignments.push({
        ...item,
        weekStart: bounds.start,
        weekEnd: segmentEnd,
        dateStart: addMonthsIsoDate(scheduleStart, bounds.start - 1),
        dateEnd: endOfMonthIsoDate(addMonthsIsoDate(scheduleStart, segmentEnd - 1))
      });
    }
    if (bounds.end > monthIndex) {
      const segmentStart = monthIndex + 1;
      nextAssignments.push({
        ...item,
        weekStart: segmentStart,
        weekEnd: bounds.end,
        dateStart: addMonthsIsoDate(scheduleStart, segmentStart - 1),
        dateEnd: endOfMonthIsoDate(addMonthsIsoDate(scheduleStart, bounds.end - 1))
      });
    }
  });

  if (title) {
    const club = state.clubs.find((item) => item.name === clubName);
    const rank = club && club.preferences && Number.isInteger(club.preferences[title])
      ? club.preferences[title]
      : 99;
    nextAssignments.push({
      title,
      rank,
      weekStart: monthIndex,
      weekEnd: monthIndex,
      dateStart: addMonthsIsoDate(scheduleStart, monthIndex - 1),
      dateEnd: endOfMonthIsoDate(addMonthsIsoDate(scheduleStart, monthIndex - 1))
    });
  }

  nextAssignments.sort((a, b) => {
    const aStart = Number.isInteger(a.weekStart) ? a.weekStart : 99999;
    const bStart = Number.isInteger(b.weekStart) ? b.weekStart : 99999;
    return aStart - bStart || String(a.title || '').localeCompare(String(b.title || ''));
  });
  result.assignments[clubName] = nextAssignments;
  result.manualEdits = true;
  result.manualEditCount = (Number(result.manualEditCount) || 0) + 1;

  const monthStarts = getCompactMonthStarts(result);
  const monthIndexes = monthStarts.map(monthStart => getAssignmentMonthIndex(scheduleStart, monthStart));
  const calendarIndex = buildPlanCalendarIndex(result, monthIndexes);
  if (planCalendarView && planCalendarView.result === result) {
    planCalendarView.index = calendarIndex;
  }
  result.metricsByClub = {};
  result.unfilledPeriodsByClub = {};
  result.usageCount = {};
  state.titles.forEach((bookTitle) => { result.usageCount[bookTitle] = 0; });
  state.clubs.forEach((club) => {
    const clubAssignments = Array.isArray(result.assignments[club.name]) ? result.assignments[club.name] : [];
    result.metricsByClub[club.name] = calculateClubScore(clubAssignments, getEffectivePreferenceQty());
    result.unfilledPeriodsByClub[club.name] = monthStarts
      .filter((monthStart, index) => !calendarIndex.get(monthIndexes[index]).clubs.has(club.name))
      .map((monthStart) => toIsoDate(monthStart).slice(0, 7));
    clubAssignments.forEach((item) => {
      if (item && item.title) {
        result.usageCount[item.title] = (result.usageCount[item.title] || 0) + 1;
      }
    });
  });
  result.bookTimeline = buildBookTimeline(result.assignments);

  state.isDirty = true;
  refreshPreferenceAssignmentIndicators(clubName, affectedTitles);
  renderAssignmentCards(result);
  renderCompactInterrogationView(result);
  updateStats();
  syncPlanControls();
  saveState();
  setPlanStatus('Calendar assignment updated. Save Plan to store the change.', false);
  requestNotifyParentFrameHeight(true, 50);
  return true;
}

function renderCompactMonthCard(monthStart, entriesByDay, scheduleStart, scheduleEnd, mode) {
  const card = document.createElement('div');
  card.className = 'compact-month-card';

  const title = document.createElement('div');
  title.className = 'compact-month-title';
  title.textContent = monthStart.toLocaleDateString('en-AU', { month: 'short', year: 'numeric' });
  card.appendChild(title);
  const monthIso = toIsoDate(monthStart);
  const monthKey = monthIso.slice(0, 7);
  const scheduleStartMonth = String(scheduleStart || '').slice(0, 7);
  const scheduleEndMonth = String(scheduleEnd || '').slice(0, 7);
  const inSchedule = monthKey >= scheduleStartMonth && monthKey <= scheduleEndMonth;

  const cell = document.createElement('div');
  cell.className = 'compact-day';

  if (!inSchedule) {
    cell.classList.add('outside-range');
    cell.textContent = 'Out of range';
    card.appendChild(cell);
    return card;
  }

  const dayData = entriesByDay[monthKey] || null;
  const entry = dayData && dayData.entry ? dayData.entry : null;
  const cooldown = dayData && dayData.cooldown ? dayData.cooldown : null;

  if (entry) {
    const hoverText =
      (entry.title || '-') + ' | ' + (entry.clubName || '-') +
      ' | priority ' + (Number.isInteger(entry.rank) ? entry.rank : 'unranked') +
      ' | months ' + (entry.weekStart || '?') + '-' + (entry.weekEnd || '?') +
      ' | ' + (entry.dateStart || '?') + ' to ' + (entry.dateEnd || '?');
    const entryColor = mode === 'club'
      ? getBookColor(entry.title)
      : getClubColor(entry.clubName);

    cell.classList.add('has-entry');
    cell.dataset.hoverText = hoverText;
    cell.title = hoverText;
    cell.style.borderColor = entryColor;
    cell.style.boxShadow = 'inset 0 0 0 1px ' + entryColor;

    const label = document.createElement('div');
    label.className = 'compact-day-label';
    const primary = mode === 'club' ? entry.title : entry.clubName;
    label.textContent = String(primary || '-');
    label.style.backgroundColor = entryColor;
    label.title = hoverText;
    cell.appendChild(label);

    const priority = document.createElement('div');
    priority.className = 'compact-day-priority';
    priority.textContent = Number.isInteger(entry.rank)
      ? ('Priority ' + entry.rank)
      : 'Priority unranked';
    priority.title = hoverText;
    cell.appendChild(priority);
  } else if (cooldown) {
    const cooldownText =
      'Unavailable (reassignment cooldown) | ' + (cooldown.title || '-') +
      ' | previous club ' + (cooldown.previousClubName || '-') +
      ' | cooldown ' + (cooldown.cooldownStart || '?') + ' to ' + (cooldown.cooldownEnd || '?') +
      ' | available from ' + (cooldown.availableFrom || '?');

    cell.classList.add('has-cooldown');
    cell.dataset.hoverText = cooldownText;
    cell.title = cooldownText;

    const cooldownMarker = document.createElement('div');
    cooldownMarker.className = 'compact-day-cooldown';
    cooldownMarker.title = cooldownText;
    cell.appendChild(cooldownMarker);
  } else {
    cell.textContent = 'No assignment';
  }

  card.appendChild(cell);
  return card;
}

function renderCompactEntityPanel(result, mode, selected, monthStarts, scheduleStart, scheduleEnd) {
  const wrapper = document.createElement('div');
  wrapper.className = 'compact-entity-row';

  const heading = document.createElement('h4');
  heading.className = 'compact-entity-title';
  heading.textContent = mode === 'club' ? ('Club: ' + selected) : ('Book: ' + selected);
  wrapper.appendChild(heading);

  const entriesByDay = buildCompactEntriesByDay(result, mode, selected);
  const monthGrid = document.createElement('div');
  monthGrid.className = 'compact-entity-months';

  monthStarts.forEach((monthStart) => {
    monthGrid.appendChild(renderCompactMonthCard(monthStart, entriesByDay, scheduleStart, scheduleEnd, mode));
  });

  wrapper.appendChild(monthGrid);
  return wrapper;
}

function renderCompactInterrogationView(result, forcedMessage) {
  const section = document.getElementById('compactSection');
  if (section && !section.open) return;
  const infoEl = document.getElementById('compactInterrogationInfo');
  const gridEl = document.getElementById('compactInterrogationGrid');
  if (!infoEl || !gridEl) return;

  if (!result || !result.assignments || !result.schedule) {
    gridEl.innerHTML = '';
    infoEl.textContent = forcedMessage || 'Run assignment, then choose Book or Club to render all compact timelines.';
    return;
  }

  syncCompactInterrogationControls();
  const mode = state.compactFilterMode === 'club' ? 'club' : 'title';
  const selections = mode === 'club'
    ? state.clubs.map((club) => club.name)
    : getAssignedCompactTitles();

  const monthStarts = getCompactMonthStarts(result);
  const scheduleStart = String(result.schedule.startDate || '');
  const scheduleEnd = String(result.schedule.endDate || '');

  gridEl.innerHTML = '';
  if (selections.length === 0) {
    infoEl.textContent = mode === 'club'
      ? 'No clubs available for compact interrogation view.'
      : 'No assigned books are available for compact interrogation view.';
    return;
  }

  selections.forEach((selected) => {
    gridEl.appendChild(renderCompactEntityPanel(result, mode, selected, monthStarts, scheduleStart, scheduleEnd));
  });

  const renderedMonths = monthStarts.length;
  const modeLabel = mode === 'club' ? 'club' : 'book';
  const reassignmentWeeks = Math.max(
    0,
    Math.min(MAX_REASSIGNMENT_MONTHS, Number(result.schedule && (result.schedule.reassignmentMonths ?? result.schedule.reassignmentWeeks)) || 0)
  );
  const cooldownLegendText = mode === 'title' && reassignmentWeeks > 0
    ? ' Grey cells indicate reassignment cooldown months (book unavailable).'
    : '';
  const cappedText = renderedMonths >= MAX_COMPACT_MONTHS ? ' (capped at 24 months)' : '';
  infoEl.textContent =
    'Showing all ' + modeLabel + ' timelines from ' + scheduleStart +
    ' to ' + scheduleEnd + ' across ' + renderedMonths + ' month(s)' + cappedText + '.' + cooldownLegendText;
}

function addClubToPlanCalendar(event) {
  event.preventDefault();
  const nameInput = document.getElementById('planNewClubName');
  if (!nameInput) return;

  const clubName = nameInput.value.trim();
  if (!clubName) {
    setPlanStatus('Enter a club name first.', true);
    nameInput.focus();
    return;
  }
  if (!state.lastAssignment || !state.lastAssignment.schedule || !state.lastAssignment.assignments) {
    setPlanStatus('Rebuild the schedule before adding a club.', true);
    return;
  }
  if (state.clubs.some((club) => club.name.toLowerCase() === clubName.toLowerCase())) {
    setPlanStatus('A club with that name already exists in this plan.', true);
    nameInput.focus();
    return;
  }

  state.clubs.push({ name: clubName, preferences: {} });
  state.lastAssignment.assignments[clubName] = [];
  state.lastAssignment.manualEdits = true;
  state.lastAssignment.manualEditCount = (Number(state.lastAssignment.manualEditCount) || 0) + 1;
  state.lastAssignment.metricsByClub = state.lastAssignment.metricsByClub || {};
  state.lastAssignment.metricsByClub[clubName] = calculateClubScore([], getEffectivePreferenceQty());
  const monthStarts = getCompactMonthStarts(state.lastAssignment);
  state.lastAssignment.unfilledPeriodsByClub = state.lastAssignment.unfilledPeriodsByClub || {};
  state.lastAssignment.unfilledPeriodsByClub[clubName] = monthStarts
    .map((monthStart) => toIsoDate(monthStart).slice(0, 7));
  state.lastAssignment.bookTimeline = buildBookTimeline(state.lastAssignment.assignments);
  state.selectedClub = clubName;
  state.compactSelectedClub = clubName;
  nameInput.value = '';
  state.isDirty = true;

  renderPreferencesMatrix();
  renderPlanScheduleCalendar(state.lastAssignment);
  renderAssignmentCards(state.lastAssignment);
  syncCompactInterrogationControls();
  renderCompactInterrogationView(state.lastAssignment);
  updateStats();
  syncPlanControls();
  saveState();
  setPlanStatus('Club added. Assign its titles by month in the calendar, then save the plan.', false);
  nameInput.focus();
  requestNotifyParentFrameHeight(true, 50);
}

function renderConflicts(result) {
  const body = document.getElementById('conflictsBody');
  body.innerHTML = '';
  if (!result || !result.assignments) {
    body.innerHTML = '<tr><td colspan="4">No assignment results yet.</td></tr>';
    document.getElementById('conflictInfo').textContent = 'Run Assign Books to view preference conflicts.';
    return;
  }

  const conflicts = buildContestedTitles(result.assignments);

  if (conflicts.length === 0) {
    body.innerHTML = '<tr><td colspan="4">No contested titles based on ranked preferences.</td></tr>';
    document.getElementById('conflictInfo').textContent = 'No overlap found across ranked preferences.';
    return;
  }

  document.getElementById('conflictInfo').textContent =
    'Found ' + conflicts.length + ' contested titles. Titles can still be reused across clubs in this demo.';

  conflicts.forEach(conflict => {
    const row = body.insertRow();
    row.insertCell().textContent = conflict.title;

    const clubsCell = row.insertCell();
    clubsCell.textContent = conflict.clubRanks
      .sort((a, b) => a.rank - b.rank || a.club.localeCompare(b.club))
      .map(item => item.club + ' (p' + item.rank + ')')
      .join(', ');

    row.insertCell().textContent = String(conflict.bestRank);

    const noteCell = row.insertCell();
    noteCell.textContent =
      'Assigned to: ' + (conflict.assignedTo.length > 0 ? conflict.assignedTo.join(', ') : 'none');
  });
}

function runAssignment() {
  const valid = validateAllClubs();
  if (!valid.ok) {
    setGlobalStatus(valid.message, true);
    return;
  }

  if (state.lastAssignment && state.lastAssignment.manualEdits &&
      !window.confirm('Rebuilding the schedule will replace all manual calendar edits. Continue?')) {
    return;
  }

  const result = buildAssignments();

  if (result.overlapIssues && result.overlapIssues.length > 0) {
    const first = result.overlapIssues[0];
    setGlobalStatus(
      'Assignment failed overlap guard for "' + first.title + '" between ' +
      first.firstClub + ' and ' + first.secondClub + '. Please retry with different settings.',
      true
    );
    return;
  }

  state.lastAssignment = result;
  state.isDirty = true;
  syncPlanControls();

  renderPlanScheduleCalendar(result);
  renderAssignmentCards(result);
  renderCompactInterrogationView(result);
  renderPreferencesMatrix();
  updateStats();
  saveState();
  requestNotifyParentFrameHeight(true, 50);
  requestNotifyParentFrameHeight(true, 150);

  const diagnostics = result.assignmentDiagnostics;
  const improvement = result.improvement;
  const preferredSummary = diagnostics
    ? (' Preferred picks: ' + diagnostics.totalPreferredAssigned + '/' + diagnostics.totalPreferredRequested + '.')
    : '';
  const fallbackSummary = diagnostics && diagnostics.totalFallbackAssigned > 0
    ? (' Fallback picks used: ' + diagnostics.totalFallbackAssigned + '.')
    : '';
  const swapSummary = improvement && improvement.swaps > 0
    ? (' Upgraded fallback picks: ' + improvement.swaps + '.')
    : '';
  const blockedSummary = improvement && improvement.blockedDemandRelief > 0
    ? (' Reduced downstream blocking pressure: ' + improvement.blockedDemandRelief + '.')
    : '';
  const boundedSummary = improvement && improvement.boundedSearchSkips > 0
    ? (' Advanced reorder skipped for ' + improvement.boundedSearchSkips + ' club pass(es) due large search size.')
    : '';

  setGlobalStatus(
    'Assignment completed with exclusive title occupancy.' + preferredSummary + fallbackSummary + swapSummary + blockedSummary + boundedSummary,
    false
  );
}

function clearAllPreferences() {
  state.clubs.forEach(club => {
    club.preferences = {};
  });
  resetAssignmentOutputViews('Preferences cleared. Rebuild the schedule to apply the new rules.', true);
  renderPreferencesMatrix();
  saveState();
  setGlobalStatus('Cleared all club preferences.', false);
}

function seedSamplePreferences() {
  state.clubs.forEach(club => {
    club.preferences = {};
  });

  const maxPreferenceRank = getEffectivePreferenceQty();

  // Seed randomized ranked selections for each club: ranks 1..maxPreferenceRank are unique.
  state.clubs.forEach((club) => {
    const shuffledTitles = [...state.titles];

    // Fisher-Yates shuffle for unbiased title randomization.
    for (let i = shuffledTitles.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = shuffledTitles[i];
      shuffledTitles[i] = shuffledTitles[j];
      shuffledTitles[j] = tmp;
    }

    for (let idx = 0; idx < maxPreferenceRank; idx += 1) {
      club.preferences[shuffledTitles[idx]] = idx + 1;
    }
  });

  resetAssignmentOutputViews('Preferences reseeded. Rebuild the schedule to apply the new rules.', true);
  renderPreferencesMatrix();
  saveState();
  setGlobalStatus('Seeded randomized preferences (1-' + maxPreferenceRank + ') for all current clubs.', false);
}

function getClubAdditionStartOptions(result) {
  const monthKeys = getAssignmentScheduleMonthKeys(result);
  const durationMonths = Math.max(
    1,
    Math.min(MAX_MONTHS_PER_BOOK, Number(result.schedule.monthsPerBook || result.schedule.weeksPerBook) || state.monthsPerBook || 1)
  );
  const options = [];

  for (let monthOffset = 0; monthOffset + durationMonths <= monthKeys.length; monthOffset += 1) {
    if (monthOffset % durationMonths !== 0) continue;

    const slots = [];
    for (let slotOffset = monthOffset; slotOffset + durationMonths <= monthKeys.length; slotOffset += durationMonths) {
      slots.push({
        monthKey: monthKeys[slotOffset],
        weekStart: slotOffset + 1,
        weekEnd: slotOffset + durationMonths,
        dateStart: monthKeys[slotOffset] + '-01',
        dateEnd: endOfMonthIsoDate(monthKeys[slotOffset + durationMonths - 1] + '-01')
      });
    }

    options.push({
      monthKey: monthKeys[monthOffset],
      slots
    });
  }

  return options;
}

function buildFrozenClubAssignments(result, clubName, preferences, startOption, reassignmentMonths) {
  const assignments = Object.fromEntries(
    Object.entries(result.assignments).map(([name, items]) => [
      name,
      (Array.isArray(items) ? items : []).map(item => ({ ...item }))
    ])
  );
  const occupiedSlots = new Set();
  const newAssignments = [];

  preferences
    .slice()
    .sort((a, b) => a.rank - b.rank)
    .forEach((preference) => {
      const slot = startOption.slots.find(candidate =>
        !occupiedSlots.has(candidate.weekStart) &&
        canPlaceTitleInWindow(
          assignments,
          preference.title,
          candidate.weekStart,
          candidate.weekEnd,
          reassignmentMonths
        )
      );
      if (!slot) return;

      newAssignments.push({
        title: preference.title,
        rank: preference.rank,
        weekStart: slot.weekStart,
        weekEnd: slot.weekEnd,
        dateStart: slot.dateStart,
        dateEnd: slot.dateEnd
      });
      occupiedSlots.add(slot.weekStart);
      assignments[clubName] = newAssignments;
    });

  assignments[clubName] = newAssignments;
  return {
    assignments,
    newAssignments,
    unfilledMonthKeys: startOption.slots
      .filter(slot => !occupiedSlots.has(slot.weekStart))
      .map(slot => slot.monthKey)
  };
}

function getClubAdditionAvailableTitles(result, startOption) {
  const reassignmentMonths = Math.max(
    0,
    Math.min(MAX_REASSIGNMENT_MONTHS, Number(result.schedule.reassignmentMonths ?? result.schedule.reassignmentWeeks) || 0)
  );

  return state.titles
    .map((title) => ({
      title,
      slots: startOption.slots.filter(slot => canPlaceTitleInWindow(
        result.assignments,
        title,
        slot.weekStart,
        slot.weekEnd,
        reassignmentMonths
      ))
    }))
    .filter(entry => entry.slots.length > 0);
}

function setClubAdditionError(message) {
  const errorEl = document.getElementById('newPlanClubError');
  if (errorEl) {
    errorEl.textContent = message || '';
    errorEl.style.color = message ? 'var(--error-color, #ef4444)' : 'var(--text-secondary)';
  }
}

function refreshClubAdditionPreferenceChoices() {
  const startSelect = document.getElementById('newPlanClubStartMonth');
  const summary = document.getElementById('newPlanClubSummary');
  const preferences = document.getElementById('newPlanClubPreferences');
  const submitBtn = document.getElementById('addClubToPlanSubmitBtn');
  if (!startSelect || !summary || !preferences || !submitBtn || !addClubPlanContext) return;

  const startOption = addClubPlanContext.startOptions.find(option => option.monthKey === startSelect.value);
  preferences.innerHTML = '';
  setClubAdditionError('');
  if (!startOption) {
    summary.textContent = 'No complete assignment periods remain in this plan.';
    submitBtn.disabled = true;
    return;
  }

  addClubPlanContext.selectedStart = startOption;
  const availableTitles = getClubAdditionAvailableTitles(addClubPlanContext.result, startOption);
  addClubPlanContext.availableTitles = availableTitles;
  const preferenceCount = Math.min(startOption.slots.length, availableTitles.length, getEffectivePreferenceQty());
  summary.textContent = startOption.slots.length + ' assignment period(s) remain from ' +
    formatAssignmentMonth(startOption.monthKey) + '. ' + availableTitles.length +
    ' title(s) can currently fit at least one of those periods. Rank up to ' +
    preferenceCount + ' distinct preferences. Any periods that cannot be filled will be listed on the club card.';

  for (let rank = 1; rank <= preferenceCount; rank += 1) {
    const row = document.createElement('div');
    row.className = 'club-add-preference-row';

    const label = document.createElement('label');
    label.textContent = 'Preference ' + rank;

    const select = document.createElement('select');
    select.dataset.preferenceRank = String(rank);
    select.setAttribute('aria-label', 'Preference ' + rank);

    const blankOption = document.createElement('option');
    blankOption.value = '';
    blankOption.textContent = 'Skip this preference';
    select.appendChild(blankOption);

    availableTitles.forEach((entry) => {
      const option = document.createElement('option');
      option.value = entry.title;
      option.textContent = entry.title;
      select.appendChild(option);
    });
    select.addEventListener('change', syncClubAdditionPreferenceOptions);

    label.appendChild(select);
    row.appendChild(label);
    preferences.appendChild(row);
  }

  submitBtn.disabled = availableTitles.length === 0;
  if (availableTitles.length === 0) {
    setClubAdditionError('No titles can be scheduled in the remaining periods without changing existing assignments. Choose a later start month or update the plan title list.');
  } else if (availableTitles.length < startOption.slots.length) {
    setClubAdditionError('There are fewer feasible titles than remaining periods; some periods may stay unfilled.');
  }
}

function syncClubAdditionPreferenceOptions() {
  const selects = Array.from(document.querySelectorAll('#newPlanClubPreferences select'));
  const selectedTitles = new Set(selects.map(select => select.value).filter(Boolean));

  selects.forEach((select) => {
    Array.from(select.options).forEach((option) => {
      if (!option.value) return;
      option.disabled = selectedTitles.has(option.value) && select.value !== option.value;
    });
  });
}

function closeAddClubToPlanPanel() {
  const panel = document.getElementById('addClubToPlanPanel');
  const openBtn = document.getElementById('addClubToPlanBtn');
  if (!panel || panel.hidden) return;

  panel.hidden = true;
  if (openBtn) {
    openBtn.setAttribute('aria-expanded', 'false');
    openBtn.focus();
  }
  addClubPlanContext = null;
}

function openAddClubToPlanPanel() {
  const panel = document.getElementById('addClubToPlanPanel');
  const nameInput = document.getElementById('newPlanClubName');
  const startSelect = document.getElementById('newPlanClubStartMonth');
  if (!panel || !nameInput || !startSelect) return;

  if (!state.planId || !state.lastAssignment || !state.lastAssignment.assignments || !state.lastAssignment.schedule) {
    setPlanStatus('Load a saved plan and run Assign Books before adding a club to its schedule.', true);
    return;
  }

  const startOptions = getClubAdditionStartOptions(state.lastAssignment);
  if (startOptions.length === 0) {
    setPlanStatus('The current schedule has no complete assignment periods available for a new club.', true);
    return;
  }

  addClubPlanContext = {
    planId: state.planId,
    result: state.lastAssignment,
    startOptions,
    selectedStart: null
  };
  nameInput.value = '';
  startSelect.innerHTML = '';

  startOptions.forEach((optionData) => {
    const option = document.createElement('option');
    option.value = optionData.monthKey;
    option.textContent = formatAssignmentMonth(optionData.monthKey) + ' (' + optionData.slots.length + ' periods)';
    startSelect.appendChild(option);
  });

  const todayMonth = getTodayYearMonth();
  const defaultOption = startOptions.find(option => option.monthKey >= todayMonth) || startOptions[0];
  startSelect.value = defaultOption.monthKey;
  refreshClubAdditionPreferenceChoices();
  panel.hidden = false;
  document.getElementById('addClubToPlanBtn').setAttribute('aria-expanded', 'true');
  nameInput.focus();
}

function addClubToInProgressPlan() {
  const nameInput = document.getElementById('newPlanClubName');
  const startSelect = document.getElementById('newPlanClubStartMonth');
  const preferenceSelects = Array.from(document.querySelectorAll('#newPlanClubPreferences select'));
  if (!nameInput || !startSelect || !addClubPlanContext) return;

  if (state.planId !== addClubPlanContext.planId || state.lastAssignment !== addClubPlanContext.result) {
    closeAddClubToPlanPanel();
    setPlanStatus('The current plan changed while this form was open. Reopen the workflow and try again.', true);
    return;
  }

  const clubName = nameInput.value.trim();
  if (!clubName) {
    setClubAdditionError('Enter a name for the new club.');
    nameInput.focus();
    return;
  }
  if (state.clubs.some(club => club.name.toLowerCase() === clubName.toLowerCase())) {
    setClubAdditionError('A club with that name already exists in this plan.');
    nameInput.focus();
    return;
  }

  const startOption = addClubPlanContext.startOptions.find(option => option.monthKey === startSelect.value);
  if (!startOption) {
    setClubAdditionError('Choose a valid start month in the current schedule.');
    return;
  }

  const selectedPreferences = preferenceSelects
    .map(select => ({
      rank: Number(select.dataset.preferenceRank),
      title: select.value
    }))
    .filter(preference => preference.title);
  if (selectedPreferences.length === 0) {
    setClubAdditionError('Choose at least one available title preference.');
    return;
  }
  if (new Set(selectedPreferences.map(preference => preference.title)).size !== selectedPreferences.length) {
    setClubAdditionError('Choose each title only once.');
    return;
  }

  const addedClub = {
    name: clubName,
    preferences: Object.fromEntries(selectedPreferences.map(preference => [preference.title, preference.rank]))
  };
  const reassignmentMonths = Math.max(
    0,
    Math.min(MAX_REASSIGNMENT_MONTHS, Number(state.lastAssignment.schedule.reassignmentMonths ?? state.lastAssignment.schedule.reassignmentWeeks) || 0)
  );
  const addition = buildFrozenClubAssignments(
    state.lastAssignment,
    clubName,
    selectedPreferences,
    startOption,
    reassignmentMonths
  );
  const { assignments: assignmentsByClub, newAssignments, unfilledMonthKeys } = addition;

  if (newAssignments.length === 0) {
    setClubAdditionError('None of the selected titles can still be placed in the remaining periods. Choose a later start month or different preferences.');
    return;
  }

  assignmentsByClub[clubName] = newAssignments;
  state.clubs.push(addedClub);
  state.lastAssignment.assignments = assignmentsByClub;
  state.lastAssignment.clubStartMonths = {
    ...(state.lastAssignment.clubStartMonths || {}),
    [clubName]: startOption.monthKey
  };
  state.lastAssignment.unfilledPeriodsByClub = {
    ...(state.lastAssignment.unfilledPeriodsByClub || {}),
    [clubName]: unfilledMonthKeys
  };
  state.lastAssignment.metricsByClub = state.lastAssignment.metricsByClub || {};
  state.lastAssignment.metricsByClub[clubName] = calculateClubScore(newAssignments, getEffectivePreferenceQty());
  state.lastAssignment.bookTimeline = buildBookTimeline(assignmentsByClub);

  if (state.lastAssignment.usageCount) {
    state.lastAssignment.usageCount = {};
    state.titles.forEach(title => { state.lastAssignment.usageCount[title] = 0; });
    Object.values(assignmentsByClub).forEach(items => {
      (items || []).forEach(item => {
        if (item && item.title) state.lastAssignment.usageCount[item.title] = (state.lastAssignment.usageCount[item.title] || 0) + 1;
      });
    });
  }

  state.compactSelectedClub = clubName;
  state.isDirty = true;
  renderPreferencesMatrix();
  renderAssignmentCards(state.lastAssignment);
  syncCompactInterrogationControls();
  renderCompactInterrogationView(state.lastAssignment);
  updateStats();
  syncPlanControls();
  saveState();
  requestNotifyParentFrameHeight(true, 50);
  closeAddClubToPlanPanel();

  const unfilledCount = state.lastAssignment.unfilledPeriodsByClub[clubName].length;
  setGlobalStatus(
    'Added ' + clubName + ' with ' + newAssignments.length + ' of ' + startOption.slots.length +
      ' remaining assignment(s) from ' + formatAssignmentMonth(startOption.monthKey) +
      (unfilledCount > 0 ? '. ' + unfilledCount + ' period(s) remain unfilled; existing assignments were not changed.' : '. Existing assignments were not changed.'),
    false
  );
  setPlanStatus('Club added to the current plan. Save Plan to store the updated schedule.', false);
}

function addClub(rawName) {
  const name = String(rawName || '').trim();
  if (!name) {
    setPreferencesStatus('Enter a club name first.', true);
    return false;
  }

  const exists = state.clubs.some(c => c.name.toLowerCase() === name.toLowerCase());
  if (exists) {
    setPreferencesStatus('A club with that name already exists.', true);
    return false;
  }

  state.clubs.push({ name, preferences: {} });

  resetAssignmentOutputViews('Clubs changed. Run Assign Books to recalculate assignments.');
  renderPreferencesMatrix();
  syncCompactInterrogationControls();
  updateStats();
  saveState();

  setPreferencesStatus('Added ' + name + '.', false);
  return true;
}

function removeClubByName(clubName) {
  if (state.lastAssignment) {
    removePlanClub(clubName);
    return;
  }

  if (state.clubs.length <= 1) {
    setPreferencesStatus('At least one club is required.', true);
    return;
  }

  const idx = state.clubs.findIndex(c => c.name === clubName);
  if (idx < 0) return;

  const removed = state.clubs[idx].name;
  state.clubs.splice(idx, 1);

  if (state.compactSelectedClub === removed) {
    state.compactSelectedClub = '';
  }

  resetAssignmentOutputViews('Clubs changed. Run Assign Books to recalculate assignments.');
  renderPreferencesMatrix();
  syncCompactInterrogationControls();
  updateStats();
  saveState();

  setPreferencesStatus('Removed ' + removed + '.', false);
}

function removePlanClub(clubName) {
  if (state.clubs.length <= 1) {
    setPlanStatus('At least one club is required.', true);
    return;
  }

  const idx = state.clubs.findIndex(c => c.name === clubName);
  if (idx < 0) return;

  const removed = state.clubs[idx].name;
  state.clubs.splice(idx, 1);

  if (state.compactSelectedClub === removed) state.compactSelectedClub = '';
  if (state.selectedClub === removed) state.selectedClub = state.clubs[0] ? state.clubs[0].name : '';

  const schedule = state.lastAssignment;
  if (schedule) {
    if (schedule.assignments) delete schedule.assignments[removed];
    if (schedule.metricsByClub) delete schedule.metricsByClub[removed];
    if (schedule.unfilledPeriodsByClub) delete schedule.unfilledPeriodsByClub[removed];
    schedule.bookTimeline = buildBookTimeline(schedule.assignments || {});
    schedule.manualEdits = true;
    schedule.manualEditCount = (Number(schedule.manualEditCount) || 0) + 1;
  }

  state.isDirty = true;
  renderPreferencesMatrix();
  renderPlanScheduleCalendar(state.lastAssignment);
  renderAssignmentCards(state.lastAssignment);
  syncCompactInterrogationControls();
  renderCompactInterrogationView(state.lastAssignment);
  updateStats();
  syncPlanControls();
  saveState();
  setPlanStatus('Removed ' + removed + ' from the plan. Save Plan to store the updated schedule.', false);
}

function legacyTitleCandidates(rawTitle) {
  const base = String(rawTitle || '')
    .replace(/\s*\(\s*not in BOOKCLUB\s*\)\s*$/i, '')
    .replace(/\s*\/\s*$/, '')
    .replace(/\s*\[\s*book\s*club\s*\]\s*/gi, ' ')
    .replace(/^["'“‘]+|["'”’]+$/g, '')
    .replace(/[\s.,;:!?]+$/, '')
    .replace(/\s+a memoir(\s+situation)?$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const candidates = [base];
  const byMatch = base.match(/^(.*\S)\s+by\s+\S.*$/i);
  if (byMatch) candidates.push(byMatch[1]);
  return candidates.filter((candidate, index) => candidate && candidates.indexOf(candidate) === index);
}

function foldTitleKey(raw) {
  return String(raw || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/^(the|a|an)\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshteinDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[b.length];
}

function buildCatalogueMatchIndex() {
  const byKey = new Map();
  const entries = (state.bookClubTitles || []).map((item) => {
    const key = foldTitleKey(item.title);
    const entry = { title: item.title, key, tokens: new Set(key.split(' ')) };
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(entry);
    return entry;
  });
  return { byKey, entries, cache: new Map() };
}

const APPROXIMATE_MATCH_MIN_SIMILARITY = 0.85;
const APPROXIMATE_MATCH_MIN_KEY_LENGTH = 6;
const APPROXIMATE_MATCH_MARGIN = 0.02;

function findSubtitleCatalogueTitle(key, index) {
  const titles = new Set();
  index.entries.forEach((entry) => {
    const sameOrder = key.length > entry.key.length;
    const shorter = sameOrder ? entry.key : key;
    const longer = sameOrder ? key : entry.key;
    if (!longer.startsWith(shorter + ' ')) return;
    if (shorter.split(' ').length < 2 && shorter.length < 10) return;
    titles.add(entry.title);
  });
  return titles.size === 1 ? Array.from(titles)[0] : null;
}

function findApproximateCatalogueTitle(key, index) {
  if (key.length < APPROXIMATE_MATCH_MIN_KEY_LENGTH) return null;
  const tokens = key.split(' ').filter(token => token.length >= 3);
  const scored = [];
  index.entries.forEach((entry) => {
    const longest = Math.max(key.length, entry.key.length);
    if (Math.abs(key.length - entry.key.length) > longest * 0.2) return;
    if (tokens.length && !tokens.some(token => entry.tokens.has(token))) return;
    const similarity = 1 - levenshteinDistance(key, entry.key) / longest;
    if (similarity >= APPROXIMATE_MATCH_MIN_SIMILARITY) scored.push({ entry, similarity });
  });
  if (!scored.length) return null;
  scored.sort((a, b) => b.similarity - a.similarity);
  const best = scored[0];
  if (scored[1] && scored[1].similarity >= best.similarity - APPROXIMATE_MATCH_MARGIN) return null;
  return best.entry.title;
}

function resolveCatalogueTitle(rawTitle, index) {
  const exact = getBookClubTitle(rawTitle);
  if (exact) return { title: exact.title, approximate: false };

  for (const candidate of legacyTitleCandidates(rawTitle)) {
    const candidateExact = getBookClubTitle(candidate);
    if (candidateExact) return { title: candidateExact.title, approximate: false };

    const key = foldTitleKey(candidate);
    if (!key) continue;
    if (!index.cache.has(key)) {
      const keyHits = index.byKey.get(key);
      if (keyHits && keyHits.length === 1) {
        index.cache.set(key, { title: keyHits[0].title, approximate: true });
      } else if (keyHits && keyHits.length > 1) {
        index.cache.set(key, null);
      } else {
        const approximate = findSubtitleCatalogueTitle(key, index) || findApproximateCatalogueTitle(key, index);
        index.cache.set(key, approximate ? { title: approximate, approximate: true } : null);
      }
    }
    const cached = index.cache.get(key);
    if (cached) return cached;
  }
  return null;
}

function correctPlanTitles() {
  state.lastUnmatchedCorrectionTitles = [];
  const schedule = state.lastAssignment;
  if (!schedule || !schedule.assignments || !schedule.schedule) {
    setPlanStatus('Rebuild the schedule before correcting titles.', true);
    return;
  }
  if (!state.bookClubTitlesLoaded) {
    setPlanStatus('The BOOKCLUB title list is unavailable. Reload the page to retry.', true);
    return;
  }

  const scheduleStart = String(schedule.schedule.startDate || '');
  const report = { renamed: 0, approximate: [], unchanged: 0, conflicts: [], unmatched: [] };
  const unmatchedTitles = new Set();
  const index = buildCatalogueMatchIndex();

  Object.keys(schedule.assignments).forEach((clubName) => {
    const items = Array.isArray(schedule.assignments[clubName]) ? schedule.assignments[clubName] : [];
    items.forEach((item) => {
      if (!item || typeof item !== 'object' || !item.title) return;

      const target = resolveCatalogueTitle(item.title, index);
      if (!target) {
        report.unmatched.push(clubName + ' (' + (item.dateStart || 'no date') + '): ' + item.title);
        unmatchedTitles.add(String(item.title).trim());
        return;
      }
      if (target.title === item.title) {
        report.unchanged += 1;
        return;
      }

      const bounds = getCalendarAssignmentBounds(item, scheduleStart);
      const conflictClubs = new Set();
      if (bounds) {
        for (let month = bounds.start; month <= bounds.end; month += 1) {
          getCalendarTitleConflicts(schedule, clubName, month, target.title)
            .forEach(otherClub => conflictClubs.add(otherClub));
        }
      }
      if (conflictClubs.size) {
        report.conflicts.push(clubName + ': "' + item.title + '" → "' + target.title +
          '" (already used by ' + Array.from(conflictClubs).join(', ') + ')');
        return;
      }

      item.title = target.title;
      report.renamed += 1;
      if (target.approximate) report.approximate.push(clubName + ': "' + target.title + '"');
    });
  });

  if (report.renamed) {
    schedule.bookTimeline = buildBookTimeline(schedule.assignments);
    schedule.manualEdits = true;
    schedule.manualEditCount = (Number(schedule.manualEditCount) || 0) + 1;
    state.isDirty = true;
    renderPlanScheduleCalendar(schedule);
    renderAssignmentCards(schedule);
    renderCompactInterrogationView(schedule);
    updateStats();
    syncPlanControls();
    saveState();
  }

  const parts = [
    'Corrected ' + report.renamed + ' title(s); ' + report.unchanged + ' already valid.'
  ];
  if (report.approximate.length) {
    parts.push(report.approximate.length + ' matched by approximate spelling, please review: ' +
      report.approximate.slice(0, 5).join('; ') + (report.approximate.length > 5 ? '; …' : '') + '.');
  }
  if (report.conflicts.length) {
    parts.push(report.conflicts.length + ' skipped due to same-month conflicts: ' +
      report.conflicts.slice(0, 5).join('; ') + (report.conflicts.length > 5 ? '; …' : '') + '.');
  }
  if (report.unmatched.length) {
    parts.push(report.unmatched.length + ' not matched to BOOKCLUB and left unchanged: ' +
      report.unmatched.slice(0, 5).join('; ') + (report.unmatched.length > 5 ? '; …' : '') +
      '. Use Copy unmatched titles to copy the full list.');
  }
  if (report.renamed) parts.push('Save Plan to store the corrected titles.');
  state.lastUnmatchedCorrectionTitles = Array.from(unmatchedTitles);
  syncPlanControls();
  setPlanStatus(parts.join(' '), report.unmatched.length > 0 || report.conflicts.length > 0);
}

async function copyUnmatchedCorrectionTitles() {
  if (!state.lastUnmatchedCorrectionTitles.length) {
    setPlanStatus('No unmatched titles to copy. Run Correct Titles first.', true);
    return;
  }
  const text = state.lastUnmatchedCorrectionTitles.join('\n');
  try {
    await navigator.clipboard.writeText(text);
    setPlanStatus('Copied ' + state.lastUnmatchedCorrectionTitles.length + ' unmatched title(s) to the clipboard.', false);
  } catch (error) {
    console.error('Clipboard write failed:', error);
    setPlanStatus('Could not access the clipboard. Unmatched titles: ' + text.replace(/\n/g, '; '), true);
  }
}


function promptAddClub() {
  const raw = window.prompt('New club name');
  if (raw == null) return;
  addClub(raw.trim());
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function handleLogout() {
  try {
    const response = await fetch('/api/logout', { method: 'POST' });
    if (response.ok) {
      window.location.href = '/login.html';
      return;
    }
    setGlobalStatus('Logout failed. Please try again.', true);
  } catch (error) {
    console.error('Logout error:', error);
    setGlobalStatus('Logout failed due to a network error.', true);
  }
}

function setSectionHelpDialogOpen(sectionKey, isOpen) {
  const overlay = document.getElementById(sectionKey + 'HelpOverlay');
  const infoBtn = document.getElementById(sectionKey + 'InfoBtn');
  if (!overlay) return;

  if (isOpen) {
    overlay.hidden = false;
    if (infoBtn) infoBtn.setAttribute('aria-expanded', 'true');
    return;
  }

  overlay.hidden = true;
  if (infoBtn) {
    infoBtn.setAttribute('aria-expanded', 'false');
    infoBtn.focus();
  }
}

function closeAllSectionHelpDialogs() {
  ['plan', 'preferences', 'assignments', 'assignmentCards', 'compact'].forEach((sectionKey) => {
    const overlay = document.getElementById(sectionKey + 'HelpOverlay');
    if (overlay && !overlay.hidden) {
      setSectionHelpDialogOpen(sectionKey, false);
    }
  });
}

function wireSectionHelpDialog(sectionKey) {
  const infoBtn = document.getElementById(sectionKey + 'InfoBtn');
  const overlay = document.getElementById(sectionKey + 'HelpOverlay');
  const closeBtn = document.getElementById(sectionKey + 'HelpCloseBtn');
  if (!infoBtn || !overlay || !closeBtn) return;

  infoBtn.addEventListener('click', () => setSectionHelpDialogOpen(sectionKey, true));
  closeBtn.addEventListener('click', () => setSectionHelpDialogOpen(sectionKey, false));
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) {
      setSectionHelpDialogOpen(sectionKey, false);
    }
  });
}

function wireEvents() {
  [
    ['preferencesSection', () => renderPreferencesMatrix()],
    ['assignmentCardsSection', () => renderAssignmentCards(state.lastAssignment)],
    ['compactSection', () => renderCompactInterrogationView(state.lastAssignment)]
  ].forEach(([id, render]) => {
    const section = document.getElementById(id);
    section.addEventListener('toggle', () => {
      if (section.open) render();
      requestNotifyParentFrameHeight(true, 50);
    });
  });
  document.getElementById('loadMorePlanClubsBtn').addEventListener('click', () => {
    if (planCalendarView) appendPlanCalendarBatch(planCalendarView);
  });
  const alphabeticalCheckbox = document.getElementById('planClubsAlphabetical');
  alphabeticalCheckbox.checked = state.planClubsAlphabetical;
  alphabeticalCheckbox.addEventListener('change', () => {
    state.planClubsAlphabetical = alphabeticalCheckbox.checked;
    renderPlanScheduleCalendar(state.lastAssignment);
    saveState();
  });
  document.getElementById('logoutBtn').addEventListener('click', handleLogout);
  ['plan', 'preferences', 'assignments', 'assignmentCards', 'compact'].forEach(wireSectionHelpDialog);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeAllSectionHelpDialogs();
    }
  });

  document.getElementById('planAddClubForm').addEventListener('submit', addClubToPlanCalendar);

  document.getElementById('planNameInput').addEventListener('input', function onPlanNameChange() {
    state.planName = this.value.trim() || 'Untitled book club plan';
    state.isDirty = true;
    saveState();
  });

  document.getElementById('planDescriptionInput').addEventListener('input', function onPlanDescriptionChange() {
    state.planDescription = this.value;
    state.isDirty = true;
    saveState();
  });

  document.getElementById('newPlanBtn').addEventListener('click', () => {
    state.planId = null;
    state.planName = 'Untitled book club plan';
    state.planDescription = '';
    state.planStatus = 'draft';
    state.isDirty = false;
    saveState();
    syncPlanControls();
    setPlanStatus('Started a new plan.', false);
  });

  document.getElementById('savePlanBtn').addEventListener('click', saveBookClubPlan);
  document.getElementById('correctTitlesBtn').addEventListener('click', correctPlanTitles);
  document.getElementById('copyUnmatchedTitlesBtn').addEventListener('click', copyUnmatchedCorrectionTitles);
  document.getElementById('deletePlanBtn').addEventListener('click', deleteBookClubPlan);

  document.getElementById('loadPlanBtn').addEventListener('click', async () => {
    const select = document.getElementById('savedPlansSelect');
    const selectedId = select && select.value ? Number(select.value) : null;
    if (!selectedId) {
      setPlanStatus('Select a saved plan first.', true);
      return;
    }
    syncDeletePlanControl();
    await loadBookClubPlan(selectedId);
  });

  document.getElementById('savedPlansSelect').addEventListener('change', async (event) => {
    const selectedId = Number(event.target.value);
    if (!selectedId) return;
    syncDeletePlanControl();
    await loadBookClubPlan(selectedId);
  });

  const mainMenuBtn = document.getElementById('mainMenuBtn');
  if (mainMenuBtn) {
    mainMenuBtn.addEventListener('click', navigateToMainMenu);
  }

  document.getElementById('exportPreferencesCsvBtn').addEventListener('click', exportPreferencesCsv);
  document.getElementById('exportAssignmentsCsvBtn').addEventListener('click', exportAssignmentsCsv);
  document.getElementById('exportAssignmentsUnpivotedCsvBtn').addEventListener('click', exportUnpivotedAssignmentsCsv);
  document.getElementById('printPlanScheduleBtn').addEventListener('click', printPlanSchedule);
  document.getElementById('printAssignmentsCalendarBtn').addEventListener('click', printAssignmentsCalendar);
  document.getElementById('importAssignmentsCsvBtn').addEventListener('click', () => {
    const input = document.getElementById('assignmentsCsvInput');
    input.value = '';
    input.click();
  });
  document.getElementById('assignmentsCsvInput').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
      await importAssignmentsCsvFromFile(file);
    } catch (error) {
      setGlobalStatus('Assignments CSV import failed: ' + error.message, true);
    }
  });

  document.getElementById('importPreferencesCsvBtn').addEventListener('click', () => {
    const input = document.getElementById('preferencesCsvInput');
    input.value = '';
    input.click();
  });
  document.getElementById('preferencesCsvInput').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
      await importPreferencesCsvFromFile(file);
    } catch (error) {
      setGlobalStatus('Preferences CSV import failed: ' + error.message, true);
    }
  });

  document.getElementById('clearAllBtn').addEventListener('click', clearAllPreferences);
  document.getElementById('seedSampleBtn').addEventListener('click', seedSamplePreferences);
  document.getElementById('runAssignBtn').addEventListener('click', runAssignment);

  document.getElementById('booksPerClubInput').addEventListener('input', function onTargetChange() {
    const parsed = Number(this.value);
    if (!Number.isInteger(parsed)) return;
    state.booksPerClub = Math.max(1, Math.min(state.titles.length, parsed));
    this.value = state.booksPerClub;

    if (state.lastAssignment) {
      resetAssignmentOutputViews('Assignment settings changed. Rebuild the schedule to apply the new rules.', true);
    }

    updateStats();
    saveState();
  });

  document.getElementById('monthsPerBookInput').addEventListener('input', function onMonthsChange() {
    const parsed = Number(this.value);
    if (!Number.isInteger(parsed)) return;
    state.monthsPerBook = parsed;
    clampMonthsPerBook();

    if (state.lastAssignment) {
      resetAssignmentOutputViews('Assignment settings changed. Rebuild the schedule to apply the new rules.', true);
    }

    saveState();
  });

  document.getElementById('reassignmentMonthsInput').addEventListener('input', function onReassignmentMonthsChange() {
    const parsed = Number(this.value);
    if (!Number.isInteger(parsed)) return;
    state.reassignmentMonths = parsed;
    clampReassignmentMonths();

    if (state.lastAssignment) {
      resetAssignmentOutputViews('Assignment settings changed. Rebuild the schedule to apply the new rules.', true);
    }

    saveState();
  });

  document.getElementById('assignmentStartMonthInput').addEventListener('change', function onStartMonthChange() {
    state.assignmentStartMonth = normalizeAssignmentStartMonth(this.value);
    syncAssignmentStartMonthInput();

    if (state.lastAssignment) {
      resetAssignmentOutputViews('Assignment settings changed. Rebuild the schedule to apply the new rules.', true);
    }

    saveState();
  });

  document.getElementById('compactFilterMode').addEventListener('change', function onCompactModeChange() {
    state.compactFilterMode = this.value === 'club' ? 'club' : 'title';
    syncCompactInterrogationControls();
    renderCompactInterrogationView(state.lastAssignment);
    saveState();
    requestNotifyParentFrameHeight(true, 50);
  });

  document.getElementById('preferenceQtyInput').addEventListener('input', function onPreferenceQtyChange() {
    const parsed = Number(this.value);
    if (!Number.isInteger(parsed)) return;

    state.preferenceQty = parsed;
    clampPreferenceQtyToTitleCount();

    resetAssignmentOutputViews('Preference scale changed. Rebuild the schedule to refresh overlays and results.', true);
    renderPreferencesMatrix();
    saveState();
  });
}

async function init() {
  loadState();
  await loadBookClubTitleCatalogue();

  if (!state.assignmentStartMonth) {
    state.assignmentStartMonth = getTodayYearMonth();
  }
  state.assignmentStartDate = normalizeAssignmentStartDate(state.assignmentStartMonth);

  clampPreferenceQtyToTitleCount();
  clampBooksPerClubToTitleCount();
  clampMonthsPerBook();
  clampReassignmentMonths();
  syncAssignmentStartMonthInput();
  syncCompactInterrogationControls();

  syncPlanControls();
  renderPreferencesMatrix();
  updateStats();
  wireEvents();
  await loadBookClubPlans();

  renderCompactInterrogationView(null, 'Run assignment, then choose Book or Club to render all compact timelines.');

  if (state.lastAssignment) {
    renderPlanScheduleCalendar(state.lastAssignment);
    renderAssignmentCards(state.lastAssignment);
    renderCompactInterrogationView(state.lastAssignment);
  } else {
    renderPlanScheduleCalendar(null);
  }

  setGlobalStatus('Manage assignments in the Plan calendar; adjust rules and rebuild the schedule below.', false);
  setPreferencesStatus(state.bookClubTitlesLoaded
    ? (state.bookClubTitles.length
      ? 'Enter preferences in the matrix: titles as rows, clubs as columns.'
      : 'No titles are currently assigned to the BOOKCLUB collection.')
    : 'Unable to load BOOKCLUB titles. New title selections are unavailable; reload the page to retry.',
  !state.bookClubTitlesLoaded || state.bookClubTitles.length === 0);
  setPlanStatus(state.bookClubTitlesLoaded
    ? 'Create or load a plan to save your work.'
    : 'Unable to load BOOKCLUB titles. Existing assignments remain available, but new title selections are unavailable.',
  !state.bookClubTitlesLoaded);
}

function setupResizeObservers() {
  if (typeof ResizeObserver === 'undefined') return;

  const frameResizeObserver = new ResizeObserver(() => {
    requestNotifyParentFrameHeight(false, 20);
  });

  const sectionEl = document.querySelector('.section');
  if (sectionEl) frameResizeObserver.observe(sectionEl);

  const assignmentCardsEl = document.getElementById('assignmentCards');
  if (assignmentCardsEl) frameResizeObserver.observe(assignmentCardsEl);

  const compactGridEl = document.getElementById('compactInterrogationGrid');
  if (compactGridEl) frameResizeObserver.observe(compactGridEl);
}

window.addEventListener('resize', () => {
  requestNotifyParentFrameHeight(true, 50);
});

window.addEventListener('message', (event) => {
  const data = event.data;
  if (!data) return;
  if (data.type === 'request-frame-resize' || data.type === 'section-activated' || data.type === 'theme-change') {
    requestNotifyParentFrameHeight(true, 50);
  }
});

document.addEventListener('DOMContentLoaded', () => {
  setupResizeObservers();
  window.addEventListener('load', () => {
    requestNotifyParentFrameHeight(true, 50);
  });
  init();
  requestNotifyParentFrameHeight(true, 200);
});
