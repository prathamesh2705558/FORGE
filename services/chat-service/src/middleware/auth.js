const jwt = require("jsonwebtoken");
const { cacheIfMissing } = require("../services/memberCache");

// Checks a token. Returns the user, or null if the token is missing, fake or expired.
// The REST routes and the WebSocket both use this.
function verifyToken(token) {
  if (typeof token !== "string" || !token) return null;
  try {
    const p = jwt.verify(token, process.env.JWT_SECRET);
    const roles = p.roles || [];
    return { id: p.sub, name: p.name, roles, isAdmin: roles.includes("ADMIN") };
  } catch (err) {
    return null;
  }
}

function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Missing token" });

  const user = verifyToken(token);
  if (!user) return res.status(401).json({ error: "Invalid or expired token" });

  req.user = user;
  req.token = token; // we pass it on when we ask Tracker or Identity a question
  cacheIfMissing(user.id, token); // runs in the background, never blocks or fails the request
  next();
}

module.exports = { verifyToken, requireAuth };