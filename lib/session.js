// lib/session.js
// ONE shared session middleware instance.
//
// Why this is its own module:
// session() creates a middleware AND owns a MemoryStore. If Express and
// Socket.IO each called session(...) separately, they'd get two different
// stores — the browser's login cookie would be unknown to the socket
// handshake. Exporting a single instance means both use the same store,
// so the session that /auth/login created is the one the socket reads.

require('dotenv').config();
const session = require('express-session');

const sessionMiddleware = session({
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true },
});

module.exports = sessionMiddleware;
