// Only the two fixture databases on the isolated GitHub Actions runner.
// Never read DATABASE_URL or dump row values into assertion output.
import assert from "node:assert/strict";
import pg from "pg";
import { migrate, ready } from "../services/api/db.js";

assert.equal(process.env.GITHUB_ACTIONS, "true", "CI-only restore test");
assert.ok(/^[a-f0-9]{64}$/.test(process.env.POSTGRES_PASSWORD));
const options = {
  user: "postgres",
  password: process.env.POSTGRES_PASSWORD,
  host: "127.0.0.1",
  port: 55432,
  connectionTimeoutMillis: 5000,
};
const source = new pg.Pool({ ...options, database: "gyert_ci" });
const copy = new pg.Pool({ ...options, database: "gyert_ci_restore" });

async function snapshot(pool) {
  const { rows } = await pool.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name",
  );
  const result = new Map();
  for (const { table_name: name } of rows) {
    // Include all columns, even timestamps with sub-millisecond precision,
    // and order independently of the physical layout after pg_restore.
    const {
      rows: [summary],
    } = await pool.query(`
      SELECT count(*)::int AS count,
        sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)), '[]')::text, 'UTF8')) AS digest
      FROM public.${pg.escapeIdentifier(name)} AS t
    `);
    result.set(name, summary);
  }
  return result;
}

async function compare(expected) {
  assert.ok(await ready(copy), "Restored database is not ready");
  const actual = await snapshot(copy);
  assert.deepEqual([...actual.keys()], [...expected.keys()]);
  for (const [name, table] of expected) {
    const restored = actual.get(name);
    assert.equal(restored.count, table.count, `Row count changed in ${name}`);
    assert.ok(restored.digest.equals(table.digest), `Data changed in ${name}`);
  }
}

try {
  const expected = await snapshot(source);
  for (const name of [
    "gyert_schema",
    "public_keys",
    "dialogs",
    "members",
    "read_cursors",
  ]) {
    assert.ok(expected.get(name)?.count, `Missing test fixture in ${name}`);
  }
  assert.ok(expected.get("messages")?.count >= 120, "Missing test history");
  await compare(expected);
  await migrate(copy);
  await compare(expected);
  console.log("PostgreSQL backup, restored data and migration replay verified");
} finally {
  await Promise.all([source.end(), copy.end()]);
}
