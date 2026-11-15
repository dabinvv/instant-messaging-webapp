// socket/index.js (Phase 3 updated)
// Socket.IO setup for Phase 2: session-verified handshake + userId->socketId registry + ping proof event
// Phase 3: 1-on-1 messaging (send_message)
// Phase 5: Room support (join/leave rooms)

const { Server } = require('socket.io');
const sessionMiddleware = require('../lib/session');
const pool = require('../db');

const userSockets = new Map(); // userId -> Set<socketId>

// Anything the client sends is untrusted. Turn an incoming id into a positive integer,
// or return null if it isn't one (objects, arrays, NaN, negative numbers...).
function toPositiveInt(v) {
  if (typeof v !== 'number' && typeof v !== 'string') return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function getUserSockets() {
  return userSockets;
}

function setupSocket(httpServer) {
  const io = new Server(httpServer);

  // Share the SAME session middleware instance as Express so socket handshake
  // can read the session created by /auth/login
  io.engine.use(sessionMiddleware);

  // Socket middleware: reject unauthenticated sockets during handshake
  io.use((socket, next) => {
    const userId = socket.request.session && socket.request.session.userId;
    if (!userId) {
      return next(new Error('unauthorized'));
    }
    socket.userId = userId;
    socket.username = socket.request.session.username;
    next();
  });

  io.on('connection', (socket) => {
    const userId = socket.userId;
    console.log(`Socket connected: userId=${userId} socketId=${socket.id}`);

    // Add to registry (supports multiple tabs/devices)
    if (!userSockets.has(userId)) {
      userSockets.set(userId, new Set());
    }
    userSockets.get(userId).add(socket.id);

    // Proof event - confirms authenticated pipe works
    socket.on('ping', () => {
      socket.emit('pong', { userId, pong: true });
    });

    // Phase 3: send_message
    socket.on('send_message', async (payload) => {
      try {
        const conversationId = toPositiveInt(payload && payload.conversationId);
        const body = payload && payload.body;

        if (!conversationId || typeof body !== 'string') {
          return socket.emit('error_message', { error: 'invalid payload' });
        }
        const trimmed = body.trim();
        if (trimmed.length === 0) {
          return socket.emit('error_message', { error: 'message cannot be empty' });
        }
        if (trimmed.length > 1000) {
          return socket.emit('error_message', { error: 'message too long' });
        }

        // authorize: must be a participant
        const [parts] = await pool.query(
          'SELECT 1 FROM participants WHERE conversation_id = ? AND user_id = ?',
          [conversationId, userId]
        );
        if (parts.length === 0) {
          return socket.emit('error_message', { error: 'forbidden' });
        }

        // persist
        const [result] = await pool.query(
          'INSERT INTO messages (conversation_id, sender_id, body) VALUES (?, ?, ?)',
          [conversationId, userId, trimmed]
        );
        const messageId = result.insertId;

        // get created_at
        const [[msgRow]] = await pool.query(
          'SELECT created_at FROM messages WHERE id = ?',
          [messageId]
        );

        const message = {
          id: messageId,
          conversationId: Number(conversationId),
          senderId: userId,
          senderUsername: socket.username,
          body: trimmed,
          created_at: msgRow.created_at
        };

        // find all participants and emit to all their sockets (including sender's other tabs)
        const [allParts] = await pool.query(
          'SELECT user_id FROM participants WHERE conversation_id = ?',
          [conversationId]
        );
        for (let i = 0; i < allParts.length; i++) {
          const pid = allParts[i].user_id;
          const set = userSockets.get(pid);
          if (!set) continue;
          for (let sid of set) {
            io.to(sid).emit('new_message', message);
          }
        }
      } catch (err) {
        console.error('send_message failed:', err);
        socket.emit('error_message', { error: 'internal server error' });
      }
    });

    socket.on('disconnect', () => {
      console.log(`Socket disconnected: userId=${userId} socketId=${socket.id}`);
      const set = userSockets.get(userId);
      if (set) {
        set.delete(socket.id);
        if (set.size === 0) {
          userSockets.delete(userId);
        }
      }
    });

    // Phase 5: Room events
    socket.on('join_room', async (payload) => {
      // This handler is async. If an async handler throws and nothing catches it, Node gets an
      // "unhandled promise rejection" and the WHOLE SERVER process dies. So: validate the input
      // first, and wrap the database work in try/catch.
      try {
        const conversationId = toPositiveInt(payload && payload.conversationId);
        if (!conversationId) {
          return socket.emit('error_message', { error: 'invalid payload' });
        }
        // verify user is a participant before joining
        const [parts] = await pool.query(
          'SELECT 1 FROM participants WHERE conversation_id = ? AND user_id = ?',
          [conversationId, userId]
        );
        if (parts.length === 0) {
          return socket.emit('error_message', { error: 'forbidden' });
        }
        socket.join(String(conversationId));
        socket.emit('joined_room', { conversationId });
      } catch (err) {
        console.error('join_room failed:', err);
        socket.emit('error_message', { error: 'internal server error' });
      }
    });

    socket.on('leave_room', (payload) => {
      const conversationId = toPositiveInt(payload && payload.conversationId);
      if (!conversationId) return;
      // Socket.IO room membership (socket.leave) is separate from our own userSockets registry.
      // Leaving a room must NOT touch the registry, or this tab stops receiving DMs too.
      socket.leave(String(conversationId));
    });
  });

  io._userSockets = userSockets;
  return io;
}

module.exports = setupSocket;
module.exports.getUserSockets = getUserSockets;
