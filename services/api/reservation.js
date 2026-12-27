import { transaction } from "./db.js";

// Reserve a fresh UUID without any password, sessions or inherited key material.
export async function reserveNik(pool) {
  return transaction(pool, async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(734851)");
    await c.query(
      "LOCK TABLE users,account_numbers,account_number_aliases,identities IN SHARE ROW EXCLUSIVE MODE",
    );
    if (
      (await c.query("SELECT 1 FROM provisioned_handles WHERE handle='nik'"))
        .rows.length
    )
      return false;
    const old = await c.query(`SELECT n.user_id FROM account_numbers n
      JOIN gyert_alpha_restore.account_numbers b USING(user_id,number)
      JOIN users u ON u.id=n.user_id
      WHERE n.number=2 AND u.username LIKE 'gone%'
      AND NOT EXISTS(SELECT 1 FROM identities WHERE user_id=n.user_id)
      AND NOT EXISTS(SELECT 1 FROM account_number_aliases WHERE number=2)
      AND EXISTS(SELECT 1 FROM users d JOIN account_numbers a ON d.id=a.user_id WHERE a.number=1 AND d.username='dev')`);
    if (old.rows.length !== 1) throw Error("Reserved number conflict");
    const {
      rows: [account],
    } = await c.query("INSERT INTO users(username) VALUES('nik') RETURNING id");
    await c.query("DELETE FROM account_numbers WHERE user_id=$1", [account.id]);
    await c.query("UPDATE account_numbers SET user_id=$1 WHERE number=2", [
      account.id,
    ]);
    await c.query("INSERT INTO provisioned_handles(handle) VALUES('nik')");
    return true;
  });
}
