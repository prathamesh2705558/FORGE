const amqp = require("amqplib");
const crypto = require("crypto");

const EXCHANGE = "forge.events";
let channel = null;

// Connects to RabbitMQ and keeps retrying until it works
async function connect() {
 const url = process.env.RABBITMQ_URL || "amqp://forge:forge_dev@localhost:5672";
  for (;;) {
    try {
      const conn = await amqp.connect(url);
      conn.on("error", (err) => console.error("rabbitmq error:", err.message));
      conn.on("close", () => {
        channel = null;
        console.log("rabbitmq closed, reconnecting in 3s...");
        setTimeout(connect, 3000);
      });
      const ch = await conn.createChannel();
      ch.on("error", (err) => console.error("rabbitmq channel error:", err.message));
      await ch.assertExchange(EXCHANGE, "topic", { durable: true });
      channel = ch;
      console.log("connected to rabbitmq");
      return;
    } catch (err) {
      console.log("rabbitmq not ready, retrying in 3s...");
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

// Only the safe fields. Never the password, never the email.
function memberData(user) {
  return {
    id: user.id,
    name: user.name,
    avatarUrl: user.avatarUrl,
    isActive: user.isActive,
    roles: (user.roles || []).map((r) => r.role.name),
    updatedAt: user.updatedAt.toISOString(),
  };
}

// type is "member.created", "member.updated" or "member.deactivated".
// If RabbitMQ is down, the API still works, we just log that the event was missed.
function publish(type, user) {
  if (!channel) {
    console.error(`event ${type} NOT sent: rabbitmq is not connected`);
    return false;
  }
  try {
    const event = {
      eventId: crypto.randomUUID(),
      type,
      occurredAt: new Date().toISOString(),
      data: memberData(user),
    };
    channel.publish(EXCHANGE, type, Buffer.from(JSON.stringify(event)), {
      persistent: true,
      contentType: "application/json",
    });
    return true;
  } catch (err) {
    console.error(`event ${type} failed:`, err.message);
    return false;
  }
}

module.exports = { connect, publish };