// Library Capacity Visualisation — floor-plan heat-map overlay

let collectionsData  = [];
let groupSummaries   = [];
let itemCountMode    = 'on_shelf';
let lastReportedFrameHeight = 0;
let shelfViewMode    = 'interleaved'; // 'interleaved' | 'ordered'
let hoveredGroupName = null;
let hoveredRect      = null;
let hoveredShelfSideKey = null;
let activeLibrary    = '';
let activeShelfZones = [];
let zoomLevel        = 1;
let panX             = 0;
let panY             = 0;
let isPanningFloor   = false;
let floorPanStartX   = 0;
let floorPanStartY   = 0;
let floorPanOriginX  = 0;
let floorPanOriginY  = 0;

const MIN_ZOOM_LEVEL = 1;
const MAX_ZOOM_LEVEL = 4;
const ZOOM_STEP      = 1.15;
const FLOOR_VIEWPORT_GUTTER_PX = 24;

// -- Edit-mode state ----------------------------------------------------------
let isEditMode          = false;
let editSelectedZoneIdx  = 0;
let editSelectedShelfIdx = 0;
let editDragState        = null;
// editDragState: { type:'move'|'resize', handle:null|'nw'|'ne'|'sw'|'se'|'n'|'s'|'e'|'w',
//                  startXPct, startYPct, origRect }

// -- Side-view shelf editor state ---------------------------------------------
let sideViewSelectedBayIdx = null;  // index of bay currently selected in the side-view canvas
let sideViewSelectedBaySide = 'front';
let _shelfSvHitAreas       = [];    // hit-testable regions drawn on the side-view canvas
let _shelfSvShelfIdx       = 0;     // which shelf is currently rendered in the side view

// -----------------------------------------------------------------------------
// Collection → group mapping (keep in sync with library-collection-capacity.js)
// -----------------------------------------------------------------------------
const COLLECTION_GROUP_MAP = {
  // All Adult Fiction Collections
  'A-FICTION':              'All Adult Fiction Collections',
  'Adult Fiction':          'All Adult Fiction Collections',
  'Action & Adventure':     'All Adult Fiction Collections',
  'Crime & Thriller':       'All Adult Fiction Collections',
  'Historical Fiction':     'All Adult Fiction Collections',
  'Horror':                 'All Adult Fiction Collections',
  'Literature & Classics':  'All Adult Fiction Collections',
  'Romance Fiction':        'All Adult Fiction Collections',
  'Science Fiction & Fantasy': 'All Adult Fiction Collections',
  'CRIM-MYST':              'All Adult Fiction Collections',
  'ROMANCE':                'All Adult Fiction Collections',
  'SCIFI-FAN':              'All Adult Fiction Collections',
  'HISTORICAL':             'All Adult Fiction Collections',
  'ACTION':                 'All Adult Fiction Collections',
  'LIT-CLASS':              'All Adult Fiction Collections',
  'HORROR':                 'All Adult Fiction Collections',

  // All Adult Non-Fiction Collections
  'Arts & Craft':           'All Adult Non-Fiction Collections',
  'Biographies':            'All Adult Non-Fiction Collections',
  'Business':               'All Adult Non-Fiction Collections',
  'Society & Culture':      'All Adult Non-Fiction Collections',
  'Cooking':                'All Adult Non-Fiction Collections',
  'Health & Wellness':      'All Adult Non-Fiction Collections',
  'History':                'All Adult Non-Fiction Collections',
  'Home & Garden':          'All Adult Non-Fiction Collections',
  'Writing & Essays':       'All Adult Non-Fiction Collections',
  'Parenting':              'All Adult Non-Fiction Collections',
  'Science & Technology':   'All Adult Non-Fiction Collections',
  'Travel':                 'All Adult Non-Fiction Collections',
  'True Crime':             'All Adult Non-Fiction Collections',
  'BIOGRAPHY':              'All Adult Non-Fiction Collections',
  'HEALTH':                 'All Adult Non-Fiction Collections',
  'NONFICTION':             'All Adult Non-Fiction Collections',
  'FOOD-COOK':              'All Adult Non-Fiction Collections',
  'CULT-SOC':               'All Adult Non-Fiction Collections',
  'ARTS-MAKE':              'All Adult Non-Fiction Collections',
  'SCI-TECH':               'All Adult Non-Fiction Collections',
  'TRAV-LEIS':              'All Adult Non-Fiction Collections',
  'HOUSEGARDN':             'All Adult Non-Fiction Collections',
  'BUS-EMPLOY':             'All Adult Non-Fiction Collections',
  'PARENT-EDU':             'All Adult Non-Fiction Collections',
  'REFERENCE':              'All Adult Non-Fiction Collections',
  'NF-LIT-CL':              'All Adult Non-Fiction Collections',
  'TRUECRIME':              'All Adult Non-Fiction Collections',
  'HISTORY':                'All Adult Non-Fiction Collections',

  // All Junior Collections
  'Boardbook':              'All Junior Collections',
  'Junior DVD':             'All Junior Collections',
  'Early Readers':          'All Junior Collections',
  'Junior Fiction':         'All Junior Collections',
  'Junior Graphic':         'All Junior Collections',
  'Junior Non-Fiction':     'All Junior Collections',
  'Picture books':          'All Junior Collections',
  'J-PICBK':                'All Junior Collections',
  'J-FICTION':              'All Junior Collections',
  'J-EASY':                 'All Junior Collections',
  'J-NONFIC':               'All Junior Collections',
  'BOARDBK-NH':             'All Junior Collections',
  'J-GRAPHIC':              'All Junior Collections',
  'J-DVD':                  'All Junior Collections',
  'J-LOTE':                 'All Junior Collections',
  'J-AUDIO-BK':             'All Junior Collections',

  // All Language Collections
  'TURKISH':                'All Language Collections',
  'ESL':                    'All Language Collections',
  'SINHALESE':              'All Language Collections',
  'PANJABI':                'All Language Collections',
  'HINDI':                  'All Language Collections',
  'ARABIC':                 'All Language Collections',
  'TAMIL':                  'All Language Collections',
  'ITALIAN':                'All Language Collections',
  'CHINESE':                'All Language Collections',
  'URDU':                   'All Language Collections',
  'GREEK':                  'All Language Collections',
  'VIETNAMESE':             'All Language Collections',

  // All Teen Collections
  'T-FICTION':              'All Teen Collections',
  'T-GRAPHIC':              'All Teen Collections',
  'VCE':                    'All Teen Collections',

  // Other
  'DVD':                    'Other',
  'LARGEPRINT':             'Other',
  'AUDIO-BOOK':             'Other',
  'MAGAZINE':               'Other',
  'AD-GRAPHIC':             'Other',
};

// -----------------------------------------------------------------------------
// Reverse map: group name → array of readable collection labels.
// Prefers human-readable names (e.g. "Junior Fiction") over short codes (e.g. "J-FICTION").
// -----------------------------------------------------------------------------
const GROUP_COLLECTIONS_MAP = (() => {
  const isCode = (s) => /^[A-Z0-9-]+$/.test(s);
  const map = new Map();
  for (const [label, group] of Object.entries(COLLECTION_GROUP_MAP)) {
    if (!map.has(group)) map.set(group, { readable: [], codes: [] });
    const bucket = map.get(group);
    (isCode(label) ? bucket.codes : bucket.readable).push(label);
  }
  const result = {};
  for (const [group, { readable, codes }] of map.entries()) {
    result[group] = readable.length > 0 ? readable : codes;
  }
  return result;
})();

// -----------------------------------------------------------------------------
// Default shelf zones — fallback for libraries without a specific config.
// Use "Edit Zones" mode on the page to calibrate positions visually, then
// paste the copied JSON into the relevant LIBRARY_FLOOR_CONFIGS entry.
//
// Coordinates are PERCENTAGES of the floor-plan image:
//   x  — left edge  (% of image width)    w  — width  (% of image width)
//   y  — top  edge  (% of image height)   h  — height (% of image height)
// -----------------------------------------------------------------------------
const DEFAULT_FLOOR_PLAN_URL = '/library-floor.png';

const DEFAULT_SHELF_ZONES = [
  {
    groupName: 'All Adult Fiction Collections',
    label:     'Fiction',
    // Six back-to-back shelf rows running vertically across the top area
    rects: [
      { x: 18,   y: 7.5, w: 5.5, h: 37 },
      { x: 25.5, y: 7.5, w: 5.5, h: 37 },
      { x: 33,   y: 7.5, w: 5.5, h: 37 },
      { x: 40.5, y: 7.5, w: 5.5, h: 37 },
      { x: 48,   y: 7.5, w: 5.5, h: 37 },
      { x: 55.5, y: 7.5, w: 5.5, h: 37 },
    ],
  },
  {
    groupName: 'All Adult Non-Fiction Collections',
    label:     'Non-Fiction',
    rects: [
      // Left-wall horizontal shelves
      { x: 2, y: 29,   w: 12, h: 3.5 },
      { x: 2, y: 35.5, w: 12, h: 3.5 },
      { x: 2, y: 42,   w: 12, h: 3.5 },
      { x: 2, y: 48.5, w: 12, h: 3.5 },
      { x: 2, y: 55,   w: 12, h: 3.5 },
      // Right-side horizontal shelves
      { x: 57, y: 28,   w: 17, h: 3.5 },
      { x: 57, y: 34.5, w: 17, h: 3.5 },
      { x: 57, y: 41,   w: 17, h: 3.5 },
      { x: 57, y: 47.5, w: 17, h: 3.5 },
      { x: 57, y: 54,   w: 17, h: 3.5 },
      { x: 57, y: 60.5, w: 17, h: 3.5 },
      // Reference rows (centre, lower area)
      { x: 19,   y: 53, w: 5.5, h: 14 },
      { x: 26.5, y: 53, w: 5.5, h: 14 },
      { x: 34,   y: 53, w: 5.5, h: 14 },
      { x: 41.5, y: 53, w: 5.5, h: 14 },
    ],
  },
  {
    groupName: 'All Junior Collections',
    label:     'Junior',
    // Children's area — bottom-left corner
    rects: [
      { x: 3, y: 70, w: 13.5, h: 5 },
      { x: 3, y: 77, w: 13.5, h: 5 },
      { x: 3, y: 84, w: 13.5, h: 5 },
    ],
  },
  {
    groupName: 'All Teen Collections',
    label:     'Teen',
    // Teen shelves — adjacent to Junior area
    rects: [
      { x: 19, y: 71, w: 11, h: 5 },
      { x: 19, y: 78, w: 11, h: 5 },
    ],
  },
  {
    groupName: 'All Language Collections',
    label:     'Languages',
    // Language shelf — below left-wall Non-Fiction
    rects: [
      { x: 2, y: 61.5, w: 12, h: 3.5 },
    ],
  },
  {
    groupName: 'Other',
    label:     'Other',
    // AV / Large-print / Magazines — below right-side Non-Fiction
    rects: [
      { x: 57, y: 67,   w: 17, h: 4 },
      { x: 57, y: 73.5, w: 17, h: 4 },
    ],
  },
];

// -----------------------------------------------------------------------------
// Per-library floor plan + zone configuration
//
// Add an entry keyed by the exact library code (as it appears in the database)
// for each library that has its own floor plan image.  Libraries not listed
// fall back to DEFAULT_FLOOR_PLAN_URL + DEFAULT_SHELF_ZONES.
//
// Floor plan images go in  public/floor-plans/
// Zone coordinates are %  — use "Edit Zones" to calibrate visually.
// -----------------------------------------------------------------------------
const LIBRARY_FLOOR_CONFIGS = {
  'Craigieburn Library': {
    floorPlanUrl: '/floor-plans/craigieburn.png',
    scaleM: { w: 50, h: 40 },   // estimated floor plan dimensions in metres — adjust as needed
    // Starter positions match the coloured Craigieburn floor plan.
    // Refine using Edit Zones once craigieburn.png is in place.
    shelfZones: [
  {
"groupName": "All Adult Fiction Collections",
"label": "Fiction",
"rects": [
{
"x": 49.8,
"y": 49.8,
"w": 2.1,
"h": 18
},
{
"x": 54.9,
"y": 50,
"w": 2.4,
"h": 17.9
},
{
"x": 60.2,
"y": 49.7,
"w": 2.5,
"h": 18
},
{
"x": 65.4,
"y": 50,
"w": 2.4,
"h": 17.9
},
{
"x": 70,
"y": 50.1,
"w": 2.5,
"h": 17.6
},
{
"x": 74.3,
"y": 50.3,
"w": 2.6,
"h": 17.3
}
]
},
  {
    "groupName": "All Adult Non-Fiction Collections",
    "label": "Non-Fiction",
    "rects": [
      {
        "x": 3.8,
        "y": 31.6,
        "w": 14.4,
        "h": 4.7
      },
      {
        "x": 3,
        "y": 37.9,
        "w": 16.2,
        "h": 4.3
      },
      {
        "x": 3.5,
        "y": 44.6,
        "w": 16.3,
        "h": 4.5
      },
      {
        "x": 2.6,
        "y": 52.1,
        "w": 16.8,
        "h": 4.3
      },
      {
        "x": 3.1,
        "y": 59.2,
        "w": 16.3,
        "h": 3.5
      },
      {
        "x": 65.4,
        "y": 32,
        "w": 13.1,
        "h": 3.5
      },
      {
        "x": 64.5,
        "y": 38.1,
        "w": 14.6,
        "h": 3.5
      },
      {
        "x": 64.3,
        "y": 45.2,
        "w": 14.6,
        "h": 3.5
      },
      {
        "x": 63.7,
        "y": 52.3,
        "w": 15.6,
        "h": 3.5
      },
      {
        "x": 64.1,
        "y": 59.4,
        "w": 14.4,
        "h": 3.5
      },
      {
        "x": 66,
        "y": 8,
        "w": 12.7,
        "h": 3.3
      },
      {
        "x": 26.2,
        "y": 40.1,
        "w": 3.1,
        "h": 19.4
      },
      {
        "x": 33,
        "y": 39.7,
        "w": 2.9,
        "h": 20.4
      },
      {
        "x": 40.6,
        "y": 39.3,
        "w": 2.3,
        "h": 21
      },
      {
        "x": 46.4,
        "y": 39.5,
        "w": 4.1,
        "h": 20.4
      }
    ]
  },
  {
    "groupName": "All Junior Collections",
    "label": "Junior",
    "rects": [
      {
        "x": 53.5,
        "y": 40,
        "w": 3.7,
        "h": 20.5
      },
      {
        "x": 22,
        "y": 68.8,
        "w": 1.9,
        "h": 11.2
      },
      {
        "x": 3,
        "y": 84,
        "w": 13.5,
        "h": 5
      }
    ]
  },
  {
    "groupName": "All Teen Collections",
    "label": "Teen",
    "rects": [
      {
        "x": 67.1,
        "y": 13.5,
        "w": 11,
        "h": 5
      },
      {
        "x": 67,
        "y": 22.1,
        "w": 11,
        "h": 5
      }
    ]
  },
  {
    "groupName": "All Language Collections",
    "label": "Languages",
    "rects": [
      {
        "x": 6.3,
        "y": 68.1,
        "w": 9.3,
        "h": 3.5
      }
    ]
  },
  {
    "groupName": "Other",
    "label": "Other",
    "rects": [
      {
        "x": 4.5,
        "y": 5.6,
        "w": 13,
        "h": 3.8
      },
      {
        "x": 4,
        "y": 26.6,
        "w": 13.3,
        "h": 3.6
      }
    ]
  }
]
,
  },

  'Broadmeadows Library': {
    floorPlanUrl: '/floor-plans/broadmeadows.png',
    scaleM: { w: 30.5, h: 24.5 },   // calibrated: 22.2×17.8 gave 69.4 m total; scaled by 95.4/69.4 ≈ 1.375
    // Starter positions based on the Broadmeadows wireframe floor plan.
    // Refine using Edit Zones once broadmeadows.png is in place.
    shelfZones: [
{
"groupName": "All Adult Fiction Collections",
"label": "Fiction",
"rects": [
{
"x": 49.8,
"y": 49.8,
"w": 2.1,
"h": 18,
"rows": 5
},
{
"x": 54.9,
"y": 50,
"w": 2.4,
"h": 17.9,
"rows": 5
},
{
"x": 60.2,
"y": 49.7,
"w": 2.5,
"h": 18,
"rows": 5
},
{
"x": 65.4,
"y": 50,
"w": 2.4,
"h": 17.9,
"rows": 5
},
{
"x": 70,
"y": 50.1,
"w": 2.5,
"h": 17.6,
"rows": 5
},
{
"x": 74.3,
"y": 50.3,
"w": 2.6,
"h": 17.3,
"rows": 5
}
]
},
{
"groupName": "All Adult Non-Fiction Collections",
"label": "Non-Fiction",
"rects": [
{
"x": 53.9,
"y": 73.3,
"w": 2.6,
"h": 19.3,
"rows": 5
},
{
"x": 58.6,
"y": 73.2,
"w": 2.7,
"h": 19.3,
"rows": 5
},
{
"x": 63.6,
"y": 78.5,
"w": 2.8,
"h": 13.7,
"rows": 5
},
{
"x": 68.2,
"y": 78.8,
"w": 2.9,
"h": 13.5,
"rows": 5
},
{
"x": 26.7,
"y": 64.3,
"w": 18.5,
"h": 1.4,
"rows": 5
}
]
},
{
"groupName": "All Junior Collections",
"label": "Junior",
"rects": [
{
"x": 68.5,
"y": 23.2,
"w": 24.6,
"h": 2,
"rows": 4
},
{
"x": 76.3,
"y": 28.1,
"w": 16.5,
"h": 1.8,
"rows": 4
},
{
"x": 76,
"y": 33,
"w": 16.9,
"h": 2,
"rows": 4
},
{
"x": 76.4,
"y": 37.5,
"w": 16.4,
"h": 1.7,
"rows": 4
},
{
"x": 76.3,
"y": 41.7,
"w": 16.6,
"h": 2,
"rows": 4
},
{
"x": 67.8,
"y": 18.3,
"w": 29.3,
"h": 1.8,
"rows": 4
},
{
"x": 65.9,
"y": 3.3,
"w": 2.6,
"h": 6.6,
"rows": 4
},
{
"x": 64,
"y": 11.9,
"w": 3.1,
"h": 3.1,
"rows": 4
}
]
},
{
"groupName": "All Teen Collections",
"label": "Teen",
"rects": [
{
"x": 34.7,
"y": 70.9,
"w": 2.3,
"h": 21.8,
"rows": 4
}
]
},
{
"groupName": "All Language Collections",
"label": "Languages",
"rects": [
{
"x": 81.9,
"y": 50.9,
"w": 13.3,
"h": 2.4,
"rows": 5
},
{
"x": 81.6,
"y": 56.2,
"w": 14.8,
"h": 2.2,
"rows": 5
},
{
"x": 82.1,
"y": 61.3,
"w": 13.7,
"h": 2.4,
"rows": 5
}
]
},
{
"groupName": "Other",
"label": "Other",
"rects": [
{
"x": 5.3,
"y": 5.1,
"w": 23.8,
"h": 6.1,
"rows": 4
}
]
}
],
  },
};

// Estimated real-world dimensions of each floor plan image (metres).
// Used to derive individual bay shelf lengths from rect percentage coordinates.
// Adjust scaleM per library (or DEFAULT_FLOOR_SCALE_M) once you know the actual scale.
const DEFAULT_FLOOR_SCALE_M = { w: 50, h: 40 };
const FIXED_BAY_WIDTH_M = 0.9;
const FIXED_BAY_DEPTH_M = 0.45;
const MAX_BAY_DEPTH_ROWS = 2;
const MIN_BAY_COUNT = 1;
const DISPLAY_BOOKS_PER_ROW = 6;    // face-out display rows hold at most this many books
const DISPLAY_EQUIV_SPINE_WIDTH_M = 0.028; // fixed metre-equivalent per displayed item (28mm)

// Default row counts per collection group — applied to any LIBRARY_FLOOR_CONFIGS zone without an explicit rows field.
const ZONE_DEFAULT_ROWS = {
  'All Adult Fiction Collections':     5,
  'All Adult Non-Fiction Collections': 5,
  'All Junior Collections':            4,
  'All Teen Collections':              4,
  'All Language Collections':          5,
  'Other':                             4,
};

// Patch r.rows on old-format source data (rects arrays) so migration can read it.
(function patchZoneRows() {
  const allZones = [
    ...Object.values(LIBRARY_FLOOR_CONFIGS).flatMap((cfg) => cfg.shelfZones || []),
    ...DEFAULT_SHELF_ZONES,
  ];
  for (const zone of allZones) {
    const defaultRows = ZONE_DEFAULT_ROWS[zone.groupName] || 5;
    for (const r of (zone.rects || [])) {
      if (r.rows == null) r.rows = defaultRows;
    }
  }
}());

// -----------------------------------------------------------------------------
// Shelf helpers — v2 data model  (Group → Shelves → Bays → Rows)
// -----------------------------------------------------------------------------
function getActiveFloorScale() {
  return (LIBRARY_FLOOR_CONFIGS[activeLibrary] || {}).scaleM || DEFAULT_FLOOR_SCALE_M;
}

function getShelfLengthM(shelf, scaleM = getActiveFloorScale()) {
  if (!shelf) return 0;
  const wM = (Number(shelf.w) / 100) * scaleM.w;
  const hM = (Number(shelf.h) / 100) * scaleM.h;
  return Math.max(wM, hM);
}

function getShelfDominantAxis(shelf, scaleM = getActiveFloorScale()) {
  if (!shelf) return 'w';
  const wM = (Number(shelf.w) / 100) * scaleM.w;
  const hM = (Number(shelf.h) / 100) * scaleM.h;
  return wM >= hM ? 'w' : 'h';
}

function getShelfLengthPctForAxis(lengthM, axis, scaleM = getActiveFloorScale()) {
  if (axis === 'h') return (lengthM / scaleM.h) * 100;
  return (lengthM / scaleM.w) * 100;
}

function getShelfDepthAxis(shelf, scaleM = getActiveFloorScale()) {
  return getShelfDominantAxis(shelf, scaleM) === 'w' ? 'h' : 'w';
}

function getShelfDepthM(shelf, scaleM = getActiveFloorScale()) {
  if (!shelf) return FIXED_BAY_DEPTH_M * 2;
  const wM = (Number(shelf.w) / 100) * scaleM.w;
  const hM = (Number(shelf.h) / 100) * scaleM.h;
  return Math.min(wM, hM);
}

function getSnappedDepthRowsFromM(depthM) {
  return depthM >= (FIXED_BAY_DEPTH_M * MAX_BAY_DEPTH_ROWS) ? 2 : 1;
}

function getSnappedDepthM(depthM) {
  return getSnappedDepthRowsFromM(depthM) * FIXED_BAY_DEPTH_M;
}

function getShelfDepthRows(shelf) {
  if (!shelf) return 1;
  const depthRows = Number(shelf.depthRows);
  if (depthRows === 2) return 2;
  return 1;
}

function snapShelfLengthM(lengthM) {
  const snapped = Math.round(lengthM / FIXED_BAY_WIDTH_M) * FIXED_BAY_WIDTH_M;
  return Math.max(FIXED_BAY_WIDTH_M, snapped);
}

function getAutoBayCountForShelf(shelf, scaleM = getActiveFloorScale()) {
  const lenM = getShelfLengthM(shelf, scaleM);
  const snappedM = snapShelfLengthM(lenM);
  return Math.max(MIN_BAY_COUNT, Math.round(snappedM / FIXED_BAY_WIDTH_M));
}

function getShelfBayMode(shelf) {
  const mode = shelf && shelf.bayMode;
  return mode === 'auto' || mode === 'manual' ? mode : 'legacy';
}

function createDefaultBay(zoneGroupName, rowsHint) {
  const defaultRows = Number.isFinite(rowsHint)
    ? Math.max(1, Math.round(rowsHint))
    : (ZONE_DEFAULT_ROWS[zoneGroupName] || 5);
  return {
    rows: defaultRows,
    collections: [],
    displayRows: [],
    sides: {
      front: { rows: defaultRows, collections: [], displayRows: [] },
      back: { rows: defaultRows, collections: [], displayRows: [] },
    },
  };
}

function getShelfKind(shelf) {
  return shelf && shelf.kind === 'connected-dual' ? 'connected-dual' : 'legacy';
}

function isConnectedDualShelf(shelf) {
  return getShelfKind(shelf) === 'connected-dual';
}

function createConnectedDualShelf(zoneGroupName, rowsHint) {
  const defaultRows = Number.isFinite(rowsHint)
    ? Math.max(1, Math.round(rowsHint))
    : (ZONE_DEFAULT_ROWS[zoneGroupName] || 5);
  return {
    kind: 'connected-dual',
    bayMode: 'auto',
    depthRows: 2,
    bays: [
      createDefaultBay(zoneGroupName, defaultRows),
      createDefaultBay(zoneGroupName, defaultRows),
      createDefaultBay(zoneGroupName, defaultRows),
    ],
  };
}

function sanitizeBayDisplayRows(bay) {
  const rowCount = Math.max(1, bay.rows || 5);
  if (!Array.isArray(bay.displayRows)) {
    bay.displayRows = [];
    return;
  }
  bay.displayRows = bay.displayRows
    .filter((i) => Number.isInteger(i) && i >= 0 && i < rowCount)
    .sort((a, b) => a - b);
}

function getBaySideForEditing(bay, sideKey = 'front', zoneGroupName = 'Other') {
  if (!bay) return null;
  if (!bay.sides || typeof bay.sides !== 'object') {
    const defaultRows = Math.max(1, bay.rows || (ZONE_DEFAULT_ROWS[zoneGroupName] || 5));
    bay.sides = {
      front: {
        rows: defaultRows,
        collections: Array.isArray(bay.collections) ? [...bay.collections] : [],
        displayRows: Array.isArray(bay.displayRows) ? [...bay.displayRows] : [],
      },
      back: {
        rows: defaultRows,
        collections: [],
        displayRows: [],
      },
    };
  }
  if (!bay.sides.front) {
    const defaultRows = Math.max(1, bay.rows || (ZONE_DEFAULT_ROWS[zoneGroupName] || 5));
    bay.sides.front = { rows: defaultRows, collections: [], displayRows: [] };
  }
  if (!bay.sides.back) {
    const defaultRows = Math.max(1, bay.sides.front.rows || (ZONE_DEFAULT_ROWS[zoneGroupName] || 5));
    bay.sides.back = { rows: defaultRows, collections: [], displayRows: [] };
  }
  const side = sideKey === 'back' ? bay.sides.back : bay.sides.front;
  side.rows = Math.max(1, side.rows || (ZONE_DEFAULT_ROWS[zoneGroupName] || 5));
  if (!Array.isArray(side.collections)) side.collections = [];
  sanitizeBayDisplayRows(side);

  // Mirror front into legacy top-level fields for backward compatibility.
  bay.rows = bay.sides.front.rows;
  bay.collections = [...bay.sides.front.collections];
  bay.displayRows = [...bay.sides.front.displayRows];
  return side;
}

function getActiveBaySideKeys(shelf) {
  return getShelfDepthRows(shelf) === 2 ? ['front', 'back'] : ['front'];
}

function getShelfDirection(shelf) {
  return shelf && shelf.direction === 'reverse' ? 'reverse' : 'forward';
}

function getShelfVisualBayIndices(shelf) {
  const bays = shelf && Array.isArray(shelf.bays) ? shelf.bays : [];
  const indices = bays.map((_, idx) => idx);
  return getShelfDirection(shelf) === 'reverse' ? indices.reverse() : indices;
}

function getBayVisualNumber(shelf, bayIdx) {
  const bayCount = shelf && Array.isArray(shelf.bays) ? shelf.bays.length : 0;
  if (bayCount <= 0) return 1;
  if (!Number.isInteger(bayIdx) || bayIdx < 0 || bayIdx >= bayCount) return 1;
  return getShelfDirection(shelf) === 'reverse' ? (bayCount - bayIdx) : (bayIdx + 1);
}

function getShelfTopDownBayIndices(shelf, dominantAxis) {
  const bays = shelf && Array.isArray(shelf.bays) ? shelf.bays : [];
  const indices = bays.map((_, idx) => idx);
  if (getShelfDirection(shelf) !== 'reverse') return indices;
  // In top-down renderings, vertical shelves should stay top->bottom.
  if (dominantAxis === 'h') return indices;
  return indices.reverse();
}

function getShelfCellEntries(shelf, zoneGroupName, options = {}) {
  const entries = [];
  const sideKeys = getActiveBaySideKeys(shelf);
  const bays = shelf && Array.isArray(shelf.bays) ? shelf.bays : [];
  const orderedBayIndices = options.visualOrder
    ? getShelfVisualBayIndices(shelf)
    : bays.map((_, idx) => idx);
  for (let pos = 0; pos < orderedBayIndices.length; pos++) {
    const bi = orderedBayIndices[pos];
    const bay = bays[bi];
    for (const sideKey of sideKeys) {
      const cell = getBaySideForEditing(bay, sideKey, zoneGroupName);
      entries.push({ bayIdx: bi, sideKey, bay, cell, visualPos: pos });
    }
  }
  return entries;
}

function syncShelfDepthRowsFromGeometry(shelf, zoneGroupName, scaleM = getActiveFloorScale()) {
  if (!shelf) return;
  const snappedDepthRows = getSnappedDepthRowsFromM(getShelfDepthM(shelf, scaleM));
  shelf.depthRows = snappedDepthRows;
  for (const bay of (shelf.bays || [])) {
    getBaySideForEditing(bay, 'front', zoneGroupName);
    getBaySideForEditing(bay, 'back', zoneGroupName);
  }
}

function syncShelfBaysFromGeometry(shelf, zoneGroupName, options = {}) {
  if (!shelf) return;
  const mode = getShelfBayMode(shelf);
  const force = !!options.force;
  if (!force && mode !== 'auto') return;

  const targetBayCount = getAutoBayCountForShelf(shelf, options.scaleM || getActiveFloorScale());
  const existing = Array.isArray(shelf.bays) ? shelf.bays : [];
  const avgRows = existing.length > 0
    ? existing.reduce((sum, b) => sum + (b.rows || 5), 0) / existing.length
    : (ZONE_DEFAULT_ROWS[zoneGroupName] || 5);

  const nextBays = [];
  for (let i = 0; i < targetBayCount; i++) {
    if (existing[i]) {
      const b = existing[i];
      getBaySideForEditing(b, 'front', zoneGroupName);
      getBaySideForEditing(b, 'back', zoneGroupName);
      nextBays.push(b);
    } else {
      nextBays.push(createDefaultBay(zoneGroupName, avgRows));
    }
  }
  shelf.bays = nextBays;
  shelf.bayMode = 'auto';
}

function applySnappedShelfLength(shelf, handle, zoneGroupName, scaleM = getActiveFloorScale()) {
  if (!shelf) return null;

  const axis = getShelfDominantAxis(shelf, scaleM);
  const depthAxis = getShelfDepthAxis(shelf, scaleM);
  const snappedLenM = snapShelfLengthM(getShelfLengthM(shelf, scaleM));
  const snappedLenPctRaw = getShelfLengthPctForAxis(snappedLenM, axis, scaleM);
  const snappedDepthM = getSnappedDepthM(getShelfDepthM(shelf, scaleM));
  const snappedDepthPctRaw = getShelfLengthPctForAxis(snappedDepthM, depthAxis, scaleM);

  if (axis === 'w') {
    const rightEdge = shelf.x + shelf.w;
    const anchorRight = typeof handle === 'string' && handle.includes('w') && !handle.includes('e');
    shelf.w = Math.max(0.1, Math.min(100, snappedLenPctRaw));
    if (anchorRight) shelf.x = rightEdge - shelf.w;
    shelf.x = Math.max(0, Math.min(100 - shelf.w, shelf.x));
  } else {
    const bottomEdge = shelf.y + shelf.h;
    const anchorBottom = typeof handle === 'string' && handle.includes('n') && !handle.includes('s');
    shelf.h = Math.max(0.1, Math.min(100, snappedLenPctRaw));
    if (anchorBottom) shelf.y = bottomEdge - shelf.h;
    shelf.y = Math.max(0, Math.min(100 - shelf.h, shelf.y));
  }

  // Snap depth on the minor axis to either 0.45m (single row) or 0.9m (double row).
  if (depthAxis === 'w') {
    const rightEdge = shelf.x + shelf.w;
    const anchorRight = typeof handle === 'string' && handle.includes('w') && !handle.includes('e');
    shelf.w = Math.max(0.1, Math.min(100, snappedDepthPctRaw));
    if (anchorRight) shelf.x = rightEdge - shelf.w;
    shelf.x = Math.max(0, Math.min(100 - shelf.w, shelf.x));
  } else {
    const bottomEdge = shelf.y + shelf.h;
    const anchorBottom = typeof handle === 'string' && handle.includes('n') && !handle.includes('s');
    shelf.h = Math.max(0.1, Math.min(100, snappedDepthPctRaw));
    if (anchorBottom) shelf.y = bottomEdge - shelf.h;
    shelf.y = Math.max(0, Math.min(100 - shelf.h, shelf.y));
  }

  shelf.x = parseFloat(shelf.x.toFixed(1));
  shelf.y = parseFloat(shelf.y.toFixed(1));
  shelf.w = parseFloat(shelf.w.toFixed(1));
  shelf.h = parseFloat(shelf.h.toFixed(1));

  syncShelfDepthRowsFromGeometry(shelf, zoneGroupName, scaleM);

  const mode = getShelfBayMode(shelf);
  if (mode !== 'manual') {
    syncShelfBaysFromGeometry(shelf, zoneGroupName, { force: true, scaleM });
  }

  return {
    snappedLenM,
    snappedDepthM,
    depthRows: getShelfDepthRows(shelf),
    bayCount: shelfBayCount(shelf),
    mode: getShelfBayMode(shelf),
  };
}

function shelfBayCount(shelf) { return (shelf.bays || []).length || 1; }
function shelfSumRows(shelf) {
  const bays = shelf.bays || [];
  return bays.length > 0 ? bays.reduce((s, b) => s + (b.rows || 5), 0) : 5;
}
function shelfAvgRows(shelf) { return shelfSumRows(shelf) / shelfBayCount(shelf); }

// -- Display-mode row helpers --------------------------------------------------
// A "display row" shows books face-out (cover visible) and holds a fixed
// number of items regardless of bay length.
// Non-display rows are normal spine-out rows.
function bayDisplayRowIndices(bay) { return Array.isArray(bay && bay.displayRows) ? bay.displayRows : []; }
function bayDisplayRowCount(bay)   { return bayDisplayRowIndices(bay).length; }

function getDisplayRowItemsPerRow(bay, bayLenM) {
  return DISPLAY_BOOKS_PER_ROW;
}

function getDisplayRowCapacityM(bay, bayLenM) {
  return DISPLAY_BOOKS_PER_ROW * DISPLAY_EQUIV_SPINE_WIDTH_M;
}

function getBayDisplayCapacityM(bay, bayLenM) {
  return bayDisplayRowCount(bay) * getDisplayRowCapacityM(bay, bayLenM);
}

function getBaySpineCapacityM(bay, bayLenM) {
  const dispCount = bayDisplayRowCount(bay);
  const spineRows = Math.max(0, (bay.rows || 5) - dispCount);
  return spineRows * bayLenM;
}

// Effective drawing capacity for one bay: spine rows contribute bayLenM each;
// display rows each contribute collection-aware face-out capacity.
function bayEffectiveCapM(bay, bayLenM) {
  return getBaySpineCapacityM(bay, bayLenM) + getBayDisplayCapacityM(bay, bayLenM);
}

// Effective drawing capacity for a whole shelf across all its bays.
function shelfEffectiveCapM(shelf, shelfLenM) {
  const bays = shelf.bays || [];
  if (bays.length === 0) return shelfLenM * (shelf.rows || 5); // legacy fallback
  const bayLenM = shelfLenM / bays.length;
  let total = 0;
  const sideKeys = getActiveBaySideKeys(shelf);
  for (const bay of bays) {
    for (const sideKey of sideKeys) {
      const cell = getBaySideForEditing(bay, sideKey);
      total += bayEffectiveCapM(cell, bayLenM);
    }
  }
  return total;
}

// Toggles a row index in/out of a bay's displayRows array.
function toggleRowDisplayMode(shelfIdx, bayIdx, rowIdx, sideKey = sideViewSelectedBaySide) {
  const zone  = activeShelfZones[editSelectedZoneIdx];
  const shelf = zone && zone.shelves[shelfIdx];
  const bay   = shelf && shelf.bays && shelf.bays[bayIdx];
  if (!bay) return;
  const cell = getBaySideForEditing(bay, sideKey, zone.groupName);
  if (!cell) return;
  if (!Array.isArray(cell.displayRows)) cell.displayRows = [];
  const pos = cell.displayRows.indexOf(rowIdx);
  if (pos === -1) {
    cell.displayRows.push(rowIdx);
    cell.displayRows.sort((a, b) => a - b);
  } else {
    cell.displayRows.splice(pos, 1);
  }
  renderFloor();
  updateZoneJsonOutput();
}

// Migrate old-format zones ({ rects: [{x,y,w,h,rows}] }) to v2 ({ shelves: [{…,bays:[]}] }).
// Each old rect becomes a shelf with 3 equal bays inheriting the rect's rows value.
// Idempotent — v2 data (with shelves key) is returned unchanged.
function migrateZonesToV2(zones) {
  if (!Array.isArray(zones)) return [];
  return zones.map((zone) => {
    if (zone.shelves) {
      return {
        ...zone,
        shelves: (zone.shelves || []).map((s) => ({
          ...s,
          direction: getShelfDirection(s),
          kind: getShelfKind(s),
          depthRows: getShelfDepthRows(s),
        })),
      };
    }
    const defaultRows = ZONE_DEFAULT_ROWS[zone.groupName] || 5;
    const shelves = (zone.rects || []).map((r) => ({
      x: r.x, y: r.y, w: r.w, h: r.h,
      direction: 'forward',
      kind: 'legacy',
      bayMode: 'legacy',
      depthRows: 1,
      bays: [
        { rows: r.rows || defaultRows, collections: [], displayRows: [] },
        { rows: r.rows || defaultRows, collections: [], displayRows: [] },
        { rows: r.rows || defaultRows, collections: [], displayRows: [] },
      ],
    }));
    return { groupName: zone.groupName, label: zone.label, shelves };
  });
}

// Deep-copy v2 zones so the editor can mutate activeShelfZones without
// affecting the source constants.
function deepCopyZones(zones) {
  return zones.map((z) => ({
    ...z,
    shelves: (z.shelves || []).map((s) => ({
      ...s,
      direction: getShelfDirection(s),
      kind: getShelfKind(s),
      depthRows: getShelfDepthRows(s),
      bays: (s.bays || []).map((b) => ({
        ...b,
        collections: [...(b.collections || [])],
        displayRows: [...(b.displayRows || [])],
        sides: b.sides
          ? {
              front: {
                rows: b.sides.front?.rows || b.rows || 5,
                collections: [...(b.sides.front?.collections || b.collections || [])],
                displayRows: [...(b.sides.front?.displayRows || b.displayRows || [])],
              },
              back: {
                rows: b.sides.back?.rows || b.rows || 5,
                collections: [...(b.sides.back?.collections || [])],
                displayRows: [...(b.sides.back?.displayRows || [])],
              },
            }
          : undefined,
      })),
    })),
  }));
}

function getLibraryConfig(libraryCode) {
  const cfg = LIBRARY_FLOOR_CONFIGS[libraryCode];
  if (cfg) return { floorPlanUrl: cfg.floorPlanUrl, shelfZones: deepCopyZones(migrateZonesToV2(cfg.shelfZones)) };
  return { floorPlanUrl: DEFAULT_FLOOR_PLAN_URL, shelfZones: deepCopyZones(migrateZonesToV2(DEFAULT_SHELF_ZONES)) };
}

// -----------------------------------------------------------------------------
// Colour helpers
// -----------------------------------------------------------------------------
function getFillColor(pct) {
  if (!Number.isFinite(pct)) return '#94a3b8';
  if (pct >= 90) return '#dc2626';
  if (pct >= 70) return '#d97706';
  return '#16a34a';
}

function getZoneFillRgba(pct, alpha) {
  if (!Number.isFinite(pct)) return `rgba(148,163,184,${alpha})`;
  if (pct >= 90)             return `rgba(220,38,38,${alpha})`;
  if (pct >= 70)             return `rgba(217,119,6,${alpha})`;
  return                            `rgba(22,163,74,${alpha})`;
}

function getZoneStrokeRgba(pct, alpha) {
  if (!Number.isFinite(pct)) return `rgba(100,116,139,${alpha})`;
  if (pct >= 90)             return `rgba(185,28,28,${alpha})`;
  if (pct >= 70)             return `rgba(180,83,9,${alpha})`;
  return                            `rgba(21,128,61,${alpha})`;
}

// -----------------------------------------------------------------------------
// Collection colour palette
// 16 visually distinct colours; index assigned alphabetically per collection name
// -----------------------------------------------------------------------------
const COLLECTION_PALETTE = [
  '#6366f1', // indigo
  '#ec4899', // pink
  '#f59e0b', // amber
  '#10b981', // emerald
  '#3b82f6', // blue
  '#ef4444', // red
  '#8b5cf6', // violet
  '#14b8a6', // teal
  '#f97316', // orange
  '#84cc16', // lime
  '#06b6d4', // cyan
  '#d946ef', // fuchsia
  '#64748b', // slate
  '#0ea5e9', // sky
  '#a16207', // yellow-brown
  '#be185d', // deep pink
];

// Sorted collection keys for stable index assignment
const _sortedCollectionKeys = Object.keys(COLLECTION_GROUP_MAP).sort();

function getCollectionColor(collectionName) {
  const idx = _sortedCollectionKeys.indexOf(collectionName);
  return COLLECTION_PALETTE[(idx >= 0 ? idx : 0) % COLLECTION_PALETTE.length];
}

// Returns per-collection data for a zone scaled to a single bay's share
function getZoneCollectionRows(zone, bayCapM, totalDrawingCapM) {
  const fraction = totalDrawingCapM > 0 ? bayCapM / totalDrawingCapM : 0;
  return collectionsData
    .filter((r) => {
      const mapped = COLLECTION_GROUP_MAP[r.item_collection];
      if (mapped !== zone.groupName) return false;
      if (activeLibrary && r.item_library_code !== activeLibrary) return false;
      return true;
    })
    .map((r) => ({
      name:     r.item_collection,
      color:    getCollectionColor(r.item_collection),
      widthMm:  Number(r.average_width) > 0 ? Number(r.average_width) : 28,
      bayBooks: Math.round(Number(r.item_count || 0) * fraction),
      usedM:    Number.isFinite(Number(r.used_space_metres)) ? Number(r.used_space_metres) * fraction : 0,
    }))
    .filter((c) => c.bayBooks > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Returns per-collection data for a SPECIFIC bay (filtered to bay.collections).
// If bay.collections is empty, returns [] — unassigned bays show no books.
function getBayCollectionRows(zone, bay, bayCapM, totalDrawingCapM) {
  const assigned = bay && Array.isArray(bay.collections) ? bay.collections : [];
  if (assigned.length === 0) return [];
  const fraction = totalDrawingCapM > 0 ? bayCapM / totalDrawingCapM : 0;
  return collectionsData
    .filter((r) => {
      if (COLLECTION_GROUP_MAP[r.item_collection] !== zone.groupName) return false;
      if (activeLibrary && r.item_library_code !== activeLibrary) return false;
      if (!assigned.includes(r.item_collection)) return false;
      return true;
    })
    .map((r) => ({
      name:     r.item_collection,
      color:    getCollectionColor(r.item_collection),
      widthMm:  Number(r.average_width) > 0 ? Number(r.average_width) : 28,
      bayBooks: Math.round(Number(r.item_count || 0) * fraction),
      usedM:    Number.isFinite(Number(r.used_space_metres)) ? Number(r.used_space_metres) * fraction : 0,
    }))
    .filter((c) => c.bayBooks > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Returns the fill percentage (0–100) for a specific bay based on its assigned
// collections. Returns null if the bay is unassigned (caller uses zone % as fallback).
function computeBayFillPct(zone, bay) {
  const assigned = bay && Array.isArray(bay.collections) ? bay.collections : [];
  if (assigned.length === 0) return null;
  let sumUsedM = 0, sumCapM = 0;
  collectionsData.forEach((r) => {
    if (COLLECTION_GROUP_MAP[r.item_collection] !== zone.groupName) return;
    if (activeLibrary && r.item_library_code !== activeLibrary) return;
    if (!assigned.includes(r.item_collection)) return;
    const used = Number(r.used_space_metres);
    const cap  = Number(r.capacity_metres);
    if (Number.isFinite(used)) sumUsedM += used;
    if (Number.isFinite(cap)  && cap > 0) sumCapM  += cap;
  });
  if (sumCapM <= 0) return null;
  return Math.min(100, (sumUsedM / sumCapM) * 100);
}

// -----------------------------------------------------------------------------
// Geometry-based fill helpers (replaces DB capacity_metres as denominator)
// -----------------------------------------------------------------------------

// For 'ordered' (fill-in-sequence) mode: distributes each collection's volume
// into its assigned bays sequentially — fills bay 1 to capacity before bay 2.
// Collections are processed alphabetically for deterministic results.
// Returns:
//   bayUsedMap    – Map<bay object, usedM allocated to that bay>
//   spilloverM    – usedM for assigned collections that exceeded all bay capacity
//   spilloverItems – approximate item count corresponding to spilloverM
function computeOrderedBayAllocations(zone, fScale) {
  // Build ordered list of [cell, capM] in shelf-then-bay-side order
  const orderedBays = [];
  for (const s of zone.shelves || []) {
    const sLenM   = Math.max((s.w / 100) * fScale.w, (s.h / 100) * fScale.h);
    const bays = s.bays || [];
    const bayLenM = bays.length > 0 ? sLenM / bays.length : sLenM;
    const cells = getShelfCellEntries(s, zone.groupName, { visualOrder: true });
    for (const entry of cells) {
      orderedBays.push({ bay: entry.cell, capM: bayEffectiveCapM(entry.cell, bayLenM) });
    }
  }

  // Determine which collection codes are assigned to at least one bay
  const allAssignedCodes = new Set();
  for (const { bay } of orderedBays) {
    for (const code of (bay.collections || [])) allAssignedCodes.add(code);
  }

  // Gather and sort collection data (alphabetical = deterministic)
  const collData = [];
  for (const r of collectionsData) {
    if (COLLECTION_GROUP_MAP[r.item_collection] !== zone.groupName) continue;
    if (activeLibrary && r.item_library_code !== activeLibrary) continue;
    if (!allAssignedCodes.has(r.item_collection)) continue;
    const usedM = Number.isFinite(Number(r.used_space_metres)) ? Number(r.used_space_metres) : 0;
    const items = Number(r.item_count) || 0;
    collData.push({ code: r.item_collection, usedM, items });
  }
  collData.sort((a, b) => a.code.localeCompare(b.code));

  const bayUsedMap  = new Map();
  const bayItemMap  = new Map();
  for (const { bay } of orderedBays) { bayUsedMap.set(bay, 0); bayItemMap.set(bay, 0); }

  let spilloverM     = 0;
  let spilloverItems = 0;
  for (const coll of collData) {
    // Ordered bays that contain this collection
    const baysForColl = orderedBays.filter(({ bay }) => (bay.collections || []).includes(coll.code));
    if (baysForColl.length === 0) continue;
    let remaining = coll.usedM;
    for (const { bay, capM } of baysForColl) {
      if (remaining <= 0) break;
      const currentUsed = bayUsedMap.get(bay) || 0;
      const available   = Math.max(0, capM - currentUsed);
      const take        = Math.min(remaining, available);
      bayUsedMap.set(bay, currentUsed + take);
      if (coll.usedM > 0) bayItemMap.set(bay, (bayItemMap.get(bay) || 0) + Math.round((take / coll.usedM) * coll.items));
      remaining -= take;
    }
    if (remaining > 0 && coll.usedM > 0) {
      spilloverM     += remaining;
      spilloverItems += Math.round((remaining / coll.usedM) * coll.items);
    }
  }

  return { bayUsedMap, bayItemMap, spilloverM, spilloverItems };
}

// For 'interleaved' (even) mode: each collection is allocated in two phases
// across its assigned bays:
//   1) fill display-row capacity first
//   2) distribute remaining volume across spine-row capacity
// This ensures display rows reach their fixed face-out capacity before
// spine rows receive allocation.
function computeEvenBayAllocations(zone, fScale) {
  const bayEntries = [];
  for (const s of zone.shelves || []) {
    const sLenM   = Math.max((s.w / 100) * fScale.w, (s.h / 100) * fScale.h);
    const bays = s.bays || [];
    const bayLenM = bays.length > 0 ? sLenM / bays.length : sLenM;
    const cells = getShelfCellEntries(s, zone.groupName, { visualOrder: true });
    for (const entry of cells) {
      const dispCapM = getBayDisplayCapacityM(entry.cell, bayLenM);
      const spineCapM = getBaySpineCapacityM(entry.cell, bayLenM);
      const spineRowCount = Math.max(0, (entry.cell.rows || 5) - bayDisplayRowCount(entry.cell));
      bayEntries.push({ bay: entry.cell, dispCapM, spineCapM, spineRowCount });
    }
  }

  const allAssignedCodes = new Set();
  for (const { bay } of bayEntries) {
    for (const code of (bay.collections || [])) allAssignedCodes.add(code);
  }

  const collData = [];
  for (const r of collectionsData) {
    if (COLLECTION_GROUP_MAP[r.item_collection] !== zone.groupName) continue;
    if (activeLibrary && r.item_library_code !== activeLibrary) continue;
    if (!allAssignedCodes.has(r.item_collection)) continue;
    const usedM = Number.isFinite(Number(r.used_space_metres)) ? Number(r.used_space_metres) : 0;
    const items = Number(r.item_count) || 0;
    collData.push({ code: r.item_collection, usedM, items });
  }

  const bayUsedMap      = new Map();
  const baySpineUsedMap = new Map(); // spine allocation only — for accurate per-bay item estimation
  const bayDispUsedMap  = new Map(); // display allocation only
  const bayItemMap      = new Map();
  const bayRemainingDispCapMap = new Map();
  const bayRemainingSpineCapMap = new Map();
  for (const { bay, dispCapM, spineCapM } of bayEntries) {
    bayUsedMap.set(bay, 0);
    baySpineUsedMap.set(bay, 0);
    bayDispUsedMap.set(bay, 0);
    bayItemMap.set(bay, 0);
    bayRemainingDispCapMap.set(bay, dispCapM);
    bayRemainingSpineCapMap.set(bay, spineCapM);
  }

  let spilloverM = 0;
  let spilloverItems = 0;

  for (const coll of collData) {
    const baysForColl = bayEntries.filter(({ bay }) => (bay.collections || []).includes(coll.code));
    if (baysForColl.length === 0) continue;

    const totalDispCap = baysForColl.reduce((sum, { bay }) => sum + Math.max(0, bayRemainingDispCapMap.get(bay) || 0), 0);
    const totalSpineCap = baysForColl.reduce((sum, { bay }) => sum + Math.max(0, bayRemainingSpineCapMap.get(bay) || 0), 0);

    const usedForDisplay       = Math.min(coll.usedM, Math.max(0, totalDispCap));
    const remainingAfterDisplay = Math.max(0, coll.usedM - usedForDisplay);
    const usedForSpine          = Math.min(remainingAfterDisplay, Math.max(0, totalSpineCap));
    const remainingAfterSpine   = Math.max(0, remainingAfterDisplay - usedForSpine);

    // Phase 1: display rows — proportional to each bay's display capacity.
    if (usedForDisplay > 0 && totalDispCap > 0) {
      for (const { bay } of baysForColl) {
        const remainingDispCap = Math.max(0, bayRemainingDispCapMap.get(bay) || 0);
        if (remainingDispCap <= 0) continue;
        const share = usedForDisplay * (remainingDispCap / totalDispCap);
        bayDispUsedMap.set(bay, (bayDispUsedMap.get(bay) || 0) + share);
        bayUsedMap.set(bay, (bayUsedMap.get(bay) || 0) + share);
        bayRemainingDispCapMap.set(bay, Math.max(0, remainingDispCap - share));
      }
    }

    // Phase 2: spine rows — equal metres per spine row across all assigned bays.
    // Bays with display rows have fewer spine rows, so they receive fewer spine books
    // — only the proportional share their spine rows deserve.
    if (usedForSpine > 0 && totalSpineCap > 0) {
      for (const { bay } of baysForColl) {
        const remainingSpineCap = Math.max(0, bayRemainingSpineCapMap.get(bay) || 0);
        if (remainingSpineCap <= 0) continue;
        const share = usedForSpine * (remainingSpineCap / totalSpineCap);
        baySpineUsedMap.set(bay, (baySpineUsedMap.get(bay) || 0) + share);
        bayUsedMap.set(bay, (bayUsedMap.get(bay) || 0) + share);
        bayRemainingSpineCapMap.set(bay, Math.max(0, remainingSpineCap - share));
      }
    }

    if (remainingAfterSpine > 0 && coll.usedM > 0) {
      spilloverM     += remainingAfterSpine;
      spilloverItems += Math.round((remainingAfterSpine / coll.usedM) * coll.items);
    }

    // Item totals: proportional to combined (display + spine) allocation metres.
    if (coll.usedM > 0 && coll.items > 0) {
      for (const { bay } of baysForColl) {
        const allocM = (bayDispUsedMap.get(bay) || 0) + (baySpineUsedMap.get(bay) || 0);
        if (allocM <= 0) continue;
        const itemShare = Math.round((allocM / coll.usedM) * coll.items);
        bayItemMap.set(bay, (bayItemMap.get(bay) || 0) + itemShare);
      }
    }
  }

  return { bayUsedMap, baySpineUsedMap, bayDispUsedMap, bayItemMap, spilloverM, spilloverItems };
}

// Scans every shelf/bay in a zone to compute geometry-based group stats.
// Returns:
//   totalGroupCapM    – sum of bayEffectiveCapM for every bay in zone
//   assignedUsedM     – sum of used_space_metres for collections assigned to ≥1 bay
//   unassignedM       – sum of used_space_metres for collections not assigned anywhere
//   unassignedItems   – item_count total for unassigned collections
//   groupFillPct      – assignedUsedM / totalGroupCapM × 100  (may be >100)
//   collTotalCapM     – Map<collectionCode, totalBayEffectiveCapM across all assigned bays>
//   allAssignedCodes  – Set of collection codes appearing in any bay.collections
function computeZoneGeomStats(zone, fScale) {
  const collTotalCapM   = new Map();
  const allAssignedCodes = new Set();
  let totalGroupCapM    = 0;

  for (const s of zone.shelves || []) {
    const sLenM = Math.max((s.w / 100) * fScale.w, (s.h / 100) * fScale.h);
    const bays = s.bays || [];
    const bayLenM = bays.length > 0 ? sLenM / bays.length : sLenM;
    const cells = getShelfCellEntries(s, zone.groupName);
    for (const { cell } of cells) {
      const capM = bayEffectiveCapM(cell, bayLenM);
      totalGroupCapM += capM;
      for (const code of (cell.collections || [])) {
        allAssignedCodes.add(code);
        collTotalCapM.set(code, (collTotalCapM.get(code) || 0) + capM);
      }
    }
  }

  let assignedUsedM   = 0;
  let unassignedM     = 0;
  let unassignedItems = 0;

  for (const r of collectionsData) {
    if (COLLECTION_GROUP_MAP[r.item_collection] !== zone.groupName) continue;
    if (activeLibrary && r.item_library_code !== activeLibrary) continue;
    const used  = Number.isFinite(Number(r.used_space_metres)) ? Number(r.used_space_metres) : 0;
    const count = Number(r.item_count) || 0;
    if (allAssignedCodes.has(r.item_collection)) {
      assignedUsedM += used;
    } else {
      unassignedM     += used;
      unassignedItems += count;
    }
  }

  // Pre-compute per-bay allocations.
  let bayUsedMap      = null;
  let bayItemMap      = null;
  let baySpineUsedMap = null;
  let bayDispUsedMap  = null;
  let spilloverM     = 0;
  let spilloverItems = 0;
  if (shelfViewMode === 'ordered') {
    const ord  = computeOrderedBayAllocations(zone, fScale);
    bayUsedMap     = ord.bayUsedMap;
    bayItemMap     = ord.bayItemMap;
    spilloverM     = ord.spilloverM;
    spilloverItems = ord.spilloverItems;
  } else {
    const even = computeEvenBayAllocations(zone, fScale);
    bayUsedMap     = even.bayUsedMap;
    bayItemMap     = even.bayItemMap;
    spilloverM     = even.spilloverM;
    spilloverItems = even.spilloverItems;
    baySpineUsedMap = even.baySpineUsedMap || null;
    bayDispUsedMap  = even.bayDispUsedMap  || null;
  }

  const groupFillPct = totalGroupCapM > 0 ? (assignedUsedM / totalGroupCapM) * 100 : null;

  return { totalGroupCapM, assignedUsedM, unassignedM, unassignedItems, spilloverM, spilloverItems, groupFillPct, collTotalCapM, allAssignedCodes, bayUsedMap, bayItemMap, baySpineUsedMap, bayDispUsedMap };
}

// Returns the geometry-based fill % for a single bay.
// Even mode:    each assigned collection contributes usedM × (bayCapM / totalCapMAcrossAllAssignedBays).
// Ordered mode: uses pre-computed bayUsedMap from computeOrderedBayAllocations.
// Returns null if the bay has no assigned collections.
function computeBayFillPctGeom(zone, bay, bayLenM, collTotalCapM, bayUsedMap) {
  const assigned = bay && Array.isArray(bay.collections) ? bay.collections : [];
  if (assigned.length === 0) return null;
  const bayCapM = bayEffectiveCapM(bay, bayLenM);
  if (bayCapM <= 0) return null;

  // Use pre-computed allocation when available.
  if (bayUsedMap) {
    const usedM = bayUsedMap.get(bay) || 0;
    return (usedM / bayCapM) * 100;
  }

  // Even mode: proportional distribution across all assigned bays
  let bayUsedM = 0;
  for (const r of collectionsData) {
    if (COLLECTION_GROUP_MAP[r.item_collection] !== zone.groupName) continue;
    if (activeLibrary && r.item_library_code !== activeLibrary) continue;
    if (!assigned.includes(r.item_collection)) continue;
    const used         = Number.isFinite(Number(r.used_space_metres)) ? Number(r.used_space_metres) : 0;
    const totalAssCapM = collTotalCapM ? (collTotalCapM.get(r.item_collection) || bayCapM) : bayCapM;
    if (totalAssCapM > 0) bayUsedM += used * (bayCapM / totalAssCapM);
  }

  return (bayUsedM / bayCapM) * 100;
}

// Returns the raw usedM allocated to a bay (same logic as computeBayFillPctGeom
// but returns metres rather than a percentage). Returns 0 for unassigned bays.
function computeBayUsedM(zone, bay, bayLenM, collTotalCapM, bayUsedMap) {
  const assigned = bay && Array.isArray(bay.collections) ? bay.collections : [];
  if (assigned.length === 0) return 0;
  const bayCapM = bayEffectiveCapM(bay, bayLenM);
  if (bayCapM <= 0) return 0;
  if (bayUsedMap) return bayUsedMap.get(bay) || 0;
  let bayUsedM = 0;
  for (const r of collectionsData) {
    if (COLLECTION_GROUP_MAP[r.item_collection] !== zone.groupName) continue;
    if (activeLibrary && r.item_library_code !== activeLibrary) continue;
    if (!assigned.includes(r.item_collection)) continue;
    const used         = Number.isFinite(Number(r.used_space_metres)) ? Number(r.used_space_metres) : 0;
    const totalAssCapM = collTotalCapM ? (collTotalCapM.get(r.item_collection) || bayCapM) : bayCapM;
    if (totalAssCapM > 0) bayUsedM += used * (bayCapM / totalAssCapM);
  }
  return bayUsedM;
}

// Splits bay usedM into separate fill fractions for display rows vs spine rows.
// Display rows fill first: usedM fills display capacity before spilling into spine rows.
// Returns { dispFill, spineFill } in [0, 1].
function computeBayRowFills(bay, bayLenM, usedM) {
  const dispCount  = bayDisplayRowCount(bay);
  const spineRows  = Math.max(0, (bay.rows || 5) - dispCount);
  const dispCapM   = dispCount  * getDisplayRowCapacityM(bay, bayLenM);
  const spineCapM  = spineRows  * bayLenM;
  const usedForDisp  = Math.min(usedM, dispCapM);
  const usedForSpine = Math.max(0, usedM - dispCapM);
  return {
    dispFill:  dispCapM  > 0 ? usedForDisp  / dispCapM  : 0,
    spineFill: spineCapM > 0 ? usedForSpine / spineCapM : 0,
  };
}

// Returns effective usedM for a bay, capping the display-row portion at 100%.
// Display rows physically cannot be overfilled (max DISPLAY_BOOKS_PER_ROW face-out books).
// This mirrors computeBayRowFills' already-capped dispFill.
// Spine-row overflow is deliberately preserved — books can physically be double-stacked.
function getCappedBayUsedM(bay, bayLenM, rawUsedM) {
  const dispCount = bayDisplayRowCount(bay);
  if (dispCount === 0) return rawUsedM; // pure spine bay — overflow is meaningful
  const rowFills  = computeBayRowFills(bay, bayLenM, rawUsedM); // dispFill already ≤ 1.0
  const dispCapM  = dispCount * getDisplayRowCapacityM(bay, bayLenM);
  const spineRows = Math.max(0, (bay.rows || 5) - dispCount);
  const spineCapM = spineRows * bayLenM;
  return rowFills.dispFill * dispCapM + rowFills.spineFill * spineCapM;
}

function getShelfGeometryMetrics(zone, shelfBaysArr, sideKey) {
  const seenCodes = new Set();
  const collectionCodes = [];

  for (const bay of shelfBaysArr || []) {
    const bayCell = getBaySideForEditing(bay, sideKey, zone.groupName);
    for (const code of (bayCell && bayCell.collections) || []) {
      if (!seenCodes.has(code)) {
        seenCodes.add(code);
        collectionCodes.push(code);
      }
    }
  }

  let widthSumMm = 0;
  let widthCount = 0;
  let usedSpaceM = 0;

  for (const code of collectionCodes) {
    let widthMm = 28;
    let codeUsedM = 0;

    for (const r of collectionsData) {
      if (COLLECTION_GROUP_MAP[r.item_collection] !== zone.groupName) continue;
      if (activeLibrary && r.item_library_code !== activeLibrary) continue;
      if (r.item_collection !== code) continue;

      const parsedWidthMm = Number(r.average_width);
      if (Number.isFinite(parsedWidthMm) && parsedWidthMm > 0) widthMm = parsedWidthMm;

      const parsedUsedM = Number(r.used_space_metres);
      if (Number.isFinite(parsedUsedM)) codeUsedM += parsedUsedM;
    }

    widthSumMm += widthMm;
    widthCount += 1;
    usedSpaceM += codeUsedM;
  }

  const avgBookWidthMm = widthCount > 0 ? (widthSumMm / widthCount) : null;
  return { collectionCodes, avgBookWidthMm, usedSpaceM };
}

function getBayAverageWidthM(zone, bay) {
  const assigned = bay && Array.isArray(bay.collections) ? bay.collections : [];
  if (assigned.length === 0) return 0.028;

  let weightedWidthMm = 0;
  let weightedItems = 0;
  for (const r of collectionsData) {
    if (COLLECTION_GROUP_MAP[r.item_collection] !== zone.groupName) continue;
    if (activeLibrary && r.item_library_code !== activeLibrary) continue;
    if (!assigned.includes(r.item_collection)) continue;
    const widthMm = Number(r.average_width) > 0 ? Number(r.average_width) : 28;
    const items = Number(r.item_count) || 0;
    weightedWidthMm += widthMm * Math.max(0, items);
    weightedItems += Math.max(0, items);
  }

  const avgWidthMm = weightedItems > 0 ? (weightedWidthMm / weightedItems) : 28;
  return Math.max(0.01, avgWidthMm / 1000);
}

// Estimates items shown in a bay from the rendered row fills.
// Display rows use fixed slots (6 each), while spine rows use bay length and
// collection average width to estimate items-per-row.
function estimateBayItemCount(zone, bay, bayLenM, bayUsedM) {
  if (!bay || !Array.isArray(bay.collections) || bay.collections.length === 0) return 0;
  const rowFills = computeBayRowFills(bay, bayLenM, bayUsedM);
  const dispCount = bayDisplayRowCount(bay);
  const spineRows = Math.max(0, (bay.rows || 5) - dispCount);
  const avgWidthM = getBayAverageWidthM(zone, bay);
  const spineItemsPerRow = Math.max(1, Math.round(bayLenM / avgWidthM));

  const displayItems = Math.round(Math.max(0, Math.min(1, rowFills.dispFill)) * dispCount * DISPLAY_BOOKS_PER_ROW);
  const spineItems = Math.round(Math.max(0, Math.min(1, rowFills.spineFill)) * spineRows * spineItemsPerRow);
  return Math.max(0, displayItems + spineItems);
}

// Estimates items using SEPARATE spine and display allocation metres.
// This avoids the inflation caused by small collections routing all their books
// to display rows (which, when aggregated, bleed into the spine fill calculation).
// spineUsedM and dispUsedM come from baySpineUsedMap / bayDispUsedMap.
function estimateBayItemCountFromParts(zone, bay, bayLenM, spineUsedM, dispUsedM) {
  if (!bay || !Array.isArray(bay.collections) || bay.collections.length === 0) return 0;
  const dispCount  = bayDisplayRowCount(bay);
  const spineRows  = Math.max(0, (bay.rows || 5) - dispCount);
  const dispCapM   = getBayDisplayCapacityM(bay, bayLenM);
  const spineCapM  = getBaySpineCapacityM(bay, bayLenM);
  const avgWidthM  = getBayAverageWidthM(zone, bay);
  const spineItemsPerRow = Math.max(1, Math.round(bayLenM / avgWidthM));

  const dispFill  = dispCapM  > 0 ? Math.min(1, dispUsedM  / dispCapM)  : 0;
  const spineFill = spineCapM > 0 ? Math.min(1, spineUsedM / spineCapM) : 0;

  const displayItems = Math.round(dispFill  * dispCount * DISPLAY_BOOKS_PER_ROW);
  const spineItems   = Math.round(spineFill * spineRows * spineItemsPerRow);
  return Math.max(0, displayItems + spineItems);
}


function toggleBayCollection(shelfIdx, bayIdx, collectionCode, sideKey = sideViewSelectedBaySide) {
  const zone  = activeShelfZones[editSelectedZoneIdx];
  const shelf = zone && zone.shelves[shelfIdx];
  const bay   = shelf && shelf.bays && shelf.bays[bayIdx];
  if (!bay) return;
  const cell = getBaySideForEditing(bay, sideKey, zone.groupName);
  if (!cell) return;
  if (!Array.isArray(cell.collections)) cell.collections = [];
  const pos = cell.collections.indexOf(collectionCode);
  if (pos === -1) {
    cell.collections.push(collectionCode);
  } else {
    cell.collections.splice(pos, 1);
  }
  renderFloor();
  updateZoneJsonOutput();
}

// -----------------------------------------------------------------------------
// General helpers
// -----------------------------------------------------------------------------
function formatDecimal(value, maxFractionDigits = 2) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return '-';
  return parsed.toLocaleString(undefined, { maximumFractionDigits: maxFractionDigits });
}

function getItemCountLabelText() {
  return itemCountMode === 'on_shelf' ? 'Items on shelf' : 'Total items';
}

function buildGroupSummaryFromCollections(rows) {
  const map = new Map();
  rows.forEach((row) => {
    const groupName = COLLECTION_GROUP_MAP[row.item_collection] || 'Uncategorized';
    if (!map.has(groupName)) {
      map.set(groupName, { group_name: groupName, item_count: 0, capacity_metres: 0, used_space_metres: 0 });
    }
    const bucket = map.get(groupName);
    bucket.item_count       += Number(row.item_count || 0);
    bucket.capacity_metres  += Number.isFinite(Number(row.capacity_metres))   ? Number(row.capacity_metres)   : 0;
    bucket.used_space_metres+= Number.isFinite(Number(row.used_space_metres)) ? Number(row.used_space_metres) : 0;
  });
  return Array.from(map.values()).map((g) => ({
    ...g,
    percentage_used: g.capacity_metres > 0 ? (g.used_space_metres / g.capacity_metres) * 100 : null,
  }));
}

// -----------------------------------------------------------------------------
// Canvas — resize & render
// -----------------------------------------------------------------------------
function resizeCanvas() {
  const img    = document.getElementById('floorPlanImg');
  const canvas = document.getElementById('floorCanvas');
  if (!img || !canvas) return;
  const w = img.clientWidth;
  const h = img.clientHeight;
  if (w === 0 || h === 0) return;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width  = w;
    canvas.height = h;
    clampFloorPan();
  }
  renderFloor();
}

function clampFloorPan() {
  const canvas = document.getElementById('floorCanvas');
  if (!canvas) return;
  if (zoomLevel <= 1) {
    panX = 0;
    panY = 0;
    return;
  }
  const minPanX = canvas.width - (canvas.width * zoomLevel) - FLOOR_VIEWPORT_GUTTER_PX;
  const minPanY = canvas.height - (canvas.height * zoomLevel) - FLOOR_VIEWPORT_GUTTER_PX;
  const maxPanX = FLOOR_VIEWPORT_GUTTER_PX;
  const maxPanY = FLOOR_VIEWPORT_GUTTER_PX;
  panX = Math.max(minPanX, Math.min(maxPanX, panX));
  panY = Math.max(minPanY, Math.min(maxPanY, panY));
}

function syncFloorImageTransform() {
  const img = document.getElementById('floorPlanImg');
  if (!img) return;
  img.style.transformOrigin = 'top left';
  img.style.transform = `matrix(${zoomLevel}, 0, 0, ${zoomLevel}, ${panX}, ${panY})`;
}

function floorZoomEnabled() {
  return !!activeLibrary;
}

function updateZoomUi() {
  const zoomText = document.getElementById('zoomLevelText');
  if (zoomText) zoomText.textContent = `${Math.round(zoomLevel * 100)}%`;

  const zoomInBtn = document.getElementById('zoomInBtn');
  const zoomOutBtn = document.getElementById('zoomOutBtn');
  const zoomFitBtn = document.getElementById('zoomFitBtn');
  const disabled = !floorZoomEnabled();

  if (zoomInBtn) zoomInBtn.disabled = disabled || zoomLevel >= MAX_ZOOM_LEVEL;
  if (zoomOutBtn) zoomOutBtn.disabled = disabled || zoomLevel <= MIN_ZOOM_LEVEL;
  if (zoomFitBtn) zoomFitBtn.disabled = disabled || (zoomLevel === 1 && panX === 0 && panY === 0);
}

function resetFloorView() {
  zoomLevel = 1;
  panX = 0;
  panY = 0;
  isPanningFloor = false;
  syncFloorImageTransform();
  updateZoomUi();
}

function toFloorPercent(clientX, clientY) {
  const canvas = document.getElementById('floorCanvas');
  if (!canvas) return { xPct: 0, yPct: 0, xPx: 0, yPx: 0 };
  const cr = canvas.getBoundingClientRect();
  const screenX = clientX - cr.left;
  const screenY = clientY - cr.top;
  const xPx = (screenX - panX) / Math.max(zoomLevel, 0.0001);
  const yPx = (screenY - panY) / Math.max(zoomLevel, 0.0001);
  return {
    xPct: (xPx / canvas.width) * 100,
    yPct: (yPx / canvas.height) * 100,
    xPx,
    yPx,
  };
}

function applyZoomAroundPoint(clientX, clientY, zoomFactor) {
  if (!floorZoomEnabled()) return;
  const canvas = document.getElementById('floorCanvas');
  if (!canvas) return;
  const cr = canvas.getBoundingClientRect();
  const pointerX = clientX - cr.left;
  const pointerY = clientY - cr.top;
  const oldZoom = zoomLevel;
  const nextZoom = Math.max(MIN_ZOOM_LEVEL, Math.min(MAX_ZOOM_LEVEL, oldZoom * zoomFactor));
  if (nextZoom === oldZoom) return;

  zoomLevel = nextZoom;
  panX = pointerX - ((pointerX - panX) * (nextZoom / oldZoom));
  panY = pointerY - ((pointerY - panY) * (nextZoom / oldZoom));
  clampFloorPan();
  syncFloorImageTransform();
  renderFloor();
  updateZoomUi();
}

function hitTestZone(xPct, yPct) {
  for (const zone of activeShelfZones) {
    for (const s of zone.shelves) {
      if (xPct >= s.x && xPct <= s.x + s.w && yPct >= s.y && yPct <= s.y + s.h) {
        return zone;
      }
    }
  }
  return null;
}

function getShelfSideHitInfo(shelf, xPct, yPct, scaleM = getActiveFloorScale()) {
  if (!shelf) return null;
  const depthRows = getShelfDepthRows(shelf);
  if (depthRows < 2) {
    return {
      sideKey: 'front',
      sideIdx: 0,
      depthRows: 1,
      dominantAxis: getShelfDominantAxis(shelf, scaleM),
    };
  }

  const dominantAxis = getShelfDominantAxis(shelf, scaleM);
  const relX = Math.max(0, Math.min(0.999999, (xPct - shelf.x) / Math.max(0.000001, shelf.w)));
  const relY = Math.max(0, Math.min(0.999999, (yPct - shelf.y) / Math.max(0.000001, shelf.h)));
  const sideIdx = dominantAxis === 'w'
    ? Math.min(depthRows - 1, Math.floor(relY * depthRows))
    : Math.min(depthRows - 1, Math.floor(relX * depthRows));

  return {
    sideKey: sideIdx === 0 ? 'front' : 'back',
    sideIdx,
    depthRows,
    dominantAxis,
  };
}

function renderFloor() {
  const canvas = document.getElementById('floorCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const cw = canvas.width;
  const ch = canvas.height;
  ctx.clearRect(0, 0, cw, ch);
  clampFloorPan();
  syncFloorImageTransform();

  if (!activeLibrary) {
    ctx.fillStyle = 'rgba(0,0,0,0.38)';
    ctx.fillRect(0, 0, cw, ch);
    ctx.fillStyle    = 'rgba(255,255,255,0.92)';
    ctx.textAlign    = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `bold ${Math.max(13, Math.min(20, cw / 32))}px system-ui, sans-serif`;
    ctx.fillText('Select a library above to view shelf occupancy', cw / 2, ch / 2);
    return;
  }

  ctx.save();
  ctx.translate(panX, panY);
  ctx.scale(zoomLevel, zoomLevel);

  if (isEditMode) {
    renderZoneEditor(ctx, cw, ch);
    ctx.restore();
    return;
  }

  const fScaleRender = (LIBRARY_FLOOR_CONFIGS[activeLibrary] || {}).scaleM || DEFAULT_FLOOR_SCALE_M;

  for (const zone of activeShelfZones) {
    const geomStats   = computeZoneGeomStats(zone, fScaleRender);
    const pct         = Number.isFinite(geomStats.groupFillPct) ? geomStats.groupFillPct : null;
    const isHov       = hoveredGroupName === zone.groupName;

    // Pre-compute total zone capacity for proportional book distribution
    let totalZoneCapM = geomStats.totalGroupCapM;

    for (let rIdx = 0; rIdx < zone.shelves.length; rIdx++) {
      const r           = zone.shelves[rIdx];
      const isHovRect   = r === hoveredRect;

      const fillColor   = getZoneFillRgba(pct, isHovRect ? 0.82 : isHov ? 0.58 : 0.50);
      const strokeColor = getZoneStrokeRgba(pct, isHovRect ? 1.0  : isHov ? 0.90 : 0.80);
      const shelfBorderLw = isHovRect ? 2.5  : isHov ? 2.0  : 1.5;

      const px = (r.x / 100) * cw;
      const py = (r.y / 100) * ch;
      const pw = (r.w / 100) * cw;
      const ph = (r.h / 100) * ch;

      const bays         = r.bays || [{ rows: 5, collections: [] }];
      const bayCount     = bays.length || 1;
      const depthRows    = getShelfDepthRows(r);
      const dominantAxis = getShelfDominantAxis(r, fScaleRender);
      const bayVisualOrder = getShelfTopDownBayIndices(r, dominantAxis);
      const shelfLenMRndr = Math.max((r.w / 100) * fScaleRender.w, (r.h / 100) * fScaleRender.h);
      const bayLenMRndr   = bayCount > 0 ? shelfLenMRndr / bayCount : shelfLenMRndr;

      // -- Draw each bay × row as a distinct bordered cell rectangle ---------
      ctx.save();
      ctx.beginPath();
      ctx.rect(px, py, pw, ph);
      ctx.clip();

      const bgAlpha        = isHovRect ? 0.20 : 0.12;
      const cellBordAlpha  = isHovRect ? 0.78 : 0.58;
      const bayBordAlpha   = isHovRect ? 0.90 : 0.75;
      const cellBordColor  = `rgba(0,0,0,${cellBordAlpha})`;
      const bayBordColor   = `rgba(0,0,0,${bayBordAlpha})`;
      const crispStrokeW   = Math.max(0.75, 1 / Math.max(1, zoomLevel));
      const crispInset     = crispStrokeW / 2;

      for (let visualSlotIdx = 0; visualSlotIdx < bayCount; visualSlotIdx++) {
        const bayIdx = bayVisualOrder[visualSlotIdx];
        for (let di = 0; di < depthRows; di++) {
          const sideKey = di === 0 ? 'front' : 'back';
          const bayCell = getBaySideForEditing(bays[bayIdx], sideKey, zone.groupName);
          const isHovCell = isHovRect && (!isConnectedDualShelf(r) || hoveredShelfSideKey === sideKey);
          const fillAlpha   = isHovCell ? 0.82 : isHov ? 0.58 : 0.50;
          const strokeAlpha = isHovCell ? 1.0  : isHov ? 0.90 : 0.80;
          const lw          = isHovCell ? 2.5  : isHov ? 2.0  : 1.5;
          const bayPct = computeBayFillPctGeom(zone, bayCell, bayLenMRndr, geomStats.collTotalCapM, geomStats.bayUsedMap);
          const cellPct = bayPct !== null ? bayPct : pct;
          const cellFillClr = getZoneFillRgba(cellPct, fillAlpha);
          const bayUsedM = computeBayUsedM(zone, bayCell, bayLenMRndr, geomStats.collTotalCapM, geomStats.bayUsedMap);
          const rowFills = bayPct !== null ? computeBayRowFills(bayCell, bayLenMRndr, bayUsedM) : null;
          const fallbackFill = Number.isFinite(cellPct) ? Math.max(0, Math.min(1, cellPct / 100)) : 0;
          const dispIndices = bayDisplayRowIndices(bayCell);

          let cellX = px;
          let cellY = py;
          let cellW = pw;
          let cellH = ph;
          if (dominantAxis === 'w') {
            const bayW = pw / bayCount;
            const depthH = ph / depthRows;
            cellX = px + visualSlotIdx * bayW;
            cellY = py + di * depthH;
            cellW = bayW;
            cellH = depthH;
          } else {
            const bayH = ph / bayCount;
            const depthW = pw / depthRows;
            cellX = px + di * depthW;
            cellY = py + visualSlotIdx * bayH;
            cellW = depthW;
            cellH = bayH;
          }

          const bayRows = Math.max(1, bayCell.rows || 5);
          if (dominantAxis === 'w') {
            const rowH = cellH / bayRows;
            for (let ri2 = 0; ri2 < bayRows; ri2++) {
              const ry = cellY + ri2 * rowH;
              const isDisp = dispIndices.includes(ri2);
              const rowFill = rowFills
                ? Math.max(0, Math.min(1, isDisp ? rowFills.dispFill : rowFills.spineFill))
                : fallbackFill;

              ctx.fillStyle = `rgba(100,116,139,${bgAlpha})`;
              ctx.fillRect(cellX, ry, cellW, rowH);
              if (rowFill > 0) {
                ctx.fillStyle = cellFillClr;
                ctx.fillRect(cellX, ry, cellW * rowFill, rowH);
              }
              if (cellW >= 3 && rowH >= 3) {
                ctx.strokeStyle = cellBordColor;
                ctx.lineWidth = crispStrokeW;
                ctx.strokeRect(cellX + crispInset, ry + crispInset, cellW - crispStrokeW, rowH - crispStrokeW);
              }
              if (isDisp && cellW >= 2 && rowH >= 2) {
                const dotR = Math.max(0.9, Math.min(2.5, cellW * 0.24, rowH * 0.24));
                const dotPad = Math.max(0.8, dotR * 0.65);
                ctx.fillStyle = 'rgba(99,102,241,0.90)';
                ctx.beginPath();
                ctx.arc(cellX + cellW - dotR - dotPad, ry + dotR + dotPad, dotR, 0, Math.PI * 2);
                ctx.fill();
              }
            }
          } else {
            const colW = cellW / bayRows;
            for (let ci = 0; ci < bayRows; ci++) {
              const cx = cellX + ci * colW;
              const isDisp = dispIndices.includes(ci);
              const rowFill = rowFills
                ? Math.max(0, Math.min(1, isDisp ? rowFills.dispFill : rowFills.spineFill))
                : fallbackFill;

              ctx.fillStyle = `rgba(100,116,139,${bgAlpha})`;
              ctx.fillRect(cx, cellY, colW, cellH);
              if (rowFill > 0) {
                ctx.fillStyle = cellFillClr;
                ctx.fillRect(cx, cellY + cellH * (1 - rowFill), colW, cellH * rowFill);
              }
              if (colW >= 3 && cellH >= 3) {
                ctx.strokeStyle = cellBordColor;
                ctx.lineWidth = crispStrokeW;
                ctx.strokeRect(cx + crispInset, cellY + crispInset, colW - crispStrokeW, cellH - crispStrokeW);
              }
              if (isDisp && colW >= 2 && cellH >= 2) {
                const dotR = Math.max(0.9, Math.min(2.5, colW * 0.24, cellH * 0.24));
                const dotPad = Math.max(0.8, dotR * 0.65);
                ctx.fillStyle = 'rgba(99,102,241,0.90)';
                ctx.beginPath();
                ctx.arc(cx + colW - dotR - dotPad, cellY + dotR + dotPad, dotR, 0, Math.PI * 2);
                ctx.fill();
              }
            }
          }

          drawBayLabel(
            ctx,
            { px: cellX, py: cellY, pw: cellW, ph: cellH },
            bayCell.collections || [],
            rIdx + 1,
            visualSlotIdx + 1,
            isHovCell,
            isHov,
          );
        }
      }

      if (dominantAxis === 'w') {
        const bayW = pw / bayCount;
        for (let bi = 0; bi < bayCount - 1; bi++) {
          ctx.strokeStyle = bayBordColor;
          ctx.lineWidth = 2.0;
          const lx = px + (bi + 1) * bayW;
          ctx.beginPath(); ctx.moveTo(lx, py + 1); ctx.lineTo(lx, py + ph - 1); ctx.stroke();
        }
        if (depthRows === 2) {
          ctx.strokeStyle = bayBordColor;
          ctx.lineWidth = 2.0;
          const ly = py + ph / 2;
          ctx.beginPath(); ctx.moveTo(px + 1, ly); ctx.lineTo(px + pw - 1, ly); ctx.stroke();
        }
      } else {
        const bayH = ph / bayCount;
        for (let bi = 0; bi < bayCount - 1; bi++) {
          ctx.strokeStyle = bayBordColor;
          ctx.lineWidth = 2.0;
          const ly = py + (bi + 1) * bayH;
          ctx.beginPath(); ctx.moveTo(px + 1, ly); ctx.lineTo(px + pw - 1, ly); ctx.stroke();
        }
        if (depthRows === 2) {
          ctx.strokeStyle = bayBordColor;
          ctx.lineWidth = 2.0;
          const lx = px + pw / 2;
          ctx.beginPath(); ctx.moveTo(lx, py + 1); ctx.lineTo(lx, py + ph - 1); ctx.stroke();
        }
      }
      ctx.restore();

      // Outer shelf border drawn last so it sits on top of all cell borders
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth   = shelfBorderLw;
      ctx.strokeRect(px + 0.5, py + 0.5, pw - 1, ph - 1);

      // Labels are drawn per bay-side cell in the loop above.
    }
  }

  ctx.restore();
}

// Truncate text to fit within maxPx pixels using ctx.measureText, appending '…'
function truncateToFit(ctx, text, maxPx) {
  if (ctx.measureText(text).width <= maxPx) return text;
  let lo = 0, hi = text.length;
  while (lo < hi - 1) {
    const mid  = (lo + hi) >> 1;
    const t    = text.slice(0, mid) + '…';
    if (ctx.measureText(t).width <= maxPx) lo = mid; else hi = mid;
  }
  return text.slice(0, lo) + '…';
}

function drawBayLabel(ctx, pixRect, collections, shelfNum, bayNum, isHovRect, isHovZone) {
  const { px, py, pw, ph } = pixRect;

  const zoomFactor = Math.max(1, zoomLevel || 1);
  const minPw = 14 / Math.sqrt(zoomFactor);
  const minPh = 8 / Math.sqrt(zoomFactor);
  if (pw < minPw || ph < minPh) return;

  const isNarrow = pw < ph * 1.1;
  // After rotation: lengthDim is the axis text runs along, stackDim is the axis
  // lines stack in (i.e. the narrow dimension of the bay as drawn on screen).
  const lengthDim = isNarrow ? ph : pw;   // available px along text run direction
  const stackDim  = isNarrow ? pw : ph;   // available px perpendicular (for stacking)

  const gap       = 2;
  // Size font to the stack dimension so it doesn't overflow the narrow axis
  const mainSize  = Math.max(6, Math.min(13, stackDim * 0.38));
  const subSize   = Math.max(5, mainSize  * 0.72);
  const isHovered = isHovRect || isHovZone;

  // Available length for text (leave a small padding each side)
  const maxTextW  = Math.max(4, lengthDim - 6);

  // Build collection string
  const colls = Array.isArray(collections) ? collections : [];
  let collStr;
  if (colls.length === 0) {
    collStr = '—';
  } else if (colls.length === 1) {
    collStr = colls[0];
  } else {
    collStr = zoneLabelFromCollections(colls);
  }

  const indexStr  = `S${shelfNum}·B${bayNum}`;
  // Only show index line if there's room to stack two lines
  const showIndex = stackDim >= mainSize + subSize + gap + 4;

  ctx.save();
  // Clip to bay rect so nothing bleeds outside
  ctx.beginPath();
  ctx.rect(px + 1, py + 1, pw - 2, ph - 2);
  ctx.clip();

  ctx.textAlign    = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor  = 'rgba(255,255,255,0.88)';
  ctx.shadowBlur   = 3;
  ctx.fillStyle    = isHovered ? '#000' : 'rgba(0,0,0,0.88)';

  const cx = px + pw / 2;
  const cy = py + ph / 2;

  if (isNarrow) {
    ctx.translate(cx, cy);
    ctx.rotate(-Math.PI / 2);
    ctx.translate(-cx, -cy);
  }

  // Build lines, measuring and truncating each to fit maxTextW
  const lines = [];
  if (showIndex) {
    ctx.font = `${subSize}px system-ui, sans-serif`;
    lines.push({ text: truncateToFit(ctx, indexStr, maxTextW), font: ctx.font, h: subSize });
  }
  ctx.font = `bold ${mainSize}px system-ui, sans-serif`;
  lines.push({ text: truncateToFit(ctx, collStr, maxTextW), font: ctx.font, h: mainSize });

  const totalTextH = lines.reduce((s, l) => s + l.h, 0) + gap * (lines.length - 1);

  let curY = cy - totalTextH / 2;
  for (const line of lines) {
    ctx.font = line.font;
    ctx.fillText(line.text, cx, curY + line.h / 2);
    curY += line.h + gap;
  }

  ctx.shadowBlur = 0;
  ctx.restore();
}

function zoneLabelFromCollections(collections) {
  const colls = Array.isArray(collections) ? collections.filter(Boolean) : [];
  if (colls.length === 0) return '—';
  if (colls.length === 1) return colls[0];

  const groupNames = [...new Set(colls.map((c) => COLLECTION_GROUP_MAP[c] || c))];
  if (groupNames.length === 1) return groupNames[0];

  const firstGroup = groupNames[0];
  const extraCount = groupNames.length - 1;
  return extraCount > 0 ? `${firstGroup}, +${extraCount}` : firstGroup;
}

// -----------------------------------------------------------------------------
// Tooltip
// -----------------------------------------------------------------------------
function showTooltip(clientX, clientY, zone, shelf, sideKey = 'front') {
  const tooltip = document.getElementById('floorTooltip');
  if (!tooltip) return;

  // -- Physical dimensions ---------------------------------------------------
  const fScale       = (LIBRARY_FLOOR_CONFIGS[activeLibrary] || {}).scaleM || DEFAULT_FLOOR_SCALE_M;
  const shelfIdx     = shelf ? zone.shelves.indexOf(shelf) : -1;
  const shelfNum     = shelfIdx >= 0 ? shelfIdx + 1 : '?';
  const sideLabel    = sideKey === 'back' ? 'Back' : 'Front';
  const shelfDirection = getShelfDirection(shelf);
  const shelfBaysArr = shelf ? (shelf.bays || []) : [];
  const bayCount     = shelfBaysArr.length || 1;
  const bayVisualOrder = getShelfVisualBayIndices(shelf);
  const sumRows      = shelfBaysArr.reduce((s, b) => s + (getBaySideForEditing(b, sideKey, zone.groupName)?.rows || 5), 0) || 5;
  const svgRows      = Math.round(sumRows / bayCount) || 5;
  const shelfWm      = shelf ? (shelf.w / 100) * fScale.w : 0;
  const shelfHm      = shelf ? (shelf.h / 100) * fScale.h : 0;
  const shelfLenM    = Math.max(shelfWm, shelfHm);
  const bayLenMTip   = bayCount > 0 ? shelfLenM / bayCount : shelfLenM;
  const reportedLenM = bayCount * bayLenMTip;

  // -- Geometry-based stats (needed before fill calc) -------------------------
  const geomStats  = computeZoneGeomStats(zone, fScale);

  // Correct capacity: sum of bayEffectiveCapM for each bay cell on this side.
  // This accounts for display rows, which have a much smaller capacity than spine rows.
  const bayBuildCells = shelfBaysArr.map(b => getBaySideForEditing(b, sideKey, zone.groupName)).filter(Boolean);
  const reportedCapM  = bayBuildCells.length > 0
    ? bayBuildCells.reduce((s, cell) => s + bayEffectiveCapM(cell, bayLenMTip), 0)
    : sumRows * bayLenMTip;

  // avgBookWidthMm still comes from geometry metrics (uses actual collection widths)
  const shelfMetrics   = getShelfGeometryMetrics(zone, shelfBaysArr, sideKey);
  const avgBookWidthMm = shelfMetrics.avgBookWidthMm;

  // Build bayBreakdown using display-capped fill so display rows never exceed 100%.
  // The previous approach (getShelfGeometryMetrics().usedSpaceM) summed the entire
  // library's usage for all assigned collections, inflating shelf fill dramatically.
  // Instead we use the proportionally-allocated bayUsedMap values.
  const bayBreakdown = [];
  let shelfAllocUsedM = 0;
  let shelfAllocCapM  = 0;
  let shelfTotalBooks = 0;
  for (const bayIdx of bayVisualOrder) {
    const bay      = shelfBaysArr[bayIdx];
    const bayCell  = getBaySideForEditing(bay, sideKey, zone.groupName);
    const rawUsedM = computeBayUsedM(zone, bayCell, bayLenMTip, geomStats.collTotalCapM, geomStats.bayUsedMap);
    const cappedM  = getCappedBayUsedM(bayCell, bayLenMTip, rawUsedM);
    const bCapM    = bayEffectiveCapM(bayCell, bayLenMTip);
    const bPct     = bCapM > 0 ? (cappedM / bCapM) * 100 : null;

    const baySpineUsedM = geomStats.baySpineUsedMap ? (geomStats.baySpineUsedMap.get(bayCell) || 0) : 0;
    const bayDispUsedM  = geomStats.bayDispUsedMap  ? (geomStats.bayDispUsedMap.get(bayCell)  || 0) : 0;
    const bayBooks = (geomStats.baySpineUsedMap)
      ? estimateBayItemCountFromParts(zone, bayCell, bayLenMTip, baySpineUsedM, bayDispUsedM)
      : estimateBayItemCount(zone, bayCell, bayLenMTip, rawUsedM);

    shelfAllocUsedM += cappedM;
    shelfAllocCapM  += bCapM;
    shelfTotalBooks += bayBooks;
    bayBreakdown.push({ bay: bayCell, bPct, bayNumber: getBayVisualNumber(shelf, bayIdx), bayBooks });
  }

  // Shelf fill = capacity-weighted aggregate of capped bay fills
  const shelfFillPct  = shelfAllocCapM > 0 ? (shelfAllocUsedM / shelfAllocCapM) * 100 : null;
  const shelfFillHex  = getFillColor(shelfFillPct);
  const shelfFillStr  = Number.isFinite(shelfFillPct) ? `${shelfFillPct.toFixed(1)}%` : '—';
  const remainingCapM = Math.max(0, reportedCapM - shelfAllocUsedM);
  const addableBooks  = Number.isFinite(avgBookWidthMm) && avgBookWidthMm > 0
    ? Math.max(0, Math.floor(remainingCapM / (avgBookWidthMm / 1000)))
    : 0;

  // totalDrawingCapM kept for SVG book-distribution proportional logic
  const totalDrawingCapM = geomStats.totalGroupCapM;

  let html = '';

  // -- Title -----------------------------------------------------------------
  const totalShelves = zone.shelves ? zone.shelves.length : '?';
  html += `<div class="ft-title">Shelf ${shelfNum} <span class="ft-title-sub">of ${totalShelves} · ${zone.label || zone.groupName}${isConnectedDualShelf(shelf) ? ` · ${sideLabel} side` : ''} · Facing ${shelfDirection === 'reverse' ? 'Reverse' : 'Forward'}</span></div>`;

  // -- Shelf stat grid: length / capacity / fill % ---------------------------
  html += `<div class="ft-stat-grid">`;
  html += `<div class="ft-stat"><div class="ft-stat-val">${formatDecimal(reportedLenM, 1)} m</div><div class="ft-stat-lbl">length</div></div>`;
  html += `<div class="ft-stat"><div class="ft-stat-val">${formatDecimal(reportedCapM, 1)} m</div><div class="ft-stat-lbl">capacity · used ${formatDecimal(shelfAllocUsedM, 1)} m</div></div>`;
  html += `<div class="ft-stat"><div class="ft-stat-val" style="color:${shelfFillHex}">${shelfFillStr}</div><div class="ft-stat-lbl">shelf fill</div></div>`;
  html += `<div class="ft-stat"><div class="ft-stat-val">${Number.isFinite(avgBookWidthMm) ? `${formatDecimal(avgBookWidthMm, 1)} mm` : '—'}</div><div class="ft-stat-lbl">book width</div></div>`;
  html += `<div class="ft-stat"><div class="ft-stat-val">${formatDecimal(shelfTotalBooks, 0)}</div><div class="ft-stat-lbl">total books</div></div>`;
  html += `<div class="ft-stat"><div class="ft-stat-val">${formatDecimal(addableBooks, 0)}</div><div class="ft-stat-lbl">books addable</div></div>`;
  html += `</div>`;

  // -- Bay fill breakdown -----------------------------------------------------
  if (bayBreakdown.length > 0) {
    html += `<div class="ft-divider"></div>`;
    html += `<div class="ft-section-head">Bay fill — ${bayBreakdown.length} bay${bayBreakdown.length !== 1 ? 's' : ''}</div>`;
    for (const { bay, bPct, bayNumber, bayBooks } of bayBreakdown) {
      const bPctStr = Number.isFinite(bPct) ? `${bPct.toFixed(0)}%` : '—';
      const bColor  = getFillColor(bPct);
      const colls   = Array.isArray(bay.collections) ? bay.collections : [];
      const collTxt = colls.length === 0
        ? '<i style="color:var(--text-tertiary)">unassigned</i>'
        : colls.join(', ');
      const booksTxt = bayBooks > 0 ? ` · ${formatDecimal(bayBooks, 0)} items` : '';

      html += `<div class="ft-row" style="font-size:0.8rem;"><span>Bay ${bayNumber} · ${collTxt}${booksTxt}</span><strong style="color:${bColor}">${bPctStr}</strong></div>`;
    }
  }

  // -- Bay shelf side-view SVG -------------------------------------------------
  // Renders the shelf as a front-face view: each bay is a vertical column,
  // each row is a horizontal shelf cell within that bay, books stand upright.
  // Per-bay collection assignment is respected: assigned bays show only their
  // collections; unassigned bays show empty cells (no books drawn).
  if (shelfLenM > 0) {
    const svgW       = 290;
    const shelfLineH = 3;    // thickness of each horizontal shelf board (px)
    const rowH       = 28;   // book-area height per shelf row (px)
    const sideW      = 3;    // outer left/right frame panel width (px)
    const labelH     = 34;   // height of bay header strip above shelf (px) — bay # + name + fill %
    const maxRows    = shelfBaysArr.length > 0
      ? Math.max(...shelfBaysArr.map(b => getBaySideForEditing(b, sideKey, zone.groupName)?.rows || 5))
      : (svgRows || 5);
    const svgH       = labelH + (maxRows + 1) * shelfLineH + maxRows * rowH;
    const innerW     = svgW - sideW * 2;  // usable width between side panels
    const bayColW    = innerW / bayCount;
    const bayLenM    = bayCount > 0 ? shelfLenM / bayCount : shelfLenM;
    const bayScale   = bayLenM > 0 ? bayColW / bayLenM : 1; // px per metre

    // Estimated chars that fit in one bay column at font-size 9px (~5.5px/char)
    const maxLabelChars = Math.max(3, Math.floor(bayColW / 5.5));

    html += `<div class="ft-divider"></div>`;
    html += `<div class="ft-section-head">Shelf view — ${bayCount} bay${bayCount !== 1 ? 's' : ''}</div>`;
    html += `<svg width="${svgW}" height="${svgH}" style="display:block;border-radius:2px;">`;

    // Unit background
    html += `<rect x="0" y="0" width="${svgW}" height="${svgH}" fill="rgba(200,185,160,0.18)" rx="2"/>`;

    for (let visIdx = 0; visIdx < bayCount; visIdx++) {
      const bayIdx   = bayVisualOrder[visIdx];
      const bx0      = sideW + visIdx * bayColW;
      const bayObj   = shelfBaysArr[bayIdx] || { rows: 5, collections: [] };
      const bayCell  = getBaySideForEditing(bayObj, sideKey, zone.groupName);
      const bayRows  = bayCell.rows || 5;
      const assigned = Array.isArray(bayCell.collections) ? bayCell.collections : [];

      // Per-bay collection rows and fill — unassigned bays get empty cells
      const thisBayCapM  = bayEffectiveCapM(bayCell, bayLenM);
      const bayCollRows  = getBayCollectionRows(zone, bayCell, thisBayCapM, totalDrawingCapM);
      const bayUsedMSvg  = computeBayUsedM(zone, bayCell, bayLenM, geomStats.collTotalCapM, geomStats.bayUsedMap);
      // Cap display-row portion at 100% for the reported label (mirrors visual rendering)
      const bayUsedMCapped = getCappedBayUsedM(bayCell, bayLenM, bayUsedMSvg);
      const bayFillPct   = thisBayCapM > 0 ? (bayUsedMCapped / thisBayCapM) * 100 : null;
      // Row fills: use separate spine/display maps so that display-allocation overflow
      // (multiple large collections each contributing display bytes) does not bleed into
      // the spine fill fraction and cause spine rows to appear artificially full.
      const bayRowFillsSvg = (() => {
        if (geomStats.baySpineUsedMap) {
          const spM  = geomStats.baySpineUsedMap.get(bayCell) || 0;
          const dpM  = geomStats.bayDispUsedMap ? (geomStats.bayDispUsedMap.get(bayCell) || 0) : 0;
          const dCap = getBayDisplayCapacityM(bayCell, bayLenM);
          const sCap = getBaySpineCapacityM(bayCell, bayLenM);
          return {
            dispFill:  dCap > 0 ? Math.min(1, dpM / dCap) : 0,
            spineFill: sCap > 0 ? Math.min(1, spM / sCap) : 0,
          };
        }
        return computeBayRowFills(bayCell, bayLenM, bayUsedMSvg);
      })();
      const bayFill      = bayFillPct !== null ? Math.max(0, Math.min(1, bayFillPct / 100)) : 0; // kept for label
      const dispIndices  = bayDisplayRowIndices(bayCell);

      // -- Collection label strip -----------------------------------------
      const rawLabel = assigned.length === 1 ? assigned[0]
                     : assigned.length > 1   ? assigned[0] + '+'
                     : '—';
      const label    = rawLabel.length > maxLabelChars
        ? rawLabel.slice(0, maxLabelChars - 1) + '…'
        : rawLabel;
      const labelColor = assigned.length > 0
        ? getCollectionColor(assigned[0])
        : 'rgba(160,148,132,0.75)';
      const bayLabel = `B${getBayVisualNumber(shelf, bayIdx)}`;
      const labelX = (bx0 + bayColW / 2).toFixed(1);
      const labelY = '16';
      html += `<text x="${labelX}" y="6" text-anchor="middle" dominant-baseline="middle" font-size="8" font-family="system-ui,sans-serif" font-weight="700" fill="rgba(148,163,184,0.95)" style="user-select:none">${bayLabel}</text>`;
      html += `<text x="${labelX}" y="${labelY}" text-anchor="middle" dominant-baseline="middle" font-size="9" font-family="system-ui,sans-serif" font-weight="600" fill="${labelColor}" style="user-select:none">${label}</text>`;

      // Second label line: per-bay fill %
      const bayFillStr2  = Number.isFinite(bayFillPct) ? `${bayFillPct.toFixed(0)}%` : '—';
      const bayFillColor = getFillColor(bayFillPct);
      html += `<text x="${labelX}" y="27" text-anchor="middle" dominant-baseline="middle" font-size="8.5" font-family="system-ui,sans-serif" font-weight="700" fill="${bayFillColor}" style="user-select:none">${bayFillStr2}</text>`;

      for (let ri = 0; ri < bayRows; ri++) {
        // Y offset by labelH to leave room for the label strip
        const rowTopY   = labelH + (ri + 1) * shelfLineH + ri * rowH;
        const isDispRow = dispIndices.includes(ri);

        // Empty shelf cell background — lighter indigo tint for display rows
        html += `<rect x="${bx0.toFixed(1)}" y="${rowTopY}" width="${bayColW.toFixed(1)}" height="${rowH}" fill="${isDispRow ? 'rgba(199,210,254,0.18)' : 'rgba(215,200,178,0.22)'}"/>`;

        // Display-mode indicator stripe at top of cell
        if (isDispRow) {
          html += `<rect x="${bx0.toFixed(1)}" y="${rowTopY}" width="${bayColW.toFixed(1)}" height="2" fill="rgba(99,102,241,0.45)"/>`;
        }

        // Books — display rows fill first; spine rows receive the remainder
        const rowFillSvg = bayRowFillsSvg
          ? Math.max(0, Math.min(1, isDispRow ? bayRowFillsSvg.dispFill : bayRowFillsSvg.spineFill))
          : bayFill;
        if (rowFillSvg > 0 && bayCollRows.length > 0) {
          if (isDispRow) {
            // Face-out display books: capacity based on assigned collection widths.
            const displayItemsPerRow = Math.max(1, getDisplayRowItemsPerRow(bayCell, bayLenM));
            const gapPx          = 1.5;
            const displayBookWpx = Math.max(4, (bayColW - 2 - gapPx * (displayItemsPerRow - 1)) / displayItemsPerRow);
            const booksShown     = Math.round(rowFillSvg * displayItemsPerRow);
            let bxx = bx0 + 1;
            for (let db = 0; db < booksShown; db++) {
              const c     = bayCollRows[db % bayCollRows.length];
              const bookH = Math.round(rowH * 0.72);
              const bookY = rowTopY + (rowH - bookH) / 2;
              html += `<rect x="${bxx.toFixed(1)}" y="${bookY.toFixed(1)}" width="${displayBookWpx.toFixed(1)}" height="${bookH}" fill="${c.color}" opacity="0.85" rx="1"/>`;
              html += `<rect x="${(bxx + 1).toFixed(1)}" y="${(bookY + 1).toFixed(1)}" width="${Math.max(0, displayBookWpx - 2).toFixed(1)}" height="${Math.max(0, bookH - 2)}" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="0.8"/>`;
              bxx += displayBookWpx + gapPx;
            }
          } else {
            // Normal spine-out books
            const fillPx = rowFillSvg * (bayColW - 1);
            const gapPx  = 0.4;
            let bxx = bx0 + 0.5;
            let ci  = 0;
            while (bxx < bx0 + fillPx) {
              const c       = bayCollRows[ci % bayCollRows.length];
              const bookWpx = Math.max(1.5, (c.widthMm / 1000) * bayScale - gapPx);
              if (bxx + bookWpx > bx0 + fillPx) break;
              const htFactor = 0.72 + 0.28 * (((ri * 11 + ci * 7 + visIdx * 5) % 13) / 13);
              const bookH    = Math.round(rowH * htFactor);
              const bookY    = rowTopY + rowH - bookH;
              html += `<rect x="${bxx.toFixed(1)}" y="${bookY}" width="${bookWpx.toFixed(1)}" height="${bookH}" fill="${c.color}" opacity="0.90" rx="0.4"/>`;
              bxx += bookWpx + gapPx;
              ci++;
            }
          }
        }

        // Horizontal shelf board at bottom of row
        const shelfY = rowTopY + rowH;
        html += `<rect x="${bx0.toFixed(1)}" y="${shelfY}" width="${bayColW.toFixed(1)}" height="${shelfLineH}" fill="rgba(110,88,58,0.60)"/>`;
      }

      // Top shelf board for this bay (above row 0, below label strip)
      html += `<rect x="${bx0.toFixed(1)}" y="${labelH}" width="${bayColW.toFixed(1)}" height="${shelfLineH}" fill="rgba(110,88,58,0.60)"/>`;

      // Vertical bay divider (right edge, skip after last bay) — runs below label strip
      if (visIdx < bayCount - 1) {
        const dvx = sideW + (visIdx + 1) * bayColW - 1;
        html += `<rect x="${dvx.toFixed(1)}" y="${labelH}" width="2" height="${svgH - labelH}" fill="rgba(85,65,42,0.70)"/>`;
      }
    }

    // Left and right outer side panels (full height)
    html += `<rect x="0"                   y="0" width="${sideW}" height="${svgH}" fill="rgba(85,65,42,0.70)" rx="1"/>`;
    html += `<rect x="${svgW - sideW}"     y="0" width="${sideW}" height="${svgH}" fill="rgba(85,65,42,0.70)" rx="1"/>`;

    html += `</svg>`;
  }

  tooltip.innerHTML = html;

  // Measure before positioning
  tooltip.style.visibility = 'hidden';
  tooltip.style.display    = 'block';
  const tw = tooltip.offsetWidth;
  const th = tooltip.offsetHeight;

  const offset = 16;
  let left = clientX + offset;
  let top  = clientY + offset;
  if (left + tw > window.innerWidth  - 8) left = clientX - tw - offset;
  if (top  + th > window.innerHeight - 8) top  = clientY - th - offset;

  tooltip.style.left       = `${left}px`;
  tooltip.style.top        = `${top}px`;
  tooltip.style.visibility = '';
}

function hideTooltip() {
  const tooltip = document.getElementById('floorTooltip');
  if (tooltip) tooltip.style.display = 'none';
}

// -----------------------------------------------------------------------------
// Summary side panel
// -----------------------------------------------------------------------------
function updateSummaryPanel() {
  const panel = document.getElementById('visSummaryPanel');
  if (!panel) return;

  if (!activeLibrary || groupSummaries.length === 0) {
    panel.innerHTML = '<div class="vis-summary-empty">Select a library to see group statistics.</div>';
    return;
  }

  const fScalePanel = (LIBRARY_FLOOR_CONFIGS[activeLibrary] || {}).scaleM || DEFAULT_FLOOR_SCALE_M;
  let html = '';
  for (const zone of activeShelfZones) {
    const summary  = groupSummaries.find((g) => g.group_name === zone.groupName);
    const stats    = computeZoneGeomStats(zone, fScalePanel);
    const pct      = Number.isFinite(stats.groupFillPct) ? stats.groupFillPct : null;
    const pctStr   = Number.isFinite(pct) ? `${pct.toFixed(1)}%` : '—';
    const color    = getFillColor(pct);
    const items    = summary ? formatDecimal(summary.item_count, 0) : '—';
    const used     = formatDecimal(stats.assignedUsedM, 1);
    const cap      = formatDecimal(stats.totalGroupCapM, 1);

    html += `
      <div class="vis-summary-item${hoveredGroupName === zone.groupName ? ' vis-summary-item--active' : ''}">
        <span class="vis-summary-dot" style="background:${color};"></span>
        <div class="vis-summary-body">
          <div class="vis-summary-label">${zone.groupName}</div>
          <div class="vis-summary-sub">${items} items · ${used}/${cap} m</div>
        </div>
        <span class="vis-summary-pct" style="color:${color}">${pctStr}</span>
      </div>`;
  }
  panel.innerHTML = html;
}

// -----------------------------------------------------------------------------
// Status helpers
// -----------------------------------------------------------------------------
function setStatus(message, isError) {
  const el = document.getElementById('visStatus');
  if (!el) return;
  el.textContent = message || '';
  el.style.color = isError ? 'var(--accent-danger, #b91c1c)' : 'var(--text-secondary)';
}

// -----------------------------------------------------------------------------
// Data loading
// -----------------------------------------------------------------------------
async function loadLibraryDropdown() {
  const select = document.getElementById('visLibrarySelect');
  if (!select) return;
  try {
    const res  = await fetch('/api/library-codes');
    const data = await res.json();
    if (!res.ok || !Array.isArray(data)) throw new Error('Could not load library codes');
    select.innerHTML = '<option value="">— Select a library —</option>';
    data.forEach((code) => {
      const opt = document.createElement('option');
      opt.value       = code;
      opt.textContent = code;
      select.appendChild(opt);
    });
  } catch (err) {
    console.error('loadLibraryDropdown:', err);
    setStatus('Could not load library list.', true);
  }
}

async function loadDashboardData() {
  setStatus('Loading…', false);
  try {
    const previousLibrary = activeLibrary;
    const libraryCode  = document.getElementById('visLibrarySelect')?.value  || '';
    const selectedMode = document.getElementById('visItemModeSelect')?.value || 'total';
    itemCountMode = selectedMode === 'on_shelf' ? 'on_shelf' : 'total';
    activeLibrary = libraryCode;
    if (previousLibrary !== libraryCode) resetFloorView();
    updateZoomUi();

    // Swap floor plan image + zones for the selected library
    const config = getLibraryConfig(libraryCode);
    // Try DB first; fall back to hardcoded config if no DB data exists yet
    const dbZones = await loadZonesFromDb(libraryCode);
    activeShelfZones = dbZones || config.shelfZones;
    const img = document.getElementById('floorPlanImg');
    if (img && img.getAttribute('src') !== config.floorPlanUrl) {
      document.getElementById('floorPlaceholder')?.setAttribute('hidden', '');
      img.src = config.floorPlanUrl; // 'load' fires → resizeCanvas via DOMContentLoaded listener
    }
    if (isEditMode) exitEditMode();

    const params = new URLSearchParams();
    if (libraryCode) params.set('libraryCode', libraryCode);
    params.set('itemMode', itemCountMode);

    const res    = await fetch(`/api/library-collection-capacity?${params.toString()}`);
    const result = await res.json();
    if (!res.ok || !result.success) throw new Error(result.error || `HTTP ${res.status}`);

    if (result.item_mode) itemCountMode = result.item_mode;
    collectionsData = Array.isArray(result.rows) ? result.rows : [];

    const libraryRows = libraryCode
      ? collectionsData.filter((r) => r.item_library_code === libraryCode)
      : collectionsData;
    groupSummaries = buildGroupSummaryFromCollections(libraryRows);

    updateSummaryPanel();
    resizeCanvas();
    setStatus('', false);
    window.setTimeout(notifyParentFrameHeight, 100);
  } catch (err) {
    console.error('loadDashboardData:', err);
    collectionsData = [];
    groupSummaries  = [];
    updateSummaryPanel();
    resizeCanvas();
    setStatus('Failed to load capacity data.', true);
  }
}

async function refreshDashboard() {
  const btn = document.getElementById('visRefreshBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Refreshing…'; }
  await loadDashboardData();
  if (btn) { btn.disabled = false; btn.textContent = 'Refresh'; }
}

async function handleLogout() {
  try {
    const res = await fetch('/api/logout', { method: 'POST' });
    if (res.ok) window.location.href = '/login.html';
  } catch (err) {
    console.error('Logout error:', err);
    alert('Error logging out. Please try again.');
  }
}

function notifyParentFrameHeight() {
  if (window === window.parent) return;

  const root = document.documentElement || document.body;
  const body = document.body;
  const height = Math.max(
    root ? root.scrollHeight : 0,
    body ? body.scrollHeight : 0,
    root ? root.offsetHeight : 0,
    body ? body.offsetHeight : 0
  );

  if (!height) return;

  const nextHeight = Math.ceil(height);
  if (Math.abs(nextHeight - lastReportedFrameHeight) < 12) return;

  lastReportedFrameHeight = nextHeight;
  window.parent.postMessage({
    type: 'resize-embedded-frame',
    frameId: 'appDataCapacityFloorplanFrame',
    height: nextHeight,
  }, '*');
}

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
      interfaceName: 'appdata',
      tabId: 'appDataLibraryCapacityBtn'
    }, '*');
    return;
  }

  window.location.href = '/';
}

function navigateToCapacityCharts() {
  if (isEmbedded()) {
    window.parent.postMessage({
      type: 'embedded-tab-navigation',
      interfaceName: 'appdata',
      tabId: 'appDataLibraryCapacityBtn'
    }, '*');
    return;
  }

  window.location.href = '/library-collection-capacity.html';
}

// -----------------------------------------------------------------------------
// Zone editor
// -----------------------------------------------------------------------------
const HANDLE_KEYS       = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const HANDLE_HIT_RADIUS = 7;  // canvas pixels
const HANDLE_SIZE       = 7;  // canvas pixels (square side)

function getHandlePos(px, py, pw, ph, key) {
  const hx = key.includes('e') ? px + pw : key.includes('w') ? px : px + pw / 2;
  const hy = key.includes('s') ? py + ph : key.includes('n') ? py : py + ph / 2;
  return { hx, hy };
}

function hitTestHandle(xPx, yPx, px, py, pw, ph) {
  for (const key of HANDLE_KEYS) {
    const { hx, hy } = getHandlePos(px, py, pw, ph, key);
    if (Math.abs(xPx - hx) <= HANDLE_HIT_RADIUS && Math.abs(yPx - hy) <= HANDLE_HIT_RADIUS) return key;
  }
  return null;
}

function handleToCursor(key) {
  const map = { nw:'nw-resize', n:'n-resize', ne:'ne-resize', e:'e-resize',
                se:'se-resize', s:'s-resize', sw:'sw-resize', w:'w-resize' };
  return map[key] || 'move';
}

function drawHandles(ctx, px, py, pw, ph) {
  const hs = HANDLE_SIZE;
  for (const key of HANDLE_KEYS) {
    const { hx, hy } = getHandlePos(px, py, pw, ph, key);
    ctx.fillStyle   = '#6366f1';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth   = 1.5;
    ctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
    ctx.strokeRect(hx - hs / 2, hy - hs / 2, hs, hs);
  }
}

function renderZoneEditor(ctx, cw, ch) {
  for (let zi = 0; zi < activeShelfZones.length; zi++) {
    const zone      = activeShelfZones[zi];
    const isSelZone = zi === editSelectedZoneIdx;
    for (let si = 0; si < zone.shelves.length; si++) {
      const s  = zone.shelves[si];
      const px = (s.x / 100) * cw, py = (s.y / 100) * ch;
      const pw = (s.w / 100) * cw, ph = (s.h / 100) * ch;
      const isSelShelf = isSelZone && si === editSelectedShelfIdx;

      ctx.fillStyle = isSelShelf ? 'rgba(99,102,241,0.30)'
                    : isSelZone  ? 'rgba(99,102,241,0.12)'
                    :              'rgba(100,116,139,0.08)';
      ctx.fillRect(px, py, pw, ph);

      ctx.setLineDash(isSelShelf ? [] : [4, 3]);
      ctx.strokeStyle = isSelShelf ? 'rgba(99,102,241,0.95)'
                      : isSelZone  ? 'rgba(99,102,241,0.50)'
                      :              'rgba(100,116,139,0.40)';
      ctx.lineWidth = isSelShelf ? 2 : 1;
      ctx.strokeRect(px + 0.5, py + 0.5, pw - 1, ph - 1);
      ctx.setLineDash([]);

      // Bay dividers inside each shelf
      const bays     = s.bays || [];
      const bayCount = bays.length || 1;
      const bayVisualOrder = getShelfVisualBayIndices(s);
      if (bayCount > 1) {
        const isNarrow = pw < ph * 1.1;
        const topDownAxis = isNarrow ? 'h' : 'w';
        const bayVisualOrder = getShelfTopDownBayIndices(s, topDownAxis);
        ctx.strokeStyle = isSelShelf ? 'rgba(99,102,241,0.55)'
                        : isSelZone  ? 'rgba(99,102,241,0.30)'
                        :              'rgba(100,116,139,0.30)';
        ctx.lineWidth = 0.75;
        ctx.setLineDash([2, 3]);
        if (isNarrow) {
          const bayH = ph / bayCount;
          for (let bi = 1; bi < bayCount; bi++) {
            const ly = py + bayH * bi;
            ctx.beginPath(); ctx.moveTo(px + 1.5, ly); ctx.lineTo(px + pw - 1.5, ly); ctx.stroke();
          }
        } else {
          const bayW = pw / bayCount;
          for (let bi = 1; bi < bayCount; bi++) {
            const lx = px + bayW * bi;
            ctx.beginPath(); ctx.moveTo(lx, py + 1.5); ctx.lineTo(lx, py + ph - 1.5); ctx.stroke();
          }
        }
        ctx.setLineDash([]);
      }

      // Bay labels — bay number + row count drawn inside each bay area (edit mode)
      {
        const isNarrowLbl  = pw < ph * 1.1;
        const bayLblColor  = isSelShelf ? 'rgba(255,255,255,0.90)'
                           : isSelZone  ? 'rgba(99,102,241,0.80)'
                           :              'rgba(100,116,139,0.70)';
        const topDownAxis = isNarrowLbl ? 'h' : 'w';
        const bayVisualOrder = getShelfTopDownBayIndices(s, topDownAxis);
        for (let visIdx = 0; visIdx < bayCount; visIdx++) {
          const bayIdx = bayVisualOrder[visIdx];
          const bayRowCount = (bays[bayIdx] || { rows: 5 }).rows || 5;
          let bcx, bcy, bayDim;
          if (isNarrowLbl) {
            const bayH = ph / bayCount;
            bcx    = px + pw / 2;
            bcy    = py + bayH * visIdx + bayH / 2;
            bayDim = Math.min(pw, bayH);
          } else {
            const bayW = pw / bayCount;
            bcx    = px + bayW * visIdx + bayW / 2;
            bcy    = py + ph / 2;
            bayDim = Math.min(bayW, ph);
          }
          if (bayDim < 10) continue;
          const lblSize = Math.max(6, Math.min(9, bayDim * 0.28));
          ctx.save();
          ctx.font         = `${lblSize}px system-ui, sans-serif`;
          ctx.fillStyle    = bayLblColor;
          ctx.textAlign    = 'center';
          ctx.textBaseline = 'middle';
          if (isNarrowLbl && bayCount > 1) {
            ctx.translate(bcx, bcy);
            ctx.rotate(-Math.PI / 2);
            ctx.translate(-bcx, -bcy);
          }
          const lineH = lblSize + 1;
          ctx.fillText(`B${visIdx + 1}`, bcx, bcy - lineH * 0.5);
          ctx.fillText(`${bayRowCount}r`,  bcx, bcy + lineH * 0.5);
          ctx.restore();
        }
      }

      if (isConnectedDualShelf(s) && getShelfDepthRows(s) >= 2) {
        const depthAxis = getShelfDepthAxis(s);
        ctx.save();
        ctx.strokeStyle = isSelShelf ? 'rgba(99,102,241,0.70)'
                        : isSelZone  ? 'rgba(99,102,241,0.40)'
                        :              'rgba(100,116,139,0.35)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        if (depthAxis === 'h') {
          const ly = py + ph / 2;
          ctx.beginPath();
          ctx.moveTo(px + 1.5, ly);
          ctx.lineTo(px + pw - 1.5, ly);
          ctx.stroke();
        } else {
          const lx = px + pw / 2;
          ctx.beginPath();
          ctx.moveTo(lx, py + 1.5);
          ctx.lineTo(lx, py + ph - 1.5);
          ctx.stroke();
        }
        ctx.setLineDash([]);
        ctx.fillStyle = isSelShelf ? 'rgba(255,255,255,0.85)'
                      : isSelZone  ? 'rgba(99,102,241,0.70)'
                      :              'rgba(100,116,139,0.62)';
        ctx.font = '600 8px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (depthAxis === 'h') {
          ctx.fillText('Front', px + pw / 2, py + ph * 0.25);
          ctx.fillText('Back', px + pw / 2, py + ph * 0.75);
        } else {
          ctx.fillText('Front', px + pw * 0.25, py + ph / 2);
          ctx.fillText('Back', px + pw * 0.75, py + ph / 2);
        }
        ctx.restore();
      }

      // Shelf index badge (top-left corner)
      ctx.font         = 'bold 9px system-ui';
      ctx.fillStyle    = isSelZone ? 'rgba(99,102,241,0.9)' : 'rgba(100,116,139,0.7)';
      ctx.textAlign    = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(si, px + 3, py + 2);

      // Zone label — centered, rotated when taller than wide
      if (pw >= 14 && ph >= 10) {
        const labelText = zone.label || zone.groupName;
        const isNarrow  = pw < ph * 1.1;
        const textSize  = Math.max(7, Math.min(12, Math.min(pw, ph) * 0.36));
        ctx.save();
        ctx.font         = `bold ${textSize}px system-ui, sans-serif`;
        ctx.fillStyle    = isSelZone ? 'rgba(55,48,163,0.92)' : 'rgba(71,85,105,0.80)';
        ctx.textAlign    = 'center';
        ctx.textBaseline = 'middle';
        const cx = px + pw / 2;
        const cy = py + ph / 2;
        if (isNarrow) {
          ctx.translate(cx, cy);
          ctx.rotate(-Math.PI / 2);
          ctx.translate(-cx, -cy);
        }
        ctx.shadowColor = 'rgba(255,255,255,0.9)';
        ctx.shadowBlur  = 3;
        ctx.fillText(labelText, cx, cy);
        ctx.shadowBlur  = 0;
        ctx.restore();
      }

      if (isSelShelf) drawHandles(ctx, px, py, pw, ph);
    }
  }
}

function getSelectedRectPx(canvas) {
  const zone = activeShelfZones[editSelectedZoneIdx];
  if (!zone) return null;
  const s = zone.shelves[editSelectedShelfIdx];
  if (!s)    return null;
  const cw = canvas.width, ch = canvas.height;
  return { px: (s.x / 100) * cw, py: (s.y / 100) * ch,
           pw: (s.w / 100) * cw, ph: (s.h / 100) * ch, r: s };
}

function handleEditMouseDown(e) {
  const canvas = document.getElementById('floorCanvas');
  if (!canvas) return;
  const isMiddleButton = e.button === 1;
  const isShiftLeft = e.button === 0 && e.shiftKey;

  if (isMiddleButton || isShiftLeft) {
    if (!floorZoomEnabled()) return;
    e.preventDefault();
    isPanningFloor = true;
    floorPanStartX = e.clientX;
    floorPanStartY = e.clientY;
    floorPanOriginX = panX;
    floorPanOriginY = panY;
    canvas.style.cursor = 'grabbing';
    hideTooltip();
    return;
  }

  const { xPct, yPct, xPx, yPx } = toFloorPercent(e.clientX, e.clientY);
  const scaleM = getActiveFloorScale();

  // Check handle hit on selected rect first
  const sel = getSelectedRectPx(canvas);
  if (sel) {
    const handle = hitTestHandle(xPx, yPx, sel.px, sel.py, sel.pw, sel.ph);
    if (handle) {
      editDragState = { type: 'resize', handle, startXPct: xPct, startYPct: yPct, origRect: { ...sel.r } };
      return;
    }
  }

  // Check interior click across all zones → select that shelf
  for (let zi = 0; zi < activeShelfZones.length; zi++) {
    const zone = activeShelfZones[zi];
    for (let si = 0; si < zone.shelves.length; si++) {
      const s = zone.shelves[si];
      if (xPct >= s.x && xPct <= s.x + s.w && yPct >= s.y && yPct <= s.y + s.h) {
        editSelectedZoneIdx  = zi;
        editSelectedShelfIdx = si;
        const hitSide = getShelfSideHitInfo(s, xPct, yPct, scaleM);
        hoveredGroupName = zone.groupName;
        hoveredRect = s;
        hoveredShelfSideKey = isConnectedDualShelf(s) ? (hitSide?.sideKey || 'front') : null;
        const sel2 = document.getElementById('zoneEditorZoneSelect');
        if (sel2) sel2.value = String(zi);
        editDragState = { type: 'move', handle: null, startXPct: xPct, startYPct: yPct, origRect: { ...s } };
        renderFloor();
        updateEditActionButtons();
        return;
      }
    }
  }
}

function handleEditMouseMove(e) {
  const canvas = document.getElementById('floorCanvas');
  if (!canvas) return;

  if (isPanningFloor) {
    panX = floorPanOriginX + (e.clientX - floorPanStartX);
    panY = floorPanOriginY + (e.clientY - floorPanStartY);
    clampFloorPan();
    renderFloor();
    hideTooltip();
    canvas.style.cursor = 'grabbing';
    updateZoomUi();
    return;
  }

  const { xPct, yPct, xPx, yPx } = toFloorPercent(e.clientX, e.clientY);

  if (editDragState) {
    const zone = activeShelfZones[editSelectedZoneIdx];
    if (!zone) return;
    const s    = zone.shelves[editSelectedShelfIdx];
    if (!s)    return;
    const dx   = xPct - editDragState.startXPct;
    const dy   = yPct - editDragState.startYPct;
    const orig = editDragState.origRect;
    const MIN  = 1;

    if (editDragState.type === 'move') {
      s.x = parseFloat(Math.max(0, Math.min(100 - s.w, orig.x + dx)).toFixed(1));
      s.y = parseFloat(Math.max(0, Math.min(100 - s.h, orig.y + dy)).toFixed(1));
    } else {
      const h = editDragState.handle;
      let nx = orig.x, ny = orig.y, nw = orig.w, nh = orig.h;
      if (h.includes('e')) { nw = Math.max(MIN, orig.w + dx); }
      if (h.includes('w')) { nw = Math.max(MIN, orig.w - dx); nx = orig.x + orig.w - nw; }
      if (h.includes('s')) { nh = Math.max(MIN, orig.h + dy); }
      if (h.includes('n')) { nh = Math.max(MIN, orig.h - dy); ny = orig.y + orig.h - nh; }

      if (nx < 0) { nw += nx; nx = 0; }
      if (ny < 0) { nh += ny; ny = 0; }
      if (nx + nw > 100) nw = 100 - nx;
      if (ny + nh > 100) nh = 100 - ny;

      s.x = parseFloat(Math.max(0, nx).toFixed(1));
      s.y = parseFloat(Math.max(0, ny).toFixed(1));
      s.w = parseFloat(Math.max(MIN, nw).toFixed(1));
      s.h = parseFloat(Math.max(MIN, nh).toFixed(1));

      const snapInfo = applySnappedShelfLength(s, h, zone.groupName, getActiveFloorScale());
      if (snapInfo) {
        const modeText = snapInfo.mode === 'manual' ? 'Manual bays' : 'Auto bays';
        setStatus(
          `${modeText}: ${snapInfo.bayCount} bay${snapInfo.bayCount === 1 ? '' : 's'} @ 0.9m, depth ${snapInfo.snappedDepthM.toFixed(1)}m (${snapInfo.depthRows} row${snapInfo.depthRows === 1 ? '' : 's'})`,
          false,
        );
      }
    }
    renderFloor();
    updateZoneJsonOutput();
    return;
  }

  // No drag: update cursor from handle proximity
  const s2 = getSelectedRectPx(canvas);
  canvas.style.cursor = s2 && hitTestHandle(xPx, yPx, s2.px, s2.py, s2.pw, s2.ph)
    ? handleToCursor(hitTestHandle(xPx, yPx, s2.px, s2.py, s2.pw, s2.ph))
    : 'crosshair';
}

function handleEditMouseUp() {
  editDragState = null;
  isPanningFloor = false;
  const canvas = document.getElementById('floorCanvas');
  if (canvas) canvas.style.cursor = zoomLevel > 1 ? 'grab' : 'crosshair';
}

function updateZoneJsonOutput() {
  const ta = document.getElementById('zoneJsonOutput');
  if (!ta) return;
  ta.value = JSON.stringify(
    activeShelfZones.map((zone) => ({
      groupName: zone.groupName,
      label:     zone.label,
      shelves:   (zone.shelves || []).map((s) => ({
        x: +s.x.toFixed(1), y: +s.y.toFixed(1),
        w: +s.w.toFixed(1), h: +s.h.toFixed(1),
        direction: getShelfDirection(s),
        kind: getShelfKind(s),
        bayMode: getShelfBayMode(s),
        depthRows: getShelfDepthRows(s),
        bays: (s.bays || []).map((b) => ({
          rows: getBaySideForEditing(b, 'front', zone.groupName)?.rows || 5,
          collections: getBaySideForEditing(b, 'front', zone.groupName)?.collections || [],
          displayRows: getBaySideForEditing(b, 'front', zone.groupName)?.displayRows || [],
          sides: {
            front: {
              rows: getBaySideForEditing(b, 'front', zone.groupName)?.rows || 5,
              collections: getBaySideForEditing(b, 'front', zone.groupName)?.collections || [],
              displayRows: getBaySideForEditing(b, 'front', zone.groupName)?.displayRows || [],
            },
            back: {
              rows: getBaySideForEditing(b, 'back', zone.groupName)?.rows || 5,
              collections: getBaySideForEditing(b, 'back', zone.groupName)?.collections || [],
              displayRows: getBaySideForEditing(b, 'back', zone.groupName)?.displayRows || [],
            },
          },
        })),
      })),
    })),
    null, 2
  );
}

async function copyZoneJson() {
  const ta  = document.getElementById('zoneJsonOutput');
  const btn = document.getElementById('copyZoneJsonBtn');
  if (!ta) return;
  try {
    await navigator.clipboard.writeText(ta.value);
    if (btn) { btn.textContent = 'Copied ✓'; setTimeout(() => { btn.textContent = 'Copy JSON'; }, 2000); }
  } catch { ta.select(); }
}


// -----------------------------------------------------------------------------
// DB persistence for shelf zones
// -----------------------------------------------------------------------------
async function loadZonesFromDb(libraryCode) {
  if (!libraryCode) return null;
  try {
    const res  = await fetch(`/api/library-shelves?library=${encodeURIComponent(libraryCode)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return Array.isArray(data) && data.length > 0 ? migrateZonesToV2(data) : null;
  } catch (err) {
    console.warn('loadZonesFromDb:', err);
    return null;
  }
}

async function saveZonesToDb() {
  if (!activeLibrary) { setStatus('No library selected.', true); return; }
  const btn = document.getElementById('saveToDbBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
  try {
    const res  = await fetch('/api/library-shelves', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ library: activeLibrary, zones: activeShelfZones }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    setStatus(`Saved ${data.saved} zone(s) to database.`, false);
  } catch (err) {
    console.error('saveZonesToDb:', err);
    setStatus(`Save failed: ${err.message}`, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Save to DB'; }
  }
}

async function loadZonesFromDbAndApply() {
  if (!activeLibrary) { setStatus('No library selected.', true); return; }
  const btn = document.getElementById('loadFromDbBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Loading…'; }
  try {
    const zones = await loadZonesFromDb(activeLibrary);
    if (zones) {
      activeShelfZones = zones;
      if (isEditMode) { populateZoneEditorSelect(); updateZoneJsonOutput(); }
      resizeCanvas();
      setStatus(`Loaded ${zones.length} zone(s) from database.`, false);
    } else {
      setStatus('No saved zones found in database for this library.', false);
    }
  } catch (err) {
    setStatus(`Load failed: ${err.message}`, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Load from DB'; }
  }
}

function populateZoneEditorSelect() {
  const sel = document.getElementById('zoneEditorZoneSelect');
  if (!sel) return;
  sel.innerHTML = '';
  activeShelfZones.forEach((zone, i) => {
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = zone.label || zone.groupName;
    sel.appendChild(opt);
  });
  sel.value = String(editSelectedZoneIdx);
}

// Right-click handler � shows the bay editor popup next to the shelf
function handleEditContextMenu(e) {
  e.preventDefault();
  const canvas = document.getElementById('floorCanvas');
  if (!canvas) return;
  const { xPct, yPct } = toFloorPercent(e.clientX, e.clientY);
  const scaleM = getActiveFloorScale();
  for (let zi = 0; zi < activeShelfZones.length; zi++) {
    const zone = activeShelfZones[zi];
    for (let si = 0; si < zone.shelves.length; si++) {
      const s = zone.shelves[si];
      if (xPct >= s.x && xPct <= s.x + s.w && yPct >= s.y && yPct <= s.y + s.h) {
        editSelectedZoneIdx  = zi;
        editSelectedShelfIdx = si;
        const hitSide = getShelfSideHitInfo(s, xPct, yPct, scaleM);
        sideViewSelectedBayIdx = null;
        sideViewSelectedBaySide = isConnectedDualShelf(s) ? (hitSide?.sideKey || 'front') : 'front';
        const sel = document.getElementById('zoneEditorZoneSelect');
        if (sel) sel.value = String(zi);
        renderFloor();
        updateEditActionButtons();
        updateBayEditorPanel(si, e.clientX, e.clientY);
        return;
      }
    }
  }
}

function enterEditMode() {
  isEditMode           = true;
  editSelectedZoneIdx  = 0;
  editSelectedShelfIdx = 0;
  editDragState        = null;
  sideViewSelectedBayIdx = null;
  sideViewSelectedBaySide = 'front';
  const canvas = document.getElementById('floorCanvas');
  if (canvas) {
    canvas.removeEventListener('mousemove',  handleCanvasMouseMove);
    canvas.removeEventListener('mouseleave', handleCanvasMouseLeave);
    canvas.addEventListener('mousedown',   handleEditMouseDown);
    canvas.addEventListener('mousemove',   handleEditMouseMove);
    canvas.addEventListener('mouseup',     handleEditMouseUp);
    canvas.addEventListener('contextmenu', handleEditContextMenu);
  }
  document.getElementById('zoneEditorPanel')?.removeAttribute('hidden');
  document.getElementById('addRectBtn')?.removeAttribute('hidden');
  document.getElementById('deleteRectBtn')?.removeAttribute('hidden');
  populateZoneEditorSelect();
  updateZoneJsonOutput();
  updateEditActionButtons();
  renderFloor();
  updateZoomUi();
  const btn = document.getElementById('editZonesBtn');
  if (btn) btn.textContent = 'Exit Edit Mode';
}

function exitEditMode() {
  isEditMode    = false;
  editDragState = null;
  sideViewSelectedBayIdx = null;
  sideViewSelectedBaySide = 'front';
  document.getElementById('bayEditorSection')?.setAttribute('hidden', '');
  document.getElementById('bayCollectionPanel')?.setAttribute('hidden', '');
  const canvas = document.getElementById('floorCanvas');
  if (canvas) {
    canvas.removeEventListener('mousedown',    handleEditMouseDown);
    canvas.removeEventListener('mousemove',    handleEditMouseMove);
    canvas.removeEventListener('mouseup',      handleEditMouseUp);
    canvas.removeEventListener('contextmenu',  handleEditContextMenu);
    canvas.addEventListener('mousemove',  handleCanvasMouseMove);
    canvas.addEventListener('mouseleave', handleCanvasMouseLeave);
    canvas.style.cursor = 'crosshair';
  }
  document.getElementById('zoneEditorPanel')?.setAttribute('hidden', '');
  document.getElementById('addRectBtn')?.setAttribute('hidden', '');
  document.getElementById('deleteRectBtn')?.setAttribute('hidden', '');
  renderFloor();
  updateZoomUi();
  const btn = document.getElementById('editZonesBtn');
  if (btn) btn.textContent = 'Edit Zones';
}

// -----------------------------------------------------------------------------
// Zone editor — add / delete rect actions
// -----------------------------------------------------------------------------
function updateEditActionButtons() {
  const zone = activeShelfZones[editSelectedZoneIdx];
  const btn  = document.getElementById('deleteRectBtn');
  if (btn) btn.disabled = !zone || (zone.shelves || []).length === 0;
}

function addShelfToZone() {
  const zone = activeShelfZones[editSelectedZoneIdx];
  if (!zone) return;
  const defaultRows = ZONE_DEFAULT_ROWS[zone.groupName] || 5;
  const scaleM = getActiveFloorScale();
  const defaultLenM = FIXED_BAY_WIDTH_M * 3;
  const defaultWidthPct = getShelfLengthPctForAxis(defaultLenM, 'w', scaleM);
  const defaultDepthM = FIXED_BAY_DEPTH_M * 2;
  const defaultDepthPct = getShelfLengthPctForAxis(defaultDepthM, 'h', scaleM);
  if (!zone.shelves) zone.shelves = [];
  const shelf = {
    x: 10, y: 10,
    w: parseFloat(Math.min(85, Math.max(3, defaultWidthPct)).toFixed(1)),
    h: parseFloat(Math.max(0.6, defaultDepthPct).toFixed(1)),
    direction: 'forward',
    ...createConnectedDualShelf(zone.groupName, defaultRows),
  };
  syncShelfDepthRowsFromGeometry(shelf, zone.groupName, scaleM);
  syncShelfBaysFromGeometry(shelf, zone.groupName, { force: true, scaleM });
  zone.shelves.push(shelf);
  editSelectedShelfIdx = zone.shelves.length - 1;
  renderFloor();
  updateZoneJsonOutput();
  updateEditActionButtons();
  updateBayEditorPanel(editSelectedShelfIdx);
}

function deleteSelectedShelf() {
  const zone = activeShelfZones[editSelectedZoneIdx];
  if (!zone || (zone.shelves || []).length === 0) return;
  zone.shelves.splice(editSelectedShelfIdx, 1);
  editSelectedShelfIdx = Math.max(0, zone.shelves.length - 1);
  renderFloor();
  updateZoneJsonOutput();
  updateEditActionButtons();
  updateBayEditorPanel(editSelectedShelfIdx);
}

// -----------------------------------------------------------------------------
// Bay editor — per-shelf bay count and rows controls
// -----------------------------------------------------------------------------
function updateBayEditorPanel(shelfIdx, clientX, clientY) {
  const zone    = activeShelfZones[editSelectedZoneIdx];
  const section = document.getElementById('bayEditorSection');
  if (!section) return;
  if (!zone || !zone.shelves || zone.shelves.length === 0) {
    section.setAttribute('hidden', '');
    return;
  }
  // If coords provided, position the popup near the click
  if (clientX !== undefined && clientY !== undefined) {
    const pw = 480, margin = 12;
    let px = clientX + 14;
    let py = clientY - 24;
    if (px + pw > window.innerWidth  - margin) px = clientX - pw - 14;
    if (px < margin) px = margin;
    if (py < margin) py = margin;
    if (py + 500 > window.innerHeight - margin) py = window.innerHeight - 500 - margin;
    section.style.left = px + 'px';
    section.style.top  = py + 'px';
    section.removeAttribute('hidden');
  }
  renderShelfSideView(shelfIdx);
}

function addBayToShelf() {
  const zone = activeShelfZones[editSelectedZoneIdx];
  if (!zone) return;
  const shelf = zone.shelves[editSelectedShelfIdx];
  if (!shelf) return;
  if (!shelf.bays) shelf.bays = [];
  shelf.bayMode = 'manual';
  shelf.bays.push(createDefaultBay(zone.groupName));
  sideViewSelectedBayIdx = shelf.bays.length - 1; // auto-select the new bay
  renderFloor();
  updateZoneJsonOutput();
  updateBayEditorPanel(editSelectedShelfIdx);
}

function removeBayFromShelf() {
  const zone = activeShelfZones[editSelectedZoneIdx];
  if (!zone) return;
  const shelf = zone.shelves[editSelectedShelfIdx];
  if (!shelf || !shelf.bays || shelf.bays.length <= 1) return;
  shelf.bayMode = 'manual';
  shelf.bays.pop();
  renderFloor();
  updateZoneJsonOutput();
  updateBayEditorPanel(editSelectedShelfIdx);
}

function removeBayAtIndex(shelfIdx, bayIdx) {
  const zone = activeShelfZones[editSelectedZoneIdx];
  if (!zone) return;
  const shelf = zone.shelves[shelfIdx];
  if (!shelf || !shelf.bays || shelf.bays.length <= 1) return;
  shelf.bayMode = 'manual';
  shelf.bays.splice(bayIdx, 1);
  if (sideViewSelectedBayIdx !== null) {
    if (sideViewSelectedBayIdx >= shelf.bays.length) {
      sideViewSelectedBayIdx = shelf.bays.length - 1;
    }
  }
  renderFloor();
  updateZoneJsonOutput();
  renderShelfSideView(shelfIdx);
}

function updateBayRows(shelfIdx, bayIdx, delta, sideKey = sideViewSelectedBaySide) {
  const zone = activeShelfZones[editSelectedZoneIdx];
  if (!zone) return;
  const shelf = zone.shelves[shelfIdx];
  if (!shelf || !shelf.bays || !shelf.bays[bayIdx]) return;
  const cell = getBaySideForEditing(shelf.bays[bayIdx], sideKey, zone.groupName);
  if (!cell) return;
  const newRows = Math.max(1, (cell.rows || 5) + delta);
  cell.rows = newRows;
  // Remove any display-row indices now out of range after row count reduction
  if (Array.isArray(cell.displayRows)) {
    cell.displayRows = cell.displayRows.filter((i) => i < newRows);
  }
  const el = document.querySelector(`#bayRowsList [data-bay-rows="${bayIdx}"]`);
  if (el) el.textContent = cell.rows;
  renderFloor();
  updateZoneJsonOutput();
  // Refresh side view to reflect the changed row count
  renderShelfSideView(_shelfSvShelfIdx);
}

function setSelectedShelfAutoMode() {
  const zone = activeShelfZones[editSelectedZoneIdx];
  if (!zone) return;
  const shelf = zone.shelves[editSelectedShelfIdx];
  if (!shelf) return;

  shelf.bayMode = 'auto';
  const snapInfo = applySnappedShelfLength(shelf, null, zone.groupName, getActiveFloorScale());

  renderFloor();
  updateZoneJsonOutput();
  updateBayEditorPanel(editSelectedShelfIdx);

  if (snapInfo) {
    setStatus(
      `Auto bays enabled: ${snapInfo.bayCount} bay${snapInfo.bayCount === 1 ? '' : 's'} at 0.9m width, depth ${snapInfo.snappedDepthM.toFixed(1)}m`,
      false,
    );
  }
}

// -----------------------------------------------------------------------------
// Shelf side-view canvas — 2D front-face view of selected shelf
// -----------------------------------------------------------------------------

// Helper: draw a rounded-rect path into ctx (caller must call ctx.fill/stroke).
function _rrPath(ctx, x, y, w, h, r) {
  r = Math.min(r, Math.max(0, w / 2), Math.max(0, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function renderShelfSideView(shelfIdx) {
  _shelfSvShelfIdx = shelfIdx;
  const canvas = document.getElementById('shelfSideViewCanvas');
  if (!canvas) return;

  const zone    = activeShelfZones[editSelectedZoneIdx];
  const section = document.getElementById('bayEditorSection');
  if (!zone || !zone.shelves || zone.shelves.length === 0) {
    section?.setAttribute('hidden', '');
    return;
  }
  section?.removeAttribute('hidden');

  const shelf    = zone.shelves[shelfIdx] || zone.shelves[0];
  const bays     = shelf.bays || [];
  const bayCount = bays.length;
  const shelfDirection = getShelfDirection(shelf);
  const bayVisualOrder = getShelfVisualBayIndices(shelf);
  const bayMode  = getShelfBayMode(shelf);
  const depthRows = getShelfDepthRows(shelf);
  const shelfKind = getShelfKind(shelf);
  const showSideSwitch = shelfKind !== 'connected-dual' && depthRows >= 2;
  const showBayControls = shelfKind !== 'connected-dual';

  const sideSelect = document.getElementById('baySideSelect');
  if (sideSelect) {
    sideSelect.style.display = showSideSwitch ? '' : 'none';
    sideSelect.value = sideViewSelectedBaySide;
    sideSelect.disabled = !showSideSwitch;
    if (depthRows < 2) {
      sideViewSelectedBaySide = 'front';
      sideSelect.value = 'front';
    }
  }

  const directionSelect = document.getElementById('bayDirectionSelect');
  if (directionSelect) {
    directionSelect.value = shelfDirection;
  }

  const modeLabel = document.getElementById('bayModeLabel');
  if (modeLabel) {
    const bayModeText = shelfKind === 'connected-dual'
      ? 'connected dual-side'
      : bayMode === 'manual'
      ? 'manual override'
      : bayMode === 'auto'
        ? 'auto (0.9m bays)'
        : 'legacy';
    modeLabel.textContent = `Bay mode: ${bayModeText} · Direction: ${shelfDirection} · Depth: ${depthRows} row${depthRows === 1 ? '' : 's'}`;
  }
  const autoBtn = document.getElementById('bayAutoSyncBtn');
  if (autoBtn) {
    autoBtn.style.display = showBayControls ? '' : 'none';
    autoBtn.disabled = !showBayControls || bayMode === 'auto';
  }

  // Update header
  const header = document.getElementById('bayEditorHeader');
  if (header) header.textContent = `Shelf ${shelfIdx + 1} of ${zone.shelves.length} — ${zone.label || zone.groupName}`;

  // -- Layout constants -----------------------------------------------------
  const dpr      = window.devicePixelRatio || 1;
  const labelH   = 36;  // collection name + fill % strip at top of each bay
  const rowH     = 28;  // height of each row cell
  const shelfBrd = 3;   // shelf board thickness
  const rowCtrlH = 30;  // height of row ±1 control strip at the bottom
  const sideW    = 4;   // outer left/right frame panel width
  const addBayW  = showBayControls ? 38 : 0;  // width of the "+ Add Bay" column to the right

  const maxRows  = bayCount > 0
    ? Math.max(...bays.map((b) => (getBaySideForEditing(b, sideViewSelectedBaySide, zone.groupName)?.rows || 5)))
    : 5;
  const canvasH  = labelH + shelfBrd + maxRows * (rowH + shelfBrd) + rowCtrlH;

  // Width: fill parent container
  const containerW = (canvas.parentElement ? canvas.parentElement.clientWidth : 400) - 2; // -2 for border
  const minBayW    = 55;
  const innerW     = Math.max(0, containerW - sideW * 2 - addBayW);
  const bayColW    = Math.max(minBayW, bayCount > 0 ? innerW / bayCount : innerW);
  const svgW       = sideW * 2 + bayColW * bayCount + addBayW;

  canvas.width       = Math.round(svgW * dpr);
  canvas.height      = Math.round(canvasH * dpr);
  canvas.style.height = `${canvasH}px`;

  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, svgW, canvasH);

  // -- Geometry stats for fill rendering ------------------------------------
  const fScale        = (LIBRARY_FLOOR_CONFIGS[activeLibrary] || {}).scaleM || DEFAULT_FLOOR_SCALE_M;
  const shelfLenM     = getShelfLengthM(shelf, fScale);
  const bayLenM       = bayCount > 0 ? shelfLenM / bayCount : shelfLenM;
  const bayScale      = bayLenM > 0 ? bayColW / bayLenM : 1;
  const geomStats     = computeZoneGeomStats(zone, fScale);
  const totalDrawCapM = geomStats.totalGroupCapM;

  _shelfSvHitAreas = [];

  // -- Background ------------------------------------------------------------
  ctx.fillStyle = 'rgba(200,185,160,0.12)';
  _rrPath(ctx, 0, 0, svgW, canvasH, 6);
  ctx.fill();

  // -- Left side panel -------------------------------------------------------
  ctx.fillStyle = 'rgba(85,65,42,0.70)';
  ctx.fillRect(0, 0, sideW, canvasH);

  // -- Bay columns -----------------------------------------------------------
  for (let visIdx = 0; visIdx < bayCount; visIdx++) {
    const bayIdx     = bayVisualOrder[visIdx];
    const bx0        = sideW + visIdx * bayColW;
    const bayObj     = bays[bayIdx] || { rows: 5, collections: [], displayRows: [] };
    const bayCell    = getBaySideForEditing(bayObj, sideViewSelectedBaySide, zone.groupName);
    const bayRows    = bayCell.rows || 5;
    const assigned   = Array.isArray(bayCell.collections) ? bayCell.collections : [];
    const dispIdxs   = bayDisplayRowIndices(bayCell);
    const isSelected = bayIdx === sideViewSelectedBayIdx;

    const thisBayCapM = bayEffectiveCapM(bayCell, bayLenM);
    const bayCollRows = getBayCollectionRows(zone, bayCell, thisBayCapM, totalDrawCapM);
    const bayFillPct  = computeBayFillPctGeom(zone, bayCell, bayLenM, geomStats.collTotalCapM, geomStats.bayUsedMap);
    const bayUsedMv   = computeBayUsedM(zone, bayCell, bayLenM, geomStats.collTotalCapM, geomStats.bayUsedMap);
    const rowFills    = bayFillPct !== null ? computeBayRowFills(bayCell, bayLenM, bayUsedMv) : null;
    const bayFill     = bayFillPct !== null ? Math.max(0, Math.min(1, bayFillPct / 100)) : 0;

    // -- Label strip ------------------------------------------------------
    ctx.fillStyle = isSelected ? 'rgba(99,102,241,0.14)' : 'rgba(200,185,160,0.18)';
    ctx.fillRect(bx0, 0, bayColW, labelH);

    const maxLabelChars = Math.max(3, Math.floor(bayColW / 5.5));
    const rawLabel = assigned.length === 0 ? '—' : assigned.length === 1 ? assigned[0] : assigned[0] + '+';
    const label    = rawLabel.length > maxLabelChars ? rawLabel.slice(0, maxLabelChars - 1) + '…' : rawLabel;
    const labelCol = assigned.length > 0 ? getCollectionColor(assigned[0]) : 'rgba(160,148,132,0.75)';

    ctx.textAlign    = 'center';
    ctx.textBaseline = 'middle';
    ctx.font         = '600 9px system-ui,sans-serif';
    ctx.fillStyle    = labelCol;
    ctx.fillText(label, bx0 + bayColW / 2, 9);

    const fillStr = Number.isFinite(bayFillPct) ? `${bayFillPct.toFixed(0)}%` : '—';
    ctx.font      = '700 8.5px system-ui,sans-serif';
    ctx.fillStyle = getFillColor(bayFillPct) || '#94a3b8';
    ctx.fillText(fillStr, bx0 + bayColW / 2, 23);

    // × remove button (only when more than 1 bay)
    if (showBayControls && bayCount > 1) {
      const xBtnW = 11;
      const xBtnH = 11;
      const xBtnX = bx0 + bayColW - xBtnW - 2;
      const xBtnY = 2;
      ctx.fillStyle = 'rgba(185,28,28,0.18)';
      _rrPath(ctx, xBtnX, xBtnY, xBtnW, xBtnH, 2);
      ctx.fill();
      ctx.fillStyle    = 'rgba(185,28,28,0.9)';
      ctx.font         = 'bold 9px system-ui,sans-serif';
      ctx.textAlign    = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('×', xBtnX + xBtnW / 2, xBtnY + xBtnH / 2 + 0.5);
      _shelfSvHitAreas.push({ type: 'removeBay', bayIdx, x: xBtnX, y: xBtnY, w: xBtnW, h: xBtnH });
    }

    // Hit: select bay (whole label strip, but clicks on × already return early)
    _shelfSvHitAreas.push({ type: 'selectBay', bayIdx, x: bx0, y: 0, w: bayColW, h: labelH });

    // -- Top shelf board ---------------------------------------------------
    ctx.fillStyle = 'rgba(110,88,58,0.60)';
    ctx.fillRect(bx0, labelH, bayColW, shelfBrd);

    // -- Row cells ---------------------------------------------------------
    for (let ri = 0; ri < bayRows; ri++) {
      const rowTopY  = labelH + shelfBrd + ri * (rowH + shelfBrd);
      const isDisp   = dispIdxs.includes(ri);

      // Cell background
      ctx.fillStyle = isDisp ? 'rgba(199,210,254,0.22)' : 'rgba(215,200,178,0.22)';
      ctx.fillRect(bx0, rowTopY, bayColW, rowH);

      // Display-row top indicator stripe
      if (isDisp) {
        ctx.fillStyle = 'rgba(99,102,241,0.45)';
        ctx.fillRect(bx0, rowTopY, bayColW, 2);
      }

      // Books
      const rowFillV = rowFills
        ? Math.max(0, Math.min(1, isDisp ? rowFills.dispFill : rowFills.spineFill))
        : bayFill;
      if (rowFillV > 0 && bayCollRows.length > 0) {
        if (isDisp) {
          // Face-out display books
          const displayItemsPerRow = Math.max(1, getDisplayRowItemsPerRow(bayCell, bayLenM));
          const gapPx     = 1.5;
          const dispBookW = Math.max(4, (bayColW - 2 - gapPx * (displayItemsPerRow - 1)) / displayItemsPerRow);
          const nBooks    = Math.round(rowFillV * displayItemsPerRow);
          let bxx = bx0 + 1;
          for (let db = 0; db < nBooks; db++) {
            const c     = bayCollRows[db % bayCollRows.length];
            const bookH = Math.round(rowH * 0.72);
            const bookY = rowTopY + (rowH - bookH) / 2;
            ctx.globalAlpha = 0.85;
            ctx.fillStyle   = c.color;
            _rrPath(ctx, bxx, bookY, dispBookW, bookH, 1);
            ctx.fill();
            ctx.globalAlpha = 1;
            bxx += dispBookW + gapPx;
          }
        } else {
          // Spine-out books
          const fillPx = rowFillV * (bayColW - 1);
          const gapPx  = 0.4;
          let bxx = bx0 + 0.5;
          let ci  = 0;
          while (bxx < bx0 + fillPx) {
            const c       = bayCollRows[ci % bayCollRows.length];
            const bookWpx = Math.max(1.5, (c.widthMm / 1000) * bayScale - gapPx);
            if (bxx + bookWpx > bx0 + fillPx) break;
            const htFactor = 0.72 + 0.28 * (((ri * 11 + ci * 7 + visIdx * 5) % 13) / 13);
            const bookH    = Math.round(rowH * htFactor);
            const bookY    = rowTopY + rowH - bookH;
            ctx.globalAlpha = 0.90;
            ctx.fillStyle   = c.color;
            _rrPath(ctx, bxx, bookY, bookWpx, bookH, 0.4);
            ctx.fill();
            ctx.globalAlpha = 1;
            bxx += bookWpx + gapPx;
            ci++;
          }
        }
      }

      // Bottom shelf board
      ctx.fillStyle = 'rgba(110,88,58,0.60)';
      ctx.fillRect(bx0, rowTopY + rowH, bayColW, shelfBrd);

      // Hit: toggle row spine/display
      _shelfSvHitAreas.push({ type: 'rowToggle', bayIdx, rowIdx: ri, x: bx0, y: rowTopY, w: bayColW, h: rowH });
    }

    // -- Empty rows (bay shorter than maxRows — shade the gap) -------------
    if (bayRows < maxRows) {
      ctx.fillStyle = 'rgba(148,163,184,0.07)';
      ctx.fillRect(
        bx0,
        labelH + shelfBrd + bayRows * (rowH + shelfBrd),
        bayColW,
        (maxRows - bayRows) * (rowH + shelfBrd),
      );
    }

    // -- Row count controls (below all rows) -------------------------------
    const ctrlY  = labelH + shelfBrd + maxRows * (rowH + shelfBrd);
    const btnW   = 18;
    const btnH   = 18;
    const midX   = bx0 + bayColW / 2;

    // − button
    const mBtnX = midX - btnW - 10;
    ctx.fillStyle = 'rgba(100,116,139,0.15)';
    _rrPath(ctx, mBtnX, ctrlY + 6, btnW, btnH, 4);
    ctx.fill();
    ctx.fillStyle    = '#64748b';
    ctx.font         = 'bold 14px system-ui,sans-serif';
    ctx.textAlign    = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('−', mBtnX + btnW / 2, ctrlY + 6 + btnH / 2 + 0.5);
    _shelfSvHitAreas.push({ type: 'rowMinus', bayIdx, x: mBtnX, y: ctrlY + 6, w: btnW, h: btnH });

    // Row count label
    ctx.font      = '600 10px system-ui,sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(`${bayRows}r`, midX, ctrlY + 6 + btnH / 2);

    // + button
    const pBtnX = midX + 10;
    ctx.fillStyle = 'rgba(100,116,139,0.15)';
    _rrPath(ctx, pBtnX, ctrlY + 6, btnW, btnH, 4);
    ctx.fill();
    ctx.fillStyle    = '#64748b';
    ctx.font         = 'bold 14px system-ui,sans-serif';
    ctx.fillText('+', pBtnX + btnW / 2, ctrlY + 6 + btnH / 2 + 0.5);
    _shelfSvHitAreas.push({ type: 'rowPlus', bayIdx, x: pBtnX, y: ctrlY + 6, w: btnW, h: btnH });

    // -- Bay divider (right edge, except after last bay) -------------------
    if (visIdx < bayCount - 1) {
      ctx.fillStyle = 'rgba(85,65,42,0.70)';
      ctx.fillRect(bx0 + bayColW - 1, labelH, 2, canvasH - labelH - rowCtrlH);
    }

    // -- Selected bay highlight ---------------------------------------------
    if (isSelected) {
      ctx.strokeStyle = 'rgba(99,102,241,0.75)';
      ctx.lineWidth   = 2;
      ctx.strokeRect(bx0 + 1, 1, bayColW - 2, canvasH - rowCtrlH - 2);
    }
  }

  // -- Add Bay button --------------------------------------------------------
  if (showBayControls) {
    const addBayX = sideW + bayCount * bayColW;
    ctx.fillStyle   = 'rgba(99,102,241,0.10)';
    _rrPath(ctx, addBayX + 2, 8, addBayW - 6, canvasH - 16, 6);
    ctx.fill();
    ctx.strokeStyle = 'rgba(99,102,241,0.35)';
    ctx.lineWidth   = 1;
    ctx.setLineDash([3, 3]);
    _rrPath(ctx, addBayX + 2, 8, addBayW - 6, canvasH - 16, 6);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font         = 'bold 15px system-ui,sans-serif';
    ctx.fillStyle    = 'rgba(99,102,241,0.75)';
    ctx.textAlign    = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('+', addBayX + (addBayW - 4) / 2, canvasH / 2);
    _shelfSvHitAreas.push({ type: 'addBay', x: addBayX + 2, y: 8, w: addBayW - 6, h: canvasH - 16 });
  }

  // -- Right side panel ------------------------------------------------------
  ctx.fillStyle = 'rgba(85,65,42,0.70)';
  ctx.fillRect(svgW - sideW, 0, sideW, canvasH);

  // Render collection panel for currently selected bay
  renderCollectionPanel(shelfIdx);
}

// -----------------------------------------------------------------------------
// Collection assignment panel (DOM, below the side-view canvas)
// -----------------------------------------------------------------------------
function renderCollectionPanel(shelfIdx) {
  const panel = document.getElementById('bayCollectionPanel');
  if (!panel) return;

  if (sideViewSelectedBayIdx === null) {
    panel.setAttribute('hidden', '');
    return;
  }

  const zone  = activeShelfZones[editSelectedZoneIdx];
  const shelf = zone && zone.shelves[shelfIdx];
  const bay   = shelf && shelf.bays && shelf.bays[sideViewSelectedBayIdx];
  if (!bay) { panel.setAttribute('hidden', ''); return; }
  const bayCell = getBaySideForEditing(bay, sideViewSelectedBaySide, zone.groupName);
  if (!bayCell) { panel.setAttribute('hidden', ''); return; }

  panel.removeAttribute('hidden');

  const header = document.getElementById('bayCollPanelHeader');
  if (header) {
    const sideLabel = sideViewSelectedBaySide === 'back' ? 'Back' : 'Front';
    header.textContent = `Bay ${getBayVisualNumber(shelf, sideViewSelectedBayIdx)} (${sideLabel}) — assign collections`;
  }

  const list = document.getElementById('bayCollPanelList');
  if (!list) return;
  list.innerHTML = '';

  // Build sorted list of available collection codes for this zone + library
  const availCodes = collectionsData
    .filter((r) => {
      if (COLLECTION_GROUP_MAP[r.item_collection] !== zone.groupName) return false;
      if (activeLibrary && r.item_library_code !== activeLibrary) return false;
      return true;
    })
    .map((r) => r.item_collection)
    .filter((c, i, a) => a.indexOf(c) === i)
    .sort();

  if (availCodes.length === 0) {
    const msg = document.createElement('span');
    msg.style.cssText = 'font-size:0.78rem;color:var(--text-tertiary);font-style:italic;';
    msg.textContent = 'No collection data loaded for this zone yet.';
    list.appendChild(msg);
    return;
  }

  const assigned     = Array.isArray(bayCell.collections) ? bayCell.collections : [];
  const bayIdxSnap   = sideViewSelectedBayIdx; // capture for closures

  availCodes.forEach((code) => {
    const isOn   = assigned.includes(code);
    const color  = getCollectionColor(code);
    const label  = document.createElement('label');
    label.style.cssText = [
      'display:flex;align-items:center;gap:0.25rem;font-size:0.78rem;cursor:pointer;',
      'padding:0.18rem 0.4rem;border-radius:5px;border:1px solid;white-space:nowrap;user-select:none;',
      `border-color:${isOn ? color : 'var(--border-primary)'};`,
      `background:${isOn ? color + '22' : 'var(--bg-secondary)'};`,
      `color:${isOn ? 'var(--text-primary)' : 'var(--text-secondary)'};`,
    ].join('');

    const cb = document.createElement('input');
    cb.type    = 'checkbox';
    cb.checked = isOn;
    cb.style.cssText = 'margin:0;cursor:pointer;accent-color:var(--accent-primary,#6366f1);';

    const dot = document.createElement('span');
    dot.style.cssText = `display:inline-block;width:8px;height:8px;border-radius:50%;background:${color};flex-shrink:0;`;

    label.appendChild(cb);
    label.appendChild(dot);
    label.appendChild(document.createTextNode('\u00a0' + code));

    cb.addEventListener('change', () => {
      toggleBayCollection(shelfIdx, bayIdxSnap, code, sideViewSelectedBaySide);
      renderShelfSideView(shelfIdx);
    });

    list.appendChild(label);
  });
}

// -----------------------------------------------------------------------------
// Side-view canvas event handlers
// -----------------------------------------------------------------------------
function handleShelfSideViewClick(e) {
  const canvas = document.getElementById('shelfSideViewCanvas');
  if (!canvas) return;
  const cr   = canvas.getBoundingClientRect();
  const xCss = (e.clientX - cr.left) * (canvas.width  / (cr.width  * (window.devicePixelRatio || 1)));
  const yCss = (e.clientY - cr.top)  * (canvas.height / (cr.height * (window.devicePixelRatio || 1)));

  for (const area of _shelfSvHitAreas) {
    if (xCss >= area.x && xCss <= area.x + area.w && yCss >= area.y && yCss <= area.y + area.h) {
      const si = _shelfSvShelfIdx;
      switch (area.type) {
        case 'removeBay':
          // Check first: this target is drawn on top of 'selectBay', so process before select
          removeBayAtIndex(si, area.bayIdx);
          break;
        case 'selectBay':
          sideViewSelectedBayIdx = (sideViewSelectedBayIdx === area.bayIdx) ? null : area.bayIdx;
          renderShelfSideView(si);
          break;
        case 'rowToggle':
          toggleRowDisplayMode(si, area.bayIdx, area.rowIdx, sideViewSelectedBaySide);
          renderShelfSideView(si);
          break;
        case 'rowMinus':
          updateBayRows(si, area.bayIdx, -1, sideViewSelectedBaySide);
          break; // renderShelfSideView called inside updateBayRows now
        case 'rowPlus':
          updateBayRows(si, area.bayIdx, 1, sideViewSelectedBaySide);
          break;
        case 'addBay':
          addBayToShelf();
          break;
        default: break;
      }
      return;
    }
  }
}

function handleShelfSideViewMouseMove(e) {
  const canvas = document.getElementById('shelfSideViewCanvas');
  if (!canvas) return;
  const cr   = canvas.getBoundingClientRect();
  const xCss = (e.clientX - cr.left) * (canvas.width  / (cr.width  * (window.devicePixelRatio || 1)));
  const yCss = (e.clientY - cr.top)  * (canvas.height / (cr.height * (window.devicePixelRatio || 1)));

  let hit = false;
  for (const area of _shelfSvHitAreas) {
    if (xCss >= area.x && xCss <= area.x + area.w && yCss >= area.y && yCss <= area.y + area.h) {
      hit = true;
      break;
    }
  }
  canvas.style.cursor = hit ? 'pointer' : 'default';
}

// -----------------------------------------------------------------------------
// Mouse events (normal / hover mode)
// -----------------------------------------------------------------------------
function handleCanvasMouseMove(e) {
  const canvas = document.getElementById('floorCanvas');
  if (!canvas || !activeLibrary) return;

  if (isPanningFloor) {
    panX = floorPanOriginX + (e.clientX - floorPanStartX);
    panY = floorPanOriginY + (e.clientY - floorPanStartY);
    clampFloorPan();
    renderFloor();
    hideTooltip();
    canvas.style.cursor = 'grabbing';
    updateZoomUi();
    return;
  }

  const { xPct, yPct } = toFloorPercent(e.clientX, e.clientY);
  const scaleM = (LIBRARY_FLOOR_CONFIGS[activeLibrary] || {}).scaleM || DEFAULT_FLOOR_SCALE_M;

  // Find the specific zone AND rect being hovered
  let hitZone = null, hitRect = null, hitSideKey = null;
  outer: for (const zone of activeShelfZones) {
    for (const s of zone.shelves) {
      if (xPct >= s.x && xPct <= s.x + s.w && yPct >= s.y && yPct <= s.y + s.h) {
        hitZone = zone;
        hitRect = s;
        hitSideKey = isConnectedDualShelf(s)
          ? (getShelfSideHitInfo(s, xPct, yPct, scaleM)?.sideKey || 'front')
          : null;
        break outer;
      }
    }
  }

  const newHovered = hitZone ? hitZone.groupName : null;
  const needsRedraw = newHovered !== hoveredGroupName || hitRect !== hoveredRect || hitSideKey !== hoveredShelfSideKey;
  hoveredGroupName = newHovered;
  hoveredRect      = hitRect;
  hoveredShelfSideKey = hitZone && hitRect && isConnectedDualShelf(hitRect) ? (hitSideKey || 'front') : null;

  if (needsRedraw) {
    renderFloor();
    updateSummaryPanel();
  }
  if (hitZone) {
    showTooltip(e.clientX, e.clientY, hitZone, hitRect, hitSideKey || 'front');
  } else {
    hideTooltip();
  }

  canvas.style.cursor = zoomLevel > 1 ? 'grab' : 'crosshair';
}

function handleCanvasMouseLeave() {
  isPanningFloor = false;
  if (hoveredGroupName !== null || hoveredRect !== null || hoveredShelfSideKey !== null) {
    hoveredGroupName = null;
    hoveredRect      = null;
    hoveredShelfSideKey = null;
    renderFloor();
    updateSummaryPanel();
  }
  hideTooltip();
  const canvas = document.getElementById('floorCanvas');
  if (canvas) canvas.style.cursor = zoomLevel > 1 ? 'grab' : 'crosshair';
}

function handleCanvasMouseDown(e) {
  if (!floorZoomEnabled()) return;
  const isMiddleButton = e.button === 1;
  const isShiftLeft = e.button === 0 && e.shiftKey;
  if (!isMiddleButton && !isShiftLeft) return;

  e.preventDefault();
  const canvas = document.getElementById('floorCanvas');
  if (!canvas) return;

  isPanningFloor = true;
  floorPanStartX = e.clientX;
  floorPanStartY = e.clientY;
  floorPanOriginX = panX;
  floorPanOriginY = panY;
  canvas.style.cursor = 'grabbing';
  hideTooltip();
}

function handleCanvasMouseUp() {
  if (!isPanningFloor) return;
  isPanningFloor = false;
  const canvas = document.getElementById('floorCanvas');
  if (canvas) canvas.style.cursor = zoomLevel > 1 ? 'grab' : 'crosshair';
}

function handleCanvasWheel(e) {
  if (!floorZoomEnabled()) return;
  e.preventDefault();
  const factor = e.deltaY < 0 ? ZOOM_STEP : (1 / ZOOM_STEP);
  applyZoomAroundPoint(e.clientX, e.clientY, factor);
}

function zoomInAtCenter() {
  const canvas = document.getElementById('floorCanvas');
  if (!canvas) return;
  const cr = canvas.getBoundingClientRect();
  applyZoomAroundPoint(cr.left + (cr.width / 2), cr.top + (cr.height / 2), ZOOM_STEP);
}

function zoomOutAtCenter() {
  const canvas = document.getElementById('floorCanvas');
  if (!canvas) return;
  const cr = canvas.getBoundingClientRect();
  applyZoomAroundPoint(cr.left + (cr.width / 2), cr.top + (cr.height / 2), 1 / ZOOM_STEP);
}

// -----------------------------------------------------------------------------
// Init
// -----------------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', () => {
  const img    = document.getElementById('floorPlanImg');
  const canvas = document.getElementById('floorCanvas');

  if (img) {
    img.addEventListener('load', resizeCanvas);
    // Handle image already cached
    if (img.complete && img.naturalWidth > 0) resizeCanvas();
    img.addEventListener('error', () => {
      setStatus(`Floor plan image not found: ${img.getAttribute('src')}`, true);
      const ph = document.getElementById('floorPlaceholder');
      if (ph) ph.hidden = false;
    });
  }

  if (canvas) {
    canvas.addEventListener('mousemove',  handleCanvasMouseMove);
    canvas.addEventListener('mouseleave', handleCanvasMouseLeave);
    canvas.addEventListener('mousedown', handleCanvasMouseDown);
    canvas.addEventListener('wheel', handleCanvasWheel, { passive: false });
    canvas.addEventListener('auxclick', (e) => {
      if (e.button === 1) e.preventDefault();
    });
  }

  document.addEventListener('mouseup', handleCanvasMouseUp);

  window.addEventListener('resize', () => {
    resizeCanvas();
    notifyParentFrameHeight();
  });

  document.getElementById('mainMenuBtn')?.addEventListener('click', navigateToMainMenu);
  document.getElementById('capacityChartsBtn')?.addEventListener('click', navigateToCapacityCharts);
  document.getElementById('logoutBtn')?.addEventListener('click', handleLogout);
  document.getElementById('visRefreshBtn')?.addEventListener('click', refreshDashboard);
  document.getElementById('visLibrarySelect')?.addEventListener('change', loadDashboardData);
  document.getElementById('visItemModeSelect')?.addEventListener('change', loadDashboardData);
  document.getElementById('visShelfModeSelect')?.addEventListener('change', (e) => {
    shelfViewMode = e.target.value;
    renderFloor();
  });
  document.getElementById('zoomInBtn')?.addEventListener('click', zoomInAtCenter);
  document.getElementById('zoomOutBtn')?.addEventListener('click', zoomOutAtCenter);
  document.getElementById('zoomFitBtn')?.addEventListener('click', () => {
    if (!floorZoomEnabled()) return;
    resetFloorView();
    renderFloor();
  });

  document.getElementById('editZonesBtn')?.addEventListener('click', () => {
    if (isEditMode) exitEditMode(); else enterEditMode();
  });
  document.getElementById('copyZoneJsonBtn')?.addEventListener('click', copyZoneJson);
  document.getElementById('saveToDbBtn')?.addEventListener('click', saveZonesToDb);
  document.getElementById('loadFromDbBtn')?.addEventListener('click', loadZonesFromDbAndApply);
  document.getElementById('addRectBtn')?.addEventListener('click', addShelfToZone);
  document.getElementById('deleteRectBtn')?.addEventListener('click', deleteSelectedShelf);
  document.getElementById('shelfSideViewCanvas')?.addEventListener('click', handleShelfSideViewClick);
  document.getElementById('shelfSideViewCanvas')?.addEventListener('mousemove', handleShelfSideViewMouseMove);
  document.getElementById('bayEditorCloseBtn')?.addEventListener('click', () => {
    document.getElementById('bayEditorSection')?.setAttribute('hidden', '');
    document.getElementById('bayCollectionPanel')?.setAttribute('hidden', '');
    sideViewSelectedBayIdx = null;
    sideViewSelectedBaySide = 'front';
  });
  document.getElementById('bayAutoSyncBtn')?.addEventListener('click', setSelectedShelfAutoMode);
  document.getElementById('baySideSelect')?.addEventListener('change', (e) => {
    const val = e.target.value === 'back' ? 'back' : 'front';
    sideViewSelectedBaySide = val;
    if (_shelfSvShelfIdx != null) renderShelfSideView(_shelfSvShelfIdx);
  });
  document.getElementById('bayDirectionSelect')?.addEventListener('change', (e) => {
    const zone = activeShelfZones[editSelectedZoneIdx];
    if (!zone || _shelfSvShelfIdx == null) return;
    const shelf = zone.shelves[_shelfSvShelfIdx];
    if (!shelf) return;
    shelf.direction = e.target.value === 'reverse' ? 'reverse' : 'forward';
    renderFloor();
    updateZoneJsonOutput();
    renderShelfSideView(_shelfSvShelfIdx);
  });

  window.setTimeout(notifyParentFrameHeight, 150);
  // Dismiss popup when clicking outside it
  document.addEventListener('mousedown', (e) => {
    const sec = document.getElementById('bayEditorSection');
    if (sec && !sec.hasAttribute('hidden') && !sec.contains(e.target)) {
      const canvas = document.getElementById('floorCanvas');
      // Only dismiss if the click is NOT on the floor canvas (canvas handles its own right-click)
      if (!canvas || !canvas.contains(e.target)) {
        sec.setAttribute('hidden', '');
        document.getElementById('bayCollectionPanel')?.setAttribute('hidden', '');
        sideViewSelectedBayIdx = null;
        sideViewSelectedBaySide = 'front';
      }
    }
  });
  document.getElementById('zoneEditorZoneSelect')?.addEventListener('change', (e) => {
    editSelectedZoneIdx  = parseInt(e.target.value, 10) || 0;
    editSelectedShelfIdx = 0;
    renderFloor();
    updateEditActionButtons();
    document.getElementById('bayEditorSection')?.setAttribute('hidden', '');
  });

  // Initialise with default zones before a library is selected
  activeShelfZones = deepCopyZones(migrateZonesToV2(DEFAULT_SHELF_ZONES));

  // Pre-populate summary panel placeholder, then load
  updateZoomUi();
  updateSummaryPanel();
  loadLibraryDropdown().then(loadDashboardData);
});
