import { transaction } from "./db.js";
// No privileged sessions. Never recreate a deleted profile or change an existing password.
export async function provisionFounder(pool, env) {
  const encoded = env.GYERT_DEV_PASSWORD_HASH;
  if (!encoded) return;
  const name = env.GYERT_DEV_NICKNAME?.trim();
  if (!name || [...name].length > 48 || !encoded.startsWith("$argon2id$"))
    throw Error("Invalid founder configuration");
  await transaction(pool, async (c) => {
    const claim = await c.query(
      "INSERT INTO provisioned_handles(handle) VALUES ('dev') ON CONFLICT DO NOTHING RETURNING handle",
    );
    if (!claim.rows.length) return;
    const {
      rows: [account],
    } = await c.query(
      "INSERT INTO users(username) VALUES ('dev') RETURNING id",
    );
    await c.query(
      "INSERT INTO identities(user_id,password_hash) VALUES ($1,$2)",
      [account.id, encoded],
    );
    await c.query(
      "INSERT INTO profiles(user_id,nickname,public_nickname) VALUES ($1,$2,true)",
      [account.id, name],
    );
  });
}
