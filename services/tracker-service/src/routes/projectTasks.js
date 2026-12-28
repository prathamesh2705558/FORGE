const express = require("express");
const prisma = require("../config/prisma");
const { logActivity } = require("../utils/activity");
const wrap = require("../utils/wrap");
const { requireAuth } = require("../middleware/auth");
const { loadProject } = require("../utils/projectAccess");
const {
  taskInclude, present, validateTaskFields, buildTaskWhere, pageOf,
} = require("../utils/taskHelpers");

const router = express.Router();
router.use(requireAuth);

// Mentor or admin creates a task
router.post(
  "/:key/tasks",
  wrap(async (req, res) => {
    const access = await loadProject(req, res);
    if (!access) return;
    if (!access.canManage) {
      return res.status(403).json({ error: "Only a mentor or admin can create tasks" });
    }
    if (access.project.status === "ARCHIVED") {
      return res.status(400).json({ error: "This project is archived" });
    }
    if (req.body.assigneeId !== undefined) {
      return res.status(400).json({ error: "Assign with the handoff route, not here" });
    }

    const checked = await validateTaskFields(req.body, access.project, { partial: false });
    if (checked.error) return res.status(400).json({ error: checked.error });

    const checklist = Array.isArray(req.body.checklist)
      ? req.body.checklist.map((t) => String(t).trim()).filter(Boolean).slice(0, 50)
      : [];

    // Bump the counter, create the task and log it on the timeline, all together
    const task = await prisma.$transaction(async (tx) => {
      const p = await tx.project.update({
        where: { id: access.project.id },
        data: { taskCounter: { increment: 1 } },
        select: { taskCounter: true },
      });
      const created = await tx.task.create({
        data: {
          ...checked.data,
          projectId: access.project.id,
          number: p.taskCounter,
          reporterId: req.user.id,
          checklist: { create: checklist.map((text) => ({ text })) },
        },
        include: taskInclude,
      });
      await logActivity(tx, {
        task: created,
        key: access.project.key,
        actorId: req.user.id,
        type: "TASK_CREATED",
        data: { title: created.title },
      });
      return created;
    });

    res.status(201).json(present(task, access.project.key));
  })
);

// List a project's tasks (with filters and pages)
router.get(
  "/:key/tasks",
  wrap(async (req, res) => {
    const access = await loadProject(req, res);
    if (!access) return;

    const built = buildTaskWhere(req.query);
    if (built.error) return res.status(400).json({ error: built.error });
    const { page, limit } = pageOf(req.query);

    const where = { ...built.where, projectId: access.project.id };
    const [items, total] = await Promise.all([
      prisma.task.findMany({
        where,
        orderBy: { number: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.task.count({ where }),
    ]);
    res.json({ items: items.map((t) => present(t, access.project.key)), total, page, limit });
  })
);

module.exports = router;