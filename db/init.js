// db/init.js
// One-time setup script: connect to MySQL (no DB selected yet), then run
// schema.sql which CREATE DATABASE IF NOT EXISTS chat_app, USE chat_app,
// and CREATE TABLEs. Run with: node db/init.js

require('dotenv').config();
const fs = require('fs/promises');
const path = require('path');
const mysql = require('mysql2/promise');

async function init() {
  // Connect WITHOUT a database — it doesn't exist yet. Same credentials as .env.
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    // multipleStatements lets us run the whole .sql file (many statements) in one call.
    // Safe here because the SQL is a local trusted file, not user input.
    multipleStatements: true,
  });

  // Read schema.sql relative to this file, so it works from any cwd
  const schemaPath = path.join(__dirname, 'schema.sql');
  const schema = await fs.readFile(schemaPath, 'utf8');

  // Executing the schema runs CREATE DATABASE / USE / CREATE TABLE all on
  // this single connection, so the USE chat_app sticks for the table creates.
  await conn.query(schema);

  console.log('Database "chat_app" ready with all tables.');

  await conn.end();
}

init().catch((err) => {
  console.error('Init failed:', err.message);
  process.exit(1); // exit non-zero so scripts/CI can detect failure
});
