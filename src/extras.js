"use strict";
// ExLauncher: logo and theme, the build manager (mods, backups, repair, speed,
// voice chat), play statistics and crash fixes. Loaded after app.js.

// ---------------------------------------------------------------------------
// Logo
// ---------------------------------------------------------------------------

function logoSvg() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 32 32");
  for (const [shade, d] of LOGO) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("class", shade);
    path.setAttribute("fill-rule", "evenodd");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

function showLogo() {
  const mark = logoSvg();
  mark.classList.add("logo");
  document.querySelector(".brand .logo").replaceWith(mark);
}

// ---------------------------------------------------------------------------
// The icon of the AI assistant, chosen on the admin page of the worker
// ---------------------------------------------------------------------------

const SERVER = "https://pepe-ai.wsmp.workers.dev";

/** Without a chosen picture, or without internet, the usual icon stays. */
function showAiIcon() {
  const picture = new Image();
  picture.onload = () => {
    const own = () => el("img", { class: "ai-icon", src: picture.src, alt: "" });
    document.querySelector('.nav-item[data-tab="ai"] > svg')?.replaceWith(own());
    document.querySelector(".ai-title").prepend(own());
  };
  picture.src = `${SERVER}/ai-icon?t=${Date.now()}`;
}
showAiIcon();

// ---------------------------------------------------------------------------
// Theme: background, transparency, font
// ---------------------------------------------------------------------------

const FONTS = { inter: "Inter, sans-serif", segoe: "'Segoe UI', sans-serif", mono: "Consolas, monospace", serif: "Georgia, serif", montserrat: "Montserrat, sans-serif", rubik: "Rubik, sans-serif", nunito: "Nunito, sans-serif", manrope: "Manrope, sans-serif", unbounded: "Unbounded, sans-serif", comfortaa: "Comfortaa, sans-serif", "exo-2": "'Exo 2', sans-serif" };
const themeDefaults = { background: "stars", blur: 0, dim: 55, opacity: 100, font: "inter" };
const readTheme = () => ({ ...themeDefaults, ...store.read("theme", {}) });
let backgroundUrl = "";

/** The chosen picture or video is kept in the database of the window. */
function media(mode, action) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("exlauncher", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("media");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const transaction = open.result.transaction("media", mode);
      const request = action(transaction.objectStore("media"));
      transaction.oncomplete = () => (open.result.close(), resolve(request.result));
      transaction.onerror = () => (open.result.close(), reject(transaction.error));
    };
  });
}

async function showBackground() {
  const theme = readTheme();
  const box = $("wallpaper");
  const file = theme.background === "file" ? await media("readonly", (s) => s.get("background")).catch(() => null) : null;
  if (backgroundUrl) URL.revokeObjectURL(backgroundUrl);
  backgroundUrl = "";
  box.replaceChildren();
  if (file) {
    backgroundUrl = URL.createObjectURL(file);
    const node = file.type.startsWith("video/")
      ? el("video", { src: backgroundUrl, autoplay: true, loop: true, muted: true, playsInline: true })
      : el("img", { src: backgroundUrl, alt: "" });
    node.style.filter = `blur(${theme.blur}px)`;
    const shade = el("i");
    shade.style.opacity = String(theme.dim / 100);
    box.append(node, shade);
  }
  document.body.classList.toggle("has-wallpaper", Boolean(file));
}

/** A video must not take the graphics card away from the game. */
function pauseWallpaper(playing) {
  const video = $("wallpaper").querySelector("video");
  if (!video) return;
  if (playing) video.pause();
  else video.play().catch(() => {});
}

function showTheme() {
  const theme = readTheme();
  const root = document.documentElement.style;
  root.setProperty("--font", FONTS[theme.font] ?? FONTS.inter);
  root.setProperty("--opacity", `${theme.opacity}%`);
  $("theme-background").value = theme.background;
  $("theme-font").value = theme.font;
  for (const name of ["blur", "dim", "opacity"]) $(`theme-${name}`).value = theme[name];
  $("theme-file-row").hidden = theme.background !== "file";
  $("sky").hidden = theme.background === "solid";
}

function changeTheme(changes) {
  store.write("theme", { ...readTheme(), ...changes });
  showTheme();
}

$("theme-background").addEventListener("change", () => {
  changeTheme({ background: $("theme-background").value });
  showBackground();
});
$("theme-font").addEventListener("change", () => changeTheme({ font: $("theme-font").value }));
for (const name of ["blur", "dim", "opacity"]) {
  $(`theme-${name}`).addEventListener("input", () => {
    changeTheme({ [name]: Number($(`theme-${name}`).value) });
    if (name !== "opacity") showBackground();
  });
}
$("theme-file-button").addEventListener("click", () => $("theme-file").click());
$("theme-file").addEventListener("change", () =>
  guard(async () => {
    const file = $("theme-file").files[0];
    $("theme-file").value = "";
    if (!file) return;
    if (!/^(image|video)\//.test(file.type)) throw new Error("Подойдёт картинка или видео.");
    if (file.size > 60 * 1048576) throw new Error("Файл больше 60 МБ. Выберите полегче.");
    await media("readwrite", (s) => s.put(file, "background"));
    await showBackground();
  }),
);
// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

let stats = {};
const played = (id) => stats[id] ?? { seconds: 0, launches: 0, first: 0, last: 0 };
const hours = (seconds) => (seconds < 3600 ? `${Math.floor(seconds / 60)} мин` : `${(seconds / 3600).toFixed(1)} ч`);
const dateText = (time) => (time ? new Date(time * 1000).toLocaleDateString("ru", { day: "numeric", month: "long", year: "numeric" }) : "ещё не играли");

async function loadStats() {
  stats = await invoke("get_stats");
  showBuilds();
  drawStats();
}

function totals() {
  const all = Object.values(stats);
  const first = all.map((item) => item.first).filter(Boolean);
  return {
    seconds: all.reduce((sum, item) => sum + item.seconds, 0),
    launches: all.reduce((sum, item) => sum + item.launches, 0),
    first: first.length ? Math.min(...first) : 0,
  };
}

function drawStats() {
  if (currentTab !== "profile") return;
  const all = totals();
  $("stat-time").textContent = hours(all.seconds);
  $("stat-launches").textContent = String(all.launches);
  $("stat-first").textContent = dateText(all.first);
  $("stat-builds").replaceChildren(
    ...builds
      .filter((build) => played(build.id).launches)
      .sort((a, b) => played(b.id).seconds - played(a.id).seconds)
      .map((build) => el("div", { class: "setting row" }, el("span", {}, build.name), el("span", { class: "hint" }, `${hours(played(build.id).seconds)} · ${played(build.id).launches} запусков`))),
  );
}

// ---------------------------------------------------------------------------
// Build manager
// ---------------------------------------------------------------------------

let managed = null; // the build shown in the dialog
let manageBusy = false;

async function openManager(build) {
  managed = build;
  $("manage-title").textContent = build.name;
  $("manage-info").textContent = `${describeVersion(build)} · ${hours(played(build.id).seconds)} в игре · последний запуск: ${dateText(played(build.id).last)}`;
  $("manage-status").textContent = "";
  $("manage-mods-box").hidden = build.loader === "vanilla";
  $("manage-voice").hidden = build.loader === "vanilla";
  if (!$("manage").open) $("manage").showModal();
  await refreshManager();
}

async function refreshManager() {
  const buildId = managed.id;
  const [mods, backups, boost, memory] = await Promise.all([
    invoke("list_mod_files", { buildId }),
    invoke("list_backups", { buildId }),
    invoke("boost_state", { buildId }),
    invoke("memory_info", { buildId }),
  ]);
  if (managed.id !== buildId) return;
  $("boost-switch").setAttribute("aria-checked", String(boost));
  $("manage-memory").textContent = settings.autoRam
    ? `Память: авто, сейчас ${memory.autoMb} МБ (свободно ${memory.freeMb} из ${memory.totalMb} МБ). Java подбирается сама.`
    : `Память: ${settings.ramMb} МБ, выбрана вручную. Java подбирается сама.`;
  $("manage-mods").replaceChildren(
    ...mods.map((mod) =>
      el(
        "div",
        { class: "mod-file" },
        el("span", { title: mod.file }, mod.name),
        el("button", {
          type: "button",
          class: "switch",
          role: "switch",
          "aria-checked": String(mod.enabled),
          "aria-label": mod.name,
          onclick: () => manage("Переключаю...", () => invoke("toggle_mod", { buildId, file: mod.file, enabled: !mod.enabled })),
        }, el("i")),
      ),
    ),
  );
  if (!mods.length) $("manage-mods").append(el("p", { class: "hint" }, "Модов нет."));
  $("manage-backups").replaceChildren(
    ...backups.map((backup) =>
      el(
        "div",
        { class: "mod-file" },
        el("span", {}, `${new Date(backup.created * 1000).toLocaleString("ru")} · ${formatSize(backup.size)}`),
        el("button", { type: "button", class: "btn", onclick: () => restoreBackup(backup) }, "Вернуть"),
      ),
    ),
  );
  if (!backups.length) $("manage-backups").append(el("p", { class: "hint" }, "Копии появятся сами перед изменениями сборки."));
}

/** Runs one action of the dialog, with a status line and no double clicks. */
async function manage(text, action) {
  if (manageBusy) return;
  manageBusy = true;
  $("manage-status").textContent = text;
  for (const button of $("manage").querySelectorAll("button")) button.disabled = true;
  await guard(action);
  for (const button of $("manage").querySelectorAll("button")) button.disabled = false;
  $("manage-status").textContent = "";
  manageBusy = false;
  await guard(async () => {
    await loadBuilds();
    if ($("manage").open) await refreshManager();
  });
}

function restoreBackup(backup) {
  const build = managed;
  $("manage").close();
  askConfirm("Вернуть миры и настройки?", "Миры и настройки сборки станут такими, как в этой копии. Нынешнее состояние сначала сохранится отдельной копией.", "Вернуть", async () => {
    await invoke("restore_backup", { buildId: build.id, name: backup.name });
    toast("Копия восстановлена.");
  });
}

$("repair").addEventListener("click", () =>
  manage("Чиним...", async () => {
    const fixed = await invoke("repair_build", { buildId: managed.id });
    toast(`Готово. ${fixed.join(". ")}.`);
  }),
);
$("boost-switch").addEventListener("click", () => {
  const enabled = $("boost-switch").getAttribute("aria-checked") !== "true";
  manage(enabled ? "Ускоряю..." : "Возвращаю как было...", async () => {
    const result = await invoke("set_boost", { buildId: managed.id, enabled });
    const skipped = result.skipped.length ? ` Нет версии для этой сборки: ${result.skipped.join(", ")}.` : "";
    toast((enabled ? "Буст FPS включён." : "Буст FPS выключен.") + skipped);
  });
});
for (const [id, ptt] of [["voice-ptt", true], ["voice-auto", false]]) {
  $(id).addEventListener("click", () =>
    manage("Ставлю голосовой чат...", async () => {
      await invoke("setup_voice_chat", { buildId: managed.id, pushToTalk: ptt });
      toast("Simple Voice Chat настроен. Он должен быть у всех игроков.");
    }),
  );
}
$("backup-now").addEventListener("click", () =>
  manage("Сохраняю копию...", async () => {
    toast((await invoke("create_backup", { buildId: managed.id })) ? "Копия сделана." : "Пока нечего сохранять: сборку ещё не запускали.");
  }),
);
$("apply-options").addEventListener("click", () =>
  manage("Переношу настройки...", async () => {
    toast((await invoke("apply_shared_options", { buildId: managed.id })) ? "Управление и звуки перенесены." : "Сначала сыграйте в любой сборке.");
  }),
);
$("duplicate-build").addEventListener("click", () =>
  manage("Копирую...", async () => {
    const copy = await invoke("duplicate_build", { buildId: managed.id });
    $("manage").close();
    selectBuild(copy.id);
    toast(`Создана ${copy.name}.`);
  }),
);
$("manage").addEventListener("cancel", (event) => manageBusy && event.preventDefault());
$("build-search").addEventListener("input", () => showBuilds());

// ---------------------------------------------------------------------------
// Crash fixes
// ---------------------------------------------------------------------------

async function analyzeCrash(buildId, log) {
  $("crash-fixes").replaceChildren();
  const found = await invoke("analyze_crash", { buildId, log }).catch(() => null);
  if (!found) return;
  $("crash-message").textContent = found.text;
  const apply = async (fix) => {
    if (fix.kind === "disable") await invoke("toggle_mod", { buildId, file: fix.target, enabled: false });
    if (fix.kind === "install") await invoke("install_missing", { buildId, slug: fix.target });
    if (fix.kind === "memory") {
      const memory = await invoke("memory_info", { buildId });
      const now = settings.autoRam ? memory.autoMb : settings.ramMb;
      await saveSettings({ autoRam: false, ramMb: Math.min(maxRam(memory.totalMb), now + 1024) });
    }
    $("crash").close();
    await loadBuilds();
    // One click: fix and start again.
    if (buildId !== settings.buildId) return toast("Готово. Запустите игру ещё раз.");
    if (fix.kind === "disable") toast("Мод отключён. Включить обратно можно в «Установлено».");
    await launch();
  };
  $("crash-fixes").replaceChildren(
    ...found.fixes.map((fix) =>
      el("button", { class: "btn install", onclick: (event) => ((event.currentTarget.disabled = true), guard(() => apply(fix))) }, `${fix.label} и запустить`),
    ),
  );
}

// ---------------------------------------------------------------------------
// The daily gift (virtual roubles) and the bell
// ---------------------------------------------------------------------------

const GIFT_EVERY_MS = 24 * 60 * 60 * 1000;
const RARITY = { common: ["Обычный", 60, 3, 8], rare: ["Редкий", 25, 9, 18], epic: ["Эпический", 12, 19, 30] };

const between = (from, to) => from + Math.floor(Math.random() * (to - from + 1));
/** An amount like 7,43: never a round one. */
const uneven = (from, to) => (between(from, to - 1) * 100 + between(0, 9) * 10 + between(1, 9)) / 100;
const money = (value) => value.toLocaleString("ru", { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 });
const addRoubles = (amount) => store.write("roubles", Math.round((roubles() + amount) * 100) / 100);
/** What one gift holds: its rarity and the roubles. */
function rollGift() {
  const kinds = Object.values(RARITY);
  let point = Math.random() * kinds.reduce((sum, [, weight]) => sum + weight, 0);
  const [title, , from, to] = kinds.find(([, weight]) => (point -= weight) < 0) ?? kinds[0];
  return { title, roubles: uneven(from, to) };
}

const dailyWait = () => Math.max(0, store.read("gift-at", 0) + GIFT_EVERY_MS - Date.now());
// Gifts given by the owner of the launcher; they can be opened at any time.
let granted = 0;
let opening = false;
const giftWait = () => (granted ? 0 : dailyWait());

async function loadGrants() {
  const amount = me ? dataOf(await db.rpc("gift_pending")) : 0;
  granted = Number.isInteger(amount) ? amount : 0;
  showGift();
}

/** Virtual roubles: they live only in this launcher and are not money. */
const roubles = () => store.read("roubles", 0);
const showRoubles = () => {
  for (const id of ["balance", "stat-roubles"]) $(id).textContent = `${money(roubles())} ₽`;
};

// A promo code is checked by the server: every account can use it once.
$("promo-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const promo = $("promo-input").value.trim();
  if (!promo || $("promo-send").disabled) return;
  $("promo-send").disabled = true;
  guard(async () => {
    const answer = dataOf(await db.rpc("promo_redeem", { promo }));
    if (answer.error) return toast(answer.error);
    addRoubles(answer.roubles);
    showRoubles();
    $("promo-input").value = "";
    toast(`Промокод принят: +${answer.roubles} ₽.`);
  }).finally(() => ($("promo-send").disabled = false));
});

function showGift() {
  showRoubles();
  const wait = giftWait();
  const minutes = Math.ceil(wait / 60_000);
  $("gift").textContent = wait ? `Следующий ${Math.floor(minutes / 60)}ч ${minutes % 60}м` : "Открыть подарок";
  $("gift").classList.toggle("waiting", Boolean(wait));
  showBell();
}

// Pixel pictures on the open cards: o outline, d shade, m middle, l light, w shine.
const GIFT_ART = {
  common: ["....oooo....", "..oowwlloo..", ".owlmmmmmdo.", ".olmllllmdo.", "owmlddddmmdo", "olmldmmlmmdo", "olmldmmlmmdo", "ommldlllmmdo", ".ommmmmmmdo.", ".ommmmmmddo.", "..ooddddoo..", "....oooo...."],
  rare: ["............", "..oooooooo..", ".owwllmmmdo.", "owllwllmmmdo", "olllwllmmddo", "oddddddddddo", ".olmllllmdo.", "..olmllmdo..", "...olmmdo...", "....olmo....", ".....oo.....", "............"],
  epic: [".....oo.....", "....owlo....", "oo..olmo..oo", "owoowllmoomo", "olwolllmommo", "owlllllmmmmo", "olllwllmmmdo", "ollwwwlmmmdo", "olllwllmmmdo", "oddddddddddo", "ollllmmmmmdo", "oooooooooooo"],
};
const GIFT_INK = {
  common: { o: "#3b2a1c", d: "#8f5a32", m: "#c98a4f", l: "#eab67c", w: "#fff0d6" },
  rare: { o: "#17304f", d: "#2f74c0", m: "#4fa3ee", l: "#8fd0ff", w: "#f2fbff" },
  epic: { o: "#2f1a55", d: "#7645c9", m: "#9f72f2", l: "#cdb2ff", w: "#fff6c9" },
};

function giftPicture(kind) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("class", "gift-art");
  GIFT_ART[kind].forEach((row, y) =>
    [...row].forEach((ink, x) => {
      if (ink === ".") return;
      const dot = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      for (const [name, value] of Object.entries({ x, y, width: 1.02, height: 1.02, fill: GIFT_INK[kind][ink] })) dot.setAttribute(name, value);
      svg.append(dot);
    }),
  );
  return svg;
}

const SVG = "http://www.w3.org/2000/svg";

/** One card: a back with the letter of the logo, and an empty face for the prize. */
function giftCard(index) {
  const mark = document.createElementNS(SVG, "svg");
  mark.setAttribute("viewBox", "6 5 20 22");
  mark.setAttribute("class", "gift-mark");
  for (const [shade, d] of LOGO) {
    if (shade !== "w") continue;
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", d);
    mark.append(path);
  }
  return el(
    "button",
    { type: "button", className: "gift-card", style: `--n:${index}`, "aria-label": `Карточка ${index + 1}`, onclick: () => takeGift(index) },
    el(
      "span",
      { className: "gift-inner" },
      el("span", { className: "gift-side gift-back" }, mark, el("span", { className: "gift-pill" })),
      el("span", { className: "gift-side gift-face" }),
    ),
  );
}

/** 12:35:43 until the next gift. */
function giftClock() {
  const seconds = Math.ceil(giftWait() / 1000);
  return [seconds / 3600, (seconds / 60) % 60, seconds % 60].map((part) => String(Math.floor(part)).padStart(2, "0")).join(":");
}

/** The line above the cards and the plates on the closed ones; runs every second. */
function tickGift() {
  const wait = giftWait();
  if (wait) $("gift-note").replaceChildren("На сегодня всё — ", el("b", {}, `новая через ${giftClock()}`));
  else $("gift-note").replaceChildren("Выберите ", el("b", {}, "одну из трёх"));
  for (const card of $("gift-cards").children) {
    if (card.classList.contains("open")) continue;
    card.disabled = Boolean(wait);
    card.querySelector(".gift-pill").textContent = wait ? `Через ${giftClock()}` : "Открыть";
  }
}

let giftTimer = null;

// Three cards lie face down and the player takes one. They are kept until one is
// taken, so closing the window does not deal new ones.
$("gift").addEventListener("click", () => {
  $("gift-cards").classList.remove("done");
  $("gift-cards").replaceChildren(...[0, 1, 2].map(giftCard));
  tickGift();
  clearInterval(giftTimer);
  giftTimer = setInterval(tickGift, 1000);
  $("gift-dialog").showModal();
});
$("gift-dialog").addEventListener("close", () => clearInterval(giftTimer));
$("gift-dialog").addEventListener("click", (event) => {
  if (event.target === $("gift-dialog")) $("gift-dialog").close();
});

/** What lies on the table now. */
function giftCards() {
  let cards = store.read("gift-cards", null);
  // Cards dealt by an earlier version with round amounts are dealt again.
  if (!Array.isArray(cards) || cards.length !== 3 || cards.every((card) => Number.isInteger(card.roubles))) {
    cards = [rollGift(), rollGift(), rollGift()];
    store.write("gift-cards", cards);
  }
  return cards;
}

/** The won number runs up to its value while the card turns. */
function countUp(box, value) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const start = performance.now();
  const step = (now) => {
    const done = Math.min((now - start) / 900, 1);
    box.textContent = `+${money(done < 1 ? Math.round(value * (1 - (1 - done) ** 3) * 100) / 100 : value)} ₽`;
    if (done < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** Gives the chosen card and shows what the other two held. */
async function takeGift(chosen) {
  if (giftWait() || opening) return;
  // The daily gift goes first, a given one is used while the daily one is not ready.
  if (dailyWait()) {
    opening = true;
    const taken = await guard(async () => dataOf(await db.rpc("gift_take"))).finally(() => (opening = false));
    granted = taken ? granted - 1 : 0;
    if (!taken) return tickGift();
  } else store.write("gift-at", Date.now());
  const cards = giftCards();
  store.write("gift-cards", null);
  addRoubles(cards[chosen].roubles);
  [...$("gift-cards").children].forEach((button, index) => {
    const card = cards[index];
    const kind = Object.keys(RARITY).find((key) => RARITY[key][0] === card.title) ?? "common";
    button.disabled = true;
    button.className = `gift-card open ${kind}${index === chosen ? " chosen" : ""}`;
    button.setAttribute("aria-label", `${card.title}: +${money(card.roubles)} ₽`);
    const prize = el("strong", {}, `+${money(card.roubles)} ₽`);
    button.querySelector(".gift-face").append(giftPicture(kind), prize, el("span", { className: "gift-pill" }, card.title));
    if (index === chosen) countUp(prize, card.roubles);
  });
  $("gift-cards").classList.add("done");
  tickGift();
  showGift();
}

function notifications() {
  const list = [];
  if (incoming.length) list.push([`Заявки в друзья: ${incoming.length}`, () => openTab("friends")]);
  const messages = Object.values(unread).reduce((sum, value) => sum + value, 0);
  if (messages) list.push([`Новые сообщения: ${messages}`, () => openTab("friends")]);
  if (!giftWait()) list.push(["Подарок готов", () => $("gift").click()]);
  return list;
}

function showBell() {
  $("bell-dot").hidden = !notifications().length;
}

function closeBell() {
  $("bell-menu").hidden = true;
  $("bell").setAttribute("aria-expanded", "false");
}

$("bell").addEventListener("click", (event) => {
  event.stopPropagation();
  if (!$("bell-menu").hidden) return closeBell();
  const items = notifications().map(([text, action]) => el("button", { onclick: action }, text));
  $("bell-menu").replaceChildren(...(items.length ? items : [el("p", { class: "hint" }, "Новых уведомлений нет.")]));
  $("bell-menu").hidden = false;
  $("bell").setAttribute("aria-expanded", "true");
});
document.addEventListener("click", closeBell);
document.addEventListener("keydown", (event) => event.key === "Escape" && closeBell());
setInterval(showGift, 30_000);
