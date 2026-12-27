import { reserveNik } from "./reservation.js";
import { transaction } from "./db.js";
import { removeAccount } from "./auth.js";

// Explicit one-shot operation. No HTTP entry point. The private snapshot
// doubles as a durable completion marker. Never reactivate old sessions.
export async function cleanAlpha(pool, target, cutoff, pair = null) {
  const schema = pair ? "gyert_pair_restore" : "gyert_alpha_restore";
  return transaction(pool, async (c) => {
    await c.query("SET LOCAL search_path=public,pg_temp");
    await c.query("SET LOCAL lock_timeout='4s'");
    await c.query("SELECT pg_advisory_xact_lock(734851)");
    if (
      (
        await c.query("SELECT to_regnamespace($1) IS NOT NULL AS done", [
          schema,
        ])
      ).rows[0].done
    )
      return false;
    const tables =
      `users identities sessions invites pending_email provisioned_handles profiles contacts account_numbers account_number_aliases public_keys key_sync key_cloud verified_email phone_books privacy_exceptions dialogs messages read_cursors message_lifecycle attachments blocks reports rooms room_members room_posts room_reports assistant_history gift_claims gifts gift_activity frequency_trials stories story_audience feed_posts feed_flags feed_comments`.split(
        " ",
      );
    await c.query(
      "LOCK TABLE " + tables.join(",") + " IN SHARE ROW EXCLUSIVE MODE",
    );
    const original = await c.query(
      "SELECT user_id FROM gyert_number_backup.account_numbers WHERE number=27",
    );
    if (original.rows.length !== 1) throw Error("Founder mismatch");
    target ??= original.rows[0].user_id;
    if (target !== original.rows[0].user_id) throw Error("Founder mismatch");
    const guard =
      "SELECT 1 FROM users u JOIN identities i ON i.user_id=u.id JOIN account_numbers n ON n.user_id=u.id JOIN account_number_aliases a ON a.user_id=u.id WHERE u.username='dev' AND n.number=1 AND a.number=27 AND u.id=$1";
    if (!(await c.query(guard, [target])).rows.length)
      throw Error("Founder mismatch");
    if (
      (
        await c.query(
          "SELECT 1 FROM users JOIN identities ON user_id=id WHERE created_at > $1 LIMIT 1",
          [cutoff],
        )
      ).rows.length
    )
      throw Error("Registrations changed");
    const victims = (
      await c.query("SELECT user_id FROM identities WHERE user_id<>$1", [
        target,
      ])
    ).rows;
    await c.query(`CREATE SCHEMA ${schema}`);
    await c.query(`REVOKE ALL ON SCHEMA ${schema} FROM PUBLIC`);
    for (const table of tables) {
      if (table === "sessions") continue;
      await c.query(`CREATE TABLE ${schema}.${table} AS TABLE public.${table}`);
      const check = await c.query(
        `SELECT EXISTS((TABLE public.${table} EXCEPT ALL TABLE ${schema}.${table}) UNION ALL (TABLE ${schema}.${table} EXCEPT ALL TABLE public.${table})) AS mismatch`,
      );
      if (check.rows[0].mismatch !== false) throw Error("Snapshot mismatch");
    }
    await c.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${schema} FROM PUBLIC`);
    if (!pair)
      await c.query(
        "DELETE FROM read_cursors; DELETE FROM messages; DELETE FROM dialogs; DELETE FROM assistant_history; DELETE FROM room_posts WHERE room_id IN (SELECT id FROM rooms WHERE kind='group')",
      );
    for (const { user_id } of victims) await removeAccount(c, user_id);
    await c.query("DELETE FROM sessions WHERE user_id<>$1", [target]);
    if (
      !(await c.query(guard, [target])).rows.length ||
      (
        await c.query(
          pair
            ? "SELECT 1 FROM identities WHERE user_id<>$1"
            : "SELECT 1 FROM identities WHERE user_id<>$1 UNION ALL SELECT 1 FROM dialogs UNION ALL SELECT 1 FROM messages UNION ALL SELECT 1 FROM assistant_history UNION ALL SELECT 1 FROM room_posts p JOIN rooms r ON r.id=p.room_id WHERE r.kind='group'",
          [target],
        )
      ).rows.length
    )
      throw Error("Cleanup mismatch");
    if (pair) await reserveNik(c, pair);
    return true;
  });
}
