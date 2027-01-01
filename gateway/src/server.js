require("dotenv").config(); // must stay the very first line

const express = require("express");
const cors = require("cors");
const correlation = require("./middleware/correlation");
const gatewayAuth = require("./middleware/auth");
const { forward } = require("./lib/proxy");

const IDENTITY_URL = process.env.IDENTITY_URL || "http://localhost:3001";
const TRACKER_URL = process.env.TRACKER_URL || "http://localhost:3002";
const CHAT_URL = process.env.CHAT_URL || "http://localhost:3003";

const app = express();

app.use(cors({ exposedHeaders: ["x-correlation-id"] }));
app.use(correlation);
app.use(express.json());

// ---------- Public ----------

app.get("/health", (req, res) => {
  res.status(200).json({ service: "Gateway", status: "running" });
});

// Which services are up? Handy to show on demo day.
app.get("/health/services", async (req, res) => {
  const check = async (name, url) => {
    try {
      const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) });
      return [name, r.ok ? "up" : "down"];
    } catch (err) {
      return [name, "down"];
    }
  };
  const results = await Promise.all([
    check("identity", IDENTITY_URL),
    check("tracker", TRACKER_URL),
    check("chat", CHAT_URL),
  ]);
  res.json({ gateway: "up", ...Object.fromEntries(results) });
});

// ---------- API (token checked here first) ----------

app.use("/api", gatewayAuth);
app.use("/api", require("./routes/home")); // composed answers
app.use("/api", require("./routes/taskView")); // task + presence, composed

const toIdentity = forward(IDENTITY_URL, "Identity");
const toTracker = forward(TRACKER_URL, "Tracker");

app.use("/api/auth", toIdentity);
app.use("/api/members", toIdentity);
app.use("/api/projects", toTracker);
app.use("/api/tasks", toTracker);
const toChat = forward(CHAT_URL, "Chat");
app.use("/api/channels", toChat);
app.use("/api/presence", toChat);

app.use("/api", (req, res) => {
  res.status(404).json({ error: "Route not found", correlationId: req.correlationId });
});

// Catches any error that a route did not handle
app.use((err, req, res, next) => {
  if (err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Invalid JSON body", correlationId: req.correlationId });
  }
  console.error(`[${req.correlationId}]`, err);
  res.status(500).json({ error: "Something went wrong", correlationId: req.correlationId });
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`Gateway running on port ${PORT}`);
});