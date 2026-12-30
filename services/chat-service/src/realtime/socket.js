const { Server } = require("socket.io");
const prisma = require("../config/prisma");
const hub = require("./hub");
const { verifyToken } = require("../middleware/auth");
const { checkAccess } = require("../services/channels");
const { cleanBody, sendMessage } = require("../services/messages");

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

    // Client -> server: { channelId, body }. Saves and sends to the room.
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
        const message = await sendMessage({ channelId, authorId: user.id, body });
        reply(ack, { ok: true, message });
      } catch (err) {
        console.error("message:send failed:", err.message);
        reply(ack, { ok: false, error: "Something went wrong" });
      }
    });

    socket.on("disconnect", () => {
      console.log(`socket disconnected: ${user.id}`);
    });
  });

  return io;
}

module.exports = { attach };