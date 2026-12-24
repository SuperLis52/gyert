import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";

export async function transaction(pool, fn) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const result = await fn(c);
    await c.query("COMMIT");
    return result;
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}
const directory = new URL("../../db/migrations/", import.meta.url);
export async function migrate(pool) {
  const files = (await readdir(directory))
    .filter((f) => /^\d{3}_\w+\.sql$/.test(f))
    .sort();
  if (!files.length) throw Error("missing migrations");
  return transaction(pool, async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(734851)");
    await c.query(
      "CREATE TABLE IF NOT EXISTS gyert_schema (version text PRIMARY KEY, checksum text NOT NULL)",
    );
    for (const name of files) {
      const sql = await readFile(new URL(name, directory), "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const { rows } = await c.query(
        "SELECT checksum FROM gyert_schema WHERE version=$1",
        [name],
      );
      if (rows.length) {
        if (rows[0].checksum !== checksum) throw Error("migration mismatch");
        continue;
      }
      await c.query(sql);
      await c.query("INSERT INTO gyert_schema VALUES ($1,$2)", [
        name,
        checksum,
      ]);
    }
  });
}
export async function ready(pool) {
  const { rows } = await pool.query(
    "SELECT version FROM gyert_schema WHERE version='002_private.sql' AND to_regclass('messages') IS NOT NULL AND to_regclass('sessions') IS NOT NULL",
  );
  return rows.length === 1;
}
