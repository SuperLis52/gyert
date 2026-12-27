import { readPrivateKey, readKey, readMessage } from "openpgp";
import { check } from "./security.js";
export async function validateCipher(body) {
  check(
    typeof body === "string" &&
      body.length >= 200 &&
      body.length <= 30000 &&
      body.startsWith("-----BEGIN PGP MESSAGE-----") &&
      body.trimEnd().endsWith("-----END PGP MESSAGE-----"),
  );
  try {
    const msg = await readMessage({ armoredMessage: body });
    check(
      msg.getEncryptionKeyIDs().length === 2 &&
        msg.packets.length === 3 &&
        msg.packets[2].constructor.tag === 18,
    );
  } catch {
    check(false);
  }
  return body;
}
export function keys(app, { pool, limit }, secured) {
  const cloud = "/api/v1/key/backup";
  app.get(
    cloud,
    secured,
    async (r) =>
      (
        await pool.query("SELECT armor FROM key_cloud WHERE user_id=$1", [
          r.user.id,
        ])
      ).rows[0] ?? { armor: null },
  );
  app.post(cloud, secured, async (r) => {
    limit("backup:" + r.user.id, 6);
    const armor = r.body?.armor;
    const encrypted = await validatedBackup(pool, r.user.id, armor);
    const result = await pool.query(
      "INSERT INTO key_cloud VALUES($1,$2) ON CONFLICT DO NOTHING",
      [r.user.id, encrypted],
    );
    check(result.rowCount, 409);
    return { ok: true };
  });
  app.delete(cloud, secured, async (r) => {
    await pool.query("DELETE FROM key_cloud WHERE user_id=$1", [r.user.id]);
    return { ok: true };
  });

  app.get("/api/v1/key", secured, async (r) => ({
    serverTime: Date.now(),
    armor:
      (
        await pool.query("SELECT armor FROM public_keys WHERE user_id=$1", [
          r.user.id,
        ])
      ).rows[0]?.armor ?? null,
  }));
  app.post("/api/v1/key", secured, async (r) => {
    return publishKey(pool, r.user.id, r.body?.armor);
  });
}
export async function publishKey(c, id, value) {
  check(
    typeof value === "string" &&
      value.length <= 5000 &&
      value.startsWith("-----BEGIN PGP PUBLIC KEY BLOCK-----"),
  );
  let armor;
  try {
    const key = await readKey({ armoredKey: value });
    check(!key.isPrivate());
    await key.getSigningKey();
    await key.getEncryptionKey();
    armor = key.armor();
  } catch {
    check(false);
  }
  const { rows } = await c.query(
    "INSERT INTO public_keys VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING armor",
    [id, armor],
  );
  check(rows.length, 409);
  return rows[0];
}

export async function validatedBackup(pool, user, armor) {
  check(typeof armor === "string" && Buffer.byteLength(armor) <= 20000);
  const {
    rows: [row],
  } = await pool.query("SELECT armor FROM public_keys WHERE user_id=$1", [
    user,
  ]);
  check(row, 404);
  let secret;
  try {
    secret = await readPrivateKey({ armoredKey: armor });
    check(secret.getKeys().every((k) => k.keyPacket.isDecrypted() === false));
    check(
      secret.getFingerprint() ===
        (await readKey({ armoredKey: row.armor })).getFingerprint(),
    );
  } catch {
    check(false);
  }
  return secret.armor();
}
