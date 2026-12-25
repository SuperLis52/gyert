import { readFileSync } from "node:fs";
import { compileFunc } from "@ton-community/func-js";
import { Cell } from "@ton/core";
import * as core from "@ton/core";
import { createTonState } from "../../services/api/ton-state.js";
export const {
  collection,
  itemAddress,
  mint,
  transfer,
  unsignedTestnet,
  hashes,
} = createTonState(core);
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
if (
  code.hash().toString("hex") !== hashes.collection ||
  item.hash().toString("hex") !== hashes.item
)
  throw Error("Bundled TON bytecode mismatch");
