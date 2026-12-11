const express = require('express');

// POST /api/export-items-by-barcodes
// Body: {
//   barcodes: string[],
//   reasons?: { [barcode]: string },  // per-item text for the Reason column
//   reason?: string,                  // Reason text for rows without an entry in `reasons`
//   healthReasons?: { [barcode]: string[] },  // older app builds: health attribute codes
// }
// Returns a CSV of item details for up to MAX_EXPORT_BARCODES barcodes, in the order given.
// Unlike results-by-barcodes it skips transaction history, so large exports stay fast.
// Current app builds send at most 5,000 barcodes per request and split larger exports into
// several requests; the higher per-request cap keeps older builds (one request) working.

const MAX_EXPORT_BARCODES = 20000;
const QUERY_BATCH_SIZE = 2000;
const MAX_REASON_LENGTH = 500;

const HEALTH_REASON_LABELS = {
  doa: 'DOA',
  dead: 'Dead',
  age: 'Old',
  grubby: 'Grubby',
};

const COLUMNS = [
  ['Barcode', (row, barcode) => barcode],
  ['Title', (row) => row?.catalog_title],
  ['Author', (row) => row?.catalog_author],
  ['Call number', (row) => row?.item_call_number],
  ['Library', (row) => row?.item_library_code],
  ['Collection', (row) => row?.item_collection],
  ['Category', (row) => row?.item_category],
  ['Item type', (row) => row?.item_type],
  ['Status', (row) => (row ? row.item_status : 'Not found')],
  ['ISBN', (row) => row?.isbn],
  ['Created', (row) => formatDate(row?.item_created_date)],
  ['Last activity', (row) => formatDate(row?.item_last_activity_date)],
  ['Total checkouts', (row) => row?.item_legacy_total_charges],
  ['Price', (row) => row?.item_price],
  ['Reason', (row, barcode, reason) => reason],
];

function formatDate(value) {
  if (value == null || value === '') return '';
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
  }
  return String(value);
}

// Health attribute codes from older app builds, e.g. ['dead', 'age'] -> 'Health: Dead; Old'.
function formatHealthReasons(reasons) {
  if (!Array.isArray(reasons) || reasons.length === 0) return '';
  const labels = reasons
    .map((reason) => HEALTH_REASON_LABELS[String(reason).toLowerCase()] ?? String(reason))
    .join('; ');
  return `Health: ${labels}`;
}

function cleanReason(value) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, MAX_REASON_LENGTH);
}

// Reason for one row: its own text, then the shared text, then legacy health reasons.
function reasonFor(barcode, { reasons, reason, healthReasons }) {
  return cleanReason(reasons[barcode]) || reason || formatHealthReasons(healthReasons[barcode]);
}

function readObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

// Quote every field; neutralise values a spreadsheet would run as a formula.
function csvField(value) {
  if (value == null) return '""';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function parseBarcodes(raw) {
  if (!Array.isArray(raw)) return null;
  const seen = new Set();
  const list = [];
  for (const value of raw) {
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    const barcode = String(value).trim();
    if (!barcode || seen.has(barcode)) continue;
    seen.add(barcode);
    list.push(barcode);
  }
  return list;
}

function safeFileName(raw) {
  const base = String(raw ?? '').replace(/[^a-z0-9_-]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 100);
  return `${base || 'items-export'}.csv`;
}

module.exports = function(pool, TABLES) {
  const router = express.Router();
  const TABLE = TABLES.SEARCHTABLE;
  const ISBNTABLE = TABLES.ISBNTABLE;

  router.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }
    next();
  });

  router.post('/', async (req, res) => {
    const barcodes = parseBarcodes(req.body?.barcodes);
    if (!barcodes || barcodes.length === 0) {
      return res.status(400).json({ error: 'Provide a non-empty barcodes array.' });
    }
    if (barcodes.length > MAX_EXPORT_BARCODES) {
      return res.status(400).json({
        error: `Too many barcodes. Maximum supported is ${MAX_EXPORT_BARCODES}.`,
        provided: barcodes.length,
        maxSupported: MAX_EXPORT_BARCODES,
      });
    }
    const reasonSources = {
      reasons: readObject(req.body?.reasons),
      reason: cleanReason(req.body?.reason),
      healthReasons: readObject(req.body?.healthReasons),
    };

    const startedAt = Date.now();
    try {
      const rowsByBarcode = new Map();
      for (let start = 0; start < barcodes.length; start += QUERY_BATCH_SIZE) {
        const batch = barcodes.slice(start, start + QUERY_BATCH_SIZE);
        const result = await pool.query(
          `SELECT book.*, isbn.bib_marc_isbn AS isbn
           FROM ${TABLE} book
           LEFT JOIN LATERAL (
             SELECT bib_marc_isbn
             FROM ${ISBNTABLE}
             WHERE item_barcode = book.item_barcode AND bib_marc_isbn IS NOT NULL
             LIMIT 1
           ) isbn ON TRUE
           WHERE book.item_barcode = ANY($1::text[])`,
          [batch],
        );
        for (const row of result.rows) {
          const barcode = String(row.item_barcode).trim();
          if (!rowsByBarcode.has(barcode)) rowsByBarcode.set(barcode, row);
        }
      }

      const lines = [COLUMNS.map(([header]) => csvField(header)).join(',')];
      for (const barcode of barcodes) {
        const row = rowsByBarcode.get(barcode) ?? null;
        const reason = reasonFor(barcode, reasonSources);
        lines.push(COLUMNS.map(([, read]) => csvField(read(row, barcode, reason))).join(','));
      }

      console.log(
        `export-items-by-barcodes: ${barcodes.length} requested, ${rowsByBarcode.size} found in ${Date.now() - startedAt} ms`,
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileName(req.body?.fileName)}"`);
      res.setHeader('X-Export-Found', String(rowsByBarcode.size));
      res.setHeader('X-Export-Requested', String(barcodes.length));
      res.setHeader('Access-Control-Expose-Headers', 'X-Export-Found, X-Export-Requested, Content-Disposition');
      return res.status(200).send(`﻿${lines.join('\r\n')}\r\n`);
    } catch (err) {
      console.error('export-items-by-barcodes query error:', err);
      return res.status(500).json({
        error: 'An error occurred while querying the database.',
        details: err.message,
      });
    }
  });

  return router;
};

module.exports.MAX_EXPORT_BARCODES = MAX_EXPORT_BARCODES;
module.exports.QUERY_BATCH_SIZE = QUERY_BATCH_SIZE;
module.exports.csvField = csvField;
