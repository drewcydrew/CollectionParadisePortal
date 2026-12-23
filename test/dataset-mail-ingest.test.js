const assert = require('node:assert/strict');
const test = require('node:test');
const {
  readIngestConfig,
  checkSenderAuthentication,
  createDatasetMailIngest
} = require('../lib/dataset-mail-ingest');

const TABLES = { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' };
const INTERNAL = [{ name: 'X-MS-Exchange-Organization-AuthAs', value: 'Internal' }];
const ISBN_CSV = Buffer.from('Bib_Marc_ISBN,Item_Barcode,Catalog_Flex_Id\n9780007441556,30001,a1\n9780007441557,30002,a2\n');
const quiet = { log() {}, warn() {}, error() {} };
const NOW = () => new Date('2026-12-23T02:00:00Z');

function config(overrides = {}) {
  return {
    ...readIngestConfig({
      INGEST_ENABLED: 'true',
      INGEST_MAILBOX: 'ingest@example.org',
      INGEST_ALLOWED_SENDERS: 'lms@example.org'
    }),
    ...overrides
  };
}

function message(overrides = {}) {
  return {
    id: 'm1',
    internetMessageId: '<m1@example.org>',
    subject: 'Weekly ISBN report',
    from: { emailAddress: { address: 'LMS@example.org' } },
    receivedDateTime: '2026-12-23T01:00:00Z',
    headers: INTERNAL,
    attachments: [{ id: 'a1', name: 'weekly_isbn.csv', isInline: false, content: ISBN_CSV }],
    ...overrides
  };
}

function fakeMail(messages) {
  const calls = { moved: [], sent: [], listedFor: [] };
  return {
    calls,
    listFrom: async (sender, options = {}) => {
      calls.listedFor.push(sender); calls.since = options.since; calls.unreadOnly = options.unreadOnly;
      return messages;
    },
    getHeaders: async (id) => messages.find((m) => m.id === id).headers,
    listAttachments: async (id) => messages.find((m) => m.id === id).attachments,
    downloadAttachment: async (id, attachmentId) => {
      const attachment = messages.find((m) => m.id === id).attachments.find((a) => a.id === attachmentId);
      if (attachment.downloadError) throw new Error(attachment.downloadError);
      return attachment.content;
    },
    moveMessage: async (id, folder) => { calls.moved.push({ id, folder }); },
    sendMail: async (mail) => { calls.sent.push(mail); }
  };
}

// Fake database: remembers ingest log rows and answers the queries the ingest makes.
function fakeDb({ tableCount = 0, locked = true, tableBusy = false, logRows = [], classification = null } = {}) {
  const queries = [];
  const log = [...logRows];
  const query = async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('AS loaded_at')) return { rows: classification ? [classification] : [] };
    if (sql.includes('INSERT INTO dataset_ingest_lock') && String(params[0]).startsWith('classification')) return { rows: [] };
    if (sql.includes('INSERT INTO dataset_ingest_lock')) return { rows: locked ? [{ holder: params[1] }] : [] };
    if (sql.includes('pg_try_advisory_xact_lock')) return { rows: [{ locked: !tableBusy }] };
    if (sql.includes('INSERT INTO dataset_ingest_log')) {
      log.push({ internet_message_id: params[1], file_name: params[5], file_sha256: params[6], dataset_kind: params[7], status: params[8], detail: params[9], rows_loaded: params[10] });
      return { rows: [] };
    }
    if (sql.includes('SELECT DISTINCT internet_message_id')) {
      const done = log.filter((row) => params[1].includes(row.internet_message_id) && row.status !== 'error');
      return { rows: [...new Set(done.map((row) => row.internet_message_id))].map((id) => ({ internet_message_id: id })) };
    }
    if (sql.includes('FROM dataset_ingest_log WHERE file_sha256')) {
      const hit = log.find((row) => row.file_sha256 === params[0] && row.status === 'loaded');
      return { rows: hit ? [{ created_at: '2026-12-16T01:00:00Z' }] : [] };
    }
    if (sql.includes('FROM dataset_ingest_log WHERE internet_message_id')) {
      return { rows: [{ count: log.filter((row) => row.internet_message_id === params[0] && row.status === 'error').length }] };
    }
    if (sql.includes('SELECT COUNT(*)')) return { rows: [{ count: tableCount }] };
    return { rows: [] };
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  return { pool, queries, log, ran: (text) => queries.some((q) => q.sql.includes(text)) };
}

function build({ messages, db = fakeDb(), overrides = {}, startLibraryPipeline } = {}) {
  const mail = fakeMail(messages);
  const ingest = createDatasetMailIngest({
    pool: db.pool, tables: TABLES, cache: null, mail, config: config(overrides), startLibraryPipeline, logger: quiet, now: NOW
  });
  return { ingest, mail, db };
}

test('config: senders are lower-cased, the mailbox is never its own sender, notifications default to the mailbox', () => {
  const parsed = readIngestConfig({
    INGEST_ENABLED: 'TRUE',
    INGEST_MAILBOX: 'Ingest@Example.org',
    INGEST_ALLOWED_SENDERS: ' LMS@example.org , ingest@example.org ,'
  });
  assert.equal(parsed.enabled, true);
  assert.deepEqual(parsed.allowedSenders, ['lms@example.org']);
  assert.deepEqual(parsed.notifyTo, ['ingest@example.org']);
  assert.equal(parsed.pollMinutes, 5);
  assert.equal(parsed.requireSenderAuthentication, true);
  assert.equal(readIngestConfig({}).enabled, false);
});

test('sender authentication: internal, DMARC and composite passes are accepted, failures are not', () => {
  assert.equal(checkSenderAuthentication(INTERNAL).ok, true);
  assert.equal(checkSenderAuthentication([{ name: 'Authentication-Results', value: 'spf=pass; dkim=pass; dmarc=pass action=none' }]).ok, true);
  assert.equal(checkSenderAuthentication([{ name: 'Authentication-Results', value: 'spf=fail; dmarc=none; compauth=pass reason=109' }]).ok, true);

  const failed = checkSenderAuthentication([{ name: 'Authentication-Results', value: 'spf=fail; dkim=none; dmarc=fail action=oreject; compauth=fail' }]);
  assert.equal(failed.ok, false);
  assert.match(failed.reason, /dmarc=fail/);
  assert.equal(checkSenderAuthentication([]).ok, false);
  assert.equal(checkSenderAuthentication([{ name: 'X-MS-Exchange-Organization-AuthAs', value: 'Anonymous' }]).ok, false);
});

test('a valid file is loaded, logged, filed under Processed and reported', async () => {
  const { ingest, mail, db } = build({ messages: [message()] });
  const run = await ingest.pollOnce();

  assert.equal(run.error, null);
  assert.deepEqual(mail.calls.listedFor, ['lms@example.org']);
  assert.equal(db.ran('TRUNCATE TABLE isbndata'), true);
  assert.equal(db.ran('INSERT INTO isbndata'), true);

  const metadata = db.queries.find((q) => q.sql.includes('dataset_sync_metadata') && q.sql.includes('ON CONFLICT'));
  assert.equal(metadata.params[1], 'email:lms@example.org');

  assert.equal(db.log.length, 1);
  assert.equal(db.log[0].status, 'loaded');
  assert.equal(db.log[0].dataset_kind, 'isbn');
  assert.equal(db.log[0].rows_loaded, 2);
  assert.match(db.log[0].file_sha256, /^[0-9a-f]{64}$/);

  assert.deepEqual(mail.calls.moved, [{ id: 'm1', folder: 'Ingest Processed' }]);
  assert.equal(mail.calls.sent.length, 1);
  assert.deepEqual(mail.calls.sent[0].to, ['ingest@example.org']);
  assert.match(mail.calls.sent[0].subject, /^\[Dataset ingest\] Loaded: Weekly ISBN report/);
  assert.match(mail.calls.sent[0].text, /LOADED\s+weekly_isbn\.csv: 2 rows replaced isbn/);
});

test('dry run reports what would happen and changes nothing', async () => {
  const { ingest, mail, db } = build({ messages: [message()] });
  const run = await ingest.pollOnce({ dryRun: true });

  assert.equal(run.dryRun, true);
  assert.equal(run.messages[0].results[0].status, 'dry-run');
  assert.equal(run.messages[0].results[0].kind, 'isbn');
  assert.equal(run.messages[0].results[0].rowsLoaded, 2);
  assert.equal(run.messages[0].results[0].wouldLoad, true);
  assert.match(run.messages[0].results[0].detail, /^Would load: passes the checks against isbndata/);
  assert.equal(db.queries.every((q) => /^\s*SELECT/i.test(q.sql)), true);
  assert.deepEqual(mail.calls.moved, []);
  assert.deepEqual(mail.calls.sent, []);
});

test('the same file is not loaded twice', async () => {
  const db = fakeDb();
  const first = build({ messages: [message()], db });
  await first.ingest.pollOnce();

  const second = build({ messages: [message({ id: 'm2', internetMessageId: '<m2@example.org>' })], db });
  const before = db.queries.length;
  const run = await second.ingest.pollOnce();

  assert.equal(run.messages[0].results[0].status, 'duplicate');
  assert.equal(db.queries.slice(before).some((q) => q.sql.includes('TRUNCATE')), false);
  assert.deepEqual(second.mail.calls.moved, [{ id: 'm2', folder: 'Ingest Processed' }]);
  assert.match(second.mail.calls.sent[0].text, /SKIPPED\s+weekly_isbn\.csv: identical to a file already loaded on 2026-12-16/);
});

test('a file that fails the row-count check is rejected, filed under Failed and reported', async () => {
  const { ingest, mail, db } = build({ messages: [message()], db: fakeDb({ tableCount: 1000 }) });
  await ingest.pollOnce();

  assert.equal(db.ran('TRUNCATE'), false);
  assert.equal(db.log[0].status, 'rejected');
  assert.match(db.log[0].detail, /2 rows but isbndata currently holds 1000/);
  assert.deepEqual(mail.calls.moved, [{ id: 'm1', folder: 'Ingest Failed' }]);
  assert.match(mail.calls.sent[0].subject, /Not loaded/);
});

test('an unrecognised file and a message with no data file are rejected', async () => {
  const unknown = message({ attachments: [{ id: 'a1', name: 'report.csv', isInline: false, content: Buffer.from('Name,Email\nx,y\n') }] });
  const noFile = message({
    id: 'm2', internetMessageId: '<m2@example.org>',
    attachments: [{ id: 'a1', name: 'logo.png', isInline: true, content: Buffer.from('x') }, { id: 'a2', name: 'notes.pdf', isInline: false, content: Buffer.from('x') }]
  });
  const { ingest, mail, db } = build({ messages: [unknown, noFile] });
  await ingest.pollOnce();

  assert.match(db.log[0].detail, /do not match any known dataset/);
  assert.match(db.log[1].detail, /No csv, xlsx, xls attachment found/);
  assert.deepEqual(mail.calls.moved.map((move) => move.folder), ['Ingest Failed', 'Ingest Failed']);
});

test('a message whose sender cannot be verified is rejected without reading its attachments', async () => {
  const spoofed = message({ headers: [{ name: 'Authentication-Results', value: 'spf=fail; dmarc=fail; compauth=fail' }] });
  const { ingest, mail, db } = build({ messages: [spoofed] });
  let downloaded = false;
  mail.downloadAttachment = async () => { downloaded = true; return ISBN_CSV; };
  await ingest.pollOnce();

  assert.equal(downloaded, false);
  assert.equal(db.ran('TRUNCATE'), false);
  assert.match(db.log[0].detail, /Sender could not be verified/);
  assert.deepEqual(mail.calls.moved, [{ id: 'm1', folder: 'Ingest Failed' }]);
});

test('one message with a good and a bad file loads the good one and is filed under Failed', async () => {
  const mixed = message({ attachments: [
    { id: 'a1', name: 'weekly_isbn.csv', isInline: false, content: ISBN_CSV },
    { id: 'a2', name: 'other.csv', isInline: false, content: Buffer.from('Name,Email\nx,y\n') }
  ] });
  const { ingest, mail, db } = build({ messages: [mixed] });
  await ingest.pollOnce();

  assert.deepEqual(db.log.map((row) => row.status), ['loaded', 'rejected']);
  assert.deepEqual(mail.calls.moved, [{ id: 'm1', folder: 'Ingest Failed' }]);
  assert.match(mail.calls.sent[0].subject, /Partly loaded/);
});

test('a transient failure leaves the message for a retry, then gives up on the third attempt', async () => {
  const flaky = message({ attachments: [{ id: 'a1', name: 'weekly_isbn.csv', isInline: false, downloadError: 'mail service unavailable' }] });
  const db = fakeDb();

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const { ingest, mail } = build({ messages: [flaky], db });
    const run = await ingest.pollOnce();
    assert.equal(run.messages[0].willRetry, true);
    assert.deepEqual(mail.calls.moved, []);
    assert.deepEqual(mail.calls.sent, []);
  }

  const { ingest, mail } = build({ messages: [flaky], db });
  await ingest.pollOnce();
  assert.equal(db.log.filter((row) => row.status === 'error').length, 3);
  assert.deepEqual(mail.calls.moved, [{ id: 'm1', folder: 'Ingest Failed' }]);
  assert.match(mail.calls.sent[0].text, /gave up after 3 attempts/);
});

test('classification starts once, after every file in the check has loaded', async () => {
  const headers = ['Item_Library_Code', 'Item_Barcode', 'Item_Call_Number', 'Item_Collection', 'Item_Type', 'Item_Status',
    'Item_Category1', 'Item_Category2', 'Item_Category3', 'Item_Category4', 'Item_Category5',
    'Item_Created_Date', 'Item_Last_Activity_Date', 'Item_Legacy_Total_Charges'];
  const csv = Buffer.from(`${headers.join(',')}\nCEN,30001,F SMI,AF,BOOK,Available,A,B,C,D,E,24/06/2024,01/11/2026,12\n`);
  let started = 0;
  let isbnLoadedBeforeStart = null;
  const library = message({ id: 'lib', internetMessageId: '<lib@example.org>', subject: 'Daily items',
    receivedDateTime: '2026-12-23T01:30:00Z', attachments: [{ id: 'a1', name: 'bookdata.csv', isInline: false, content: csv }] });
  const { ingest, mail, db } = build({
    messages: [library, message()],
    startLibraryPipeline: async () => { started += 1; isbnLoadedBeforeStart = db.ran('INSERT INTO isbndata'); return 'lib-update-1'; }
  });
  const run = await ingest.pollOnce();

  assert.deepEqual(run.messages.map((m) => m.results[0].kind), ['library', 'isbn']);
  assert.equal(started, 1);
  assert.equal(isbnLoadedBeforeStart, true);
  assert.deepEqual(run.pipeline, { started: true, jobId: 'lib-update-1' });
  assert.equal(db.log[0].dataset_kind, 'library');
  assert.match(mail.calls.sent[0].text, /1 rows replaced library\. Classification starts once the other files/);

  const none = build({ messages: [message()], startLibraryPipeline: async () => { started += 1; return 'x'; } });
  assert.equal((await none.ingest.pollOnce()).pipeline, null);
  assert.equal(started, 1);

  const failing = build({ messages: [library], startLibraryPipeline: async () => { throw new Error('pipeline busy'); } });
  const failed = await failing.ingest.pollOnce();
  assert.deepEqual(failed.pipeline, { started: false, error: 'pipeline busy' });
  assert.equal(failing.mail.calls.sent.length, 2);
  assert.match(failing.mail.calls.sent[1].subject, /Classification did not start/);

  const dry = build({ messages: [library], startLibraryPipeline: async () => { started += 1; return 'x'; } });
  assert.equal((await dry.ingest.pollOnce({ dryRun: true })).pipeline, null);
  assert.equal(started, 1);
});

test('polling is skipped when another instance holds the lock or settings are missing', async () => {
  const locked = build({ messages: [message()], db: fakeDb({ locked: false }) });
  const run = await locked.ingest.pollOnce();
  assert.equal(run.skipped, 'another instance is polling');
  assert.deepEqual(locked.mail.calls.listedFor, []);

  const unconfigured = build({ messages: [message()], overrides: { allowedSenders: [] } });
  const skipped = await unconfigured.ingest.pollOnce();
  assert.match(skipped.skipped, /INGEST_ALLOWED_SENDERS is not set/);
  assert.equal(unconfigured.ingest.start(), false);
});

test('dry run says when a real load would be rejected or skipped, still changing nothing', async () => {
  const tooFew = build({ messages: [message()], db: fakeDb({ tableCount: 1000 }) });
  const rejected = (await tooFew.ingest.pollOnce({ dryRun: true })).messages[0].results[0];
  assert.equal(rejected.status, 'dry-run');
  assert.equal(rejected.wouldLoad, false);
  assert.equal(rejected.currentRows, 1000);
  assert.match(rejected.detail, /^Would be rejected: The file has 2 rows but isbndata currently holds 1000/);
  assert.equal(tooFew.db.queries.every((q) => /^\s*SELECT/i.test(q.sql)), true);
  assert.deepEqual(tooFew.mail.calls.moved, []);

  const first = build({ messages: [message()] });
  await first.ingest.pollOnce();
  const again = createDatasetMailIngest({
    pool: first.db.pool, tables: TABLES, cache: null, config: config(), logger: quiet, now: NOW,
    mail: fakeMail([message({ id: 'm2', internetMessageId: '<m2@example.org>' })])
  });
  const skipped = (await again.pollOnce({ dryRun: true })).messages[0].results[0];
  assert.equal(skipped.wouldLoad, false);
  assert.match(skipped.detail, /^Would be skipped: identical to a file already loaded on 2026-12-16/);
});

test('dry run still reports the file when the database cannot be asked', async () => {
  const mail = fakeMail([message()]);
  const noDb = createDatasetMailIngest({ pool: null, tables: TABLES, cache: null, mail, config: config(), logger: quiet, now: NOW });
  const withoutDb = (await noDb.pollOnce({ dryRun: true })).messages[0].results[0];
  assert.equal(withoutDb.status, 'dry-run');
  assert.equal(withoutDb.wouldLoad, null);

  const broken = { query: async () => { throw new Error('connection refused'); }, connect: async () => { throw new Error('connection refused'); } };
  const down = createDatasetMailIngest({ pool: broken, tables: TABLES, cache: null, mail, config: config(), logger: quiet, now: NOW });
  const result = (await down.pollOnce({ dryRun: true })).messages[0].results[0];
  assert.equal(result.wouldLoad, null);
  assert.match(result.detail, /could not be run: connection refused/);
});

test('emails older than the age limit are left alone', async () => {
  const old = message({ id: 'old', internetMessageId: '<old@example.org>', receivedDateTime: '2025-10-01T21:31:07Z' });
  const { ingest, mail, db } = build({ messages: [old] });
  const run = await ingest.pollOnce();

  assert.equal(mail.calls.since, '2026-12-20T02:00:00.000Z');
  assert.equal(run.ignoringOlderThan, '2026-12-20T02:00:00.000Z');
  assert.deepEqual(run.messages, []);
  assert.equal(db.ran('TRUNCATE'), false);
  assert.deepEqual(mail.calls.moved, []);
  assert.deepEqual(mail.calls.sent, []);

  const unlimited = build({ messages: [old], overrides: { maxAgeDays: 0 } });
  const all = await unlimited.ingest.pollOnce();
  assert.equal(unlimited.mail.calls.since, undefined);
  assert.equal(unlimited.mail.calls.unreadOnly, true);
  assert.equal(mail.calls.unreadOnly, undefined);
  assert.equal(all.messages[0].results[0].status, 'loaded');
  assert.equal(readIngestConfig({ INGEST_MAX_AGE_DAYS: '7' }).maxAgeDays, 7);
  assert.equal(readIngestConfig({ INGEST_MAX_AGE_DAYS: 'x' }).maxAgeDays, 3);
});

test('when several files for one table are waiting, only the newest is loaded', async () => {
  const csv = (isbn) => Buffer.from(`Bib_Marc_ISBN,Item_Barcode,Catalog_Flex_Id\n${isbn},30001,a1\n`);
  const older = message({ id: 'older', internetMessageId: '<older@example.org>', receivedDateTime: '2026-12-22T01:00:00Z',
    attachments: [{ id: 'a1', name: 'weekly_isbn.csv', isInline: false, content: csv('9780000000001') }] });
  const newer = message({ id: 'newer', internetMessageId: '<newer@example.org>', receivedDateTime: '2026-12-23T01:00:00Z',
    attachments: [{ id: 'a1', name: 'weekly_isbn.csv', isInline: false, content: csv('9780000000002') }] });
  const { ingest, mail, db } = build({ messages: [older, newer] });
  const run = await ingest.pollOnce();

  assert.deepEqual(run.messages.map((m) => [m.subject && m.receivedAt, m.results[0].status]), [
    ['2026-12-23T01:00:00Z', 'loaded'],
    ['2026-12-22T01:00:00Z', 'superseded']
  ]);
  assert.equal(db.queries.filter((q) => q.sql.includes('TRUNCATE')).length, 1);
  assert.match(run.messages[1].results[0].detail, /a newer isbn file, received 2026-12-23T01:00:00Z, was used instead/);
  assert.deepEqual(mail.calls.moved.map((m) => m.folder), ['Ingest Processed', 'Ingest Processed']);
});

test('an older file is still loaded when the newer one is rejected', async () => {
  const good = message({ id: 'good', internetMessageId: '<good@example.org>', receivedDateTime: '2026-12-22T01:00:00Z' });
  const bad = message({ id: 'bad', internetMessageId: '<bad@example.org>', receivedDateTime: '2026-12-23T01:00:00Z',
    attachments: [{ id: 'a1', name: 'weekly_isbn.csv', isInline: false, content: Buffer.from('Bib_Marc_ISBN,Item_Barcode,Catalog_Flex_Id\n,,\n') }] });
  const { ingest } = build({ messages: [good, bad] });
  const run = await ingest.pollOnce();
  assert.deepEqual(run.messages.map((m) => m.results[0].status), ['rejected', 'loaded']);
});

test('a rejection names the columns or attachments that were found', async () => {
  const odd = message({ attachments: [{ id: 'a1', name: 'report.csv', isInline: false, content: Buffer.from('Title,ISBN13,Copies\nA,1,2\n') }] });
  const columns = (await build({ messages: [odd] }).ingest.pollOnce()).messages[0].results[0];
  assert.match(columns.detail, /Columns found: Title, ISBN13, Copies\./);

  const zipped = message({ attachments: [{ id: 'a1', name: 'report.zip', isInline: false, content: Buffer.from('x') }] });
  const none = (await build({ messages: [zipped] }).ingest.pollOnce()).messages[0].results[0];
  assert.match(none.detail, /No csv, xlsx, xls attachment found\. Attachments: report\.zip\./);
});

test('an email already handled is not processed again if it is still in the inbox', async () => {
  const db = fakeDb({ logRows: [{ internet_message_id: '<m1@example.org>', file_sha256: 'x', status: 'rejected' }] });
  const { ingest, mail } = build({ messages: [message()], db });
  const run = await ingest.pollOnce();
  assert.equal(run.alreadyHandled, 1);
  assert.deepEqual(run.messages, []);
  assert.equal(db.ran('TRUNCATE'), false);
  assert.deepEqual(mail.calls.sent, []);

  const retried = fakeDb({ logRows: [{ internet_message_id: '<m1@example.org>', status: 'error' }] });
  const again = build({ messages: [message()], db: retried });
  const second = await again.ingest.pollOnce();
  assert.equal(second.alreadyHandled, 0);
  assert.equal(second.messages[0].results[0].status, 'loaded');
});

test('the polling lease is taken before the mailbox is read and given back afterwards', async () => {
  const { ingest, db } = build({ messages: [message()] });
  await ingest.pollOnce();
  const taken = db.queries.findIndex((q) => q.sql.includes('INSERT INTO dataset_ingest_lock'));
  const released = db.queries.findIndex((q) => q.sql.includes('DELETE FROM dataset_ingest_lock'));
  assert.ok(taken >= 0 && released > taken);
  assert.equal(db.queries[taken].params[0], 'ingest:ingest@example.org');
  assert.equal(db.queries[released].params[1], db.queries[taken].params[1]);
  assert.equal(db.ran('pg_try_advisory_lock('), false);
});

test('a table being loaded by someone else defers the email without counting an attempt', async () => {
  const db = fakeDb({ tableBusy: true });
  const { ingest, mail } = build({ messages: [message()], db });
  const run = await ingest.pollOnce();
  assert.equal(run.messages[0].results[0].status, 'deferred');
  assert.equal(run.messages[0].willRetry, true);
  assert.equal(db.ran('TRUNCATE'), false);
  assert.deepEqual(db.log, []);
  assert.deepEqual(mail.calls.moved, []);
  assert.deepEqual(mail.calls.sent, []);
});

test('a classification cut short is restarted at the next check, a limited number of times', async () => {
  const pending = { loaded_at: '2026-12-23T21:06:08.763Z', classified_at: '2026-12-23T10:00:00Z', beat_live: null, restarts: null };
  const make = (classification, running = false) => {
    const db = fakeDb({ classification });
    const mail = fakeMail([]);
    let started = 0;
    const ingest = createDatasetMailIngest({
      pool: db.pool, tables: TABLES, cache: null, mail, config: config(), logger: quiet, now: NOW,
      startLibraryPipeline: async () => { started += 1; return 'lib-update-2'; },
      pipelineIsRunning: () => running
    });
    return { ingest, db, mail, started: () => started };
  };

  const interrupted = make(pending);
  const run = await interrupted.ingest.pollOnce();
  assert.deepEqual(run.pipeline, { started: true, jobId: 'lib-update-2', restarted: true });
  assert.equal(interrupted.started(), 1);
  const counter = interrupted.db.queries.find((q) => q.params && q.params[0] === 'classification-restarts:ingest@example.org');
  assert.equal(counter.params[1], '2026-12-23T21:06:08.763Z|1');
  assert.equal(interrupted.db.queries.some((q) => q.params && q.params[0] === 'classification:ingest@example.org'), true);
  assert.deepEqual(interrupted.mail.calls.sent, []);

  const cases = {
    'already classified': { ...pending, classified_at: '2026-12-23T21:30:00Z' },
    'another instance is running it': { ...pending, beat_live: true },
    'restarted three times already': { ...pending, restarts: '2026-12-23T21:06:08.763Z|3' },
    'no emailed library load': { ...pending, loaded_at: null }
  };
  for (const [name, state] of Object.entries(cases)) {
    const quietCase = make(state);
    assert.equal((await quietCase.ingest.pollOnce()).pipeline, null, name);
    assert.equal(quietCase.started(), 0, name);
  }

  const runningHere = make(pending, true);
  assert.equal((await runningHere.ingest.pollOnce()).pipeline, null);
  assert.equal(runningHere.started(), 0);

  const olderCount = make({ ...pending, restarts: '2026-12-20T00:00:00.000Z|3' });
  assert.equal((await olderCount.ingest.pollOnce()).pipeline.restarted, true);

  const neverClassified = make({ ...pending, classified_at: null });
  assert.equal((await neverClassified.ingest.pollOnce()).pipeline.restarted, true);

  const dry = make(pending);
  assert.equal((await dry.ingest.pollOnce({ dryRun: true })).pipeline, null);
  assert.equal(dry.started(), 0);
});
