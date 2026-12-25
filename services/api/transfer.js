import { transaction } from "./db.js";
import { removeAccount } from "./auth.js";

// Only this pair of pinned UUIDs, never a request parameter. No session restore.
const chats = "SELECT id FROM dialogs WHERE $1 IN(lo,hi)";
const posts = "SELECT id FROM room_posts WHERE author=$1";
const affected = {
  users: "id=$1",
  account_numbers: "user_id=$1 OR number=27",
  identities: "user_id=$1",
  profiles: "user_id=$1",
  contacts: "owner=$1 OR peer=$1",
  public_keys: "user_id=$1",
  dialogs: "$1 IN(lo,hi)",
  messages: `dialog_id IN (${chats})`,
  read_cursors: `dialog_id IN (${chats})`,
  attachments: `dialog_id IN (${chats})`,
  message_lifecycle: `message_id IN (SELECT id FROM messages WHERE dialog_id IN (${chats}))`,
  room_members: "user_id=$1",
  room_posts: "author=$1",
  room_reports: `actor=$1 OR post_id IN (${posts})`,
  gift_claims: "account=$1",
  gifts: "owner=$1",
  gift_activity: "account=$1",
};
export async function transferNumber(pool, pins) {
  if (!pins) return;
  const [source, target] = pins.split(":");
  if (!source || !target || source === target) throw Error("Invalid transfer");
  await transaction(pool, async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(734851)");
    if (
      (
        await c.query(
          "SELECT to_regnamespace('gyert_number_backup') IS NOT NULL AS done",
        )
      ).rows[0].done
    )
      return;
    await c.query("SET LOCAL lock_timeout='4s'");
    await c.query("SET LOCAL search_path=public,pg_temp");
    await c.query(
      "LOCK TABLE " +
        Object.keys(affected).join(",") +
        ",rooms,sessions,account_number_aliases IN SHARE ROW EXCLUSIVE MODE",
    );
    const { rows } = await c.query(
      "SELECT u.id,u.username FROM account_numbers n JOIN users u ON n.user_id=u.id JOIN identities i ON i.user_id=u.id WHERE n.number IN (1,27) ORDER BY n.number",
    );
    if (
      rows.length !== 2 ||
      rows[0].id !== source ||
      rows[1].id !== target ||
      rows[1].username !== "dev"
    )
      throw Error("Transfer mismatch");
    if (
      (await c.query("SELECT 1 FROM rooms WHERE owner_id=$1 LIMIT 1", [source]))
        .rows.length
    )
      throw Error("Room ownership requires separate review");
    await c.query("CREATE SCHEMA gyert_number_backup");
    await c.query("REVOKE ALL ON SCHEMA gyert_number_backup FROM PUBLIC");
    for (const [table, filter] of Object.entries(affected)) {
      const query = "SELECT * FROM " + table + " WHERE " + filter;
      const backup = "gyert_number_backup." + table;
      await c.query("CREATE TABLE " + backup + " AS " + query, [source]);
      const diff = await c.query(
        `SELECT EXISTS(${query} EXCEPT ALL TABLE ${backup}) OR EXISTS(TABLE ${backup} EXCEPT ALL ${query}) AS mismatch`,
        [source],
      );
      if (diff.rows[0].mismatch !== false) throw Error("Snapshot mismatch");
    }
    await c.query(
      "REVOKE ALL ON ALL TABLES IN SCHEMA gyert_number_backup FROM PUBLIC",
    );
    await removeAccount(c, source);
    await c.query("DELETE FROM sessions WHERE user_id=$1", [source]);
    await c.query(
      "DELETE FROM account_numbers WHERE user_id=$1 OR user_id=$2",
      [source, target],
    );
    await c.query(
      "INSERT INTO account_numbers(user_id,number) OVERRIDING SYSTEM VALUE VALUES($1,1)",
      [target],
    );
    await c.query(
      "INSERT INTO account_number_aliases(number,user_id) VALUES(27,$1)",
      [target],
    );
    const result = await c.query(
      "SELECT 1 FROM account_numbers n JOIN identities i USING(user_id) JOIN account_number_aliases a USING(user_id) WHERE n.number=1 AND a.number=27 AND n.user_id=$1 AND NOT EXISTS (SELECT 1 FROM identities WHERE user_id=$2)",
      [target, source],
    );
    if (result.rows.length !== 1) throw Error("Transfer failed");
  });
}
