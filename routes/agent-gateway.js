const express = require('express');
const crypto = require('crypto');

// Allowlist of read-only endpoints the agent may call. To expose another route,
// add an entry here; validation, discovery and the tool definition update automatically.
// Entries with an `mcp` block are also published as tools by routes/mcp-server.js.
const ENDPOINTS = {
  '/api/library-codes': {
    description: 'List all library codes (branch names) in the collection. Use this first to discover valid libraryCode values.',
    mcp: {
      toolName: 'list_library_codes',
      title: 'List library codes',
      description: 'Discover valid library names before filtering by library when the exact name is not already known. Set includeCount=true for item counts; collectionGroup can restrict the list.'
    },
    params: {
      includeCount: {
        type: 'boolean',
        description: 'When true, returns [libraryCode, itemCount] pairs instead of plain codes.'
      },
      collectionGroup: {
        type: 'string',
        description: 'Restrict to libraries holding items in this named collection group.'
      }
    }
  },
  '/api/collection-codes': {
    description: 'List collection codes. Supports optional filtering by libraryCode and optional inclusion of per-collection counts or collection-group counts.',
    mcp: {
      toolName: 'list_collection_codes',
      title: 'List collection codes',
      description: 'Discover valid collection codes before filtering other tools by collection. Library filtering accepts one partial match or comma-separated exact names. Set includeCount for code/count pairs or includeGroups for collection-group totals.'
    },
    params: {
      libraryCode: {
        type: 'string',
        description: 'Library name filter; a single value is a partial match and comma-separated values are matched exactly.'
      },
      includeCount: {
        type: 'boolean',
        description: 'When true, returns collection/count pairs instead of plain collection codes.'
      },
      includeGroups: {
        type: 'boolean',
        description: 'When true, returns { collections, groups } with counts for collection groups.'
      }
    }
  },
  '/api/bisac-codes': {
    description: 'List available BISAC codes, optionally filtered by library, collection, collection group or item type.',
    mcp: {
      toolName: 'list_bisac_codes',
      title: 'List BISAC codes',
      description: 'Discover valid BISAC subject codes before filtering searches or analytics. Optional library, collection, collection-group and item-type filters narrow the codes; includeCount returns code/count pairs.'
    },
    params: {
      libraryCode: {
        type: 'string',
        description: 'Library name filter; a single value is a partial match and comma-separated values are matched exactly.'
      },
      collection: {
        type: 'string',
        description: 'One or more exact collection codes, comma-separated.'
      },
      collectionGroup: {
        type: 'string',
        description: 'Collection group name; group members are combined with any explicit collection filter.'
      },
      itemType: {
        type: 'string',
        description: 'One or more item types, comma-separated.'
      },
      itemTypes: {
        type: 'string',
        description: 'Alias for itemType; one or more item types, comma-separated.'
      },
      includeCount: {
        type: 'boolean',
        description: 'When true, returns BISAC/count pairs instead of plain BISAC codes.'
      }
    }
  },
  '/api/dei-categories': {
    description: 'List available DEI categories, optionally filtered by library, collection, collection group or item type.',
    mcp: {
      toolName: 'list_dei_categories',
      title: 'List DEI categories',
      description: 'Discover valid DEI category values before filtering searches or analytics. Optional library, collection, collection-group and item-type filters narrow the categories; includeCount returns category/count pairs.'
    },
    params: {
      libraryCode: {
        type: 'string',
        description: 'Library name filter; a single value is a partial match and comma-separated values are matched exactly.'
      },
      collection: {
        type: 'string',
        description: 'One or more exact collection codes, comma-separated.'
      },
      collectionGroup: {
        type: 'string',
        description: 'Collection group name; group members are combined with any explicit collection filter.'
      },
      itemType: {
        type: 'string',
        description: 'One or more item types, comma-separated.'
      },
      itemTypes: {
        type: 'string',
        description: 'Alias for itemType; one or more item types, comma-separated.'
      },
      includeCount: {
        type: 'boolean',
        description: 'When true, returns DEI category/count pairs instead of plain category names.'
      }
    }
  },
  '/api/geographic-locations': {
    description: 'List available geography values, optionally filtered by library, collection, collection group or item type.',
    mcp: {
      toolName: 'list_geographic_locations',
      title: 'List geographic locations',
      description: 'Discover valid geography values before filtering searches or analytics. Optional library, collection, collection-group and item-type filters narrow the locations; includeCount returns location/count pairs.'
    },
    params: {
      libraryCode: {
        type: 'string',
        description: 'Library name filter; a single value is a partial match and comma-separated values are matched exactly.'
      },
      collection: {
        type: 'string',
        description: 'One or more exact collection codes, comma-separated.'
      },
      collectionGroup: {
        type: 'string',
        description: 'Collection group name; group members are combined with any explicit collection filter.'
      },
      itemType: {
        type: 'string',
        description: 'One or more item types, comma-separated.'
      },
      itemTypes: {
        type: 'string',
        description: 'Alias for itemType; one or more item types, comma-separated.'
      },
      includeCount: {
        type: 'boolean',
        description: 'When true, returns geography/count pairs instead of plain geography values.'
      }
    }
  },
  '/api/item-types': {
    description: 'List available item types, optionally filtered by library or collection.',
    mcp: {
      toolName: 'list_item_types',
      title: 'List item types',
      description: 'Discover valid item types before filtering searches or analytics. Optional library, collection and collection-group filters narrow the types; includeCount returns item-type/count pairs.'
    },
    params: {
      libraryCode: {
        type: 'string',
        description: 'Library name filter; a single value is a partial match and comma-separated values are matched exactly.'
      },
      collection: {
        type: 'string',
        description: 'One or more exact collection codes, comma-separated.'
      },
      collectionGroup: {
        type: 'string',
        description: 'Collection group name; group members are combined with any explicit collection filter.'
      },
      includeCount: {
        type: 'boolean',
        description: 'When true, returns item type/count pairs instead of plain item types.'
      }
    }
  },
  '/api/resultsaggregated': {
    description: 'Top titles ranked by total circulation (item_legacy_total_charges), aggregated across copies. Each row includes catalog_title, catalog_author, item_library_code, item_collection, item_legacy_total_charges, copy_count, average_annual_turnover and status breakdowns. With no filters it covers all libraries.',
    mcp: {
      toolName: 'get_top_titles',
      title: 'Get top titles by circulation',
      description: 'Rank title groups by lifetime circulation (item_legacy_total_charges), aggregated across copies. Use this for circulation rankings or title circulation; it is not monthly checkout history. limit is 10, 20 or 100. Compare libraries by making one call per library with otherwise identical filters.'
    },
    params: {
      libraryCode: {
        type: 'string',
        description: 'Library code. A single value is a partial (case-insensitive) match; a comma-separated list is an exact match on each code.'
      },
      collectionCode: {
        type: 'string',
        description: 'Collection code. Single value is a partial match; comma-separated list is an exact match.'
      },
      author: {
        type: 'string',
        description: 'Author filter. Every whitespace-separated word must appear in the author name (e.g. "Stephen King").'
      },
      title: { type: 'string', description: 'Partial, case-insensitive title match.' },
      subject: { type: 'string', description: 'Partial, case-insensitive subject match.' },
      bisac: { type: 'string', description: 'BISAC code. Single value is a partial match; comma-separated list is an exact match.' },
      geography: { type: 'string', description: 'Geography code. Single value is a partial match; comma-separated list is an exact match.' },
      dei: { type: 'string', description: 'Comma-separated list of DEI category values.' },
      status: {
        type: 'string',
        description: 'Comma-separated item statuses.',
        enumList: ['missing', 'lost', 'claimed', 'intransit', 'on-loan', 'holds', 'available']
      },
      minCharges: { type: 'integer', description: 'Minimum lifetime checkouts per item.' },
      maxCharges: { type: 'integer', description: 'Maximum lifetime checkouts per item.' },
      inactiveMonths: { type: 'integer', description: 'Only items with no activity for at least this many months.' },
      maxInactiveMonths: { type: 'integer', description: 'Only items active within this many months.' },
      createdYears: { type: 'integer', description: 'Only items created at least this many years ago.' },
      maxCreatedYears: { type: 'integer', description: 'Only items created within this many years.' },
      createdMonths: { type: 'integer', description: 'Only items created at least this many months ago.' },
      maxCreatedMonths: { type: 'integer', description: 'Only items created within this many months.' },
      doa: { type: 'boolean', description: 'Only "dead on arrival" items (never circulated).' },
      verbose: {
        type: 'boolean',
        description: 'Return every individual copy grouped by title. Produces much larger responses; avoid unless item-level detail is needed.'
      },
      limit: {
        type: 'integer',
        description: 'Number of top title groups to return. Defaults to 20.',
        enum: [10, 20, 100]
      }
    }
  },
  '/api/results-lite': {
    description: 'Search individual item copies by title (partial, case-insensitive match), excluding AVAIL_SOON copies. By default returns a summary grouped by title and author: number of copies, number available (on shelf), copies per raw item status (statuses other than ON-LOAN, LOST-ASSUM, LOST-CLAIM, MISSING, INTRANSIT and HOLDS are shelf locations and count as available) and most recent activity date, sorted by copy count. Use excludedLibraries to remove titles with copies at selected libraries, or excludedPreviousLibraries to remove titles previously checked out at selected locations; AVAIL_SOON copies are ignored by both filters. Does not include circulation figures (use /api/resultsaggregated for those).',
    mcp: {
      toolName: 'search_titles',
      title: 'Search items by title',
      description: 'Find item copies by partial, case-insensitive title match and summarize copies, availability, raw statuses and latest activity. AVAIL_SOON copies are excluded from results and presence filters. Use excludedLibraries to exclude matching titles with a copy at any selected library, or excludedPreviousLibraries to exclude titles previously checked out at a selected location. Use an exact library name from list_library_codes. This tool does not provide circulation figures; use get_top_titles for lifetime circulation or get_checkout_history for monthly transaction history.'
    },
    params: {
      title: {
        type: 'string',
        required: true,
        description: 'Partial, case-insensitive title match (e.g. "Harry Potter").'
      },
      author: {
        type: 'string',
        description: 'Author filter. Every whitespace-separated word must appear in the author name (authors are stored as "Last, First").'
      },
      subject: { type: 'string', description: 'Partial, case-insensitive subject match.' },
      libraryCode: {
        type: 'string',
        description: 'Exact library name (case-insensitive), or a comma-separated list. Use list_library_codes / /api/library-codes to get valid names.'
      },
      excludedLibraries: { type: 'string', description: 'Comma-separated library names or codes; exclude titles with a non-AVAIL_SOON copy at any selected library.' },
      excludedPreviousLibraries: { type: 'string', description: 'Comma-separated library names or station codes; exclude titles with a loan-start checkout at any selected location.' },
      collectionCode: { type: 'string', description: 'Exact collection code (case-insensitive), or a comma-separated list.' },
      itemType: { type: 'string', description: 'Item type, or a comma-separated list of item types.' },
      bisac: { type: 'string', description: 'BISAC code. Single value is a partial match; comma-separated list is an exact match.' },
      geography: { type: 'string', description: 'Geography code. Single value is a partial match; comma-separated list is an exact match.' },
      dei: { type: 'string', description: 'Comma-separated list of DEI category values.' },
      status: {
        type: 'string',
        description: 'Comma-separated item statuses.',
        enumList: ['missing', 'lost', 'claimed', 'intransit', 'on-loan', 'holds', 'available']
      },
      minCharges: { type: 'integer', description: 'Minimum lifetime checkouts per item.' },
      maxCharges: { type: 'integer', description: 'Maximum lifetime checkouts per item.' },
      inactiveMonths: { type: 'integer', description: 'Only items with no activity for at least this many months.' },
      maxInactiveMonths: { type: 'integer', description: 'Only items active within this many months.' },
      createdYears: { type: 'integer', description: 'Only items created at least this many years ago.' },
      maxCreatedYears: { type: 'integer', description: 'Only items created within this many years.' },
      createdMonths: { type: 'integer', description: 'Only items created at least this many months ago.' },
      maxCreatedMonths: { type: 'integer', description: 'Only items created within this many months.' },
      doa: { type: 'boolean', description: 'Only "dead on arrival" items (fewer than 2 lifetime checkouts).' },
      maxTitles: {
        type: 'integer',
        gatewayOnly: true,
        min: 1,
        max: 200,
        description: 'Maximum number of title groups to return in the summary (1-200, default 50).'
      },
      includeItems: {
        type: 'boolean',
        gatewayOnly: true,
        description: 'Also return the individual copies (barcode, title, author, status, last activity), capped at 500 rows.'
      }
    },
    transform: summariseResultsLite
  },
  '/api/chartdata-detailed': {
    description: 'Return detailed circulation and collection analytics: totals, monthly checkout history and selected chart breakdowns, including top authors and titles. If charts is omitted, all charts are returned; specify charts to reduce response size and computation. Filters are applied to the chart data.',
    mcp: {
      toolName: 'get_detailed_chart_data',
      title: 'Get detailed chart data',
      description: 'Get aggregate circulation totals, monthly checkout history and selected collection breakdowns, including top authors and titles with historical checkout totals. Use charts=top_authors or charts=top_titles to request either chart by itself, or request other categories as needed. Omitting charts returns all supported charts. This is not a per-title availability search; use search_titles for copies and statuses.'
    },
    params: {
      libraryCode: {
        type: 'string',
        description: 'Exact library name, or comma-separated exact library names (case-insensitive). Use list_library_codes to discover names.'
      },
      libraries: {
        type: 'string',
        description: 'Alias for libraryCode; use the Top Authors page library-filter values for equivalent standing-order recommendations.'
      },
      collectionCode: {
        type: 'string',
        description: 'Exact collection code, or comma-separated exact collection codes (case-insensitive).'
      },
      collections: {
        type: 'string',
        description: 'Alias for collectionCode; use the Top Authors page collection-filter values for equivalent standing-order recommendations.'
      },
      averageCheckoutBasis: {
        type: 'string',
        enumList: ['window', 'total'],
        description: 'For top_authors standingOrderCopies, select the Top Authors average basis: window (default) or total.'
      },
      checkoutYears: {
        type: 'integer',
        min: 1,
        description: 'Checkout window length used for top_authors standing-order recommendations and item-added filtering; defaults to 1.'
      },
      onlyItemsAddedWithinWindow: {
        type: 'boolean',
        description: 'For top_authors, restrict the item set to items added within checkoutYears, matching the Top Authors page option.'
      },
      ignoreNewerTitles: {
        type: 'boolean',
        description: 'For top_authors, apply the Top Authors page rule that excludes titles added within the last year.'
      },
      collectionGroup: {
        type: 'string',
        description: 'Collection group name; group members are resolved and included as collection filters.'
      },
      itemType: { type: 'string', description: 'Item type, or comma-separated item types.' },
      itemTypes: { type: 'string', description: 'Alias for itemType; comma-separated item types.' },
      bisac: { type: 'string', description: 'BISAC code; a single value is a partial match, comma-separated values are exact matches.' },
      geography: { type: 'string', description: 'Geography code; a single value is a partial match, comma-separated values are exact matches.' },
      dei: { type: 'string', description: 'Comma-separated DEI category values.' },
      excludedLibraries: {
        type: 'string',
        description: 'Comma-separated libraries; exclude titles with an available copy at any selected library.'
      },
      excludedPreviousLibraries: {
        type: 'string',
        description: 'Comma-separated libraries; exclude titles with a recorded Charge Item Part B checkout at any selected library.'
      },
      status: {
        type: 'string',
        description: 'Comma-separated item statuses.',
        enumList: ['missing', 'lost', 'claimed', 'intransit', 'on-loan', 'available', 'holds']
      },
      minCharges: { type: 'integer', description: 'Minimum lifetime checkouts per item.' },
      maxCharges: { type: 'integer', description: 'Maximum lifetime checkouts per item.' },
      inactiveMonths: { type: 'integer', description: 'Only items with no activity for at least this many months.' },
      maxInactiveMonths: { type: 'integer', description: 'Only items active within this many months.' },
      createdYears: { type: 'integer', description: 'Only items created at least this many years ago.' },
      maxCreatedYears: { type: 'integer', description: 'Only items created within this many years.' },
      doa: { type: 'boolean', description: 'Only dead-on-arrival items (never circulated).' },
      author: { type: 'string', description: 'Partial, case-insensitive author match; every whitespace-separated word must match.' },
      title: { type: 'string', description: 'Partial, case-insensitive title match.' },
      subject: { type: 'string', description: 'Partial, case-insensitive subject match.' },
      charts: {
        type: 'string',
        description: 'Comma-separated chart categories to return, including top_authors and top_titles. If omitted, all chart categories are returned.',
        enumList: ['collection', 'library', 'status', 'age', 'inactivity', 'charges', 'bisac', 'geography', 'dei', 'itemtype', 'top_authors', 'top_titles', 'transaction_location_history']
      }
    }
  },
  '/api/checkout-history-by-title': {
    description: 'Return historical monthly checkout counts by transaction location for one catalogue title or author. Use the exact catalogue title/author (matching is case-insensitive); include % in the value for a wildcard match. Authors are stored as "Last, First" (e.g. "King, Stephen"). If both title and author are provided, author further filters the title search. The default response is a compact summary with monthly checkout history, totals, copies by library, and matched titles; use includeItems=true for per-copy records.',
    mcp: {
      toolName: 'get_checkout_history',
      title: 'Get checkout history',
      description: 'Look up transaction history for one title or author. Provide at least one of title or author. Author names use "Last, First" (e.g. "King, Stephen"); matching is case-insensitive and exact unless % wildcards are included. Repeated calls can compare titles/authors or libraries. Returns month/location checkout counts and summary totals; set includeItems=true for per-copy records.'
    },
    requireOneOf: ['title', 'author'],
    params: {
      title: {
        type: 'string',
        description: 'One exact catalogue title (case-insensitive). Include % for a wildcard match; if author is also supplied it filters the title.'
      },
      author: {
        type: 'string',
        description: 'One exact catalogue author (case-insensitive), using "Last, First" format (e.g. "King, Stephen"). Include % for a wildcard match.'
      },
      libraryCode: {
        type: 'string',
        description: 'Library name filter. A single value is a partial match; comma-separated values are exact matches.'
      },
      collectionCode: {
        type: 'string',
        description: 'Collection code filter. A single value is a partial match; comma-separated values are exact matches.'
      },
      detailed: {
        type: 'boolean',
        gatewayOnly: true,
        description: 'Include per-copy historical checkout and loan-period details. Only forwarded when includeItems=true; detailed popular-title responses may exceed the gateway response-size limit.'
      },
      includeItems: {
        type: 'boolean',
        gatewayOnly: true,
        description: 'Return the individual per-copy records in addition to the history summary. Omitted by default to keep responses compact.'
      }
    },
    prepareQuery(query, gatewayParams) {
      if (gatewayParams.includeItems === 'true' && gatewayParams.detailed === 'true') {
        return { ...query, detailed: 'true' };
      }
      return query;
    },
    transform: summariseCheckoutHistory
  },
  '/api/reader-profile-evidence': {
    description: 'Aggregate-only evidence for building a reader profile of one or more collections: totals, selectable top titles by lifetime and recent checkouts, rising titles, distributions (BISAC, geography, categories, item type, collection age, DEI, subjects) with checkout vs copy shares, demand-versus-supply gaps, selectable top authors with recent-window checkout counts, and monthly checkout trend.',
    mcp: {
      toolName: 'get_reader_profile_evidence',
      title: 'Get reader profile evidence',
      description: 'Compute the evidence used to profile the readers of one or more collections: collection totals, top titles by lifetime and recent checkouts, rising titles, category distributions with checkout share vs copy share, demand-versus-supply gaps, top authors with lifetime and recent-window checkout counts, and a monthly checkout trend. collectionCode is required (exact codes, comma-separated; use the collection-code list tool if unsure). Use topTitleCount and topAuthorCount to select list sizes (0 omits that list), and recentMonths to set the recent-demand window. Use sections to request only what you need. Recent figures come from transaction history; lifetime figures use item_legacy_total_charges.'
    },
    params: {
      collectionCode: {
        type: 'string',
        required: true,
        description: 'One or more exact collection codes, comma-separated.'
      },
      libraryCode: {
        type: 'string',
        description: 'Optional exact library codes, comma-separated. Omit for all libraries.'
      },
      topTitleCount: {
        type: 'integer',
        min: 0,
        max: 200,
        description: 'Number of titles in each top-title list (0 disables title evidence; maximum 200; default 100).'
      },
      topAuthorCount: {
        type: 'integer',
        min: 0,
        max: 50,
        description: 'Number of top authors to include (0 disables author evidence; maximum 50; default 25).'
      },
      recentMonths: {
        type: 'integer',
        min: 1,
        max: 120,
        description: 'Length of the recent-demand window in months (1-120, default 24).'
      },
      sections: {
        type: 'string',
        description: 'Optional comma-separated sections to return; scope and warnings are always included. Omit for everything.',
        enumList: ['totals', 'topbylifetime', 'toprecent', 'risingtitles', 'distributions', 'demandvssupply', 'topauthors', 'monthlytrend']
      }
    }
  }
};

const RESULTS_LITE_DEFAULT_MAX_TITLES = 50;
const RESULTS_LITE_MAX_ITEMS = 500;
// Mirrors results-lite: any status not in this list (e.g. shelf codes like J-EASY) counts as available.
const RESULTS_LITE_UNAVAILABLE_STATUSES = new Set(['MISSING', 'LOST-ASSUM', 'LOST-CLAIM', 'INTRANSIT', 'ON-LOAN', 'HOLDS', 'AVAIL_SOON']);

function cleanCatalogText(value) {
  return String(value || '').replace(/[\s/:;,]+$/, '').trim();
}

// Groups results-lite copies into one row per title + author.
function summariseResultsLite(data, gatewayParams) {
  if (!data || !Array.isArray(data.items)) {
    return data;
  }

  const maxTitles = gatewayParams.maxTitles ? Number(gatewayParams.maxTitles) : RESULTS_LITE_DEFAULT_MAX_TITLES;
  const groups = new Map();

  for (const item of data.items) {
    const title = cleanCatalogText(item.catalog_title);
    const author = cleanCatalogText(item.catalog_author).replace(/\.$/, '');
    const key = `${title.toLowerCase()}\u0000${author.toLowerCase()}`;
    let group = groups.get(key);
    if (!group) {
      group = { title, author, copies: 0, available: 0, byStatus: {}, lastActivityDate: null };
      groups.set(key, group);
    }
    // Each row is one physical copy; results-lite's `quantity` is a library-level figure, not a copy count.
    const status = item.item_status || 'UNKNOWN';
    group.copies += 1;
    if (!RESULTS_LITE_UNAVAILABLE_STATUSES.has(status)) {
      group.available += 1;
    }
    group.byStatus[status] = (group.byStatus[status] || 0) + 1;
    if (item.item_last_activity_date && (!group.lastActivityDate || item.item_last_activity_date > group.lastActivityDate)) {
      group.lastActivityDate = item.item_last_activity_date;
    }
  }

  const sorted = [...groups.values()].sort((a, b) => b.copies - a.copies || a.title.localeCompare(b.title));
  const titles = sorted.slice(0, maxTitles);
  const summary = {
    totalCopies: data.totalItems ?? data.items.length,
    isLimited: Boolean(data.isLimited),
    ...(data.isLimited ? { limitMessage: data.limitMessage } : {}),
    titleCount: sorted.length,
    titlesReturned: titles.length,
    truncated: sorted.length > titles.length,
    titles
  };

  if (gatewayParams.includeItems === 'true') {
    summary.items = data.items.slice(0, RESULTS_LITE_MAX_ITEMS);
    summary.itemsTruncated = data.items.length > RESULTS_LITE_MAX_ITEMS;
  }

  return summary;
}

function summariseCheckoutHistory(data, gatewayParams) {
  if (!data || typeof data !== 'object') {
    return data;
  }

  if (gatewayParams.includeItems === 'true') {
    return data;
  }

  function summariseResult(result) {
    const items = Array.isArray(result.items) ? result.items : [];
    const copiesByLibrary = {};
    const matchedTitlesByKey = new Map();

    for (const item of items) {
      const library = String(item.item_library_code || '').trim() || 'Unknown';
      copiesByLibrary[library] = (copiesByLibrary[library] || 0) + 1;

      const title = String(item.catalog_title || '').trim();
      const author = String(item.catalog_author || '').trim();
      const key = `${title.toLowerCase()}\u0000${author.toLowerCase()}`;
      let matchedTitle = matchedTitlesByKey.get(key);
      if (!matchedTitle) {
        matchedTitle = { catalog_title: title, catalog_author: author, copies: 0, lifetimeCharges: 0 };
        matchedTitlesByKey.set(key, matchedTitle);
      }
      matchedTitle.copies += 1;
      matchedTitle.lifetimeCharges += Number(item.item_legacy_total_charges) || 0;
    }

    const matchedTitles = [...matchedTitlesByKey.values()].sort((a, b) =>
      b.lifetimeCharges - a.lifetimeCharges ||
      b.copies - a.copies ||
      a.catalog_title.localeCompare(b.catalog_title)
    );
    const summary = { ...result };
    delete summary.items;

    return {
      ...summary,
      copiesByLibrary,
      matchedTitles,
      itemsOmitted: true,
      itemsNote: 'Per-copy records were omitted. Pass includeItems=true to include them.'
    };
  }

  if (Array.isArray(data.results)) {
    return { ...data, results: data.results.map(summariseResult) };
  }
  return summariseResult(data);
}

const DEFAULT_TIMEOUT_MS = 120000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normaliseEndpoint(endpoint) {
  if (typeof endpoint !== 'string') {
    return null;
  }
  const trimmed = endpoint.trim();
  if (!trimmed.startsWith('/api/') || /[?#\\]|\.\.|\/\//.test(trimmed)) {
    return null;
  }
  return trimmed.length > 1 ? trimmed.replace(/\/+$/, '') : trimmed;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateParams(endpointConfig, params) {
  const errors = [];
  const query = {};
  const gatewayParams = {};
  const allowed = endpointConfig.params || {};

  for (const [name, rawValue] of Object.entries(params)) {
    const spec = allowed[name];
    if (!spec) {
      errors.push(`Unknown parameter "${name}".`);
      continue;
    }
    if (rawValue === undefined || rawValue === null || rawValue === '') {
      continue;
    }

    let value = rawValue;
    if (Array.isArray(value)) {
      if (!value.every(v => ['string', 'number', 'boolean'].includes(typeof v))) {
        errors.push(`Parameter "${name}" array values must be strings, numbers or booleans.`);
        continue;
      }
      value = value.map(v => String(v).trim()).filter(Boolean).join(',');
    } else if (!['string', 'number', 'boolean'].includes(typeof value)) {
      errors.push(`Parameter "${name}" must be a string, number or boolean.`);
      continue;
    }

    if (spec.type === 'integer') {
      const num = Number(value);
      if (!Number.isInteger(num)) {
        errors.push(`Parameter "${name}" must be an integer.`);
        continue;
      }
      if (spec.enum && !spec.enum.includes(num)) {
        errors.push(`Parameter "${name}" must be one of: ${spec.enum.join(', ')}.`);
        continue;
      }
      if ((spec.min !== undefined && num < spec.min) || (spec.max !== undefined && num > spec.max)) {
        errors.push(`Parameter "${name}" must be between ${spec.min ?? '-∞'} and ${spec.max ?? '∞'}.`);
        continue;
      }
      value = num;
    } else if (spec.type === 'boolean') {
      const str = String(value).toLowerCase();
      if (!['true', 'false', '1', '0'].includes(str)) {
        errors.push(`Parameter "${name}" must be a boolean.`);
        continue;
      }
      if (str === 'false' || str === '0') {
        continue;
      }
      value = 'true';
    } else if (spec.enumList) {
      const invalid = String(value).split(',').map(v => v.trim().toLowerCase()).filter(v => v && !spec.enumList.includes(v));
      if (invalid.length > 0) {
        errors.push(`Parameter "${name}" has invalid value(s): ${invalid.join(', ')}. Valid: ${spec.enumList.join(', ')}.`);
        continue;
      }
    }

    if (spec.gatewayOnly) {
      gatewayParams[name] = String(value);
    } else {
      query[name] = String(value);
    }
  }

  for (const [name, spec] of Object.entries(allowed)) {
    if (spec.required && query[name] === undefined && gatewayParams[name] === undefined) {
      errors.push(`Missing required parameter "${name}".`);
    }
  }

  if (Array.isArray(endpointConfig.requireOneOf)) {
    const hasRequiredValue = endpointConfig.requireOneOf.some(name =>
      typeof query[name] === 'string' && query[name].trim().length > 0
    );
    if (!hasRequiredValue) {
      errors.push(`Provide at least one of: ${endpointConfig.requireOneOf.join(', ')}.`);
    }
  }

  return { errors, query, gatewayParams };
}

function describeEndpoints() {
  return Object.entries(ENDPOINTS).map(([endpoint, config]) => ({
    endpoint,
    method: 'GET',
    description: config.description,
    getUrl: `/api/agent-gateway/call/${endpoint.replace(/^\/api\//, '')}/<param>/<value>/<param>/<value>...`,
    params: Object.entries(config.params || {}).map(([name, spec]) => ({
      name,
      type: spec.type,
      description: spec.description,
      ...(spec.required ? { required: true } : {}),
      ...(spec.min !== undefined ? { min: spec.min } : {}),
      ...(spec.max !== undefined ? { max: spec.max } : {}),
      ...(spec.enum ? { allowedValues: spec.enum } : {}),
      ...(spec.enumList ? { allowedValues: spec.enumList, commaSeparated: true } : {})
    }))
  }));
}

function buildToolDefinition() {
  const endpointLines = describeEndpoints().map(ep => {
    const paramList = ep.params.map(p => {
      const allowed = p.allowedValues ? ` [${p.allowedValues.join('|')}]` : '';
      return `    - ${p.name} (${p.type}${p.required ? ', required' : ''})${allowed}: ${p.description}`;
    }).join('\n');
    return `- ${ep.endpoint}: ${ep.description}\n${paramList}`;
  }).join('\n');

  return {
    type: 'function',
    name: 'call_collection_paradise_api',
    description: [
      'Call a read-only endpoint on the Collection Paradise library-collection API and receive its JSON response.',
      'You may call this tool multiple times (e.g. list libraries first, then query each library).',
      'Available endpoints and parameters:',
      endpointLines
    ].join('\n'),
    parameters: {
      type: 'object',
      properties: {
        endpoint: {
          type: 'string',
          enum: Object.keys(ENDPOINTS),
          description: 'The API endpoint path to call.'
        },
        params: {
          type: 'object',
          description: 'Query parameters for the endpoint. Use {} when none are needed.',
          additionalProperties: {
            type: ['string', 'number', 'boolean']
          }
        }
      },
      required: ['endpoint', 'params'],
      additionalProperties: false
    }
  };
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

// Accepts either `x-agent-api-key: <key>` or `Authorization: Bearer <key>` (most MCP clients
// can only send a bearer token). Always authorised when AGENT_API_KEY is not configured.
function isAuthorised(req) {
  const requiredKey = process.env.AGENT_API_KEY;
  if (!requiredKey) {
    return true;
  }
  const headerKey = req.headers['x-agent-api-key'];
  if (headerKey && safeEqual(headerKey, requiredKey)) {
    return true;
  }
  const match = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || '').trim());
  return Boolean(match && safeEqual(match[1].trim(), requiredKey));
}

function resolveGatewayConfig(options = {}) {
  const port = options.port || process.env.PORT || 3001;
  return {
    baseUrl: options.baseUrl || `http://127.0.0.1:${port}`,
    timeoutMs: parsePositiveInt(process.env.AGENT_GATEWAY_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    maxBytes: parsePositiveInt(process.env.AGENT_GATEWAY_MAX_BYTES, DEFAULT_MAX_BYTES)
  };
}

function result(httpStatus, body) {
  return { httpStatus, body };
}

// Transport-agnostic gateway core shared by the HTTP routes and the MCP server.
// callEndpoint resolves to { httpStatus, body } where body is the standard gateway envelope.
function createGatewayClient({ baseUrl, timeoutMs, maxBytes }) {
  return {
    async callEndpoint(rawEndpoint, params) {
      const endpoint = normaliseEndpoint(rawEndpoint);
      const endpointConfig = endpoint ? ENDPOINTS[endpoint] : null;

      if (!endpointConfig) {
        return result(400, {
          ok: false,
          error: `Unsupported endpoint: ${JSON.stringify(rawEndpoint)}.`,
          availableEndpoints: Object.keys(ENDPOINTS)
        });
      }

      if (!isPlainObject(params)) {
        return result(400, { ok: false, error: '"params" must be an object.' });
      }

      const { errors, query: validatedQuery, gatewayParams } = validateParams(endpointConfig, params);
      if (errors.length > 0) {
        return result(400, {
          ok: false,
          endpoint,
          error: 'Invalid parameters.',
          details: errors,
          validParams: Object.keys(endpointConfig.params || {})
        });
      }

      const query = typeof endpointConfig.prepareQuery === 'function'
        ? endpointConfig.prepareQuery(validatedQuery, gatewayParams)
        : validatedQuery;
      const url = new URL(endpoint, baseUrl);
      for (const [key, value] of Object.entries(query)) {
        url.searchParams.set(key, value);
      }

      const startedAt = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const upstream = await fetch(url, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal
        });
        const text = await upstream.text();
        const durationMs = Date.now() - startedAt;
        const byteLength = Buffer.byteLength(text);
        console.log(`[agent-gateway] GET ${url.pathname}${url.search} -> ${upstream.status} (${durationMs}ms, ${byteLength} bytes)`);

        if (byteLength > maxBytes) {
          return result(413, {
            ok: false,
            endpoint,
            params: query,
            status: upstream.status,
            error: `Response too large (${byteLength} bytes, limit ${maxBytes}). Add filters, use a smaller limit, or disable verbose.`
          });
        }

        let data;
        try {
          data = text ? JSON.parse(text) : null;
        } catch (parseErr) {
          data = text;
        }

        if (!upstream.ok) {
          return result(upstream.status, {
            ok: false,
            endpoint,
            params: query,
            status: upstream.status,
            error: (data && data.error) || `Upstream returned ${upstream.status}.`,
            data
          });
        }

        if (typeof endpointConfig.transform === 'function') {
          data = endpointConfig.transform(data, gatewayParams);
        }

        return result(200, {
          ok: true,
          endpoint,
          params: { ...query, ...gatewayParams },
          status: upstream.status,
          durationMs,
          data
        });
      } catch (err) {
        const timedOut = err.name === 'AbortError';
        console.error(`[agent-gateway] ${timedOut ? 'Timeout' : 'Error'} calling ${url.pathname}${url.search}:`, err.message);
        return result(timedOut ? 504 : 502, {
          ok: false,
          endpoint,
          params: query,
          error: timedOut ? `Upstream request timed out after ${timeoutMs}ms.` : `Upstream request failed: ${err.message}`
        });
      } finally {
        clearTimeout(timer);
      }
    }
  };
}

module.exports = function(pool, TABLES, cache, options = {}) {
  const router = express.Router();
  const client = createGatewayClient(resolveGatewayConfig(options));

  async function executeCall(rawEndpoint, params, res) {
    const { httpStatus, body } = await client.callEndpoint(rawEndpoint, params);
    return res.status(httpStatus).json(body);
  }

  router.use((req, res, next) => {
    if (req.method === 'OPTIONS' || isAuthorised(req)) {
      return next();
    }
    return res.status(401).json({ ok: false, error: 'Missing or invalid x-agent-api-key header.' });
  });

  // GET /api/agent-gateway/endpoints
  router.get('/endpoints', (req, res) => {
    res.json({ endpoints: describeEndpoints() });
  });

  // GET /api/agent-gateway/tool-definition
  router.get('/tool-definition', (req, res) => {
    res.json(buildToolDefinition());
  });

  // POST /api/agent-gateway/call  { endpoint, params }
  router.post('/call', (req, res) => {
    const body = isPlainObject(req.body) ? req.body : {};
    const params = body.params === undefined || body.params === null ? {} : body.params;
    return executeCall(body.endpoint, params, res);
  });

  // GET /api/agent-gateway/call/<route>/<param>/<value>/<param>/<value>...
  // e.g. /api/agent-gateway/call/resultsaggregated/libraryCode/Jasmine%20Library/limit/100
  // Values are URL-encoded path segments; query-string params are also accepted and merged.
  router.get(/^\/call(?:\/(.*))?$/, (req, res) => {
    let segments;
    try {
      segments = req.path
        .replace(/^\/call\/?/, '')
        .split('/')
        .filter(Boolean)
        .map(segment => decodeURIComponent(segment.replace(/\+/g, ' ')));
    } catch (err) {
      return res.status(400).json({ ok: false, error: 'Malformed URL encoding in path.' });
    }

    if (segments[0] === 'api') {
      segments.shift();
    }
    const routeName = segments.shift();
    if (!routeName) {
      return res.status(400).json({
        ok: false,
        error: 'Missing route name. Use /api/agent-gateway/call/<route>/<param>/<value>/...',
        availableEndpoints: Object.keys(ENDPOINTS),
        examples: [
          '/api/agent-gateway/call/library-codes',
          '/api/agent-gateway/call/resultsaggregated/libraryCode/Jasmine%20Library/limit/100',
          '/api/agent-gateway/call/results-lite/title/Harry%20Potter'
        ]
      });
    }
    if (segments.length % 2 !== 0) {
      return res.status(400).json({
        ok: false,
        error: `Parameters must be given as /<param>/<value> pairs; "${segments[segments.length - 1]}" has no value.`
      });
    }

    const params = {};
    for (const [key, value] of Object.entries(req.query || {})) {
      // Ignore tracking params (utm_source, utm_medium, ...) appended by link/browser layers.
      if (key.toLowerCase().startsWith('utm_')) continue;
      params[key] = Array.isArray(value) ? value.join(',') : value;
    }
    for (let i = 0; i < segments.length; i += 2) {
      params[segments[i]] = segments[i + 1];
    }

    return executeCall(`/api/${routeName}`, params, res);
  });

  return router;
};

module.exports.ENDPOINTS = ENDPOINTS;
module.exports.createGatewayClient = createGatewayClient;
module.exports.resolveGatewayConfig = resolveGatewayConfig;
module.exports.isAuthorised = isAuthorised;
