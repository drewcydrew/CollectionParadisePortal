'use strict';

// Updates the LMS dataset tables from csv/xlsx files emailed to this
// deployment's ingest mailbox.
//
// Each poll: read recent mail from the allowed senders, work out which table
// each attachment belongs to, load it, file the message under a Processed or
// Failed folder, record the outcome in dataset_ingest_log and send a result
// notification.

const crypto = require('crypto');
const path = require('path');
const { inspectDatasetFile, SUPPORTED_EXTENSIONS } = require('./dataset-file-parser');
const { loadDataset, checkDataset, defaultDatasetMode, DatasetRejectedError } = require('./dataset-uploads');

const INGEST_LOG_TABLE = 'dataset_ingest_log';
const INGEST_LOCK_TABLE = 'dataset_ingest_lock';
// A poller holds its lease this long without renewing before another may take over.
const LEASE_SECONDS = 600;
const LEASE_RENEW_MS = 60 * 1000;
// While classification runs, its instance says so this often; a silence longer
// than the lifetime means the run died (a deploy or restart) and may be restarted.
const CLASSIFICATION_BEAT_MS = 30 * 1000;
const CLASSIFICATION_BEAT_SECONDS = 150;
const MAX_CLASSIFICATION_RESTARTS = 3;

function parseList(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function readIngestConfig(env = process.env) {
  const mailbox = String(env.INGEST_MAILBOX || '').trim().toLowerCase();
  const pollMinutes = Number(env.INGEST_POLL_MINUTES);
  const maxAgeDays = env.INGEST_MAX_AGE_DAYS === undefined || String(env.INGEST_MAX_AGE_DAYS).trim() === ''
    ? NaN
    : Number(env.INGEST_MAX_AGE_DAYS);

  return {
    enabled: String(env.INGEST_ENABLED || '').trim().toLowerCase() === 'true',
    mailbox,
    // The mailbox's own address is never an accepted sender: it sends the
    // result notifications, and must not process them as incoming files.
    allowedSenders: parseList(env.INGEST_ALLOWED_SENDERS).filter((sender) => sender !== mailbox),
    notifyTo: parseList(env.INGEST_NOTIFY_TO).length > 0 ? parseList(env.INGEST_NOTIFY_TO) : (mailbox ? [mailbox] : []),
    pollMinutes: Number.isFinite(pollMinutes) && pollMinutes >= 1 ? pollMinutes : 5,
    // Emails received longer ago than this are left alone (0 turns the limit off).
    maxAgeDays: Number.isFinite(maxAgeDays) && maxAgeDays >= 0 ? maxAgeDays : 3,
    requireSenderAuthentication: String(env.INGEST_REQUIRE_SENDER_AUTH || 'true').trim().toLowerCase() !== 'false',
    dryRun: String(env.INGEST_DRY_RUN || '').trim().toLowerCase() === 'true',
    allowNewLibraries: String(env.INGEST_ALLOW_NEW_LIBRARIES || '').trim().toLowerCase() === 'true',
    processedFolder: env.INGEST_PROCESSED_FOLDER || 'Ingest Processed',
    failedFolder: env.INGEST_FAILED_FOLDER || 'Ingest Failed',
    maxAttempts: 3
  };
}

function configProblems(config) {
  const problems = [];
  if (!config.mailbox) problems.push('INGEST_MAILBOX is not set');
  if (config.allowedSenders.length === 0) problems.push('INGEST_ALLOWED_SENDERS is not set');
  return problems;
}

// A From address can be forged, so the receiving mail server's own verdict is
// required: either the message came from inside this Microsoft 365
// organisation, or it passed DMARC / Microsoft's composite authentication.
function checkSenderAuthentication(headers) {
  const values = (name) => (headers || [])
    .filter((header) => String(header.name || '').toLowerCase() === name)
    .map((header) => String(header.value || ''));

  if (values('x-ms-exchange-organization-authas').some((value) => value.trim().toLowerCase() === 'internal')) {
    return { ok: true, reason: 'sent from inside the organisation' };
  }

  const results = values('authentication-results').join(' ; ').toLowerCase();
  if (/\bdmarc=pass\b/.test(results)) return { ok: true, reason: 'DMARC passed' };
  if (/\bcompauth=pass\b/.test(results)) return { ok: true, reason: 'composite authentication passed' };

  if (!results) {
    return { ok: false, reason: 'the message carries no authentication result' };
  }
  const verdict = (results.match(/\b(dmarc|compauth|spf|dkim)=\w+/g) || []).join(', ');
  return { ok: false, reason: `sender authentication did not pass (${verdict || 'no verdict'})` };
}

function isDatasetAttachment(attachment) {
  if (attachment.isInline) return false;
  const extension = path.extname(String(attachment.name || '')).replace(/^\./, '').toLowerCase();
  return SUPPORTED_EXTENSIONS.includes(extension);
}

function formatCount(value) {
  return Number(value || 0).toLocaleString('en-AU');
}

function describeResult(result) {
  const name = result.fileName || '(message)';
  if (result.status === 'loaded') {
    const verb = result.mode === 'append' ? 'added to' : 'replaced';
    let line = `LOADED    ${name}: ${formatCount(result.rowsLoaded)} rows ${verb} ${result.kind}`;
    if (result.skippedRows) line += `, ${formatCount(result.skippedRows)} rows skipped`;
    if (result.dateRange) line += ` (${result.dateRange.from} to ${result.dateRange.to})`;
    if (result.detail) line += `. ${result.detail}`;
    return line;
  }
  if (result.status === 'dry-run') {
    return `DRY RUN   ${name}: ${result.kind}, ${formatCount(result.rowsLoaded)} rows. ${result.detail || ''}`.trim();
  }
  if (result.status === 'duplicate' || result.status === 'superseded') return `SKIPPED   ${name}: ${result.detail}`;
  if (result.status === 'rejected') return `REJECTED  ${name}: ${result.detail}`;
  return `ERROR     ${name}: ${result.detail}`;
}

function buildNotification(message, results, filedUnder) {
  const failed = results.filter((result) => result.status === 'rejected' || result.status === 'error');
  const loaded = results.filter((result) => result.status === 'loaded');
  let headline;
  if (failed.length > 0) headline = loaded.length > 0 ? 'Partly loaded' : 'Not loaded';
  else if (loaded.length > 0) headline = 'Loaded';
  else headline = 'Nothing to load';

  const text = [
    `Dataset ingest result: ${headline}`,
    '',
    `Email:    ${message.subject || '(no subject)'}`,
    `From:     ${message.sender}`,
    `Received: ${message.receivedAt || 'unknown'}`,
    '',
    ...results.map(describeResult),
    '',
    filedUnder ? `The email has been moved to the "${filedUnder}" folder.` : 'The email has been left in the inbox and will be tried again.'
  ].join('\n');

  return { subject: `[Dataset ingest] ${headline}: ${message.subject || '(no subject)'}`, text };
}

/**
 * options.pool, options.tables, options.cache  as passed to the routes
 * options.mail                                 client from lib/graph-mail.js
 * options.config                               from readIngestConfig()
 * options.startLibraryPipeline                 async () => jobId; runs classification after a library load
 * options.pipelineIsRunning                    () => boolean; whether this instance is running classification now.
 *                                              Needed for restarting a classification that was cut short.
 */
function createDatasetMailIngest(options) {
  const { pool, tables, cache, mail, config } = options;
  const startLibraryPipeline = options.startLibraryPipeline || null;
  const pipelineIsRunning = options.pipelineIsRunning || null;
  const log = options.logger || console;
  const now = options.now || (() => new Date());

  let running = false;
  let pipelinePending = false;
  let timer = null;
  let beatTimer = null;
  let lastRun = null;
  const holder = crypto.randomUUID();
  const leaseKey = `ingest:${config.mailbox}`;
  const beatKey = `classification:${config.mailbox}`;
  const restartsKey = `classification-restarts:${config.mailbox}`;

  // One poller per mailbox across every instance of this deployment. A lease
  // row, not a session lock: session locks are unreliable through a connection
  // pooler, where two clients can share one database session.
  async function acquireLease() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ${INGEST_LOCK_TABLE} (
        lock_key TEXT PRIMARY KEY,
        holder TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL
      )
    `);
    const taken = await pool.query(
      `INSERT INTO ${INGEST_LOCK_TABLE} (lock_key, holder, expires_at)
       VALUES ($1, $2, now() + make_interval(secs => $3))
       ON CONFLICT (lock_key) DO UPDATE
         SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at
         WHERE ${INGEST_LOCK_TABLE}.expires_at < now() OR ${INGEST_LOCK_TABLE}.holder = EXCLUDED.holder
       RETURNING holder`,
      [leaseKey, holder, LEASE_SECONDS]
    );
    return taken.rows.length > 0;
  }

  async function renewLease() {
    await pool.query(
      `UPDATE ${INGEST_LOCK_TABLE} SET expires_at = now() + make_interval(secs => $3) WHERE lock_key = $1 AND holder = $2`,
      [leaseKey, holder, LEASE_SECONDS]
    );
  }

  async function releaseLease() {
    await pool.query(`DELETE FROM ${INGEST_LOCK_TABLE} WHERE lock_key = $1 AND holder = $2`, [leaseKey, holder]);
  }

  async function ensureLogTable(db) {
    await db.query(`
      CREATE TABLE IF NOT EXISTS ${INGEST_LOG_TABLE} (
        id BIGSERIAL PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        mailbox TEXT,
        internet_message_id TEXT,
        subject TEXT,
        sender TEXT,
        received_at TIMESTAMPTZ,
        file_name TEXT,
        file_sha256 TEXT,
        dataset_kind TEXT,
        status TEXT NOT NULL,
        detail TEXT,
        rows_loaded INTEGER
      )
    `);
    await db.query(`CREATE INDEX IF NOT EXISTS ${INGEST_LOG_TABLE}_sha_idx ON ${INGEST_LOG_TABLE} (file_sha256)`);
    await db.query(`CREATE INDEX IF NOT EXISTS ${INGEST_LOG_TABLE}_message_idx ON ${INGEST_LOG_TABLE} (internet_message_id)`);
  }

  async function writeLog(message, result) {
    await pool.query(
      `INSERT INTO ${INGEST_LOG_TABLE}
         (mailbox, internet_message_id, subject, sender, received_at, file_name, file_sha256, dataset_kind, status, detail, rows_loaded)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        config.mailbox, message.internetMessageId, message.subject, message.sender, message.receivedAt,
        result.fileName || null, result.sha256 || null, result.kind || null, result.status,
        result.detail || null, result.rowsLoaded === undefined ? null : result.rowsLoaded
      ]
    );
  }

  async function findEarlierLoad(sha256) {
    const found = await pool.query(
      `SELECT created_at FROM ${INGEST_LOG_TABLE} WHERE file_sha256 = $1 AND status = 'loaded' ORDER BY created_at DESC LIMIT 1`,
      [sha256]
    );
    return found.rows[0] ? found.rows[0].created_at : null;
  }

  // Starts classification once, after the last file of a check, when a library
  // file was loaded in it. A failure to start is logged and emailed, because the
  // library notification has already gone out.
  async function startPendingPipeline() {
    if (!pipelinePending) return null;
    pipelinePending = false;
    try {
      const jobId = await startLibraryPipeline();
      log.log(`[dataset-ingest] classification started (job ${jobId})`);
      await recordClassificationBeat().catch(() => {});
      return { started: true, jobId };
    } catch (error) {
      log.error('[dataset-ingest] classification could not be started:', error.message);
      await mail.sendMail({
        to: config.notifyTo,
        subject: '[Dataset ingest] Classification did not start',
        text: 'A library file was loaded, but the classification pipeline could not be started:\n\n'
          + `${error.message}\n\n`
          + 'The library rows are in place. Subject categories, geography, DEI and quantities stay empty until\n'
          + 'classification is run from the application.\n'
      }).catch((mailError) => log.error('[dataset-ingest] could not send the classification warning:', mailError.message));
      return { started: false, error: error.message };
    }
  }

  // "Classification is running here": seen by every instance of the deployment.
  async function recordClassificationBeat() {
    await pool.query(
      `INSERT INTO ${INGEST_LOCK_TABLE} (lock_key, holder, expires_at)
       VALUES ($1, $2, now() + make_interval(secs => $3))
       ON CONFLICT (lock_key) DO UPDATE SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at`,
      [beatKey, holder, CLASSIFICATION_BEAT_SECONDS]
    );
  }

  // Classification runs in memory for 20 minutes or more, so a deploy or restart
  // can cut it short and leave the library half classified. If the last emailed
  // library load is newer than the last finished classification, and no instance
  // reports one running, start it again: at most MAX_CLASSIFICATION_RESTARTS
  // times for one load, so a classification that keeps failing is not retried forever.
  async function resumeInterruptedClassification() {
    if (!startLibraryPipeline || !pipelineIsRunning || !pool) return null;
    if (pipelineIsRunning()) return null;

    let state;
    try {
      const found = await pool.query(
        `SELECT
           (SELECT max(created_at) FROM ${INGEST_LOG_TABLE}
             WHERE mailbox = $1 AND dataset_kind = 'library' AND status = 'loaded') AS loaded_at,
           (SELECT last_updated FROM dataset_sync_metadata WHERE dataset_key = 'library_book_data') AS classified_at,
           (SELECT expires_at > now() FROM ${INGEST_LOCK_TABLE} WHERE lock_key = $2) AS beat_live,
           (SELECT holder FROM ${INGEST_LOCK_TABLE} WHERE lock_key = $3) AS restarts`,
        [config.mailbox, beatKey, restartsKey]
      );
      state = found.rows[0];
    } catch (error) {
      log.error('[dataset-ingest] could not check for an interrupted classification:', error.message);
      return null;
    }

    if (!state || !state.loaded_at || state.beat_live) return null;
    const loadedAt = new Date(state.loaded_at);
    if (state.classified_at && new Date(state.classified_at) >= loadedAt) return null;

    const loadId = loadedAt.toISOString();
    const [countedFor, counted] = String(state.restarts || '').split('|');
    const restarts = countedFor === loadId ? Number(counted) || 0 : 0;
    if (restarts >= MAX_CLASSIFICATION_RESTARTS) return null;

    await pool.query(
      `INSERT INTO ${INGEST_LOCK_TABLE} (lock_key, holder, expires_at) VALUES ($1, $2, now())
       ON CONFLICT (lock_key) DO UPDATE SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at`,
      [restartsKey, `${loadId}|${restarts + 1}`]
    ).catch((error) => log.error('[dataset-ingest] could not record the classification restart:', error.message));

    try {
      const jobId = await startLibraryPipeline();
      await recordClassificationBeat().catch(() => {});
      log.log(`[dataset-ingest] classification restarted (job ${jobId}): the run after the library load of ${loadId} did not finish`
        + ` (restart ${restarts + 1} of ${MAX_CLASSIFICATION_RESTARTS})`);
      return { started: true, jobId, restarted: true };
    } catch (error) {
      log.error('[dataset-ingest] classification could not be restarted:', error.message);
      return { started: false, restarted: true, error: error.message };
    }
  }

  // Emails this mailbox has already finished with (loaded, skipped or rejected).
  // They normally leave the inbox; this covers one that could not be moved.
  async function findHandledMessages(internetMessageIds) {
    if (!pool || internetMessageIds.length === 0) return new Set();
    try {
      const found = await pool.query(
        `SELECT DISTINCT internet_message_id FROM ${INGEST_LOG_TABLE}
          WHERE mailbox = $1 AND internet_message_id = ANY($2::text[]) AND status <> 'error'`,
        [config.mailbox, internetMessageIds]
      );
      return new Set(found.rows.map((row) => row.internet_message_id));
    } catch (error) {
      if (error.code === '42P01') return new Set(); // no ingest log yet
      throw error;
    }
  }

  async function countEarlierErrors(internetMessageId) {
    const found = await pool.query(
      `SELECT COUNT(*)::int AS count FROM ${INGEST_LOG_TABLE} WHERE internet_message_id = $1 AND status = 'error'`,
      [internetMessageId]
    );
    return Number(found.rows[0]?.count) || 0;
  }

  // What a real load would decide, found with read-only queries. Never throws:
  // a dry run still reports the file when the database cannot be asked.
  async function dryRunChecks(report, sha256) {
    if (!pool) {
      return { wouldLoad: null, detail: 'Database checks were not run (no database connection).' };
    }
    try {
      let earlier = null;
      try {
        earlier = await findEarlierLoad(sha256);
      } catch (error) {
        if (error.code !== '42P01') throw error; // no ingest log yet: nothing loaded before
      }
      if (earlier) {
        return {
          wouldLoad: false,
          detail: `Would be skipped: identical to a file already loaded on ${new Date(earlier).toISOString().slice(0, 10)}.`
        };
      }

      const check = await checkDataset(pool, report.kind, report.records, {
        tables,
        allowNewLibraries: config.allowNewLibraries === true
      });
      const notes = check.notes.length > 0 ? ` ${check.notes.join('; ')}.` : '';
      return {
        wouldLoad: check.wouldLoad,
        currentRows: check.previousCount,
        detail: check.wouldLoad
          ? `Would load: passes the checks against ${check.tableName} (${formatCount(check.previousCount)} rows now).${notes}`
          : `Would be rejected: ${check.rejection.message}${notes}`
      };
    } catch (error) {
      return { wouldLoad: null, detail: `Database checks could not be run: ${error.message}` };
    }
  }

  async function processAttachment(message, attachment, dryRun, settled) {
    const result = { fileName: attachment.name };
    const buffer = await mail.downloadAttachment(message.id, attachment.id);
    result.sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

    if (!dryRun) {
      const earlier = await findEarlierLoad(result.sha256);
      if (earlier) {
        result.status = 'duplicate';
        result.detail = `identical to a file already loaded on ${new Date(earlier).toISOString().slice(0, 10)}`;
        return result;
      }
    }

    const report = inspectDatasetFile(buffer, attachment.name);
    result.kind = report.kind;
    if (!report.ok) {
      result.status = 'rejected';
      result.detail = report.reason;
      return result;
    }

    result.skippedRows = report.skippedRows;
    result.dateRange = report.dateRange;
    result.mode = defaultDatasetMode(report.kind);

    // Messages are handled newest first. Once a newer file has replaced (or
    // would replace) a table, older files for it are out of date.
    if (result.mode === 'replace' && settled.has(report.kind)) {
      result.status = 'superseded';
      result.detail = `not loaded: a newer ${report.kind} file, received ${settled.get(report.kind)}, was used instead`;
      return result;
    }

    if (dryRun) {
      result.status = 'dry-run';
      result.rowsLoaded = report.validRows;
      Object.assign(result, await dryRunChecks(report, result.sha256));
      if (result.wouldLoad !== false) settled.set(report.kind, message.receivedAt);
      return result;
    }

    try {
      const loaded = await loadDataset(pool, report.kind, report.records, {
        tables,
        cache,
        uploadedBy: `email:${message.sender}`,
        allowNewLibraries: config.allowNewLibraries === true
      });
      result.status = 'loaded';
      result.rowsLoaded = loaded.inserted;
      if (report.kind === 'library') result.skippedRows = (result.skippedRows || 0) + (loaded.skipped || 0);
      settled.set(report.kind, message.receivedAt);
    } catch (error) {
      // Postgres classes 22 and 23: the data itself is invalid (bad value,
      // duplicate key). Retrying will not help, so reject the file.
      const badData = /^(22|23)/.test(String(error.code || ''));
      if (!(error instanceof DatasetRejectedError) && !badData) throw error;
      result.status = 'rejected';
      result.detail = badData
        ? `The database refused the data: ${error.message}${error.detail ? ` (${error.detail})` : ''}. Nothing was changed.`
        : error.message;
      return result;
    }

    // Classification reads the other tables too, so it waits until every file
    // in this check has loaded: see startPendingPipeline.
    if (report.kind === 'library' && startLibraryPipeline) {
      pipelinePending = true;
      result.detail = 'Classification starts once the other files in this check have loaded';
    }

    return result;
  }

  async function processMessage(raw, dryRun, settled) {
    const message = {
      id: raw.id,
      internetMessageId: raw.internetMessageId || raw.id,
      subject: raw.subject || '',
      sender: String(raw.from?.emailAddress?.address || '').toLowerCase(),
      receivedAt: raw.receivedDateTime || null
    };
    const outcome = { subject: message.subject, sender: message.sender, receivedAt: message.receivedAt, results: [], filedUnder: null };

    try {
      if (config.requireSenderAuthentication) {
        const authentication = checkSenderAuthentication(await mail.getHeaders(message.id));
        if (!authentication.ok) {
          outcome.results.push({ status: 'rejected', detail: `Sender could not be verified: ${authentication.reason}.` });
        }
      }

      if (outcome.results.length === 0) {
        const allAttachments = await mail.listAttachments(message.id);
        const attachments = allAttachments.filter(isDatasetAttachment);
        if (attachments.length === 0) {
          const names = allAttachments.map((attachment) => attachment.name).filter(Boolean).slice(0, 10).join(', ');
          outcome.results.push({
            status: 'rejected',
            detail: `No ${SUPPORTED_EXTENSIONS.join(', ')} attachment found. Attachments: ${names || 'none'}.`
          });
        }
        for (const attachment of attachments) {
          outcome.results.push(await processAttachment(message, attachment, dryRun, settled));
        }
      }
    } catch (error) {
      // Not the file's fault (mail service or database trouble): leave the
      // message unread so the next poll retries, up to maxAttempts.
      if (error.code === 'dataset-busy') {
        // Someone else is loading this table right now. Not an attempt: leave
        // the email exactly as it is for the next check.
        outcome.results.push({ status: 'deferred', detail: `${error.message} This email will be tried again at the next check.` });
        outcome.willRetry = true;
        return outcome;
      }
      log.error(`[dataset-ingest] error processing "${message.subject}":`, error.message);
      const errorResult = { status: 'error', detail: error.message };
      outcome.results.push(errorResult);
      if (dryRun) return outcome;

      const earlierErrors = await countEarlierErrors(message.internetMessageId).catch(() => 0);
      await writeLog(message, errorResult).catch((logError) => log.error('[dataset-ingest] log write failed:', logError.message));
      if (earlierErrors + 1 < config.maxAttempts) {
        outcome.willRetry = true;
        return outcome;
      }
      errorResult.detail = `${error.message} (gave up after ${config.maxAttempts} attempts)`;
    }

    if (dryRun) return outcome;

    for (const result of outcome.results) {
      if (result.status !== 'error') {
        await writeLog(message, result).catch((logError) => log.error('[dataset-ingest] log write failed:', logError.message));
      }
    }

    const succeeded = outcome.results.every((result) => ['loaded', 'duplicate', 'superseded'].includes(result.status));
    const folder = succeeded ? config.processedFolder : config.failedFolder;
    try {
      await mail.moveMessage(message.id, folder);
      outcome.filedUnder = folder;
    } catch (error) {
      log.error(`[dataset-ingest] could not move "${message.subject}" to ${folder}:`, error.message);
    }

    try {
      const notification = buildNotification(message, outcome.results, outcome.filedUnder);
      await mail.sendMail({ to: config.notifyTo, subject: notification.subject, text: notification.text });
      outcome.notified = true;
    } catch (error) {
      log.error('[dataset-ingest] could not send the result notification:', error.message);
    }

    return outcome;
  }

  /**
   * Checks the mailbox once. With dryRun nothing is written, moved or sent:
   * the result only reports what each message would do.
   */
  async function pollOnce({ dryRun = config.dryRun } = {}) {
    const run = { startedAt: new Date().toISOString(), finishedAt: null, dryRun, skipped: null, error: null, ignoringOlderThan: null, messages: [] };

    const problems = configProblems(config);
    if (problems.length > 0) {
      run.skipped = problems.join('; ');
      run.finishedAt = new Date().toISOString();
      return run;
    }
    if (running) {
      run.skipped = 'a poll is already running';
      run.finishedAt = new Date().toISOString();
      return run;
    }

    running = true;
    let leaseHeld = false;
    let leaseTimer = null;
    try {
      if (!dryRun) {
        leaseHeld = await acquireLease();
        if (!leaseHeld) {
          run.skipped = 'another instance is polling';
          return run;
        }
        leaseTimer = setInterval(() => {
          renewLease().catch((error) => log.error('[dataset-ingest] could not renew the polling lease:', error.message));
        }, LEASE_RENEW_MS);
        leaseTimer.unref();
        await ensureLogTable(pool);
      }

      // Old reports are left alone: a backlog must never be replayed into the tables.
      const since = config.maxAgeDays > 0
        ? new Date(now().getTime() - config.maxAgeDays * 24 * 60 * 60 * 1000).toISOString()
        : null;
      run.ignoringOlderThan = since;

      // Inside the age limit a report counts whether or not someone has opened
      // it: the ingest log, not the unread flag, says what has been handled.
      // With no age limit, only unread mail is taken, or the whole history would be.
      let waiting = [];
      for (const sender of config.allowedSenders) {
        const messages = await mail.listFrom(sender, since ? { since } : { unreadOnly: true });
        waiting.push(...messages.filter((message) => !since || !message.receivedDateTime || message.receivedDateTime >= since));
      }

      const waitingIds = waiting.map((message) => message.internetMessageId || message.id);
      // A dry run still reports the mail when the database cannot be asked.
      const handled = dryRun
        ? await findHandledMessages(waitingIds).catch(() => new Set())
        : await findHandledMessages(waitingIds);
      run.alreadyHandled = waiting.filter((message) => handled.has(message.internetMessageId || message.id)).length;
      waiting = waiting.filter((message) => !handled.has(message.internetMessageId || message.id));

      // Newest first, so the latest file for a table wins and older ones are skipped.
      waiting.sort((a, b) => String(b.receivedDateTime).localeCompare(String(a.receivedDateTime)));
      const settled = new Map();
      pipelinePending = false;
      try {
        for (const message of waiting) {
          run.messages.push(await processMessage(message, dryRun, settled));
        }
      } finally {
        // Also after a failure part-way: a library load that went in still needs classifying.
        run.pipeline = await startPendingPipeline();
        if (!run.pipeline && !dryRun) {
          run.pipeline = await resumeInterruptedClassification();
        }
      }
    } catch (error) {
      run.error = error.message;
      log.error('[dataset-ingest] poll failed:', error.message);
    } finally {
      if (leaseTimer) clearInterval(leaseTimer);
      if (leaseHeld) {
        await releaseLease().catch((error) => log.error('[dataset-ingest] could not release the polling lease:', error.message));
      }
      running = false;
      run.finishedAt = new Date().toISOString();
      lastRun = run;
    }

    if (run.messages.length > 0) {
      log.log(`[dataset-ingest] ${dryRun ? 'dry run: ' : ''}handled ${run.messages.length} message(s)`);
    }
    return run;
  }

  function start() {
    if (timer) return true;
    const problems = configProblems(config);
    if (!config.enabled || problems.length > 0) {
      if (config.enabled) log.warn(`[dataset-ingest] not started: ${problems.join('; ')}`);
      return false;
    }

    const poll = () => pollOnce().catch((error) => log.error('[dataset-ingest] poll failed:', error.message));
    timer = setInterval(poll, config.pollMinutes * 60 * 1000);
    timer.unref();
    setTimeout(poll, 20000).unref();
    if (pipelineIsRunning && pool) {
      beatTimer = setInterval(() => {
        if (!pipelineIsRunning()) return;
        recordClassificationBeat().catch((error) => log.error('[dataset-ingest] could not record the classification heartbeat:', error.message));
      }, CLASSIFICATION_BEAT_MS);
      beatTimer.unref();
    }
    log.log(`[dataset-ingest] polling ${config.mailbox} every ${config.pollMinutes} minute(s)${config.dryRun ? ' (dry run)' : ''}`);
    return true;
  }

  function stop() {
    if (timer) clearInterval(timer);
    if (beatTimer) clearInterval(beatTimer);
    timer = null;
    beatTimer = null;
  }

  async function recentLog(limit = 50) {
    try {
      const found = await pool.query(
        `SELECT created_at, subject, sender, received_at, file_name, dataset_kind, status, detail, rows_loaded
           FROM ${INGEST_LOG_TABLE} WHERE mailbox = $1 ORDER BY created_at DESC LIMIT $2`,
        [config.mailbox, Math.min(Math.max(Number(limit) || 50, 1), 500)]
      );
      return found.rows;
    } catch (error) {
      if (error.code === '42P01') return []; // table not created yet
      throw error;
    }
  }

  function getStatus() {
    return {
      enabled: config.enabled,
      polling: Boolean(timer),
      running,
      mailbox: config.mailbox || null,
      allowedSenders: config.allowedSenders,
      notifyTo: config.notifyTo,
      pollMinutes: config.pollMinutes,
      maxAgeDays: config.maxAgeDays,
      dryRun: config.dryRun,
      problems: configProblems(config),
      lastRun
    };
  }

  return { pollOnce, start, stop, getStatus, recentLog };
}

module.exports = {
  INGEST_LOG_TABLE,
  readIngestConfig,
  configProblems,
  checkSenderAuthentication,
  buildNotification,
  createDatasetMailIngest
};
