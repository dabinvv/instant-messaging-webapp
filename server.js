// server.js — Phase 0 smoke test + Phase 1 auth wiring.
// Start with: node server.js
// Then open:  http://localhost:3000/health

require('dotenv').config();
const express = require('express');
const http = require('http');
const sessionMiddleware = require('./lib/session');
const pool = require('./db');
const authRouter = require('./routes/auth');
const setupSocket = require('./socket');

const app = express();
const httpServer = http.createServer(app);

app.use(express.json());

// Session middleware — must run BEFORE any routes so req.session exists everywhere.
// It comes from lib/session.js so Express and Socket.IO share the SAME instance
// (and therefore the same store).
app.use(sessionMiddleware);

// Serve static files (test page for Phase 2)
app.use(express.static('public'));

// Anything under /auth -> authRouter (register/login/logout/me)
app.use('/auth', authRouter);
// Conversations REST (Phase 3)
const conversationsRouter = require('./routes/conversations');
app.use('/conversations', conversationsRouter);
// Rooms REST (Phase 5)
const roomsRouter = require('./routes/rooms');
app.use('/rooms', roomsRouter);

// GET /health — proves two things: the web server runs, and it can reach MySQL.
app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1'); // cheap round-trip to verify the DB connection
    res.json({ ok: true });
  } catch (err) {
    console.error('DB check failed:', err.message);
    res.status(500).json({ ok: false, error: 'database unreachable' });
  }
});

// Attach Socket.IO to the same HTTP server
const io = setupSocket(httpServer);
app.set('io', io);
module.exports.io = io;

const port = process.env.PORT || 3000;
httpServer.listen(port, () => {
  console.log(`Server listening on http://localhost:${port}`);
});
