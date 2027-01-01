const express = require("express");
const { getJson, serviceHeaders } = require("../lib/proxy");

const TRACKER_URL = process.env.TRACKER_URL || "http://localhost:3002";
const CHAT_URL = process.env.CHAT_URL || "http://localhost:3003";

const router = express.Router();

// One task + whether its assignee and reviewer are online right now.
// Task comes from Tracker, presence comes from Chat, the gateway joins them.
router.get("/tasks/:identifier/view", async (req, res) => {
  let tr;
  try {
    tr = await fetch(`${TRACKER_URL}/tasks/${encodeURIComponent(req.params.identifier)}`, {
      headers: serviceHeaders(req),
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    return res
      .status(503)
      .json({ error: "Tracker service is unavailable", correlationId: req.correlationId });
  }

  // Not found, not allowed, etc: pass Tracker's answer through unchanged
  if (!tr.ok) {
    const text = await tr.text();
    const type = tr.headers.get("content-type");
    if (type) res.setHeader("content-type", type);
    return res.status(tr.status).send(text);
  }

  const task = await tr.json();
  const ids = [task.assigneeId, task.reviewerId].filter(Boolean);

  let online = null;
  const unavailable = [];
  if (ids.length > 0) {
    try {
      const p = await getJson(`${CHAT_URL}/presence?ids=${ids.join(",")}`, req);
      online = new Set(p.online);
    } catch (err) {
      console.error(`[${req.correlationId}] chat failed:`, err.message);
      unavailable.push("chat");
    }
  }

  const status = (id) => (id ? { id, online: online ? online.has(id) : null } : null);
  res.json({
    task,
    presence: { assignee: status(task.assigneeId), reviewer: status(task.reviewerId) },
    unavailable,
  });
});

module.exports = router;