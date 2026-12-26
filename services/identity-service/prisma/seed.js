require("dotenv").config();
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");

const prisma = new PrismaClient();

async function main() {
  // The three roles. upsert = create if missing, skip if it already exists.
  for (const name of ["ADMIN", "MENTOR", "DEVELOPER"]) {
    await prisma.role.upsert({ where: { name }, update: {}, create: { name } });
  }

  // A first admin so you can log in and test admin-only routes
  const email = process.env.SEED_ADMIN_EMAIL || "admin@forge.local";
  const password = process.env.SEED_ADMIN_PASSWORD || "Admin12345";
  const admin = await prisma.user.upsert({
    where: { email },
    update: {},
    create: { name: "Forge Admin", email, password: await bcrypt.hash(password, 10) },
  });
  const adminRole = await prisma.role.findUnique({ where: { name: "ADMIN" } });
  await prisma.userRole.upsert({
    where: { userId_roleId: { userId: admin.id, roleId: adminRole.id } },
    update: {},
    create: { userId: admin.id, roleId: adminRole.id },
  });

  console.log("Seeded roles and admin:", email);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());