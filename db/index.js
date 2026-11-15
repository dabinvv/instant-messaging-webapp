// db/index.js
// Shared mysql2 POOL used by the running web server.
//
// Why a pool here (and a single connection in init.js):
// init.js runs once and needs USE chat_app to stick across its statements,
// so it uses one connection. The web server handles many concurrent requests,
// so it borrows/returns connections from a pool instead of opening a new one
// for every query.

require('dotenv').config();
const mysql = require('mysql2/promise');

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME, // pool connections are already "inside" chat_app
  waitForConnections: true,
  connectionLimit: 10, // max simultaneous connections; extra queries wait in queue
});

module.exports = pool;
