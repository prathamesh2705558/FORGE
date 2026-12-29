const express = require("express");
const prisma = require("../config/prisma");
const wrap = require("../utils/wrap");
const { requireAuth, requireAdmin } = require("../middleware/auth");
const { loadProject } = require("../utils/projectAccess");
const { memberIsActive } = require("../services/identityClient");
const { peopleMap, person } = require("../services/memberCache");
const router = express.Router();
router.use(requireAuth); // every route in this file needs a valid token

// Returns an error message if the member is not allowed, or null if fine
async function checkMember(memberId, token) {
  const active = await memberIsActive(memberId, token);
  if (active === null) return { status: 503, error: "Identity service unavailable" };
  if (!active) return { status: 400, error: "Not an active member" };
  return null;
}

// ---------- Projects ----------

// Admin creates a project. The lead is added as a mentor automatically.
router.post(
  "/",
  requireAdmin,
  wrap(async (req, res) => {
    const { key, name, description, githubRepo, leadId } = req.body;

    if (typeof key !== "string" || !/^[A-Za-z]{2,5}$/.test(key)) {
      return res.status(400).json({ error: "key must be 2-5 letters" });
    }
    if (typeof name !== "string" || !name.trim() || name.length > 100) {
      return res.status(400).json({ error: "name is required (max 100 characters)" });
    }
    if (githubRepo != null && (typeof githubRepo !== "string" || githubRepo.length > 200)) {
      return res.status(400).json({ error: "githubRepo must be a short text" });
    }

    const upperKey = key.toUpperCase();
    if (await prisma.project.findUnique({ where: { key: upperKey } })) {
      return res.status(409).json({ error: "Project key already exists" });
    }

    if (leadId) {
      const problem = await checkMember(leadId, req.token);
      if (problem) return res.status(problem.status).json({ error: problem.error });
    }

    const project = await prisma.project.create({
      data: {
        key: upperKey,
        name: name.trim(),
        description: typeof description === "string" ? description : "",
        githubRepo: githubRepo || null,
        leadId: leadId || null,
        members: leadId ? { create: { memberId: leadId, role: "MENTOR" } } : undefined,
      },
    });
    res.status(201).json(project);
  })
);

// Admin sees all projects, everyone else sees only their own
router.get(
  "/",
  wrap(async (req, res) => {
    const projects = await prisma.project.findMany({
      where: req.user.isAdmin ? {} : { members: { some: { memberId: req.user.id } } },
      orderBy: { createdAt: "asc" },
    });
    res.json(projects);
  })
);

router.get(
  "/:key",
  wrap(async (req, res) => {
    const access = await loadProject(req, res);
    if (!access) return;
    res.json(access.project);
  })
);

// Mentor of the project or admin can edit it
router.patch(
  "/:key",
  wrap(async (req, res) => {
    const access = await loadProject(req, res);
    if (!access) return;
    if (!access.canManage) {
      return res.status(403).json({ error: "Only a mentor or admin can edit" });
    }

    const { name, description, githubRepo, leadId, status } = req.body;
    const data = {};

    if (name !== undefined) {
      if (typeof name !== "string" || !name.trim() || name.length > 100) {
        return res.status(400).json({ error: "name must be 1-100 characters" });
      }
      data.name = name.trim();
    }
    if (description !== undefined) data.description = String(description);
    if (githubRepo !== undefined) {
      if (githubRepo !== null && (typeof githubRepo !== "string" || githubRepo.length > 200)) {
        return res.status(400).json({ error: "githubRepo must be a short text or null" });
      }
      data.githubRepo = githubRepo;
    }
    if (status !== undefined) {
      if (!["ACTIVE", "ARCHIVED"].includes(status)) {
        return res.status(400).json({ error: "status must be ACTIVE or ARCHIVED" });
      }
      data.status = status;
    }
    if (leadId !== undefined) {
      if (leadId !== null) {
        const problem = await checkMember(leadId, req.token);
        if (problem) return res.status(problem.status).json({ error: problem.error });
      }
      data.leadId = leadId;
    }
    if (Object.keys(data).length === 0) {
      return res.status(400).json({ error: "Nothing to update" });
    }

    // A new lead is always a mentor of the project
    const updated = await prisma.$transaction(async (tx) => {
      const p = await tx.project.update({ where: { id: access.project.id }, data });
      if (data.leadId) {
        await tx.projectMember.upsert({
          where: {
            projectId_memberId_role: { projectId: p.id, memberId: data.leadId, role: "MENTOR" },
          },
          update: {},
          create: { projectId: p.id, memberId: data.leadId, role: "MENTOR" },
        });
      }
      return p;
    });
    res.json(updated);
  })
);

// ---------- Project members ----------

router.post(
  "/:key/members",
  wrap(async (req, res) => {
    const access = await loadProject(req, res);
    if (!access) return;
    if (!access.canManage) {
      return res.status(403).json({ error: "Only a mentor or admin can add members" });
    }

    const { memberId, role } = req.body;
    if (typeof memberId !== "string" || !memberId || !["MENTOR", "DEVELOPER"].includes(role)) {
      return res.status(400).json({ error: "memberId and role (MENTOR or DEVELOPER) are required" });
    }

    const problem = await checkMember(memberId, req.token);
    if (problem) return res.status(problem.status).json({ error: problem.error });

    const already = await prisma.projectMember.findUnique({
      where: {
        projectId_memberId_role: { projectId: access.project.id, memberId, role },
      },
    });
    if (already) return res.status(409).json({ error: "Already has this role in the project" });

    const created = await prisma.projectMember.create({
      data: { projectId: access.project.id, memberId, role },
    });
    res.status(201).json(created);
  })
);

router.get(
  "/:key/members",
  wrap(async (req, res) => {
    const access = await loadProject(req, res);
    if (!access) return;
    const map = await peopleMap(access.project.members.map((m) => m.memberId));
    res.json(access.project.members.map((m) => ({ ...m, member: person(map, m.memberId) })));
  })
);

router.delete(
  "/:key/members/:membershipId",
  wrap(async (req, res) => {
    const access = await loadProject(req, res);
    if (!access) return;
    if (!access.canManage) {
      return res.status(403).json({ error: "Only a mentor or admin can remove members" });
    }

    const target = access.project.members.find((m) => m.id === req.params.membershipId);
    if (!target) return res.status(404).json({ error: "Membership not found" });

    if (target.role === "MENTOR" && target.memberId === access.project.leadId) {
      return res.status(400).json({ error: "Change the project lead first" });
    }

    await prisma.projectMember.delete({ where: { id: target.id } });
    res.json({ message: "Removed" });
  })
);

// ---------- Milestones ----------

router.post(
  "/:key/milestones",
  wrap(async (req, res) => {
    const access = await loadProject(req, res);
    if (!access) return;
    if (!access.canManage) {
      return res.status(403).json({ error: "Only a mentor or admin can add milestones" });
    }

    const { name, dueDate } = req.body;
    if (typeof name !== "string" || !name.trim() || name.length > 100) {
      return res.status(400).json({ error: "name is required (max 100 characters)" });
    }
    if (!dueDate || isNaN(Date.parse(dueDate))) {
      return res.status(400).json({ error: "a valid dueDate is required (like 2027-01-31)" });
    }

    const milestone = await prisma.milestone.create({
      data: { projectId: access.project.id, name: name.trim(), dueDate: new Date(dueDate) },
    });
    res.status(201).json(milestone);
  })
);

router.get(
  "/:key/milestones",
  wrap(async (req, res) => {
    const access = await loadProject(req, res);
    if (!access) return;
    const milestones = await prisma.milestone.findMany({
      where: { projectId: access.project.id },
      orderBy: { dueDate: "asc" },
    });
    res.json(milestones);
  })
);

module.exports = router;