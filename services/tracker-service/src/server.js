require("dotenv").config(); // must stay the very first line

const express = require("express");
const cors = require("cors");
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
        service: "Tracker Service",
        status: "running"
    });
});

app.use("/projects", require("./routes/projects"));
app.use("/projects", require("./routes/projectTasks"));
app.use("/projects", require("./routes/flagged"));
app.use("/tasks", require("./routes/tasks"));
app.use("/tasks", require("./routes/taskActivity"));

// Catches any error that a route did not handle
app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).json({ error: "Something went wrong" });
});

const PORT = process.env.PORT || 3002;

app.listen(PORT, () => {
    console.log(`Tracker Service running on port ${PORT}`);
});

// Listen to everything Identity says about members (member.created, .updated, .deactivated)
bus.subscribe("tracker.member-events", ["member.*"], onMemberEvent);
bus.connect(); // runs in the background, the server does not wait for it