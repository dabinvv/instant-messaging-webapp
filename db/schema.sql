-- db/schema.sql
-- Chat app schema (MySQL 8.0+, InnoDB, utf8mb4 so emoji work in messages)

CREATE DATABASE IF NOT EXISTS chat_app
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE chat_app;

-- Drop in dependency order so the script can be re-run during development
DROP TABLE IF EXISTS messages;
DROP TABLE IF EXISTS participants;
DROP TABLE IF EXISTS conversations;
DROP TABLE IF EXISTS users;

-- ---------------------------------------------------------------------------
-- users
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  username       VARCHAR(50)     NOT NULL,
  password_hash  VARCHAR(255)    NOT NULL,  -- bcrypt/argon2 output, never plaintext
  created_at     TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (id),
  UNIQUE KEY uq_users_username (username)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------------
-- conversations
-- A conversation is either a 1:1 direct message ('dm') or a named room.
-- ---------------------------------------------------------------------------
CREATE TABLE conversations (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  type        ENUM('dm', 'room') NOT NULL,
  name        VARCHAR(100)    NULL,          -- NULL for dms, required for rooms
  created_at  TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_by  BIGINT UNSIGNED NULL,          -- rooms: who created it (only they can delete it); NULL for dms

  PRIMARY KEY (id),

  -- Enforce: rooms must have a name, dms must not (MySQL 8.0.16+ enforces CHECKs)
  CONSTRAINT chk_conversations_name CHECK (
    (type = 'dm'   AND name IS NULL) OR
    (type = 'room' AND name IS NOT NULL)
  ),

  -- If the creator's account is deleted the room survives, it just has no owner
  CONSTRAINT fk_conversations_creator
    FOREIGN KEY (created_by) REFERENCES users (id)
    ON DELETE SET NULL
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------------
-- participants
-- Join table: which users belong to which conversations (many-to-many).
-- Works for dms (2 rows) and rooms (N rows) with no schema change.
-- ---------------------------------------------------------------------------
CREATE TABLE participants (
  conversation_id  BIGINT UNSIGNED NOT NULL,
  user_id          BIGINT UNSIGNED NOT NULL,
  last_read_at     TIMESTAMP(3)   NULL DEFAULT NULL,  -- Phase 4: track when user last read this conversation

  PRIMARY KEY (conversation_id, user_id),    -- also prevents duplicate membership

  -- Supports "list all conversations for user X" (PK only covers the reverse)
  KEY idx_participants_user (user_id),

  CONSTRAINT fk_participants_conversation
    FOREIGN KEY (conversation_id) REFERENCES conversations (id)
    ON DELETE CASCADE,

  CONSTRAINT fk_participants_user
    FOREIGN KEY (user_id) REFERENCES users (id)
    ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------------
-- messages
-- ---------------------------------------------------------------------------
CREATE TABLE messages (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  conversation_id  BIGINT UNSIGNED NOT NULL,
  sender_id        BIGINT UNSIGNED NULL,      -- NULL = sender's account was deleted
  body             TEXT            NOT NULL,
  created_at       TIMESTAMP(3)    NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  PRIMARY KEY (id),

  -- History queries: WHERE conversation_id = ? ORDER BY created_at (DESC) LIMIT ?
  KEY idx_messages_conversation_created (conversation_id, created_at),

  -- Needed for the sender_id FK (and "messages by user" lookups)
  KEY idx_messages_sender (sender_id),

  -- Deleting a conversation deletes its messages
  CONSTRAINT fk_messages_conversation
    FOREIGN KEY (conversation_id) REFERENCES conversations (id)
    ON DELETE CASCADE,

  -- Deleting a user keeps their messages so other people's history isn't torn
  -- apart; the sender just becomes NULL (render as "Deleted user").
  -- Swap to ON DELETE CASCADE if you'd rather wipe a user's messages entirely.
  CONSTRAINT fk_messages_sender
    FOREIGN KEY (sender_id) REFERENCES users (id)
    ON DELETE SET NULL
) ENGINE=InnoDB;