const crypto = require("crypto");

// Gives every request an id, passes it to the services, and logs when the request ends
module.exports = function correlation(req, res, next) {
  const incoming = req.headers["x-correlation-id"];
  const id =
    typeof incoming === "string" && /^[A-Za-z0-9-]{8,64}$/.test(incoming)
      ? incoming
      : crypto.randomUUID();

  req.correlationId = id;
  res.setHeader("x-correlation-id", id);

  const started = Date.now();
  res.on("finish", () => {
    console.log(
      `[${id}] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${Date.now() - started}ms)`
    );
  });
  next();
};