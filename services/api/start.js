import { cleanAlpha } from "./alphaCleanup.js";
import { transferNumber } from "./transfer.js";
import { provisionFounder } from "./founder.js";
import { purgeExpiredAttachments } from "./attachments.js";
import { serviceDatabase } from "./connection.js";
import pg from "pg";
import { createApp } from "./app.js";
import { migrate } from "./db.js";
import { config } from "./security.js";

async function start() {
  config(process.env);
  const pool = new pg.Pool({
    ...serviceDatabase(process.env),
    max: 8,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
  });
  pool.on("error", () => console.error("database connection interrupted"));
  await migrate(pool);
  await provisionFounder(pool, process.env);
  await transferNumber(pool, process.env.GYERT_NUMBER_TRANSFER);
  if (
    process.env.GYERT_ALPHA_CLEANUP === "once-20261227" &&
    process.env.RENDER_SERVICE_NAME?.toLowerCase() === "gyert"
  ) {
    try {
      const done = await cleanAlpha(
        pool,
        process.env.GYERT_NUMBER_TRANSFER?.split(":")[1],
        "2026-12-27T15:16:24Z",
      );
      console.log(
        done ? "Alpha cleanup verified" : "Alpha cleanup already complete",
      );
    } catch (error) {
      const known = [
        "Registrations changed",
        "Founder mismatch",
        "Snapshot mismatch",
        "Cleanup mismatch",
      ];
      const reason = known.includes(error.message)
        ? error.message
        : /^[A-Z0-9]{5}$/.test(error.code)
          ? error.code
          : "unknown";
      console.error("Alpha stopped", reason);
      throw error;
    }
  }
  const app = await createApp(pool, process.env);
  const cleanup = setInterval(() => {
    purgeExpiredAttachments(pool).catch(() =>
      console.error("upload cleanup failed"),
    );
    pool
      .query("DELETE FROM sessions WHERE expires_at<=now()")
      .catch(() => console.error("session cleanup failed"));
  }, 3600000);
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
