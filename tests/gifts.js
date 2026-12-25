import assert from "node:assert/strict";

export async function testGifts({ t, api, a, b, c }) {
  await t.test(
    "Gyert Gifts keeps ownership private and prevents stale or duplicate transfers",
    async () => {
      const get = async (person) => (await api("gifts", person.cookie)).data;
      const post = (person, payload, status = 200) =>
        api("gifts", person.cookie, payload, status);
      const ref = (g) => ({ serial: g.serial, revision: g.revision });
      await api("gifts", "", undefined, 401);
      await post(a, { action: "claim" });
      await post(a, { action: "claim" });
      await post(b, { action: "claim" });
      const { mine } = await get(a);
      assert.equal(mine.length, 3);
      assert.deepEqual((await get(c)).mine, []);
      const [halo, nova] = mine;
      const list = { action: "list", ...ref(halo), wanted: "nova" };
      await post(b, list, 409);
      await post(a, { ...list, wanted: "invalid" }, 400);
      await post(a, list);
      const { offers } = await get(b);
      assert.equal(offers.length, 1);
      assert.equal("owner" in offers[0], false);
      const other = (await get(b)).mine.find((g) => g.kind === "nova");
      const swap = {
        action: "swap",
        ...ref(other),
        offer: halo.serial,
        version: offers[0].revision,
      };
      await post(b, { ...swap, version: halo.revision }, 409);
      await post(c, swap, 409);
      await api("profile", a.cookie, { allow_messages: "contacts" });
      assert.deepEqual((await get(b)).offers, []);
      await post(b, swap, 403);
      await api("profile", a.cookie, { allow_messages: "everyone" });
      await post(b, swap);
      await post(b, swap, 409);
      assert.ok(
        (await get(b)).mine.some((g) => g.serial === halo.serial && !g.wanted),
      );
      assert.ok((await get(a)).mine.some((g) => g.serial === other.serial));
      const send = { action: "send", ...ref(nova), peer_id: b.data.id };
      await post(a, { ...send, peer_id: a.data.id }, 400);
      await api("profile", b.cookie, { allow_messages: "contacts" });
      await post(a, send, 403);
      await api("profile", b.cookie, { allow_messages: "everyone" });
      await post(a, send);
      await post(a, send, 409);
      assert.equal((await get(b)).activity[0].incoming, nova.serial);
      assert.equal((await get(a)).mine.length, 2);
      assert.equal((await get(b)).mine.length, 4);
      const orbit = mine.find((g) => g.kind === "orbit");
      await post(a, { ...list, ...ref(orbit) });
      const [offer] = (await get(b)).offers;
      await post(a, { action: "list", ...ref(offer), wanted: null });
      assert.deepEqual((await get(b)).offers, []);
    },
  );
}
