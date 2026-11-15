// routes/rooms.js
// Phase 5: Group rooms REST endpoints. All routes require auth.

const express = require('express');
const pool = require('../db');
const requireAuth = require('../middleware/requireAuth');

const router = express.Router();
router.use(requireAuth);

// GET /rooms - list all rooms the user is a member of
router.get('/', async (req, res) => {
  try {
    const userId = req.session.userId;
    const [rows] = await pool.query(
      `SELECT c.id as conversationId, c.type, c.name, c.created_at
       FROM conversations c
       JOIN participants p ON p.conversation_id = c.id
       WHERE p.user_id = ? AND c.type = 'room'
       ORDER BY c.created_at DESC`,
      [userId]
    );
    res.json(rows);
  } catch (err) {
    console.error('list rooms failed:', err);
    res.status(500).json({ error: 'internal server error' });
  }
});

// POST /rooms - create a room
router.post('/', async (req, res) => {
  try {
    const userId = req.session.userId;
    let { name } = req.body;

    if (typeof name !== 'string') {
      return res.status(400).json({ error: 'name is required' });
    }
    name = name.trim();
    if (name.length < 2 || name.length > 30) {
      return res.status(400).json({ error: 'room name must be 2-30 characters' });
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      // created_by remembers who made the room: only they may delete it
      const [convResult] = await conn.query("INSERT INTO conversations (type, name, created_by) VALUES ('room', ?, ?)", [name, userId]);
      const conversationId = convResult.insertId;
      await conn.query('INSERT INTO participants (conversation_id, user_id) VALUES (?, ?)', [conversationId, userId]);
      await conn.commit();
      res.status(201).json({ conversationId, name, type: 'room', createdBy: userId, created: true });
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  } catch (err) {
    console.error('create room failed:', err);
    res.status(500).json({ error: 'internal server error' });
  }
});

// POST /rooms/:id/join - join a room
router.post('/:id/join', async (req, res) => {
  try {
    const userId = req.session.userId;
    const roomId = req.params.id;

    // check room exists and is type room
    const [rooms] = await pool.query("SELECT id FROM conversations WHERE id = ? AND type = 'room'", [roomId]);
    if (rooms.length === 0) {
      return res.status(404).json({ error: 'room not found' });
    }

    // try to join (ignore if already member)
    try {
      await pool.query('INSERT INTO participants (conversation_id, user_id) VALUES (?, ?)', [roomId, userId]);
    } catch (e) {
      if (e.code !== 'ER_DUP_ENTRY') throw e;
      // already member, ignore
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('join room failed:', err);
    res.status(500).json({ error: 'internal server error' });
  }
});

// POST /rooms/:id/leave - leave a room
router.post('/:id/leave', async (req, res) => {
  try {
    const userId = req.session.userId;
    const roomId = req.params.id;

    // The creator can't just walk away: the room would be left with nobody allowed to delete it.
    // They must delete the room instead (DELETE /rooms/:id).
    const [rooms] = await pool.query("SELECT created_by FROM conversations WHERE id = ? AND type = 'room'", [roomId]);
    if (rooms.length === 0) {
      return res.status(404).json({ error: 'room not found' });
    }
    if (rooms[0].created_by !== null && Number(rooms[0].created_by) === userId) {
      return res.status(400).json({ error: 'you created this room, so delete it instead of leaving' });
    }

    const [delRes] = await pool.query(
      'DELETE p FROM participants p JOIN conversations c ON c.id = p.conversation_id WHERE p.conversation_id = ? AND p.user_id = ? AND c.type = \'room\'',
      [roomId, userId]
    );
    if (delRes.affectedRows === 0) {
      return res.status(404).json({ error: 'room not found' });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('leave room failed:', err);
    res.status(500).json({ error: 'internal server error' });
  }
});

// DELETE /rooms/:id - delete a room (creator only)
// Deleting the conversation row is enough: ON DELETE CASCADE in schema.sql removes its
// participants and messages automatically.
router.delete('/:id', async (req, res) => {
  try {
    const userId = req.session.userId;
    const roomId = Number(req.params.id);
    if (!Number.isInteger(roomId) || roomId <= 0) {
      return res.status(400).json({ error: 'invalid room id' });
    }

    const [rooms] = await pool.query("SELECT id, name, created_by FROM conversations WHERE id = ? AND type = 'room'", [roomId]);
    if (rooms.length === 0) {
      return res.status(404).json({ error: 'room not found' });
    }
    const room = rooms[0];
    // Authorize on the SERVER: never trust the client to say "I'm the creator".
    if (room.created_by === null || Number(room.created_by) !== userId) {
      return res.status(403).json({ error: 'only the room creator can delete this room' });
    }

    // Remember who was in the room BEFORE the cascade wipes the participants rows.
    const [members] = await pool.query('SELECT user_id FROM participants WHERE conversation_id = ?', [roomId]);
    await pool.query("DELETE FROM conversations WHERE id = ? AND type = 'room'", [roomId]);

    // Tell every connected member's sockets so their UI closes the room live.
    const io = req.app.get('io');
    if (io && io._userSockets) {
      for (const m of members) {
        const set = io._userSockets.get(m.user_id);
        if (!set) continue;
        for (const sid of set) {
          io.to(sid).emit('room_deleted', { conversationId: roomId, name: room.name, deletedBy: userId });
        }
      }
      io.in(String(roomId)).socketsLeave(String(roomId));
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('delete room failed:', err);
    res.status(500).json({ error: 'internal server error' });
  }
});

// GET /rooms/:id/members - list members (must be member)
router.get('/:id/members', async (req, res) => {
  try {
    const userId = req.session.userId;
    const roomId = req.params.id;

    // check membership
    const [parts] = await pool.query(
      'SELECT 1 FROM participants WHERE conversation_id = ? AND user_id = ?',
      [roomId, userId]
    );
    if (parts.length === 0) {
      return res.status(403).json({ error: 'forbidden' });
    }

    const [members] = await pool.query(
      `SELECT u.id, u.username
       FROM participants p
       JOIN users u ON u.id = p.user_id
       WHERE p.conversation_id = ?
       ORDER BY u.username`,
      [roomId]
    );
    res.json(members);
  } catch (err) {
    console.error('room members failed:', err);
    res.status(500).json({ error: 'internal server error' });
  }
});

module.exports = router;
