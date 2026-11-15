// db/add_room_creator.js
// One-time migration for your EXISTING database. Run once: node db/add_room_creator.js
//
// Why not just re-run init.js? init.js DROPs every table first, which would wipe all your
// users and messages. A migration changes the live schema in place instead. (schema.sql is
// already updated, so a brand-new install gets the column automatically.)
//
// What it does: adds conversations.created_by (who created a room - only they may delete it).
// Safe to run twice: it checks whether the column already exists first.

require('dotenv').config();
const pool = require('./index');

async function migrate() {
  const [cols] = await pool.query(
    `SELECT 1 FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'conversations' AND COLUMN_NAME = 'created_by'`
  );

  if (cols.length === 0) {
    await pool.query(
      `ALTER TABLE conversations
         ADD COLUMN created_by BIGINT UNSIGNED NULL AFTER created_at,
         ADD CONSTRAINT fk_conversations_creator
           FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL`
    );
    console.log('Added conversations.created_by');
  } else {
    console.log('conversations.created_by already exists - skipping ALTER');
  }

  // Backfill: a room with exactly ONE member can only have been created by that member.
  // (We can't know the creator of rooms that already have several members.)
  const [filled] = await pool.query(
    `UPDATE conversations c
       JOIN (SELECT conversation_id, MIN(user_id) AS user_id
             FROM participants GROUP BY conversation_id HAVING COUNT(*) = 1) one
         ON one.conversation_id = c.id
     SET c.created_by = one.user_id
     WHERE c.type = 'room' AND c.created_by IS NULL`
  );
  console.log(`Backfilled creator for ${filled.affectedRows} single-member room(s)`);

  const [orphans] = await pool.query(
    "SELECT id, name FROM conversations WHERE type = 'room' AND created_by IS NULL"
  );
  if (orphans.length > 0) {
    console.log('These rooms have no known creator, so nobody can delete them yet:');
    for (const r of orphans) console.log(`  room ${r.id} "${r.name}"`);
    console.log('To assign an owner:  UPDATE conversations SET created_by = <userId> WHERE id = <roomId>;');
  }
}

migrate()
  .catch((err) => {
    console.error('Migration failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
