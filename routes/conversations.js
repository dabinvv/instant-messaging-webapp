// routes/conversations.js
// Phase 3: 1-on-1 DM REST endpoints. All routes require auth.
// Phase 4: Enhanced list with last message + unread counts, mark as read

const express = require('express');
const pool = require('../db');
const requireAuth = require('../middleware/requireAuth');

const router = express.Router();
router.use(requireAuth);

// GET /conversations - enhanced list with last message and unread count
router.get('/', async (req, res) => {
  try {
    const userId = req.session.userId;

    // Get all conversations for this user, with the other participant's info,
    // their last_read_at, the last message in each conversation, and unread count
    const [rows] = await pool.query(
      `SELECT 
         c.id as conversationId, 
         c.type, 
         c.name, 
         c.created_at,
         c.created_by as createdBy,
         u.id as otherUserId, 
         u.username as otherUsername,
         p.last_read_at,
         lm.id as lastMessageId,
         lm.body as lastMessageBody,
         lm.sender_id as lastMessageSenderId,
         lm.created_at as lastMessageCreatedAt,
         lm_sender.username as lastMessageSenderUsername,
         (
           SELECT COUNT(*)
           FROM messages m
           WHERE m.conversation_id = c.id
             AND m.sender_id != ?
             AND (p.last_read_at IS NULL OR m.created_at > p.last_read_at)
         ) as unreadCount
       FROM conversations c
       JOIN participants p ON p.conversation_id = c.id AND p.user_id = ?
       LEFT JOIN participants p2 ON p2.conversation_id = c.id AND p2.user_id != ? AND c.type = 'dm'
       LEFT JOIN users u ON u.id = p2.user_id
       LEFT JOIN (
         SELECT m1.*
         FROM messages m1
         INNER JOIN (
           SELECT conversation_id, MAX(id) as max_id
           FROM messages
           GROUP BY conversation_id
         ) m2 ON m1.id = m2.max_id
       ) lm ON lm.conversation_id = c.id
       LEFT JOIN users lm_sender ON lm_sender.id = lm.sender_id
       ORDER BY COALESCE(lm.created_at, c.created_at) DESC`,
      [userId, userId, userId]
    );

    const result = rows.map(row => ({
      conversationId: row.conversationId,
      type: row.type,
      name: row.name,
      createdBy: row.createdBy,
      otherUserId: row.otherUserId,
      otherUsername: row.otherUsername,
      unreadCount: Number(row.unreadCount) || 0,
      lastMessage: row.lastMessageId ? {
        id: row.lastMessageId,
        body: row.lastMessageBody,
        senderId: row.lastMessageSenderId,
        senderUsername: row.lastMessageSenderUsername,
        created_at: row.lastMessageCreatedAt
      } : null
    }));

    res.json(result);
  } catch (err) {
    console.error('list conversations failed:', err);
    res.status(500).json({ error: 'internal server error' });
  }
});

// POST /conversations/dm - get or create a DM with another user
router.post('/dm', async (req, res) => {
  try {
    const userId = req.session.userId;
    const { username } = req.body;

    if (typeof username !== 'string' || !username.trim()) {
      return res.status(400).json({ error: 'username is required' });
    }

    // find the other user
    const [users] = await pool.query('SELECT id, username FROM users WHERE username = ?', [username.trim()]);
    if (users.length === 0) {
      return res.status(404).json({ error: 'user not found' });
    }
    const other = users[0];
    if (other.id === userId) {
      return res.status(400).json({ error: 'cannot DM yourself' });
    }

    // look for existing DM between both users
    const [existing] = await pool.query(
      `SELECT c.id
       FROM conversations c
       JOIN participants p1 ON p1.conversation_id = c.id AND p1.user_id = ?
       JOIN participants p2 ON p2.conversation_id = c.id AND p2.user_id = ?
       WHERE c.type = 'dm'
       LIMIT 1`,
      [userId, other.id]
    );

    if (existing.length > 0) {
      return res.json({ conversationId: existing[0].id, created: false });
    }

    // create new DM with both participants
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [convResult] = await conn.query("INSERT INTO conversations (type, name) VALUES ('dm', NULL)");
      const conversationId = convResult.insertId;
      await conn.query('INSERT INTO participants (conversation_id, user_id) VALUES (?, ?), (?, ?)', [conversationId, userId, conversationId, other.id]);
      await conn.commit();
      res.status(201).json({ conversationId, created: true });
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  } catch (err) {
    console.error('get/create DM failed:', err);
    res.status(500).json({ error: 'internal server error' });
  }
});

// GET /conversations/:id/messages - fetch history (must be participant)
router.get('/:id/messages', async (req, res) => {
  try {
    const userId = req.session.userId;
    const conversationId = req.params.id;

    // check if participant
    const [parts] = await pool.query(
      'SELECT 1 FROM participants WHERE conversation_id = ? AND user_id = ?',
      [conversationId, userId]
    );
    if (parts.length === 0) {
      return res.status(403).json({ error: 'forbidden' });
    }

    const [messages] = await pool.query(
      `SELECT m.id, m.conversation_id as conversationId, m.sender_id as senderId, m.body, m.created_at,
              u.username as senderUsername
       FROM messages m
       LEFT JOIN users u ON u.id = m.sender_id
       WHERE m.conversation_id = ?
       ORDER BY m.created_at ASC`,
      [conversationId]
    );
    res.json(messages);
  } catch (err) {
    console.error('fetch messages failed:', err);
    res.status(500).json({ error: 'internal server error' });
  }
});

module.exports = router;

// POST /conversations/:id/read - mark conversation as read for current user
router.post('/:id/read', async (req, res) => {
  try {
    const userId = req.session.userId;
    const conversationId = req.params.id;

    const [parts] = await pool.query(
      'SELECT conversation_id FROM participants WHERE conversation_id = ? AND user_id = ?',
      [conversationId, userId]
    );
    if (parts.length === 0) {
      return res.status(403).json({ error: 'forbidden' });
    }

    await pool.query(
      'UPDATE participants SET last_read_at = NOW(3) WHERE conversation_id = ? AND user_id = ?',
      [conversationId, userId]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('mark read failed:', err);
    res.status(500).json({ error: 'internal server error' });
  }
});
