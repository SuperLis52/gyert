import * as core from "@ton/core";
import { createTonState } from "./ton-state.js";
import { catalog, series } from "../../apps/client/catalog.js";
import { check } from "./security.js";
const { collection, unsignedTestnet, hashes } = createTonState(core);
export async function plan(wallet, group, fetchState = fetch) {
  check(
    typeof wallet === "string" &&
      /^0:[0-9a-f]{64}$/i.test(wallet) &&
      Object.hasOwn(series, group),
  );
  const owner = core.Address.parseRaw(wallet);
  const { address } = collection(owner, group);
  const raw = address.toRawString();
  let info;
  try {
    const response = await fetchState(
      "https://testnet.toncenter.com/api/v2/getAddressInformation?address=" +
        encodeURIComponent(raw),
      { redirect: "error", signal: AbortSignal.timeout(6000) },
    );
    if (!response.ok) throw Error();
    const packet = await response.json();
    if (!packet.ok || !packet.result) throw Error();
    info = packet.result;
  } catch {
    check(false, 503);
  }
  let index;
  if (info.state === "active") {
    const code = core.Cell.fromBase64(info.code);
    const data = core.Cell.fromBase64(info.data).beginParse();
    check(
      code.hash().toString("hex") === hashes.collection &&
        data.loadAddress().equals(owner),
      409,
    );
    index = data.loadUint(64);
  } else
    check(
      info.state === "uninitialized" ||
        info.state === "uninit" ||
        info.state === "nonexist",
      409,
    );
  const next = catalog.find((t) => t.group === group && t.index === index);
  const done = index !== undefined && !next;
  return {
    address: address.toString({ testOnly: true }),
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
