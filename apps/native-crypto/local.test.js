import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, generateKeySync } from "node:crypto";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { localDevice } from "./local.js";
const key = () => generateKeySync("aes", { length: 256 });
test("restart before first delivery and after reply preserves device trust and session", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gyert-"));
  const devices = [];
  t.after(async () => {
    for (const d of devices) await d.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const a = [join(dir, "a.db"), key(), randomUUID(), 1],
    b = [join(dir, "b.db"), key(), randomUUID(), 2];
  async function open(args, create = false) {
    const dev = await localDevice(...args, { create });
    devices.push(dev);
    return dev;
  }
  let alice = await open(a, true),
    bob = await open(b, true);
  const original = await alice.publicIdentity();
  await alice.pinVerifiedDevice(bob.address, await bob.publicIdentity());
  await bob.pinVerifiedDevice(alice.address, original);
  await alice.establish(bob.address, await bob.issueBundle());
  const first = await alice.send(bob.address, [1, 2]);
  await bob.close();
  await alice.close();
  await assert.rejects(open([a[0], key(), a[2], 1]));
  await assert.rejects(open(a, true));
  bob = await open(b);
  alice = await open(a);
  assert.ok(original.equals(await alice.publicIdentity()));
  assert.deepEqual([...(await bob.receive(alice.address, first))], [1, 2]);
  const reply = await bob.send(alice.address, [3]);
  await bob.close();
  bob = await open(b);
  await assert.rejects(bob.receive(alice.address, first));
  assert.deepEqual([...(await alice.receive(bob.address, reply))], [3]);
  const next = await alice.send(bob.address, [4]);
  assert.deepEqual([...(await bob.receive(alice.address, next))], [4]);
});
test("two windows cannot overwrite the same state revision", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gyert-"));
  const args = [join(dir, "local.db"), key(), randomUUID(), 1];
  const first = await localDevice(...args, { create: true });
  const second = await localDevice(...args);
  t.after(async () => {
    await first.close();
    await second.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const results = await Promise.allSettled([
    first.issueBundle(),
    second.issueBundle(),
  ]);
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
  assert.match(
    results.find((x) => x.status === "rejected").reason.message,
    /Concurrent device update/,
  );
  const retry = await second.issueBundle();
  assert.ok(retry.identityKey().equals(await first.publicIdentity()));
});
