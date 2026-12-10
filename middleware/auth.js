import session from 'express-session';

// User credentials - in production, use environment variables and proper hashing
const USERS = {
  'admin': 'admin123', // Keep this as a fallback for testing
  'HumeUser': 'Paradise25', // Remove space from username
  'Hume User': 'Paradise25' // Keep this version too for compatibility
  // Add more users here as needed:
  // 'librarian': 'library123',
  // 'manager': 'manager456'
};

// Session middleware configuration
export const sessionMiddleware = session({
  secret: process.env.SESSION_SECRET || 'collection-paradise-secret-key',
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: false, // Set to true if using HTTPS
    httpOnly: true,
    maxAge: 24 * 60 * 60 * 1000 // 24 hours
  }
});

// Authentication middleware
export function requireAuth(req, res, next) {
  // Skip auth for login page and auth endpoints
  if (req.path === '/login.html' || req.path === '/api/login' || req.path === '/api/logout') {
    return next();
  }
  
  // Skip auth for static assets (CSS, JS, etc.)
  if (req.path.match(/\.(css|js|png|jpg|jpeg|gif|ico|svg)$/)) {
    return next();
  }
  
  // Check if user is authenticated
  if (req.session && req.session.authenticated) {
    return next();
  }
  
  // Redirect to login page
  if (req.path.endsWith('.html') || req.path === '/') {
    return res.redirect('/login.html');
  }
  
  // For API calls, return 401
  return res.status(401).json({ error: 'Authentication required' });
}

// Login endpoint
export function handleLogin(req, res) {
  const { username, password } = req.body;
  
  // Add debugging
  console.log('Login attempt:', { username, password });
  console.log('Available users:', Object.keys(USERS));
  
  // Check if username exists and password matches
  if (username && USERS[username] && USERS[username] === password) {
    req.session.authenticated = true;
    req.session.username = username;
    req.session.loginTime = new Date();
    console.log('Login successful for:', username);
    res.json({ success: true, message: 'Login successful', username });
  } else {
    console.log('Login failed for:', username, 'Expected password:', USERS[username]);
    res.status(401).json({ success: false, message: 'Invalid username or password' });
  }
}

// Logout endpoint
export function handleLogout(req, res) {
  req.session.destroy((err) => {
    if (err) {
      return res.status(500).json({ error: 'Failed to logout' });
    }
    res.json({ success: true, message: 'Logout successful' });
  });
}

// Check auth status endpoint
export function checkAuthStatus(req, res) {
  res.json({ 
    authenticated: !!(req.session && req.session.authenticated),
    username: req.session?.username || null,
    loginTime: req.session?.loginTime || null
  });
}
