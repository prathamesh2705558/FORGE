const { Server } = require("socket.io");
const prisma = require("../config/prisma");
const hub = require("./hub");
const presence = require("./presence");
const { verifyToken } = require("../middleware/auth");
const { checkAccess } = require("../services/channels");
const { cleanBody, checkMentions, sendMessage } = require("../services/messages");
const { markRead } = require("../services/reads");
const { cacheIfMissing } = require("../services/memberCache");

function reply(ack, answer) {
  if (typeof ack === "function") ack(answer);
}

function attach(httpServer) {
  const io = new Server(httpServer, { cors: { origin: "*" } });
  hub.setIo(io);

  // Runs once when a socket tries to connect: no valid token, no connection
  io.use((socket, next) => {
    const token = socket.handshake.auth && socket.handshake.auth.token;
    const user = verifyToken(token);
    if (!user) return next(new Error("unauthorized"));
    socket.data.user = user;
    socket.data.token = token;
    next();
  });

  io.on("connection", (socket) => {
    const user = socket.data.user;
    console.log(`socket connected: ${user.id}`);

    // A personal room, so we can reach this person on every tab
    socket.join(hub.userRoom(user.id));
    cacheIfMissing(user.id, socket.data.token);

    // First socket of this member: tell everyone they are online
    if (presence.connected(user.id)) {
      io.emit("presence:update", { memberId: user.id, online: true });
    }

    // Client -> server: { channelId }. Joins the room if access is allowed.
    socket.on("channel:join", async (payload, ack) => {
      try {
        const channelId = payload && payload.channelId;
        if (typeof channelId !== "string") {
          return reply(ack, { ok: false, error: "channelId is required" });
        }
        const channel = await prisma.channel.findUnique({ where: { id: channelId } });
        if (!channel) return reply(ack, { ok: false, error: "Channel not found" });

        const access = await checkAccess(channel, user, socket.data.token);
        if (!access.ok) return reply(ack, { ok: false, error: access.error });

        await socket.join(hub.room(channel.id));
        reply(ack, { ok: true });
      } catch (err) {
        console.error("channel:join failed:", err.message);
        reply(ack, { ok: false, error: "Something went wrong" });
      }
    });

    socket.on("channel:leave", async (payload, ack) => {
      const channelId = payload && payload.channelId;
      if (typeof channelId === "string") await socket.leave(hub.room(channelId));
      reply(ack, { ok: true });
    });

    // Client -> server: { channelId }. "I have read this channel up to now."
    socket.on("channel:read", async (payload, ack) => {
      try {
        const channelId = payload && payload.channelId;
        if (typeof channelId !== "string" || !socket.rooms.has(hub.room(channelId))) {
          return reply(ack, { ok: false, error: "Join the channel first" });
        }
        await markRead(channelId, user.id);
        reply(ack, { ok: true });
      } catch (err) {
        console.error("channel:read failed:", err.message);
        reply(ack, { ok: false, error: "Something went wrong" });
      }
    });

    // Client -> server: { channelId, body, mentions? }. Saves and sends to the room.
    socket.on("message:send", async (payload, ack) => {
      try {
        const channelId = payload && payload.channelId;
        if (typeof channelId !== "string") {
          return reply(ack, { ok: false, error: "channelId is required" });
        }
        // Access was already checked when the socket joined the room
        if (!socket.rooms.has(hub.room(channelId))) {
          return reply(ack, { ok: false, error: "Join the channel first" });
        }
        const body = cleanBody(payload.body);
        if (!body) {
          return reply(ack, { ok: false, error: "body is required (1-4000 characters)" });
        }
        const channel = await prisma.channel.findUnique({ where: { id: channelId } });
        if (!channel) return reply(ack, { ok: false, error: "Channel not found" });

        const checked = await checkMentions(payload.mentions, channel);
        if (checked.error) return reply(ack, { ok: false, error: checked.error });

        const message = await sendMessage({
          channel,
          authorId: user.id,
          body,
          mentions: checked.mentions,
        });
        reply(ack, { ok: true, message });
      } catch (err) {
        console.error("message:send failed:", err.message);
        reply(ack, { ok: false, error: "Something went wrong" });
      }
    });

    // Client -> server: { channelId }. Forwarded to the OTHER people in the room.
    // Nothing is saved. (The name comes from the token, so no database call per keystroke.)
    function typing(isTyping) {
      return (payload) => {
        const channelId = payload && payload.channelId;
        if (typeof channelId !== "string" || !socket.rooms.has(hub.room(channelId))) return;
        socket.to(hub.room(channelId)).emit("typing", {
          channelId,
          memberId: user.id,
          name: user.name,
          isTyping,
        });
      };
    }
    socket.on("typing:start", typing(true));
    socket.on("typing:stop", typing(false));

    // Client -> server: { ids: [...] }. Who among these is online?
    socket.on("presence:get", (payload, ack) => {
      const ids = payload && Array.isArray(payload.ids) ? payload.ids.map(String).slice(0, 100) : [];
      reply(ack, { ok: true, online: presence.onlineAmong(ids) });
    });

    // Closing tab in the middle of typing: stop the "typing..." for everyone
    socket.on("disconnecting", () => {
      for (const r of socket.rooms) {
        if (r.startsWith("channel:")) {
          socket.to(r).emit("typing", {
            channelId: r.slice("channel:".length),
            memberId: user.id,
            name: user.name,
            isTyping: false,
          });
        }
      }
    });

    socket.on("disconnect", () => {
      console.log(`socket disconnected: ${user.id}`);
      // Last socket of this member: tell everyone they are offline
      if (presence.disconnected(user.id)) {
        io.emit("presence:update", { memberId: user.id, online: false });
      }
    });
  });

  return io;
}

module.exports = { attach };