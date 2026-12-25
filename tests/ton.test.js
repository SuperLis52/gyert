import { test } from "node:test";
import assert from "node:assert/strict";
import * as core from "@ton/core";
import { plan } from "../services/api/ton-operator.js";
import { createTonState } from "../services/api/ton-state.js";
test("TON issuer binds testnet, known collection code and owner without accepting arbitrary transactions", async () => {
  const raw = "0:" + "4".repeat(64);
  const owner = core.Address.parseRaw(raw);
  const { init, address } = createTonState(core).collection(owner, "developer");
  const fake = (result) => async (url) => {
    assert.equal(new URL(url).hostname, "testnet.toncenter.com");
    assert.equal(
      new URL(url).searchParams.get("address"),
      address.toRawString(),
    );
    return Response.json({ ok: true, result });
  };
  const deploy = await plan(raw, "developer", fake({ state: "uninitialized" }));
  assert.equal(deploy.tx.network, "-3");
  assert.equal(deploy.tx.from, raw);
  assert.equal(deploy.tx.messages[0].amount, "140000000");
  assert.ok(core.Address.parseFriendly(deploy.address).isTestOnly);
  assert.ok(deploy.tx.messages[0].stateInit);
  const active = {
    state: "active",
    code: init.code.toBoc().toString("base64"),
    data: init.data.toBoc().toString("base64"),
  };
  const next = await plan(raw, "developer", fake(active));
  assert.equal(next.name, "Developer #001");
  assert.equal(next.tx.network, "-3");
  assert.equal(next.address, deploy.address);
  assert.equal(
    core.Cell.fromBase64(next.tx.messages[0].payload).beginParse().loadUint(32),
    1,
  );
  await assert.rejects(
    plan(raw, "developer", fake({ ...active, code: active.data })),
  );
  await assert.rejects(plan(raw, "developer", fake({ state: "frozen" })));
  await assert.rejects(
    plan(raw, "developer", async () => {
      throw Error();
    }),
  );
  await assert.rejects(plan(raw, "other", fake({})));
});
