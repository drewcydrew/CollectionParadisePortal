const express = require('express');
const crypto = require('node:crypto');
const cors = require('cors');
const { rateLimit } = require('express-rate-limit');

const COOLDOWN_MS = 60000;
const MAX_COOLDOWN_ENTRIES = 10000;

function escapeCardText(value) {
  return String(value || 'Not available')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/([\\`*_{}\[\]()!#+\-.|])/g, '\\$1');
}

function supportJsonParser() {
  const router = express.Router();
  router.use(express.json({ limit: '16kb' }));
  router.use((error, req, res, next) => {
    if (error.type === 'entity.too.large') {
      return res.status(413).json({ success: false, error: 'Support request is too large.' });
    }
    if (error.type === 'entity.parse.failed') {
      return res.status(400).json({ success: false, error: 'Invalid JSON request.' });
    }
    return next(error);
  });
  return router;
}

function validateTicketBody(body, anonymous = false) {
  const allowedFields = ['subject', 'description', 'includeContactDetails'];
  if (anonymous) allowedFields.push('email');
  if (!body || Array.isArray(body) || Object.keys(body).some(key => !allowedFields.includes(key)) ||
      typeof body.subject !== 'string' || typeof body.description !== 'string') {
    return { error: 'Subject and message must be text and only supported fields are accepted.' };
  }
  if (body.includeContactDetails !== undefined && typeof body.includeContactDetails !== 'boolean') {
    return { error: 'includeContactDetails must be a boolean.' };
  }
  const subject = body.subject.trim();
  const description = body.description.trim();
  if (!subject || subject.length > 160 || !description || description.length > 3000) {
    return { error: 'Subject must be 1-160 characters and message 1-3000 characters.' };
  }
  let email = '';
  if (anonymous && body.email !== undefined) {
    if (typeof body.email !== 'string') return { error: 'Email must be text.' };
    email = body.email.trim();
    if (email.length > 254 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      return { error: 'If provided, email must be a valid address of at most 254 characters.' };
    }
  }
  return { subject, description, includeContactDetails: body.includeContactDetails === true, email };
}

function getSupportConfiguration(options) {
  const timeoutMs = Number(options.timeoutMs ?? process.env.TEAMS_SUPPORT_TIMEOUT_MS ?? 10000);
  try {
    const webhookUrl = new URL(options.webhookUrl ?? process.env.TEAMS_SUPPORT_WEBHOOK_URL ?? '');
    if (webhookUrl.protocol !== 'https:' || webhookUrl.username || webhookUrl.password || webhookUrl.hash ||
        !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30000) return null;
    return { webhookUrl: webhookUrl.href, timeoutMs };
  } catch (_error) {
    return null;
  }
}

function buildSupportPayload(ticket, email, tenantId, timestamp) {
  const facts = [['Time (UTC)', new Date(timestamp).toISOString()]];
  if (ticket.includeContactDetails) {
    if (email) facts.push(['Email', email]);
    facts.push(['Tenant', tenantId]);
  }
  return JSON.stringify({
    type: 'message',
    attachments: [{
      contentType: 'application/vnd.microsoft.card.adaptive',
      contentUrl: null,
      content: {
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
        type: 'AdaptiveCard',
        version: '1.2',
        body: [
          { type: 'TextBlock', text: escapeCardText(ticket.subject), weight: 'Bolder', wrap: true },
          { type: 'TextBlock', text: escapeCardText(ticket.description), wrap: true },
          { type: 'FactSet', facts: facts.map(([title, value]) => ({ title, value: escapeCardText(value) })) }
        ]
      }
    }]
  });
}

async function deliverSupportPayload(payload, configuration, fetchWebhook, reference) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), configuration.timeoutMs);
  try {
    const response = await fetchWebhook(configuration.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      signal: controller.signal,
      redirect: 'error'
    });
    if (!response.ok) {
      console.warn('[support-tickets] Webhook rejected request', { reference, status: response.status });
      return { status: 502, body: { success: false, error: 'Support service rejected the submission. Please try again later.' } };
    }
    console.log('[support-tickets] Workflow accepted request', { reference });
    return { status: 202, body: { success: true, deliveryStatus: 'accepted' } };
  } catch (_error) {
    console.warn('[support-tickets] Submission failed', { reference, deliveryStatus: 'unknown', timedOut: controller.signal.aborted });
    return {
      status: controller.signal.aborted ? 504 : 502,
      body: {
        success: false,
        deliveryStatus: 'unknown',
        error: 'Delivery could not be confirmed. Your request may have been received; resubmitting could create a duplicate.'
      }
    };
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = function(pool, options = {}) {
  const router = express.Router();
  const tenantId = options.tenantId;
  const fetchWebhook = options.fetch || global.fetch;
  const now = options.now || Date.now;
  const cooldowns = new Map();

  router.post('/', async (req, res) => {
    const firebaseId = req.session?.firebase?.uid;
    if (!req.session?.authenticated || !tenantId || req.session?.tenancy?.id !== tenantId ||
        !['admin', 'standard'].includes(req.session?.tenancy?.role) ||
        typeof firebaseId !== 'string' || !firebaseId.trim()) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }

    const origin = req.get('origin');
    if (origin && origin !== `${req.protocol}://${req.get('host')}`) {
      return res.status(403).json({ success: false, error: 'Cross-site submission is not allowed.' });
    }
    if (!req.is('application/json')) {
      return res.status(415).json({ success: false, error: 'Content-Type must be application/json.' });
    }

    const ticket = validateTicketBody(req.body);
    if (ticket.error) return res.status(400).json({ success: false, error: ticket.error });
    const configuration = getSupportConfiguration(options);
    if (!configuration) {
      return res.status(503).json({ success: false, error: 'Support submission is currently unavailable.' });
    }

    const timestamp = now();
    for (const [key, entry] of cooldowns) {
      if (!entry.inFlight && entry.until <= timestamp) cooldowns.delete(key);
    }
    const cooldownKey = JSON.stringify([tenantId, firebaseId]);
    const previous = cooldowns.get(cooldownKey);
    if (previous && (previous.inFlight || previous.until > timestamp)) {
      const retryAfter = Math.max(1, Math.ceil((previous.until - timestamp) / 1000));
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({ success: false, error: 'Please wait before submitting another request.', retryAfter });
    }
    if (cooldowns.size >= MAX_COOLDOWN_ENTRIES) {
      return res.status(503).json({ success: false, error: 'Support submission is busy. Please try again later.' });
    }

    const entry = { inFlight: true, until: timestamp + COOLDOWN_MS };
    cooldowns.set(cooldownKey, entry);
    const reference = crypto.randomUUID();
    let attemptedDelivery = false;

    try {
      const result = await pool.query(
        'SELECT email, is_active, deleted_at FROM users WHERE firebase_id = $1 LIMIT 1',
        [firebaseId]
      );
      const profile = result.rows[0];
      if (profile && (profile.is_active === false || profile.deleted_at != null)) {
        return res.status(403).json({ success: false, error: 'Account is deactivated.' });
      }
      const email = ticket.includeContactDetails ? profile?.email?.trim() || req.session.firebase.email?.trim() : '';
      const payload = buildSupportPayload(ticket, email, tenantId, timestamp);
      if (Buffer.byteLength(payload, 'utf8') > 24 * 1024) {
        return res.status(400).json({ success: false, error: 'Support request exceeds the message size limit.' });
      }

      attemptedDelivery = true;
      entry.until = now() + COOLDOWN_MS;
      const response = await deliverSupportPayload(payload, configuration, fetchWebhook, reference);
      return res.status(response.status).json(response.body);
    } catch (_error) {
      const deliveryStatus = attemptedDelivery ? 'unknown' : 'not-attempted';
      console.warn('[support-tickets] Submission failed', { reference, deliveryStatus, timedOut: false });
      return res.status(attemptedDelivery ? 502 : 500).json({
        success: false,
        deliveryStatus,
        error: attemptedDelivery
          ? 'Delivery could not be confirmed. Your request may have been received; resubmitting could create a duplicate.'
          : 'Unable to prepare the support request. Please try again later.'
      });
    } finally {
      entry.inFlight = false;
      if (!attemptedDelivery) cooldowns.delete(cooldownKey);
    }
  });

  return router;
};

module.exports.supportJsonParser = supportJsonParser;

module.exports.createAnonymousRouter = function(options = {}) {
  const router = express.Router();
  const enabled = options.enabled ?? process.env.SUPPORT_ANONYMOUS_ENABLED;
  const windowMs = options.rateLimitWindowMs ?? 10 * 60 * 1000;
  const limiterOptions = {
    windowMs,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler(req, res) {
      return res.status(429).json({ success: false, error: 'Too many anonymous support requests. Please try again later.' });
    }
  };
  const globalLimiter = rateLimit({
    ...limiterOptions,
    limit: 20,
    keyGenerator: () => 'anonymous-support',
    store: options.globalRateLimitStore,
    requestPropertyName: 'anonymousGlobalRateLimit'
  });
  const ipLimiter = rateLimit({
    ...limiterOptions,
    limit: 5,
    store: options.ipRateLimitStore,
    requestPropertyName: 'anonymousIpRateLimit'
  });

  router.use(cors({
    origin: '*',
    methods: ['POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type'],
    exposedHeaders: ['Retry-After'],
    credentials: false,
    preflightContinue: true
  }));
  router.use((req, res, next) => {
    if ((enabled !== true && enabled !== 'true') || !options.tenantId || !getSupportConfiguration(options)) {
      return res.status(503).json({ success: false, error: 'Anonymous support submission is currently unavailable.' });
    }
    if (req.path !== '/') {
      return res.status(404).json({ success: false, error: 'Support endpoint not found.' });
    }
    res.set('Allow', 'POST, OPTIONS');
    if (req.method === 'OPTIONS') {
      const requestedMethod = req.get('access-control-request-method');
      if (requestedMethod && requestedMethod !== 'POST') {
        return res.status(405).json({ success: false, error: 'Only POST submissions are supported.' });
      }
      return res.status(204).end();
    }
    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Only POST submissions are supported.' });
    }
    return next();
  });
  router.post('/', globalLimiter, ipLimiter, (req, res, next) => {
    if (!req.is('application/json')) {
      return res.status(415).json({ success: false, error: 'Content-Type must be application/json.' });
    }
    return next();
  }, supportJsonParser(), async (req, res) => {
    const ticket = validateTicketBody(req.body, true);
    if (ticket.error) return res.status(400).json({ success: false, error: ticket.error });
    const reference = crypto.randomUUID();
    try {
      const payload = buildSupportPayload(ticket, ticket.email, options.tenantId, (options.now || Date.now)());
      if (Buffer.byteLength(payload, 'utf8') > 24 * 1024) {
        return res.status(400).json({ success: false, error: 'Support request exceeds the message size limit.' });
      }
      const response = await deliverSupportPayload(payload, getSupportConfiguration(options), options.fetch || global.fetch, reference);
      return res.status(response.status).json(response.body);
    } catch (_error) {
      console.warn('[support-tickets] Anonymous request preparation failed', { reference });
      return res.status(500).json({ success: false, error: 'Unable to prepare the support request. Please try again later.' });
    }
  });
  router.use((req, res) => res.status(404).json({ success: false, error: 'Support endpoint not found.' }));
  return router;
};