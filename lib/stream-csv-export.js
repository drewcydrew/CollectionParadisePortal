'use strict';

// Streams a query result to the client as CSV, a batch at a time, through a
// server-side cursor. Memory stays flat however many rows match, and bytes start
// flowing as soon as the first batch is ready, so large exports neither exhaust
// the instance's memory nor sit silent until the whole result is built.

const DEFAULT_BATCH_SIZE = 10000;
const CURSOR_NAME = 'csv_export_cursor';

const AU_DATE_FORMAT = new Intl.DateTimeFormat('en-AU', {
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  timeZone: 'UTC'
});

function escapeCsvValue(value) {
  if (value === null || value === undefined || value === '') {
    return '';
  }

  const str = String(value).trim().replace(/"/g, '""');
  return /[,"\r\n]/.test(str) ? `"${str}"` : str;
}

// Wraps a barcode as ="..." so Excel keeps leading zeros and long digit strings intact.
function formatBarcodeForCsv(value) {
  const str = String(value || '').trim();
  return str ? `="${str}"` : '';
}

// Formats a 'YYYY-MM-DD' string (a Postgres DATE cast to text) the way the
// browser tables show dates, e.g. "03 Sept 2026", with no timezone shift.
function formatIsoDateForCsv(isoDate) {
  if (!isoDate) {
    return '';
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate));
  if (!match) {
    return String(isoDate);
  }

  const [, year, month, day] = match;
  return AU_DATE_FORMAT.format(new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))));
}

function waitForDrainOrClose(res) {
  return new Promise((resolve) => {
    const done = () => {
      res.off('drain', done);
      res.off('close', done);
      resolve();
    };
    res.on('drain', done);
    res.on('close', done);
  });
}

/**
 * @param {object} options
 * @param {import('pg').Pool} options.pool
 * @param {import('express').Response} options.res
 * @param {string} options.text      SELECT statement to export (may use $1.. placeholders)
 * @param {Array}  [options.params]
 * @param {string[]} options.headers CSV header row
 * @param {(row: object) => string[]} options.toRow  Maps a row to already-escaped CSV cells
 * @param {string} options.filename  Download filename
 * @param {number} [options.batchSize]
 * @param {string} [options.logLabel]
 */
async function streamCsvFromQuery({
  pool,
  res,
  text,
  params = [],
  headers,
  toRow,
  filename,
  batchSize = DEFAULT_BATCH_SIZE,
  logLabel = 'csv-export'
}) {
  let client;
  let clientBroken = false;
  let requestClosed = false;
  const onClose = () => {
    requestClosed = true;
  };
  res.on('close', onClose);

  try {
    client = await pool.connect();
    await client.query('BEGIN READ ONLY');
    await client.query(`DECLARE ${CURSOR_NAME} NO SCROLL CURSOR FOR ${text}`, params);

    const fetchBatch = async () => (await client.query(`FETCH ${batchSize} FROM ${CURSOR_NAME}`)).rows;

    // Fetch the first batch before sending headers, so a query error can still
    // be reported as a normal JSON error response.
    let rows = await fetchBatch();

    res.status(200);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.write(headers.join(',') + '\n');

    let rowCount = 0;
    while (rows.length && !requestClosed) {
      const chunk = rows.map((row) => toRow(row).join(',')).join('\n') + '\n';
      rowCount += rows.length;

      if (!res.write(chunk)) {
        await waitForDrainOrClose(res);
      }

      if (rows.length < batchSize) {
        break;
      }
      rows = await fetchBatch();
    }

    await client.query('COMMIT');

    if (requestClosed) {
      console.warn(`[${logLabel}] Client disconnected after ${rowCount} rows; export abandoned.`);
      return;
    }

    res.end();
    console.log(`[${logLabel}] Streamed ${rowCount} rows as ${filename}.`);
  } catch (error) {
    console.error(`[${logLabel}] Export failed:`, error);
    clientBroken = true;

    if (client) {
      try {
        await client.query('ROLLBACK');
        clientBroken = false;
      } catch (rollbackError) {
        console.error(`[${logLabel}] Rollback failed:`, rollbackError);
      }
    }

    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to export data', message: error.message });
    } else {
      // Part of the CSV is already sent: cut the connection so the download
      // fails visibly instead of leaving a silently truncated file.
      res.destroy();
    }
  } finally {
    res.off('close', onClose);
    if (client) {
      client.release(clientBroken);
    }
  }
}

module.exports = {
  streamCsvFromQuery,
  escapeCsvValue,
  formatBarcodeForCsv,
  formatIsoDateForCsv
};
