import { DatabaseSync } from "node:sqlite";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const SCHEMA = path.join(ROOT, "db/users-schema.sql");

export const USERS_DB_PATH =
  process.env.PLAYBILL_USERS_DB ?? path.join(ROOT, "db/playbill-users.db");

let usersDb;

export function openUsersDb(file = USERS_DB_PATH) {
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout = 60000");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(readFileSync(SCHEMA, "utf8"));
  return db;
}

export function getUsersDb() {
  if (!usersDb) {
    if (!existsSync(path.dirname(USERS_DB_PATH))) {
      mkdirSync(path.dirname(USERS_DB_PATH), { recursive: true });
    }
    usersDb = openUsersDb();
  }
  return usersDb;
}
