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
// This is a rollback aid inside the same database. Only the tables created
// through 002 are in scope. The members view is derived from dialogs.
const legacyTables = [
  "gyert_schema",
  "users",
  "identities",
  "invites",
  "sessions",
  "dialogs",
  "messages",
  "read_cursors",
  "public_keys",
  "blocks",
  "reports",
];

async function snapshotBeforeProfiles(c) {
  // The advisory lock only serializes migrators. The old instance can still
  // serve requests, so freeze writes while leaving ordinary SELECTs available.
  await c.query("SET LOCAL lock_timeout = '4s'");
  const sources = legacyTables.map((name) => "public." + name);
  await c.query(`LOCK TABLE ${sources.join(", ")} IN SHARE MODE`);
  // A pre-existing schema without a migration record must never be reused.
  await c.query("CREATE SCHEMA gyert_before_003");
  await c.query("REVOKE ALL ON SCHEMA gyert_before_003 FROM PUBLIC");
  for (const name of legacyTables) {
    await c.query(
      `CREATE TABLE gyert_before_003.${name} AS TABLE public.${name}`,
    );
  }
  await c.query(
    "REVOKE ALL ON ALL TABLES IN SCHEMA gyert_before_003 FROM PUBLIC",
  );
  for (const name of legacyTables) {
    const source = `TABLE public.${name}`;
    const copy = `TABLE gyert_before_003.${name}`;
    const { rows } = await c.query(
      `SELECT EXISTS (${source} EXCEPT ALL ${copy})
           OR EXISTS (${copy} EXCEPT ALL ${source}) AS mismatch`,
    );
    if (rows[0]?.mismatch !== false) throw Error("database snapshot mismatch");
  }
}

export async function migrate(pool) {
  const files = (await readdir(directory))
    .filter((f) => /^\d{3}_\w+\.sql$/.test(f))
    .sort();
  if (
    !files.includes("003_profiles.sql") ||
    !files.includes("004_attachments.sql")
  )
    throw Error("missing migrations");
  return transaction(pool, async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(734851)");
    await c.query("SET LOCAL search_path TO public, pg_temp");
    await c.query(
      "CREATE TABLE IF NOT EXISTS public.gyert_schema (version text PRIMARY KEY, checksum text NOT NULL)",
    );
    const { rows } = await c.query(
      "SELECT version, checksum FROM public.gyert_schema",
    );
    const applied = new Map(
      rows.map(({ version, checksum }) => [version, checksum]),
    );
    let report;
    for (const name of files) {
      const sql = await readFile(new URL(name, directory), "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");
      if (applied.has(name)) {
        if (applied.get(name) !== checksum) throw Error("migration mismatch");
        continue;
      }
      if (name === "003_profiles.sql" && applied.size)
        await snapshotBeforeProfiles(c);
      await c.query(sql);
      if (name === "025_official.sql") {
        const {
          rows: [result],
        } = await c.query(
          "SELECT count(*)::int AS accounts,count(m.user_id)::int AS subscribed FROM identities i LEFT JOIN room_members m ON m.user_id=i.user_id AND m.room_id=(SELECT id FROM rooms WHERE verified AND kind='channel')",
        );
        console.log("Official enrollment " + JSON.stringify(result));
      }
      if (name === "024_channels.sql")
        report = (
          await c.query("SELECT current_setting('gyert.action',true) AS action")
        ).rows[0].action;
      await c.query("INSERT INTO public.gyert_schema VALUES ($1,$2)", [
        name,
        checksum,
      ]);
    }
    return report;
  });
}
export async function ready(pool) {
  const { rows } = await pool.query(
    `SELECT version FROM public.gyert_schema
       WHERE version='025_official.sql' AND to_regclass('public.saved_messages') IS NOT NULL AND to_regclass('public.key_sync') IS NOT NULL AND to_regclass('public.assistant_history') IS NOT NULL AND to_regclass('public.key_cloud') IS NOT NULL AND to_regclass('public.story_audience') IS NOT NULL AND to_regclass('public.privacy_exceptions') IS NOT NULL AND to_regclass('public.phone_books') IS NOT NULL AND to_regclass('public.feed_posts') IS NOT NULL AND to_regclass('public.provisioned_handles') IS NOT NULL AND to_regclass('public.visible_messages') IS NOT NULL AND to_regclass('public.account_numbers') IS NOT NULL AND to_regclass('public.room_bots') IS NOT NULL AND to_regclass('public.rooms') IS NOT NULL AND to_regclass('public.gifts') IS NOT NULL
         AND to_regclass('public.messages') IS NOT NULL
         AND to_regclass('public.sessions') IS NOT NULL
         AND to_regclass('public.profiles') IS NOT NULL
         AND to_regclass('public.contacts') IS NOT NULL
         AND to_regclass('public.attachments') IS NOT NULL`,
  );
  return rows.length === 1;
}
