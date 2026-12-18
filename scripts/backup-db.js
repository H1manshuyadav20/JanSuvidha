import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const databasePath = path.resolve(
  process.env.JANSUVIDHA_DB_PATH ||
    path.join(rootDirectory, "data", "jansuvidha.sqlite"),
);
const backupDirectory = path.join(path.dirname(databasePath), "backups");

if (process.platform !== "win32") process.umask(0o077);

if (!existsSync(databasePath) || !statSync(databasePath).isFile()) {
  console.error("Database file not found. Start the app once before creating a backup.");
  process.exitCode = 1;
} else {
  mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(backupDirectory, 0o700);

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(
    backupDirectory,
    `jansuvidha-${timestamp}-${randomBytes(4).toString("hex")}.sqlite`,
  );
  const database = new DatabaseSync(databasePath);

  try {
    database.prepare("VACUUM INTO ?").run(backupPath);
    if (!existsSync(backupPath) || statSync(backupPath).size === 0) {
      throw new Error("SQLite did not create a valid backup file.");
    }
    if (process.platform !== "win32") chmodSync(backupPath, 0o600);
    console.log(`Database backup created: ${backupPath}`);
  } catch (error) {
    if (existsSync(backupPath)) rmSync(backupPath);
    console.error("Database backup failed:", error.message);
    process.exitCode = 1;
  } finally {
    database.close();
  }
}
