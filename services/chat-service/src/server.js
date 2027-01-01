require("dotenv").config(); // must stay the very first line

const http = require("http");
const express = require("express");
const cors = require("cors");
const { attach } = require("./realtime/socket");
const bus = require("./events/bus");
const { onMemberEvent } = require("./services/memberCache");

const app = express();

app.use(cors());
app.use(express.json());

// Shows the correlation id that the gateway sends, so one action can be followed everywhere
app.use((req, res, next) => {
    const id = req.headers["x-correlation-id"] || "-";
    res.setHeader("x-correlation-id", id);
    console.log(`[${id}] ${req.method} ${req.originalUrl}`);
    next();
});

app.get("/health", (req, res) => {
    res.status(200).json({
        service: "Chat Service",
        status: "running"
    });
});

app.use("/channels", require("./routes/channels"));
app.use("/presence", require("./routes/presence"));

// Catches any error that a route did not handle
app.use((err, req, res, next) => {
    if (err.type === "entity.parse.failed") {
        return res.status(400).json({ error: "Invalid JSON body" });
    }
    console.error(err);
    res.status(500).json({ error: "Something went wrong" });
});

const PORT = process.env.PORT || 3003;

// Socket.IO needs the plain http server, Express alone is not enough
const server = http.createServer(app);
attach(server);

server.listen(PORT, () => {
    console.log(`Chat Service running on port ${PORT}`);
});

// Keep our member cache fresh from Identity's events
bus.subscribe("chat.member-events", ["member.*"], onMemberEvent);
bus.connect(); // runs in the background, the server does not wait for it