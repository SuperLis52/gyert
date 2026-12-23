import pg from "pg";
import { createApp } from "./app.js";
import { migrate } from "./db.js";
import { config } from "./security.js";

async function start() {
  config(process.env);
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString?.match(/^postgres(ql)?:\/\//)) throw Error();
  const pool = new pg.Pool({
    connectionString,
    max: 8,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
  });
  pool.on("error", () => console.error("database connection interrupted"));
  await migrate(pool);
  const app = await createApp(pool, process.env);
  const cleanup = setInterval(
    () =>
      pool
        .query("DELETE FROM sessions WHERE expires_at<=now()")
        .catch(() => console.error("session cleanup failed")),
    3600000,
  );
  cleanup.unref();
  async function stop() {
    clearInterval(cleanup);
    await app.close();
    await pool.end();
  }
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  await app.listen({
    host: "0.0.0.0",
    port: Number(process.env.PORT ?? 10000),
  });
  console.log("Gyert ready");
}
start().catch(() => {
  console.error(
    "Gyert startup failed: check configuration, database and migrations",
  );
  process.exit(1);
});
