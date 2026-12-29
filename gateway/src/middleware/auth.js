const jwt = require("jsonwebtoken");

// The only two public API routes. Everything else needs a token.
const PUBLIC = new Set(["POST /api/auth/register", "POST /api/auth/login"]);

module.exports = function gatewayAuth(req, res, next) {
  if (PUBLIC.has(`${req.method} ${req.baseUrl}${req.path}`)) return next();

  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) {
    return res.status(401).json({ error: "Missing token", correlationId: req.correlationId });
  }

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    req.user = { id: payload.sub, name: payload.name, roles: payload.roles || [] };
    next();
  } catch (err) {
    res.status(401).json({ error: "Invalid or expired token", correlationId: req.correlationId });
  }
};