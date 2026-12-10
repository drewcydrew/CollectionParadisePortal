const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const OpenAI = require('openai');

const MAX_DIMENSION = 1600;
const JPEG_QUALITY = 82;
const DEFAULT_MAX_FILE_SIZE = 10 * 1024 * 1024;

const maxFileSize = Number.parseInt(process.env.SHELF_OCR_MAX_FILE_SIZE || '', 10) || DEFAULT_MAX_FILE_SIZE;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxFileSize },
  fileFilter: (req, file, cb) => {
    if (!file || !file.mimetype || !file.mimetype.startsWith('image/')) {
      return cb(new Error('INVALID_IMAGE_TYPE'));
    }
    cb(null, true);
  }
});

const SHELF_OCR_PROMPT = `
You are identifying books from a shelf photo.

Return JSON only in this exact shape:

{
  "rawText": string,
  "confidence": number,
  "books": [{ "title": string, "author": string | null, "confidence": number }],
  "moodSummary": string,
  "conversationStarters": string[]
}

Rules for books:
- Each item should represent one visible book, in shelf order (left to right, top shelf to bottom shelf).
- Put the title and the author in separate fields. Never combine them.
- title: the book's title only. Do not include series names, taglines or lines such as "bestselling author of ...".
- author: the author's name as printed (e.g. "Clare Fletcher"). Use null if no author is visible.
- Spines usually show both the title and the author's name. The author's name is often printed in larger type than the title (e.g. "CHRISTINE FEEHAN", "FEIST"). Always fill author when a name is visible on the spine, and never put an author's name in title.
- confidence: a number between 0 and 1 for how sure you are of this book's title.
- Do not write "Unknown Author" or "Unknown Title".
- Only include books you can reasonably identify.
- Include partial titles if they are genuinely visible.
- Do not invent books or authors.

Rules for rawText:
- Include all visible text you can read from the image.

Rules for moodSummary:
- Write 1-2 friendly sentences.
- Describe the apparent themes, genres or interests represented by the books.
- Keep the tone warm and conversational.
- Mention uncertainty where appropriate.
- Avoid making assumptions about the owner's personal identity, beliefs, politics, health or other sensitive characteristics.

Rules for conversationStarters:
- Return 2-3 short conversation starters.
- Base them only on the books that are actually visible.
- Keep them fun, friendly and open-ended.
- They should feel like questions someone could naturally ask while looking at the bookshelf.
- Do not ask anything invasive.
- Avoid assuming the person has read every book.
- Avoid mentioning "the image" or "the shelf".

confidence should be a number between 0 and 1.
`.trim();

const SHELF_OCR_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['rawText', 'confidence', 'books', 'moodSummary', 'conversationStarters'],
  properties: {
    rawText: { type: 'string' },
    confidence: { type: 'number' },
    books: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'author', 'confidence'],
        properties: {
          title: { type: 'string' },
          author: { type: ['string', 'null'] },
          confidence: { type: 'number' }
        }
      }
    },
    moodSummary: { type: 'string' },
    conversationStarters: { type: 'array', items: { type: 'string' } }
  }
};

function stripMarkdownFence(text) {
  if (!text || typeof text !== 'string') {
    return '';
  }

  const trimmed = text.trim();
  if (!trimmed.startsWith('```')) {
    return trimmed;
  }

  return trimmed
    .replace(/^```[a-zA-Z]*\s*/, '')
    .replace(/\s*```$/, '')
    .trim();
}

function toTextOutput(response) {
  if (response && typeof response.output_text === 'string') {
    return response.output_text;
  }

  return '';
}

function clampConfidence(value) {
  const numeric = Number.parseFloat(value);
  if (Number.isNaN(numeric)) {
    return 0;
  }

  return Math.max(0, Math.min(1, numeric));
}

function toStringArray(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter((item) => typeof item === 'string');
}

function cleanString(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

const UNKNOWN_AUTHOR_PATTERN = /^unknown( author)?$/i;

/** Splits a legacy "Title - Author" string on its last " - ". */
function splitLegacyTitle(value) {
  const source = cleanString(value);
  const delimiterIndex = source.lastIndexOf(' - ');
  if (delimiterIndex < 0) {
    return { title: source, author: null };
  }

  return {
    title: source.slice(0, delimiterIndex).trim(),
    author: source.slice(delimiterIndex + 3).trim() || null
  };
}

function normalizeBook(raw, fallbackConfidence) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }

  const title = cleanString(raw.title);
  if (!title) {
    return null;
  }

  const author = cleanString(raw.author);
  return {
    title,
    author: author && !UNKNOWN_AUTHOR_PATTERN.test(author) ? author : null,
    confidence: raw.confidence === undefined || raw.confidence === null
      ? fallbackConfidence
      : clampConfidence(raw.confidence)
  };
}

/**
 * Normalizes the vision model's JSON into the API response. Returns structured
 * `books` and, for older clients, the legacy `titles` strings ("Title - Author").
 */
function normalizeShelfOcrPayload(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const confidence = clampConfidence(source.confidence);

  const rawBooks = Array.isArray(source.books)
    ? source.books
    : toStringArray(source.titles).map(splitLegacyTitle);

  const books = rawBooks
    .map((book) => normalizeBook(book, confidence))
    .filter(Boolean);

  return {
    rawText: typeof source.rawText === 'string' ? source.rawText : '',
    confidence,
    books,
    titles: books.map((book) => (book.author ? `${book.title} - ${book.author}` : book.title)),
    moodSummary: typeof source.moodSummary === 'string' ? source.moodSummary : '',
    conversationStarters: toStringArray(source.conversationStarters)
  };
}

function runUpload(req, res) {
  return new Promise((resolve, reject) => {
    upload.single('image')(req, res, (err) => {
      if (err) {
        reject(err);
        return;
      }

      resolve();
    });
  });
}

async function prepareImageForApi(imageBytes) {
  const processedBuffer = await sharp(imageBytes)
    .rotate()
    .resize({
      width: MAX_DIMENSION,
      height: MAX_DIMENSION,
      fit: 'inside',
      withoutEnlargement: true
    })
    .jpeg({
      quality: JPEG_QUALITY,
      mozjpeg: true
    })
    .toBuffer();

  const encoded = processedBuffer.toString('base64');
  return `data:image/jpeg;base64,${encoded}`;
}

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();

  router.post('/', async (req, res) => {
    try {
      await runUpload(req, res);

      if (!req.file || !req.file.mimetype || !req.file.mimetype.startsWith('image/')) {
        return res.status(400).json({ detail: 'Please upload an image file.' });
      }

      if (!process.env.OPENAI_API_KEY) {
        return res.status(500).json({ detail: 'Vision OCR failed: OPENAI_API_KEY is not configured.' });
      }

      const imageDataUrl = await prepareImageForApi(req.file.buffer);

      const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
      const response = await client.responses.create({
        model: 'gpt-6-luna',
        input: [
          {
            role: 'user',
            content: [
              {
                type: 'input_text',
                text: SHELF_OCR_PROMPT
              },
              {
                type: 'input_image',
                image_url: imageDataUrl
              }
            ]
          }
        ],
        text: {
          format: {
            type: 'json_schema',
            name: 'shelf_books',
            strict: true,
            schema: SHELF_OCR_SCHEMA
          }
        }
      });

      const text = stripMarkdownFence(toTextOutput(response));
      const payload = JSON.parse(text);

      return res.json(normalizeShelfOcrPayload(payload));
    } catch (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ detail: 'Uploaded image is too large.' });
      }

      if (err && err.message === 'INVALID_IMAGE_TYPE') {
        return res.status(400).json({ detail: 'Please upload an image file.' });
      }

      if (err instanceof SyntaxError) {
        return res.status(500).json({ detail: 'Vision model returned a non-JSON response.' });
      }

      return res.status(500).json({ detail: `Vision OCR failed: ${err.message}` });
    }
  });

  return router;
};

module.exports.normalizeShelfOcrPayload = normalizeShelfOcrPayload;
