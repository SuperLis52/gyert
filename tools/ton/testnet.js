import { TonConnect, CHAIN } from "@tonconnect/sdk";
import { Address } from "@ton/core";
import qr from "qrcode-terminal";
import { unsignedTestnet } from "./ton.js";
import { catalog, series } from "../../apps/client/catalog.js";
const [, , group, action] = process.argv;
const index = action === "deploy" ? undefined : Number(action);
if (
  !Object.hasOwn(series, group) ||
  (action !== "deploy" &&
    (!/^\d+$/.test(action) ||
      !catalog.some((t) => t.group === group && t.index === index)))
)
  throw Error("node testnet.js developer|genesis|names deploy|INDEX");
const storage = new Map();
const connector = new TonConnect({
  manifestUrl: "https://gyert.onrender.com/tonconnect-manifest.json",
  analytics: { mode: "off" },
  storage: {
    getItem: async (k) => storage.get(k) ?? null,
    setItem: async (k, v) => storage.set(k, v),
    removeItem: async (k) => storage.delete(k),
  },
});
connector.setConnectionNetwork(CHAIN.TESTNET);
const timer = setTimeout(() => {
  console.error("Время ожидания кошелька истекло");
  process.exit(1);
}, 300000);
try {
  const wallet = await new Promise((resolve, reject) => {
    connector.onStatusChange((w) => {
      if (w) resolve(w);
    }, reject);
    const link = connector.connect({
      universalLink: "https://app.tonkeeper.com/ton-connect",
      bridgeUrl: "https://bridge.tonapi.io/bridge",
    });
    console.log(
      "Отсканируйте в Tonkeeper с отдельным тестовым кошельком TON Testnet.",
    );
    qr.generate(link, { small: true });
  });
  if (wallet.account.chain !== "-3") throw Error("Wrong network");
  const owner = Address.parse(wallet.account.address);
  const tx = unsignedTestnet(owner, group, index);
  console.log("TON Testnet ·", group, action, "· 0.14 тестовых TON плюс газ");
  console.log("Адрес коллекции", tx.messages[0].address);
  if (
    connector.account?.chain !== CHAIN.TESTNET ||
    connector.account.address !== wallet.account.address
  )
    throw Error("Wallet changed");
  await connector.sendTransaction(tx);
  console.log(
    "Кошелёк вернул подписанное сообщение. Проверьте выполнение в обозревателе TON Testnet перед следующим запросом.",
  );
} catch {
  console.error(
    "Запрос прерван. Проверьте сеть и историю кошелька перед повтором.",
  );
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
  if (connector.connected) await connector.disconnect().catch(() => {});
  connector.pauseConnection();
  storage.clear();
}
