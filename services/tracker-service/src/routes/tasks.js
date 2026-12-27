const express = require("express");
const prisma = require("../config/prisma");
const wrap = require("../utils/wrap");
const { requireAuth } = require("../middleware/auth");
const {
  STATES, DEV_STATES, taskInclude, present, parseIdentifier, loadTask,
  validateTaskFields, buildTaskWhere, pageOf,
} = require("../utils/taskHelpers");

const router = express.Router();
router.use(requireAuth);

// My Tasks: everything assigned to me, across all projects.
// Must stay ABOVE the /:identifier routes.
router.get(
  "/my",
  wrap(async (req, res) => {
    const built = buildTaskWhere(req.query);
    if (built.error) return res.status(400).json({ error: built.error });
    const { page, limit } = pageOf(req.query);

    const where = { ...built.where, assigneeId: req.user.id };
    const [items, total] = await Promise.all([
      prisma.task.findMany({
        where,
        include: { project: { select: { key: true } } },
        orderBy: { updatedAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.task.count({ where }),
    ]);
    res.json({ items: items.map((t) => present(t, t.project.key)), total, page, limit });
  })
);

// One task, with checklist and dependencies
router.get(
  "/:identifier",
  wrap(async (req, res) => {
    const ctx = await loadTask(req, res);
    if (!ctx) return;
    res.json(present(ctx.task, ctx.project.key));
  })
);

// Update a task.
// Mentors/admins can change everything except the assignee (that is the handoff, Day 6).
// A developer can only move their OWN task between a few states.
router.patch(
  "/:identifier",
  wrap(async (req, res) => {
    const ctx = await loadTask(req, res);
    if (!ctx) return;
    const { task, project, canManage, isAssignee } = ctx;

    if (req.body.assigneeId !== undefined) {
      return res.status(400).json({ error: "Assign with the handoff route, not here" });
    }

    const checked = await validateTaskFields(req.body, project, { partial: true });
    if (checked.error) return res.status(400).json({ error: checked.error });
    const data = { ...checked.data };

    if (Object.keys(data).length > 0 && !canManage) {
      return res.status(403).json({ error: "Only a mentor or admin can edit task details" });
    }

    if (req.body.state !== undefined) {
      if (!STATES.includes(req.body.state)) {
        return res.status(400).json({ error: `state must be one of ${STATES.join(", ")}` });
      }
      if (!canManage) {
        const finished = ["DONE", "CANCELLED"].includes(task.state);
        if (!isAssignee || finished || !DEV_STATES.includes(req.body.state)) {
          return res.status(403).json({
            error: "You can only move your own open tasks to Todo, In Progress, In Review or Blocked",
          });
        }
      }
      data.state = req.body.state;
    }

    if (Object.keys(data).length === 0) {
      return res.status(400).json({ error: "Nothing to update" });
    }

    const updated = await prisma.task.update({
      where: { id: task.id },
      data,
      include: taskInclude,
    });
    res.json(present(updated, project.key));
  })
);

// ---------- Checklist ----------

router.post(
  "/:identifier/checklist",
  wrap(async (req, res) => {
    const ctx = await loadTask(req, res);
    if (!ctx) return;
    if (!ctx.canManage && !ctx.isAssignee) {
      return res.status(403).json({ error: "Only a mentor, admin or the assignee can edit the checklist" });
    }
    const text = typeof req.body.text === "string" ? req.body.text.trim() : "";
    if (!text || text.length > 300) {
      return res.status(400).json({ error: "text is required (max 300 characters)" });
    }
    const item = await prisma.checklistItem.create({ data: { taskId: ctx.task.id, text } });
    res.status(201).json(item);
  })
);

router.patch(
  "/:identifier/checklist/:itemId",
  wrap(async (req, res) => {
    const ctx = await loadTask(req, res);
    if (!ctx) return;
    if (!ctx.canManage && !ctx.isAssignee) {
      return res.status(403).json({ error: "Only a mentor, admin or the assignee can edit the checklist" });
    }
    const item = ctx.task.checklist.find((i) => i.id === req.params.itemId);
    if (!item) return res.status(404).json({ error: "Checklist item not found" });

    const data = {};
    if (typeof req.body.done === "boolean") data.done = req.body.done;
    if (typeof req.body.text === "string" && req.body.text.trim()) {
      data.text = req.body.text.trim().slice(0, 300);
    }
    if (Object.keys(data).length === 0) return res.status(400).json({ error: "Nothing to update" });

    res.json(await prisma.checklistItem.update({ where: { id: item.id }, data }));
  })
);

router.delete(
  "/:identifier/checklist/:itemId",
  wrap(async (req, res) => {
    const ctx = await loadTask(req, res);
    if (!ctx) return;
    if (!ctx.canManage) {
      return res.status(403).json({ error: "Only a mentor or admin can delete checklist items" });
    }
    const item = ctx.task.checklist.find((i) => i.id === req.params.itemId);
    if (!item) return res.status(404).json({ error: "Checklist item not found" });

    await prisma.checklistItem.delete({ where: { id: item.id } });
    res.json({ message: "Deleted" });
  })
);

// ---------- Dependencies ----------

// Body: { "blockedByIdentifier": "CHK-3" } means CHK-3 blocks this task
router.post(
  "/:identifier/dependencies",
  wrap(async (req, res) => {
    const ctx = await loadTask(req, res);
    if (!ctx) return;
    if (!ctx.canManage) {
      return res.status(403).json({ error: "Only a mentor or admin can edit dependencies" });
    }

    const parsed = parseIdentifier(String(req.body.blockedByIdentifier || ""));
    if (!parsed || parsed.key !== ctx.project.key) {
      return res.status(400).json({ error: "blockedByIdentifier must be a task in the same project" });
    }
    const blocker = await prisma.task.findUnique({
      where: { projectId_number: { projectId: ctx.project.id, number: parsed.number } },
    });
    if (!blocker) return res.status(404).json({ error: "Blocking task not found" });
    if (blocker.id === ctx.task.id) {
      return res.status(400).json({ error: "A task cannot block itself" });
    }

    // Stop the simple loop: A blocks B and B blocks A
    const reverse = await prisma.taskDependency.findUnique({
      where: { blockerId_blockedId: { blockerId: ctx.task.id, blockedId: blocker.id } },
    });
    if (reverse) return res.status(400).json({ error: "That would create a loop" });

    const exists = await prisma.taskDependency.findUnique({
      where: { blockerId_blockedId: { blockerId: blocker.id, blockedId: ctx.task.id } },
    });
    if (exists) return res.status(409).json({ error: "Dependency already exists" });

    await prisma.taskDependency.create({
      data: { blockerId: blocker.id, blockedId: ctx.task.id },
    });
    const fresh = await prisma.task.findUnique({ where: { id: ctx.task.id }, include: taskInclude });
    res.status(201).json(present(fresh, ctx.project.key));
  })
);

router.delete(
  "/:identifier/dependencies/:blockerIdentifier",
  wrap(async (req, res) => {
    const ctx = await loadTask(req, res);
    if (!ctx) return;
    if (!ctx.canManage) {
      return res.status(403).json({ error: "Only a mentor or admin can edit dependencies" });
    }
    const parsed = parseIdentifier(req.params.blockerIdentifier);
    if (!parsed || parsed.key !== ctx.project.key) {
      return res.status(400).json({ error: "Bad blocker id" });
    }
    const blocker = await prisma.task.findUnique({
      where: { projectId_number: { projectId: ctx.project.id, number: parsed.number } },
    });
    if (!blocker) return res.status(404).json({ error: "Blocking task not found" });

    await prisma.taskDependency.deleteMany({
      where: { blockerId: blocker.id, blockedId: ctx.task.id },
    });
    res.json({ message: "Removed" });
  })
);

module.exports = router;