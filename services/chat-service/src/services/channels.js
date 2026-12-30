const prisma = require("../config/prisma");
const peers = require("./peers");

// Finds the channel, or creates it. memberIds is only used for DMs.
async function getOrCreate(type, ref, memberIds = []) {
  try {
    return await prisma.channel.upsert({
      where: { type_ref: { type, ref } },
      update: {},
      create: {
        type,
        ref,
        members: memberIds.length
          ? { create: memberIds.map((memberId) => ({ memberId })) }
          : undefined,
      },
    });
  } catch (err) {
    // Two people created it at the same moment: just read the one that won
    if (err.code === "P2002") {
      return prisma.channel.findUnique({ where: { type_ref: { type, ref } } });
    }
    throw err;
  }
}

// Can this user use this channel? Needs { type, ref } and, for DMs, { id }.
// Returns { ok: true } or { ok: false, status, error }.
async function checkAccess(channel, user, token) {
  if (channel.type === "DM") {
    const m = await prisma.channelMember.findUnique({
      where: { channelId_memberId: { channelId: channel.id, memberId: user.id } },
    });
    return m ? { ok: true } : { ok: false, status: 403, error: "You are not part of this conversation" };
  }

  // Project rooms and task threads: Tracker decides who is a member
  const result =
    channel.type === "PROJECT"
      ? await peers.projectAccess(channel.ref, token)
      : await peers.taskAccess(channel.ref, token);

  if (result === "ok") return { ok: true };
  if (result === "forbidden") return { ok: false, status: 403, error: "You are not part of this project" };
  if (result === "missing") return { ok: false, status: 404, error: "Project or task not found" };
  return { ok: false, status: 503, error: "Tracker service unavailable, cannot check access" };
}

module.exports = { getOrCreate, checkAccess };