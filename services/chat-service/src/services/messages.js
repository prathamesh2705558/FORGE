const prisma = require("../config/prisma");
const hub = require("../realtime/hub");

// Returns the cleaned text, or null if it is empty or too long
function cleanBody(body) {
  if (typeof body !== "string") return null;
  const text = body.trim();
  return text.length >= 1 && text.length <= 4000 ? text : null;
}

function publicMessage(m) {
  return {
    id: m.id,
    channelId: m.channelId,
    authorId: m.authorId,
    body: m.body,
    createdAt: m.createdAt,
  };
}

// Saves a message, then sends it live to everyone in the channel's room
async function sendMessage({ channelId, authorId, body }) {
  const saved = await prisma.message.create({ data: { channelId, authorId, body } });
  const message = publicMessage(saved);
  hub.emitToChannel(channelId, "message:new", message);
  return message;
}

module.exports = { cleanBody, publicMessage, sendMessage };