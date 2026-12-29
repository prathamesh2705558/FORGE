const express = require("express");
const prisma = require("../config/prisma");
const wrap = require("../utils/wrap");
const { requireAuth } = require("../middleware/auth");
const { loadTask, taskInclude, present } = require("../utils/taskHelpers");
const { logActivity } = require("../utils/activity");
const { peopleMap, person } = require("../services/memberCache");
const bus = require("../events/bus");

const router = express.Router();
router.use(requireAuth);

// ---------- Handoff ----------

// A mentor or admin gives the task to a developer, with a note.
// A person always decides the assignee, never an agent.
router.post(
  "/:identifier/handoff",
  wrap(async (req, res) => {
    const ctx = await loadTask(req, res);
    if (!ctx) return;
    if (!ctx.canManage) {
      return res.status(403).json({ error: "Only a mentor or admin can hand off tasks" });
    }

    const { assigneeId } = req.body;
    const note = typeof req.body.note === "string" ? req.body.note.trim() : "";
    if (typeof assigneeId !== "string" || !assigneeId) {
      return res.status(400).json({ error: "assigneeId is required" });
    }
    if (note.length > 1000) {
      return res.status(400).json({ error: "note is too long (max 1000 characters)" });
    }

    const isDeveloper = ctx.project.members.some(
      (m) => m.memberId === assigneeId && m.role === "DEVELOPER"
    );
    if (!isDeveloper) {
      return res.status(400).json({ error: "assignee must be a developer of this project" });
    }
    if (["DONE", "CANCELLED"].includes(ctx.task.state)) {
      return res.status(400).json({ error: "This task is closed" });
    }
    if (ctx.task.assigneeId === assigneeId) {
      return res.status(400).json({ error: "Already assigned to this developer" });
    }

    const previous = ctx.task.assigneeId;
    const movesToTodo = ctx.task.state === "BACKLOG"; // a handed-off task is ready to start

    const result = await prisma.$transaction(async (tx) => {
      const updated = await tx.task.update({
        where: { id: ctx.task.id },
        data: { assigneeId, ...(movesToTodo ? { state: "TODO" } : {}) },
        include: taskInclude,
      });
      const handoff = await tx.handoff.create({
        data: { taskId: ctx.task.id, fromId: req.user.id, toId: assigneeId, note },
      });
      await logActivity(tx, {
        task: updated,
        key: ctx.project.key,
        actorId: req.user.id,
        type: "HANDED_OFF",
        data: {
          handoffId: handoff.id,
          from: previous,
          to: assigneeId,
          note,
          state: movesToTodo ? { from: "BACKLOG", to: "TODO" } : null,
        },
      });
      return { updated, handoff };
    });

    // Tell the rest of the system. (Notifications will listen to this later.)
    bus.publish("task.handed_off", {
      taskId: ctx.task.id,
      identifier: `${ctx.project.key}-${ctx.task.number}`,
      projectKey: ctx.project.key,
      title: ctx.task.title,
      handoffId: result.handoff.id,
      fromId: req.user.id,
      toId: assigneeId,
      previousAssigneeId: previous,
      note,
    });

    res.status(201).json({
      handoff: result.handoff,
      task: present(result.updated, ctx.project.key),
    });
  })
);

// ---------- Comments ----------

router.post(
  "/:identifier/comments",
  wrap(async (req, res) => {
    const ctx = await loadTask(req, res);
    if (!ctx) return;
    if (!ctx.canManage && !ctx.isAssignee) {
      return res.status(403).json({ error: "You can only comment on tasks assigned to you" });
    }

    const body = typeof req.body.body === "string" ? req.body.body.trim() : "";
    if (!body || body.length > 5000) {
      return res.status(400).json({ error: "body is required (max 5000 characters)" });
    }

    const visibility = req.body.visibility || "PUBLIC";
    if (!["PUBLIC", "INTERNAL"].includes(visibility)) {
      return res.status(400).json({ error: "visibility must be PUBLIC or INTERNAL" });
    }
    if (visibility === "INTERNAL" && !ctx.canManage) {
      return res.status(403).json({ error: "Only a mentor or admin can write internal comments" });
    }

    // Mentions are member ids. Internal comments may only mention mentors.
    let mentions = [];
    if (req.body.mentions !== undefined) {
      if (!Array.isArray(req.body.mentions) || req.body.mentions.length > 20) {
        return res.status(400).json({ error: "mentions must be a list of up to 20 member ids" });
      }
      mentions = [...new Set(req.body.mentions.map(String))];
      const allowedRoles = visibility === "INTERNAL" ? ["MENTOR"] : ["MENTOR", "DEVELOPER"];
      const ok = mentions.every((id) =>
        ctx.project.members.some((m) => m.memberId === id && allowedRoles.includes(m.role))
      );
      if (!ok) {
        return res.status(400).json({
          error: "Every mentioned member must belong to this project (internal: mentors only)",
        });
      }
    }

    const comment = await prisma.$transaction(async (tx) => {
      const c = await tx.comment.create({
        data: { taskId: ctx.task.id, authorId: req.user.id, body, visibility, mentions },
      });
      await logActivity(tx, {
        task: ctx.task,
        key: ctx.project.key,
        actorId: req.user.id,
        type: "COMMENT_ADDED",
        data: { commentId: c.id, visibility, mentions },
        internal: visibility === "INTERNAL",
        linkSuffix: `#comment-${c.id}`,
      });
      return c;
    });

    res.status(201).json(comment);
  })
);

router.get(
  "/:identifier/comments",
  wrap(async (req, res) => {
    const ctx = await loadTask(req, res);
    if (!ctx) return;
    const comments = await prisma.comment.findMany({
      where: {
        taskId: ctx.task.id,
        ...(ctx.canManage ? {} : { visibility: "PUBLIC" }), // developers never see internal
      },
      orderBy: { createdAt: "asc" },
    });
    const map = await peopleMap(comments.map((c) => c.authorId));
    res.json(comments.map((c) => ({ ...c, author: person(map, c.authorId) })));
  })
);

// The author, or a mentor/admin, can delete a comment
router.delete(
  "/:identifier/comments/:commentId",
  wrap(async (req, res) => {
    const ctx = await loadTask(req, res);
    if (!ctx) return;

    const comment = await prisma.comment.findFirst({
      where: { id: req.params.commentId, taskId: ctx.task.id },
    });
    // A developer must not even learn that an internal comment exists
    if (!comment || (comment.visibility === "INTERNAL" && !ctx.canManage)) {
      return res.status(404).json({ error: "Comment not found" });
    }
    if (comment.authorId !== req.user.id && !ctx.canManage) {
      return res.status(403).json({ error: "You can only delete your own comments" });
    }

    await prisma.$transaction([
      prisma.comment.delete({ where: { id: comment.id } }),
      prisma.activity.deleteMany({
        where: {
          taskId: ctx.task.id,
          type: "COMMENT_ADDED",
          data: { path: ["commentId"], equals: comment.id },
        },
      }),
    ]);
    res.json({ message: "Deleted" });
  })
);

// ---------- Timeline ----------

// Oldest first. Developers never see internal entries.
router.get(
  "/:identifier/timeline",
  wrap(async (req, res) => {
    const ctx = await loadTask(req, res);
    if (!ctx) return;

    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 100);
    const where = {
      taskId: ctx.task.id,
      ...(ctx.canManage ? {} : { internal: false }),
    };

    const [items, total] = await Promise.all([
      prisma.activity.findMany({
        where,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.activity.count({ where }),
    ]);
    const map = await peopleMap(items.map((a) => a.actorId));
    res.json({
      items: items.map((a) => ({ ...a, actor: person(map, a.actorId) })),
      total,
      page,
      limit,
    });
  })
);

module.exports = router;