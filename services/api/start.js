import { cleanAlpha } from "./alphaCleanup.js";
import { transferNumber } from "./transfer.js";
import { provisionFounder } from "./founder.js";
import { capacityReport, purgeExpiredAttachments } from "./attachments.js";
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
  const report = await migrate(pool);
  await provisionFounder(pool, process.env);
  await transferNumber(pool, process.env.GYERT_NUMBER_TRANSFER);
  if (
    process.env.GYERT_RESERVE_NIK === "yes" &&
    process.env.RENDER_SERVICE_NAME === "gyert"
  ) {
    if (
      await cleanAlpha(pool, null, "2026-12-27T17:45:28Z", {
        hash: process.env.GYERT_NIK_HASH,
        email: process.env.GYERT_NIK_EMAIL,
      })
    )
      console.log("Account reservation committed");
  }
  if (report) {
    const {
      rows: [counts],
    } = await pool.query(`SELECT count(*)::int AS accounts,
 count(*) FILTER(WHERE u.created_at>(SELECT created_at FROM users WHERE username='nik'))::int AS since_nik,
 count(*) FILTER(WHERE u.created_at>now()-interval '24 hours')::int AS day,
 count(*) FILTER(WHERE n.number=38)::int AS has38,
 (SELECT count(*)::int FROM rooms WHERE verified) AS official,
 (SELECT count(*)::int FROM rooms JOIN users ON owner_id=users.id WHERE username='dev' AND kind='channel' AND title='Ellis Zamotti') AS personal
 FROM identities i JOIN users u ON u.id=i.user_id LEFT JOIN account_numbers n ON n.user_id=u.id`);
    console.log(
      "Gyert totals " + JSON.stringify({ ...counts, personal_action: report }),
    );
  }
  const app = await createApp(pool, process.env);
  function monitor() {
    capacityReport(pool)
      .then((stats) => console.log("Gyert capacity " + JSON.stringify(stats)))
      .catch(() => console.error("capacity check failed"));
  }
  monitor();
  const cleanup = setInterval(() => {
    monitor();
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
