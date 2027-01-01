const prisma = require("../config/prisma");
const hub = require("../realtime/hub");
const { peopleMap, person } = require("./memberCache");

// Finds things like CHK-142 in the text. Returns unique, uppercase keys.
const TASK_REF = /\b([A-Za-z]{2,5})-(\d{1,6})\b/g;

function extractTaskRefs(text) {
  const found = new Set();
  for (const m of text.matchAll(TASK_REF)) found.add(`${m[1].toUpperCase()}-${m[2]}`);
  return [...found].slice(0, 10);
}

// Returns the cleaned text, or null if it is empty or too long
function cleanBody(body) {
  if (typeof body !== "string") return null;
  const text = body.trim();
  return text.length >= 1 && text.length <= 4000 ? text : null;
}

// Mentions are member ids. Each one must be a known, active member.
// In a DM you can only mention the two people in it.
// Returns { mentions } or { error }.
async function checkMentions(raw, channel) {
  if (raw === undefined || raw === null) return { mentions: [] };
  if (!Array.isArray(raw) || raw.length > 10) {
    return { error: "mentions must be a list of up to 10 member ids" };
  }
  const ids = [...new Set(raw.map(String))];
  if (ids.length === 0) return { mentions: [] };

  const known = await prisma.memberCache.findMany({
    where: { memberId: { in: ids }, isActive: true },
    select: { memberId: true },
  });
  if (known.length !== ids.length) {
    return { error: "Every mentioned member must be a known, active member" };
  }

  if (channel.type === "DM") {
    const inDm = await prisma.channelMember.findMany({
      where: { channelId: channel.id, memberId: { in: ids } },
    });
    if (inDm.length !== ids.length) {
      return { error: "In a DM you can only mention the two people in it" };
    }
  }
  return { mentions: ids };
}

function publicMessage(m) {
  return {
    id: m.id,
    channelId: m.channelId,
    authorId: m.authorId,
    body: m.body,
    mentions: m.mentions || [],
    taskRefs: m.taskRefs || [],
    createdAt: m.createdAt,
  };
}

// Adds the author's name and avatar (from the cache) to each message
async function withAuthors(messages) {
  const map = await peopleMap(messages.map((m) => m.authorId));
  return messages.map((m) => ({ ...publicMessage(m), author: person(map, m.authorId) }));
}

// Tells everyone who has a read marker for this channel (except the author) that something new came.
// They may not have the channel open, this is how their unread badge can go up live.
async function notifyOthers(channel, message) {
  const readers = await prisma.channelRead.findMany({
    where: { channelId: channel.id, memberId: { not: message.authorId } },
    select: { memberId: true },
  });
  for (const r of readers) {
    hub.emitToUser(r.memberId, "unread:bump", {
      channelId: channel.id,
      type: channel.type,
      ref: channel.ref,
      messageId: message.id,
      mentioned: message.mentions.includes(r.memberId),
    });
  }
}

// Saves a message, sends it live to the room, and bumps unread badges
async function sendMessage({ channel, authorId, body, mentions = [] }) {
  const saved = await prisma.message.create({
    data: {
      channelId: channel.id,
      authorId,
      body,
      mentions,
      taskRefs: extractTaskRefs(body),
      createdAt: new Date(),
    },
  });
  const [message] = await withAuthors([saved]);
  hub.emitToChannel(channel.id, "message:new", message);
  notifyOthers(channel, message).catch((err) => console.error("notify failed:", err.message));
  return message;
}

module.exports = { cleanBody, checkMentions, publicMessage, withAuthors, sendMessage };