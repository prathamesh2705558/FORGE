const prisma = require("../config/prisma");
const { logActivity } = require("../utils/activity");

// Saves a member into the cache, unless we already have newer info
async function upsertMemberCache(m) {
  const parsed = new Date(m.updatedAt);
  const incoming = isNaN(parsed) ? new Date() : parsed;

  const existing = await prisma.memberCache.findUnique({ where: { memberId: m.id } });
  if (existing && existing.updatedAt >= incoming) return false; // old or duplicate news

  const fields = {
    name: m.name,
    avatarUrl: m.avatarUrl ?? null,
    isActive: m.isActive !== false,
    updatedAt: incoming,
  };
  await prisma.memberCache.upsert({
    where: { memberId: m.id },
    create: { memberId: m.id, ...fields },
    update: fields,
  });
  return true;
}

// Looks up several members in the cache at once
async function peopleMap(ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  const rows = await prisma.memberCache.findMany({ where: { memberId: { in: unique } } });
  return new Map(
    rows.map((r) => [
      r.memberId,
      { id: r.memberId, name: r.name, avatarUrl: r.avatarUrl, isActive: r.isActive },
    ])
  );
}

// Returns the cached person, or just the id if we have not seen them yet
function person(map, id) {
  if (!id) return null;
  return map.get(id) || { id, name: null, avatarUrl: null, isActive: null };
}

// Runs every time Identity announces member.created / updated / deactivated
async function onMemberEvent(event) {
  const m = event.data;
  console.log("member event:", event.type, m.id, m.name, "active:", m.isActive);
  await upsertMemberCache(m);

  // If this member is now inactive, flag their open tasks on the timeline.
  // A person (mentor) decides who takes over, we only raise the flag.
  const cached = await prisma.memberCache.findUnique({ where: { memberId: m.id } });
  if (!cached || cached.isActive) return;

  const open = await prisma.task.findMany({
    where: { assigneeId: m.id, state: { notIn: ["DONE", "CANCELLED"] } },
    include: { project: { select: { key: true } } },
  });
  for (const task of open) {
    const already = await prisma.activity.findFirst({
      where: {
        taskId: task.id,
        type: "ASSIGNEE_DEACTIVATED",
        data: { path: ["memberId"], equals: m.id },
      },
    });
    if (already) continue;
    await logActivity(prisma, {
      task,
      key: task.project.key,
      actorId: m.id,
      type: "ASSIGNEE_DEACTIVATED",
      data: { memberId: m.id },
      internal: true, // only mentors and admins see this
    });
  }
}

module.exports = { upsertMemberCache, peopleMap, person, onMemberEvent };