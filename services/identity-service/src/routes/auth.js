const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const prisma = require("../config/prisma");
const events = require("../events/publisher");
const wrap = require("../utils/wrap");

const router = express.Router();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const withRoles = { roles: { include: { role: true } } };

router.post(
  "/register",
  wrap(async (req, res) => {
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body.password === "string" ? req.body.password : "";

    if (!name || name.length > 100) {
      return res.status(400).json({ error: "name is required (max 100 characters)" });
    }
    if (!EMAIL_RE.test(email)) {
      return res.status(400).json({ error: "a valid email is required" });
    }
    if (password.length < 8 || password.length > 72) {
      return res.status(400).json({ error: "password must be 8-72 characters" });
    }

    if (await prisma.user.findUnique({ where: { email } })) {
      return res.status(409).json({ error: "Email already registered" });
    }

    let user;
    try {
      user = await prisma.user.create({
        data: { name, email, password: await bcrypt.hash(password, 10) },
        include: withRoles,
      });
    } catch (err) {
      if (err.code === "P2002") return res.status(409).json({ error: "Email already registered" });
      throw err;
    }

    events.publish("member.created", user);
    res.status(201).json({ id: user.id, name: user.name, email: user.email });
  })
);

router.post(
  "/login",
  wrap(async (req, res) => {
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body.password === "string" ? req.body.password : "";
    if (!email || !password) {
      return res.status(400).json({ error: "email and password are required" });
    }

    const user = await prisma.user.findUnique({ where: { email }, include: withRoles });

    // Same message for "no such email" and "wrong password" on purpose
    const ok = user ? await bcrypt.compare(password, user.password) : false;
    if (!ok) return res.status(401).json({ error: "Invalid email or password" });

    if (!user.isActive) return res.status(403).json({ error: "This account is deactivated" });

    // The token only carries PLATFORM-WIDE roles (ADMIN).
    // Mentor/Developer access is per project, and the Tracker decides that.
    const platformRoles = user.roles.map((r) => r.role.name).filter((n) => n === "ADMIN");

    const token = jwt.sign(
      { sub: user.id, name: user.name, roles: platformRoles },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || "1h" }
    );

    res.json({ token, member: { id: user.id, name: user.name, roles: platformRoles } });
  })
);

module.exports = router;