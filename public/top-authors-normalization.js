(function exposeTopAuthorsNormalization(root) {
  const STORAGE_KEY = 'collection-paradise-top-authors-name-aliases-v1';
  const MAX_REVIEW_CANDIDATES = 50;
  const ENCODING_ARTIFACT_PATTERN = /(?:Ã.|Â.|â€|ðŸ)/u;

  function repairEncoding(value) {
    const text = String(value || '');
    if (!ENCODING_ARTIFACT_PATTERN.test(text) || typeof TextDecoder === 'undefined') {
      return text;
    }

    try {
      const decodePair = (leadByte, tail) =>
        new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from([leadByte, tail.charCodeAt(0)]));
      const partiallyRepaired = text
        .replace(/Ã([\u0080-\u00BF])/gu, (_match, tail) => decodePair(0xc3, tail))
        .replace(/Â([\u0080-\u00BF])/gu, (_match, tail) => decodePair(0xc2, tail));
      const markerCount = candidate => (candidate.match(/(?:Ã.|Â.|â€|ðŸ)/gu) || []).length;
      if (markerCount(partiallyRepaired) < markerCount(text)) return partiallyRepaired;

      const codePoints = Array.from(text, character => character.codePointAt(0));
      if (codePoints.some(codePoint => codePoint > 0xff)) return text;
      const bytes = Uint8Array.from(codePoints);
      const repaired = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return repaired !== text && markerCount(repaired) < markerCount(text) && !repaired.includes('???')
        ? repaired
        : text;
    } catch (_error) {
      return text;
    }
  }

  function splitDateSuffix(value) {
    const match = String(value || '').match(/(?:,\s*|\s+)(\d{4}\s*[-–—]\s*(?:\d{4})?)\s*$/u);
    if (!match) return { name: value, date: '' };
    const date = match[1].replace(/\s+/gu, '').replace(/[–—]/gu, '-');
    return {
      name: String(value).slice(0, match.index).trim(),
      date
    };
  }

  function normalizeInitials(value) {
    return value.split(/\s+/u).map(token => {
      if (!/^(?:\p{L}\.){2,}$/u.test(token)) return token;
      return Array.from(token.matchAll(/(\p{L})\./gu), match => `${match[1]}.`).join(' ');
    }).join(' ');
  }

  function stripTrailingPunctuation(value) {
    let name = value.replace(/[,\s;:]+$/gu, '').trim();
    const lastToken = name.split(/\s+/u).pop() || '';
    if (!/^(?:\p{L}\.)+$/u.test(lastToken)) {
      name = name.replace(/[.]+$/gu, '').trim();
    }
    return name;
  }

  function normalizeContributor(value) {
    const repaired = repairEncoding(value);
    const { name: withoutDate, date } = splitDateSuffix(repaired);
    let displayName = withoutDate
      .trim()
      .replace(/\s+/gu, ' ')
      .replace(/\s*,\s*/gu, ', ');
    displayName = normalizeInitials(displayName);
    displayName = stripTrailingPunctuation(displayName);
    return {
      displayName,
      key: displayName.toLowerCase(),
      accentKey: displayName.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(),
      date,
      needsReview: repaired.includes('???') || ENCODING_ARTIFACT_PATTERN.test(repaired)
    };
  }

  function getNameProfile(value) {
    const repaired = repairEncoding(value);
    const contributors = repaired
      .split(';')
      .map(normalizeContributor)
      .filter(contributor => contributor.displayName);
    const contributorKeys = Array.from(new Set(contributors.map(contributor => contributor.key))).sort();
    const accentKeys = Array.from(new Set(contributors.map(contributor => contributor.accentKey))).sort();
    const dates = Array.from(new Set(contributors.map(contributor => contributor.date).filter(Boolean))).sort();
    const dateKey = Array.from(new Set(contributors.map(contributor => `${contributor.key}:${contributor.date}`)))
      .sort()
      .join('; ');
    const displayName = contributors.map(contributor => contributor.displayName).join('; ');
    return {
      originalName: String(value || ''),
      displayName,
      matchKey: contributorKeys.join('; '),
      accentKey: accentKeys.join('; '),
      dateKey,
      dates,
      needsReview: repaired.includes('???') ||
        ENCODING_ARTIFACT_PATTERN.test(repaired) ||
        contributors.some(contributor => contributor.needsReview),
      contributors
    };
  }

  function normalizeAliasState(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { aliases: [], dismissed: [] };
    }
    const aliases = Array.isArray(value.aliases)
      ? value.aliases.filter(group =>
        group &&
        typeof group.canonicalName === 'string' &&
        Array.isArray(group.names) &&
        group.names.every(name => typeof name === 'string')
      )
      : [];
    const dismissed = Array.isArray(value.dismissed)
      ? value.dismissed.filter(pair => typeof pair === 'string')
      : [];
    return { aliases, dismissed };
  }

  function loadAliasState(storage = root.localStorage) {
    const saved = storage.getItem(STORAGE_KEY);
    if (!saved) return { aliases: [], dismissed: [] };
    const parsed = JSON.parse(saved);
    if (!parsed || typeof parsed !== 'object' ||
        !Array.isArray(parsed.aliases) || !Array.isArray(parsed.dismissed)) {
      throw new Error('Saved author-normalization settings have an invalid format.');
    }
    const invalidAlias = parsed.aliases.some(group =>
      !group ||
      typeof group.canonicalName !== 'string' ||
      !Array.isArray(group.names) ||
      !group.names.every(name => typeof name === 'string')
    );
    if (invalidAlias || !parsed.dismissed.every(key => typeof key === 'string')) {
      throw new Error('Saved author-normalization settings contain invalid alias data.');
    }
    return normalizeAliasState(parsed);
  }

  function saveAliasState(state, storage = root.localStorage) {
    storage.setItem(STORAGE_KEY, JSON.stringify(normalizeAliasState(state)));
  }

  function createAliasIndex(aliasGroups = []) {
    const index = new Map();
    aliasGroups.forEach(group => {
      group.names.forEach(name => index.set(getNameProfile(name).matchKey, group));
    });
    return index;
  }

  function getAliasGroup(profile, aliasGroups) {
    if (aliasGroups instanceof Map) return aliasGroups.get(profile.matchKey);
    return (aliasGroups || []).find(group => group.names.some(name =>
      getNameProfile(name).matchKey === profile.matchKey
    ));
  }

  function getIdentity(profile, aliasGroups) {
    const aliasGroup = getAliasGroup(profile, aliasGroups);
    if (aliasGroup) {
      return {
        identityKey: `alias:${aliasGroup.names.map(name => getNameProfile(name).matchKey).sort().join('|')}`,
        canonicalName: aliasGroup.canonicalName,
        isApprovedAlias: true
      };
    }
    return {
      identityKey: profile.matchKey,
      canonicalName: profile.displayName,
      isApprovedAlias: false
    };
  }

  function getMatchIdentityKey(value, aliasGroups = []) {
    const profile = getNameProfile(value);
    const identity = getIdentity(profile, aliasGroups);
    return identity.isApprovedAlias
      ? identity.identityKey
      : `${identity.identityKey}\u0000date:${profile.dateKey}`;
  }

  function getMetricsAggregate(authors) {
    const totalBooks = authors.reduce((sum, author) => sum + (Number(author.total_books) || 0), 0);
    const totalCharges = authors.reduce((sum, author) => sum + (Number(author.total_charges) || 0), 0);
    const windowCheckouts = authors.reduce((sum, author) => sum + (Number(author.window_checkouts) || 0), 0);
    const stageThreeWindowCheckouts = authors.reduce((sum, author) => sum + (Number(author.stage_three_window_checkouts) || 0), 0);
    const lastYearCheckouts = authors.reduce((sum, author) => sum + (Number(author.last_year_checkouts) || 0), 0);
    const lastThreeYearCheckouts = authors.reduce((sum, author) => sum + (Number(author.last_three_year_checkouts) || 0), 0);
    const availableForLoan = authors.reduce((sum, author) => sum + (Number(author.available_for_loan) || 0), 0);
    const totalAnnualTurnover = authors.reduce((sum, author) => sum + (Number(author.total_annual_turnover) || 0), 0);
    const weightedAverage = field => {
      const totals = authors.reduce((aggregate, author) => {
        const value = Number(author[field]);
        const books = Number(author.total_books);
        if (author[field] !== null && author[field] !== undefined && author[field] !== '' &&
            Number.isFinite(value) && Number.isFinite(books) && books > 0) {
          aggregate.weightedTotal += value * books;
          aggregate.bookCount += books;
        }
        return aggregate;
      }, { weightedTotal: 0, bookCount: 0 });
      return totals.bookCount > 0 ? totals.weightedTotal / totals.bookCount : null;
    };
    return {
      total_books: totalBooks,
      total_charges: totalCharges,
      window_checkouts: windowCheckouts,
      stage_three_window_checkouts: stageThreeWindowCheckouts,
      last_year_checkouts: lastYearCheckouts,
      last_three_year_checkouts: lastThreeYearCheckouts,
      available_for_loan: availableForLoan,
      total_annual_turnover: totalAnnualTurnover,
      avg_annual_turnover: weightedAverage('avg_annual_turnover'),
      avg_price: weightedAverage('avg_price'),
      percentage_available: totalBooks > 0 ? (availableForLoan / totalBooks) * 100 : 0
    };
  }

  function naturalOrderCandidates(profile) {
    if (profile.contributors.length !== 1 || profile.displayName.includes(',')) return [];
    const tokens = profile.displayName.split(/\s+/u);
    if (tokens.length < 2) return [];
    const candidates = [];
    for (let split = 1; split < tokens.length; split += 1) {
      const givenName = tokens.slice(0, split).join(' ');
      const familyName = tokens.slice(split).join(' ');
      candidates.push(getNameProfile(`${familyName}, ${givenName}`));
    }
    return candidates;
  }

  function parentheticalCandidateKey(profile) {
    return getNameProfile(profile.displayName.replace(/\s*\([^)]*\)/gu, '')).matchKey;
  }

  function makeCandidatePair(left, right, reason) {
    if (left.profile.matchKey === right.profile.matchKey && left.profile.dateKey === right.profile.dateKey) {
      return null;
    }
    const orderedNames = [left.profile.originalName, right.profile.originalName].sort((a, b) => a.localeCompare(b));
    if (orderedNames[0] === orderedNames[1]) return null;
    return {
      key: `${orderedNames[0]}\u0000${orderedNames[1]}`,
      firstName: left.profile.originalName,
      secondName: right.profile.originalName,
      firstDisplayName: left.profile.displayName,
      secondDisplayName: right.profile.displayName,
      preferredName: left.rank <= right.rank ? left.profile.displayName : right.profile.displayName,
      reason,
      dates: Array.from(new Set([...left.profile.dates, ...right.profile.dates])).sort()
    };
  }

  function buildReviewCandidates(authors, standingNames, aliasGroups = [], dismissed = []) {
    const recordsByName = new Map();
    let rank = 0;
    [...authors.map(author => author.catalog_author), ...standingNames].forEach(name => {
      const profile = getNameProfile(name);
      if (!profile.matchKey) return;
      const existing = recordsByName.get(profile.originalName);
      if (!existing || rank < existing.rank) {
        recordsByName.set(profile.originalName, { profile, rank });
      }
      rank += 1;
    });
    const records = Array.from(recordsByName.values());
    const aliasIndex = createAliasIndex(aliasGroups);
    const candidates = new Map();
    const reasonPriority = reason => {
      if (reason.includes('Date suffixes')) return 4;
      if (reason.includes('Parenthetical')) return 3;
      if (reason.includes('accents')) return 2;
      return 1;
    };
    const buckets = new Map();
    const addBucket = (key, record, reason) => {
      if (!key) return;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push({ record, reason });
    };
    records.forEach(record => {
      addBucket(`accent:${record.profile.accentKey}`, record, 'Names differ only by accents');
      addBucket(`parenthetical:${parentheticalCandidateKey(record.profile)}`, record, 'Parenthetical expansion requires explicit approval');
      addBucket(`date:${record.profile.matchKey}`, record, 'Date suffixes need identity review');
      addBucket(`natural:${record.profile.matchKey}`, record, 'Natural and surname-first order needs review');
      naturalOrderCandidates(record.profile).forEach(candidate => {
        addBucket(`natural:${candidate.matchKey}`, record, 'Natural and surname-first order needs review');
      });
    });

    buckets.forEach((members, bucketKey) => {
      const uniqueMembers = Array.from(new Map(members.map(member => [member.record.profile.originalName, member])).values());
      if (uniqueMembers.length < 2) return;
      const distinctVariants = Array.from(new Map(uniqueMembers.map(member => [
        `${member.record.profile.matchKey}\u0000${member.record.profile.dateKey}`,
        member
      ])).values());
      const anchor = distinctVariants[0];
      for (let rightIndex = 1; rightIndex < distinctVariants.length; rightIndex += 1) {
        const left = anchor;
        const right = distinctVariants[rightIndex];
        const leftIdentity = getIdentity(left.record.profile, aliasIndex);
        const rightIdentity = getIdentity(right.record.profile, aliasIndex);
        if (leftIdentity.isApprovedAlias && rightIdentity.isApprovedAlias &&
            leftIdentity.identityKey === rightIdentity.identityKey) continue;
        const reason = left.reason === right.reason ? left.reason : bucketKey.split(':')[0] === 'date'
          ? 'Date suffixes need identity review'
          : left.reason;
        const candidate = makeCandidatePair(left.record, right.record, reason);
        const existing = candidate && candidates.get(candidate.key);
        if (candidate && !dismissed.includes(candidate.key) &&
            (!existing || reasonPriority(candidate.reason) > reasonPriority(existing.reason))) {
          candidates.set(candidate.key, candidate);
        }
      }
    });

    records.filter(record =>
      record.profile.needsReview && !getIdentity(record.profile, aliasIndex).isApprovedAlias
    ).forEach(record => {
      const key = `flagged:${record.profile.originalName}`;
      if (!dismissed.includes(key)) {
        candidates.set(key, {
          key,
          firstName: record.profile.originalName,
          secondName: '',
          firstDisplayName: record.profile.displayName,
          secondDisplayName: '',
          preferredName: record.profile.displayName,
          reason: record.profile.originalName.includes('???')
            ? 'Contains ???; provide a corrected name from a trusted source'
            : 'Possible encoding corruption; verify or correct from a trusted source',
          dates: record.profile.dates,
          flagged: true
        });
      }
    });

    return Array.from(candidates.values());
  }

  function normalizeAuthors(
    authors,
    aliasGroups = [],
    standingNames = [],
    dismissed = [],
    sortBy = 'total_charges',
    sortOrder = 'DESC',
    reviewOffset = 0
  ) {
    const aliasIndex = createAliasIndex(aliasGroups);
    const groups = new Map();
    let autoMergedCount = 0;
    authors.forEach((sourceAuthor, sourceIndex) => {
      const profile = getNameProfile(sourceAuthor.catalog_author);
      const identity = profile.matchKey
        ? getIdentity(profile, aliasIndex)
        : { identityKey: `unknown:${sourceIndex}`, canonicalName: '', isApprovedAlias: false };
      const key = identity.isApprovedAlias
        ? identity.identityKey
        : `${identity.identityKey}\u0000date:${profile.dateKey}`;
      if (!groups.has(key)) {
        groups.set(key, {
          authors: [],
          profile,
          identity,
          sourceIndex,
          sourceCatalogAuthor: String(sourceAuthor.catalog_author || '')
        });
      } else {
        autoMergedCount += 1;
      }
      groups.get(key).authors.push(sourceAuthor);
    });

    const normalizedAuthors = Array.from(groups.values()).map(group => {
      const preferredAuthor = group.authors[0];
      const combinedAuthor = {
        ...preferredAuthor,
        ...getMetricsAggregate(group.authors),
        catalog_author: group.identity.canonicalName || group.profile.displayName,
        source_catalog_author: group.sourceCatalogAuthor,
        normalization_identity_key: group.identity.isApprovedAlias
          ? group.identity.identityKey
          : `${group.identity.identityKey}\u0000date:${group.profile.dateKey}`,
        normalization_group_size: group.authors.length
      };
      const dates = Array.from(new Set(group.authors.flatMap(author => getNameProfile(author.catalog_author).dates))).sort();
      combinedAuthor.name_dates = dates;
      return combinedAuthor;
    });
    const direction = String(sortOrder).toUpperCase() === 'ASC' ? 1 : -1;
    normalizedAuthors.sort((left, right) => {
      const leftValue = left[sortBy] === null || left[sortBy] === undefined || left[sortBy] === ''
        ? Number.NaN
        : Number(left[sortBy]);
      const rightValue = right[sortBy] === null || right[sortBy] === undefined || right[sortBy] === ''
        ? Number.NaN
        : Number(right[sortBy]);
      if (!Number.isFinite(leftValue) && !Number.isFinite(rightValue)) return 0;
      if (!Number.isFinite(leftValue)) return 1;
      if (!Number.isFinite(rightValue)) return -1;
      return (leftValue - rightValue) * direction;
    });
    const allCandidates = buildReviewCandidates(authors, standingNames, aliasGroups, dismissed);
    const offset = Math.max(0, Number.parseInt(reviewOffset, 10) || 0);
    return {
      authors: normalizedAuthors,
      candidates: allCandidates.slice(offset, offset + MAX_REVIEW_CANDIDATES),
      candidateCount: allCandidates.length,
      candidateOffset: offset,
      autoMergedCount
    };
  }

  function approveAlias(state, firstName, secondName, canonicalName) {
    const firstKey = getNameProfile(firstName).matchKey;
    const secondKey = secondName ? getNameProfile(secondName).matchKey : '';
    const canonical = normalizeContributor(canonicalName).displayName;
    if (!firstKey || !canonical) throw new Error('A source name and corrected canonical name are required.');
    const matchingGroups = state.aliases.filter(group =>
      group.names.some(name => [firstKey, secondKey].includes(getNameProfile(name).matchKey))
    );
    const names = new Set([firstName, ...(secondName ? [secondName] : [])]);
    matchingGroups.forEach(group => {
      group.names.forEach(name => names.add(name));
      state.aliases.splice(state.aliases.indexOf(group), 1);
    });
    state.aliases.push({ names: Array.from(names), canonicalName: canonical });
    state.dismissed = state.dismissed.filter(key =>
      !key.includes(firstName) && (!secondName || !key.includes(secondName))
    );
    return state;
  }

  function dismissCandidate(state, candidateKey) {
    if (!state.dismissed.includes(candidateKey)) state.dismissed.push(candidateKey);
    return state;
  }

  root.TopAuthorsNormalization = {
    STORAGE_KEY,
    MAX_REVIEW_CANDIDATES,
    approveAlias,
    buildReviewCandidates,
    createAliasIndex,
    dismissCandidate,
    getIdentity,
    getMatchIdentityKey,
    getMetricsAggregate,
    getNameProfile,
    loadAliasState,
    normalizeAliasState,
    normalizeAuthors,
    normalizeContributor,
    repairEncoding,
    saveAliasState
  };
})(globalThis);
