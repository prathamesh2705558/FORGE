const express = require("express");
const { requireAuth } = require("../middleware/auth");
const presence = require("../realtime/presence");

const router = express.Router();
router.use(requireAuth);

// GET /presence?ids=a,b,c  -> { online: [...] }. Without ids: everyone who is online.
router.get("/", (req, res) => {
  if (req.query.ids) {
    const ids = String(req.query.ids)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 100);
    return res.json({ online: presence.onlineAmong(ids) });
  }
  res.json({ online: presence.allOnline() });
});

module.exports = router;