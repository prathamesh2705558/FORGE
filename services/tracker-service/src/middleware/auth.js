const jwt = require("jsonwebtoken");

function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Missing token" });

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const roles = payload.roles || [];
    req.user = { id: payload.sub, name: payload.name, roles, isAdmin: roles.includes("ADMIN") };
    req.token = token; // we pass it on when we ask Identity a question
    next();
  } catch (err) {
    res.status(401).json({ error: "Invalid or expired token" });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user.isAdmin) return res.status(403).json({ error: "Admins only" });
  next();
}

module.exports = { requireAuth, requireAdmin };