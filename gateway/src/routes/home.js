const express = require("express");
const { getJson } = require("../lib/proxy");

const IDENTITY_URL = process.env.IDENTITY_URL || "http://localhost:3001";
const TRACKER_URL = process.env.TRACKER_URL || "http://localhost:3002";

const router = express.Router();

// One screen's worth of data: who I am (Identity) + my work (Tracker).
// If one service is down, we still return the rest and say what is missing.
router.get("/home", async (req, res) => {
  const [profile, tasks, projects] = await Promise.allSettled([
    getJson(`${IDENTITY_URL}/members/me`, req),
    getJson(`${TRACKER_URL}/tasks/my?limit=10`, req),
    getJson(`${TRACKER_URL}/projects`, req),
  ]);

  const unavailable = new Set();
  const value = (result, service) => {
    if (result.status === "fulfilled") return result.value;
    console.error(`[${req.correlationId}] ${service} failed:`, result.reason.message);
    unavailable.add(service);
    return null;
  };

  const p = value(profile, "identity");
  const t = value(tasks, "tracker");
  const pr = value(projects, "tracker");

  res.json({
    profile: p ? { id: p.id, name: p.name, avatarUrl: p.avatarUrl, roles: p.roles } : null,
    myTasks: t ? t.items : [],
    myTasksTotal: t ? t.total : 0,
    projects: pr ? pr.map((x) => ({ key: x.key, name: x.name, status: x.status })) : [],
    unavailable: [...unavailable],
  });
});

module.exports = router;