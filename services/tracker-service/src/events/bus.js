const amqp = require("amqplib");
const crypto = require("crypto");

const EXCHANGE = "forge.events";
let channel = null;
const subscriptions = [];

// Creates the queue, connects it to the exchange, and starts listening
async function bind(ch, { queue, patterns, handler }) {
  await ch.assertQueue(queue, { durable: true });
  for (const pattern of patterns) await ch.bindQueue(queue, EXCHANGE, pattern);
  await ch.consume(queue, async (msg) => {
    if (!msg) return;
    try {
      await handler(JSON.parse(msg.content.toString()));
      ch.ack(msg); // "done, you can delete it"
    } catch (err) {
      console.error("event handler failed:", err.message);
      // First failure: try once more. Second failure: drop it.
      ch.nack(msg, false, !msg.fields.redelivered);
    }
  });
}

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
      await ch.prefetch(10);
      for (const sub of subscriptions) await bind(ch, sub);
      channel = ch;
      console.log("connected to rabbitmq");
      return;
    } catch (err) {
      console.log("rabbitmq not ready, retrying in 3s...");
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

// Call subscribe(...) BEFORE connect()
function subscribe(queue, patterns, handler) {
  subscriptions.push({ queue, patterns, handler });
}

// If RabbitMQ is down, the API still works, we just log that the event was missed
function publish(type, data) {
  if (!channel) {
    console.error(`event ${type} NOT sent: rabbitmq is not connected`);
    return false;
  }
  try {
    const event = {
      eventId: crypto.randomUUID(),
      type,
      occurredAt: new Date().toISOString(),
      data,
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

module.exports = { connect, subscribe, publish };