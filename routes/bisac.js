// Route: /api/bisac
// Looks up a book in the local database (bookdatadev + barcodesearch subjects table),
// then maps the collected subjects to a BISAC classification.
//
// Lookup priority: barcode → isbn (via isbndata) → title / author (via bookdatadev)
//
// Usage:
//   /api/bisac?barcode=30610000012345
//   /api/bisac?isbn=9780441013593
//   /api/bisac?title=Dune&author=Herbert
//   /api/bisac?title=Dune
//
// Returns:
//   { bisac, bisac_code, confidence, matched_on, subjects, book, query }

const express = require('express');

// ---------------------------------------------------------------------------
// BISAC keyword map — loaded from the bisac_keyword_map table.
// Rows are ordered by id ASC so more-specific entries remain first.
// The map is cached in memory; call POST /api/bisac/reload-map to refresh
// it after editing the table without restarting the server.
// ---------------------------------------------------------------------------

/** In-memory cache for the keyword map rows. */
let cachedKeywordMap = null;

/**
 * Load all rows from bisac_keyword_map ordered by id.
 * Each row: { id, keywords, category, code }
 */
async function loadBisacKeywordMap(pool) {
  const result = await pool.query(
    'SELECT id, keywords, category, code FROM bisac_keyword_map ORDER BY id ASC'
  );
  console.log(`[BISAC] Loaded ${result.rows.length} keyword map entries from DB`);
  return result.rows;
}

/**
 * Return the cached keyword map, querying the DB on first call.
 */
async function getKeywordMap(pool) {
  if (!cachedKeywordMap) {
    cachedKeywordMap = await loadBisacKeywordMap(pool);
  }
  return cachedKeywordMap;
}

/**
 * Discard the in-memory cache and reload from the DB.
 */
async function reloadBisacKeywordMap(pool) {
  cachedKeywordMap = await loadBisacKeywordMap(pool);
  return cachedKeywordMap;
}

// ---------------------------------------------------------------------------
// BISAC categories — loaded from the bisac_categories table.
// Provides a code → { category, type, age } lookup used to restrict keyword
// map matching to FICTION or NONFICTION entries based on item_category1.
// ---------------------------------------------------------------------------

/** In-memory cache: code (string) → { category, type, age } */
let cachedBisacCategories = null;

/**
 * Load all rows from bisac_categories.
 * Returns a plain object keyed by BISAC code.
 */
async function loadBisacCategories(pool) {
  const result = await pool.query(
    'SELECT code, category, type, age FROM bisac_categories ORDER BY code ASC'
  );
  console.log(`[BISAC] Loaded ${result.rows.length} entries from bisac_categories`);
  const map = {};
  for (const row of result.rows) {
    map[row.code] = { category: row.category, type: row.type, age: row.age };
  }
  return map;
}

/**
 * Return the cached bisac_categories map, querying the DB on first call.
 */
async function getBisacCategories(pool) {
  if (!cachedBisacCategories) {
    cachedBisacCategories = await loadBisacCategories(pool);
  }
  return cachedBisacCategories;
}

/**
 * Discard and reload both the keyword map and the categories cache.
 */
async function reloadAllBisacCaches(pool) {
  cachedKeywordMap      = await loadBisacKeywordMap(pool);
  cachedBisacCategories = await loadBisacCategories(pool);
  return { keywordMapEntries: cachedKeywordMap.length, categoryEntries: Object.keys(cachedBisacCategories).length };
}

// ---------------------------------------------------------------------------
// Item type detection
// ---------------------------------------------------------------------------

/**
 * Derive 'FICTION' or 'NONFICTION' from the raw item_category1 string stored
 * in bookdatadev.  Returns null only when item_category1 is empty/absent.
 *
 * Category codes known to be NONFICTION are listed explicitly in NONFICTION_CATEGORIES.
 * Every other non-empty category (including specific fiction genres like CRIME, SCIFI-FAN,
 * ROMANCE, HORROR, etc.) is treated as FICTION.
 */
const NONFICTION_CATEGORIES = new Set([
  'NONFIC',
  'NF-BIOG', 'NF-HEALTH', 'NF-FOOD', 'NF-SOCIETY', 'NF-ARTCRFT',
  'NF-SCIENCE', 'NF-BUSINES', 'NF-HSEGRDN', 'NF-HISTORY',
  'NF-FAMILY', 'NF-TRAVEL', 'NF-LIT', 'NF-CRIME', 'NF-SPORT',
  'NF-COMPUTR', 'NF-LIFESTY', 'NF-TECHNOL', 'NF-LANG', 'NF-ENTMENT',
  'NF-ART', 'NF-NATURE', 'NF-COOKING', 'NF-AUST', 'NF-MUSIC',
  'NF-GARDEN', 'NF-FINANCE', 'NF-CRAFT', 'NF-LIFESK', 'NF-TRANSPT',
  'NF-GENEALO', 'NON-FICTION', 'NONFICTION', 'YOUNG ADULT NONFICTION', 'JUVENILE NONFICTION',
]);

/**
 * Collection codes that do not map well to any BISAC category.
 * Items in these collections are automatically assigned 'GENERAL / Unclassified'
 * with confidence 'excluded', bypassing keyword scoring entirely.
 */
const EXCLUDED_COLLECTIONS = new Set([
  'DVD', 'MAGAZINE','J-LOTE', 'SINHALESE', 'PANJABI', 'HINDI', 'ARABIC',
  'ITALIAN', 'TAMIL', 'CHINESE', 'GREEK', 'URDU', 'VIETNAMESE',
]);

function getItemTypeFromCategory(itemCategory1) {
  if (!itemCategory1) return null;
  const normalised = itemCategory1.toUpperCase().trim();
  return NONFICTION_CATEGORIES.has(normalised) ? 'NONFICTION' : 'FICTION';
}

// ---------------------------------------------------------------------------
// BISAC mapping
// ---------------------------------------------------------------------------

/**
 * True when a keyword map row's BISAC code resolves to a FICTION-type entry
 * in bisac_categories (type contains "FICTION" but not "NON").
 */
function isFictionEntry(row, bisacCategories) {
  if (!row.code) return false;
  const cat = bisacCategories[row.code];
  if (!cat || !cat.type) return false;
  const t = cat.type.toUpperCase();
  return t.includes('FICTION') && !t.includes('NON');
}

/**
 * True when a category name is a broad "General" catch-all:
 * matches any category ending in "/ General" or "/ GENERAL" etc., or
 * the fallback "GENERAL / Unclassified".
 */
function isGeneralCategory(category) {
  const lower = category.toLowerCase().replace(/\s+/g, ' ').trim();
  return lower.endsWith('/ general') || lower.endsWith('/general') || lower === 'general / unclassified';
}

/**
 * Map item_category2 to the appropriate general fiction BISAC category name.
 * YOUNGADULT → YOUNG ADULT FICTION / General
 * JUVENILE   → JUVENILE FICTION / General
 * ADULT / anything else → FICTION / General
 */
function getFictionFallbackCategory(itemCategory2) {
  if (!itemCategory2) return 'FICTION / General';
  const norm = itemCategory2.toUpperCase().replace(/[-_\s]+/g, '');
  if (norm === 'YOUNGADULT' || norm === 'YA') return 'YOUNG ADULT FICTION / General';
  if (norm === 'JUVENILE' || norm === 'JUV' || norm === 'CHILDREN') return 'JUVENILE FICTION / General';
  return 'FICTION / General';
}

/**
 * Map item_category2 to the appropriate general nonfiction BISAC category name.
 * YOUNGADULT → YOUNG ADULT NONFICTION / General
 * JUVENILE   → JUVENILE NONFICTION / General
 * ADULT / anything else → null (fall through to GENERAL / Unclassified)
 */
function getNonfictionFallbackCategory(itemCategory2) {
  if (!itemCategory2) return null;
  const norm = itemCategory2.toUpperCase().replace(/[-_\s]+/g, '');
  if (norm === 'YOUNGADULT' || norm === 'YA') return 'YOUNG ADULT NONFICTION / General';
  if (norm === 'JUVENILE' || norm === 'JUV' || norm === 'CHILDREN') return 'JUVENILE NONFICTION / General';
  return null;
}

/**
 * Score all keyword map entries against a subject list and return the best match.
 *
 * Scoring model (applied to both FICTION and NONFICTION paths):
 *   - Each keyword row earns 1 point for every individual subject string that
 *     contains its keyword.  A keyword matching 3 subjects scores 3 points.
 *   - Every matching row is scored; the category with the highest cumulative
 *     total wins.  Ties are broken by keyword map order (lowest id first).
 *   - Confidence reflects total score: ≥ 3 → 'high', 1–2 → 'medium', 0 → 'low'
 *     (fallback).
 *   - matchedOn is a deduplicated comma-joined list of all subject strings that
 *     contributed to the winning category.
 *
 * Strategy for FICTION items (when bisac_categories is available):
 *   1. Normalise subjects — strip trailing punctuation so "Fiction." becomes
 *      "fiction" and cannot accidentally trigger a genre-level keyword.
 *   2. Score only SPECIFIC fiction subcategories (FICTION-type entries in
 *      bisac_categories whose category does NOT end in "/ General").
 *      This prevents "Fiction." from hijacking the result.
 *   3. If no specific entry scored > 0, fall back to the age-appropriate
 *      general fiction category (JUVENILE FICTION / General, YOUNG ADULT
 *      FICTION / General, or FICTION / General) derived from item_category2.
 *      Never return GENERAL / Unclassified for a known FICTION item.
 *
 * Strategy for NONFICTION / unknown items:
 *   Two scoring passes — specific entries first, general catch-alls second —
 *   filtered to the correct broad type when bisac_categories is available.
 *   The general pass runs only when the specific pass scores zero.
 *
 * @param {string[]}    subjects        - raw subject strings from barcodesearch
 * @param {object[]}    keywordMap      - rows from bisac_keyword_map
 * @param {object}      bisacCategories - code → { category, type, age } from bisac_categories
 * @param {string|null} itemType        - 'FICTION', 'NONFICTION', or null
 * @param {string|null} itemCategory2   - raw item_category2 value used to pick the general fiction fallback
 */
function mapSubjectsToBisac(subjects = [], keywordMap = [], bisacCategories = {}, itemType = null, itemCategory2 = null, includeScoreDetail = false) {
  // Normalise: lowercase + strip trailing punctuation/whitespace
  const normalised = subjects.map(s =>
    s.toLowerCase().replace(/[.\-,;:!?]+$/, '').trim()
  );

  const hasCategoryData = Object.keys(bisacCategories).length > 0;

  // ---------------------------------------------------------------------------
  // Scoring helpers
  // ---------------------------------------------------------------------------

  /**
   * Accumulate scores for an array of keyword-map rows against normalised subjects.
   * Returns a Map: category → { code, score, matchedSubjects[], keywordEvidence }
   * Each row contributes 1 point per subject string that contains its keyword.
   * When multiple rows share the same category, their points are summed.
   * Ordering within the map reflects keyword map order (id ASC), so the first
   * entry per category is used for code lookup; ties are broken by that order.
   */
  function scoreEntries(entries) {
    const scores = new Map();
    for (const row of entries) {
      const keyword = row.keywords.toLowerCase();
      const hits = normalised.filter(s => s.includes(keyword));
      if (hits.length === 0) continue;
      if (!scores.has(row.category)) {
        scores.set(row.category, { code: row.code, score: 0, matchedSubjects: [], keywordEvidence: {} });
      }
      const entry = scores.get(row.category);
      entry.score += hits.length;
      if (!entry.keywordEvidence[keyword]) {
        entry.keywordEvidence[keyword] = { score: 0, matchedSubjects: [] };
      }
      const keywordEntry = entry.keywordEvidence[keyword];
      keywordEntry.score += hits.length;
      for (const h of hits) {
        if (!entry.matchedSubjects.includes(h)) entry.matchedSubjects.push(h);
        if (!keywordEntry.matchedSubjects.includes(h)) keywordEntry.matchedSubjects.push(h);
      }
    }
    return scores;
  }

  /**
   * Pick the highest-scoring category from a scores Map.
   * Returns [category, { code, score, matchedSubjects }] or null if map is empty.
   * Ties preserved in insertion (keyword map) order — first entry wins.
   */
  function pickWinner(scores) {
    let best = null;
    for (const entry of scores.entries()) {
      if (!best || entry[1].score > best[1].score) best = entry;
    }
    return best;
  }

  /** Derive confidence label from a numeric score. */
  function scoreToConfidence(score) {
    return score >= 3 ? 'high' : 'medium';
  }

  /**
   * Build a scoreDetail object from a scores Map and the winning category.
   * Only called when includeScoreDetail is true.
   */
  function buildScoreDetail(scores, winnerCategory) {
    const allScores = [];
    let winnerData = null;
    for (const [cat, data] of scores.entries()) {
      allScores.push({ category: cat, code: data.code, score: data.score });
      if (cat === winnerCategory) winnerData = data;
    }
    allScores.sort((a, b) => b.score - a.score);
    const winnerEntry = allScores.find(e => e.category === winnerCategory);

    let winnerEvidence = null;
    if (winnerData) {
      const matchedKeywords = Object.entries(winnerData.keywordEvidence || {}).map(([keyword, data]) => ({
        keyword,
        score: data.score,
        matchedSubjects: data.matchedSubjects,
      }));
      matchedKeywords.sort((a, b) => b.score - a.score || a.keyword.localeCompare(b.keyword));
      winnerEvidence = {
        matchedSubjects: winnerData.matchedSubjects || [],
        matchedKeywords,
      };
    }

    return {
      winnerScore: winnerEntry ? winnerEntry.score : 0,
      allScores,
      winnerEvidence,
    };
  }

  // ---------------------------------------------------------------------------
  // FICTION path — only when we know the item is fiction AND we have the
  // bisac_categories data to distinguish specific sub-genres from "/ General".
  // ---------------------------------------------------------------------------
  if (itemType === 'FICTION' && hasCategoryData) {

    // Score specific fiction subcategories AND the age-specific general categories
    // (JUVENILE FICTION / General, YOUNG ADULT FICTION / General).
    // These age-specific generals participate in scoring so that a JUVENILE book
    // with many subject keywords (e.g. "juvenile fiction", "children's stories")
    // can outscore an adult sub-genre that matched on a single keyword like "magic".
    // Plain "FICTION / General" remains excluded from scoring and is used only as
    // a last-resort fallback.
    const specificFiction = keywordMap.filter(row => {
      if (!isFictionEntry(row, bisacCategories)) return false;
      if (!isGeneralCategory(row.category)) return true; // specific sub-genre: always include
      // For age-specific generals, only include the one that matches item_category2.
      // This prevents an ADULT book from scoring points against JUVENILE FICTION / General
      // keywords that happen to appear in its catalog subjects.
      const lower = row.category.toLowerCase().replace(/\s+/g, ' ').trim();
      const norm2 = (itemCategory2 || '').toUpperCase().replace(/[-_\s]+/g, '');
      if (lower.startsWith('juvenile fiction')) {
        return norm2 === 'JUVENILE' || norm2 === 'JUV' || norm2 === 'CHILDREN';
      }
      if (lower.startsWith('young adult fiction')) {
        return norm2 === 'YOUNGADULT' || norm2 === 'YA';
      }
      return false; // exclude "FICTION / General" from scoring; used only as fallback
    });

    const scores = scoreEntries(specificFiction);
    const winner = pickWinner(scores);

    if (winner && winner[1].score > 0) {
      return {
        category:    winner[0],
        code:        winner[1].code,
        confidence:  scoreToConfidence(winner[1].score),
        matchedOn:   winner[1].matchedSubjects.join(', '),
        ...(includeScoreDetail ? { scoreDetail: buildScoreDetail(scores, winner[0]) } : {}),
      };
    }

    // No specific subcategory scored — use item_category2 to select the right
    // general fiction category (Young Adult, Juvenile, or plain Fiction), then
    // find the matching entry in the keyword map to get its BISAC code.
    const fallbackCategoryName = getFictionFallbackCategory(itemCategory2);
    const generalFictionEntry =
      keywordMap.find(row =>
        isFictionEntry(row, bisacCategories) &&
        row.category.toLowerCase() === fallbackCategoryName.toLowerCase()
      ) ||
      keywordMap.find(row =>
        isFictionEntry(row, bisacCategories) && isGeneralCategory(row.category)
      );

    return {
      category:   generalFictionEntry?.category || fallbackCategoryName,
      code:       generalFictionEntry?.code     || null,
      confidence: 'low',
      matchedOn:  null,
      ...(includeScoreDetail ? { scoreDetail: { winnerScore: 0, allScores: [], winnerEvidence: null } } : {}),
    };
  }

  // ---------------------------------------------------------------------------
  // NONFICTION / unknown type path — two scoring passes (specific before general)
  // ---------------------------------------------------------------------------

  // Categories treated as last-resort catch-alls in the generic path
  const GENERAL_CATEGORIES = new Set([
    'fiction / general',
    'juvenile fiction / general',
    'young adult fiction / general',
    'nonfiction / general',
      'juvenile nonfiction / general',      
  'young adult nonfiction / general', 
    'general / unclassified',
  ]);

  // Restrict to NONFICTION entries when type is known
  let workingMap = keywordMap;
  if (itemType === 'NONFICTION' && hasCategoryData) {
    workingMap = keywordMap.filter(row => {
      if (!row.code) return true;
      const cat = bisacCategories[row.code];
      if (!cat || !cat.type) return true;
      const catType = cat.type.toUpperCase();
      // Keep only non-fiction entries (exclude FICTION-type)
      return !(catType.includes('FICTION') && !catType.includes('NON'));
    });
  }

  const specificEntries = workingMap.filter(row => !GENERAL_CATEGORIES.has(row.category.toLowerCase()));
  const generalEntries  = workingMap.filter(row =>  GENERAL_CATEGORIES.has(row.category.toLowerCase()));

  // Pass 1: score specific entries only
  const specificScores = scoreEntries(specificEntries);
  const specificWinner = pickWinner(specificScores);

  if (specificWinner && specificWinner[1].score > 0) {
    // Merge specific + general scores for the detail view so the user can see
    // all categories that scored in this pass.
    const mergedScores = includeScoreDetail ? new Map([...specificScores, ...scoreEntries(generalEntries)]) : null;
    return {
      category:   specificWinner[0],
      code:       specificWinner[1].code,
      confidence: scoreToConfidence(specificWinner[1].score),
      matchedOn:  specificWinner[1].matchedSubjects.join(', '),
      ...(includeScoreDetail ? { scoreDetail: buildScoreDetail(mergedScores, specificWinner[0]) } : {}),
    };
  }

  // Pass 2: score general catch-all entries (only reached when nothing specific scored)
  const generalScores = scoreEntries(generalEntries);
  const generalWinner = pickWinner(generalScores);

  if (generalWinner && generalWinner[1].score > 0) {
    return {
      category:   generalWinner[0],
      code:       generalWinner[1].code,
      confidence: scoreToConfidence(generalWinner[1].score),
      matchedOn:  generalWinner[1].matchedSubjects.join(', '),
      ...(includeScoreDetail ? { scoreDetail: buildScoreDetail(generalScores, generalWinner[0]) } : {}),
    };
  }

  // No keyword scored — for NONFICTION items check item_category2 to assign
  // a more specific general category before falling back to GENERAL / Unclassified.
  if (itemType === 'NONFICTION') {
    const nfFallback = getNonfictionFallbackCategory(itemCategory2);
    if (nfFallback) {
      const nfEntry = keywordMap.find(row =>
        row.category.toLowerCase() === nfFallback.toLowerCase()
      );
      return {
        category:   nfEntry?.category || nfFallback,
        code:       nfEntry?.code     || null,
        confidence: 'low',
        matchedOn:  null,
        ...(includeScoreDetail ? { scoreDetail: { winnerScore: 0, allScores: [], winnerEvidence: null } } : {}),
      };
    }
  }

  return {
    category:   'GENERAL / Unclassified',
    code:       null,
    confidence: 'low',
    matchedOn:  null,
    ...(includeScoreDetail ? { scoreDetail: { winnerScore: 0, allScores: [], winnerEvidence: null } } : {}),
  };
}

// ---------------------------------------------------------------------------
// DB lookup helpers
// Each returns { subjects: string[], bookInfo: {} } or null
// ---------------------------------------------------------------------------

/**
 * Look up by item_barcode directly — JOIN bookdatadev with barcodesearch.
 * Also fetches item_category1 so the caller can derive FICTION/NONFICTION.
 */
async function lookupByBarcode(pool, TABLES, barcode) {
  const query = `
    SELECT
      b.item_barcode,
      b.catalog_title,
      b.catalog_author,
      b.item_category1,
      b.item_category2,
      b.item_collection,
      ARRAY_AGG(DISTINCT bs.subject) FILTER (WHERE bs.subject IS NOT NULL AND LENGTH(bs.subject) <= 100) AS subjects
    FROM ${TABLES.SEARCHTABLE} b
    LEFT JOIN barcodesearch bs ON b.item_barcode = bs.item_barcode
    WHERE b.item_barcode = $1
    GROUP BY b.item_barcode, b.catalog_title, b.catalog_author, b.item_category1, b.item_category2, b.item_collection
    LIMIT 1
  `;
  const result = await pool.query(query, [barcode]);
  if (result.rows.length === 0) return null;

  const row = result.rows[0];
  return {
    subjects:        row.subjects || [],
    itemCategory1:   row.item_category1  || null,
    itemCategory2:   row.item_category2  || null,
    itemCollection:  row.item_collection || null,
    bookInfo: {
      barcode:     row.item_barcode,
      title:       row.catalog_title,
      author:      row.catalog_author,
      category1:   row.item_category1  || null,
      category2:   row.item_category2  || null,
      collection:  row.item_collection || null,
      source:      'db-barcode',
    },
  };
}

/**
 * Resolve ISBN → barcode via isbndata, then delegate to lookupByBarcode.
 * Normalises the ISBN by stripping hyphens and whitespace on both the input
 * and the stored value, so mismatches like "978-0-441-01359-3" vs "9780441013593"
 * are handled transparently.
 */
async function lookupByIsbn(pool, TABLES, isbn) {
  // Strip hyphens and whitespace from the input
  const normalised = isbn.replace(/[-\s]/g, '');

  const isbnQuery = `
    SELECT item_barcode, bib_marc_isbn
    FROM ${TABLES.ISBNTABLE}
    WHERE REPLACE(REPLACE(bib_marc_isbn, '-', ''), ' ', '') = $1
    LIMIT 1
  `;
  const isbnResult = await pool.query(isbnQuery, [normalised]);

  if (isbnResult.rows.length === 0) {
    return null;
  }

  const barcode = isbnResult.rows[0].item_barcode;
  const result = await lookupByBarcode(pool, TABLES, barcode);
  if (result) {
    result.bookInfo.isbn   = isbn;
    result.bookInfo.source = 'db-isbn';
  }
  return result;
}

/**
 * Search bookdatadev by title and/or author (ILIKE), return the best single match
 * with its subjects from barcodesearch.
 */
async function lookupByTitleAuthor(pool, TABLES, title, author) {
  const conditions = [];
  const params = [];
  let idx = 1;

  if (title) {
    conditions.push(`b.catalog_title ILIKE $${idx++}`);
    params.push(`%${title}%`);
  }

  if (author) {
    const words = author.trim().split(/\s+/);
    const authorConds = words.map(w => {
      params.push(`%${w}%`);
      return `b.catalog_author ILIKE $${idx++}`;
    });
    conditions.push(`(${authorConds.join(' AND ')})`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const query = `
    SELECT
      b.item_barcode,
      b.catalog_title,
      b.catalog_author,
      b.item_category1,
      b.item_category2,
      b.item_collection,
      ARRAY_AGG(DISTINCT bs.subject) FILTER (WHERE bs.subject IS NOT NULL AND LENGTH(bs.subject) <= 100) AS subjects
    FROM ${TABLES.SEARCHTABLE} b
    LEFT JOIN barcodesearch bs ON b.item_barcode = bs.item_barcode
    ${whereClause}
    GROUP BY b.item_barcode, b.catalog_title, b.catalog_author, b.item_category1, b.item_category2, b.item_collection
    ORDER BY b.catalog_title
    LIMIT 1
  `;

  const result = await pool.query(query, params);
  if (result.rows.length === 0) return null;

  const row = result.rows[0];
  return {
    subjects:        row.subjects || [],
    itemCategory1:   row.item_category1  || null,
    itemCategory2:   row.item_category2  || null,
    itemCollection:  row.item_collection || null,
    bookInfo: {
      barcode:     row.item_barcode,
      title:       row.catalog_title,
      author:      row.catalog_author,
      category1:   row.item_category1  || null,
      category2:   row.item_category2  || null,
      collection:  row.item_collection || null,
      source:      'db-search',
    },
  };
}

// ---------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();

  /**
   * GET /api/bisac
   * Query params (at least one required): barcode, isbn, title, author
   * Lookup priority: barcode → isbn → title/author
   */
  router.get('/', async (req, res) => {
    const { barcode, isbn, title, author } = req.query;

    if (!barcode && !isbn && !title && !author) {
      return res.status(400).json({
        error: 'At least one of barcode, isbn, title, or author is required.',
        examples: [
          '/api/bisac?barcode=30610000012345',
          '/api/bisac?isbn=9780441013593',
          '/api/bisac?title=Dune&author=Herbert',
          '/api/bisac?title=Dune',
        ],
      });
    }

    // Cache check
    const cacheKey = `bisac:${barcode || ''}:${isbn || ''}:${title || ''}:${author || ''}`;
    const cached = cache.get(cacheKey);
    if (cached) {
      return res.json({ ...cached, cached: true });
    }

    try {
      let lookupResult = null;

      // Priority 1 – direct barcode
      if (barcode) {
        lookupResult = await lookupByBarcode(pool, TABLES, barcode);
      }

      // Priority 2 – isbn → isbndata → barcode
      if (!lookupResult && isbn) {
        lookupResult = await lookupByIsbn(pool, TABLES, isbn);
      }

      // Priority 3 – title / author search
      if (!lookupResult && (title || author)) {
        lookupResult = await lookupByTitleAuthor(pool, TABLES, title, author);
      }

      if (!lookupResult) {
        return res.status(404).json({
          error: 'No matching book found in the database.',
          query: { barcode: barcode || null, isbn: isbn || null, title: title || null, author: author || null },
        });
      }

      // Excluded-collection check — must run before the subjects guard so that
      // items with no subjects still receive 'GENERAL / Unclassified' rather than a 404.
      if (lookupResult.itemCollection &&
          EXCLUDED_COLLECTIONS.has(lookupResult.itemCollection.toUpperCase().trim())) {
        const excludedResponse = {
          bisac:        'GENERAL / Unclassified',
          bisac_code:   null,
          confidence:   'excluded',
          matched_on:   null,
          score_detail: null,
          subjects:     lookupResult.subjects,
          item_type:    null,
          book:         lookupResult.bookInfo,
          query: {
            barcode: barcode || null,
            isbn:    isbn    || null,
            title:   title   || null,
            author:  author  || null,
          },
          cached: false,
        };
        cache.set(cacheKey, excludedResponse, 86400);
        return res.json(excludedResponse);
      }

      if (lookupResult.subjects.length === 0) {
        return res.status(404).json({
          error: 'Book found but no subject data is available to determine a BISAC classification.',
          book:  lookupResult.bookInfo,
          query: { barcode: barcode || null, isbn: isbn || null, title: title || null, author: author || null },
        });
      }

      const [keywordMap, bisacCategories] = await Promise.all([
        getKeywordMap(pool),
        getBisacCategories(pool),
      ]);
      const itemType   = getItemTypeFromCategory(lookupResult.itemCategory1);
      const bisacResult = mapSubjectsToBisac(lookupResult.subjects, keywordMap, bisacCategories, itemType, lookupResult.itemCategory2, true);

      const response = {
        bisac:        bisacResult.category,
        bisac_code:   bisacResult.code,
        confidence:   bisacResult.confidence,
        matched_on:   bisacResult.matchedOn,
        score_detail: bisacResult.scoreDetail || null,
        subjects:     lookupResult.subjects,
        item_type:    itemType,
        book:       lookupResult.bookInfo,
        query: {
          barcode: barcode || null,
          isbn:    isbn    || null,
          title:   title   || null,
          author:  author  || null,
        },
        cached: false,
      };

      // Cache for 24 hours – subjects and BISAC classifications are stable
      cache.set(cacheKey, response, 86400);

      return res.json(response);

    } catch (err) {
      console.error('[BISAC] Unexpected error:', err);
      return res.status(500).json({
        error:   'An unexpected error occurred during BISAC lookup.',
        details: err.message,
      });
    }
  });

  // -------------------------------------------------------------------------
  // Batch lookup helper (shared by GET and POST /batch)
  // -------------------------------------------------------------------------

  /**
   * Fetch subjects for multiple barcodes in a single query, then map each to BISAC.
   * Returns an array of result objects in the same order as the input barcodes.
   */
  async function processBatch(barcodeList, { skipCache = false } = {}) {
    const [keywordMap, bisacCategories] = await Promise.all([
      getKeywordMap(pool),
      getBisacCategories(pool),
    ]);
    const placeholders = barcodeList.map((_, i) => `$${i + 1}`).join(', ');

    const query = `
      SELECT
        b.item_barcode,
        b.catalog_title,
        b.catalog_author,
        b.item_category1,
        b.item_category2,
        b.item_collection,
        ARRAY_AGG(DISTINCT bs.subject) FILTER (WHERE bs.subject IS NOT NULL AND LENGTH(bs.subject) <= 100) AS subjects
      FROM ${TABLES.SEARCHTABLE} b
      LEFT JOIN barcodesearch bs ON b.item_barcode = bs.item_barcode
      WHERE b.item_barcode IN (${placeholders})
      GROUP BY b.item_barcode, b.catalog_title, b.catalog_author, b.item_category1, b.item_category2, b.item_collection
    `;

    const dbResult = await pool.query(query, barcodeList);

    // Index DB rows by barcode for O(1) access
    const rowsByBarcode = {};
    for (const row of dbResult.rows) {
      rowsByBarcode[row.item_barcode] = row;
    }

    return barcodeList.map(bc => {
      const cacheKey = `bisac:${bc}::::`;
      if (!skipCache) {
        const cached = cache.get(cacheKey);
        if (cached) return { ...cached, cached: true };
      }

      const row = rowsByBarcode[bc];

      if (!row) {
        return { barcode: bc, error: 'Not found in database' };
      }

      const subjects = row.subjects || [];

      // Excluded-collection short-circuit — skip keyword scoring entirely.
      if (row.item_collection &&
          EXCLUDED_COLLECTIONS.has(row.item_collection.toUpperCase().trim())) {
        const excludedResult = {
          bisac:      'GENERAL / Unclassified',
          bisac_code: null,
          confidence: 'excluded',
          matched_on: null,
          subjects,
          item_type:  null,
          book: {
            barcode:    row.item_barcode,
            title:      row.catalog_title,
            author:     row.catalog_author,
            category1:  row.item_category1  || null,
            category2:  row.item_category2  || null,
            collection: row.item_collection || null,
            source:     'db-barcode',
          },
          cached: false,
        };
        cache.set(cacheKey, excludedResult, 86400);
        return excludedResult;
      }

      // Always run through mapSubjectsToBisac — even with no subjects it applies
      // category-based fallbacks (e.g. item_category1=FICTION → FICTION / General).
      const itemType   = getItemTypeFromCategory(row.item_category1);
      const bisacResult = mapSubjectsToBisac(subjects, keywordMap, bisacCategories, itemType, row.item_category2);

      const result = {
        bisac:      bisacResult.category,
        bisac_code: bisacResult.code,
        confidence: bisacResult.confidence,
        matched_on: bisacResult.matchedOn,
        subjects,
        item_type:  itemType,
        book: {
          barcode:    row.item_barcode,
          title:      row.catalog_title,
          author:     row.catalog_author,
          category1:  row.item_category1  || null,
          category2:  row.item_category2  || null,
          collection: row.item_collection || null,
          source:     'db-barcode',
        },
        cached: false,
      };

      cache.set(cacheKey, result, 86400);
      return result;
    });
  }

  /**
   * PATCH /api/bisac?barcode=xxx
   * Saves a BISAC category string back to the bisac column in bookdatadev.
   * Body: { bisac: 'FICTION / General' }  OR  query param bisac=...
   */
  router.patch('/', async (req, res) => {
    const barcode = req.query.barcode;
    const bisac   = req.body?.bisac || req.query.bisac;

    if (!barcode || !bisac) {
      return res.status(400).json({ error: 'Both barcode and bisac are required.' });
    }

    try {
      const result = await pool.query(
        `UPDATE ${TABLES.SEARCHTABLE} SET bisac = $1 WHERE item_barcode = $2`,
        [bisac, barcode]
      );

      if (result.rowCount === 0) {
        return res.status(404).json({ error: 'No item found with that barcode.', barcode });
      }

      // Evict all per-barcode BISAC cache entries.
      // Two formats exist: the GET endpoint uses "bisac:BC:::" (3 trailing colons,
      // one per empty isbn/title/author param) while processBatch uses "bisac:BC::::"
      // (4 colons).  Both must be cleared or stale results are served.
      cache.del(`bisac:${barcode}::::`);
      cache.del(`bisac:${barcode}:::`);

      // Evict all libraryData top-turnover cache entries so the table reflects the new value
      const allKeys = cache.keys();
      const libraryDataKeys = allKeys.filter(k => k.startsWith('libraryData:/libraryData/top-turnover'));
      if (libraryDataKeys.length > 0) cache.del(libraryDataKeys);

      console.log(`[BISAC] Saved "${bisac}" for barcode ${barcode}`);
      return res.json({ success: true, barcode, bisac });

    } catch (err) {
      console.error('[BISAC] PATCH error:', err);
      return res.status(500).json({ error: 'Failed to save BISAC classification.', details: err.message });
    }
  });

  /**
   * GET /api/bisac/batch?barcodes=111,222,333
   * Comma-separated list of barcodes, max 200.
   */
  router.get('/batch', async (req, res) => {
    const { barcodes } = req.query;

    if (!barcodes) {
      return res.status(400).json({
        error: 'barcodes query parameter is required.',
        example: '/api/bisac/batch?barcodes=30610000012345,30610000067890',
      });
    }

    const barcodeList = barcodes.split(',').map(b => b.trim()).filter(Boolean);

    if (barcodeList.length === 0) {
      return res.status(400).json({ error: 'No valid barcodes provided.' });
    }

    if (barcodeList.length > 200) {
      return res.status(400).json({ error: 'Maximum 200 barcodes per request.' });
    }

    try {
      console.log(`[BISAC] Batch lookup for ${barcodeList.length} barcodes`);
      const results = await processBatch(barcodeList);
      return res.json({ count: results.length, results });
    } catch (err) {
      console.error('[BISAC] Batch error:', err);
      return res.status(500).json({ error: 'Batch lookup failed.', details: err.message });
    }
  });

  // -------------------------------------------------------------------------
  // Background-job store for the calculate-all operation.
  // Each entry: { id, status, force, total, totalChunks, currentChunk,
  //               updated, skipped, keywordClassified, fallbackClassified,
  //               startedAt, elapsed_ms, error, message, cancelled }
  // Jobs are removed automatically 10 minutes after they finish.
  // -------------------------------------------------------------------------
  const jobs = {};

  function scheduleJobCleanup(jobId) {
    setTimeout(() => { delete jobs[jobId]; }, 600_000);
  }

  /**
   * Core chunk-processing loop.  Runs in the background (not awaited by the
   * HTTP handler) so the initial POST can return immediately.
   */
  async function runCalculation(allBarcodes, jobId, CHUNK_SIZE) {
    const job = jobs[jobId];
    const fallbackCat1Distrib = {};
    const fallbackCat2Distrib = {};

    try {
      for (let i = 0; i < allBarcodes.length; i += CHUNK_SIZE) {
        // Check for cancellation between chunks
        if (job.cancelled) {
          job.status = 'cancelled';
          job.elapsed_ms = Date.now() - job.startedAt;
          job.message = `Cancelled after ${job.updated} classified, ${job.skipped} skipped.`;
          console.log(`[BISAC] calculate-all job ${jobId}: cancelled`);
          scheduleJobCleanup(jobId);
          return;
        }

        const chunk = allBarcodes.slice(i, i + CHUNK_SIZE);
        const results = await processBatch(chunk, { skipCache: true });

        const toUpdate = results.filter(r => r.bisac && r.book?.barcode);
        job.skipped += results.length - toUpdate.length;

        for (const r of toUpdate) {
          if (r.matched_on) {
            job.keywordClassified++;
          } else {
            job.fallbackClassified++;
            const c1 = r.book.category1 || '(none)';
            const c2 = r.book.category2 || '(none)';
            fallbackCat1Distrib[c1] = (fallbackCat1Distrib[c1] || 0) + 1;
            fallbackCat2Distrib[c2] = (fallbackCat2Distrib[c2] || 0) + 1;
          }
        }

        if (toUpdate.length > 0) {
          const valuePlaceholders = toUpdate
            .map((_, idx) => `($${idx * 2 + 1}::text, $${idx * 2 + 2}::text)`)
            .join(', ');
          const flatValues = toUpdate.flatMap(r => [r.book.barcode, r.bisac]);

          await pool.query(
            `UPDATE ${TABLES.SEARCHTABLE} SET bisac = v.bisac
             FROM (VALUES ${valuePlaceholders}) AS v(item_barcode, bisac)
             WHERE ${TABLES.SEARCHTABLE}.item_barcode = v.item_barcode`,
            flatValues
          );

          toUpdate.forEach(r => cache.del(`bisac:${r.book.barcode}::::`));
          job.updated += toUpdate.length;
        }

        job.currentChunk = Math.floor(i / CHUNK_SIZE) + 1;
        job.elapsed_ms = Date.now() - job.startedAt;
        console.log(`[BISAC] calculate-all job ${jobId}: chunk ${job.currentChunk}/${job.totalChunks} — ${job.updated} updated`);
      }

      job.elapsed_ms = Date.now() - job.startedAt;
      console.log(`[BISAC] calculate-all job ${jobId}: finished — ${job.updated} updated (${job.keywordClassified} keyword, ${job.fallbackClassified} fallback), ${job.skipped} skipped in ${job.elapsed_ms}ms`);

      if (job.fallbackClassified > 0) {
        const topCat1 = Object.entries(fallbackCat1Distrib)
          .sort((a, b) => b[1] - a[1]).slice(0, 15)
          .map(([k, v]) => `${k}: ${v}`).join(' | ');
        const topCat2 = Object.entries(fallbackCat2Distrib)
          .sort((a, b) => b[1] - a[1]).slice(0, 10)
          .map(([k, v]) => `${k}: ${v}`).join(' | ');
        console.log(`[BISAC] calculate-all: fallback category1 (type): ${topCat1}`);
        console.log(`[BISAC] calculate-all: fallback category2 (age):  ${topCat2}`);
      }

      // Flush all libraryData cache entries so the table reloads with fresh BISAC values
      if (job.updated > 0) {
        const allKeys = cache.keys();
        const libraryDataKeys = allKeys.filter(k => k.startsWith('libraryData:/libraryData/top-turnover'));
        if (libraryDataKeys.length > 0) {
          cache.del(libraryDataKeys);
          console.log(`[BISAC] calculate-all: evicted ${libraryDataKeys.length} libraryData cache entries`);
        }
      }

      job.status = 'complete';
      job.currentChunk = job.totalChunks;
      job.message = `Processed ${job.total} items: ${job.updated} classified (${job.keywordClassified} via keywords, ${job.fallbackClassified} via category fallback), ${job.skipped} skipped.`;
      scheduleJobCleanup(jobId);

    } catch (err) {
      console.error(`[BISAC] calculate-all job ${jobId} error:`, err);
      job.status = 'error';
      job.elapsed_ms = Date.now() - job.startedAt;
      job.error = err.message;
      job.message = `Failed after ${job.updated} classified: ${err.message}`;
      scheduleJobCleanup(jobId);
    }
  }

  /**
   * POST /api/bisac/calculate-all
   * Starts a background BISAC classification job and returns immediately with
   * a jobId.  Progress can be tracked via GET /api/bisac/calculate-all/status.
   * Returns { jobId, status, total, totalChunks }
   */
  router.post('/calculate-all', async (req, res) => {
    const force = req.query.force === 'true' || req.body?.force === true;

    // Reject if a job is already running
    const running = Object.values(jobs).find(j => j.status === 'running');
    if (running) {
      return res.status(409).json({
        error: 'A BISAC calculation is already in progress.',
        jobId: running.id,
        status: running.status,
        currentChunk: running.currentChunk,
        totalChunks: running.totalChunks,
      });
    }

    try {
      // Fetch target barcodes — fast query, fine to await before responding
      const barcodeRes = await pool.query(
        force
          ? `SELECT item_barcode FROM ${TABLES.SEARCHTABLE}`
          : `SELECT item_barcode FROM ${TABLES.SEARCHTABLE} WHERE bisac IS NULL OR bisac = ''`
      );
      const allBarcodes = barcodeRes.rows.map(r => r.item_barcode);
      const total = allBarcodes.length;
      const CHUNK_SIZE = 500;

      if (total === 0) {
        return res.json({
          jobId: null,
          status: 'complete',
          total: 0,
          totalChunks: 0,
          updated: 0,
          skipped: 0,
          keyword_classified: 0,
          fallback_classified: 0,
          elapsed_ms: 0,
          message: force
            ? 'No items found in the collection.'
            : 'All items already have BISAC classifications.',
        });
      }

      const jobId = `bisac-${Date.now()}`;
      const totalChunks = Math.ceil(total / CHUNK_SIZE);
      jobs[jobId] = {
        id: jobId,
        status: 'running',
        force,
        total,
        totalChunks,
        currentChunk: 0,
        updated: 0,
        skipped: 0,
        keywordClassified: 0,
        fallbackClassified: 0,
        startedAt: Date.now(),
        elapsed_ms: 0,
        error: null,
        message: null,
        cancelled: false,
      };

      console.log(`[BISAC] calculate-all job ${jobId}: started — ${total} ${force ? 'total' : 'unclassified'} items, ${totalChunks} chunks`);

      // On force runs, reload the keyword map so any edits since last run are picked up.
      if (force) {
        await reloadAllBisacCaches(pool);
        console.log(`[BISAC] calculate-all job ${jobId}: reloaded keyword map and categories for force run`);
      }

      // Fire and forget — runs while the response is already sent
      runCalculation(allBarcodes, jobId, CHUNK_SIZE).catch(err => {
        console.error(`[BISAC] Unhandled runCalculation error for job ${jobId}:`, err);
      });

      return res.json({ jobId, status: 'started', total, totalChunks });

    } catch (err) {
      console.error('[BISAC] calculate-all startup error:', err);
      return res.status(500).json({ error: 'Failed to start BISAC calculation.', details: err.message });
    }
  });

  /**
   * GET /api/bisac/calculate-all/status?jobId=bisac-xxx
   * Returns the current state of a background calculation job.
   */
  router.get('/calculate-all/status', (req, res) => {
    const { jobId } = req.query;
    if (!jobId) {
      return res.status(400).json({ error: 'jobId query parameter is required.' });
    }
    const job = jobs[jobId];
    if (!job) {
      return res.status(404).json({ error: 'Job not found. It may have completed and been cleaned up.', jobId });
    }
    return res.json({
      jobId:               job.id,
      status:              job.status,
      force:               job.force,
      total:               job.total,
      totalChunks:         job.totalChunks,
      currentChunk:        job.currentChunk,
      updated:             job.updated,
      skipped:             job.skipped,
      keyword_classified:  job.keywordClassified,
      fallback_classified: job.fallbackClassified,
      elapsed_ms:          job.elapsed_ms,
      error:               job.error,
      message:             job.message,
    });
  });

  /**
   * POST /api/bisac/calculate-all/cancel
   * Requests cancellation of a running job.  The loop stops after the
   * current chunk completes (up to 500-item lag).
   * Body or query: { jobId }
   */
  router.post('/calculate-all/cancel', (req, res) => {
    const jobId = req.body?.jobId || req.query.jobId;
    if (!jobId) {
      return res.status(400).json({ error: 'jobId is required.' });
    }
    const job = jobs[jobId];
    if (!job) {
      return res.status(404).json({ error: 'Job not found.', jobId });
    }
    if (job.status !== 'running') {
      return res.status(409).json({ error: `Job is not running (status: ${job.status}).`, jobId });
    }
    job.cancelled = true;
    console.log(`[BISAC] calculate-all job ${jobId}: cancellation requested`);
    return res.json({ message: 'Cancellation requested. The job will stop after the current chunk.', jobId });
  });

  /**
   * DELETE /api/bisac/clear-all
   * Sets bisac = NULL for every row in the search table, then evicts all
   * related in-memory cache entries.  Useful for forcing a full fresh
   * reclassification on the next calculate-all run.
   */
  router.delete('/clear-all', async (req, res) => {
    try {
      const result = await pool.query(
        `UPDATE ${TABLES.SEARCHTABLE} SET bisac = NULL`
      );

      // Evict all per-barcode BISAC cache entries (both key formats)
      const allKeys = cache.keys();
      const bisacKeys = allKeys.filter(k => k.startsWith('bisac:'));
      if (bisacKeys.length > 0) cache.del(bisacKeys);

      // Evict libraryData cache so the table reflects the cleared values
      const libraryDataKeys = allKeys.filter(k => k.startsWith('libraryData:/libraryData/top-turnover'));
      if (libraryDataKeys.length > 0) cache.del(libraryDataKeys);

      console.log(`[BISAC] clear-all: cleared ${result.rowCount} BISAC values, evicted ${bisacKeys.length} cache entries`);
      return res.json({ success: true, cleared: result.rowCount });

    } catch (err) {
      console.error('[BISAC] clear-all error:', err);
      return res.status(500).json({ error: 'Failed to clear BISAC values.', details: err.message });
    }
  });

  /**
   * GET /api/bisac/map
   * Returns all rows from bisac_keyword_map ordered by id.
   * Used by the front-end keyword map viewer.
   */
  router.get('/map', async (req, res) => {
    try {
      const rows = await getKeywordMap(pool);
      const bisacCategories = await getBisacCategories(pool);
      const categories = [...new Set(rows.map(r => r.category))].sort();
      const enrichedRows = rows.map(r => ({
        ...r,
        type: (bisacCategories[r.code] && bisacCategories[r.code].type) || null,
        age:  (bisacCategories[r.code] && bisacCategories[r.code].age)  || null,
      }));
      // Add stub entries for categories that exist in bisac_categories but have
      // no keyword rows yet, so the map always shows all known categories.
      const representedCategories = new Set(rows.map(r => r.category));
      for (const [code, meta] of Object.entries(bisacCategories)) {
        if (!representedCategories.has(meta.category)) {
          enrichedRows.push({
            id: null,
            keywords: null,
            category: meta.category,
            code,
            type: meta.type || null,
            age:  meta.age  || null,
          });
        }
      }
      return res.json({ total: rows.length, categories, rows: enrichedRows });
    } catch (err) {
      console.error('[BISAC] GET /map error:', err);
      return res.status(500).json({ error: 'Failed to load keyword map.', details: err.message });
    }
  });

  /**
   * POST /api/bisac/map
   * Inserts a new row into bisac_keyword_map.
   * Requires an authenticated session.
   * Body: { keywords: string, category: string, code: string }
   */
  router.post('/map', async (req, res) => {
    if (!req.session || !req.session.authenticated) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const { keywords, category, code } = req.body || {};

    if (!keywords || !keywords.trim()) {
      return res.status(400).json({ error: 'keywords is required.' });
    }
    if (keywords.trim().length > 100) {
      return res.status(400).json({ error: 'keywords must be 100 characters or fewer.' });
    }
    if (!category || !category.trim()) {
      return res.status(400).json({ error: 'category is required.' });
    }
    if (category.trim().length > 255) {
      return res.status(400).json({ error: 'category must be 255 characters or fewer.' });
    }
    if (!code || !code.trim()) {
      return res.status(400).json({ error: 'code is required.' });
    }
    if (code.trim().length > 9) {
      return res.status(400).json({ error: 'code must be 9 characters or fewer.' });
    }

    try {
      const result = await pool.query(
        `INSERT INTO bisac_keyword_map (keywords, category, code)
         VALUES ($1, $2, $3) RETURNING *`,
        [keywords.trim(), category.trim(), code.trim()]
      );
      await reloadAllBisacCaches(pool);
      console.log(`[BISAC] POST /map: inserted id=${result.rows[0].id}`);
      return res.status(201).json({ success: true, row: result.rows[0] });
    } catch (err) {
      console.error('[BISAC] POST /map error:', err);
      return res.status(500).json({ error: 'Failed to insert keyword map entry.', details: err.message });
    }
  });

  /**
   * POST /api/bisac/map/batch
   * Inserts multiple keyword rows for a single category in one transaction.
   * Rows whose keyword already exists for this category are skipped.
   * Body: { items: string[], category: string, code: string }
   * Returns: { inserted: number, skipped: number, rows: [...] }
   */
  router.post('/map/batch', async (req, res) => {
    if (!req.session || !req.session.authenticated) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const { items, category, code } = req.body || {};

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'items must be a non-empty array.' });
    }
    if (items.length > 500) {
      return res.status(400).json({ error: 'Cannot import more than 500 items at once.' });
    }
    if (!category || !category.trim()) {
      return res.status(400).json({ error: 'category is required.' });
    }
    if (!code || !code.trim()) {
      return res.status(400).json({ error: 'code is required.' });
    }

    // Validate and sanitise each item
    const cleaned = [];
    for (const item of items) {
      if (typeof item !== 'string') continue;
      const kw = item.trim();
      if (!kw || kw.length > 100) continue;
      cleaned.push(kw);
    }

    if (cleaned.length === 0) {
      return res.status(400).json({ error: 'No valid keyword items found after sanitisation.' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Single bulk INSERT using unnest — one round-trip regardless of batch size
      const result = await client.query(
        `INSERT INTO bisac_keyword_map (keywords, category, code)
         SELECT unnest($1::text[]), $2::text, $3::text
         RETURNING *`,
        [cleaned, category.trim(), code.trim()]
      );
      const inserted = result.rows;

      await client.query('COMMIT');
      await reloadAllBisacCaches(pool);
      console.log(`[BISAC] POST /map/batch: inserted=${inserted.length} for category="${category}"`);
      return res.status(201).json({
        success: true,
        inserted: inserted.length,
        rows: inserted,
      });
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('[BISAC] POST /map/batch error:', err);
      return res.status(500).json({ error: 'Failed to batch insert keywords.', details: err.message });
    } finally {
      client.release();
    }
  });

  /**
   * DELETE /api/bisac/map/batch
   * Deletes multiple bisac_keyword_map rows in a single query.
   * Requires an authenticated session.
   * Body: { ids: number[] }  — array of positive integer row ids (max 2000)
   */
  router.delete('/map/batch', async (req, res) => {
    if (!req.session || !req.session.authenticated) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const { ids } = req.body || {};

    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'ids must be a non-empty array.' });
    }
    if (ids.length > 2000) {
      return res.status(400).json({ error: 'Cannot delete more than 2000 entries at once.' });
    }

    const parsed = ids.map(v => parseInt(v, 10));
    if (parsed.some(v => !Number.isInteger(v) || v <= 0)) {
      return res.status(400).json({ error: 'All ids must be positive integers.' });
    }

    try {
      const result = await pool.query(
        `DELETE FROM bisac_keyword_map WHERE id = ANY($1::int[]) RETURNING id`,
        [parsed]
      );
      await reloadAllBisacCaches(pool);
      console.log(`[BISAC] DELETE /map/batch: deleted=${result.rowCount}`);
      return res.json({ success: true, deleted: result.rowCount });
    } catch (err) {
      console.error('[BISAC] DELETE /map/batch error:', err);
      return res.status(500).json({ error: 'Failed to batch delete keywords.', details: err.message });
    }
  });

  /**
   * PUT /api/bisac/map/:id
   * Updates keywords, category, and code for an existing bisac_keyword_map row.
   * Requires an authenticated session.
   * Body: { keywords: string, category: string, code: string }
   */
  router.put('/map/:id', async (req, res) => {
    if (!req.session || !req.session.authenticated) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'id must be a positive integer.' });
    }

    const { keywords, category, code } = req.body || {};

    if (!keywords || !keywords.trim()) {
      return res.status(400).json({ error: 'keywords is required.' });
    }
    if (keywords.trim().length > 100) {
      return res.status(400).json({ error: 'keywords must be 100 characters or fewer.' });
    }
    if (!category || !category.trim()) {
      return res.status(400).json({ error: 'category is required.' });
    }
    if (category.trim().length > 255) {
      return res.status(400).json({ error: 'category must be 255 characters or fewer.' });
    }
    if (!code || !code.trim()) {
      return res.status(400).json({ error: 'code is required.' });
    }
    if (code.trim().length > 9) {
      return res.status(400).json({ error: 'code must be 9 characters or fewer.' });
    }

    try {
      const result = await pool.query(
        `UPDATE bisac_keyword_map
         SET keywords = $1, category = $2, code = $3
         WHERE id = $4 RETURNING *`,
        [keywords.trim(), category.trim(), code.trim(), id]
      );

      if (result.rowCount === 0) {
        return res.status(404).json({ error: `No keyword map entry found with id ${id}.` });
      }

      await reloadAllBisacCaches(pool);
      console.log(`[BISAC] PUT /map/${id}: updated`);
      return res.json({ success: true, row: result.rows[0] });
    } catch (err) {
      console.error(`[BISAC] PUT /map/${id} error:`, err);
      return res.status(500).json({ error: 'Failed to update keyword map entry.', details: err.message });
    }
  });

  /**
   * DELETE /api/bisac/map/:id
   * Deletes a row from bisac_keyword_map.
   * Requires an authenticated session.
   */
  router.delete('/map/:id', async (req, res) => {
    if (!req.session || !req.session.authenticated) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'id must be a positive integer.' });
    }

    try {
      const result = await pool.query(
        `DELETE FROM bisac_keyword_map WHERE id = $1`,
        [id]
      );

      if (result.rowCount === 0) {
        return res.status(404).json({ error: `No keyword map entry found with id ${id}.` });
      }

      await reloadAllBisacCaches(pool);
      console.log(`[BISAC] DELETE /map/${id}: deleted`);
      return res.json({ success: true, deleted: true, id });
    } catch (err) {
      console.error(`[BISAC] DELETE /map/${id} error:`, err);
      return res.status(500).json({ error: 'Failed to delete keyword map entry.', details: err.message });
    }
  });

  /**
   * POST /api/bisac/reload-map
   * Discards the in-memory caches and reloads both bisac_keyword_map and
   * bisac_categories from the database.  Call this after editing either
   * table without restarting the server.
   */
  router.post('/reload-map', async (req, res) => {
    try {
      const counts = await reloadAllBisacCaches(pool);
      console.log(`[BISAC] Caches reloaded: ${counts.keywordMapEntries} keyword map entries, ${counts.categoryEntries} category entries`);
      return res.json({ success: true, keyword_map_entries: counts.keywordMapEntries, category_entries: counts.categoryEntries });
    } catch (err) {
      console.error('[BISAC] reload-map error:', err);
      return res.status(500).json({ error: 'Failed to reload BISAC caches.', details: err.message });
    }
  });

  /**
   * POST /api/bisac/categories
   * Inserts a new row into bisac_categories.
   * Requires an authenticated session.
   * Body: { code, category, type?, age? }
   */
  router.post('/categories', async (req, res) => {
    if (!req.session || !req.session.authenticated) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const { code, category, type, age } = req.body || {};

    if (!code || !code.trim()) {
      return res.status(400).json({ error: 'code is required.' });
    }
    if (code.trim().length > 9) {
      return res.status(400).json({ error: 'code must be 9 characters or fewer.' });
    }
    if (!category || !category.trim()) {
      return res.status(400).json({ error: 'category is required.' });
    }
    if (category.trim().length > 255) {
      return res.status(400).json({ error: 'category must be 255 characters or fewer.' });
    }
    if (type && type.trim().length > 50) {
      return res.status(400).json({ error: 'type must be 50 characters or fewer.' });
    }
    if (age && age.trim().length > 50) {
      return res.status(400).json({ error: 'age must be 50 characters or fewer.' });
    }

    try {
      const result = await pool.query(
        `INSERT INTO bisac_categories (code, category, type, age)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [
          code.trim(),
          category.trim(),
          type && type.trim() ? type.trim() : null,
          age  && age.trim()  ? age.trim()  : null,
        ]
      );
      await reloadAllBisacCaches(pool);
      console.log(`[BISAC] POST /categories: inserted code=${result.rows[0].code}`);
      return res.status(201).json({ success: true, row: result.rows[0] });
    } catch (err) {
      if (err.code === '23505') { // unique_violation on PK
        return res.status(409).json({ error: `A category with code "${code.trim()}" already exists.` });
      }
      console.error('[BISAC] POST /categories error:', err);
      return res.status(500).json({ error: 'Failed to insert category.', details: err.message });
    }
  });

  /**
   * DELETE /api/bisac/categories/:code
   * Deletes a row from bisac_categories.
   * Blocked (409) when keyword rows in bisac_keyword_map still reference the code.
   * Requires an authenticated session.
   */
  router.delete('/categories/:code', async (req, res) => {
    if (!req.session || !req.session.authenticated) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const code = req.params.code ? req.params.code.trim() : '';
    if (!code) {
      return res.status(400).json({ error: 'code is required.' });
    }

    try {
      // Block if keyword rows still reference this code
      const check = await pool.query(
        'SELECT COUNT(*) AS cnt FROM bisac_keyword_map WHERE code = $1',
        [code]
      );
      const cnt = parseInt(check.rows[0].cnt, 10);
      if (cnt > 0) {
        return res.status(409).json({
          error: `Cannot delete: ${cnt} keyword ${cnt === 1 ? 'entry' : 'entries'} still use this category. Delete all keywords first.`,
        });
      }

      const result = await pool.query(
        'DELETE FROM bisac_categories WHERE code = $1 RETURNING *',
        [code]
      );
      if (result.rowCount === 0) {
        return res.status(404).json({ error: `No category found with code "${code}".` });
      }
      await reloadAllBisacCaches(pool);
      console.log(`[BISAC] DELETE /categories/${code}: deleted`);
      return res.json({ success: true, row: result.rows[0] });
    } catch (err) {
      console.error(`[BISAC] DELETE /categories/${code} error:`, err);
      return res.status(500).json({ error: 'Failed to delete category.', details: err.message });
    }
  });

  /**
   * POST /api/bisac/batch
   * Body: { "barcodes": ["111", "222", "333"] }  — max 200 items.
   */
  router.post('/batch', async (req, res) => {
    const { barcodes } = req.body || {};

    if (!Array.isArray(barcodes) || barcodes.length === 0) {
      return res.status(400).json({
        error: 'Request body must be JSON with a non-empty "barcodes" array.',
        example: { barcodes: ['30610000012345', '30610000067890'] },
      });
    }

    if (barcodes.length > 200) {
      return res.status(400).json({ error: 'Maximum 200 barcodes per request.' });
    }

    const barcodeList = barcodes.map(b => String(b).trim()).filter(Boolean);

    try {
      console.log(`[BISAC] Batch POST lookup for ${barcodeList.length} barcodes`);
      const results = await processBatch(barcodeList);
      return res.json({ count: results.length, results });
    } catch (err) {
      console.error('[BISAC] Batch POST error:', err);
      return res.status(500).json({ error: 'Batch lookup failed.', details: err.message });
    }
  });

  return router;
};
