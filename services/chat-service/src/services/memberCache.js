const prisma = require("../config/prisma");

const IDENTITY_URL = process.env.IDENTITY_URL || "http://localhost:3001";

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

// Someone we have never seen? Ask Identity once. If Identity is down, we try again next time.
async function cacheIfMissing(memberId, token) {
  try {
    const known = await prisma.memberCache.findUnique({ where: { memberId } });
    if (known) return;
    const r = await fetch(`${IDENTITY_URL}/members/${encodeURIComponent(memberId)}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) return;
    await upsertMemberCache(await r.json());
  } catch (err) {
    // never let a cache problem break a request
  }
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
}

module.exports = { upsertMemberCache, cacheIfMissing, peopleMap, person, onMemberEvent };