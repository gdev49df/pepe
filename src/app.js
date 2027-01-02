"use strict";
// ExLauncher - everything that happens in the window.
// Order: helpers, navigation, accounts, builds, home, mods, AI, friends, profile, settings, start.
// config.js and character.js are loaded before this file.

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const appWindow = window.__TAURI__.window.getCurrentWindow();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

/** Creates an HTML element. Text is always added as text, never as HTML. */
function el(tag, options = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(options)) {
    if (name === "class") node.className = value;
    else if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (name in node) node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

/** An icon from the list at the top of index.html. */
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

/** 1 мод, 2 мода, 5 модов */
function plural(count, one, few, many) {
  const form = new Intl.PluralRules("ru").select(count);
  return form === "one" ? one : form === "few" ? few : many;
}

const copyText = (text, message) =>
  guard(async () => {
    await navigator.clipboard.writeText(text);
    toast(message);
  });

function errorText(error) {
  return typeof error === "string" ? error : error?.message || "Что-то пошло не так. Попробуйте ещё раз.";
}

function toast(message, bad = false) {
  const box = el("div", { class: bad ? "toast bad" : "toast" }, el("i", { class: "dot" }), el("span", {}, message));
  $("toasts").append(box);
  while ($("toasts").children.length > 4) $("toasts").firstChild.remove();
  setTimeout(() => {
    box.classList.add("leaving");
    setTimeout(() => box.remove(), 200);
  }, bad ? 7000 : 3500);
}

/** Runs an action and shows a toast if it fails. */
async function guard(action) {
  try {
    return await action();
  } catch (error) {
    toast(errorText(error), true);
  }
}

function debounce(action, delay) {
  let timer;
  return (...values) => {
    clearTimeout(timer);
    timer = setTimeout(() => action(...values), delay);
  };
}

/** Small conveniences saved in the window's own storage. */
const store = {
  read(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch {
      return fallback;
    }
  },
  write(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* not important */
    }
  },
};

/** Fills a box with a picture; the first letter stays visible if it fails. */
function setPicture(box, url, name) {
  box.replaceChildren((name || "?").charAt(0).toUpperCase());
  if (!url) return;
  const image = el("img", { alt: "", loading: "lazy" });
  image.addEventListener("error", () => image.remove());
  image.src = url;
  box.append(image);
}

const headUrl = (name) => `https://mc-heads.net/avatar/${encodeURIComponent(name)}/64`;

function avatar(name) {
  const box = el("span", { class: "avatar" });
  setPicture(box, headUrl(name), name);
  return box;
}

/** The head of the player's own account: the worn skin, Steve when none is chosen. */
function ownAvatar(box, name) {
  setPicture(box, "", name);
  const source = skinOf(name) || steve;
  if (!source) return box;
  const image = new Image();
  image.onload = () => {
    const canvas = el("canvas", { width: 8, height: 8 });
    const paint = canvas.getContext("2d");
    paint.drawImage(image, 8, 8, 8, 8, 0, 0, 8, 8);
    paint.drawImage(image, 40, 8, 8, 8, 0, 0, 8, 8);
    setPicture(box, canvas.toDataURL(), name);
  };
  image.src = source;
  return box;
}

function formatSize(bytes) {
  const megabytes = bytes / 1048576;
  return megabytes >= 1000 ? `${(megabytes / 1024).toFixed(2)} ГБ` : `${megabytes.toFixed(1)} МБ`;
}

/** Enter sends the form, Shift+Enter makes a new line; the box grows with the text. */
function setupComposer(input, form) {
  const resize = () => {
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight + 2}px`;
  };
  input.addEventListener("input", resize);
  form.addEventListener("reset", () => setTimeout(resize));
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
}

const NAME_RULE = /^[A-Za-z0-9_]{3,16}$/;
const NAME_HELP = "От 3 до 16 символов: английские буквы, цифры и _.";

// ---------------------------------------------------------------------------
// Navigation, window buttons and background
// ---------------------------------------------------------------------------

let currentTab = "";

function openTab(name) {
  currentTab = name;
  document.body.dataset.tab = name;
  for (const button of document.querySelectorAll(".nav-item")) {
    if (button.dataset.tab === name) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  for (const tab of document.querySelectorAll(".tab")) tab.hidden = tab.id !== `tab-${name}`;
  showSidePanel();
  if (name === "builds") {
    guard(loadBuilds);
    if (!versions.length) loadVersions().then(showBuilds).catch(() => {});
  }
  if (name === "mods") guard(loadBuilds).then(refreshMods);
  if (name === "accounts") drawAccounts();
  if (name === "profile") {
    openProfileTab();
    guard(loadStats);
  }
  if (name === "rooms") openRoomsTab();
  if (name === "friends") openFriendsTab();
  if (name === "ai") scrollDown($("ai-messages"));
  if (name === "settings") fillSettingsForm();
}

/** The panel on the right belongs to the open tab. */
function showSidePanel() {
  for (const side of document.querySelectorAll(".side")) side.hidden = side.dataset.for !== currentTab;
  if (currentTab === "mods") $("mods-side").hidden = !currentBuild();
  if (currentTab === "friends") $("friends-side").hidden = !me;
}

function scrollDown(box) {
  box.scrollTop = box.scrollHeight;
}

for (const button of document.querySelectorAll(".nav-item")) {
  button.addEventListener("click", () => openTab(button.dataset.tab));
}
for (const button of document.querySelectorAll("[data-link]")) {
  button.addEventListener("click", () => guard(() => invoke("open_link", { url: button.dataset.link })));
}
for (const button of document.querySelectorAll("[data-close]")) {
  button.addEventListener("click", () => button.closest("dialog").close());
}
$("header-account").addEventListener("click", () => openTab("accounts"));
$("win-min").addEventListener("click", () => appWindow.minimize());
$("win-max").addEventListener("click", () => appWindow.toggleMaximize());
async function quit() {
  // Tell friends that we are offline, but never wait longer than a second.
  await Promise.race([setPresence("offline"), new Promise((done) => setTimeout(done, 1000))]);
  appWindow.close();
}
/** An open room would stop with the launcher, so the player is asked first. */
function askToClose() {
  if (!room) quit();
  else if (!$("close-dialog").open) $("close-dialog").showModal();
}
$("win-close").addEventListener("click", askToClose);
$("close-hide").addEventListener("click", () => {
  $("close-dialog").close();
  guard(() => invoke("hide_to_tray"));
});
$("close-quit").addEventListener("click", () => guard(async () => {
  $("close-dialog").close();
  await leaveRoom();
  await quit();
}));

const openFolder = (kind, buildId = settings.buildId) => guard(() => invoke("open_folder", { kind, buildId }));

/** Quiet stars that stand still and bright ones that fall. */
function drawSky() {
  const on = store.read("stars", false);
  $("stars-switch").setAttribute("aria-checked", String(on));
  const star = (size, left, top, opacity) => {
    const node = el("i");
    Object.assign(node.style, { width: `${size}px`, height: `${size}px`, left: `${left}%`, top: `${top}%`, opacity });
    return node;
  };
  const still = Array.from({ length: 60 }, (_, i) => star(i % 9 ? 2 : 3, (i * 37.3) % 100, (i * 23.7) % 100, 0.12 + (i % 5) * 0.07));
  const falling = Array.from({ length: 46 }, (_, i) => {
    const seconds = 26 + Math.random() * 30;
    const node = star(i % 12 ? 2 + Math.round(Math.random()) : 4, Math.random() * 100, Math.random() * 100 - 100, 0.2 + Math.random() * 0.5);
    node.className = "falling";
    node.style.animationDuration = `${seconds}s`;
    node.style.animationDelay = `${-Math.random() * seconds}s`;
    return node;
  });
  $("sky").replaceChildren(...(on ? [...still, ...falling] : []));
}
$("stars-switch").addEventListener("click", () => {
  store.write("stars", !store.read("stars", false));
  drawSky();
});

const ACCENT = "#8a77f8";

function showAccent() {
  document.documentElement.style.setProperty("--acc", ACCENT);
  CharacterView.accent = ACCENT;
}

/** Asks before something is removed. */
let confirmAction = null;
function askConfirm(title, text, button, action, look = "danger") {
  $("confirm-yes").className = `btn ${look}`;
  $("confirm-title").textContent = title;
  $("confirm-text").textContent = text;
  $("confirm-yes").textContent = button;
  confirmAction = action;
  $("confirm-dialog").showModal();
}
$("confirm-yes").addEventListener("click", async () => {
  $("confirm-yes").disabled = true;
  await guard(confirmAction);
  $("confirm-yes").disabled = false;
  $("confirm-dialog").close();
});

/** A small "⋯" button with a menu. items: [icon, text, action, isDanger] */
function menuButton(items) {
  const button = el("button", { class: "menu-button", "aria-label": "Меню", "aria-expanded": "false" }, "⋯");
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    const wasOpen = button.getAttribute("aria-expanded") === "true";
    closeMenus();
    if (wasOpen) return;
    button.setAttribute("aria-expanded", "true");
    button.after(
      el("div", { class: "menu" }, ...items.map(([name, text, action, danger]) => el("button", { class: danger ? "danger" : "", onclick: action }, icon(name), text))),
    );
  });
  return button;
}

function closeMenus() {
  for (const menu of document.querySelectorAll(".menu")) menu.remove();
  for (const button of document.querySelectorAll(".menu-button")) button.setAttribute("aria-expanded", "false");
}
document.addEventListener("click", closeMenus);
document.addEventListener("keydown", (event) => event.key === "Escape" && closeMenus());

/** The list of builds under "Установка в:". */
$("mods-target").addEventListener("click", (event) => {
  event.stopPropagation();
  const button = $("mods-target");
  const wasOpen = button.getAttribute("aria-expanded") === "true";
  closeMenus();
  if (wasOpen) return;
  button.setAttribute("aria-expanded", "true");
  button.after(
    el(
      "div",
      { class: "menu" },
      ...builds.map((build) => el("button", { type: "button", onclick: () => selectBuild(build.id) }, icon("cube"), `${describeVersion(build)} — ${build.name}`)),
    ),
  );
});

// ---------------------------------------------------------------------------
// Settings data
// ---------------------------------------------------------------------------

let settings = null;
let saving = Promise.resolve();

/** Saves changed settings. Several saves run one after another. */
function saveSettings(changes) {
  Object.assign(settings, changes);
  const snapshot = { ...settings };
  saving = saving.catch(() => {}).then(() => invoke("save_settings", { settings: snapshot }));
  return saving;
}

const saveSoon = debounce(() => guard(() => saveSettings({})), 400);

// ---------------------------------------------------------------------------
// Accounts and skins
// ---------------------------------------------------------------------------

const MAX_SKINS = 15;
let renaming = false;
let steve = ""; // the standard skin, loaded when the launcher starts

/** Skins uploaded before the cleaning step are cleaned once, so that old ones work too. */
async function cleanStoredSkins() {
  if (store.read("skinsCleaned", false)) return;
  const clean = async (source) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    return CharacterView.cleanSkin(image) || source;
  };
  const replaced = new Map();
  for (const skin of store.read("skins", [])) replaced.set(skin, await clean(skin).catch(() => skin));
  store.write("skins", [...new Set(replaced.values())]);
  for (const account of settings.accounts) if (replaced.has(skinOf(account))) store.write(`skin-${account}`, replaced.get(skinOf(account)));
  store.write("skinsCleaned", true);
}

/** The skin of an account; "" means Steve. */
const skinOf = (name) => store.read(`skin-${name}`, "");

function showCharacter() {
  CharacterView.skin = skinOf(settings.username) || steve;
}

function drawAccounts() {
  const name = settings.username;
  ownAvatar($("profile-avatar"), name);
  showCharacter();
  drawSkins();

  $("account-name").textContent = name;
  $("account-title").textContent = name;
  drawMyNick();
  $("account-remove").disabled = settings.accounts.length < 2;
  $("account-list").replaceChildren(
    ...settings.accounts.map((account) =>
      el(
        "button",
        { class: "account", "aria-pressed": String(account === name), onclick: () => chooseAccount(account) },
        ownAvatar(el("span", { class: "avatar" }), account),
        el("span", {}, el("strong", {}, account)),
      ),
    ),
  );
}

/** Draws the front of a skin: head, body, arms and legs with the outer layer. */
function drawSkinFront(canvas, source) {
  canvas.width = 16;
  canvas.height = 32;
  if (!source) return;
  const image = new Image();
  image.onload = () => {
    const paint = canvas.getContext("2d");
    const old = image.height < 64;
    const part = (x, y, w, h, left, top) => paint.drawImage(image, x, y, w, h, left, top, w, h);
    part(8, 8, 8, 8, 4, 0);
    part(20, 20, 8, 12, 4, 8);
    part(44, 20, 4, 12, 0, 8);
    part(4, 20, 4, 12, 4, 20);
    part(old ? 44 : 36, old ? 20 : 52, 4, 12, 12, 8);
    part(old ? 4 : 20, old ? 20 : 52, 4, 12, 8, 20);
    part(40, 8, 8, 8, 4, 0);
    if (old) return;
    part(20, 36, 8, 12, 4, 8);
    part(44, 36, 4, 12, 0, 8);
    part(52, 52, 4, 12, 12, 8);
    part(4, 36, 4, 12, 4, 20);
    part(4, 52, 4, 12, 8, 20);
  };
  image.src = source;
}

function drawSkins() {
  const skins = store.read("skins", []);
  const worn = skinOf(settings.username);
  $("skin-count").textContent = `${skins.length} / ${MAX_SKINS}`;
  const wear = (skin) => {
    store.write(`skin-${settings.username}`, skin);
    drawAccounts();
  };
  const tile = (skin, name) => {
    const canvas = el("canvas");
    drawSkinFront(canvas, skin || steve);
    return el("button", { class: "skin", "aria-pressed": String(skin === worn), onclick: () => wear(skin) }, canvas, name);
  };
  const remove = (skin) => {
    store.write("skins", store.read("skins", []).filter((item) => item !== skin));
    for (const account of settings.accounts) if (skinOf(account) === skin) store.write(`skin-${account}`, "");
    drawAccounts();
  };
  $("skin-list").replaceChildren(
    el("button", { class: "skin add", disabled: skins.length >= MAX_SKINS, onclick: () => $("skin-file").click() }, icon("plus"), "Загрузить свой скин"),
    tile("", "Стив"),
    ...skins.map((skin, index) =>
      el("div", { class: "skin-box" }, tile(skin, `Скин ${index + 1}`), el("button", { class: "icon-button", "aria-label": `Удалить скин ${index + 1}`, onclick: () => remove(skin) }, icon("close"))),
    ),
  );
}

function chooseAccount(name) {
  settings.username = name;
  saveSoon();
  drawAccounts();
}

function openAccountDialog(rename) {
  renaming = rename;
  $("account-dialog-title").textContent = rename ? "Изменить ник" : "Новый аккаунт";
  $("account-save").textContent = rename ? "Сохранить" : "Добавить";
  $("account-hint").textContent = rename
    ? "Игра считает новый ник другим игроком: вещи в старых мирах и на серверах останутся у старого ника."
    : "Ник для игры без пароля. На серверы с проверкой Microsoft с ним не пустят.";
  $("account-input").value = rename ? settings.username : "";
  $("account-error").hidden = true;
  $("account-dialog").showModal();
}
$("account-add").addEventListener("click", () => openAccountDialog(false));
$("account-rename").addEventListener("click", () => openAccountDialog(true));
$("account-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const name = $("account-input").value.trim();
  const old = settings.username;
  const others = renaming ? settings.accounts.filter((account) => account !== old) : settings.accounts;
  const taken = others.some((account) => account.toLowerCase() === name.toLowerCase());
  if (!NAME_RULE.test(name) || taken) {
    $("account-error").textContent = taken ? "Такой аккаунт уже есть." : NAME_HELP;
    $("account-error").hidden = false;
    return;
  }
  if (renaming) {
    store.write(`skin-${name}`, skinOf(old));
    settings.accounts = settings.accounts.map((account) => (account === old ? name : account));
  } else {
    settings.accounts = [...settings.accounts, name];
  }
  chooseAccount(name);
  $("account-dialog").close();
});
$("account-remove").addEventListener("click", () => {
  const name = settings.username;
  askConfirm(`Выйти из аккаунта ${name}?`, "Ник пропадёт из списка. Миры и сборки останутся.", "Выйти", () => {
    settings.accounts = settings.accounts.filter((account) => account !== name);
    store.write(`skin-${name}`, "");
    chooseAccount(settings.accounts[0]);
  });
});
$("account-profile").addEventListener("click", () => openTab("profile"));
$("open-skins").addEventListener("click", () => {
  drawSkins();
  $("skins-dialog").showModal();
});
$("copy-uuid").addEventListener("click", () => guard(async () => copyText(await invoke("get_offline_uuid", { username: settings.username }), "UUID скопирован.")));
$("spin").addEventListener("click", () => {
  CharacterView.cam.spin = !CharacterView.cam.spin;
  $("spin").querySelector("use").setAttribute("href", CharacterView.cam.spin ? "#i-pause" : "#i-play");
});
$("skin-file").addEventListener("change", () =>
  guard(async () => {
    const file = $("skin-file").files[0];
    $("skin-file").value = "";
    if (!file) return;
    if (file.size > 2_000_000) throw new Error("Файл слишком большой для скина.");
    const skin = await CharacterView.readSkin(file);
    const skins = store.read("skins", []);
    if (!skins.includes(skin)) store.write("skins", [...skins, skin]);
    store.write(`skin-${settings.username}`, skin);
    drawAccounts();
    toast("Скин загружен.");
  }),
);
// The character looks at the mouse on the home page and can be turned by hand elsewhere.
document.addEventListener("mousemove", (event) => {
  const limit = (value, border) => Math.max(-border, Math.min(border, value));
  CharacterView.look = { y: limit((event.clientX / innerWidth - 0.44) * 90, 45), x: limit((event.clientY / innerHeight - 0.32) * 44, 22) };
});
for (const canvas of document.querySelectorAll("canvas.figure")) {
  canvas.addEventListener("pointerdown", (event) => canvas.setPointerCapture(event.pointerId));
  canvas.addEventListener("pointermove", (event) => {
    if (!canvas.hasPointerCapture(event.pointerId)) return;
    CharacterView.cam.yaw += event.movementX * 0.6;
    CharacterView.cam.pitch = Math.max(-25, Math.min(40, CharacterView.cam.pitch + event.movementY * 0.4));
  });
}
Object.assign(CharacterView.cam, { yaw: 24, pitch: 6, zoom: 0.62, spin: false });
$("spin").querySelector("use").setAttribute("href", "#i-play");

// ---------------------------------------------------------------------------
// Builds
// ---------------------------------------------------------------------------

let builds = []; // the newest build first
let versions = []; // Minecraft releases from 1.16.5 to the newest one
let editedBuild = null; // the build that is being renamed, or null for a new one
let wantedLoader = "fabric"; // what the player clicked
let newLoader = "fabric"; // what the chosen version allows

const currentBuild = () => builds.find((build) => build.id === settings.buildId);
const LOADER_NAMES = { fabric: "Fabric", forge: "Forge", neoforge: "NeoForge", vanilla: "Vanilla" };
const usesMods = (build) => build.loader !== "vanilla";
const describeVersion = (build) => `${LOADER_NAMES[build.loader]} ${build.version}`;

function describeContent(build) {
  const count = build.contentCount;
  const words = usesMods(build) ? ["мод", "мода", "модов"] : ["ресурспак", "ресурспака", "ресурспаков"];
  return count ? `${count} ${plural(count, ...words)}` : usesMods(build) ? "Без модов" : "Без ресурспаков";
}

async function loadBuilds() {
  builds = await invoke("list_builds");
  if (!currentBuild()) {
    settings.buildId = builds[0]?.id ?? "";
    saveSoon();
  }
  showBuilds();
}

/** Shows the builds on the home page, in the Builds tab and next to the mods. */
function showBuilds() {
  const build = currentBuild();
  $("hero-title").textContent = build ? build.name : "Создайте первую сборку";
  $("hero-loader").textContent = build ? `${describeVersion(build)}, ${describeContent(build).toLowerCase()}` : "Выберите версию Minecraft, потом добавьте моды.";
  $("play-add-mods").hidden = !build;
  $("open-game-folder").hidden = !build;
  $("launch-label").textContent = launchLabel();
  $("launch-version").textContent = build ? describeVersion(build) : "";

  for (const select of document.querySelectorAll(".build-select")) {
    select.replaceChildren(...builds.map((item) => el("option", { value: item.id }, item.name)));
    select.value = settings.buildId;
  }
  const wanted = $("build-search").value.trim().toLowerCase();
  const fits = (text) => text.toLowerCase().includes(wanted);
  const mine = builds.filter((item) => !isVersionBuild(item));
  $("build-count").textContent = mine.length ? String(mine.length) : "";
  // The last played builds come first.
  const shown = mine.filter((item) => fits(`${item.name} ${describeVersion(item)}`)).sort((a, b) => played(b.id).last - played(a.id).last);
  $("build-list").replaceChildren(...shown.map(buildCard));
  if (!mine.length) $("build-list").append(el("div", { class: "empty" }, "Своих сборок пока нет. Нажмите «создать сборку»."));

  const ready = builds.filter(isVersionBuild);
  const offered = popularVersions().filter((version) => !ready.some((item) => item.version === version.id));
  $("version-cards").replaceChildren(
    ...ready.filter((item) => fits(`${item.name} ${describeVersion(item)}`)).map(buildCard),
    ...offered.filter((version) => fits(`Minecraft ${version.id}`)).slice(0, Math.max(0, 4 - ready.length)).map(versionCard),
  );
}

/** A plain version taken from "Minecraft версии", not a build of the player's own. */
const isVersionBuild = (build) => /^Minecraft \d/.test(build.name);

function popularVersions() {
  const wanted = [versions[0]?.id, "1.21.11", "1.21.4", "1.16.5"];
  return [...new Set(wanted)].map((id) => versions.find((version) => version.id === id)).filter(Boolean);
}

function versionCard({ id, loaders }) {
  const loader = loaders.includes("fabric") ? "fabric" : "vanilla";
  const create = () => guard(async () => {
    const build = await invoke("create_build", { name: `Minecraft ${id}`, version: id, loader });
    await loadBuilds();
    selectBuild(build.id);
    openTab("play");
  });
  return el(
    "article",
    { class: "build" },
    el(
      "div",
      { class: "build-head" },
      el("span", { class: "cube" }, icon("cube")),
      el("div", { class: "build-title" }, el("strong", {}, `Minecraft ${id}`), el("span", { class: "tag" }, describeVersion({ loader, version: id }))),
    ),
    el("p", { class: "hint" }, "Ещё не создана"),
    el("button", { class: "card-open", "aria-label": `Выбрать Minecraft ${id}`, onclick: create }),
  );
}

function ago(time) {
  if (!time) return "ещё не играли";
  const minutes = Math.max(1, Math.floor((Date.now() / 1000 - time) / 60));
  if (minutes < 60) return `Играли: ${minutes} мин назад`;
  if (minutes < 1440) return `Играли: ${Math.floor(minutes / 60)} ч назад`;
  return `Играли: ${Math.floor(minutes / 1440)} дн назад`;
}

function buildCard(build) {
  const openWorkshop = () => {
    selectBuild(build.id);
    openTab("mods");
  };
  const choose = () => {
    selectBuild(build.id);
    openTab("play");
  };
  return el(
    "article",
    { class: build.id === settings.buildId ? "build selected" : "build" },
    el(
      "div",
      { class: "build-head" },
      el("span", { class: "cube" }, icon("cube")),
      el("div", { class: "build-title" }, el("strong", {}, build.name), el("span", { class: "tag" }, describeVersion(build))),
      menuButton([
        ["settings", "Управление", () => guard(() => openManager(build))],
        ["folder", "Открыть папку", () => openFolder("game", build.id)],
        ["mods", usesMods(build) ? "Моды" : "Ресурспаки", openWorkshop],
        ["edit", "Переименовать", () => openBuildDialog(build)],
        ["trash", "Удалить", () => deleteBuild(build), true],
      ]),
    ),
    el(
      "div",
      { class: "build-stats" },
      el("span", {}, icon("clock"), `Время в игре: ${hours(played(build.id).seconds)}`),
      el("span", {}, icon("history"), ago(played(build.id).last)),
      el("span", {}, icon(usesMods(build) ? "mods" : "image"), describeContent(build)),
    ),
    el("button", { class: "card-open", "aria-label": `Выбрать ${build.name}`, onclick: choose }),
  );
}

function deleteBuild(build) {
  askConfirm(`Удалить сборку ${build.name}?`, "Её миры, моды и настройки отправятся в корзину Windows.", "Удалить", async () => {
    await invoke("delete_build", { buildId: build.id });
    toast(`${build.name}: в корзине.`);
    await loadBuilds();
  });
}

function selectBuild(id) {
  settings.buildId = id;
  showInstalled = false;
  modCategory = "";
  saveSoon();
  showBuilds();
  if (currentTab === "mods") refreshMods();
}
for (const select of document.querySelectorAll(".build-select")) {
  select.addEventListener("change", () => selectBuild(select.value));
}

// ----- Quick choice of a version next to the Play button -----

let quickLoader = "fabric";
let menuPane = "builds";

/** The list of my builds in the menu next to the Play button. */
function drawMenuBuilds() {
  for (const button of document.querySelectorAll("[data-menu]")) button.setAttribute("aria-pressed", String(button.dataset.menu === menuPane));
  $("menu-builds").hidden = menuPane !== "builds";
  $("menu-versions").hidden = menuPane !== "versions";
  const wanted = $("menu-search").value.trim().toLowerCase();
  const found = builds
    .filter((build) => `${build.name} ${describeVersion(build)}`.toLowerCase().includes(wanted))
    .sort((a, b) => played(b.id).last - played(a.id).last);
  $("menu-list").replaceChildren(
    ...found.map((build) => {
      const chosen = build.id === settings.buildId;
      return el(
        "button",
        {
          type: "button",
          class: "menu-build",
          "aria-pressed": String(chosen),
          onclick: () => {
            selectBuild(build.id);
            closeVersionMenu();
          },
        },
        el("span", { class: `menu-icon ${build.loader}` }, icon("cube")),
        el(
          "span",
          { class: "menu-text" },
          el("strong", {}, build.name),
          el("small", {}, `${describeContent(build)} · ${ago(played(build.id).last)}`),
        ),
        el("em", { class: `loader-tag ${build.loader}` }, el("b", {}, LOADER_NAMES[build.loader]), build.version),
        el("i", {}, chosen ? "✓" : ""),
      );
    }),
  );
  if (!found.length) $("menu-list").append(el("div", { class: "empty" }, builds.length ? "Такой сборки нет." : "Сборок пока нет."));
}

function drawVersionMenu() {
  for (const button of document.querySelectorAll("[data-quick]")) button.setAttribute("aria-pressed", String(button.dataset.quick === quickLoader));
  const search = $("version-search").value.trim();
  const build = currentBuild();
  const found = versions.filter((version) => version.loaders.includes(quickLoader) && version.id.includes(search));
  $("version-list").replaceChildren(
    ...found.map(({ id }) => el("button", { "aria-pressed": String(build?.version === id && build.loader === quickLoader), onclick: () => chooseVersion(id) }, id)),
  );
  if (!found.length) $("version-list").append(el("div", { class: "empty" }, versions.length ? "Такой версии нет." : "Загружаю версии..."));
}

function closeVersionMenu() {
  $("version-menu").hidden = true;
  $("version-button").setAttribute("aria-expanded", "false");
}

/** Takes the build "Fabric 1.21.4" or makes it, so nobody has to fill in a form. */
async function chooseVersion(version) {
  const loader = quickLoader;
  closeVersionMenu();
  await guard(async () => {
    const name = describeVersion({ loader, version });
    const old = builds.find((build) => build.name === name && build.version === version && build.loader === loader);
    const build = old ?? (await invoke("create_build", { name, version, loader }));
    selectBuild(build.id);
    await loadBuilds();
  });
}

$("version-button").addEventListener("click", async (event) => {
  event.stopPropagation();
  if (!$("version-menu").hidden) {
    closeVersionMenu();
    return;
  }
  quickLoader = currentBuild()?.loader ?? "fabric";
  $("version-search").value = "";
  $("menu-search").value = "";
  menuPane = builds.length ? "builds" : "versions";
  drawMenuBuilds();
  // The cards slide in one after another, but only when the menu opens.
  [...$("menu-list").children].forEach((row, index) => {
    row.style.setProperty("--i", Math.min(index, 8));
    row.classList.add("enter");
  });
  $("version-menu").hidden = false;
  $("version-button").setAttribute("aria-expanded", "true");
  drawVersionMenu();
  if (!versions.length) {
    await guard(loadVersions);
    drawVersionMenu();
  }
});
$("version-menu").addEventListener("click", (event) => event.stopPropagation());
$("version-search").addEventListener("input", drawVersionMenu);
$("menu-search").addEventListener("input", drawMenuBuilds);
$("menu-new").addEventListener("click", closeVersionMenu);
for (const button of document.querySelectorAll("[data-menu]")) {
  button.addEventListener("click", () => {
    menuPane = button.dataset.menu;
    drawMenuBuilds();
  });
}
for (const button of document.querySelectorAll("[data-quick]")) {
  button.addEventListener("click", () => {
    quickLoader = button.dataset.quick;
    drawVersionMenu();
  });
}
document.addEventListener("click", closeVersionMenu);
document.addEventListener("keydown", (event) => event.key === "Escape" && closeVersionMenu());

// ----- Create and rename -----

function showLoaderChoice() {
  const version = versions.find((item) => item.id === $("build-version").value);
  const possible = (loader) => version?.loaders.includes(loader) ?? true;
  newLoader = possible(wantedLoader) ? wantedLoader : "vanilla";
  for (const button of document.querySelectorAll(".loader-button")) {
    button.setAttribute("aria-pressed", String(button.dataset.loader === newLoader));
    button.disabled = !possible(button.dataset.loader);
  }
  $("loader-note").textContent = {
    fabric: "Лёгкий загрузчик, для него много модов на FPS.",
    forge: "Для классических модов. Первый запуск дольше: Forge настраивает игру.",
    neoforge: "Продолжение Forge для новых версий. Первый запуск дольше: он настраивает игру.",
    vanilla: "Vanilla не загружает моды, только ресурспаки.",
  }[newLoader];
}

async function loadVersions() {
  versions = await invoke("get_versions");
  $("build-version").replaceChildren(
    ...versions.map((version, index) => el("option", { value: version.id }, index === 0 ? `${version.id} (новейшая)` : version.id)),
  );
}

function showBuildError(message) {
  $("build-error").textContent = message;
  $("build-error").hidden = !message;
}

async function openBuildDialog(build = null) {
  editedBuild = build;
  $("build-dialog-title").textContent = build ? "Переименовать сборку" : "Новая сборка";
  $("build-save").textContent = build ? "Сохранить" : "Создать";
  $("build-name").value = build?.name ?? "";
  $("build-game").hidden = Boolean(build);
  $("build-save").disabled = false;
  showBuildError("");
  if (!$("build-dialog").open) $("build-dialog").showModal();
  $("build-name").focus();
  if (build) return;

  wantedLoader = "fabric";
  if (!versions.length) {
    $("build-save").disabled = true;
    $("build-version").replaceChildren(el("option", {}, "Загружаю версии..."));
    try {
      await loadVersions();
    } catch (error) {
      $("build-version").replaceChildren();
      if (!editedBuild) showBuildError(errorText(error));
      return;
    }
  }
  $("build-save").disabled = false;
  $("build-version").value = versions[0].id;
  showLoaderChoice();
}

for (const button of document.querySelectorAll(".new-build")) {
  button.addEventListener("click", () => openBuildDialog());
}
for (const button of document.querySelectorAll(".loader-button")) {
  button.addEventListener("click", () => {
    wantedLoader = button.dataset.loader;
    showLoaderChoice();
  });
}
$("build-version").addEventListener("change", showLoaderChoice);
$("build-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = $("build-name").value.trim();
  $("build-save").disabled = true;
  try {
    if (editedBuild) {
      await invoke("rename_build", { buildId: editedBuild.id, name });
      await loadBuilds();
    } else {
      const build = await invoke("create_build", { name, version: $("build-version").value, loader: newLoader });
      selectBuild(build.id);
      await loadBuilds();
      toast(`Сборка ${build.name} готова. Теперь добавьте ${usesMods(build) ? "моды" : "ресурспаки"}.`);
      openTab("mods");
    }
    $("build-dialog").close();
  } catch (error) {
    showBuildError(errorText(error));
  } finally {
    $("build-save").disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Home: starting the game
// ---------------------------------------------------------------------------

let launchState = "idle";
let playingVersion = ""; // Minecraft version of the running build
let playedBuild = ""; // the build that was started last

$("play-add-mods").addEventListener("click", () => openTab("mods"));
$("open-versions").addEventListener("click", () => openFolder("root"));
$("open-game-folder").addEventListener("click", () => openFolder("game"));

const LAUNCH_LABELS = { downloading: "Загрузка...", launching: "Запускаю...", playing: "В игре" };
const launchLabel = () => LAUNCH_LABELS[launchState] ?? (currentBuild() ? `Запустить ${currentBuild().name}` : "Создать сборку");

function showProgress(percent, file = "", size = "") {
  const active = percent !== null;
  $("progress").hidden = !active;
  $("progress-fill").style.width = `${active ? percent : 0}%`;
  $("progress").setAttribute("aria-valuenow", String(Math.round(percent ?? 0)));
  $("launch-percent").textContent = active ? `${Math.floor(percent)}%` : "";
  $("launch-file").textContent = file;
  $("launch-size").textContent = size;
}

function showLaunchStatus(status) {
  launchState = status.state;
  if (status.buildId) playedBuild = status.buildId;
  playingVersion = status.version;
  $("launch").disabled = launchState !== "idle";
  $("version-button").disabled = launchState !== "idle";
  $("launch-info").hidden = launchState === "idle";
  $("launch-message").textContent = status.message;
  CharacterView.fps = launchState === "playing" ? 30 : 60; // leave the graphics card to the game
  if (launchState !== "downloading") showProgress(null);
  pauseWallpaper(launchState === "playing");
  showBuilds();
  roomLaunchChanged();
  updatePresence();
}

function showDownload(step) {
  if (launchState !== "downloading") return;
  if (!step.totalBytes) {
    $("launch-message").textContent = step.file; // Forge is being set up
    showProgress(step.percent);
    return;
  }
  $("launch-message").textContent = `Скачиваю Minecraft ${playingVersion}`;
  showProgress(step.percent, step.file, `${formatSize(step.downloadedBytes)} из ${formatSize(step.totalBytes)}`);
}

async function launch() {
  const build = currentBuild();
  if (!build) {
    openBuildDialog();
    return;
  }
  $("launch").disabled = true;
  try {
    await saveSettings({});
    await invoke("launch_game", { buildId: build.id, joinPort: roomPort(build.id) });
  } catch (error) {
    toast(errorText(error), true);
    showLaunchStatus(await invoke("get_launch_status"));
  }
}
$("launch").addEventListener("click", launch);

let crashLog = "";

function gameExited(result) {
  const buildId = settings.buildId;
  guard(loadStats);
  if (!result.crashed) {
    toast(result.message);
    return;
  }
  crashLog = result.logTail;
  $("crash-message").textContent = result.message;
  $("crash-log").textContent = crashLog || "Игра не записала лог.";
  if (!$("crash").open) $("crash").showModal();
  scrollDown($("crash-log"));
  analyzeCrash(playedBuild || buildId, crashLog);
}
$("crash-ask").addEventListener("click", () => {
  $("crash").close();
  openTab("ai");
  askAboutLog(crashLog);
});

// ---------------------------------------------------------------------------
// Mods (Modrinth)
// ---------------------------------------------------------------------------

const MOD_CATEGORIES = [
  ["optimization", "Оптимизация"], ["utility", "Полезное"], ["decoration", "Декор"], ["equipment", "Снаряжение"],
  ["food", "Еда"], ["mobs", "Мобы"], ["worldgen", "Мир"], ["adventure", "Приключения"],
  ["technology", "Технологии"], ["magic", "Магия"], ["storage", "Хранение"], ["transportation", "Транспорт"],
  ["social", "Общение"], ["library", "Библиотеки"],
];
const PACK_CATEGORIES = [
  ["vanilla-like", "Как ваниль"], ["realistic", "Реализм"], ["simplistic", "Простые"], ["themed", "Тематические"],
  ["combat", "PvP"], ["decoration", "Декор"], ["tweaks", "Мелочи"], ["utility", "Полезное"],
];

let modSearchNumber = 0; // answers of older searches are ignored
let modPage = 0;
let modCategory = "";
let showInstalled = false;
const busyMods = new Set();

const compact = new Intl.NumberFormat("ru", { notation: "compact", maximumFractionDigits: 1 });
const modKey = (id, buildId = settings.buildId) => `${id}@${buildId}`;

function refreshMods() {
  const build = currentBuild();
  $("mods-need-build").hidden = Boolean(build);
  $("workshop").hidden = !build;
  showSidePanel();
  if (!build) return undefined;
  const mods = usesMods(build);
  $("mods-title").textContent = mods ? "Моды" : "Ресурспаки";
  $("open-mods-folder").querySelector("span").textContent = mods ? "Папка модов" : "Папка ресурспаков";
  $("mods-target").querySelector("span").textContent = `${describeVersion(build)} — ${build.name}`;
  $("mods-note").textContent = mods ? "" : "Это сборка Vanilla: сюда ставятся только ресурспаки. Для модов выберите сборку с Fabric, Forge или NeoForge.";
  $("show-installed").setAttribute("aria-pressed", String(showInstalled));
  $("categories").replaceChildren(
    ...(mods ? MOD_CATEGORIES : PACK_CATEGORIES).map(([id, name]) =>
      el("button", { "aria-pressed": String(id === modCategory && !showInstalled), onclick: () => chooseCategory(id) }, name),
    ),
  );
  return showInstalled ? loadInstalled() : searchMods(0);
}

function chooseCategory(id) {
  modCategory = id === modCategory && !showInstalled ? "" : id;
  showInstalled = false;
  refreshMods();
}

function showInstalledCount(count) {
  $("installed-count").textContent = count ? `· ${count}` : "";
}

async function searchMods(page) {
  const number = ++modSearchNumber;
  const list = $("mod-list");
  if (page === 0) list.replaceChildren(...Array.from({ length: 6 }, () => el("div", { class: "skeleton" })));
  $("load-more").hidden = page === 0;
  $("load-more").disabled = true;
  const { buildId } = settings;
  try {
    const [result, installed] = await Promise.all([
      invoke("search_mods", { query: $("mod-search").value, sort: $("mod-sort").value, category: modCategory, buildId, page }),
      invoke("list_installed_mods", { buildId }),
    ]);
    if (number !== modSearchNumber) return;
    modPage = page;
    showInstalledCount(installed.length);
    const cards = result.mods.map(modCard);
    if (page === 0) {
      list.replaceChildren(...cards);
      if (!cards.length) list.append(el("div", { class: "empty" }, "Ничего не нашлось. Попробуйте другое слово или категорию."));
      $("tab-mods").scrollTop = 0;
    } else {
      list.append(...cards);
    }
    $("load-more").hidden = !result.hasMore;
  } catch (error) {
    if (number !== modSearchNumber) return;
    if (page > 0) {
      toast(errorText(error), true);
    } else {
      list.replaceChildren(el("div", { class: "empty" }, errorText(error), el("button", { class: "btn", onclick: () => searchMods(0) }, "Попробовать ещё раз")));
    }
  } finally {
    if (number === modSearchNumber) $("load-more").disabled = false;
  }
}

function modCard(mod) {
  const picture = el("span", { class: "avatar mod-icon" });
  setPicture(picture, mod.iconUrl, mod.title);
  const action = el("div", { class: "mod-action" });
  showModAction(action, mod);
  return el(
    "article",
    { class: "mod" },
    picture,
    el(
      "div",
      { class: "mod-body" },
      el("button", { title: `Открыть на modrinth.com. Автор: ${mod.author}`, onclick: () => guard(() => invoke("open_link", { url: mod.pageUrl })) }, mod.title),
      el("p", {}, mod.description),
    ),
    el(
      "div",
      { class: "mod-side" },
      el(
        "div",
        { class: "mod-numbers" },
        el("span", { title: "Скачиваний" }, icon("download"), compact.format(mod.downloads)),
        el("span", { title: "Лайков" }, icon("heart"), compact.format(mod.follows)),
      ),
      action,
    ),
  );
}

function showModAction(box, mod) {
  const busy = busyMods.has(modKey(mod.projectId));
  if (mod.installed) {
    box.replaceChildren(
      el("button", { class: "btn", disabled: true }, "✓ Установлено"),
      el("button", { class: "btn danger", disabled: busy, onclick: () => changeMod(box, mod, false) }, "Удалить"),
    );
  } else {
    box.replaceChildren(el("button", { class: "btn install", disabled: busy, onclick: () => changeMod(box, mod, true) }, busy ? "Ставлю..." : "Установить"));
  }
}

/** Installs or removes a mod and updates its buttons. */
async function changeMod(box, mod, install) {
  const build = currentBuild();
  const key = modKey(mod.projectId, build.id);
  busyMods.add(key);
  showModAction(box, mod);
  try {
    if (install) {
      const result = await invoke("install_mod", { projectId: mod.projectId, buildId: build.id });
      const extra = result.installed.length - 1;
      toast(`${mod.title}: установлено в ${build.name}${extra > 0 ? ` вместе с нужными модами (${extra})` : ""}.`);
      if (result.missing.length) toast(`Ещё нужны, но не вышли для ${build.version}: ${result.missing.join(", ")}.`, true);
    } else {
      await invoke("remove_mod", { projectId: mod.projectId, buildId: build.id });
      toast(`${mod.title}: удалено.`);
    }
    mod.installed = install;
    const installed = await invoke("list_installed_mods", { buildId: build.id });
    if (settings.buildId === build.id) showInstalledCount(installed.length);
  } catch (error) {
    toast(errorText(error), true);
  } finally {
    busyMods.delete(key);
    showModAction(box, mod);
  }
}

async function loadInstalled() {
  const number = ++modSearchNumber;
  $("load-more").hidden = true;
  const build = currentBuild();
  await guard(async () => {
    const installed = await invoke("list_installed_mods", { buildId: build.id });
    if (number !== modSearchNumber) return;
    showInstalledCount(installed.length);
    const rows = installed.map((mod) => {
      const remove = el("button", { class: "btn danger" }, "Удалить");
      remove.addEventListener("click", async () => {
        remove.disabled = true;
        await guard(async () => {
          await invoke("remove_mod", { projectId: mod.projectId, buildId: build.id });
          toast(`${mod.title}: удалено.`);
        });
        if (showInstalled) loadInstalled();
      });
      return el("article", { class: "mod" }, el("div", { class: "mod-body" }, el("strong", {}, mod.title), el("p", {}, `${mod.versionNumber}, ${mod.fileName}`)), remove);
    });
    $("mod-list").replaceChildren(...rows);
    if (!rows.length) $("mod-list").append(el("div", { class: "empty" }, `В сборке ${build.name} пока ничего не установлено.`));
  });
}

function searchAgain() {
  showInstalled = false;
  refreshMods();
}
$("mod-search").addEventListener("input", debounce(searchAgain, 350));
$("mod-sort").addEventListener("change", searchAgain);
$("load-more").addEventListener("click", () => searchMods(modPage + 1));
$("show-installed").addEventListener("click", () => {
  showInstalled = !showInstalled;
  refreshMods();
});
$("open-mods-folder").addEventListener("click", () => openFolder(usesMods(currentBuild()) ? "mods" : "resourcepacks"));

// ---------------------------------------------------------------------------
// AI Assistant
// ---------------------------------------------------------------------------

const AI_CHATS_MAX = 60; // older chats are dropped
const AI_MEMORY = 40; // how many last messages the AI gets
let aiChats = loadAiChats(); // {id, title, time, messages}, the newest first
let aiCurrent = aiChats[0] ?? newAiChat();
const aiWaiting = new Set(); // chats that wait for an answer

function newAiChat() {
  return { id: crypto.randomUUID(), title: "", time: Date.now(), messages: [] };
}

function loadAiChats() {
  const saved = store.read("ai-chats", null);
  if (Array.isArray(saved)) return saved;
  // Before the history there was one chat only.
  const messages = store.read("ai-chat", []);
  return messages.length ? [{ ...newAiChat(), title: aiTitle(messages[0]), messages }] : [];
}

function aiTitle(message) {
  const text = (message.shown ?? message.content).replace(/\s+/g, " ").trim();
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

/** Saves the chats. When the storage is full, the oldest chats go first. */
function saveAiChats() {
  aiChats = aiChats.slice(0, AI_CHATS_MAX);
  let kept = aiChats;
  while (kept.length) {
    try {
      localStorage.setItem("ai-chats", JSON.stringify(kept));
      localStorage.removeItem("ai-chat");
      return;
    } catch {
      kept = kept.slice(0, -1);
    }
  }
  store.write("ai-chats", []);
}

function openAiChat(chat) {
  aiCurrent = chat;
  drawAiChat();
}

function deleteAiChat(chat) {
  askConfirm("Удалить чат?", `«${chat.title}» пропадёт из истории. Сборки и моды останутся.`, "Удалить", () => {
    aiChats = aiChats.filter((item) => item !== chat);
    aiWaiting.delete(chat);
    saveAiChats();
    openAiChat(aiCurrent === chat ? (aiChats[0] ?? newAiChat()) : aiCurrent);
  });
}

function aiDay(time) {
  const start = new Date().setHours(0, 0, 0, 0);
  if (time >= start) return "Сегодня";
  if (time >= start - 86400000) return "Вчера";
  if (time >= start - 6 * 86400000) return "На этой неделе";
  return new Date(time).toLocaleDateString("ru-RU", { month: "long", year: "numeric" });
}

function drawAiHistory() {
  const nodes = [];
  let day = "";
  for (const chat of aiChats) {
    if (aiDay(chat.time) !== day) {
      day = aiDay(chat.time);
      nodes.push(el("p", { class: "ai-day" }, day));
    }
    nodes.push(
      el(
        "div",
        { class: "ai-chat" },
        el("button", { class: "ai-open", "aria-pressed": String(chat === aiCurrent), title: chat.title, onclick: () => openAiChat(chat) }, chat.title),
        el("button", { class: "icon-button", "aria-label": `Удалить чат ${chat.title}`, title: "Удалить", onclick: () => deleteAiChat(chat) }, icon("trash")),
      ),
    );
  }
  if (!nodes.length) nodes.push(el("p", { class: "hint" }, "Здесь появятся ваши чаты."));
  $("ai-chats").replaceChildren(...nodes);
}

const SUGGESTIONS = ["Собери сборку для выживания с друзьями", "Собери сборку с высоким FPS", "Игра вылетает, помоги разобраться", "Мод не запускается, что делать?"];

/** Bold, italic and `code` inside one line. */
function inlineMarkdown(text) {
  const nodes = [];
  const pattern = /`([^`]+)`|\*\*(.+?)\*\*|(?<![\w*])\*([^\s*](?:[^*]*[^\s*])?)\*(?![\w*])/g;
  let position = 0;
  for (const match of text.matchAll(pattern)) {
    nodes.push(text.slice(position, match.index));
    if (match[1] !== undefined) nodes.push(el("code", {}, match[1]));
    else if (match[2] !== undefined) nodes.push(el("strong", {}, ...inlineMarkdown(match[2])));
    else nodes.push(el("em", {}, match[3]));
    position = match.index + match[0].length;
  }
  nodes.push(text.slice(position));
  return nodes.filter((node) => node !== "");
}

/** Turns the AI's Markdown into elements: headings, lists, code blocks, paragraphs. */
function markdown(text) {
  const result = [];
  const lists = []; // open lists, from the outer to the inner one
  let paragraph = null;
  const lines = text.replace(/\r/g, "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      const block = el("pre", {}, el("code", {}, code.join("\n")));
      const openItem = /^\s/.test(line) ? lists.at(-1)?.node.lastChild : null;
      if (openItem) openItem.append(block);
      else {
        lists.length = 0;
        result.push(block);
      }
      paragraph = null;
      continue;
    }
    const item = line.match(/^(\s*)(?:[-*•]|(\d+)[.)])\s+(.*)$/);
    if (item) {
      const depth = item[1].length;
      const tag = item[2] ? "ol" : "ul";
      while (lists.length && lists.at(-1).depth > depth) lists.pop();
      let current = lists.at(-1);
      if (!current || current.depth < depth || current.tag !== tag) {
        const node = el(tag);
        if (item[2]) node.start = Number(item[2]);
        if (current && current.depth === depth) lists.pop();
        const parent = lists.at(-1)?.node.lastChild;
        if (parent) parent.append(node);
        else result.push(node);
        current = { depth, tag, node };
        lists.push(current);
      }
      current.node.append(el("li", {}, ...inlineMarkdown(item[3])));
      paragraph = null;
      continue;
    }
    if (!line.trim()) {
      paragraph = null;
      continue;
    }
    if (/^\s/.test(line) && lists.length) {
      lists.at(-1).node.lastChild.append(el("br"), ...inlineMarkdown(line.trim()));
      continue;
    }
    lists.length = 0;
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      result.push(el("h3", {}, ...inlineMarkdown(heading[1])));
      paragraph = null;
    } else if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
      paragraph = null;
    } else if (paragraph) {
      paragraph.append(el("br"), ...inlineMarkdown(line));
    } else {
      paragraph = el("p", {}, ...inlineMarkdown(line));
      result.push(paragraph);
    }
  }
  return result;
}

function drawAiChat() {
  drawAiHistory();
  const box = $("ai-messages");
  const aiBusy = aiWaiting.has(aiCurrent);
  const nodes = aiCurrent.messages.map((message) =>
    message.role === "assistant"
      ? el("div", { class: "message rich" }, ...markdown(message.content), message.action ? actionCard(message) : null)
      : el("div", { class: "message mine" }, message.shown ?? message.content),
  );
  if (aiBusy) nodes.push(el("div", { class: "message typing", role: "status", "aria-label": "ИИ печатает" }, el("i"), el("i"), el("i")));
  if (!nodes.length) {
    nodes.push(
      el(
        "div",
        { class: "empty" },
        el("p", {}, "Соберу сборку, разберу лог или помогу с ошибкой."),
        el("div", { class: "suggestions" }, ...SUGGESTIONS.map((text) => el("button", { class: "btn", onclick: () => askAi(text) }, text))),
      ),
    );
  }
  box.replaceChildren(...nodes);
  showAiLeft();
  $("ai-send").disabled = aiBusy;
  $("ai-log").disabled = aiBusy;
  $("ai-new").disabled = !aiCurrent.messages.length;
  scrollDown(box);
}

const AI_PER_DAY = 15;
const today = () => new Date().toLocaleDateString("ru");

function aiLeft() {
  const saved = store.read("ai-used", {});
  return AI_PER_DAY - (saved.day === today() ? saved.count : 0);
}

function showAiLeft() {
  $("ai-left").textContent = `Осталось ${Math.max(0, aiLeft())} из ${AI_PER_DAY} сегодня`;
}

function countAiAnswer() {
  store.write("ai-used", { day: today(), count: AI_PER_DAY - aiLeft() + 1 });
  showAiLeft();
}

/** `shown` is a shorter text for the chat window, used for long logs. */
async function askAi(content, shown) {
  const chat = aiCurrent;
  if (aiWaiting.has(chat) || !content.trim()) return false;
  // Questions that still wait for an answer count too.
  if (aiLeft() - aiWaiting.size <= 0) {
    showAiLeft();
    toast("На сегодня вопросы закончились. Завтра будет снова 15.", true);
    return false;
  }
  const question = { role: "user", content: content.trim(), shown };
  chat.messages.push(question);
  if (!chat.title) chat.title = aiTitle(question);
  chat.time = Date.now();
  aiChats = [chat, ...aiChats.filter((item) => item !== chat)];
  aiWaiting.add(chat);
  drawAiChat();
  try {
    await saving.catch(() => {});
    const messages = chat.messages.slice(-AI_MEMORY).map((message) => ({ role: message.role, content: historyText(message) }));
    const installed = currentBuild() ? await invoke("list_installed_mods", { buildId: settings.buildId }) : [];
    const answer = await invoke("ask_ai", {
      messages,
      versions: versions.map((version) => version.id),
      installed: installed.map((mod) => mod.title),
    });
    chat.messages.push(readAnswer(answer));
    countAiAnswer();
  } catch (error) {
    if (!aiChats.includes(chat)) return true; // deleted while the AI was thinking
    // Give the question back so that nothing has to be typed twice.
    chat.messages = chat.messages.filter((message) => message !== question);
    if (!chat.messages.length) {
      chat.title = "";
      aiChats = aiChats.filter((item) => item !== chat);
    }
    if (chat === aiCurrent && !shown && !$("ai-input").value) $("ai-input").value = question.content;
    toast(errorText(error), true);
  } finally {
    aiWaiting.delete(chat);
    saveAiChats();
    drawAiChat();
  }
  return true;
}

// ----- What the AI proposes to do -----

const ACTION_TEXT = { create_build: "Собираю", add_mods: "Ставлю", remove_mods: "Удаляю" };

function readAnswer({ text, action }) {
  if (!action || !ACTION_TEXT[action.kind]) return { role: "assistant", content: text };
  if (action.kind !== "create_build") action.buildId = settings.buildId;
  const what = { create_build: `Предлагаю сборку «${action.name}»`, add_mods: "Предлагаю добавить моды", remove_mods: "Предлагаю удалить моды" }[action.kind];
  return { role: "assistant", content: text || `${what}.`, action };
}

/** What the AI should remember about a message, including its proposals. */
function historyText({ content, action }) {
  if (!action) return content;
  let status = "The player has not answered yet.";
  if (action.declined) status = "The player declined it. Do not propose the same again without asking what to change.";
  else if (action.result) status = `Result: ${action.result}`;
  return `${content}\n\n[Proposal ${action.kind}: ${[action.name, action.version, action.loader].filter(Boolean).join(", ")} mods: ${action.mods.join(", ")}. ${status}]`;
}

function actionCard(message) {
  const { action } = message;
  const target = builds.find((build) => build.id === action.buildId);
  const title = { create_build: action.name, add_mods: `Добавить в ${target?.name ?? "сборку"}`, remove_mods: `Удалить из ${target?.name ?? "сборки"}` }[action.kind];
  const tag = action.kind === "create_build" ? describeVersion(action) : target && describeVersion(target);
  const lost = action.kind !== "create_build" && !target;
  let bottom;
  if (action.declined) bottom = el("p", { class: "hint" }, "Отклонено.");
  else if (action.result) bottom = el("p", { class: "action-result" }, action.result);
  else if (action.progress) bottom = el("p", { class: "action-result", role: "status" }, action.progress);
  else if (lost) bottom = el("p", { class: "hint" }, "Этой сборки больше нет.");
  else {
    bottom = el(
      "div",
      { class: "action-buttons" },
      el("button", { class: "btn primary", onclick: () => runAction(message) }, "Разрешить"),
      el("button", { class: "btn", "aria-pressed": String(Boolean(action.editing)), onclick: () => editAction(message) }, "Изменить"),
      el("button", { class: "btn", onclick: () => declineAction(message) }, "Отклонить"),
    );
  }
  return el(
    "div",
    { class: "action" },
    el("div", { class: "action-head" }, el("strong", {}, title), tag ? el("span", { class: "tag" }, tag) : null),
    action.mods.length
      ? el(
          "div",
          { class: "action-mods" },
          ...action.mods.map((name) =>
            action.editing ? el("button", { class: "tag", title: "Убрать", onclick: () => dropMod(message, name) }, name) : el("span", { class: "tag" }, name),
          ),
        )
      : null,
    action.editing ? el("p", { class: "hint" }, "Нажмите на мод, чтобы убрать его, или напишите ИИ, что поменять.") : null,
    bottom,
  );
}

/** Lets the player take mods out of a proposal or ask the AI for another one. */
function editAction(message) {
  message.action.editing = !message.action.editing;
  drawAiChat();
  if (message.action.editing) $("ai-input").focus();
}

function dropMod(message, name) {
  message.action.mods = message.action.mods.filter((mod) => mod !== name);
  saveAiChats();
  drawAiChat();
}

function declineAction(message) {
  message.action.editing = false;
  message.action.declined = true;
  saveAiChats();
  drawAiChat();
}

const simple = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Finds the mod that the AI means. A different mod is never taken instead. */
async function findMod(name, buildId) {
  const { mods } = await invoke("search_mods", { query: name.replace(/[-_]+/g, " "), sort: "popular", category: "", buildId, page: 0 });
  const wanted = simple(name);
  const slug = (mod) => simple(mod.pageUrl.split("/").pop());
  return (
    mods.find((mod) => simple(mod.title) === wanted || slug(mod) === wanted) ??
    mods.find((mod) => wanted.length >= 4 && simple(mod.title).startsWith(wanted)) ??
    mods.find((mod) => mod.title.split(/[\s()[\]:-]+/).some((word) => simple(word) === wanted))
  );
}

let actionRunning = false;

async function runAction(message) {
  const { action } = message;
  if (actionRunning) {
    toast("Подождите, пока закончится прошлая задача.", true);
    return;
  }
  actionRunning = true;
  action.editing = false;
  const show = (text) => {
    action.progress = text;
    if (aiCurrent.messages.includes(message)) drawAiChat();
  };
  const done = [];
  const failed = [];
  show(`${ACTION_TEXT[action.kind]}...`);
  try {
    if (action.kind === "create_build" && !action.buildId) {
      const build = await invoke("create_build", { name: action.name, version: action.version, loader: action.loader });
      action.buildId = build.id;
      selectBuild(build.id);
      await loadBuilds();
    }
    const { buildId } = action;
    const installed = action.kind === "remove_mods" ? await invoke("list_installed_mods", { buildId }) : [];
    for (const [index, name] of action.mods.entries()) {
      show(`${ACTION_TEXT[action.kind]}: ${index + 1} из ${action.mods.length}, ${name}`);
      try {
        if (action.kind === "remove_mods") {
          const mod = installed.find((item) => simple(item.title) === simple(name));
          if (!mod) throw new Error("not installed");
          await invoke("remove_mod", { projectId: mod.projectId, buildId });
        } else {
          const mod = await findMod(name, buildId);
          if (!mod) throw new Error("not found");
          if (!mod.installed) await invoke("install_mod", { projectId: mod.projectId, buildId });
        }
        done.push(name);
      } catch {
        failed.push(name);
      }
    }
    const count = `${done.length} ${plural(done.length, "мод", "мода", "модов")}`;
    const parts = { create_build: action.mods.length ? `Сборка готова, ${count}.` : "Сборка готова.", add_mods: `Установлено: ${count}.`, remove_mods: `Удалено: ${count}.` };
    if (action.mods.length && !done.length && action.kind !== "create_build") parts[action.kind] = "Ничего не изменилось.";
    if (failed.length) parts.failed = `${action.kind === "remove_mods" ? "Не удалось удалить" : "Не нашлись для этой версии или не скачались"}: ${failed.join(", ")}.`;
    action.result = [parts[action.kind], parts.failed].filter(Boolean).join(" ");
    toast(parts[action.kind]);
  } catch (error) {
    toast(errorText(error), true);
  } finally {
    actionRunning = false;
    show("");
    saveAiChats();
    await guard(loadBuilds);
  }
}

function askAboutLog(log) {
  if (!log) {
    toast("Лога пока нет.", true);
    return;
  }
  const build = currentBuild();
  const setup = build ? describeVersion(build) : "Minecraft";
  askAi(`Разбери этот лог Minecraft (${setup}). Что пошло не так и как это исправить?\n\n\`\`\`\n${log}\n\`\`\``, `Разбери мой последний лог (${setup}).`);
}

$("ai-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (aiWaiting.has(aiCurrent)) return;
  const text = $("ai-input").value;
  if (!text.trim()) return;
  if (aiLeft() - aiWaiting.size <= 0) return void askAi(text); // the text stays in the field
  $("ai-form").reset();
  askAi(text);
});
$("ai-log").addEventListener("click", () => guard(async () => askAboutLog(await invoke("read_game_log", { buildId: settings.buildId }))));
$("ai-new").addEventListener("click", () => {
  openAiChat(newAiChat());
  $("ai-input").focus();
});
// A task that was cut off by closing the launcher can be started again.
for (const message of aiChats.flatMap((chat) => chat.messages)) if (message.action) message.action.progress = "";
setupComposer($("ai-input"), $("ai-form"));

// ---------------------------------------------------------------------------
// Friends & Chat (Supabase)
// ---------------------------------------------------------------------------

const HEARTBEAT_MS = 60_000; // "I am still here" once a minute
const OFFLINE_AFTER_MS = 150_000; // no sign of life for 2.5 minutes = offline

let db = null; // the Supabase connection
let dbKey = ""; // the URL and key it was made with
let me = null; // my row from "profiles"
let friends = []; // [{ friendshipId, profile }]
let incoming = []; // friend requests for me: [{ friendshipId, profile }]
let sent = []; // my requests without an answer yet
let openChat = null; // id of the friend whose chat is open
let chatMessages = [];
let chatLoad = 0;
let unread = {}; // friend id -> number of new messages
let channels = [];
let watchedIds = "";
const pictures = new Map(); // player id -> { version, image }, own pictures of players
let clockDifference = 0; // server time minus the time of this computer
let presenceTimer = null;
let registering = false;

/** The project of the launcher itself (config.js). Players never enter it. */
function supabaseProject() {
  return [SUPABASE_URL, SUPABASE_KEY];
}

/** Waits until the Supabase script from index.html is loaded. */
function supabaseReady() {
  if (window.supabase) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const failed = () => reject(new Error("Чат не загрузился. Проверьте интернет и попробуйте ещё раз."));
    const timer = setTimeout(failed, 20_000);
    const old = $("supabase-script");
    // A script that already failed never answers again, so load a fresh copy.
    const script = el("script", { src: old.src, integrity: old.integrity, crossOrigin: "anonymous" });
    script.addEventListener("load", () => {
      clearTimeout(timer);
      resolve();
    });
    script.addEventListener("error", () => {
      clearTimeout(timer);
      failed();
    });
    document.head.append(script);
  });
}

/** Returns the data of a Supabase answer or throws a readable error. */
function dataOf({ data, error }) {
  if (error) throw new Error(friendlyDbError(error));
  return data;
}

function friendlyDbError(error) {
  const text = error.message || "";
  if (/fetch|network/i.test(text)) return "Нет связи с Supabase. Проверьте интернет.";
  if (/invalid login/i.test(text)) return "Неверный ник или пароль.";
  if (/already registered/i.test(text) || error.code === "user_already_exists") return "Этот ник уже занят.";
  if (/email not confirmed/i.test(text)) return "Вход временно не работает. Сообщите разработчику лаунчера.";
  if (/api key|jwt/i.test(text)) return "Сервер друзей недоступен. Обновите лаунчер.";
  if (error.code === "PGRST205" || error.code === "42P01") return "Сервер друзей ещё не настроен.";
  if (error.code === "42501") return "Это можно делать только с друзьями.";
  if (error.status === 429) return "Слишком много попыток. Подождите несколько минут.";
  return text || "Supabase ответил неизвестной ошибкой.";
}

function showFriendsView(name) {
  $("friends-setup").hidden = name !== "setup";
  $("auth-form").hidden = name !== "auth";
  $("people").hidden = name !== "social" || Boolean(openChat);
  $("chat-window").hidden = name !== "social" || !openChat;
  showSidePanel();
}

function showFriendsSetup(text, button, action) {
  $("friends-setup-text").textContent = text;
  $("friends-setup-button").textContent = button;
  $("friends-setup-button").onclick = action;
  showFriendsView("setup");
}

let connecting = null;

/** Connects to Supabase and continues the last login, if there is one. */
function connectFriends() {
  connecting ??= (async () => {
    const [url, publicKey] = supabaseProject();
    const key = `${url}|${publicKey}`;
    if (db && dbKey === key) return;
    await stopSocial();
    db = null;
    await supabaseReady();
    db = window.supabase.createClient(url, publicKey);
    dbKey = key;
    const { session } = dataOf(await db.auth.getSession());
    if (session) await startSocial(session.user.id);
  })().finally(() => (connecting = null));
  return connecting;
}

async function openFriendsTab() {
  if (!me) showFriendsSetup("Подключаюсь...", "Попробовать ещё раз", () => openFriendsTab());
  try {
    await connectFriends();
    if (me) {
      showFriendsView("social");
      if (openChat) markRead(openChat);
      drawPeople();
    } else {
      showAuthForm(false);
    }
  } catch (error) {
    showFriendsSetup(errorText(error), "Попробовать ещё раз", () => openFriendsTab());
  }
}

// ----- Login and registration -----

function showAuthForm(register) {
  registering = register;
  $("auth-title").textContent = register ? "Регистрация" : "Вход";
  $("auth-submit").textContent = register ? "Зарегистрироваться" : "Войти";
  $("auth-switch").textContent = register ? "Уже есть аккаунт? Войти" : "Нет аккаунта? Зарегистрироваться";
  $("auth-hint").hidden = !register;
  $("auth-password").autocomplete = register ? "new-password" : "current-password";
  $("auth-error").hidden = true;
  $("auth-repeat-row").hidden = !register;
  $("auth-repeat").required = register;
  $("auth-repeat").value = "";
  if (!$("auth-username").value) $("auth-username").value = settings.username;
  showFriendsView("auth");
}

/** Supabase needs an email address, so one is made from the username. It is never used. */
function loginEmail(username) {
  return `${username.toLowerCase()}@${new URL(supabaseProject()[0]).hostname}`;
}

$("auth-switch").addEventListener("click", () => showAuthForm(!registering));
$("auth-show").addEventListener("change", () => {
  for (const id of ["auth-password", "auth-repeat"]) $(id).type = $("auth-show").checked ? "text" : "password";
});

function showAuthError(error) {
  $("auth-error").textContent = errorText(error);
  $("auth-error").hidden = false;
}

async function signIn(username, password, register) {
  $("auth-submit").disabled = true;
  try {
    const email = loginEmail(username);
    const { user, session } = dataOf(
      register
        ? await db.auth.signUp({ email, password, options: { data: { username } } })
        : await db.auth.signInWithPassword({ email, password }),
    );
    if (!session) throw new Error(friendlyDbError({ message: "email not confirmed" }));
    await startSocial(user.id);
    $("auth-password").value = "";
    $("auth-repeat").value = "";
    showFriendsView("social");
    toast(`Вы вошли как ${me.username}.`);
  } catch (error) {
    showAuthError(error);
  } finally {
    $("auth-submit").disabled = false;
  }
}

$("auth-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const username = $("auth-username").value.trim();
  const password = $("auth-password").value;
  $("auth-error").hidden = true;
  if (!NAME_RULE.test(username)) return showAuthError(new Error(NAME_HELP));
  if (!registering) return signIn(username, password, false);
  if (password !== $("auth-repeat").value) return showAuthError(new Error("Пароли не совпадают."));
  askConfirm(`Создать аккаунт ${username}?`, "Запомните пароль: восстановить его нельзя.", "Создать", () => signIn(username, password, true), "primary");
});

$("sign-out").addEventListener("click", () =>
  askConfirm(`Выйти из аккаунта ${me.username}?`, "Друзья увидят, что вы не в сети. Чтобы войти снова, понадобится пароль.", "Выйти", async () => {
    await stopSocial();
    await db.auth.signOut({ scope: "local" });
    showAuthForm(false);
  }),
);

// ----- Start and stop -----

async function startSocial(userId) {
  const profile = dataOf(await db.from("profiles").select("*").eq("id", userId).maybeSingle());
  if (!profile) throw new Error("Профиль не найден. Зарегистрируйтесь заново.");
  me = profile;
  $("me-name").textContent = me.username;
  $("my-code").textContent = me.friend_code;
  try {
    await setPresence();
    await loadPeople();
    await loadUnread();
  } catch (error) {
    me = null;
    throw error;
  }
  channels = [
    db
      .channel("my-messages")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `receiver_id=eq.${me.id}` }, ({ new: message }) => receiveMessage(message))
      .subscribe((state) => {
        // After a lost connection, load what was missed.
        if (state === "SUBSCRIBED" && openChat) loadChat(openChat);
      }),
    db.channel("my-friendships").on("postgres_changes", { event: "*", schema: "public", table: "friendships" }, reloadPeopleSoon).subscribe(),
  ];
  watchFriends();
  clearInterval(presenceTimer);
  presenceTimer = setInterval(async () => {
    try {
      await setPresence();
      await loadPeople();
      await loadGrants();
    } catch {
      /* the next try is in a minute */
    }
  }, HEARTBEAT_MS);
  showMyStatus();
  drawMyNick();
  loadGrants().catch(() => {});
}

async function stopSocial() {
  clearInterval(presenceTimer);
  if (me) await setPresence("offline");
  me = null;
  drawMyNick();
  loadGrants().catch(() => {});
  friends = [];
  incoming = [];
  sent = [];
  openChat = null;
  chatMessages = [];
  unread = {};
  watchedIds = "";
  channels = [];
  await db?.removeAllChannels();
  drawFriendsNow();
  showBadge();
  showMyStatus();
}

// ----- My status -----

function showMyStatus() {
  const playing = launchState === "playing";
  $("profile-dot").className = `dot ${playing ? "playing" : me ? "online" : ""}`;
  $("profile-status").textContent = playing ? "В игре" : me ? "В сети" : "Не в сети";
}

async function setPresence(state) {
  if (!db || !me) return;
  const playing = launchState === "playing";
  const status = state ?? (playing ? "playing" : "online");
  const { data } = await db
    .from("profiles")
    .update({ status, playing_version: status === "playing" ? playingVersion : null, updated_at: new Date(Date.now() + clockDifference).toISOString() })
    .eq("id", me.id)
    .select("*")
    .maybeSingle();
  // The database writes its own time; this corrects a wrong clock on this computer.
  if (!data) return;
  clockDifference = Date.parse(data.updated_at) - Date.now();
  if (me?.id === data.id) me = data;
  if (currentTab === "profile") drawProfile();
  if (state !== "offline") await sendActivity();
}

function updatePresence() {
  showMyStatus();
  setPresence().catch(() => {});
}

/** "сегодня в 14:05", "вчера", "позавчера" or a date */
function lastSeen(date) {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const days = Math.ceil((midnight - date) / 86_400_000);
  if (days <= 0) return `сегодня в ${clockTime.format(date)}`;
  if (days <= 2) return days === 1 ? "вчера" : "позавчера";
  return shortDay.format(date);
}

function statusOf(profile) {
  const seen = Date.parse(profile.updated_at) - clockDifference; // in the time of this computer
  if (profile.status === "offline" || Date.now() - seen > OFFLINE_AFTER_MS) {
    return { kind: "", text: `Был(а) в сети ${lastSeen(new Date(seen))}` };
  }
  if (profile.status === "playing") return { kind: "playing", text: profile.activity || `В игре${profile.playing_version ? ` · ${profile.playing_version}` : ""}` };
  if (profile.room_code) return { kind: "online", text: profile.activity || "Открыл комнату" };
  return { kind: "online", text: "В сети" };
}

function showStatus(box, profile) {
  const status = statusOf(profile);
  box.className = `status ${status.kind}`;
  box.textContent = status.text;
}

// ----- Friends list and requests -----

let peopleTab = "friends"; // "friends", "incoming" or "sent"

async function loadPeople() {
  if (!me) return;
  const myId = me.id;
  const rows = dataOf(await db.from("friendships").select("id, sender_id, receiver_id, status").or(`sender_id.eq.${myId},receiver_id.eq.${myId}`));
  const otherId = (row) => (row.sender_id === myId ? row.receiver_id : row.sender_id);
  const ids = rows.map(otherId);
  const profiles = ids.length ? dataOf(await db.from("profiles").select("*").in("id", ids)) : [];
  if (me?.id !== myId) return; // logged out in the meantime
  const byId = new Map(profiles.map((profile) => [profile.id, profile]));
  const people = (test) => rows.filter((row) => byId.has(otherId(row)) && test(row)).map((row) => ({ friendshipId: row.id, profile: byId.get(otherId(row)) }));
  friends = people((row) => row.status === "accepted");
  incoming = people((row) => row.status === "pending" && row.receiver_id === myId);
  sent = people((row) => row.status === "pending" && row.sender_id === myId);
  if (openChat && !friends.some((friend) => friend.profile.id === openChat)) closeChat();
  if (channels.length) watchFriends();
  drawPeople();
  loadPictures().catch(() => {});
}

/** Loads pictures that are new or have changed. */
async function loadPictures() {
  if (!me) return;
  const people = [me, ...[...friends, ...incoming, ...sent].map((item) => item.profile)];
  const wanted = people.filter((player) => player.avatar_version > 0 && pictures.get(player.id)?.version !== player.avatar_version);
  if (!wanted.length) return;
  const rows = dataOf(await db.from("avatars").select("*").in("user_id", wanted.map((player) => player.id)));
  for (const { user_id: id, image } of rows) pictures.set(id, { version: wanted.find((player) => player.id === id).avatar_version, image });
  drawPeople();
  if (currentTab === "profile") drawProfile();
}

/** A player's own picture, or the head of the Minecraft skin. */
function playerPicture(profile) {
  const own = pictures.get(profile.id)?.image;
  if (!own) return avatar(profile.username);
  const box = el("span", { class: "avatar photo" });
  setPicture(box, own, profile.username);
  return box;
}

// 1 hour in the game gives level 2, 8 hours level 5, 50 hours level 11.
const levelOf = (profile) => Math.floor(Math.sqrt((profile.play_seconds / 3600) * 2)) + 1;
const hoursForLevel = (level) => (level - 1) ** 2 / 2;

const reloadPeopleSoon = debounce(() => guard(loadPeople), 300);

/** Listens to status changes of my friends (Supabase allows 100 ids per filter). */
function watchFriends() {
  const ids = friends.map((friend) => friend.profile.id).sort().slice(0, 100).join(",");
  if (ids === watchedIds) return;
  watchedIds = ids;
  const old = channels.find((channel) => channel.isFriendStatus);
  if (old) {
    channels = channels.filter((channel) => channel !== old);
    db.removeChannel(old);
  }
  if (!ids) return;
  const channel = db
    .channel(`friend-status-${Date.now()}`)
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "profiles", filter: `id=in.(${ids})` }, ({ new: profile }) => {
      const friend = friends.find((item) => item.profile.id === profile.id);
      if (friend) friend.profile = profile;
      drawPeople();
      loadPictures().catch(() => {});
    })
    .subscribe();
  channel.isFriendStatus = true;
  channels.push(channel);
}

const EMPTY_LISTS = {
  friends: "Друзей пока нет. Добавьте друга по нику или коду справа.",
  incoming: "Новых заявок нет.",
  sent: "Отправленных заявок нет.",
};

function drawPeople() {
  if (!me) return;
  const lists = { friends, incoming, sent };
  const names = { friends: "Друзья", incoming: "Заявки", sent: "Отправленные" };
  for (const button of document.querySelectorAll(".people-tab")) {
    const { list } = button.dataset;
    button.textContent = `${names[list]} · ${lists[list].length}`;
    button.setAttribute("aria-pressed", String(list === peopleTab));
  }
  const order = (person) => (statusOf(person.profile).kind ? 0 : 1);
  const sorted = [...lists[peopleTab]].sort((a, b) => order(a) - order(b) || a.profile.username.localeCompare(b.profile.username));
  const rows = sorted.map(peopleTab === "friends" ? friendRow : requestRow);
  $("people-list").replaceChildren(...rows);
  if (!rows.length) $("people-list").append(el("div", { class: "empty" }, EMPTY_LISTS[peopleTab]));

  const partner = friends.find((friend) => friend.profile.id === openChat);
  if (partner) showStatus($("chat-status"), partner.profile);
  showBadge();
  drawFriendsNow();
  if (currentTab === "person") drawPerson();
}

function friendRow({ friendshipId, profile }) {
  const status = statusOf(profile);
  const picture = playerPicture(profile);
  picture.append(el("i", { class: `dot ${status.kind}` }));
  const count = unread[profile.id];
  return el(
    "div",
    { class: "person" },
    el(
      "button",
      { class: "person-main", title: "Открыть профиль", onclick: () => openProfile(profile.id) },
      picture,
      el("span", {}, el("strong", {}, nickOf(profile)), el("span", { class: "level" }, `ур. ${levelOf(profile)}`), el("span", { class: `status ${status.kind}` }, status.text)),
      count ? el("span", { class: "badge" }, String(count)) : null,
    ),
    joinButton(profile),
    el("button", { class: "btn chat-open", title: "Открыть чат", "aria-label": `Написать ${profile.username}`, onclick: () => startChat(profile.id) }, icon("send")),
    menuButton([
      ["send", "Написать", () => startChat(profile.id)],
      [
        "trash",
        "Удалить из друзей",
        () => askConfirm(`Удалить ${profile.username} из друзей?`, "Чтобы снова переписываться, нужна будет новая заявка.", "Удалить", () => deleteFriendship(friendshipId)),
        true,
      ],
    ]),
  );
}

function requestRow({ friendshipId, profile }) {
  const mine = peopleTab === "sent";
  return el(
    "div",
    { class: "person" },
    el("button", { class: "person-main", title: "Открыть профиль", onclick: () => openProfile(profile.id) }, playerPicture(profile), el("strong", {}, nickOf(profile))),
    mine ? null : el("button", { class: "btn install", onclick: () => guard(() => acceptRequest(friendshipId, profile.username)) }, "Принять"),
    el("button", { class: "btn danger", onclick: () => guard(() => deleteFriendship(friendshipId)) }, mine ? "Отменить" : "Отклонить"),
  );
}

for (const button of document.querySelectorAll(".people-tab")) {
  button.addEventListener("click", () => {
    peopleTab = button.dataset.list;
    drawPeople();
  });
}

function showBadge() {
  const count = incoming.length + Object.values(unread).reduce((sum, value) => sum + value, 0);
  $("friends-badge").hidden = !count;
  $("friends-badge").textContent = count > 99 ? "99+" : String(count);
  showBell();
}

async function acceptRequest(id, name) {
  dataOf(await db.from("friendships").update({ status: "accepted" }).eq("id", id));
  toast(`${name} теперь у вас в друзьях.`);
  await loadPeople();
}

async function deleteFriendship(id) {
  dataOf(await db.from("friendships").delete().eq("id", id));
  await loadPeople();
}

/** Finds a player by the 10-digit friend code or by the exact username. */
async function findPlayer(text) {
  if (!/^\d{10}$/.test(text) && !NAME_RULE.test(text)) throw new Error("Введите ник или код дружбы из 10 цифр.");
  return dataOf(await db.rpc("find_player", { query: text }).maybeSingle());
}

$("add-friend").addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = $("add-friend-input").value.trim();
  if (!text) return;
  $("add-friend-button").disabled = true;
  await guard(async () => {
    const player = await findPlayer(text);
    if (!player) throw new Error("Такого игрока нет. Проверьте ник или код.");
    if (player.id === me.id) throw new Error("Это вы сами.");
    if (friends.some((friend) => friend.profile.id === player.id)) throw new Error(`${player.username} уже у вас в друзьях.`);
    const request = incoming.find((item) => item.profile.id === player.id);
    if (request) {
      await acceptRequest(request.friendshipId, player.username);
    } else {
      const { error } = await db.from("friendships").insert({ sender_id: me.id, receiver_id: player.id });
      // 23505: there already is a request between the two players.
      if (error && error.code !== "23505") throw new Error(friendlyDbError(error));
      toast(error ? "Заявка между вами уже есть." : `Заявка отправлена: ${player.username}.`);
      await loadPeople();
    }
    $("add-friend").reset();
  });
  $("add-friend-button").disabled = false;
});
for (const id of ["copy-code", "copy-code-profile"]) $(id).addEventListener("click", () => copyText(me.friend_code, "Код дружбы скопирован."));

// ----- Chat -----

const readTimes = () => store.read(`read-${me.id}`, {});

function markRead(friendId) {
  delete unread[friendId];
  const last = chatMessages.at(-1)?.created_at;
  if (friendId === openChat && last) store.write(`read-${me.id}`, { ...readTimes(), [friendId]: last });
  showBadge();
}

/** Counts messages that arrived while the launcher was closed. */
async function loadUnread() {
  const read = readTimes();
  const rows = dataOf(await db.from("messages").select("sender_id, created_at").eq("receiver_id", me.id).order("created_at", { ascending: false }).limit(200));
  unread = {};
  for (const row of rows) {
    const isFriend = friends.some((friend) => friend.profile.id === row.sender_id);
    if (isFriend && Date.parse(row.created_at) > Date.parse(read[row.sender_id] ?? 0)) {
      unread[row.sender_id] = (unread[row.sender_id] ?? 0) + 1;
    }
  }
  drawPeople();
}

function closeChat() {
  openChat = null;
  chatMessages = [];
  if (me && currentTab === "friends") showFriendsView("social");
}

function startChat(friendId) {
  const friend = friends.find((item) => item.profile.id === friendId);
  if (!friend) return;
  if (openChat !== friendId) {
    openChat = friendId;
    chatMessages = [];
    $("chat-form").reset();
    $("chat-search").value = "";
    setReply("");
    $("chat-emoji").hidden = true;
    $("chat-messages").replaceChildren(el("div", { class: "empty" }, "Загружаю сообщения..."));
  }
  $("chat-name").textContent = friend.profile.username;
  $("chat-avatar").replaceChildren(playerPicture(friend.profile));
  showFriendsView("social");
  loadChat(friendId);
  drawPeople();
  $("chat-input").focus();
}

async function loadChat(friendId) {
  const number = ++chatLoad;
  await guard(async () => {
    const both = `and(sender_id.eq.${me.id},receiver_id.eq.${friendId}),and(sender_id.eq.${friendId},receiver_id.eq.${me.id})`;
    const rows = dataOf(await db.from("messages").select("*").or(both).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(100));
    if (number !== chatLoad || openChat !== friendId) return;
    // Keep messages that arrived while the history was loading.
    const ids = new Set(rows.map((row) => row.id));
    const newest = rows[0] ? Date.parse(rows[0].created_at) : 0;
    const arrived = chatMessages.filter((message) => !ids.has(message.id) && Date.parse(message.created_at) >= newest);
    chatMessages = [...rows.reverse(), ...arrived];
    drawChat();
    if (currentTab === "friends") markRead(friendId);
    drawPeople();
  });
}

const clockTime = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const shortDay = new Intl.DateTimeFormat("ru", { day: "numeric", month: "long" });
const dayName = new Intl.DateTimeFormat("ru", { day: "numeric", month: "long", year: "numeric" });

function drawChat() {
  let lastDay = "";
  const nodes = [];
  const wanted = $("chat-search").value.trim().toLowerCase();
  for (const message of chatMessages.filter((item) => item.content.toLowerCase().includes(wanted))) {
    const date = new Date(message.created_at);
    const day = dayName.format(date);
    if (day !== lastDay) nodes.push(el("div", { class: "day" }, day));
    lastDay = day;
    nodes.push(
      el("div", { class: message.sender_id === me.id ? "message mine" : "message" }, ...messageBody(message), el("time", { dateTime: message.created_at }, clockTime.format(date)), messageActions(message)),
    );
  }
  if (!nodes.length) nodes.push(el("div", { class: "empty" }, wanted ? "Ничего не найдено." : "Сообщений пока нет. Напишите первым!"));
  $("chat-messages").replaceChildren(...nodes);
  scrollDown($("chat-messages"));
}

function addMessage(message) {
  if (chatMessages.some((item) => item.id === message.id)) return;
  chatMessages.push(message);
  drawChat();
}

function receiveMessage(message) {
  if (!me) return;
  const visible = message.sender_id === openChat && currentTab === "friends";
  if (message.sender_id === openChat) addMessage(message);
  if (visible) {
    markRead(openChat);
    return;
  }
  unread[message.sender_id] = (unread[message.sender_id] ?? 0) + 1;
  const sender = friends.find((friend) => friend.profile.id === message.sender_id);
  if (sender) toast(`${sender.profile.username}: ${message.content.slice(0, 80)}`);
  drawPeople();
}

let sendingMessage = false;
async function sendMessage(content) {
  const friendId = openChat;
  if (!content || !friendId || sendingMessage) return false;
  sendingMessage = true;
  let sentNow = false;
  await guard(async () => {
    const message = dataOf(await db.from("messages").insert({ sender_id: me.id, receiver_id: friendId, content: content.slice(0, 2000) }).select().single());
    sentNow = true;
    if (openChat === friendId) addMessage(message);
  });
  sendingMessage = false;
  return sentNow;
}
$("chat-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = $("chat-input").value.trim();
  if (!text) return;
  const quote = replyTo ? `> ${replyTo}\n` : "";
  if (await sendMessage(quote + text)) {
    $("chat-form").reset();
    setReply("");
  }
});

// ----- Chat extras: reply, copy, emoji, invitations, builds, search -----

let replyTo = "";

function setReply(text) {
  replyTo = text.replace(/^> .*\n/, "").replace(/\s+/g, " ").slice(0, 120);
  $("chat-reply").hidden = !replyTo;
  $("chat-reply").firstElementChild.textContent = replyTo;
}
$("chat-reply-cancel").addEventListener("click", () => setReply(""));

const INVITE = /^Комната «(.*)», код ([A-Z0-9]{8})$/;

function messageBody(message) {
  const invite = message.content.match(INVITE);
  if (invite) {
    const join = el("button", { type: "button", class: "btn", onclick: () => guard(() => askToJoin(invite[2])) }, "Войти");
    return [el("strong", {}, `Приглашение в комнату «${invite[1]}»`), el("span", { class: "invite-code" }, invite[2]), message.sender_id === me.id ? "" : join];
  }
  const quoted = message.content.match(/^> (.*)\n([\s\S]*)$/);
  return quoted ? [el("blockquote", {}, quoted[1]), quoted[2]] : [message.content];
}

function messageActions(message) {
  return el(
    "span",
    { class: "message-actions" },
    el("button", { type: "button", onclick: () => (setReply(message.content), $("chat-input").focus()) }, "Ответить"),
    el("button", { type: "button", onclick: () => guard(() => copyText(message.content, "Сообщение скопировано.")) }, "Копировать"),
  );
}

const EMOJI = "😀 😂 🤣 😊 😍 😎 🤔 😅 😭 😡 🥳 😴 👍 👎 👏 🙏 🔥 ❤️ 💀 🎉 ⚔️ ⛏️ 💎 🧱 🏠 🐷 🐔 🧟".split(" ");
$("chat-emoji").append(
  ...EMOJI.map((sign) =>
    el("button", { type: "button", onclick: () => {
      const input = $("chat-input");
      input.setRangeText(sign, input.selectionStart, input.selectionEnd, "end");
      input.focus();
    } }, sign),
  ),
);
$("chat-emoji-button").addEventListener("click", () => {
  $("chat-emoji").hidden = !$("chat-emoji").hidden;
  $("chat-emoji-button").setAttribute("aria-expanded", String(!$("chat-emoji").hidden));
});
$("chat-invite").addEventListener("click", () => {
  if (!room?.host) return toast("Сначала создайте комнату на вкладке «Комнаты».");
  sendMessage(inviteText());
});
$("chat-build").addEventListener("click", () => {
  const build = currentBuild();
  if (!build) return toast("Сначала создайте сборку.");
  sendMessage(`Моя сборка: ${build.name}, ${describeVersion(build)}, ${describeContent(build).toLowerCase()}`);
});
$("chat-search").addEventListener("input", () => drawChat());
setupComposer($("chat-input"), $("chat-form"));

$("chat-back").addEventListener("click", closeChat);

// ---------------------------------------------------------------------------
// My profile
// ---------------------------------------------------------------------------

async function openProfileTab() {
  drawProfile();
  if (!me && supabaseProject()[0]) await connectFriends().catch(() => {});
  drawProfile();
}

function drawProfile() {
  $("profile-guest").hidden = Boolean(me);
  $("profile-card").hidden = !me;
  $("promo-form").hidden = !me;
  if (!me) return;
  const level = levelOf(me);
  const hours = me.play_seconds / 3600;
  const [from, to] = [hoursForLevel(level), hoursForLevel(level + 1)];
  const minutesLeft = Math.ceil((to - hours) * 60);
  drawMyNick();
  $("my-level").textContent = String(level);
  $("level-title").textContent = `До уровня ${level + 1}`;
  $("level-left").textContent = minutesLeft < 60 ? `ещё ${minutesLeft} мин` : `ещё ${Math.floor(minutesLeft / 60)} ч ${minutesLeft % 60} мин`;
  $("level-fill").style.width = `${((hours - from) / (to - from)) * 100}%`;
  $("my-time").textContent = `${Math.floor(hours)} ч ${Math.floor((me.play_seconds % 3600) / 60)} мин`;
  $("my-friends").textContent = String(friends.length);
  $("my-code-profile").textContent = me.friend_code;
  setPicture($("change-avatar"), pictures.get(me.id)?.image ?? headUrl(me.username), me.username);
}

/** Cuts the middle square out of a picture and makes it 128 x 128. */
async function makeAvatar(file) {
  const image = await createImageBitmap(file).catch(() => null);
  if (!image) throw new Error("Это не картинка. Подойдёт PNG, JPG или WebP.");
  const side = Math.min(image.width, image.height);
  const canvas = el("canvas", { width: 128, height: 128 });
  canvas.getContext("2d").drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 128, 128);
  return canvas.toDataURL("image/webp", 0.85);
}

for (const id of ["change-avatar", "change-avatar-text"]) $(id).addEventListener("click", () => $("avatar-file").click());
$("avatar-file").addEventListener("change", () =>
  guard(async () => {
    const file = $("avatar-file").files[0];
    $("avatar-file").value = "";
    if (!file || !me) return;
    const image = await makeAvatar(file);
    dataOf(await db.from("avatars").upsert({ user_id: me.id, image }));
    await setPresence();
    await loadPictures();
    toast("Аватарка обновлена.");
  }),
);
$("profile-login").addEventListener("click", () => openTab("friends"));

// ---------------------------------------------------------------------------
// Settings tab
// ---------------------------------------------------------------------------

const SETTING_FIELDS = {
  "set-java": "javaPath",
  "set-backup": "backupDir",
};
const SETTING_SWITCHES = { "auto-ram": "autoRam", "sync-options": "syncOptions", "share-activity": "shareActivity" };

function showSwitches() {
  for (const [id, name] of Object.entries(SETTING_SWITCHES)) $(id).setAttribute("aria-checked", String(settings[name]));
  $("ram").disabled = settings.autoRam;
  $("ram-value").classList.toggle("off", settings.autoRam);
}
for (const [id, name] of Object.entries(SETTING_SWITCHES)) {
  $(id).addEventListener("click", () => {
    settings[name] = !settings[name];
    saveSoon();
    showSwitches();
    if (name === "shareActivity") updatePresence();
  });
}

function showRam() {
  $("ram-value").textContent = `${$("ram").value} МБ`;
}
$("ram").addEventListener("input", showRam);

/** The slider ends at 80 % of the computer's memory. */
async function showRamLimit() {
  const { totalMb } = await invoke("memory_info", { buildId: settings.buildId });
  if (!totalMb) return;
  const max = maxRam(totalMb);
  $("ram").max = max;
  $("ram").value = Math.min(settings.ramMb, max);
  $("ram-hint").textContent = `Можно выбрать до ${max} МБ: это 80% памяти компьютера (${totalMb} МБ).`;
  showRam();
}
const maxRam = (totalMb) => Math.max(1024, Math.floor((totalMb * 8) / 10 / 256) * 256);

function fillSettingsForm() {
  $("ram").value = settings.ramMb;
  showRam();
  guard(showRamLimit);
  for (const [id, name] of Object.entries(SETTING_FIELDS)) $(id).value = settings[name];
  showSwitches();
}

$("settings-form").addEventListener("submit", (event) => {
  event.preventDefault();
  guard(async () => {
    const changes = { ramMb: Number($("ram").value) };
    for (const [id, name] of Object.entries(SETTING_FIELDS)) changes[name] = $(id).value.trim();
    const saved = await saveSettings(changes);
    for (const name of Object.values(SETTING_FIELDS)) settings[name] = saved[name];
    fillSettingsForm();
    toast("Настройки сохранены.");
  });
});
$("open-root").addEventListener("click", () => openFolder("root"));

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

async function start() {
  settings = await invoke("get_settings");
  await loadBuilds();
  showAccent();
  drawSky();
  showLogo();
  showTheme();
  showBackground();
  await cleanStoredSkins().catch(() => {});
  drawAccounts();
  CharacterView.start();
  invoke("get_steve_skin")
    .then((skin) => {
      steve = skin;
      drawAccounts();
    })
    .catch(() => {}); // without internet the built-in character stays
  drawAiChat();
  openTab("play");
  drawHomeFriends();
  showGift();

  await Promise.all([
    listen("launch-status", (event) => showLaunchStatus(event.payload)),
    listen("launch-progress", (event) => showDownload(event.payload)),
    listen("game-exited", (event) => gameExited(event.payload)),
    listen("game-state", (event) => gameStateChanged(event.payload)),
    listen("room-players", (event) => roomPlayers(event.payload)),
    listen("room-closed", () => roomClosed()),
    listen("close-asked", () => askToClose()),
  ]);
  showLaunchStatus(await invoke("get_launch_status"));

  guard(loadStats);
  loadVersions().catch(() => {}); // the new build window tries again if this fails

  // Go online in the background if the player was logged in before.
  connectFriends().catch(() => {});
}

// rooms.js calls start() after everything is loaded.
