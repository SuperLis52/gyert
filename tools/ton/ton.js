import { readFileSync } from "node:fs";
import { compileFunc } from "@ton-community/func-js";
import {
  beginCell,
  Cell,
  contractAddress,
  Dictionary,
  toNano,
  storeStateInit,
} from "@ton/core";
import { catalog, series } from "../../apps/client/catalog.js";

const prefix = "https://gyert.onrender.com/ton/meta/";
async function compile(name) {
  const targets = ["stdlib.fc", "params.fc", "op-codes.fc", name + ".fc"];
  const result = await compileFunc({
    targets,
    sources: Object.fromEntries(
      targets.map((f) => [
        f,
        readFileSync(new URL("contracts/" + f, import.meta.url), "utf8"),
      ]),
    ),
  });
  if (result.status !== "ok") throw Error(result.message);
  return Cell.fromBase64(result.codeBoc);
}
const code = await compile("nft-collection"),
  item = await compile("nft-item");
export function collection(owner, group) {
  if (!Object.hasOwn(series, group) || owner.workChain !== 0)
    throw Error("Invalid collection");
  const dict = Dictionary.empty(
    Dictionary.Keys.BigUint(64),
    Dictionary.Values.Cell(),
  );
  for (const e of catalog.filter((x) => x.group === group))
    dict.set(
      BigInt(e.index),
      beginCell()
        .storeStringTail(e.id + ".json")
        .endCell(),
    );
  const content = beginCell()
    .storeRef(
      beginCell()
        .storeUint(1, 8)
        .storeStringTail(prefix + group + ".json"),
    )
    .storeRef(beginCell().storeStringTail(prefix))
    .storeDict(dict)
    .endCell();
  const royalty = beginCell()
    .storeUint(0, 16)
    .storeUint(100, 16)
    .storeAddress(owner);
  const data = beginCell()
    .storeAddress(owner)
    .storeUint(0, 64)
    .storeRef(content)
    .storeRef(item)
    .storeRef(royalty)
    .endCell();
  const init = { code, data };
  return {
    init,
    address: contractAddress(0, init),
    itemHash: item.hash().toString("hex"),
  };
}
export function mint(index, recipient) {
  return beginCell()
    .storeUint(1, 32)
    .storeUint(index, 64)
    .storeUint(index, 64)
    .storeAddress(recipient)
    .endCell();
}
export function transfer(recipient, sender) {
  return beginCell()
    .storeUint(0x5fcc3d14, 32)
    .storeUint(1, 64)
    .storeAddress(recipient)
    .storeAddress(sender)
    .storeBit(false)
    .storeCoins(0)
    .storeBit(false)
    .endCell();
}
export function unsignedTestnet(owner, group, index) {
  const { init, address } = collection(owner, group);
  const message = {
    address: address.toString({ testOnly: true }),
    amount: toNano("0.14").toString(),
  };
  if (index === undefined)
    message.stateInit = beginCell()
      .store(storeStateInit(init))
      .endCell()
      .toBoc()
      .toString("base64");
  else {
    if (!catalog.some((x) => x.group === group && x.index === index))
      throw Error("Invalid serial");
    message.payload = mint(index, owner).toBoc().toString("base64");
  }
  return {
    network: "-3",
    from: owner.toRawString(),
    validUntil: Math.floor(Date.now() / 1000) + 300,
    messages: [message],
  };
}
