import { operator } from "./ton-operator.js";
import { readFileSync } from "node:fs";
import { catalog, handles, series, quote } from "../../apps/client/catalog.js";
import { check, uuid } from "./security.js";
import { transaction } from "./db.js";

const origin = "https://gyert.onrender.com";
const proof = JSON.parse(
  readFileSync(new URL("../../apps/client/ton-proof.json", import.meta.url)),
);
const warning =
  "Gyert · TON Sandbox. Тестовый выпуск без рыночной стоимости, прав на аккаунты или денежного расчёта.";
const items = new Map(catalog.map((t) => [t.id, t]));
export function frequency(app, { pool, limit }, secured, asset, enabled) {
  app.get("/ton/art/:id.png", async (r, reply) => {
    const item = items.get(r.params.id);
    check(item, 404);
    reply.header("Cache-Control", "public,max-age=86400");
    return asset("ton-art/" + item.id + ".png", "image/png")(r, reply);
  });
  app.get("/ton/meta/:id.json", async (r) => {
    const id = r.params.id;
    if (Object.hasOwn(series, id))
      return {
        name: "Gyert · " + series[id],
        image: origin + "/gyert-512.png",
        description: enabled
          ? warning
          : "Gyert · Метаданные тестовой серии. Платежи и передача прав на аккаунты отключены.",
        external_link: enabled ? origin + "/frequency#" + id : origin,
      };
    const t = items.get(id);
    check(t, 404);
    return {
      name: t.name,
      image: origin + t.image,
      description: enabled
        ? warning
        : "Gyert · Метаданные тестовой серии. Платежи и передача прав на аккаунты отключены.",
      attributes: t.attributes,
      external_url: enabled ? origin + "/frequency#" + id : origin + t.image,
      image_sha256: proof.tokens[id].sha256,
    };
  });
  if (!enabled) {
    for (const url of ["/frequency", "/frequency/testnet"])
      app.get(url, (_, reply) => reply.redirect("/"));
    return;
  }
  operator(app, secured, asset, limit);
  app.get("/frequency", asset("frequency.html", "text/html; charset=utf-8"));
  for (const f of ["catalog.js", "frequency.js", "frequency.css"])
    app.get(
      "/" + f,
      asset(f, f.endsWith(".css") ? "text/css" : "text/javascript"),
    );
  app.get("/tonconnect-manifest.json", async () => ({
    url: origin,
    name: "Frequency · Gyert Testnet",
    iconUrl: origin + "/gyert-192.png",
  }));
  app.get("/ton/sandbox/:id", async (r) => {
    const t = items.get(r.params.id);
    check(t, 404);
    return {
      network: "sandbox",
      collection: proof.collections[t.group],
      index: t.index,
      ...proof.tokens[t.id],
    };
  });
  const path = "/api/v1/frequency/trials";
  app.get(path, secured, async (r) => {
    const { rows } = await pool.query(
      `SELECT t.id,handle,initial,ends,(ends<=clock_timestamp()) AS closed,
 seller=$1 AS mine,coalesce(bidder=$1,false) AS leading,
 CASE WHEN bidder IS NULL THEN initial ELSE cents END AS amount
 FROM frequency_trials t JOIN users u ON u.id=seller AND u.username=handle
 WHERE ends>clock_timestamp() OR seller=$1 OR bidder=$1
 ORDER BY (seller=$1) DESC,ends DESC LIMIT 100`,
      [r.user.id],
    );
    return { username: r.user.username, rows };
  });
  app.post(path, secured, async (r) => {
    const { cents, handle } = r.body ?? {};
    limit("trial:" + r.user.id, 8);
    check(
      quote(cents) &&
        handle === r.user.username &&
        handle !== "dev" &&
        !handles.includes(handle),
    );
    return transaction(pool, async (c) => {
      const { rows } = await c.query(
        "SELECT username FROM users WHERE id=$1 FOR UPDATE",
        [r.user.id],
      );
      check(rows[0]?.username === handle, 409);
      await c.query(
        `DELETE FROM frequency_trials t WHERE (seller=$1 OR handle=$2)
 AND (ends<=clock_timestamp() OR NOT EXISTS(SELECT 1 FROM users WHERE id=t.seller AND username=t.handle))`,
        [r.user.id, handle],
      );
      const out = await c.query(
        "INSERT INTO frequency_trials(seller,handle,cents,initial) VALUES($1,$2,$3,$3) ON CONFLICT DO NOTHING RETURNING id,ends",
        [r.user.id, handle, cents],
      );
      check(out.rows.length, 409);
      return out.rows[0];
    });
  });
  app.post(path + "/:id/bid", secured, async (r) => {
    limit("trialbid:" + r.user.id, 25);
    const cents = r.body?.cents;
    check(quote(cents));
    const result = await pool.query(
      `UPDATE frequency_trials t SET bidder=$1,cents=$2,
 ends=greatest(ends,clock_timestamp()+interval '15 minutes')
 WHERE id=$3 AND seller<>$1 AND bidder IS DISTINCT FROM $1 AND ends>clock_timestamp()
 AND EXISTS(SELECT 1 FROM users WHERE id=t.seller AND username=t.handle)
 AND $2 >= ceil((CASE WHEN bidder IS NULL THEN initial ELSE cents END)*1.05)
 RETURNING ends`,
      [r.user.id, cents, uuid(r.params.id)],
    );
    check(result.rows.length, 409);
    return result.rows[0];
  });
  app.post(path + "/:id/withdraw", secured, async (r) => {
    const result = await pool.query(
      "DELETE FROM frequency_trials WHERE seller=$1 AND id=$2 RETURNING id",
      [r.user.id, uuid(r.params.id)],
    );
    check(result.rows.length, 404);
    return { ok: true };
  });
}
