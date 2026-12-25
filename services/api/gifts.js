import { check, uuid } from "./security.js";
import { mayMessage } from "./profiles.js";
import { transaction } from "./db.js";

const kinds = ["halo", "nova", "orbit"];
const number = (n) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647;
const columns = "serial, kind, revision, wanted";
async function available(c, account, count) {
  const { rows } = await c.query(
    "SELECT user_id FROM identities WHERE user_id=$1 FOR NO KEY UPDATE",
    [account],
  );
  check(rows.length, 409);
  const {
    rows: [size],
  } = await c.query("SELECT count(*) AS n FROM gifts WHERE owner=$1", [
    account,
  ]);
  check(Number(size.n) + count <= 60, 409);
}

async function log(c, account, action, outgoing, incoming) {
  await c.query(
    "INSERT INTO gift_activity(account,action,outgoing,incoming) VALUES($1,$2,$3,$4)",
    [account, action, outgoing, incoming],
  );
  await c.query(
    "DELETE FROM gift_activity WHERE account=$1 AND id IN (SELECT id FROM gift_activity WHERE account=$1 ORDER BY id DESC OFFSET 30)",
    [account],
  );
}

export function gifts(app, { pool, limit }, secured) {
  const base = "/api/v1/gifts";
  app.get(base, secured, async (r) => {
    const id = r.user.id;
    limit("gifts-read:" + id, 90);
    const cursor = Number(r.query.after ?? 0);
    check(cursor === 0 || number(cursor));
    const { rows: mine } = await pool.query(
      "SELECT " + columns + " FROM gifts WHERE owner=$1 ORDER BY serial",
      [id],
    );
    const { rows: offers } = await pool.query(
      `SELECT ${columns} FROM gifts g WHERE owner<>$1 AND wanted IS NOT NULL AND serial>$2
   AND NOT EXISTS (SELECT 1 FROM blocks WHERE (actor=$1 AND peer=g.owner) OR (actor=g.owner AND peer=$1))
   AND (NOT EXISTS (SELECT 1 FROM profiles WHERE user_id=g.owner AND allow_messages='contacts')
        OR EXISTS (SELECT 1 FROM contacts WHERE owner=g.owner AND peer=$1))
   AND (NOT EXISTS (SELECT 1 FROM profiles WHERE user_id=$1 AND allow_messages='contacts')
        OR EXISTS (SELECT 1 FROM contacts WHERE owner=$1 AND peer=g.owner))
   ORDER BY serial LIMIT 21`,
      [id, cursor],
    );
    const { rows } = await pool.query(
      "SELECT account FROM gift_claims WHERE account=$1",
      [id],
    );
    const { rows: activity } = await pool.query(
      "SELECT action,outgoing,incoming,occurred FROM gift_activity WHERE account=$1 ORDER BY id DESC LIMIT 30",
      [id],
    );
    return {
      mine,
      claimed: !!rows.length,
      offers: offers.slice(0, 20),
      more: offers.length > 20,
      activity,
    };
  });
  app.post(base, { ...secured, bodyLimit: 1024 }, async (r) => {
    const id = r.user.id;
    limit("gifts-change:" + id, 30);
    const { action, serial, revision, wanted, offer, version, peer_id } =
      r.body ?? {};
    await transaction(pool, async (c) => {
      if (action === "claim") {
        await available(c, id, 3);
        const { rows } = await c.query(
          "INSERT INTO gift_claims(account) VALUES($1) ON CONFLICT DO NOTHING RETURNING account",
          [id],
        );
        if (rows.length)
          await c.query(
            "INSERT INTO gifts(owner,kind) VALUES($1,'halo'),($1,'nova'),($1,'orbit')",
            [id],
          );
        return;
      }
      check(number(serial) && number(revision));
      if (action === "list") {
        check(wanted === null || kinds.includes(wanted));
        const { rows } = await c.query(
          `UPDATE gifts SET wanted=$4,revision=revision+1 WHERE owner=$1 AND serial=$2 AND revision=$3 AND (wanted IS NULL OR $4::text IS NULL) AND kind IS DISTINCT FROM $4 RETURNING serial`,
          [id, serial, revision, wanted],
        );
        check(rows.length, 409);
        return;
      }
      check(action === "send" || action === "swap");
      const swap = action === "swap";
      if (swap) check(number(offer) && number(version) && offer !== serial);
      // Lock both items in serial order. Revisions invalidate stale approvals,
      // including when ownership later returns to its original account.
      const { rows } = await c.query(
        "SELECT * FROM gifts WHERE serial IN ($1,$2) ORDER BY serial FOR UPDATE",
        [serial, swap ? offer : serial],
      );
      const mine = rows.find((g) => g.serial === serial);
      check(
        mine?.owner === id && mine.revision === revision && !mine.wanted,
        409,
      );
      const other = rows.find((g) => g.serial === offer);
      if (swap)
        check(other?.revision === version && other.wanted === mine.kind, 409);
      const peer = swap ? other.owner : uuid(peer_id);
      check(peer !== id);
      if (!swap) await available(c, peer, 1);
      check(await mayMessage(c, id, peer), 403);
      if (swap) check(await mayMessage(c, peer, id), 403);
      const move = (item, to) =>
        c.query(
          "UPDATE gifts SET owner=$2,wanted=NULL,revision=revision+1 WHERE serial=$1",
          [item, to],
        );
      await move(serial, peer);
      if (swap) await move(offer, id);
      await log(c, id, swap ? "swap" : "sent", serial, swap ? offer : null);
      await log(
        c,
        peer,
        swap ? "swap" : "received",
        swap ? offer : null,
        serial,
      );
    });
    return { ok: true };
  });
}
