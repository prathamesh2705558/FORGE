const prisma = require("../config/prisma");

const STATES = ["BACKLOG", "TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED", "DONE", "CANCELLED"];
const PRIORITIES = ["URGENT", "HIGH", "MEDIUM", "LOW"];
const TYPES = ["FEATURE", "BUG", "CHORE", "DOCS"];
// States a developer may move their OWN task into. Done and Cancelled are for mentors.
const DEV_STATES = ["TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED"];

const taskInclude = {
  checklist: { orderBy: { createdAt: "asc" } },
  blocks: { include: { blocked: { select: { number: true, title: true, state: true } } } },
  blockedBy: { include: { blocker: { select: { number: true, title: true, state: true } } } },
};

// Adds the human id (CHK-142) and tidies the dependency lists
function present(task, key) {
  const out = { ...task, identifier: `${key}-${task.number}` };
  if (task.blocks) {
    out.blocks = task.blocks.map((d) => ({
      identifier: `${key}-${d.blocked.number}`,
      title: d.blocked.title,
      state: d.blocked.state,
    }));
  }
  if (task.blockedBy) {
    out.blockedBy = task.blockedBy.map((d) => ({
      identifier: `${key}-${d.blocker.number}`,
      title: d.blocker.title,
      state: d.blocker.state,
    }));
  }
  return out;
}

// "chk-142" -> { key: "CHK", number: 142 }
function parseIdentifier(identifier) {
  const m = /^([A-Za-z]{2,5})-(\d+)$/.exec(identifier);
  return m ? { key: m[1].toUpperCase(), number: parseInt(m[2], 10) } : null;
}

// Loads a task by its human id and works out what THIS user may do with it.
// If something is wrong it sends the error itself and returns null.
async function loadTask(req, res) {
  const parsed = parseIdentifier(req.params.identifier);
  if (!parsed) {
    res.status(400).json({ error: "Bad task id, expected something like CHK-142" });
    return null;
  }
  const project = await prisma.project.findUnique({
    where: { key: parsed.key },
    include: { members: true },
  });
  const task = project
    ? await prisma.task.findUnique({
        where: { projectId_number: { projectId: project.id, number: parsed.number } },
        include: taskInclude,
      })
    : null;
  if (!task) {
    res.status(404).json({ error: "Task not found" });
    return null;
  }

  const isAdmin = req.user.isAdmin;
  const myRoles = project.members.filter((m) => m.memberId === req.user.id).map((m) => m.role);
  const isMentor = myRoles.includes("MENTOR");
  if (!isAdmin && myRoles.length === 0) {
    res.status(403).json({ error: "You are not part of this project" });
    return null;
  }
  return {
    project,
    task,
    isAdmin,
    isMentor,
    canManage: isAdmin || isMentor,
    isAssignee: task.assigneeId === req.user.id,
  };
}

// Checks the fields a mentor can set. Returns { error } or { data }.
async function validateTaskFields(b, project, { partial }) {
  const data = {};

  if (b.title !== undefined || !partial) {
    if (typeof b.title !== "string" || !b.title.trim() || b.title.length > 200) {
      return { error: "title is required (max 200 characters)" };
    }
    data.title = b.title.trim();
  }
  if (b.description !== undefined) {
    if (typeof b.description !== "string" || b.description.length > 5000) {
      return { error: "description must be text (max 5000 characters)" };
    }
    data.description = b.description;
  }
  if (b.type !== undefined) {
    if (!TYPES.includes(b.type)) return { error: `type must be one of ${TYPES.join(", ")}` };
    data.type = b.type;
  }
  if (b.priority !== undefined) {
    if (!PRIORITIES.includes(b.priority)) {
      return { error: `priority must be one of ${PRIORITIES.join(", ")}` };
    }
    data.priority = b.priority;
  }
  if (b.labels !== undefined) {
    if (!Array.isArray(b.labels) || b.labels.length > 10) {
      return { error: "labels must be a list of up to 10 items" };
    }
    data.labels = [...new Set(b.labels.map((l) => String(l).trim().toLowerCase()).filter(Boolean))];
  }
  if (b.dueDate !== undefined) {
    if (b.dueDate === null) data.dueDate = null;
    else if (isNaN(Date.parse(b.dueDate))) return { error: "dueDate is not a valid date" };
    else data.dueDate = new Date(b.dueDate);
  }
  if (b.estimate !== undefined) {
    if (b.estimate === null) data.estimate = null;
    else if (!Number.isInteger(b.estimate) || b.estimate < 0) {
      return { error: "estimate must be a whole number of hours" };
    } else data.estimate = b.estimate;
  }
  if (b.reviewerId !== undefined) {
    if (b.reviewerId === null) data.reviewerId = null;
    else if (!project.members.some((m) => m.memberId === b.reviewerId && m.role === "MENTOR")) {
      return { error: "reviewer must be a mentor of this project" };
    } else data.reviewerId = b.reviewerId;
  }
  if (b.milestoneId !== undefined) {
    if (b.milestoneId === null) data.milestoneId = null;
    else {
      const m = await prisma.milestone.findFirst({
        where: { id: String(b.milestoneId), projectId: project.id },
      });
      if (!m) return { error: "milestone not found in this project" };
      data.milestoneId = m.id;
    }
  }
  return { data };
}

// "TODO,IN_PROGRESS" -> ["TODO", "IN_PROGRESS"], or null if something is invalid
function parseList(value, allowed) {
  const items = String(value).split(",").map((s) => s.trim().toUpperCase());
  return items.every((i) => allowed.includes(i)) ? items : null;
}

// Turns ?state=TODO&label=bug into a database filter
function buildTaskWhere(q) {
  const where = {};
  if (q.state) {
    const list = parseList(q.state, STATES);
    if (!list) return { error: "Invalid state filter" };
    where.state = { in: list };
  }
  if (q.priority) {
    const list = parseList(q.priority, PRIORITIES);
    if (!list) return { error: "Invalid priority filter" };
    where.priority = { in: list };
  }
  if (q.assigneeId) where.assigneeId = String(q.assigneeId);
  if (q.label) where.labels = { has: String(q.label).trim().toLowerCase() };
  if (q.dueBefore) {
    if (isNaN(Date.parse(q.dueBefore))) return { error: "dueBefore is not a valid date" };
    where.dueDate = { lte: new Date(q.dueBefore) };
  }
  return { where };
}

function pageOf(q) {
  const page = Math.max(parseInt(q.page) || 1, 1);
  const limit = Math.min(Math.max(parseInt(q.limit) || 20, 1), 100);
  return { page, limit };
}

module.exports = {
  STATES, PRIORITIES, TYPES, DEV_STATES,
  taskInclude, present, parseIdentifier, loadTask,
  validateTaskFields, buildTaskWhere, pageOf,
};