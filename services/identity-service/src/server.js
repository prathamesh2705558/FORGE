require("dotenv").config(); // must stay the very first line

const express = require("express");
const cors = require("cors");
const events = require("./events/publisher");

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
        service: "Identity Service",
        status: "running"
    });
});

app.use("/auth", require("./routes/auth"));
app.use("/members", require("./routes/members"));

// Catches any error that a route did not handle
app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).json({ error: "Something went wrong" });
});

const PORT = process.env.PORT || 3001;

app.listen(PORT, () => {
    console.log(`Identity Service running on port ${PORT}`);
});

events.connect(); // runs in the background, the server does not wait for it