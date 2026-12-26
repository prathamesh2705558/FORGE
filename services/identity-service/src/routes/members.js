const express = require("express");
const prisma = require("../config/prisma");
const events = require("../events/publisher");
const wrap = require("../utils/wrap");
const { requireAuth, requireAdmin } = require("../middleware/auth");

const router = express.Router();
const withRoles = { roles: { include: { role: true } } };

// The member's own full profile
function profile(u) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    avatarUrl: u.avatarUrl,
    isActive: u.isActive,
    roles: u.roles.map((r) => r.role.name),
    createdAt: u.createdAt,
  };
}

router.get(
  "/me",
  requireAuth,
  wrap(async (req, res) => {
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, include: withRoles });
    res.json(profile(user));
  })
);

router.patch(
  "/me",
  requireAuth,
  wrap(async (req, res) => {
    const data = {};

    if (req.body.name !== undefined) {
      const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
      if (!name || name.length > 100) {
        return res.status(400).json({ error: "name must be 1-100 characters" });
      }
      data.name = name;
    }
    if (req.body.avatarUrl !== undefined) {
      const url = req.body.avatarUrl;
      if (url === null) data.avatarUrl = null;
      else if (typeof url === "string" && /^https?:\/\//.test(url) && url.length <= 500) {
        data.avatarUrl = url;
      } else {
        return res.status(400).json({ error: "avatarUrl must be an http(s) link or null" });
      }
    }
    if (Object.keys(data).length === 0) {
      return res.status(400).json({ error: "Nothing to update (name or avatarUrl)" });
    }

    const user = await prisma.user.update({
      where: { id: req.user.id },
      data,
      include: withRoles,
    });
    events.publish("member.updated", user);
    res.json(profile(user));
  })
);

// Admin only. Must stay AFTER the /me routes.
router.patch(
  "/:id/deactivate",
  requireAuth,
  requireAdmin,
  wrap(async (req, res) => {
    if (req.params.id === req.user.id) {
      return res.status(400).json({ error: "You cannot deactivate yourself" });
    }
    const target = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!target) return res.status(404).json({ error: "Member not found" });
    if (!target.isActive) return res.json({ message: "Already deactivated" });

    const user = await prisma.user.update({
      where: { id: target.id },
      data: { isActive: false },
      include: withRoles,
    });
    events.publish("member.deactivated", user);
    res.json({ message: "Member deactivated", id: user.id });
  })
);

// Other services (the Tracker, later) use this to check a member. No email here.
router.get(
  "/:id",
  requireAuth,
  wrap(async (req, res) => {
    const user = await prisma.user.findUnique({ where: { id: req.params.id }, include: withRoles });
    if (!user) return res.status(404).json({ error: "Member not found" });
    res.json({
      id: user.id,
      name: user.name,
      avatarUrl: user.avatarUrl,
      isActive: user.isActive,
      roles: user.roles.map((r) => r.role.name),
      updatedAt: user.updatedAt,
    });
  })
);

module.exports = router;