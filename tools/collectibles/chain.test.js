import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { network } from "hardhat";
import { BrowserProvider, ContractFactory } from "ethers";
import solc from "solc";

const source = readFileSync(new URL("./GyertLab.sol", import.meta.url), "utf8");
// Only in the test compiler input. Reach the balance boundary without
// thousands of transactions. No storage setter exists in GyertLab.
const fixture = `
contract LimitFixture is GyertLab {
    constructor(address target) { handles[target] = HANDLE_CAP - 1; }
}`;
const compiled = JSON.parse(
  solc.compile(
    JSON.stringify({
      language: "Solidity",
      sources: { "GyertLab.sol": { content: source + fixture } },
      settings: {
        evmVersion: "cancun",
        optimizer: { enabled: true, runs: 200 },
        outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
      },
    }),
    {
      import(path) {
        if (!path.startsWith("@openzeppelin/contracts/") || path.includes(".."))
          return { error: "Unexpected dependency" };
        return {
          contents: readFileSync(
            new URL("./node_modules/" + path, import.meta.url),
            "utf8",
          ),
        };
      },
    },
  ),
);
for (const issue of compiled.errors || []) {
  if (issue.severity === "error") throw Error(issue.formattedMessage);
}

const project = await network.create("lab");
const provider = new BrowserProvider(project.provider, undefined, {
  cacheTimeout: -1,
  pollingInterval: 10,
});
const [issuer, alice, bob] = await Promise.all(
  [0, 1, 2].map((n) => provider.getSigner(n)),
);
const a = alice.address,
  b = bob.address;
async function deploy(name, ...args) {
  const build = compiled.contracts["GyertLab.sol"][name];
  const factory = new ContractFactory(
    build.abi,
    build.evm.bytecode.object,
    issuer,
  );
  const contract = await factory.deploy(...args);
  return contract.waitForDeployment();
}
const send = async (tx) => (await tx).wait();
const revert = async (promise, reason) =>
  assert.rejects(
    promise,
    (e) => e.code === "CALL_EXCEPTION" && e.revert?.name === reason,
  );
try {
  assert.equal((await provider.getNetwork()).chainId, 31337n);
  await test("Published gallery agrees with 27 freshly minted ERC-721 metadata records", async () => {
    const lab = await deploy("GyertLab");
    const gallery = readFileSync(new URL("../../apps/client/gallery.html", import.meta.url), "utf8");
    const cards = gallery.split("<figure>").slice(1);
    assert.equal(cards.length, 27);
    const poses = { Coding: "Код", Thinking: "Идея", Celebrating: "Релиз" };
    const seen = new Set();
    for (let i=0; i<27; i++) {
      await send(lab.issueDeveloper(a,i%3,Math.floor(i/3)%3,Math.floor(i/9)));
      const uri = await lab.tokenURI(i+1);
      const item = JSON.parse(Buffer.from(uri.split(",")[1], "base64").toString());
      const [pose,bg,pattern] = item.attributes.map(t=>t.value);
      assert.equal(item.serial,i+1);
      const label = "#"+String(item.serial).padStart(2,"0")+"</b> · "+poses[pose]+" · "+bg+" / "+pattern;
      assert.ok(cards[i].includes(label));
      seen.add(JSON.stringify(item.attributes));
    }
    assert.equal(seen.size,27);
  });
  await test("Developer metadata and serials survive transfer", async () => {
    const lab = await deploy("GyertLab");
    assert.equal(await lab.supportsInterface("0x80ac58cd"), true);
    await send(lab.issueDeveloper(a, 1, 2, 0));
    const uri = await lab.tokenURI(1);
    const metadata = JSON.parse(
      Buffer.from(uri.split(",")[1], "base64").toString(),
    );
    assert.equal(metadata.name, "Developer #1");
    assert.deepEqual(
      metadata.attributes.map((x) => x.value),
      ["Thinking", "Sunrise", "Grid"],
    );
    await send(lab.connect(alice).transferFrom(a, b, 1));
    assert.equal(await lab.ownerOf(1), b);
    assert.equal(await lab.tokenURI(1), uri);
  });
  await test("Only issuer can create valid, unique names and numbers", async () => {
    const lab = await deploy("GyertLab");
    await revert(
      lab.connect(bob).issueNumber.staticCall(a, 10),
      "Unauthorized",
    );
    for (const bad of ["ab", "Labname", "4test", "lab/name", "юзернейм"])
      await revert(lab.issueHandle.staticCall(a, bad), "InvalidIdentifier");
    await revert(lab.issueNumber.staticCall(a, 0), "InvalidIdentifier");
    await send(lab.issueHandle(a, "labname"));
    await send(lab.issueNumber(b, 17));
    await revert(lab.issueHandle.staticCall(b, "labname"), "AlreadyIssued");
    await revert(lab.issueNumber.staticCall(a, 17), "AlreadyIssued");
    assert.equal(await lab.handleSerial("labname"), 1n);
    assert.equal(await lab.numberSerial(17), 2n);
    assert.equal(await lab.lastSerial(), 2n);
    await revert(
      lab.connect(bob).transferFrom.staticCall(a, b, 1),
      "ERC721InsufficientApproval",
    );
    await send(lab.connect(alice).transferFrom(a, b, 1));
    assert.equal(await lab.handles(a), 0n);
    assert.equal(await lab.handles(b), 1n);
  });
  await test("Cap of 5000 counts handles only and covers incoming transfers", async () => {
    const lab = await deploy("LimitFixture", a);
    await send(lab.issueHandle(a, "labtest1"));
    assert.equal(await lab.handles(a), 5000n);
    await revert(lab.issueHandle.staticCall(a, "labtest2"), "HandleLimit");
    await send(lab.issueHandle(b, "labtest2"));
    await revert(
      lab.connect(bob).transferFrom.staticCall(b, a, 2),
      "HandleLimit",
    );
    await send(lab.issueNumber(a, 1));
    await send(lab.connect(alice).transferFrom(a, a, 1));
    await send(lab.connect(alice).transferFrom(a, b, 1));
    await send(lab.connect(bob).transferFrom(b, a, 2));
    assert.equal(await lab.handles(a), 5000n);
    assert.equal(await lab.handles(b), 1n);
  });
} finally {
  provider.destroy();
  await project.close();
}
