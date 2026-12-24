import { readKey, readMessage } from "openpgp";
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
export function keys(app, { pool }, secured) {
  app.get("/api/v1/key", secured, async (r) => ({
    armor:
      (
        await pool.query("SELECT armor FROM public_keys WHERE user_id=$1", [
          r.user.id,
        ])
      ).rows[0]?.armor ?? null,
  }));
  app.post("/api/v1/key", secured, async (r) => {
    const value = r.body?.armor;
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
    const { rows } = await pool.query(
      "INSERT INTO public_keys VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING armor",
      [r.user.id, armor],
    );
    check(rows.length, 409);
    return rows[0];
  });
}
