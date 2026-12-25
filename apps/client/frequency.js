import {
  catalog,
  series,
  backgrounds,
  patterns,
  quote,
  handles,
} from "./catalog.js";
import { api } from "./transport.js";
const $ = (q) => document.querySelector(q);
const node = (tag, text) =>
  Object.assign(document.createElement(tag), { textContent: text });
const modal = $("dialog"),
  [search, bg, pattern] = document.querySelectorAll(".filters>*");
for (const v of backgrounds) bg.add(new Option(v, v));
for (const v of patterns) pattern.add(new Option(v, v));
let group, selected;
function render() {
  const term = search.value.toLowerCase().trim();
  const items = catalog.filter(
    (t) =>
      t.group === group &&
      [t.name, ...t.attributes.map((a) => a.value)]
        .join(" ")
        .toLowerCase()
        .includes(term) &&
      (group !== "developer" ||
        ((!bg.value || t.attributes[1].value === bg.value) &&
          (!pattern.value || t.attributes[2].value === pattern.value))),
  );
  $("#count").textContent = items.length + " шт.";
  $("#grid").replaceChildren(
    ...items.map((t) => {
      const a = node("a", "");
      a.className = "tile";
      a.href = "#" + t.id;
      const img = new Image();
      img.loading = "lazy";
      img.alt = "";
      img.src = t.image;
      a.append(
        img,
        node("strong", t.name),
        node(
          "span",
          t.group === "developer"
            ? t.attributes.map((x) => x.value).join(" · ")
            : t.group === "names"
              ? "Коллекционное имя"
              : "First Generation",
        ),
      );
      return a;
    }),
  );
  if (!items.length) $("#grid").append(node("p", "Совпадений нет"));
}
async function route() {
  const id = location.hash.slice(1);
  const item = catalog.find((t) => t.id === id);
  const next =
    item?.group ??
    (Object.hasOwn(series, id) || id === "auctions" ? id : "developer");
  if (group !== next) {
    group = next;
    search.value = bg.value = pattern.value = "";
    document
      .querySelectorAll("nav a")
      .forEach((a) =>
        a.toggleAttribute("aria-current", a.hash === "#" + group),
      );
    $("#browse").hidden = group === "auctions";
    $("#trial-panel").hidden = group !== "auctions";
    bg.hidden = pattern.hidden = group !== "developer";
    if (group === "auctions") refresh();
    else {
      $("#heading").textContent = series[group];
      render();
    }
  }
  selected = item;
  if (!item) {
    modal.close();
    return;
  }
  $("#name").textContent = item.name;
  $("#image").src = item.image;
  $("#series").textContent = "GYERT / " + item.group.toUpperCase();
  $("#traits").replaceChildren(
    ...item.attributes.flatMap((a) => [
      node("dt", a.trait_type),
      node("dd", a.value),
    ]),
  );
  $("#copy").textContent = "Скопировать ссылку";
  $("#meta").href = "/ton/meta/" + item.id + ".json";
  $("details").open = false;
  $("#chain").textContent = "Загрузка…";
  modal.showModal();
  modal.scrollTop = 0;
  try {
    const res = await fetch("/ton/sandbox/" + item.id);
    if (!res.ok) throw Error();
    const proof = await res.json();
    if (selected === item)
      $("#chain").textContent =
        "Адрес в тесте\n" +
        proof.address +
        "\nКоллекция\n" +
        proof.collection.address +
        "\nИндекс " +
        proof.index +
        "\nSHA-256 изображения\n" +
        proof.sha256;
  } catch {
    if (selected === item)
      $("#chain").textContent = "Не удалось загрузить данные";
  }
}
$("#close").onclick = () => modal.close();
modal.onclose = () => {
  if (selected) history.replaceState(null, "", "#" + group);
  selected = null;
};
$("#copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    $("#copy").textContent = "Скопировано";
  } catch {
    $("#copy").textContent = location.href;
  }
};
for (const input of [search, bg, pattern]) input.oninput = render;
const money = (x) => "$" + (x / 100).toFixed(2);
const amount = $("#amount"),
  start = $("#start"),
  status = $("#status");
const cents = (el) => Math.round(el.valueAsNumber * 100);
amount.oninput = () => {
  const result = amount.checkValidity() && quote(cents(amount));
  start.disabled = !result;
  $("#fee").textContent = result ? money(result.fee) : "—";
  $("#net").textContent = result ? money(result.net) : "—";
};
const path = "frequency/trials";
async function act(button, url, body) {
  button.disabled = true;
  try {
    await api(url, body);
    await refresh();
  } catch (e) {
    button.disabled = false;
    status.textContent =
      e.status === 409
        ? "Ставка или владелец изменились. Обновите список."
        : "Не удалось выполнить действие. Проверьте сумму и вход.";
  }
}
let generation = 0;
async function refresh() {
  const ticket = ++generation;
  status.textContent = "Загрузка…";
  start.hidden = $("#login").hidden = true;
  $("#lots").replaceChildren();
  try {
    const { username, rows } = await api(path);
    if (ticket !== generation) return;
    $("#operator").hidden = username !== "dev";
    start.hidden =
      handles.includes(username) ||
      username === "dev" ||
      rows.some((l) => l.mine && !l.closed);
    start.textContent = "Выставить @" + username + " в тестовом режиме";
    start.onclick = () =>
      act(start, path, { handle: username, cents: cents(amount) });
    status.textContent = rows.length ? "" : "Активных лотов пока нет.";
    for (const row of rows) {
      const card = node("section", "");
      card.className = "sheet";
      card.append(
        node("strong", "@" + row.handle + " · " + money(row.amount)),
        node(
          "p",
          row.closed
            ? "Торги закончены"
            : (row.leading ? "Ваша ставка лидирует · " : "") +
                "До " +
                new Date(row.ends).toLocaleString("ru-RU"),
        ),
      );
      if (row.mine) {
        const drop = node("button", "Снять лот");
        drop.onclick = () => act(drop, path + "/" + row.id + "/withdraw", {});
        card.append(drop);
      } else if (!row.closed && !row.leading) {
        const input = node("input", "");
        input.type = "number";
        input.step = ".01";
        input.required = true;
        input.min = input.value = (
          Math.ceil((row.amount * 105) / 100) / 100
        ).toFixed(2);
        input.max = "1000000";
        input.ariaLabel = "Следующая ставка";
        const bid = node("button", "Сделать тестовую ставку");
        bid.onclick = () => {
          if (input.reportValidity())
            act(bid, path + "/" + row.id + "/bid", { cents: cents(input) });
        };
        card.append(input, bid);
      }
      $("#lots").append(card);
    }
  } catch (e) {
    if (ticket !== generation) return;
    $("#operator").hidden = true;
    $("#login").hidden = e.status !== 401;
    status.textContent =
      e.status === 401
        ? "Для просмотра лотов войдите в Gyert."
        : "Список временно недоступен.";
  }
}
$("#refresh").onclick = refresh;
amount.oninput();
window.onhashchange = route;
route();
