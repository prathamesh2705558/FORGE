const { io } = require("socket.io-client");

const ID = process.env.IDENTITY_URL || "http://localhost:3001";
const TR = process.env.TRACKER_URL || "http://localhost:3002";
const CH = process.env.CHAT_URL || "http://localhost:3003";

let passed = 0;
let failed = 0;

function check(name, ok, extra = "") {
  if (ok) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name} ${extra}`);
  }
}

async function call(base, method, path, body, token) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const r = await fetch(base + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await r.json();
  } catch (err) {}
  return { status: r.status, data };
}

function connect(token) {
  return new Promise((resolve, reject) => {
    const s = io(CH, { auth: { token }, transports: ["websocket"], reconnection: false });
    s.once("connect", () => resolve(s));
    s.once("connect_error", reject);
  });
}

function emitAck(socket, event, payload) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, error: "no answer (timeout)" }), 3000);
    socket.emit(event, payload, (answer) => {
      clearTimeout(timer);
      resolve(answer);
    });
  });
}

// Resolves with the event data, or null if nothing arrives in time
function waitFor(socket, event, ms = 2500) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

async function main() {
  const rnd = Math.floor(Math.random() * 1e6);

  // ---------- Setup ----------
  const admin = (await call(ID, "POST", "/auth/login", { email: "admin@forge.local", password: "Admin12345" })).data;
  const admMe = (await call(ID, "GET", "/members/me", null, admin.token)).data;

  async function newMember(prefix, name) {
    const email = `${prefix}${rnd}@test.com`;
    const reg = (await call(ID, "POST", "/auth/register", { name, email, password: "password123" })).data;
    const login = (await call(ID, "POST", "/auth/login", { email, password: "password123" })).data;
    return { id: reg.id, token: login.token };
  }
  const dev = await newMember("dev", "Dev Kumar");
  const out = await newMember("out", "Outsider");

  const key = Array.from({ length: 4 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join("");
  await call(TR, "POST", "/projects", { key, name: "Chat test", leadId: admMe.id }, admin.token);
  await call(TR, "POST", `/projects/${key}/members`, { memberId: dev.id, role: "DEVELOPER" }, admin.token);
  const task = (await call(TR, "POST", `/projects/${key}/tasks`, { title: "Chat task" }, admin.token)).data;
  const taskId = task.identifier;
  console.log(`Setup done. Project ${key}, task ${taskId}\n`);

  // ---------- REST ----------
  console.log("REST");
  let r = await call(CH, "POST", `/channels/project/${key}`, null, dev.token);
  check("developer opens the project room", r.status === 200 && r.data && r.data.id, `(status ${r.status})`);
  const projCh = r.data;

  r = await call(CH, "POST", `/channels/project/${key}`, null, null);
  check("no token is refused", r.status === 401, `(status ${r.status})`);

  r = await call(CH, "POST", `/channels/project/${key}`, null, out.token);
  check("outsider cannot open the project room", r.status === 403, `(status ${r.status})`);

  r = await call(CH, "POST", `/channels/task/${taskId}`, null, dev.token);
  check("developer opens the task thread", r.status === 200 && r.data && r.data.id, `(status ${r.status})`);
  const taskCh = r.data;

  r = await call(CH, "POST", `/channels/task/${taskId}`, null, out.token);
  check("outsider cannot open the task thread", r.status === 403, `(status ${r.status})`);

  r = await call(CH, "POST", `/channels/task/${key}-999`, null, admin.token);
  check("task that does not exist gives 404", r.status === 404, `(status ${r.status})`);

  r = await call(CH, "POST", "/channels/dm", { memberId: dev.id }, admin.token);
  check("admin opens a DM with the developer", r.status === 200 && r.data && r.data.id, `(status ${r.status})`);
  const dmCh = r.data;

  r = await call(CH, "POST", "/channels/dm", { memberId: admMe.id }, dev.token);
  check("the developer gets the same DM channel", r.status === 200 && r.data && r.data.id === dmCh.id, `(status ${r.status})`);

  r = await call(CH, "POST", "/channels/dm", { memberId: admMe.id }, admin.token);
  check("DM with yourself is refused", r.status === 400, `(status ${r.status})`);

  r = await call(CH, "POST", "/channels/dm", { memberId: "11111111-1111-1111-1111-111111111111" }, admin.token);
  check("DM with an unknown member is refused", r.status === 400, `(status ${r.status})`);

  r = await call(CH, "GET", `/channels/${dmCh.id}/messages`, null, out.token);
  check("outsider cannot read the DM", r.status === 403, `(status ${r.status})`);

  r = await call(CH, "GET", `/channels/${projCh.id}/messages`, null, out.token);
  check("outsider cannot read the project room", r.status === 403, `(status ${r.status})`);

  r = await call(CH, "GET", `/channels/${projCh.id}/messages`, null, admin.token);
  check("history of a new room is empty", r.status === 200 && r.data && r.data.items.length === 0, `(status ${r.status})`);

  // ---------- WebSocket ----------
  console.log("\nWebSocket");
  let res = await connect(null).then((s) => { s.close(); return "connected"; }).catch((e) => e.message);
  check("socket without a token is refused", res === "unauthorized", `(got: ${res})`);

  res = await connect("garbage").then((s) => { s.close(); return "connected"; }).catch((e) => e.message);
  check("socket with a fake token is refused", res === "unauthorized", `(got: ${res})`);

  const devS = await connect(dev.token);
  const admS = await connect(admin.token);
  const outS = await connect(out.token);

  let a = await emitAck(devS, "channel:join", { channelId: projCh.id });
  check("developer joins the project room", a.ok === true, JSON.stringify(a));
  a = await emitAck(admS, "channel:join", { channelId: projCh.id });
  check("admin joins the project room", a.ok === true, JSON.stringify(a));
  a = await emitAck(outS, "channel:join", { channelId: projCh.id });
  check("outsider cannot join the project room", a.ok === false, JSON.stringify(a));

  let incoming = waitFor(admS, "message:new");
  a = await emitAck(devS, "message:send", { channelId: projCh.id, body: "Hello from dev" });
  let got = await incoming;
  check("developer's message is saved (ack)", a.ok === true && a.message && a.message.id, JSON.stringify(a));
  check("admin receives it live", got && got.body === "Hello from dev" && got.authorId === dev.id, JSON.stringify(got));

  a = await emitAck(outS, "message:send", { channelId: projCh.id, body: "let me in" });
  check("outsider cannot send to the room", a.ok === false, JSON.stringify(a));
  a = await emitAck(devS, "message:send", { channelId: projCh.id, body: "   " });
  check("empty message is rejected", a.ok === false, JSON.stringify(a));
  a = await emitAck(devS, "message:send", { channelId: projCh.id, body: "x".repeat(4001) });
  check("too long message is rejected", a.ok === false, JSON.stringify(a));

  incoming = waitFor(devS, "message:new");
  r = await call(CH, "POST", `/channels/${projCh.id}/messages`, { body: "Reply from admin via REST" }, admin.token);
  got = await incoming;
  check("a message sent over REST is saved", r.status === 201, `(status ${r.status})`);
  check("developer receives the REST message live", got && got.body === "Reply from admin via REST", JSON.stringify(got));

  // ---------- History ----------
  console.log("\nHistory");
  r = await call(CH, "GET", `/channels/${projCh.id}/messages`, null, admin.token);
  check(
    "history has 2 messages, oldest first",
    r.status === 200 && r.data.items.length === 2 && r.data.items[0].body === "Hello from dev",
    JSON.stringify(r.data)
  );

  r = await call(CH, "GET", `/channels/${projCh.id}/messages?limit=1`, null, admin.token);
  const newest = r.data && r.data.items && r.data.items[0];
  check(
    "page 1 (limit 1) is the newest message and has more",
    r.status === 200 && newest && newest.body === "Reply from admin via REST" && r.data.hasMore === true,
    JSON.stringify(r.data)
  );
  r = await call(CH, "GET", `/channels/${projCh.id}/messages?limit=1&before=${r.data.nextBefore}`, null, admin.token);
  check(
    "page 2 (before=...) is the older message and has no more",
    r.status === 200 && r.data.items.length === 1 && r.data.items[0].body === "Hello from dev" && r.data.hasMore === false,
    JSON.stringify(r.data)
  );

  // ---------- Task thread and DM ----------
  console.log("\nTask thread and DM");
  a = await emitAck(devS, "channel:join", { channelId: taskCh.id });
  check("developer joins the task thread", a.ok === true, JSON.stringify(a));
  a = await emitAck(outS, "channel:join", { channelId: taskCh.id });
  check("outsider cannot join the task thread", a.ok === false, JSON.stringify(a));

  const leak = waitFor(admS, "message:new", 800);
  await emitAck(devS, "message:send", { channelId: taskCh.id, body: "task thread only" });
  check("someone who did not join the thread does not get its messages", (await leak) === null);

  a = await emitAck(outS, "channel:join", { channelId: dmCh.id });
  check("outsider cannot join someone else's DM", a.ok === false, JSON.stringify(a));

  const j1 = await emitAck(devS, "channel:join", { channelId: dmCh.id });
  const j2 = await emitAck(admS, "channel:join", { channelId: dmCh.id });
  check("both people in the DM can join", j1.ok === true && j2.ok === true, JSON.stringify([j1, j2]));

  incoming = waitFor(admS, "message:new");
  await emitAck(devS, "message:send", { channelId: dmCh.id, body: "Private hello" });
  got = await incoming;
  check("DM message arrives live", got && got.body === "Private hello" && got.channelId === dmCh.id, JSON.stringify(got));

  r = await call(CH, "GET", "/channels/dms", null, admin.token);
  check(
    "admin's DM list shows the conversation and its last message",
    r.status === 200 && Array.isArray(r.data) && r.data.some((d) => d.id === dmCh.id && d.lastMessage && d.lastMessage.body === "Private hello"),
    JSON.stringify(r.data)
  );

  console.log(`\n${passed} passed, ${failed} failed`);
  [devS, admS, outS].forEach((s) => s.close());
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error("Test could not run. Are Identity (3001), Tracker (3002) and Chat (3003) running?", e.message);
  process.exit(1);
});