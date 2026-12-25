import { setTimeout as delay } from "node:timers/promises";
import * as core from "@ton/core";
import { createTonState } from "./ton-state.js";
import { catalog, series } from "../../apps/client/catalog.js";
import { check } from "./security.js";
const { collection, itemAddress, unsignedTestnet, hashes } =
  createTonState(core);
async function state(address, fetchState) {
  const raw = address.toRawString();

  try {
    const response = await fetchState(
      "https://testnet.toncenter.com/api/v2/getAddressInformation?address=" +
        encodeURIComponent(raw),
      { redirect: "error", signal: AbortSignal.timeout(6000) },
    );
    if (!response.ok) throw Error();
    const packet = await response.json();
    if (!packet.ok || !packet.result) throw Error();
    return packet.result;
  } catch {
    check(false, 503);
  }
}
function activeData(info, hash) {
  check(
    info.state === "active" &&
      core.Cell.fromBase64(info.code).hash().toString("hex") === hash,
    409,
  );
  return core.Cell.fromBase64(info.data).beginParse();
}
export async function plan(wallet, group, fetchState = fetch) {
  check(
    typeof wallet === "string" &&
      /^0:[0-9a-f]{64}$/i.test(wallet) &&
      Object.hasOwn(series, group),
  );
  const owner = core.Address.parseRaw(wallet);
  const { address, init } = collection(owner, group);

  const info = await state(address, fetchState);
  const items = catalog.filter((t) => t.group === group);
  let index,
    latest = null;
  if (info.state === "active") {
    const data = activeData(info, hashes.collection);
    check(data.loadAddress().equals(owner), 409);
    index = data.loadUint(64);
    check(index <= items.length, 409);
    for (const ref of init.data.refs) check(data.loadRef().equals(ref), 409);
    data.endParse();
    if (index) {
      // A collection can advance its counter before its internal mint is delivered.
      const last = items[index - 1];
      const nft = itemAddress(address, last.index);
      if (fetchState === fetch) await delay(1100);
      const token = activeData(await state(nft, fetchState), hashes.item);
      check(
        token.loadUint(64) === last.index &&
          token.loadAddress().equals(address),
        409,
      );
      const holder = token.loadAddress();
      const filename = token.loadRef().beginParse().loadStringTail();
      token.endParse();
      check(filename === last.id + ".json", 409);
      latest = {
        name: last.name,
        address: nft.toString({ testOnly: true }),
        held: holder.equals(owner),
      };
    }
  } else
    check(
      info.state === "uninitialized" ||
        info.state === "uninit" ||
        info.state === "nonexist",
      409,
    );
  const next = items[index];
  const done = index !== undefined && !next;
  return {
    address: address.toString({ testOnly: true }),
    latest,
    count: index ?? 0,
    total: items.length,
    action: done ? "complete" : next ? "mint" : "deploy",
    name: next?.name ?? series[group],
    tx: done ? null : unsignedTestnet(owner, group, index),
  };
}
export function operator(app, secured, asset, limit) {
  app.get("/frequency/testnet", async (req, reply) => {
    reply.header(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self' https://bridge.tonapi.io; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    return asset("testnet.html", "text/html; charset=utf-8")(req, reply);
  });
  app.get("/testnet.js", asset("testnet.js", "text/javascript"));
  app.get(
    "/tonconnect.js",
    asset(
      "../../node_modules/@tonconnect/sdk/dist/tonconnect-sdk.min.js",
      "text/javascript",
    ),
  );
  app.get(
    "/tonconnect-license",
    asset("../../node_modules/@tonconnect/sdk/LICENSE", "text/plain"),
  );
  app.post("/api/v1/frequency/plan", secured, async (r) => {
    check(r.user.username === "dev", 403);
    limit("ton-plan:" + r.user.id, 12);
    return plan(r.body?.wallet, r.body?.group);
  });
}
