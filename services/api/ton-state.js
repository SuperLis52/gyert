import { catalog, series } from "../../apps/client/catalog.js";

const prefix = "https://gyert.onrender.com/ton/meta/";
import codes from "../../apps/client/ton-codes.json" with { type: "json" };
export function createTonState({
  beginCell,
  Cell,
  contractAddress,
  Dictionary,
  toNano,
  storeStateInit,
}) {
  const code = Cell.fromBase64(codes.collection),
    item = Cell.fromBase64(codes.item);
  const hashes = {
    collection: code.hash().toString("hex"),
    item: item.hash().toString("hex"),
  };
  function collection(owner, group) {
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
  function itemAddress(parent, index) {
    const data = beginCell()
      .storeUint(index, 64)
      .storeAddress(parent)
      .endCell();
    return contractAddress(0, { code: item, data });
  }
  function mint(index, recipient) {
    return beginCell()
      .storeUint(1, 32)
      .storeUint(index, 64)
      .storeUint(index, 64)
      .storeAddress(recipient)
      .endCell();
  }
  function transfer(recipient, sender) {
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
  function unsignedTestnet(owner, group, index) {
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

  return { collection, itemAddress, mint, transfer, unsignedTestnet, hashes };
}
