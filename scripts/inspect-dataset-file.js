'use strict';

// Dry run for an LMS dataset file: reports which table it would update and how
// many rows would load. Reads the file only; it never touches the database.
//
//   node scripts/inspect-dataset-file.js <file> [<file> ...]

const fs = require('fs');
const { inspectDatasetFile } = require('../lib/dataset-file-parser');
const { defaultDatasetMode } = require('../lib/dataset-uploads');

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('Usage: node scripts/inspect-dataset-file.js <file> [<file> ...]');
  process.exit(2);
}

let refused = 0;

for (const file of files) {
  let report;
  try {
    report = inspectDatasetFile(fs.readFileSync(file), file);
  } catch (error) {
    report = { ok: false, filename: file, reason: error.message, headers: [] };
  }

  console.log(`\n${report.filename}`);
  if (report.headers.length > 0) {
    console.log(`  columns:   ${report.headers.join(', ')}`);
  }

  if (!report.ok) {
    refused += 1;
    console.log(`  REFUSED:   ${report.reason}`);
    if (report.kind) console.log(`  dataset:   ${report.kind}`);
    continue;
  }

  console.log(`  dataset:   ${report.kind} (matched by ${report.matchedBy})`);
  console.log(`  action:    ${defaultDatasetMode(report.kind)}`);
  console.log(`  rows:      ${report.validRows} to load, ${report.skippedRows} skipped, ${report.totalRows} in file`);
  if (report.dateRange) {
    console.log(`  dates:     ${report.dateRange.from} to ${report.dateRange.to}`);
  }
  console.log(`  first row: ${JSON.stringify(report.records[0])}`);
}

process.exit(refused > 0 ? 1 : 0);
