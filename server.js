// server.js
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const NodeCache = require('node-cache'); 
const fs = require('fs');
const path = require('path');
const session = require('express-session');
const pgSessionStore = require('connect-pg-simple')(session);
const crypto = require('crypto');
const firebaseAdmin = require('firebase-admin');
const { getFirestore } = require('firebase-admin/firestore');
const {
  createPropagationTitlesPageGate,
  getPublicAppConfig,
  isPropagationTitlesEnabled
} = require('./lib/propagation-titles-feature');

const DEFAULT_TENANT_ID = process.env.DEFAULT_TENANT_ID || 'Demo';
const PROPAGATION_TITLES_ENABLED = isPropagationTitlesEnabled();

function getCurrentTenantId() {
  const configuredTenantId = String(process.env.TENANT_ID || '').trim();
  return configuredTenantId || DEFAULT_TENANT_ID;
}

const CURRENT_TENANT_ID = getCurrentTenantId();
const INTERNAL_PIPELINE_TOKEN = process.env.INTERNAL_PIPELINE_TOKEN || crypto.randomUUID();
const PORT = process.env.PORT || 3001;

// Initialize cache with a default TTL of 10 minutes (600 seconds)
const cache = new NodeCache({ stdTTL: 600 });

const cacheMiddleware = (duration) => {
  return (req, res, next) => {
    // Create a cache key from the request URL and query parameters
    const cacheKey = `find:${req.originalUrl}`;
    
    // Check if we have cached data for this request
    const cachedData = cache.get(cacheKey);
    
    if (cachedData) {
      console.log(`Cache hit for ${cacheKey}`);
      return res.json(cachedData);
    }
    
    // Store the original res.json function
    const originalJson = res.json;
    
    // Override res.json to cache the response
    res.json = function(data) {
      // Store the data in cache
      cache.set(cacheKey, data, duration);
      console.log(`Cached data for ${cacheKey} with TTL: ${duration}s`);
      
      // Call the original json method
      return originalJson.call(this, data);
    };
    
    next();
  };
};

const FIREBASE_PUBLIC_CONFIG_PATH = path.join(__dirname, 'firebase-public-config.json');

function loadFirebasePublicConfig() {
  const rawEnv = process.env.FIREBASE_PUBLIC_CONFIG_JSON;
  if (rawEnv) {
    try {
      return Object.freeze(JSON.parse(rawEnv));
    } catch (error) {
      throw new Error(`Invalid FIREBASE_PUBLIC_CONFIG_JSON: ${error.message}`);
    }
  }

  try {
    const rawConfig = fs.readFileSync(FIREBASE_PUBLIC_CONFIG_PATH, 'utf8');
    return Object.freeze(JSON.parse(rawConfig));
  } catch (error) {
    throw new Error(`Failed to load Firebase public config from ${FIREBASE_PUBLIC_CONFIG_PATH}: ${error.message}`);
  }
}

const FIREBASE_PUBLIC_CONFIG = loadFirebasePublicConfig();

function getFirebasePublicConfig() {
  return FIREBASE_PUBLIC_CONFIG;
}

function loadFirebaseServiceAccount() {
  const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!rawServiceAccount) {
    return null;
  }

  try {
    const serviceAccount = JSON.parse(rawServiceAccount);
    if (serviceAccount.private_key) {
      serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
    }
    return serviceAccount;
  } catch (error) {
    console.error('Invalid FIREBASE_SERVICE_ACCOUNT_JSON:', error.message);
    return null;
  }
}

function initializeFirebaseAdmin() {
  if (firebaseAdmin.apps.length > 0) {
    return firebaseAdmin.app();
  }

  const serviceAccount = loadFirebaseServiceAccount();
  if (serviceAccount) {
    firebaseAdmin.initializeApp({
      credential: firebaseAdmin.credential.cert(serviceAccount)
    });
    return firebaseAdmin.app();
  }

  firebaseAdmin.initializeApp({
    credential: firebaseAdmin.credential.applicationDefault()
  });

  return firebaseAdmin.app();
}

async function verifyFirebaseIdToken(idToken) {
  initializeFirebaseAdmin();
  return firebaseAdmin.auth().verifyIdToken(idToken);
}

function getFirestoreDatabase() {
  return getFirestore(initializeFirebaseAdmin());
}

async function getFirebaseUserTenantAccess(firebaseUid) {
  const firestore = getFirestoreDatabase();
  const userReference = firestore.collection('users').doc(firebaseUid);

  console.log('[tenant-access] Checking Firestore user profile', {
    firebaseUid,
    tenantId: CURRENT_TENANT_ID,
    userPath: userReference.path
  });
  const userSnapshot = await userReference.get();

  if (!userSnapshot.exists) {
    console.warn('[tenant-access] Denied: user profile does not exist', {
      firebaseUid,
      tenantId: CURRENT_TENANT_ID
    });
    return { allowed: false, reason: 'user-not-found' };
  }

  const user = userSnapshot.data() || {};
  if (user.userId && String(user.userId).trim() !== firebaseUid) {
    console.warn('[tenant-access] Denied: user profile ID does not match Firebase UID', {
      firebaseUid,
      documentUserId: String(user.userId).trim(),
      tenantId: CURRENT_TENANT_ID
    });
    return { allowed: false, reason: 'user-not-found' };
  }

  const tenantsReference = userReference.collection('tenants');
  console.log('[tenant-access] Searching tenant memberships', {
    firebaseUid,
    tenantId: CURRENT_TENANT_ID,
    tenantsPath: tenantsReference.path,
    query: 'tenantId == current tenant'
  });
  const membershipSnapshot = await tenantsReference
    .where('tenantId', '==', CURRENT_TENANT_ID)
    .limit(1)
    .get();

  if (membershipSnapshot.empty) {
    console.warn('[tenant-access] Denied: no matching tenant membership', {
      firebaseUid,
      tenantId: CURRENT_TENANT_ID
    });
    return { allowed: false, reason: 'tenant-access-denied' };
  }

  const membershipDocument = membershipSnapshot.docs[0];
  const membership = membershipDocument.data() || {};
  console.log('[tenant-access] Found tenant membership', {
    firebaseUid,
    tenantId: CURRENT_TENANT_ID,
    membershipPath: membershipDocument.ref.path,
    membershipTenantId: membership.tenantId || null,
    admin: membership.admin === true,
    active: membership.active !== false
  });

  if (membership.active === false) {
    console.warn('[tenant-access] Denied: tenant membership is inactive', {
      firebaseUid,
      tenantId: CURRENT_TENANT_ID
    });
    return { allowed: false, reason: 'tenant-access-denied' };
  }

  const role = membership.admin === true ? 'admin' : 'standard';

  console.log('[tenant-access] Granted', {
    firebaseUid,
    tenantId: CURRENT_TENANT_ID,
    admin: membership.admin === true,
    role
  });

  return {
    allowed: true,
    role,
    profile: {
      displayName: typeof user.displayName === 'string' ? user.displayName.trim() || null : null,
      email: typeof user.email === 'string' ? user.email.trim() || null : null
    }
  };
}

function getLoginIdentity(decodedToken) {
  return decodedToken.email || decodedToken.name || decodedToken.uid;
}


const app = express();
app.set('trust proxy', 1);
const createSupportRouter = require('./routes/support-tickets');
app.use('/api/support-tickets/anonymous', createSupportRouter.createAnonymousRouter({
  tenantId: CURRENT_TENANT_ID
}));
app.use(cors());
app.use('/api/support-tickets', createSupportRouter.supportJsonParser());
app.use(express.json({ limit: '150mb' }));

app.use((req, res, next) => {
  // Set timeout to 10 minutes for larger sync payloads
  req.setTimeout(600000);
  res.setTimeout(600000);
  next();
});

// Database connection comes from the environment only (see .env.example).
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('DATABASE_URL is not set. Copy .env.example to .env.local and fill it in.');
  process.exit(1);
}


// Create a new pool
const pool = new Pool({
  connectionString,
  ssl: {
    rejectUnauthorized: true,
  },
  max: 20, // Maximum number of clients in the pool
  idleTimeoutMillis: 30000, // How long a client is allowed to remain idle before being closed
  connectionTimeoutMillis: 10000, // How long to wait for a connection to become available
});

// Test the database connection
pool.query('SELECT NOW()', (err, res) => {
  if (err) {
    console.error('Error connecting to PostgreSQL database:', err);
  } else {
    console.log('Connected to PostgreSQL database. Current time:', res.rows[0].now);
  }
});

const TABLES = {
  SEARCHTABLE: 'bookdatadev',
  ISBNTABLE: 'isbndata',
  NUCS: 'nucs'
};

// Cache control route to clear specific or all cache entries
app.get('/cache/clear', (req, res) => {
  const key = req.query.key;
  
  if (key) {
    // Clear specific cache key
    const deleted = cache.del(key);
    res.json({ message: `Cache key '${key}' ${deleted ? 'cleared' : 'not found'}` });
  } else {
    // Clear all cache
    cache.flushAll();
    res.json({ message: 'All cache cleared' });
  }
});

// Cache stats route
app.get('/cache/stats', (req, res) => {
  const stats = cache.getStats();
  const keys = cache.keys();
  
  res.json({
    stats,
    keys,
    count: keys.length
  });
});

app.get('/api/firebase-config', (req, res) => {
  res.json({
    success: true,
    config: getFirebasePublicConfig()
  });
});


// User credentials - in production, use environment variables and proper hashing
const USERS = {
  'User': 'Password', 
  'Hume User': 'Paradise25', 
  // Add more users here as needed:
  // 'librarian': 'library123',
  // 'manager': 'manager456'
};

// Session middleware configuration - persists sessions in Postgres so they survive restarts/multiple processes
const sessionMiddleware = session({
  store: new pgSessionStore({
    pool,
    tableName: 'user_sessions',
    createTableIfMissing: true
  }),
  secret: process.env.SESSION_SECRET || 'collection-paradise-secret-key',
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
    maxAge: 24 * 60 * 60 * 1000 // 24 hours
  }
});

// Authentication middleware
function requireAuth(req, res, next) {
  // Skip auth for login page and auth endpoints
    if (req.path === '/api/nucs' || req.path.startsWith('/api/nucs/')) {
      return next();
    }
  if (req.path === '/api/dei' || req.path.startsWith('/api/dei/')) {
    return next();
  }
  if (req.path === '/api/dei-categories' || req.path.startsWith('/api/dei-categories/')) {
    return next();
  }
  if (req.path === '/api/reading-programs' || req.path.startsWith('/api/reading-programs/')) {
    return next();
  }
  if (req.path === '/api/book-club-plans' || req.path.startsWith('/api/book-club-plans/')) {
    return next();
  }
  if (req.path === '/api/book-club-titles') {
    return next();
  }
  if (req.path === '/api/coverimagebyname') {
    return next();
  }
  if (req.path === '/api/checkout-history-by-title' || req.path.startsWith('/api/checkout-history-by-title/')) {
    return next();
  }
  if (req.path === '/api/reader-profile-evidence') {
    return next();
  }
  if (req.path === '/api/standing-orders-thresholds') {
    return next();
  }
  if (req.path === '/api/statistics-by-target') {
    return next();
  }
  if (req.path === '/login.html' || req.path === '/catalogue.html' || req.path.startsWith('/catalogue-files/') || req.path.startsWith('/api/catalogue') || req.path === '/api/login' || req.path === '/api/logout' || req.path === '/api/auth-status' || req.path === '/api/library-codes' || req.path === '/api/transaction-location-codes' || req.path === '/api/bookLookup' || req.path.startsWith('/api/book') || req.path === '/api/chartdata' || req.path === '/api/chartdata-detailed' || req.path === '/api/collection-codes' || req.path.startsWith('/api/collection-thresholds') || req.path === '/api/count' || req.path === '/api/allstatistics' || req.path === '/api/resultsnew' || req.path === '/api/results-lite' || req.path.startsWith('/api/weeding-search/') || req.path === '/api/transfer-targets' || req.path === '/api/transfer-targets/suggest' || req.path === '/api/results-by-target' || req.path === '/api/results-by-barcodes' || req.path === '/api/export-items-by-barcodes' || req.path === '/api/results-by-isbns' || req.path === '/api/isbns' || req.path === '/api/availabilityLookup' || req.path === '/api/availabilityLookupBatch' || req.path === '/api/barcodeLookup' || req.path === '/api/isbnSearch' || req.path.startsWith('/api/isbn-metadata') || req.path.startsWith('/api/titlePageLookup') || req.path.startsWith('/api/trove-lookup') || req.path.startsWith('/api/trove-detail') || req.path === '/api/targetsdata' || req.path === '/api/cropdata' || req.path.startsWith('/api/cropdata/')  || req.path.startsWith('/api/cultivations') || req.path === '/api/crops' || req.path.startsWith('/api/crops/') || req.path.startsWith('/api/crop-sync') || req.path.startsWith('/api/crop-transfer') || req.path === '/api/gardens' || req.path.startsWith('/api/gardens/') || req.path.startsWith('/api/garden-sync') || req.path.startsWith('/api/barcodesearch')|| req.path.startsWith('/api/barcodeSearch') || req.path === '/api/booksearch' || req.path === '/api/simple-search' || req.path.startsWith('/api/simple-search/') || req.path === '/api/coverimages' || req.path === '/api/coverimagebybarcode' || req.path === '/api/shelf-ocr' || req.path.startsWith('/api/shelf-ocr/') || req.path === '/api/isbn-price-estimate' || req.path.startsWith('/api/isbn-price-estimate/') || req.path === '/api/supplier-estimate' || req.path.startsWith('/api/supplier-estimate/') || req.path.startsWith('/api/bisac') || req.path.startsWith('/api/bisac-codes') || req.path.startsWith('/api/tile-templates') || req.path.startsWith('/api/geographic') || req.path.startsWith('/api/collection-geography') || req.path.startsWith('/api/resultsaggregated') || req.path.startsWith('/api/results-percentage') || req.path.startsWith('/api/targets-charts') || req.path.startsWith('/api/update-library-data') || req.path.startsWith('/api/library-collection-capacity') || req.path.startsWith('/api/library-shelves') || req.path.startsWith('/api/transaction-history') || req.path.startsWith('/api/checkout-analysis') || req.path.startsWith('/api/shopping-lists') || req.path.startsWith('/api/reading-clubs') || req.path.startsWith('/api/users')) {
    return next();
  }
  
  // Skip auth for static assets (CSS, JS, etc.)
  if (req.path.match(/\.(css|js|png|jpg|jpeg|gif|ico|svg)$/)) {
    return next();
  }
  
  // Check if the user completed Firebase authentication and tenant authorization.
  if (req.session && req.session.authenticated && req.session.tenancy?.id === CURRENT_TENANT_ID &&
      ['admin', 'standard'].includes(req.session.tenancy?.role)) {
    return next();
  }
  
  // Redirect to login page
  if (req.path.endsWith('.html') || req.path === '/') {
    return res.redirect(`/login.html?returnUrl=${encodeURIComponent(req.originalUrl)}`);
  }
  
  // For API calls, return 401
  return res.status(401).json({ error: 'Authentication required' });
}

function requireAuthenticatedTenant(req, res, next) {
  if (!req.session?.authenticated || req.session?.tenancy?.id !== CURRENT_TENANT_ID ||
      !['admin', 'standard'].includes(req.session?.tenancy?.role)) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  return next();
}

function requireTenantAdmin(req, res, next) {
  return requireAuthenticatedTenant(req, res, () => {
    if (req.session.tenancy.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator access required' });
    }
    return next();
  });
}

function isAdminOnlyMutation(req) {
  if (req.path === '/cache/clear' || req.path === '/cache/stats') {
    return true;
  }

  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return false;
  }

  if (req.path === '/api/user-gardens' || req.path.startsWith('/api/user-gardens/')) {
    // TEMPORARY TESTING OVERRIDE: allow user-garden sharing requests to reach the route-level temp bypass.
    return false;
  }

  return [
    '/api/clear-cache',
    '/api/barcode',
    '/api/isbn',
    '/api/library',
    '/api/headless',
    '/api/update-library-data',
    '/api/dataset-ingest',
    '/api/bisac',
    '/api/geographic',
    '/api/dei',
    '/api/collection-groupings',
    // LMS Data bulk uploads
    '/api/barcodesearch',
    '/api/transaction-history',
    '/isbnLookup',
    // App Data writes
    '/api/shopping-lists',
    '/api/reader-profiles',
    '/api/library-collection-capacity',
    '/api/library-shelves',
    '/api/collection-thresholds',
    '/api/exclusion-list/upload-csv'
  ].some((prefix) => req.path === prefix || req.path.startsWith(`${prefix}/`));
}

// Login endpoint handler
function handleLogin(req, res) {
  res.status(410).json({
    success: false,
    message: 'Legacy username/password login has been replaced by Firebase authentication.'
  });
}

async function handleFirebaseLogin(req, res) {
  const { idToken } = req.body || {};

  if (!idToken) {
    return res.status(400).json({
      success: false,
      message: 'idToken is required.'
    });
  }

  try {
    const decodedToken = await verifyFirebaseIdToken(idToken);
    console.log('[tenant-access] Firebase token verified', {
      firebaseUid: decodedToken.uid,
      tenantId: CURRENT_TENANT_ID
    });
    const tenantAccess = await getFirebaseUserTenantAccess(decodedToken.uid);

    if (!tenantAccess.allowed) {
      const message = tenantAccess.reason === 'user-not-found'
        ? 'User does not exist'
        : 'User does not have tenancy access';
      console.warn('[tenant-access] Login denied', {
        firebaseUid: decodedToken.uid,
        tenantId: CURRENT_TENANT_ID,
        reason: tenantAccess.reason
      });
      return res.status(403).json({ success: false, message });
    }

    const username = tenantAccess.profile.displayName || tenantAccess.profile.email || getLoginIdentity(decodedToken);

    req.session.regenerate((regenError) => {
      if (regenError) {
        console.error('Failed to regenerate session during Firebase login:', regenError);
        return res.status(500).json({
          success: false,
          message: 'Failed to create a secure session.'
        });
      }

      req.session.authenticated = true;
      req.session.username = username;
      req.session.loginTime = new Date().toISOString();
      req.session.firebase = {
        uid: decodedToken.uid,
        email: decodedToken.email || null,
        name: decodedToken.name || null
      };
      req.session.tenancy = {
        id: CURRENT_TENANT_ID,
        role: tenantAccess.role
      };

      console.log('[tenant-access] Tenant session created', {
        firebaseUid: decodedToken.uid,
        tenantId: CURRENT_TENANT_ID,
        role: tenantAccess.role
      });

      return res.json({
        success: true,
        message: 'Login successful',
        username,
        user: {
          uid: decodedToken.uid,
          email: decodedToken.email || null,
          name: decodedToken.name || null
        },
        tenancy: req.session.tenancy
      });
    });
  } catch (error) {
    console.error('[tenant-access] Firebase login or tenant lookup failed', {
      tenantId: CURRENT_TENANT_ID,
      error
    });
    return res.status(401).json({
      success: false,
      message: 'Firebase login failed. Please sign in again.',
      error: error.message
    });
  }
}

// Logout endpoint handler
function handleLogout(req, res) {
  req.session.destroy((err) => {
    if (err) {
      return res.status(500).json({ error: 'Failed to logout' });
    }
    res.json({ success: true, message: 'Logout successful' });
  });
}

// Check auth status endpoint handler
function checkAuthStatus(req, res) {
  res.json({ 
    authenticated: !!(req.session && req.session.authenticated),
    username: req.session?.username || null,
    loginTime: req.session?.loginTime || null,
    firebase: req.session?.firebase || null,
    tenancy: req.session?.tenancy || null
  });
}

// Apply session middleware
app.use(sessionMiddleware);

// Internal loopback authorization middleware (for server-initiated background pipelines)
app.use((req, res, next) => {
  const internalToken = req.headers['x-internal-pipeline-token'];
  if (internalToken && internalToken === INTERNAL_PIPELINE_TOKEN) {
    if (!req.session) {
      req.session = {};
    }
    req.session.authenticated = true;
    req.session.username = 'internal-pipeline';
    req.session.tenancy = {
      id: CURRENT_TENANT_ID,
      role: 'admin'
    };
  }
  return next();
});

// Authentication routes
app.post('/api/login', handleLogin);
app.post('/api/login/firebase', handleFirebaseLogin);
app.post('/api/logout', handleLogout);
app.get('/api/auth-status', checkAuthStatus);

app.use('/api/support-tickets', requireAuthenticatedTenant, createSupportRouter(pool, {
  tenantId: CURRENT_TENANT_ID
}));

app.use((req, res, next) => {
  if (isAdminOnlyMutation(req)) {
    return requireTenantAdmin(req, res, next);
  }
  return next();
});
app.get('/api/app-config', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(getPublicAppConfig(PROPAGATION_TITLES_ENABLED));
});
app.use(createPropagationTitlesPageGate(PROPAGATION_TITLES_ENABLED));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/vendor/xlsx', express.static(path.join(__dirname, 'node_modules', '@e965', 'xlsx', 'dist')));

const firebaseUsersRoutes = require('./routes/firebase-users')(getFirestoreDatabase());
app.use('/api/firebase-users', requireTenantAdmin, firebaseUsersRoutes);

const doaRoutes = require('./routes/doa')(pool, TABLES, cache);
app.use('/doa', doaRoutes);

const findRoutes = require('./routes/find')(pool, TABLES, cache);
app.use('/find', findRoutes);

const transferRoutes = require('./routes/transfers')(pool, TABLES, cache);
app.use('/transfers', transferRoutes);

const libraryCollectionRoutes = require('./routes/libraryCollectionStats')(pool, TABLES, cache);
app.use('/libraryCollectionStats', libraryCollectionRoutes);

const weedingRoutes = require('./routes/weeding')(pool, TABLES, cache);
app.use('/weeding', weedingRoutes);

const bookLookupRoutes = require('./routes/bookLookup')(pool, TABLES, cache);
app.use('/bookLookup', bookLookupRoutes);
app.use('/api/book', bookLookupRoutes);

const isbnLookupRoutes = require('./routes/isbnLookup')(pool, TABLES, cache);
app.use('/isbnLookup', isbnLookupRoutes);

const analysisRoutes = require('./routes/analysis')(pool, TABLES, cache);
app.use('/analysis', analysisRoutes);

const libraryDataRoutes = require('./routes/libraryData')(pool, TABLES, cache);
app.use('/libraryData', libraryDataRoutes);

const statisticsRoutes = require('./routes/statistics')(pool, TABLES, cache);
app.use('/statistics', statisticsRoutes);

const resultsRoutes = require('./routes/results')(pool, TABLES, cache);
app.use('/results', resultsRoutes);

const detailsRoutes = require('./routes/details')(pool, TABLES, cache);
app.use('/details', detailsRoutes);

const transactionHistoryRoutes = require('./routes/transaction-history')(pool, TABLES, cache);
app.use('/api/transaction-history', transactionHistoryRoutes);

const checkoutAnalysisRoutes = require('./routes/checkout-analysis')(pool, TABLES, cache);
app.use('/api/checkout-analysis', checkoutAnalysisRoutes);

const libraryCodesRoutes = require('./routes/library-codes')(pool, TABLES, cache);
app.use('/api/library-codes', libraryCodesRoutes);

const transactionLocationCodesRoutes = require('./routes/transaction-location-codes')(pool, TABLES, cache);
app.use('/api/transaction-location-codes', transactionLocationCodesRoutes);

const chartdataRoutes = require('./routes/chartdata')(pool, TABLES, cache);
app.use('/api/chartdata', chartdataRoutes);

const chartdataDetailedRoutes = require('./routes/chartdata-detailed')(pool, TABLES, cache);
app.use('/api/chartdata-detailed', chartdataDetailedRoutes);

const chartdataTopTitlesRoutes = require('./routes/chartdata-top-titles')(pool, TABLES, cache);
app.use('/api/chartdata-top-titles', chartdataTopTitlesRoutes);

const chartdataTopAuthorsRoutes = require('./routes/chartdata-top-authors')(pool, TABLES, cache);
app.use('/api/chartdata-top-authors', chartdataTopAuthorsRoutes);

const collectionCodesRoutes = require('./routes/collection-codes')(pool, TABLES, cache);
app.use('/api/collection-codes', collectionCodesRoutes);

const itemTypesRoutes = require('./routes/item-types')(pool, TABLES, cache);
app.use('/api/item-types', itemTypesRoutes);

const countRoutes = require('./routes/count')(pool, TABLES, cache);
app.use('/api/count', countRoutes);

const allstatisticsRoutes = require('./routes/allstatistics')(pool, TABLES, cache);
app.use('/api/allstatistics', allstatisticsRoutes);

const resultsnewRoutes = require('./routes/resultsnew')(pool, TABLES, cache);
app.use('/api/resultsnew', resultsnewRoutes);

const resultsLiteRoutes = require('./routes/results-lite')(pool, TABLES, cache);
app.use('/api/results-lite', resultsLiteRoutes);
const weedingSearchRoutes = require('./routes/weeding-search')(pool, TABLES);
app.use('/api/weeding-search', weedingSearchRoutes);
const transferTargetsRoutes = require('./routes/transfer-targets')(pool, TABLES, cache);
app.use('/api/transfer-targets', transferTargetsRoutes);

const resultsByTargetRoutes = require('./routes/results-by-target')(pool, TABLES, cache);
app.use('/api/results-by-target', resultsByTargetRoutes);
const statisticsByTargetRoutes = require('./routes/statistics-by-target')(pool, TABLES, cache);
app.use('/api/statistics-by-target', statisticsByTargetRoutes);

const acquisitionsSearchRoutes = require('./routes/acquisitions-search')(pool, TABLES, cache);
app.use('/api/acquisitions-search', acquisitionsSearchRoutes);

const resultsByBarcodesRoutes = require('./routes/results-by-barcodes')(pool, TABLES, cache);
app.use('/api/results-by-barcodes', resultsByBarcodesRoutes);

const exportItemsByBarcodesRoutes = require('./routes/export-items-by-barcodes')(pool, TABLES, cache);
app.use('/api/export-items-by-barcodes', exportItemsByBarcodesRoutes);

const resultsByIsbnsRoutes = require('./routes/results-by-isbns')(pool, TABLES, cache);
app.use('/api/results-by-isbns', resultsByIsbnsRoutes);

const checkoutHistoryByTitleRoutes = require('./routes/checkout-history-by-title')(pool, TABLES, cache);
app.use('/api/checkout-history-by-title', checkoutHistoryByTitleRoutes);

const readerProfileEvidenceRoutes = require('./routes/reader-profile-evidence')(pool, TABLES, cache);
app.use('/api/reader-profile-evidence', readerProfileEvidenceRoutes);

const resultsaggregatedRoutes = require('./routes/resultsaggregated')(pool, TABLES, cache);
app.use('/api/resultsaggregated', resultsaggregatedRoutes);

const agentGatewayRoutes = require('./routes/agent-gateway')(pool, TABLES, cache, { port: PORT });
app.use('/api/agent-gateway', agentGatewayRoutes);

const mcpServerRoutes = require('./routes/mcp-server')(pool, TABLES, cache, { port: PORT });
app.use('/mcp', mcpServerRoutes);

const adminAiChatRoutes = require('./routes/admin-ai-chat')({ port: PORT });
app.use('/api/admin-ai-chat', requireTenantAdmin, adminAiChatRoutes);

const resultsPercentageRoutes = require('./routes/results-percentage')(pool, TABLES, cache);
app.use('/api/results-percentage', resultsPercentageRoutes);

const targetsChartsRoutes = require('./routes/targets-charts')(pool, TABLES, cache);
app.use('/api/targets-charts', targetsChartsRoutes);

const isbnsRoutes = require('./routes/isbns')(pool, TABLES, cache);
app.use('/api/isbns', isbnsRoutes);

const availabilityLookupRoutes = require('./routes/availabilityLookup')(pool, TABLES, cache);
app.use('/api/availabilityLookup', availabilityLookupRoutes);

const availabilityLookupBatchRoutes = require('./routes/availabilityLookupBatch')(pool, TABLES, cache);
app.use('/api/availabilityLookupBatch', availabilityLookupBatchRoutes);

const barcodeLookupRoutes = require('./routes/barcodeLookup')(pool, TABLES, cache);
app.use('/api/barcodeLookup', barcodeLookupRoutes);

const isbnSearchRoutes = require('./routes/isbnSearch')(pool, TABLES, cache);
app.use('/api/isbnSearch', isbnSearchRoutes);

const isbnMetadataRoutes = require('./routes/isbn-metadata')(pool, TABLES, cache);
app.use('/api/isbn-metadata', isbnMetadataRoutes);

const titlePageLookupRoutes = require('./routes/titlePageLookup')(pool, TABLES, cache);
app.use('/api/titlePageLookup', titlePageLookupRoutes);

const bookMetadataRoutes = require('./routes/book-metadata')(pool, TABLES, cache);
app.use('/api/book-metadata', bookMetadataRoutes);

const bookLookupMetadataRoutes = require('./routes/book-lookup')(pool, TABLES, cache);
app.use('/api/book-search', bookLookupMetadataRoutes);

const troveLookupRoutes = require('./routes/trove-lookup')(pool, TABLES, cache);
app.use('/api/trove-lookup', troveLookupRoutes);

const troveDetailRoutes = require('./routes/trove-detail')(pool, TABLES, cache);
app.use('/api/trove-detail', troveDetailRoutes);

const nucsRoutes = require('./routes/nucs')(pool, TABLES, cache);
app.use('/api/nucs', nucsRoutes);

const targetsdataRoutes = require('./routes/targetsdata')(pool, TABLES, cache);
app.use('/api/targetsdata', targetsdataRoutes);

const cropdataRoutes = require('./routes/cropdata')(pool, TABLES, cache);
app.use('/api/cropdata', cropdataRoutes);

const cropsRoutes = require('./routes/crops')(pool, TABLES, cache);
app.use('/api/crops', cropsRoutes);

const cropSyncRoutes = require('./routes/crop-sync')(pool, TABLES, cache);
app.use('/api/crop-sync', cropSyncRoutes);

const cropTransferRoutes = require('./routes/crop-transfer')(pool, TABLES, cache);
app.use('/api/crop-transfer', cropTransferRoutes);

const cultivationsRoutes = require('./routes/cultivations')(pool, TABLES, cache);
app.use('/api/cultivations', cultivationsRoutes);

const gardensRoutes = require('./routes/gardens')(pool, TABLES, cache);
app.use('/api/gardens', gardensRoutes);

const gardenSyncRoutes = require('./routes/garden-sync')(pool, TABLES, cache);
app.use('/api/garden-sync', gardenSyncRoutes);

const tileTemplatesRoutes = require('./routes/tile-templates')(pool, TABLES, cache);
app.use('/api/tile-templates', tileTemplatesRoutes);

const booksearchRoutes = require('./routes/booksearch')(pool, TABLES, cache);
app.use('/api/booksearch', booksearchRoutes);

const simpleSearchRoutes = require('./routes/simple-search')(pool, TABLES, cache);
app.use('/api/simple-search', simpleSearchRoutes);

const barcodesearchRoutes = require('./routes/barcodeSearch')(pool, TABLES, cache);
app.use('/api/barcodesearch', barcodesearchRoutes);

const collectionBisacRoutes = require('./routes/collection-bisac')(pool, TABLES, cache);
app.use('/api/collection-bisac', collectionBisacRoutes);

const collectionGeographyRoutes = require('./routes/collection-geography')(pool, TABLES, cache);
app.use('/api/collection-geography', collectionGeographyRoutes);

const collectionDeiRoutes = require('./routes/collection-dei')(pool, TABLES, cache);
app.use('/api/collection-dei', collectionDeiRoutes);

const classificationAuditRoutes = require('./routes/classification-audit')(pool, TABLES, cache);
app.use('/api/classification-audit', classificationAuditRoutes);

const collectionThresholdsRoutes = require('./routes/collection-thresholds')(pool, TABLES, cache);
app.use('/api/collection-thresholds', collectionThresholdsRoutes);

const standingOrdersThresholdsRoutes = require('./routes/standing-orders-thresholds')(pool);
app.use('/api/standing-orders-thresholds', standingOrdersThresholdsRoutes);

const exclusionListRoutes = require('./routes/exclusion-list')(pool, TABLES);
app.use('/api/exclusion-list', exclusionListRoutes);

const collectionGroupingsRoutes = require('./routes/collection-groupings')(pool, TABLES, cache);
app.use('/api/collection-groupings', collectionGroupingsRoutes);

const coverimagesRoutes = require('./routes/coverimages')(pool, TABLES, cache);
app.use('/api/coverimages', coverimagesRoutes);

const coverimagebynameRoutes = require('./routes/coverimagebyname')(pool, TABLES, cache);
app.use('/api/coverimagebyname', coverimagebynameRoutes);

const bookClubTitlesRoutes = require('./routes/book-club-titles')(pool, TABLES);
app.use('/api/book-club-titles', bookClubTitlesRoutes);

const coverimagebybarcode = require('./routes/coverimagebybarcode')(pool, TABLES, cache);
app.use('/api/coverimagebybarcode', coverimagebybarcode);

const shelfOcrRoutes = require('./routes/shelf-ocr')(pool, TABLES, cache);
app.use('/api/shelf-ocr', shelfOcrRoutes);

const propogationTitleRoutes = require('./routes/propogation-title')(pool, TABLES);
app.use('/api/propogation-title', propogationTitleRoutes);

const readerProfilesRoutes = require('./routes/reader-profiles')(pool);
app.use('/api/reader-profiles', readerProfilesRoutes);

const isbnPriceEstimateRoutes = require('./routes/isbn-price-estimate')(pool, TABLES, cache);
app.use('/api/isbn-price-estimate', isbnPriceEstimateRoutes);

const supplierEstimateRoutes = require('./routes/supplier-estimate')(pool, TABLES, cache);
app.use('/api/supplier-estimate', supplierEstimateRoutes);

app.use('/templates', express.static(path.join(__dirname, 'public/templates')));

// Create a new endpoint to serve items for the front-end
app.get('/items', cacheMiddleware(1200), async (req, res) => {
  try {
    // Use PostgreSQL pool query instead of SQL Server connection
    const result = await pool.query(`SELECT * FROM ${TABLES.SEARCHTABLE} LIMIT 50`);
    
    // Send the rows from the result
    res.json(result.rows);
  } catch (err) {
    console.error('PostgreSQL error', err);
    res.status(500).json({ error: 'An error occurred while querying the database.' });
  }
});

// API endpoint to clear the cache
app.post('/api/clear-cache', (req, res) => {
  try {
    cache.flushAll();
    console.log('Cache cleared successfully');
    res.json({ success: true, message: 'Cache cleared successfully' });
  } catch (error) {
    console.error('Error clearing cache:', error);
    res.status(500).json({ success: false, error: 'Failed to clear cache' });
  }
});

const bisacRoutes = require('./routes/bisac')(pool, TABLES, cache);
app.use('/api/bisac', bisacRoutes);

const bisacCodesRoutes = require('./routes/bisac-codes')(pool, TABLES, cache);
app.use('/api/bisac-codes', bisacCodesRoutes);

const deiRoutes = require('./routes/dei')(pool, TABLES, cache);
app.use('/api/dei', deiRoutes);

const deiCategoriesRoutes = require('./routes/dei-categories')(pool, TABLES, cache);
app.use('/api/dei-categories', deiCategoriesRoutes);

const shoppingListsRoutes = require('./routes/shopping-lists')(pool, TABLES, cache);
app.use('/api/shopping-lists', shoppingListsRoutes);

const readingClubsRoutes = require('./routes/reading-clubs')(pool, TABLES, cache);
app.use('/api/reading-clubs', readingClubsRoutes);

const readingProgramsRoutes = require('./routes/reading-programs')(pool, TABLES, cache);
app.use('/api/reading-programs', readingProgramsRoutes);

const bookClubPlansRoutes = require('./routes/book-club-plans')(pool, TABLES, cache);
app.use('/api/book-club-plans', bookClubPlansRoutes);

const usersRoutes = require('./routes/users')(pool, TABLES, cache, getFirestoreDatabase());
app.use('/api/users', usersRoutes);

const userGardensRoutes = require('./routes/user-gardens')(pool, TABLES, cache);
app.use('/api/user-gardens', userGardensRoutes);

const geographicRoutes = require('./routes/geographic')(pool, TABLES, cache);
app.use('/api/geographic', geographicRoutes);

const geographicLocationsRoutes = require('./routes/geographic-locations')(pool, TABLES, cache);
app.use('/api/geographic-locations', geographicLocationsRoutes);

const catalogueRoutes = require('./routes/catalogue')(pool, TABLES, cache);
app.use('/api/catalogue', catalogueRoutes);

const sharePointRoutes = require('./routes/sharepoint')(pool, TABLES, cache);
app.use('/api/sharepoint', sharePointRoutes);

// Barcode update routes
const barcodeUpdateRoutes = require('./api/update-barcode')(pool, TABLES);
app.use('/api/barcode', barcodeUpdateRoutes);

// ISBN update routes
const isbnUpdateRoutes = require('./api/update-isbn')(pool, TABLES, cache);
app.use('/api/isbn', isbnUpdateRoutes);

// Library update routes
const libraryUpdateRoutes = require('./api/update-library')(pool, TABLES, cache);
app.use('/api/library', libraryUpdateRoutes);

// Headless update routes
const headlessUpdateRoutes = require('./routes/headlessUpdates')(pool, TABLES, cache);
app.use('/api/headless', headlessUpdateRoutes);

// Power Automate / machine-to-machine library update pipeline
const updateLibraryDataRoutes = require('./routes/update-library-data')(pool, TABLES, cache, { internalToken: INTERNAL_PIPELINE_TOKEN });
app.use('/api/update-library-data', updateLibraryDataRoutes);

// Emailed dataset ingest: updates the LMS tables from files sent to this deployment's mailbox
const { readIngestConfig, createDatasetMailIngest } = require('./lib/dataset-mail-ingest');
const { createGraphMailClient } = require('./lib/graph-mail');
const ingestConfig = readIngestConfig();
let datasetMailIngest = null;
if (ingestConfig.enabled && ingestConfig.mailbox) {
  try {
    datasetMailIngest = createDatasetMailIngest({
      pool,
      tables: TABLES,
      cache,
      config: ingestConfig,
      mail: createGraphMailClient({ mailbox: ingestConfig.mailbox }),
      pipelineIsRunning: () => updateLibraryDataRoutes.hasRunningJob(),
      // A library load is followed by the same classification pipeline the upload page runs.
      startLibraryPipeline: async () => {
        const response = await fetch(`http://127.0.0.1:${PORT}/api/update-library-data/run-classifications`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-internal-pipeline-token': INTERNAL_PIPELINE_TOKEN }
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.jobId) {
          throw new Error(payload.error || `pipeline start returned ${response.status}`);
        }
        return payload.jobId;
      }
    });
  } catch (error) {
    console.error('[dataset-ingest] not started:', error.message);
  }
}
app.use('/api/dataset-ingest', require('./routes/dataset-ingest')(datasetMailIngest));

const libraryCollectionCapacityRoutes = require('./routes/library-collection-capacity')(pool, TABLES, cache);
app.use('/api/library-collection-capacity', libraryCollectionCapacityRoutes);

const libraryShelvesRoutes = require('./routes/library-shelves')(pool, TABLES, cache);
app.use('/api/library-shelves', libraryShelvesRoutes);

// Maintain backward compatibility with old endpoint paths
app.post('/librarydataupdate', (req, res) => {
  // Redirect to new endpoint
  req.url = '/api/headless/library';
  headlessUpdateRoutes(req, res);
});

app.post('/isbndataupdate', (req, res) => {
  // Redirect to new endpoint  
  req.url = '/api/headless/isbn';
  headlessUpdateRoutes(req, res);
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  if (datasetMailIngest) {
    datasetMailIngest.start();
  }
});

module.exports = app;