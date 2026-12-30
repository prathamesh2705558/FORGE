const express = require("express");
const prisma = require("../config/prisma");
const wrap = require("../utils/wrap");
const { requireAuth } = require("../middleware/auth");
const { getOrCreate, checkAccess } = require("../services/channels");
const { cleanBody, publicMessage, sendMessage } = require("../services/messages");
const { memberStatus } = require("../services/peers");

const router = express.Router();
router.use(requireAuth);

// ---------- Open (or create) a channel ----------

// The room of a project. Only people Tracker lets into the project get it.
router.post(
  "/project/:key",
  wrap(async (req, res) => {
    const key = String(req.params.key).toUpperCase();
    if (!/^[A-Z]{2,5}$/.test(key)) return res.status(400).json({ error: "Bad project key" });

    const access = await checkAccess({ type: "PROJECT", ref: key }, req.user, req.token);
    if (!access.ok) return res.status(access.status).json({ error: access.error });

    res.json(await getOrCreate("PROJECT", key));
  })
);

// The thread of one task, like CHK-142
router.post(
  "/task/:identifier",
  wrap(async (req, res) => {
    const identifier = String(req.params.identifier).toUpperCase();
    if (!/^[A-Z]{2,5}-\d+$/.test(identifier)) {
      return res.status(400).json({ error: "Bad task id, expected something like CHK-142" });
    }

    const access = await checkAccess({ type: "TASK", ref: identifier }, req.user, req.token);
    if (!access.ok) return res.status(access.status).json({ error: access.error });

    res.json(await getOrCreate("TASK", identifier));
  })
);

// A direct message conversation with one other member
router.post(
  "/dm",
  wrap(async (req, res) => {
    const otherId = req.body.memberId;
    if (typeof otherId !== "string" || !otherId) {
      return res.status(400).json({ error: "memberId is required" });
    }
    if (otherId === req.user.id) {
      return res.status(400).json({ error: "You cannot message yourself" });
    }

    const ref = [req.user.id, otherId].sort().join(":");

    // If the conversation already exists we do not need Identity at all
    const existing = await prisma.channel.findUnique({ where: { type_ref: { type: "DM", ref } } });
    if (existing) return res.json(existing);

    const status = await memberStatus(otherId, req.token);
    if (status === "down") return res.status(503).json({ error: "Identity service unavailable" });
    if (status !== "active") return res.status(400).json({ error: "Not an active member" });

    res.json(await getOrCreate("DM", ref, [req.user.id, otherId]));
  })
);

// My DM conversations, newest activity first
router.get(
  "/dms",
  wrap(async (req, res) => {
    const channels = await prisma.channel.findMany({
      where: { type: "DM", members: { some: { memberId: req.user.id } } },
      include: {
        members: true,
        messages: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 },
      },
    });
    const items = channels
      .map((c) => ({
        id: c.id,
        otherMemberId: c.members.find((m) => m.memberId !== req.user.id)?.memberId || null,
        lastMessage: c.messages[0] ? publicMessage(c.messages[0]) : null,
        createdAt: c.createdAt,
      }))
      .sort((a, b) => {
        const ta = new Date(a.lastMessage ? a.lastMessage.createdAt : a.createdAt);
        const tb = new Date(b.lastMessage ? b.lastMessage.createdAt : b.createdAt);
        return tb - ta;
      });
    res.json(items);
  })
);

// ---------- Messages ----------

// History. Newest page first, but each page is oldest -> newest.
// For older messages: ?before=<id of the oldest message you already have>
router.get(
  "/:id/messages",
  wrap(async (req, res) => {
    const channel = await prisma.channel.findUnique({ where: { id: req.params.id } });
    if (!channel) return res.status(404).json({ error: "Channel not found" });

    const access = await checkAccess(channel, req.user, req.token);
    if (!access.ok) return res.status(access.status).json({ error: access.error });

    const limit = Math.min(Math.max(parseInt(req.query.limit) || 30, 1), 100);

    let where = { channelId: channel.id };
    if (req.query.before) {
      const anchor = await prisma.message.findFirst({
        where: { id: String(req.query.before), channelId: channel.id },
      });
      if (!anchor) {
        return res.status(400).json({ error: "before must be a message id from this channel" });
      }
      where = {
        channelId: channel.id,
        OR: [
          { createdAt: { lt: anchor.createdAt } },
          { createdAt: anchor.createdAt, id: { lt: anchor.id } },
        ],
      };
    }

    const rows = await prisma.message.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1, // one extra, only to know if there are more
    });
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit).reverse();

    res.json({
      items: page.map(publicMessage),
      hasMore,
      nextBefore: hasMore ? page[0].id : null,
    });
  })
);

// Send a message over REST (the WebSocket way does the same thing)
router.post(
  "/:id/messages",
  wrap(async (req, res) => {
    const body = cleanBody(req.body.body);
    if (!body) {
      return res.status(400).json({ error: "body is required (1-4000 characters)" });
    }

    const channel = await prisma.channel.findUnique({ where: { id: req.params.id } });
    if (!channel) return res.status(404).json({ error: "Channel not found" });

    const access = await checkAccess(channel, req.user, req.token);
    if (!access.ok) return res.status(access.status).json({ error: access.error });

    const message = await sendMessage({ channelId: channel.id, authorId: req.user.id, body });
    res.status(201).json(message);
  })
);

module.exports = router;