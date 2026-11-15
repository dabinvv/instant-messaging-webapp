// middleware/requireAuth.js
// Gatekeeper: blocks any request that isn't from a logged-in user.
// Runs BEFORE the route handler; 401 here means the handler never runs.

function requireAuth(req, res, next) {
  if (!req.session.userId) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next(); // logged in — continue to the real handler
}

module.exports = requireAuth;
