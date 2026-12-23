'use strict';

// Checks the ingest mailbox once and reports what each waiting email would do.
// Reads mail only: nothing is loaded, moved or sent, and no database is used.
//
//   node --env-file=.env.local scripts/ingest-dry-run.js

const { readIngestConfig, createDatasetMailIngest } = require('../lib/dataset-mail-ingest');
const { createGraphMailClient } = require('../lib/graph-mail');

(async () => {
  const config = readIngestConfig();
  const mail = createGraphMailClient({ mailbox: config.mailbox });
  const ingest = createDatasetMailIngest({ pool: null, tables: {}, cache: null, mail, config });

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
      console.log(`    ${result.status.toUpperCase()}  ${result.fileName || ''}  ${result.kind || ''}${rows}${result.detail ? `  ${result.detail}` : ''}`);
    }
  }
  process.exit(run.error ? 1 : 0);
})().catch((error) => { console.error(`Failed: ${error.message}`); process.exit(1); });
