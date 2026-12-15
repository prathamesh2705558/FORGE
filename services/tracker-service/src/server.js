
const express = require("express");
const cors = require("cors");
require("dotenv").config();

const app = express();

app.use(cors());
app.use(express.json());

app.get("/health", (req, res) => {
    res.status(200).json({
        service: "Tracker Service",
        status: "running"
    });
});

const PORT = process.env.PORT || 3002;

app.listen(PORT, () => {
    console.log(`Tracker Service running on port ${PORT}`);
});