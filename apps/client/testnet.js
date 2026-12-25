import { api } from "./transport.js";
const $ = (id) => document.getElementById(id);
const show = (msg) => {
  $("info").textContent = msg;
};
async function run() {
  const user = await api("me");
  if (user.username !== "dev")
    return show("Выпуск доступен только аккаунту @dev.");
  const { TonConnect, CHAIN } = globalThis.TonConnectSDK;
  const memory = new Map();
  const connector = new TonConnect({
    manifestUrl: location.origin + "/tonconnect-manifest.json",
    analytics: { mode: "off" },
    storage: {
      getItem: async (k) => memory.get(k) ?? null,
      setItem: async (k, v) => memory.set(k, v),
      removeItem: async (k) => memory.delete(k),
    },
  });
  connector.setConnectionNetwork(CHAIN.TESTNET);
  const sent = new Map();
  let generation = 0,
    tx;
  function reset() {
    generation++;
    $("latest").hidden = $("progress").hidden = true;
    tx = null;
    $("sign").hidden = $("explorer").hidden = true;
  }
  function status() {
    reset();
    const a = connector.account;
    $("connect").hidden = !!a;
    $("wallet").hidden = true;
    $("disconnect").hidden = !a;
    $("check").hidden = a?.chain !== CHAIN.TESTNET;
    show(
      !a
        ? "Подключите кошелёк в режиме Testnet."
        : a.chain !== CHAIN.TESTNET
          ? "Нужна сеть TON Testnet. Отключите текущий кошелёк."
          : "Проверьте состояние выбранной коллекции.",
    );
  }
  connector.onStatusChange(status, () => {
    status();
    show("Не удалось подключиться. Проверьте сеть кошелька.");
  });
  status();
  $("connect").onclick = () => {
    const link = connector.connect({
      universalLink: "https://app.tonkeeper.com/ton-connect",
      bridgeUrl: "https://bridge.tonapi.io/bridge",
    });
    $("wallet").href = link;
    $("wallet").hidden = false;
    $("connect").hidden = true;
    show("Подтвердите подключение в Tonkeeper и вернитесь на страницу.");
    window.open(link, "_blank", "noopener,noreferrer");
  };
  $("group").onchange = status;
  $("disconnect").onclick = async () => {
    reset();
    await connector.disconnect();
    status();
  };
  $("check").onclick = async () => {
    reset();
    const ticket = generation;
    show("Проверяем контракт в TON Testnet…");
    try {
      const plan = await api(
        "frequency/plan",
        { wallet: connector.account.address, group: $("group").value },
        { user: user.id },
      );
      if (ticket !== generation) return;
      $("explorer").href =
        "https://testnet.tonviewer.com/" + encodeURIComponent(plan.address);
      $("explorer").hidden = false;
      $("progress").hidden = false;
      $("progress").textContent =
        "Счётчик коллекции · " + plan.count + " из " + plan.total;
      if (plan.latest) {
        $("latest").href =
          "https://testnet.tonviewer.com/" +
          encodeURIComponent(plan.latest.address);
        $("latest").hidden = false;
        $("progress").textContent +=
          " · " +
          plan.latest.name +
          (plan.latest.held ? " в вашем кошельке" : " у другого владельца");
      }
      if (!plan.tx)
        return show(
          "Все индексы использованы. Проверьте выпуск в обозревателе.",
        );
      if (sent.get(plan.address) === plan.name)
        return show(
          "Состояние ещё не изменилось. Проверьте транзакцию в обозревателе и повторите проверку позже.",
        );
      tx = plan;
      show(
        (plan.action === "deploy" ? "Создание коллекции " : "Выпуск ") +
          plan.name +
          " · 0,14 тестового TON плюс газ. Адрес контракта " +
          plan.address,
      );
      $("sign").hidden = false;
    } catch (e) {
      if (generation === ticket)
        show(
          e.status === 409
            ? "Не удалось подтвердить коллекцию или последний NFT. Дождитесь исполнения и проверьте сеть ещё раз."
            : "Проверка не удалась. Запрос подписи заблокирован.",
        );
    }
  };
  $("sign").onclick = async () => {
    const plan = tx;
    const payload = plan?.tx;
    if (
      !payload ||
      payload.network !== "-3" ||
      connector.account?.chain !== "-3" ||
      payload.from !== connector.account.address ||
      payload.validUntil < Date.now() / 1000
    ) {
      status();
      return;
    }
    tx = null;
    $("sign").hidden = true;
    $("disconnect").disabled = $("group").disabled = $("check").disabled = true;
    try {
      show("Проверьте сумму и адрес в кошельке.");
      await connector.sendTransaction(payload);
      sent.set(plan.address, plan.name);
      show(
        "Кошелёк вернул подписанное сообщение. Проверьте исполнение в обозревателе перед следующим запросом.",
      );
    } catch {
      show("Проверьте историю в кошельке перед повтором.");
    } finally {
      $("disconnect").disabled =
        $("group").disabled =
        $("check").disabled =
          false;
    }
  };
}
run().catch(() => show("Войдите в Gyert как @dev и обновите страницу."));
