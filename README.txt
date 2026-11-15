========================================================================
INSTANT MESSAGING APP - PROJECT NOTES
A learning project for backend engineering (Node + Express + Socket.IO + MySQL)
Last updated: 2026-11-06
========================================================================

CONTENTS
  1. Project overview
  2. Tech stack
  3. Engineering decisions (what we chose, why, what it costs)
  4. System architecture
       4.1 File structure
       4.2 Big picture
       4.3 Request flow (HTTP)
       4.4 Realtime flow (Socket.IO)
       4.5 Layers: textbook vs this project
       4.6 Data model, endpoints, socket events
  5. Backend essentials (the critical things, taught simply)
  6. How to run it
  7. Verification checklist
  8. Known limitations and next steps
  9. Build log (what each phase taught, bugs found)
 10. Glossary


========================================================================
1. PROJECT OVERVIEW
========================================================================

Goal: learn how real-time backends work by building a small chat app.
Rule: stay focused on the instructive parts. No frameworks on the front
end, no extras that repeat the same idea.

Features that work today:
  - Register, login, logout (password hashing + server-side sessions)
  - 1-on-1 direct messages (DMs), live delivery, saved history
  - Conversation list with unread counts
  - Group rooms: create, join by ID, leave, delete (creator only)
  - Live updates over WebSockets (Socket.IO), multiple tabs per user

Out of scope on purpose: file uploads, emoji pickers, end-to-end encryption.


========================================================================
2. TECH STACK
========================================================================

  Part              Choice                 What it does here
  ----------------  ---------------------  ------------------------------
  Runtime           Node.js (CommonJS)     Runs the server (JavaScript)
  Web framework     Express ^5.3           HTTP routes + middleware
  Realtime          Socket.IO ^4.8         WebSocket events with rooms,
                                           reconnects and a handshake
  Database          MySQL 8 (InnoDB)       Stores users, chats, messages
  DB driver         mysql2 ^3.24           Connection pool, promises
  Sessions          express-session ^1.19  Login state in a cookie
  Password hashing  bcryptjs ^3            Safe password storage
  Config            dotenv ^18             Reads .env into process.env
  Front end         Vanilla HTML/CSS/JS    One page: public/index.html

Developed on MySQL 8; the schema and all features were also verified on
MariaDB 10.11 (the two behave the same for everything used here).


========================================================================
3. ENGINEERING DECISIONS
========================================================================

Format: DECISION - why - what it costs.

3.1 Socket.IO instead of the raw "ws" library
    Why: gives events, rooms, automatic reconnect and a handshake hook
         for authentication, so you learn the concepts faster.
    Cost: hides some of the raw WebSocket protocol (study "ws" later).

3.2 MySQL (relational) instead of a NoSQL store
    Why: chat data is relational. Users belong to many conversations and
         conversations hold many users (many-to-many). Foreign keys and
         constraints let the database protect the data.
    Cost: you must design a schema and write SQL (which is the lesson).

3.3 Vanilla JavaScript front end
    Why: keeps attention on backend concepts, not framework features.
    Cost: all UI logic sits in one inline script with shared variables
         (me, socket, activeConv). Fine now, hard to grow.

3.4 Server-side sessions (cookie) instead of JWT
    Why: simplest to understand, and logout really works because the
         server deletes the session. The cookie is httpOnly, so page
         JavaScript cannot read it.
    Cost: sessions live in memory (MemoryStore). Restarting the server
         logs everyone out, and it will not work across 2 server copies.
    Detail: ONE shared session middleware (lib/session.js) is used by both
         Express and Socket.IO, so the login cookie is also valid in the
         socket handshake.

3.5 bcrypt for passwords (cost 10), with a dummy hash on unknown users
    Why: bcrypt is slow on purpose, which makes guessing attacks costly.
         Comparing against a dummy hash when the username does not exist
         makes login take the same time either way, so attackers cannot
         learn which usernames exist. Both wrong-user and wrong-password
         return the same message: "Invalid credentials".

3.6 One "conversations" table for both DMs and rooms, plus a
    "participants" join table
    Why: a DM is just a conversation with 2 members, a room is one with N
         members. One model, no duplicated code. A CHECK constraint says
         rooms must have a name and DMs must not.
    Cost: some queries must handle both types (see the join fan-out bug
         in section 10).

3.7 Connection pool (db/index.js) for the server, single connection for
    init.js
    Why: a server handles many requests at once, so it borrows and returns
         connections. init.js runs once and needs "USE chat_app" to stick,
         so it uses a single connection.

3.8 Parameterized queries everywhere (the ? placeholders)
    Why: user input can never become part of the SQL text, which blocks
         SQL injection.

3.9 Transactions when one action needs several writes
    Why: creating a room inserts a conversation row AND a membership row.
         A transaction makes both succeed or both undo (db: beginTransaction
         / commit / rollback).

3.10 REST for "ask and answer", WebSockets for "push live"
    Why: history, lists, create, leave, delete are normal requests. Message
         delivery uses the open socket so the other user sees it instantly.
    Order for every message: validate -> check membership -> SAVE to DB ->
         then push to online members. If the push fails, the message is
         still safe in the database.

3.11 In-memory registry userSockets: Map<userId, Set<socketId>>
    Why: lets the server find every open tab of a user to push messages.
         A Set per user supports multiple tabs and devices.
    Cost: lives in one process. With 2 server copies, a message handled by
         copy A never reaches a socket on copy B (Phase 7 shows this and
         fixes it with Redis).

3.12 Unread counts use participants.last_read_at (TIMESTAMP(3))
    Why: simple. A message is "unread" if it is newer than last_read_at
         and not sent by you. Milliseconds (3) are needed because
         messages.created_at has milliseconds too.
    Alternative: store last_read_message_id and compare ids (no clocks).

3.13 Foreign key delete rules chosen on purpose
    - Delete a conversation -> CASCADE its participants and messages.
    - Delete a user -> their messages stay (sender becomes NULL) so other
      people's history is not torn apart.
    - Delete a room creator's account -> room stays, created_by -> NULL.

3.14 Authorization is checked on the server, every time
    Why: the browser can be changed by the user. Every route and socket
         event checks "are you a member / the owner?" itself (403 if not).

3.15 Room ownership rules (added 2026-11-06)
    - conversations.created_by remembers who made the room.
    - Only the creator can delete it. Everyone else can leave.
    - The creator cannot leave: they must delete. Otherwise a room could
      end up with an owner who cannot see it and nobody able to delete it.

3.16 Flat structure: no controller/service/model layers (yet)
    Why: for under 800 lines of server code, extra layers would hide the
         learning. Each route file holds the whole story top to bottom.
    Cost: routes mix HTTP handling, business rules and SQL. Section 4.5
         shows exactly how it would be split when the project grows.

3.17 Secrets live in .env (never committed)
    .env holds the DB password and the session secret. .gitignore lists it.
    Do not share a zip that contains .env.


========================================================================
4. SYSTEM ARCHITECTURE
========================================================================

4.1 FILE STRUCTURE
------------------------------------------------------------------------

  instant-messaging/
  |-- server.js              Entry point: builds the app, wires everything
  |-- .env                   Secrets and config (not committed)
  |-- package.json           Dependencies
  |-- lib/
  |     `-- session.js       ONE shared session middleware (Express+Socket)
  |-- middleware/
  |     `-- requireAuth.js   Gatekeeper: 401 unless logged in
  |-- routes/                HTTP endpoints (handler + rules + SQL)
  |     |-- auth.js          /auth: register, login, logout, me
  |     |-- conversations.js /conversations: list, DM, history, mark read
  |     `-- rooms.js         /rooms: create, join, leave, delete, members
  |-- socket/
  |     `-- index.js         Socket.IO: handshake auth, registry, events
  |-- db/
  |     |-- index.js         The connection pool (used by all routes)
  |     |-- init.js          One-time setup: runs schema.sql (DROPS tables!)
  |     |-- schema.sql       Tables, keys, constraints
  |     `-- add_room_creator.js  One-time migration for an existing DB
  `-- public/
        `-- index.html       The whole front end

4.2 BIG PICTURE
------------------------------------------------------------------------

  Browser (public/index.html)
     |                                   |
     | HTTP (fetch)                      | WebSocket (Socket.IO)
     v                                   v
  +-----------------------------------------------------------+
  |  Node process (server.js)                                 |
  |   Express app  --------------+---  Socket.IO server       |
  |   (routes/, middleware/)     |     (socket/index.js)      |
  |                              |                            |
  |        shared: lib/session.js (same login for both)      |
  |        shared: userSockets registry (who is online)       |
  +------------------------------+----------------------------+
                                 |
                                 | SQL over TCP (port 3306)
                                 v
                    db/index.js (connection pool)
                                 |
                                 v
                        MySQL database "chat_app"
                  users / conversations / participants / messages

4.3 REQUEST FLOW (HTTP)
------------------------------------------------------------------------

The path every REST request takes, with the file where each step lives:

  Request
    |
    v
  server.js            app.use(express.json())  -> parses the JSON body
    |                  app.use(sessionMiddleware) -> loads req.session from
    |                                               the cookie
    |                  app.use(express.static)   -> serves public/ files
    v
  ROUTER               app.use('/rooms', roomsRouter)
    |                  picks the router by URL prefix, then the route by
    |                  method + path (e.g. DELETE /:id)
    v
  MIDDLEWARE           router.use(requireAuth)   (middleware/requireAuth.js)
    |                  no session -> 401, handler never runs
    v
  HANDLER              routes/rooms.js
    |                  [controller job]  read req.params / req.body
    |                  [validation]      is the id a positive integer?
    |                  [business rules]  room exists? are you the creator?
    |                  [model job]       SQL via the pool, with ? params
    v
  DATABASE             db/index.js pool -> MySQL
    |
    v
  Response             res.status(...).json(...)  (and in a catch block:
                       log the error, return 500)

Worked example: DELETE /rooms/7
  1. express.json + session run; req.session.userId is set from the cookie.
  2. The '/rooms' router matches; requireAuth sees a userId, calls next().
  3. Handler: id valid? SELECT the room (404 if missing or it is a DM).
  4. Rule: created_by must equal the session user, else 403.
  5. SELECT the members (before they vanish), then DELETE the conversation.
     MySQL cascades: participants and messages rows are removed too.
  6. Notify each member's open sockets: emit 'room_deleted'.
  7. Respond 200 { ok: true }.

4.4 REALTIME FLOW (Socket.IO)
------------------------------------------------------------------------

Connecting (socket/index.js):

  Browser calls io() -> handshake request carries the session cookie
    -> io.engine.use(sessionMiddleware)   loads the session
    -> io.use(...)                        no userId in session? reject
                                          ("unauthorized"). Otherwise store
                                          socket.userId, socket.username
    -> 'connection' event                 add socket.id to
                                          userSockets[userId]
  On 'disconnect': remove it; delete the Set when it becomes empty.

Sending a message (event 'send_message'):

  Sender tab
    -> validate payload (id is a positive integer, body is a string,
       1..1000 chars after trim)
    -> authorize: SELECT from participants (are you a member?)
    -> persist: INSERT INTO messages
    -> find all members of the conversation (SELECT participants)
    -> for each member, for each socket id in userSockets: emit
       'new_message' (this also reaches the sender's other tabs)

Note: Socket.IO rooms (socket.join / leave) are set up by join_room and
leave_room, but delivery today goes through the userSockets registry plus
the participants table. The two are separate systems. Using io.to(room) for
delivery is a possible refactor.

4.5 LAYERS: TEXTBOOK VS THIS PROJECT
------------------------------------------------------------------------

The common layered flow is:

  route -> middleware -> controller -> service -> model -> database

This project is intentionally flatter. Here is how they map:

  Layer        Job                          Where it lives today
  -----------  ---------------------------  ------------------------------
  route        URL + method -> handler      server.js (app.use mounts) and
                                            router.get/post/delete lines
  middleware   shared checks before the     lib/session.js, express.json,
               handler                      middleware/requireAuth.js
  controller   read the request, send the   top and bottom of each handler
               response                     in routes/*.js
  service      business rules ("only the    middle of each handler in
               creator can delete")         routes/*.js
  model        the SQL for one table        pool.query(...) calls inside
                                            the handlers
  database     stores the data              MySQL via db/index.js

If it grows, split like this (example: delete room):

  routes/rooms.js          router.delete('/:id', requireAuth, roomController.remove)
  controllers/roomController.js
        remove(req,res): read id -> call service -> map result to 200/403/404
  services/roomService.js
        deleteRoom(userId, roomId): find room, check creator, notify, delete
  models/roomModel.js
        findById(id), getMemberIds(id), deleteById(id)  (only SQL)

Benefit: the rules can be tested without HTTP and the SQL lives in one
place. Do this when files get long, not before.

4.6 DATA MODEL, ENDPOINTS, SOCKET EVENTS
------------------------------------------------------------------------

Tables:

  users          id, username (unique), password_hash, created_at
  conversations  id, type ('dm'|'room'), name (rooms only), created_at,
                 created_by -> users.id (SET NULL)
  participants   conversation_id + user_id (together the primary key),
                 last_read_at          both -> CASCADE
  messages       id, conversation_id (CASCADE), sender_id (SET NULL),
                 body, created_at (milliseconds)

  users 1---* participants *---1 conversations 1---* messages
  users 1---* messages (as sender)

REST endpoints (all except register, login, health need a login):

  POST   /auth/register          create account + log in         201/400/409
  POST   /auth/login             log in                          200/401
  POST   /auth/logout            destroy session, close sockets  200
  GET    /auth/me                who am I                        200/401
  GET    /health                 server + database alive?        200/500
  GET    /conversations          my chats + last message + unread
  POST   /conversations/dm       get or create a DM by username
  GET    /conversations/:id/messages   history (members only)    200/403
  POST   /conversations/:id/read       mark as read
  GET    /rooms                  rooms I belong to
  POST   /rooms                  create a room (I become creator) 201
  POST   /rooms/:id/join         join a room by ID
  POST   /rooms/:id/leave        leave (creator gets 400)
  DELETE /rooms/:id              delete (creator only; 403 otherwise)
  GET    /rooms/:id/members      list members

Socket events:

  client -> server:  send_message, join_room, leave_room, ping
  server -> client:  new_message, joined_room, room_deleted,
                     error_message, pong


========================================================================
5. BACKEND ESSENTIALS (FOR PEOPLE LEARNING BACKEND ENGINEERING)
========================================================================

Each lesson is short, with where to see it in this project.

5.1 What a backend is
    A program that waits for requests, applies rules, talks to a database
    and sends answers back. The browser is untrusted. The backend decides
    what is allowed. (See: the whole of server.js and routes/.)

5.2 HTTP in 60 seconds
    A request has a method (GET read, POST create/act, PUT/PATCH change,
    DELETE remove), a path, headers and an optional body. The response has a
    status code and a body. Codes to know:
      200 OK    201 created    400 bad input    401 not logged in
      403 logged in but not allowed    404 not found    409 conflict
      500 server bug
    401 vs 403 is a classic: 401 = "who are you?", 403 = "I know you, no".

5.3 REST API design
    Think in nouns (resources): /rooms, /rooms/7/members. Let the method
    be the verb. Return proper status codes and a JSON error message like
    { "error": "room not found" }. (See: routes/rooms.js.)

5.4 Middleware
    A function that runs before your handler and can stop the request
    (res.status(401)...) or continue with next(). ORDER MATTERS: the
    session middleware must come before routes that read req.session.
    (See: server.js order, middleware/requireAuth.js.)

5.5 Authentication vs authorization
    Authentication = proving who you are (login). Authorization = what
    you may do (are you a member? the owner?). Do both on the server,
    every time. (See: requireAuth for the first, the participants and
    created_by checks for the second.)

5.6 Sessions and cookies
    After login the server stores { userId } in a session and gives the
    browser a cookie holding only a random session ID. Each request sends
    the cookie back and the server looks up the session. httpOnly means
    page JavaScript cannot read the cookie. Logout = delete the session.

5.7 Never store plain passwords
    Hash with bcrypt (slow and salted). You can verify a password but
    never recover it. Never log passwords. Same error for "no such user"
    and "wrong password". (See: routes/auth.js.)

5.8 Relational database basics
    - Table = rows and columns. Primary key = unique row ID.
    - Foreign key = a column pointing at another table's row; the database
      refuses broken links.
    - Many-to-many needs a join table (participants).
    - Constraints (UNIQUE, NOT NULL, CHECK) make the database enforce your
      rules even when code has a bug.
    - Index = a lookup shortcut; add them for columns you filter on.
    - ON DELETE CASCADE / SET NULL decides what happens to related rows.
    (See: db/schema.sql.)

5.9 Joins and the fan-out trap
    JOIN combines rows from two tables. If one parent row matches several
    child rows, the parent repeats once per match. Our room list showed a
    room several times because we joined "the other participant" and a room
    has many. Fix: only join that table for DMs. Always sanity-check row
    counts after a JOIN.

5.10 Connecting to the database
    The Node server opens TCP connections to MySQL (port 3306) using the
    host, user, password and database name from .env. Keep a pool of
    connections and lend one per query. A transaction needs ONE connection
    held from begin to commit. (See: db/index.js, routes/rooms.js POST /.)

5.11 SQL injection and parameterized queries
    Wrong:  "SELECT * FROM users WHERE id = " + req.params.id
    Right:  pool.query("SELECT * FROM users WHERE id = ?", [id])
    The ? keeps data separate from the SQL text. Every query in this
    project does it.

5.12 Transactions
    "All or nothing" for several writes. Use them whenever one action
    changes more than one row/table and a half-finished state would be
    wrong. (See: creating a room or a DM.)

5.13 Migrations vs init scripts
    init.js drops and rebuilds everything: fine for a fresh dev database,
    disastrous on real data. To change a live database, write a migration
    (ALTER TABLE ...) that is safe to run twice. (See:
    db/add_room_creator.js.)

5.14 Async/await and error handling
    Database calls and network calls are asynchronous. Always wrap them
    in try/catch and send a 500 (REST) or an error event (socket).
    Lesson learned here: an async event handler that throws, with no
    try/catch, becomes an "unhandled promise rejection" and CRASHES THE
    WHOLE SERVER. One bad message from one user would take everyone down.

5.15 Validate all input at the boundary
    Everything from the client is untrusted: types, lengths, ranges.
    Check it before using it (typeof, length limits, regex for usernames,
    "is this a positive integer?"). (See: toPositiveInt in
    socket/index.js, the register checks in routes/auth.js.)

5.16 WebSockets and Socket.IO
    HTTP is "ask, then answer". A WebSocket is a connection that stays open
    so the server can push data any time. Socket.IO adds named events,
    rooms, reconnects and a handshake where you can check the session
    before accepting the connection. Authenticate in the handshake, then
    authorize each event.

5.17 State, memory and scaling
    Anything stored in a variable (userSockets, MemoryStore sessions)
    exists in ONE process and vanishes on restart. To run several copies
    of the server you must move shared state outside (Redis for sessions
    and the Socket.IO adapter, the database for everything else). Rule of
    thumb: keep servers "stateless" and put state in a shared store.

5.18 Security checklist
    - Escape user text before putting it in the page (XSS). Use textContent
      instead of innerHTML. (We had a stored XSS in the sidebar.)
    - Parameterized SQL (injection).
    - Secrets in .env, never in git.
    - Authorize on the server, not in the browser.
    - Next level: rate limiting, regenerate the session on login, CSRF
      and cookie flags (sameSite, secure), HTTPS, keep dependencies
      patched (npm audit).

5.19 Config and environments
    Keep anything that changes between machines (ports, DB password,
    secrets) in environment variables. Provide the same names on every
    machine; never hard-code them.

5.20 Debugging and testing habits
    - Reproduce first, then fix. Read the server log and the status code.
    - Test endpoints with curl or the browser's Network tab before
      trusting the UI.
    - Test the failure cases too: not logged in, wrong user, bad input,
      a missing record, malformed data.
    - Do not trust a summary that says "fixed". Check the code or run it.
      (A fix noted as done in these notes was missing from the files.)
    - Automated tests catch regressions; this project has none yet.


========================================================================
6. HOW TO RUN IT
========================================================================

First time:
  1. Install Node.js and MySQL 8 (MySQL service running).
  2. In the project folder: npm install
  3. Create .env with: PORT, DB_HOST, DB_USER, DB_PASSWORD,
     DB_NAME=chat_app, SESSION_SECRET (a long random string).
  4. node db/init.js          (creates the database and tables; DROPS any
                               existing ones)
  5. node server.js
  6. Open http://localhost:3000  (check /health too)

Existing database from before room ownership:
  node db/add_room_creator.js     (once; do NOT run init.js)
  Rooms with several members and no known creator stay un-deletable until
  you assign one:
  UPDATE conversations SET created_by = <userId> WHERE id = <roomId>;

After code changes: stop the server (EADDRINUSE on port 3000 means an old
copy is still running), restart, hard-refresh the browser (Ctrl+F5).


========================================================================
7. VERIFICATION CHECKLIST
========================================================================

Use two browsers (or one normal + one private window) with two accounts.

  Auth
  [ ] Wrong password shows "Login failed: Invalid credentials"
  [ ] Login and logout each show a success alert
  [ ] After logout, /auth/me returns 401 and the live socket is closed
  Messages
  [ ] A DM sent in one window appears live in the other, and after refresh
  [ ] Unread badge appears, clears when you open the chat
  Rooms
  [ ] Room shows "(ID: n)" in the sidebar and header
  [ ] A second user joins by that ID and sees the history
  [ ] Member sees Leave (not Delete); creator sees Delete (not Leave)
  [ ] After leaving, you no longer receive room messages but still get DMs
  [ ] Creator deletes: the room disappears for everyone, live
  [ ] Joining a room with 3 members shows it once in the sidebar
  Robustness
  [ ] /health returns { ok: true }
  [ ] Server survives garbage socket data (it must never crash)

Checked automatically on 2026-11-06 (throwaway scripts, not saved in the
project): 34 API/socket checks and 25 page checks, all passing. Not checked
by a machine: how the sidebar bars look (needs a real browser).


========================================================================
8. KNOWN LIMITATIONS AND NEXT STEPS
========================================================================

Fine for a learning project, but know them:

  - No Join/browse list for rooms: you need the numeric ID from a friend.
  - No rate limiting on login or send_message.
  - Session is not regenerated on login (session fixation); the cookie has
    no sameSite/secure flags; no CSRF protection.
  - History has no pagination (loads every message). Also order by
    messages.id to break same-millisecond ties.
  - Sessions and the socket registry are in memory (single server only).
  - Duplicate-DM creation could race under heavy concurrent use.
  - express.static('public') depends on the working directory; prefer
    path.join(__dirname, 'public').
  - routes/conversations.js has module.exports in the middle of the file.
  - public/index.html holds all client logic in one script.
  - Dev leftovers: t5.js, err3.log, out3.log, "phase 0 part 5 & 6
    notes.txt" can be deleted or archived.
  - There are no automated tests and no npm test script.
  - The .env file must never be shared or committed.


========================================================================
9. BUILD LOG
========================================================================

Phase 0 - scaffold. Express + MySQL + schema + .env, /health proves the
          server can reach the database.
Phase 1 - auth. Register/login/logout/me, bcrypt, sessions, requireAuth.
Phase 2 - Socket.IO backbone. Session-verified handshake, userSockets
          registry (Map of Sets), ping/pong proof, a simple test page.
Phase 3 - 1-on-1 messaging. get-or-create DM (transaction), history,
          send_message: validate -> authorize -> save -> push.
Phase 4 - conversation list + unread counts (last_read_at).
Phase 5 - group rooms: create, join, leave, members.

Bugs found and the lesson in each:

  - Unread badges wrong: last_read_at had whole seconds, messages had
    milliseconds. Lesson: compare values of the same precision (now
    TIMESTAMP(3) and NOW(3)).
  - Open chat still got an unread badge from live messages. Lesson: when
    the user is looking at it, mark it read.
  - Stored XSS in the sidebar (innerHTML with message text). Lesson: build
    DOM with textContent; restrict usernames to [A-Za-z0-9_].
  - Logout left live sockets connected. Lesson: sessions and sockets are
    separate; close the sockets when you destroy the session.
  - Rooms invisible in the sidebar (INNER JOIN dropped rows with no
    "other user"). LEFT JOIN fixed it but caused the next bug.
  - Rooms listed several times (join fan-out). Fix: join the "other
    participant" only for DMs.
  - join_room crashed the server on bad input (async handler, no
    try/catch). Fix: validate with toPositiveInt + try/catch.
  - leave_room removed the tab from userSockets, which stopped all
    message delivery to that tab. Lesson: Socket.IO rooms and our own
    registry are separate.
  - /rooms/:id/leave also worked on DMs. Lesson: check the type.
  - A dependency vulnerability (body-parser, high). Fix: npm audit fix.

2026-11-06 changes:
  - Room ID shown in sidebar and chat header.
  - Leave room (members) and Delete room (creator only), with a
    created_by column, a migration, a DELETE /rooms/:id route, and a live
    'room_deleted' event.
  - Alerts for login and logout (success and failure).
  - Layout: #roomBar, #dmBar and #joinBar now share one CSS rule.
  - UI polish (public/index.html): restyled with one palette defined as CSS
    variables, sidebar action bars pinned at the bottom, chat bubbles, unread
    count as a pill, readable message times, empty states, narrow-screen
    layout. All element IDs and behaviour unchanged.
  - Correction: the join_room fix and the send_message validation recorded
    as done earlier were not actually in the code; they are now.

Files changed in that round: public/index.html, routes/rooms.js,
routes/conversations.js, socket/index.js, db/schema.sql,
db/add_room_creator.js (new).


========================================================================
10. GLOSSARY
========================================================================

  API            The set of URLs/events a server offers to clients.
  Authentication Proving who you are.   Authorization: what you may do.
  bcrypt         A deliberately slow password-hashing algorithm.
  Cascade        Deleting a parent row also deletes its child rows.
  Cookie         Small data the browser sends back with each request.
  Endpoint       One URL + method, e.g. DELETE /rooms/:id.
  Foreign key    A column that must point at an existing row elsewhere.
  Handler        The function that answers one route.
  Join table     A table linking two others (many-to-many).
  Middleware     A function that runs before the handler.
  Migration      A safe, repeatable change to an existing database.
  Pool           A set of reusable database connections.
  Session        Server-side record of "this cookie is user X".
  SQL injection  Attack that sneaks SQL through unescaped input.
  Transaction    Several database changes that succeed or fail together.
  WebSocket      A connection that stays open for two-way live data.
  XSS            Attack that runs a hacker's script in another user's page.
