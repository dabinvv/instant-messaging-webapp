// routes/auth.js
// The four auth endpoints. Mounted at /auth in server.js,
// so router.post('/register', ...) serves POST /auth/register.

const express = require('express');
const bcrypt = require('bcryptjs');
const pool = require('../db');
const requireAuth = require('../middleware/requireAuth');

const router = express.Router();

// A real bcrypt hash compared against when the username doesn't exist,
// so login takes the same time whether the user exists or not (timing-attack mitigation).
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', 10);

// POST /auth/register — validate -> hash -> INSERT -> start session
router.post('/register', async (req, res) => {
  try {
    const { username, password } = req.body;

    if (typeof username !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ error: 'username and password are required' });
    }
    // Restrict username to alphanumeric + underscore
    if (!/^[A-Za-z0-9_]{3,50}$/.test(username)) {
      return res.status(400).json({ error: 'username must be 3-50 chars and alphanumeric/underscore only' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'password must be at least 8 characters' });
    }

    const hash = await bcrypt.hash(password, 10);

    // ? placeholders: user input can never become part of the SQL string
    const [result] = await pool.query(
      'INSERT INTO users (username, password_hash) VALUES (?, ?)',
      [username, hash]
    );

    req.session.userId = result.insertId;
    req.session.username = username;
    res.status(201).json({ userId: result.insertId, username });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'username already taken' });
    }
    console.error('register failed:', err);
    res.status(500).json({ error: 'internal server error' });
  }
});

// POST /auth/login — SELECT user -> bcrypt.compare -> start session
router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body;

    if (typeof username !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ error: 'username and password are required' });
    }

    const [rows] = await pool.query(
      'SELECT id, username, password_hash FROM users WHERE username = ?',
      [username]
    );
    const user = rows[0];

    // Same generic 401 whether username or password is wrong —
    // never reveal which one was incorrect.
    const match = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !match) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    req.session.userId = user.id;
    req.session.username = user.username;
    res.json({ userId: user.id, username: user.username });
  } catch (err) {
    console.error('login failed:', err);
    res.status(500).json({ error: 'internal server error' });
  }
});

// POST /auth/logout — destroy the server-side session and disconnect live sockets
router.post('/logout', (req, res) => {
  const userId = req.session && req.session.userId;
  req.session.destroy((err) => {
    if (err) {
      console.error('logout failed:', err);
      return res.status(500).json({ error: 'internal server error' });
    }
    // Disconnect live sockets for this user if possible
    try {
      const io = req.app && req.app.get && req.app.get('io');
      if (io && io._userSockets && userId) {
        const set = io._userSockets.get(userId);
        if (set) {
          for (let sid of set) {
            try {
              const sock = io.sockets.sockets.get(sid);
              if (sock) sock.disconnect(true);
            } catch (e) {}
          }
          io._userSockets.delete(userId);
        }
      }
    } catch (e) {}
    res.json({ ok: true });
  });
});

// GET /auth/me — proof the session works; gated by requireAuth middleware
router.get('/me', requireAuth, (req, res) => {
  res.json({ userId: req.session.userId, username: req.session.username });
});

module.exports = router;
