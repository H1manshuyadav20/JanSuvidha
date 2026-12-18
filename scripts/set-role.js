import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const databasePath =
  process.env.JANSUVIDHA_DB_PATH ||
  path.join(rootDirectory, "data", "jansuvidha.sqlite");
const [emailInput, role] = process.argv.slice(2);
const email = typeof emailInput === "string" ? emailInput.trim().toLowerCase() : "";

if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !["admin", "user"].includes(role)) {
  console.error("Usage: npm run admin:set-role -- <account-email> <admin|user>");
  process.exitCode = 1;
} else {
  const database = new DatabaseSync(databasePath);
  try {
    const user = database
      .prepare("SELECT id FROM users WHERE email = ? COLLATE NOCASE")
      .get(email);
    if (!user) {
      console.error(`No account found for ${email}. Create the account before changing its role.`);
      process.exitCode = 1;
    } else {
      database.prepare("UPDATE users SET role = ? WHERE id = ?").run(role, user.id);
      console.log(`Updated ${email} to ${role}. Sign in again to refresh the session.`);
    }
  } finally {
    database.close();
  }
}
