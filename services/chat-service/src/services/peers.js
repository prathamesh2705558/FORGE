const { upsertMemberCache } = require("./memberCache");

const TRACKER_URL = process.env.TRACKER_URL || "http://localhost:3002";
const IDENTITY_URL = process.env.IDENTITY_URL || "http://localhost:3001";

// Asks Tracker something with the person's own token.
// "ok" = allowed, "forbidden" = not allowed, "missing" = does not exist, "down" = Tracker unreachable
async function askTracker(path, token) {
  try {
    const r = await fetch(`${TRACKER_URL}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3000),
    });
    if (r.ok) return "ok";
    if (r.status === 401 || r.status === 403) return "forbidden";
    if (r.status === 404) return "missing";
    return "down";
  } catch (err) {
    return "down";
  }
}

const projectAccess = (key, token) => askTracker(`/projects/${encodeURIComponent(key)}`, token);
const taskAccess = (identifier, token) => askTracker(`/tasks/${encodeURIComponent(identifier)}`, token);

// Asks Identity: "active", "inactive", "missing" or "down". Also refreshes the cache.
async function memberStatus(memberId, token) {
  try {
    const r = await fetch(`${IDENTITY_URL}/members/${encodeURIComponent(memberId)}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3000),
    });
    if (r.status === 404) return "missing";
    if (!r.ok) return "down";
    const data = await r.json();
    await upsertMemberCache(data).catch((err) => console.error("cache save failed:", err.message));
    return data.isActive === true ? "active" : "inactive";
  } catch (err) {
    return "down";
  }
}

module.exports = { projectAccess, taskAccess, memberStatus };