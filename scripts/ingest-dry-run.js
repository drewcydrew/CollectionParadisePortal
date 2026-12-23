'use strict';

// Checks the ingest mailbox once and reports what each waiting email would do.
// Nothing is loaded, moved or sent. With DATABASE_URL set, the database is read
// (never written) to report whether each file would pass the load checks.
//
//   node --env-file=.env.local scripts/ingest-dry-run.js

const { readIngestConfig, createDatasetMailIngest } = require('../lib/dataset-mail-ingest');
const { createGraphMailClient } = require('../lib/graph-mail');

(async () => {
  const config = readIngestConfig();
  const mail = createGraphMailClient({ mailbox: config.mailbox });
  const pool = process.env.DATABASE_URL
    ? new (require('pg').Pool)({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: true } })
    : null;
  const tables = { SEARCHTABLE: 'bookdatadev', ISBNTABLE: 'isbndata' };
  const ingest = createDatasetMailIngest({ pool, tables, cache: null, mail, config });

  const inbox = await mail.getInboxSummary();
  console.log(`Mailbox:  ${config.mailbox} (${inbox.totalItemCount} in inbox, ${inbox.unreadItemCount} unread)`);
  console.log(`Senders:  ${config.allowedSenders.join(', ') || '(none)'}`);

  const run = await ingest.pollOnce({ dryRun: true });
  if (run.skipped) console.log(`Skipped:  ${run.skipped}`);
  if (run.error) console.log(`Error:    ${run.error}`);
  console.log(`Messages: ${run.messages.length} waiting from the allowed senders`);
  for (const message of run.messages) {
    console.log(`\n  "${message.subject}" from ${message.sender}, received ${message.receivedAt}`);
    for (const result of message.results) {
      const rows = result.rowsLoaded === undefined ? '' : `, ${result.rowsLoaded} rows`;
      console.log(`    ${result.status.toUpperCase()}  ${result.fileName || ''}  ${result.kind || ''}${rows}`);
      if (result.detail) console.log(`      ${result.detail}`);
    }
  }
  if (pool) await pool.end();
  process.exit(run.error ? 1 : 0);
})().catch((error) => { console.error(`Failed: ${error.message}`); process.exit(1); });
