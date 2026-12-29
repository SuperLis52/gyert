import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EphemeralDevice } from "./signal.js";
const device = () => new EphemeralDevice(randomUUID(), 1);
test("two verified devices exchange binary messages, with no silent protocol switch", async () => {
  const a = device(),
    b = device();
  const bundle = await b.issueBundle();
  await assert.rejects(a.establish(b.address, bundle));
  a.pinVerifiedDevice(b.address, await b.publicIdentity());
  await a.establish(b.address, bundle);
  const first = await a.send(b.address, [1, 2, 3]);
  await assert.rejects(b.receive(a.address, first));
  b.pinVerifiedDevice(a.address, await a.publicIdentity());
  assert.deepEqual([...(await b.receive(a.address, first))], [1, 2, 3]);
  const reply = await b.send(a.address, [9]);
  assert.deepEqual([...(await a.receive(b.address, reply))], [9]);
  const [x, y] = await Promise.all([
    a.send(b.address, [4]),
    a.send(b.address, [5]),
  ]);
  await assert.rejects(b.receive(a.address, { ...y, protocol: "legacy" }));
  assert.deepEqual([...(await b.receive(a.address, y))], [5]);
  assert.deepEqual([...(await b.receive(a.address, x))], [4]);
  await assert.rejects(b.receive(a.address, x));
  const other = device();
  const changed = await other.publicIdentity();
  assert.throws(() => a.pinVerifiedDevice(b.address, changed));
});
test("independent sessions for two devices on one account", async () => {
  const a = device(),
    user = randomUUID();
  const b = new EphemeralDevice(user, 1),
    c = new EphemeralDevice(user, 2);
  for (const recipient of [b, c]) {
    a.pinVerifiedDevice(recipient.address, await recipient.publicIdentity());
    recipient.pinVerifiedDevice(a.address, await a.publicIdentity());
    await a.establish(recipient.address, await recipient.issueBundle());
  }
  const m = await a.send(b.address, [42]);
  await assert.rejects(c.receive(a.address, m));
  assert.deepEqual([...(await b.receive(a.address, m))], [42]);
  const n = await a.send(c.address, [43]);
  assert.deepEqual([...(await c.receive(a.address, n))], [43]);
});
test("no session reset or fallback on a failed delivery", async () => {
  const a = device(),
    b = device();
  await assert.rejects(a.send(b.address, [1]));
  a.pinVerifiedDevice(b.address, await b.publicIdentity());
  b.pinVerifiedDevice(a.address, await a.publicIdentity());
  const bundle = await b.issueBundle();
  await a.establish(b.address, bundle);
  await assert.rejects(a.establish(b.address, bundle));
  const msg = await a.send(b.address, [123]);
  await assert.rejects(
    b.receive(a.address, { ...msg, body: msg.body.slice(0, 10) }),
  );
  assert.deepEqual([...(await b.receive(a.address, msg))], [123]);
});
