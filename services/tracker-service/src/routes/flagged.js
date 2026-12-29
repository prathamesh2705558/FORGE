const express = require("express");
const prisma = require("../config/prisma");
const wrap = require("../utils/wrap");
const { requireAuth } = require("../middleware/auth");
const { loadProject } = require("../utils/projectAccess");
const { present } = require("../utils/taskHelpers");

const router = express.Router();
router.use(requireAuth);

router.get(
  "/:key/flagged-tasks",
  wrap(async (req, res) => {
    const access = await loadProject(req, res);
    if (!access) return;
    if (!access.canManage) {
      return res.status(403).json({ error: "Only a mentor or admin can see flagged tasks" });
    }

    const inactive = await prisma.memberCache.findMany({
      where: { isActive: false },
      select: { memberId: true },
    });
    const tasks = await prisma.task.findMany({
      where: {
        projectId: access.project.id,
        assigneeId: { in: inactive.map((i) => i.memberId) },
        state: { notIn: ["DONE", "CANCELLED"] },
      },
    });
    res.json(tasks.map((t) => ({ ...present(t, access.project.key), flag: "ASSIGNEE_DEACTIVATED" })));
  })
);

module.exports = router;