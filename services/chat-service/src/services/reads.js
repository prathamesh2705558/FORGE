const prisma = require("../config/prisma");

// Gives a read marker (lastReadAt = now) to people who do not have one yet.
// This is why history from before you opened a channel never counts as unread.
async function ensureRead(channelId, memberIds) {
  await prisma.channelRead.createMany({
    data: memberIds.map((memberId) => ({ channelId, memberId, lastReadAt: new Date() })),
    skipDuplicates: true,
  });
}

async function markRead(channelId, memberId) {
  await prisma.channelRead.upsert({
    where: { channelId_memberId: { channelId, memberId } },
    update: { lastReadAt: new Date() },
    create: { channelId, memberId, lastReadAt: new Date() },
  });
}

// Channels where someone else wrote after my marker. My own messages never count.
async function unreadFor(memberId) {
  const reads = await prisma.channelRead.findMany({
    where: { memberId },
    include: { channel: true },
    take: 200,
  });
  const counts = await Promise.all(
    reads.map((r) =>
      prisma.message.count({
        where: {
          channelId: r.channelId,
          createdAt: { gt: r.lastReadAt },
          authorId: { not: memberId },
        },
      })
    )
  );
  const items = reads
    .map((r, i) => ({
      channelId: r.channelId,
      type: r.channel.type,
      ref: r.channel.ref,
      unread: counts[i],
    }))
    .filter((x) => x.unread > 0);
  return { total: items.reduce((sum, x) => sum + x.unread, 0), items };
}

module.exports = { ensureRead, markRead, unreadFor };