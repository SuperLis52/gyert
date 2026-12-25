import test from "node:test";
import assert from "node:assert/strict";
import { Blockchain } from "@ton/sandbox";
import { toNano, Address } from "@ton/core";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  collection,
  itemAddress,
  mint,
  transfer,
  unsignedTestnet,
} from "./ton.js";
import { series, catalog, handles } from "../../apps/client/catalog.js";
const snapshot = new URL("../../apps/client/ton-proof.json", import.meta.url);
const file = (addr) => addr.toRawString();
const int = (i) => ({ type: "int", value: BigInt(i) });
const value = toNano("0.14");
function rejected(result, code) {
  assert.ok(
    result.transactions.some(
      (t) => t.description.computePhase?.exitCode === code,
    ),
    "expected exit " + code,
  );
}
test("Gyert TON issue, resolve, transfer and reject duplicates", async () => {
  const chain = await Blockchain.create();
  const owner = await chain.treasury("gyert-lab"),
    guest = await chain.treasury("gyert-recipient");
  const get = async (a, name, args = []) =>
    (await chain.runGetMethod(a, name, args)).stackReader;
  const proof = { network: "sandbox", collections: {}, tokens: {} };
  assert.equal(new Set(handles).size, handles.length);
  for (const group of Object.keys(series)) {
    const { init, address, itemHash } = collection(owner.address, group);
    const offer = unsignedTestnet(owner.address, group);
    assert.equal(offer.network, "-3");
    assert.ok(Address.parseFriendly(offer.messages[0].address).isTestOnly);
    await owner.send({ to: address, value, init });
    const record = await get(address, "get_collection_data");
    assert.equal(record.readNumber(), 0);
    const uri = record.readCell().beginParse();
    assert.equal(uri.loadUint(8), 1);
    assert.equal(
      uri.loadStringTail(),
      "https://gyert.onrender.com/ton/meta/" + group + ".json",
    );
    assert.ok(record.readAddress().equals(owner.address));
    proof.collections[group] = {
      address: file(address),
      code: init.code.hash().toString("hex"),
      itemHash,
    };
    const rows = catalog.filter((t) => t.group === group);
    rejected(
      await guest.send({ to: address, value, body: mint(0, guest.address) }),
      401,
    );
    rejected(
      await owner.send({ to: address, value, body: mint(1, owner.address) }),
      402,
    );
    for (const e of rows) {
      const index = e.index;
      await owner.send({
        to: address,
        value,
        body: mint(index, owner.address),
      });
      const nft = (
        await get(address, "get_nft_address_by_index", [int(index)])
      ).readAddress();
      assert.ok(nft.equals(itemAddress(address, index)));
      const read = async () => {
        const info = await get(nft, "get_nft_data");
        assert.equal(info.readNumber(), -1);
        assert.equal(info.readNumber(), index);
        assert.ok(info.readAddress().equals(address));
        const recipient = info.readAddress();
        const content = info.readCell();
        const full = (
          await get(address, "get_nft_content", [
            int(index),
            { type: "cell", cell: content },
          ])
        )
          .readCell()
          .beginParse();
        assert.equal(full.loadUint(8), 1);
        assert.equal(
          full.loadStringTail(),
          "https://gyert.onrender.com/ton/meta/" + e.id + ".json",
        );
        return recipient;
      };
      assert.ok((await read()).equals(owner.address));
      const image = readFileSync(
        new URL("../../apps/client/ton-art/" + e.id + ".png", import.meta.url),
      );
      assert.equal(image.readUInt32BE(), 0x89504e47);
      proof.tokens[e.id] = {
        address: file(nft),
        sha256: createHash("sha256").update(image).digest("hex"),
      };
      if (!index) {
        rejected(
          await guest.send({
            to: nft,
            value,
            body: transfer(guest.address, guest.address),
          }),
          401,
        );
        await owner.send({
          to: nft,
          value,
          body: transfer(guest.address, owner.address),
        });
        assert.ok((await read()).equals(guest.address));
        rejected(
          await owner.send({
            to: address,
            value,
            body: mint(0, owner.address),
          }),
          402,
        );
      }
    }
    rejected(
      await owner.send({
        to: address,
        value,
        body: mint(rows.length, owner.address),
      }),
      403,
    );
    assert.equal(
      (await get(address, "get_collection_data")).readNumber(),
      rows.length,
    );
  }
  assert.equal(
    new Set(Object.values(proof.tokens).map((t) => t.address)).size,
    catalog.length,
  );
  if (process.env.WRITE_TON_FIXTURE === "1")
    writeFileSync(snapshot, JSON.stringify(proof) + "\n");
  else assert.deepEqual(proof, JSON.parse(readFileSync(snapshot)));
});
