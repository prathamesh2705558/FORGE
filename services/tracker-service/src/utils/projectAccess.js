const prisma = require("../config/prisma");

// Loads a project and works out what THIS user may do in it.
// If the project is missing or the user has no access, it sends the error
// itself and returns null, so the route just does `if (!access) return;`.
async function loadProject(req, res) {
  const project = await prisma.project.findUnique({
    where: { key: req.params.key.toUpperCase() },
    include: { members: true },
  });
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return null;
  }

  const myRoles = project.members
    .filter((m) => m.memberId === req.user.id)
    .map((m) => m.role);
  const isAdmin = req.user.isAdmin;
  const isMentor = myRoles.includes("MENTOR");

  if (!isAdmin && myRoles.length === 0) {
    res.status(403).json({ error: "You are not part of this project" });
    return null;
  }
  return { project, isAdmin, isMentor, canManage: isAdmin || isMentor };
}

module.exports = { loadProject };