"use strict";
// Pepe Launcher - everything that happens in the window.
// Order: helpers, navigation, Builds, Play, Mod Workshop, AI Assistant, Friends, Settings, start.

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

function errorText(error) {
  return typeof error === "string" ? error : error?.message || "Something went wrong. Please try again.";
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

function formatSize(bytes) {
  const megabytes = bytes / 1048576;
  return megabytes >= 1000 ? `${(megabytes / 1024).toFixed(2)} GB` : `${megabytes.toFixed(1)} MB`;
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
const NAME_HELP = "Use 3-16 characters: English letters, numbers or _.";

// ---------------------------------------------------------------------------
// Navigation and window buttons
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
  if (name === "play") drawHero();
  if (name === "builds") guard(loadBuilds);
  if (name === "mods") guard(loadBuilds).then(refreshMods);
  if (name === "ai") scrollDown($("ai-messages"));
  if (name === "friends") openFriendsTab();
  if (name === "settings") fillSettingsForm();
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
$("win-min").addEventListener("click", () => appWindow.minimize());
$("win-max").addEventListener("click", () => appWindow.toggleMaximize());
$("win-close").addEventListener("click", async () => {
  // Tell friends that we are offline, but never wait longer than a second.
  await Promise.race([setPresence("offline"), new Promise((done) => setTimeout(done, 1000))]);
  appWindow.close();
});

const openFolder = (kind, buildId = settings.buildId) => guard(() => invoke("open_folder", { kind, buildId }));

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
// Builds
// ---------------------------------------------------------------------------

let builds = []; // the newest build first
let versions = []; // Minecraft releases from 1.16.5 to the newest one
let editedBuild = null; // the build that is being renamed, or null for a new one
let wantedLoader = "fabric"; // what the player clicked
let newLoader = "fabric"; // what the chosen version allows

const currentBuild = () => builds.find((build) => build.id === settings.buildId);
const loaderName = (build) => (build.loader === "fabric" ? "Fabric" : "Vanilla");
const usesMods = (build) => build.loader === "fabric";

function describeBuild(build) {
  const kind = usesMods(build) ? "mod" : "resource pack";
  const count = build.contentCount;
  return `${loaderName(build)} ${build.version}, ${count ? `${count} ${kind}${count > 1 ? "s" : ""}` : `no ${kind}s yet`}`;
}

async function loadBuilds() {
  builds = await invoke("list_builds");
  if (!currentBuild()) {
    settings.buildId = builds[0]?.id ?? "";
    saveSoon();
  }
  showBuilds();
}

/** Shows the builds in the Play tab, the Builds tab and the Workshop. */
function showBuilds() {
  for (const select of document.querySelectorAll(".build-select")) {
    select.replaceChildren(...builds.map((build) => el("option", { value: build.id }, build.name)));
    select.value = settings.buildId;
    select.hidden = !builds.length;
  }
  const build = currentBuild();
  $("hero-title").textContent = build ? build.name : "Create your first build";
  $("hero-loader").textContent = build ? describeBuild(build) : "Choose a Minecraft version, then add mods to it.";
  $("play-add-mods").hidden = !build;
  $("play-add-mods").textContent = build && !usesMods(build) ? "Add resource packs" : "Add mods from the Workshop";
  $("open-game-folder").hidden = !build;
  $("launch").textContent = launchLabel();
  if (launchState === "idle") $("launch-message").textContent = idleMessage();

  $("build-list").replaceChildren(...builds.map(buildCard));
  if (!builds.length) {
    $("build-list").append(el("div", { class: "empty" }, "A build is a separate game with its own version, mods and worlds. You have none yet."));
  }
}

function buildCard(build) {
  const openWorkshop = () => {
    selectBuild(build.id);
    openTab("mods");
  };
  const play = () => {
    selectBuild(build.id);
    openTab("play");
    launch();
  };
  return el(
    "article",
    { class: "build" },
    el("span", { class: `avatar build-icon ${build.loader}` }, build.name.charAt(0).toUpperCase()),
    el(
      "div",
      { class: "build-body" },
      el("strong", {}, build.name),
      el("span", { class: "hint" }, describeBuild(build)),
      el(
        "div",
        { class: "build-links" },
        el("button", { class: "link", onclick: openWorkshop }, usesMods(build) ? "Add mods" : "Add resource packs"),
        el("button", { class: "link", onclick: () => openFolder("game", build.id) }, "Open folder"),
        el("button", { class: "link", onclick: () => openBuildDialog(build) }, "Rename"),
        el("button", { class: "link danger", onclick: () => askDelete(build) }, "Delete"),
      ),
    ),
    el("button", { class: "btn primary", disabled: launchState !== "idle", onclick: play }, "Play"),
  );
}

function selectBuild(id) {
  settings.buildId = id;
  showInstalled = false;
  saveSoon();
  showBuilds();
  if (currentTab === "mods") refreshMods();
}
for (const select of document.querySelectorAll(".build-select")) {
  select.addEventListener("change", () => selectBuild(select.value));
}

// ----- Create and rename -----

function showLoaderChoice() {
  const version = versions.find((item) => item.id === $("build-version").value);
  const fabricPossible = version?.supportsFabric ?? true;
  newLoader = fabricPossible ? wantedLoader : "vanilla";
  for (const button of document.querySelectorAll(".loader-button")) {
    button.setAttribute("aria-pressed", String(button.dataset.loader === newLoader));
    button.disabled = button.dataset.loader === "fabric" && !fabricPossible;
  }
  if (!fabricPossible) $("loader-note").textContent = "Fabric is not ready for this version yet.";
  else if (newLoader === "fabric") $("loader-note").textContent = "Fabric is needed for mods.";
  else $("loader-note").textContent = "Vanilla cannot load mods, only resource packs.";
}

async function loadVersions() {
  versions = await invoke("get_versions");
  $("build-version").replaceChildren(
    ...versions.map((version, index) => el("option", { value: version.id }, index === 0 ? `${version.id} (newest)` : version.id)),
  );
}

function showBuildError(message) {
  $("build-error").textContent = message;
  $("build-error").hidden = !message;
}

async function openBuildDialog(build = null) {
  editedBuild = build;
  $("build-dialog-title").textContent = build ? "Rename build" : "New build";
  $("build-save").textContent = build ? "Save" : "Create build";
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
    $("build-version").replaceChildren(el("option", {}, "Loading versions..."));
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
$("build-cancel").addEventListener("click", () => $("build-dialog").close());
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
      settings.buildId = build.id;
      showInstalled = false;
      saveSoon();
      await loadBuilds();
      toast(`${build.name} created. Now you can add ${usesMods(build) ? "mods" : "resource packs"}.`);
      openTab("mods");
    }
    $("build-dialog").close();
  } catch (error) {
    showBuildError(errorText(error));
  } finally {
    $("build-save").disabled = false;
  }
});

// ----- Delete -----

let buildToDelete = null;

function askDelete(build) {
  buildToDelete = build;
  $("delete-title").textContent = `Delete ${build.name}?`;
  $("delete-dialog").showModal();
}
$("delete-cancel").addEventListener("click", () => $("delete-dialog").close());
$("delete-confirm").addEventListener("click", async () => {
  const build = buildToDelete;
  $("delete-confirm").disabled = true;
  await guard(async () => {
    await invoke("delete_build", { buildId: build.id });
    toast(`${build.name} moved to the Recycle Bin.`);
  });
  $("delete-confirm").disabled = false;
  $("delete-dialog").close();
  await guard(loadBuilds);
});

// ---------------------------------------------------------------------------
// Play
// ---------------------------------------------------------------------------

let launchState = "idle";
let playingVersion = ""; // Minecraft version of the running build

/** Draws a blocky night landscape behind the title. */
function drawHero() {
  const canvas = $("hero-art");
  const block = 8;
  const width = Math.ceil(canvas.clientWidth / block);
  const height = Math.ceil(canvas.clientHeight / block);
  if (!width || !height) return;
  canvas.width = width;
  canvas.height = height;
  const paint = canvas.getContext("2d");
  const random = (x, y) => {
    const value = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return value - Math.floor(value);
  };
  const sky = ["#0f1a22", "#11212a", "#132a31", "#163539", "#1b4240", "#235247"];
  for (let y = 0; y < height; y++) {
    paint.fillStyle = sky[Math.min(sky.length - 1, Math.floor((y / height) * sky.length))];
    paint.fillRect(0, y, width, 1);
  }
  paint.fillStyle = "#dfeee6";
  for (let i = 0; i < 40; i++) {
    const x = Math.floor(random(i, 1) * width);
    const y = Math.floor(random(i, 2) * height * 0.5);
    if (x < 46 && y < 15) continue; // keep the title easy to read
    paint.globalAlpha = 0.25 + random(i, 3) * 0.5;
    paint.fillRect(x, y, 1, 1);
  }
  paint.globalAlpha = 1;
  paint.fillRect(Math.floor(width * 0.7), Math.floor(height * 0.2), 5, 5);

  const layers = [
    { base: 0.5, waves: 3.4, seed: 1, top: "#1d4a40", soil: "#19403a", dark: "#173b36" },
    { base: 0.66, waves: 2.6, seed: 5, top: "#23694a", soil: "#1b4c3b", dark: "#184335" },
    { base: 0.84, waves: 1.8, seed: 9, top: "#34a767", soil: "#3b3029", dark: "#322823" },
  ];
  for (const layer of layers) {
    for (let x = 0; x < width; x++) {
      const step = Math.floor(x / 2);
      const wave = Math.sin(step * 0.13 + layer.seed) + Math.sin(step * 0.31 + layer.seed * 2) * 0.5;
      const ground = Math.round(height * layer.base + wave * layer.waves);
      for (let y = ground; y < height; y++) {
        paint.fillStyle = y === ground ? layer.top : random(x + layer.seed, y) > 0.72 ? layer.dark : layer.soil;
        paint.fillRect(x, y, 1, 1);
      }
      // A few block trees on the two front hills.
      if (layer.seed > 1 && x % 2 === 0 && x > 4 && x < width - 5 && random(step, layer.seed) > 0.9) {
        paint.fillStyle = "#3a2c22";
        paint.fillRect(x, ground - 3, 1, 3);
        paint.fillStyle = layer.seed === 5 ? "#1e5a41" : "#2a8a56";
        paint.fillRect(x - 2, ground - 6, 5, 3);
        paint.fillRect(x - 1, ground - 7, 3, 1);
      }
    }
  }
}
window.addEventListener("resize", debounce(() => currentTab === "play" && drawHero(), 100));

const showProfilePicture = debounce((name) => setPicture($("profile-avatar"), headUrl(name), name), 500);

async function showNickname(name) {
  const valid = NAME_RULE.test(name);
  $("nickname-error").hidden = valid;
  $("nickname-error").textContent = valid ? "" : NAME_HELP;
  $("copy-uuid").hidden = !valid;
  if (!valid) return false;
  $("profile-name").textContent = name;
  showProfilePicture(name);
  const uuid = await invoke("get_offline_uuid", { username: name });
  if ($("nickname").value.trim() === name) $("uuid").textContent = uuid;
  return true;
}

$("nickname").addEventListener("input", () => {
  const name = $("nickname").value.trim();
  guard(() => showNickname(name));
  if (NAME_RULE.test(name)) {
    settings.username = name;
    saveSoon();
  }
});
$("copy-uuid").addEventListener("click", () =>
  guard(async () => {
    await navigator.clipboard.writeText($("uuid").textContent);
    toast("UUID copied.");
  }),
);
$("play-add-mods").addEventListener("click", () => openTab("mods"));
$("open-game-folder").addEventListener("click", () => openFolder("game"));

function showProgress(percent, file = "", size = "") {
  const active = percent !== null;
  $("progress-fill").style.width = `${active ? percent : 0}%`;
  $("progress").setAttribute("aria-valuenow", String(Math.round(percent ?? 0)));
  $("launch-percent").textContent = active ? `${Math.floor(percent)}%` : "";
  $("launch-file").textContent = file;
  $("launch-size").textContent = size;
}

const LAUNCH_LABELS = { downloading: "Downloading...", launching: "Launching...", playing: "Playing" };

const idleMessage = () => (builds.length ? "Ready to play" : "Create a build to start playing");
const launchLabel = () => LAUNCH_LABELS[launchState] ?? (builds.length ? "Play" : "Create build");

function showLaunchStatus(status) {
  launchState = status.state;
  playingVersion = status.version;
  $("launch").disabled = status.state !== "idle";
  $("launch-message").textContent = status.message || idleMessage();
  if (status.state !== "downloading") showProgress(null);
  showBuilds();
  updatePresence();
}

function showDownload(step) {
  if (launchState !== "downloading") return;
  $("launch-message").textContent = `Downloading Minecraft ${playingVersion}`;
  showProgress(step.percent, step.file, `${formatSize(step.downloadedBytes)} of ${formatSize(step.totalBytes)}`);
}

async function launch() {
  const build = currentBuild();
  if (!build) {
    openBuildDialog();
    return;
  }
  if (!NAME_RULE.test($("nickname").value.trim())) {
    toast(NAME_HELP, true);
    $("nickname").focus();
    return;
  }
  $("launch").disabled = true;
  try {
    await saveSettings({ username: $("nickname").value.trim() });
    toast(`Preparing ${build.name}...`);
    await invoke("launch_game", { buildId: build.id });
  } catch (error) {
    toast(errorText(error), true);
    showLaunchStatus(await invoke("get_launch_status"));
  }
}
$("launch").addEventListener("click", launch);

let crashLog = "";

function gameExited(result) {
  if (!result.crashed) {
    toast(result.message);
    return;
  }
  crashLog = result.logTail;
  $("crash-message").textContent = result.message;
  $("crash-log").textContent = crashLog || "The game did not write a log.";
  if (!$("crash").open) $("crash").showModal();
  scrollDown($("crash-log"));
}
$("crash-close").addEventListener("click", () => $("crash").close());
$("crash-ask").addEventListener("click", () => {
  $("crash").close();
  openTab("ai");
  askAboutLog(crashLog);
});

// ---------------------------------------------------------------------------
// Mod Workshop
// ---------------------------------------------------------------------------

let modSearchNumber = 0; // answers of older searches are ignored
let modPage = 0;
let showInstalled = false;
const installing = new Set();

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const modKey = (id, buildId = settings.buildId) => `${id}@${buildId}`;

function refreshMods() {
  const build = currentBuild();
  $("mods-need-build").hidden = Boolean(build);
  $("workshop").hidden = !build;
  $("open-mods-folder").hidden = !build;
  if (!build) return undefined;
  const packs = !usesMods(build);
  $("mods-title").textContent = packs ? "Resource Packs" : "Mod Workshop";
  $("open-mods-folder").querySelector("span").textContent = packs ? "Open resource packs folder" : "Open mods folder";
  $("mods-note").textContent = packs
    ? `Resource packs for ${build.version}. This build is Vanilla; mods need a Fabric build.`
    : `Mods for Fabric ${build.version}. Required extra mods are installed automatically.`;
  $("show-installed").setAttribute("aria-pressed", String(showInstalled));
  return showInstalled ? loadInstalled() : searchMods(0);
}

function showInstalledCount(count) {
  $("installed-count").textContent = count ? `(${count})` : "";
}

async function searchMods(page) {
  const number = ++modSearchNumber;
  const list = $("mod-list");
  if (page === 0) list.replaceChildren(...Array.from({ length: 5 }, () => el("div", { class: "skeleton" })));
  $("load-more").hidden = page === 0;
  $("load-more").disabled = true;
  const { buildId } = settings;
  try {
    const [result, installed] = await Promise.all([
      invoke("search_mods", { query: $("mod-search").value, buildId, page }),
      invoke("list_installed_mods", { buildId }),
    ]);
    if (number !== modSearchNumber) return;
    modPage = page;
    showInstalledCount(installed.length);
    const cards = result.mods.map(modCard);
    if (page === 0) {
      list.replaceChildren(...cards);
      if (!cards.length) list.append(el("div", { class: "empty" }, "Nothing found. Try another word."));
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
      list.replaceChildren(
        el("div", { class: "empty" }, errorText(error), el("button", { class: "btn", onclick: () => searchMods(0) }, "Try again")),
      );
    }
  } finally {
    if (number === modSearchNumber) $("load-more").disabled = false;
  }
}

function modCard(mod) {
  const icon = el("span", { class: "avatar mod-icon" });
  setPicture(icon, mod.iconUrl, mod.title);
  const action = el("div", { class: "mod-action" });
  showModAction(action, mod);
  return el(
    "article",
    { class: "mod" },
    icon,
    el(
      "div",
      { class: "mod-body" },
      el(
        "div",
        { class: "mod-title" },
        el("button", { title: "Open on modrinth.com", onclick: () => guard(() => invoke("open_link", { url: mod.pageUrl })) }, mod.title),
        el("span", {}, `by ${mod.author}`),
      ),
      el("p", {}, mod.description),
      el("span", { class: "mod-meta" }, `${compact.format(mod.downloads)} downloads`),
    ),
    action,
  );
}

function showModAction(box, mod) {
  if (mod.installed) {
    box.replaceChildren(el("div", { class: "installed-badge" }, "Installed ✓"));
    return;
  }
  const busy = installing.has(modKey(mod.projectId));
  box.replaceChildren(
    el("button", { class: "btn primary", disabled: busy, onclick: () => installMod(box, mod) }, busy ? "Installing..." : "Install"),
  );
}

async function installMod(box, mod) {
  const build = currentBuild();
  const key = modKey(mod.projectId, build.id);
  installing.add(key);
  showModAction(box, mod);
  try {
    const result = await invoke("install_mod", { projectId: mod.projectId, buildId: build.id });
    mod.installed = true;
    const extra = result.installed.length - 1;
    toast(extra > 0 ? `${mod.title} and ${extra} required mod${extra > 1 ? "s" : ""} added to ${build.name}.` : `${mod.title} added to ${build.name}.`);
    if (result.missing.length) toast(`Also needed, but not available for ${build.version}: ${result.missing.join(", ")}.`, true);
    const installed = await invoke("list_installed_mods", { buildId: build.id });
    if (settings.buildId === build.id) showInstalledCount(installed.length);
  } catch (error) {
    toast(errorText(error), true);
  } finally {
    installing.delete(key);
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
      const remove = el("button", { class: "btn" }, "Remove");
      remove.addEventListener("click", async () => {
        remove.disabled = true;
        await guard(async () => {
          await invoke("remove_mod", { projectId: mod.projectId, buildId: build.id });
          toast(`${mod.title} removed.`);
        });
        if (showInstalled) loadInstalled();
      });
      return el(
        "article",
        { class: "mod" },
        el("div", { class: "mod-body" }, el("strong", {}, mod.title), el("p", { class: "mod-meta" }, `${mod.versionNumber}, ${mod.fileName}`)),
        remove,
      );
    });
    $("mod-list").replaceChildren(...rows);
    if (!rows.length) $("mod-list").append(el("div", { class: "empty" }, `Nothing is installed in ${build.name} yet.`));
  });
}

$("mod-search").addEventListener("input", debounce(() => {
  showInstalled = false;
  refreshMods();
}, 350));
$("load-more").addEventListener("click", () => searchMods(modPage + 1));
$("show-installed").addEventListener("click", () => {
  showInstalled = !showInstalled;
  refreshMods();
});
$("open-mods-folder").addEventListener("click", () => openFolder(usesMods(currentBuild()) ? "mods" : "resourcepacks"));

// ---------------------------------------------------------------------------
// AI Assistant
// ---------------------------------------------------------------------------

let aiChat = store.read("ai-chat", []);
let aiBusy = false;
let aiSession = 0; // changes when the chat is cleared

const SUGGESTIONS = ["How do I craft a brewing stand?", "Which Fabric mods raise my FPS?", "Explain a simple redstone door"];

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
  const box = $("ai-messages");
  const nodes = aiChat.map((message) =>
    message.role === "assistant"
      ? el("div", { class: "message rich" }, ...markdown(message.content))
      : el("div", { class: "message mine" }, message.shown ?? message.content),
  );
  if (aiBusy) nodes.push(el("div", { class: "message typing", role: "status", "aria-label": "The AI is writing" }, el("i"), el("i"), el("i")));
  if (!nodes.length) {
    nodes.push(
      el(
        "div",
        { class: "empty" },
        el("p", {}, "Ask anything about Minecraft, in any language."),
        el("div", { class: "suggestions" }, ...SUGGESTIONS.map((text) => el("button", { class: "btn", onclick: () => askAi(text) }, text))),
      ),
    );
  }
  box.replaceChildren(...nodes);
  $("ai-send").disabled = aiBusy;
  $("ai-log").disabled = aiBusy;
  $("ai-clear").disabled = !aiChat.length;
  scrollDown(box);
}

/** `shown` is a shorter text for the chat window, used for long logs. */
async function askAi(content, shown) {
  if (aiBusy || !content.trim()) return false;
  if (!settings.groqApiKey) {
    toast("Add your free Groq API key in Settings first.", true);
    openTab("settings");
    $("set-groq-key").focus();
    return false;
  }
  const session = aiSession;
  const question = { role: "user", content: content.trim(), shown };
  aiChat.push(question);
  aiBusy = true;
  drawAiChat();
  try {
    await saving.catch(() => {});
    const messages = aiChat.map(({ role, content: text }) => ({ role, content: text }));
    const answer = await invoke("ask_ai", { messages });
    if (session === aiSession) aiChat.push({ role: "assistant", content: answer });
  } catch (error) {
    if (session === aiSession) {
      // Give the question back so that nothing has to be typed twice.
      aiChat = aiChat.filter((message) => message !== question);
      if (!shown && !$("ai-input").value) $("ai-input").value = question.content;
      toast(errorText(error), true);
    }
  } finally {
    if (session === aiSession) {
      aiBusy = false;
      aiChat = aiChat.slice(-40);
      store.write("ai-chat", aiChat);
      drawAiChat();
    }
  }
  return true;
}

function askAboutLog(log) {
  if (!log) {
    toast("There is no log to analyze.", true);
    return;
  }
  const build = currentBuild();
  const setup = build ? `Minecraft ${build.version}, ${loaderName(build)}` : "Minecraft";
  askAi(`Read this Minecraft log (${setup}). Tell me what went wrong and how to fix it.\n\n\`\`\`\n${log}\n\`\`\``, `Please check my last game log (${setup}).`);
}

$("ai-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (aiBusy) return;
  const text = $("ai-input").value;
  if (!text.trim()) return;
  if (settings.groqApiKey) $("ai-form").reset();
  askAi(text);
});
$("ai-log").addEventListener("click", () => guard(async () => askAboutLog(await invoke("read_game_log", { buildId: settings.buildId }))));
$("ai-clear").addEventListener("click", () => {
  aiSession++;
  aiChat = [];
  aiBusy = false;
  store.write("ai-chat", aiChat);
  drawAiChat();
});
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
let sentTo = new Set(); // players who have not answered my request yet
let openChat = null; // id of the friend whose chat is open
let chatMessages = [];
let chatLoad = 0;
let unread = {}; // friend id -> number of new messages
let channels = [];
let watchedIds = "";
let clockDifference = 0; // server time minus the time of this computer
let presenceTimer = null;
let registering = false;

/** Waits until the Supabase script from index.html is loaded. */
function supabaseReady() {
  if (window.supabase) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const failed = () => reject(new Error("The chat could not be loaded. Check your internet connection and try again."));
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
  if (/fetch|network/i.test(text)) return "No connection to Supabase. Check your internet and the Project URL.";
  if (/invalid login/i.test(text)) return "Wrong username or password.";
  if (/already registered/i.test(text) || error.code === "user_already_exists") return "This username is already taken.";
  if (/email not confirmed/i.test(text)) return "Turn off \"Confirm email\" in Supabase (Authentication, Email provider).";
  if (/api key|jwt/i.test(text)) return "Supabase does not accept the key. Check it in Settings.";
  if (error.code === "PGRST205" || error.code === "42P01") return "The database tables are missing. Run the SQL script in Supabase first.";
  if (error.code === "42501") return "You can only do this with players on your friends list.";
  if (error.status === 429) return "Too many tries. Wait a few minutes.";
  return text || "Supabase answered with an unknown error.";
}

function showFriendsView(name) {
  $("friends-setup").hidden = name !== "setup";
  $("auth-form").hidden = name !== "auth";
  $("social").hidden = name !== "social";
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
    const key = `${settings.supabaseUrl}|${settings.supabaseAnonKey}`;
    if (db && dbKey === key) return;
    await stopSocial();
    db = null;
    await supabaseReady();
    db = window.supabase.createClient(settings.supabaseUrl, settings.supabaseAnonKey);
    dbKey = key;
    const { session } = dataOf(await db.auth.getSession());
    if (session) await startSocial(session.user.id);
  })().finally(() => (connecting = null));
  return connecting;
}

async function openFriendsTab() {
  if (!settings.supabaseUrl || !settings.supabaseAnonKey) {
    showFriendsSetup("Add your Supabase Project URL and key in Settings to use friends and chat.", "Open Settings", () => openTab("settings"));
    return;
  }
  if (!me) showFriendsSetup("Connecting...", "Open Settings", () => openTab("settings"));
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
    showFriendsSetup(errorText(error), "Try again", () => openFriendsTab());
  }
}

// ----- Login and registration -----

function showAuthForm(register) {
  registering = register;
  $("auth-title").textContent = register ? "Create an account" : "Log in";
  $("auth-submit").textContent = register ? "Register" : "Log in";
  $("auth-switch").textContent = register ? "Already registered? Log in" : "No account yet? Register";
  $("auth-hint").hidden = !register;
  $("auth-password").autocomplete = register ? "new-password" : "current-password";
  $("auth-error").hidden = true;
  if (!$("auth-username").value) $("auth-username").value = settings.username;
  showFriendsView("auth");
}

/** Supabase needs an email address, so one is made from the username. It is never used. */
function loginEmail(username) {
  return `${username.toLowerCase()}@${new URL(settings.supabaseUrl).hostname}`;
}

$("auth-switch").addEventListener("click", () => showAuthForm(!registering));
$("auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const username = $("auth-username").value.trim();
  const password = $("auth-password").value;
  $("auth-error").hidden = true;
  $("auth-submit").disabled = true;
  try {
    if (!NAME_RULE.test(username)) throw new Error(NAME_HELP);
    const email = loginEmail(username);
    const { user, session } = dataOf(
      registering
        ? await db.auth.signUp({ email, password, options: { data: { username } } })
        : await db.auth.signInWithPassword({ email, password }),
    );
    if (!session) throw new Error(friendlyDbError({ message: "email not confirmed" }));
    await startSocial(user.id);
    $("auth-password").value = "";
    showFriendsView("social");
  } catch (error) {
    $("auth-error").textContent = errorText(error);
    $("auth-error").hidden = false;
  } finally {
    $("auth-submit").disabled = false;
  }
});

$("sign-out").addEventListener("click", () =>
  guard(async () => {
    await stopSocial();
    await db.auth.signOut({ scope: "local" });
    showAuthForm(false);
  }),
);

// ----- Start and stop -----

async function startSocial(userId) {
  const profile = dataOf(await db.from("profiles").select("*").eq("id", userId).maybeSingle());
  if (!profile) throw new Error("Your profile is missing. Run the SQL script in Supabase and register again.");
  me = profile;
  $("me-name").textContent = me.username;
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
    } catch {
      /* the next try is in a minute */
    }
  }, HEARTBEAT_MS);
  showMyStatus();
}

async function stopSocial() {
  clearInterval(presenceTimer);
  if (me) await setPresence("offline");
  me = null;
  friends = [];
  incoming = [];
  sentTo = new Set();
  openChat = null;
  chatMessages = [];
  unread = {};
  watchedIds = "";
  channels = [];
  await db?.removeAllChannels();
  $("chat-window").hidden = true;
  $("chat-empty").hidden = false;
  $("user-search").value = "";
  $("user-results").hidden = true;
  showBadge();
  showMyStatus();
}

// ----- My status -----

function showMyStatus() {
  const playing = launchState === "playing";
  $("profile-dot").className = `dot ${playing ? "playing" : me ? "online" : ""}`;
  $("profile-status").textContent = playing ? "Playing" : me ? "Online" : "Offline mode";
}

async function setPresence(state) {
  if (!db || !me) return;
  const playing = launchState === "playing";
  const status = state ?? (playing ? "playing" : "online");
  const { data } = await db
    .from("profiles")
    .update({ status, playing_version: status === "playing" ? playingVersion : null, updated_at: new Date(Date.now() + clockDifference).toISOString() })
    .eq("id", me.id)
    .select("updated_at")
    .maybeSingle();
  // The database writes its own time; this corrects a wrong clock on this computer.
  if (data) clockDifference = Date.parse(data.updated_at) - Date.now();
}

function updatePresence() {
  showMyStatus();
  setPresence().catch(() => {});
}

function statusOf(profile) {
  const silent = Date.now() + clockDifference - Date.parse(profile.updated_at) > OFFLINE_AFTER_MS;
  if (silent || profile.status === "offline") return { dot: "", text: "Offline" };
  if (profile.status === "playing") return { dot: "playing", text: `Playing Minecraft ${profile.playing_version ?? ""}`.trim() };
  return { dot: "online", text: "Online" };
}

function statusLine(profile) {
  const status = statusOf(profile);
  return [el("i", { class: `dot ${status.dot}` }), el("span", {}, status.text)];
}

// ----- Friends list and requests -----

async function loadPeople() {
  if (!me) return;
  const myId = me.id;
  const rows = dataOf(await db.from("friendships").select("id, sender_id, receiver_id, status").or(`sender_id.eq.${myId},receiver_id.eq.${myId}`));
  const otherId = (row) => (row.sender_id === myId ? row.receiver_id : row.sender_id);
  const ids = rows.map(otherId);
  const profiles = ids.length ? dataOf(await db.from("profiles").select("*").in("id", ids)) : [];
  if (me?.id !== myId) return; // logged out in the meantime
  const byId = new Map(profiles.map((profile) => [profile.id, profile]));
  const entry = (row) => ({ friendshipId: row.id, profile: byId.get(otherId(row)) });
  const known = rows.filter((row) => byId.has(otherId(row)));
  friends = known.filter((row) => row.status === "accepted").map(entry);
  incoming = known.filter((row) => row.status === "pending" && row.receiver_id === myId).map(entry);
  sentTo = new Set(known.filter((row) => row.status === "pending" && row.sender_id === myId).map(otherId));
  if (openChat && !friends.some((friend) => friend.profile.id === openChat)) closeChat();
  if (channels.length) watchFriends();
  drawPeople();
}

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
    })
    .subscribe();
  channel.isFriendStatus = true;
  channels.push(channel);
}

function drawPeople() {
  if (!me) return;
  $("requests").hidden = !incoming.length;
  $("requests").replaceChildren(
    el("h2", {}, "Friend requests"),
    ...incoming.map(({ friendshipId, profile }) =>
      el(
        "div",
        { class: "person" },
        avatar(profile.username),
        el(
          "div",
          {},
          el("strong", {}, profile.username),
          el(
            "div",
            { class: "person-actions" },
            el("button", { class: "link", onclick: () => acceptRequest(friendshipId, profile.username) }, "Accept"),
            el("button", { class: "link danger", onclick: () => deleteFriendship(friendshipId) }, "Decline"),
          ),
        ),
      ),
    ),
  );

  const order = (friend) => (statusOf(friend.profile).dot ? 0 : 1);
  const sorted = [...friends].sort((a, b) => order(a) - order(b) || a.profile.username.localeCompare(b.profile.username));
  const rows = sorted.map(({ profile }) => {
    const row = el(
      "button",
      { class: "person", onclick: () => startChat(profile.id) },
      avatar(profile.username),
      el("div", {}, el("strong", {}, profile.username), el("span", { class: "status" }, ...statusLine(profile))),
      unread[profile.id] ? el("span", { class: "badge" }, String(unread[profile.id])) : null,
    );
    if (profile.id === openChat) row.setAttribute("aria-current", "true");
    return row;
  });
  $("friend-list").replaceChildren(...rows);
  if (!rows.length) $("friend-list").append(el("div", { class: "empty" }, "No friends yet. Find a player above and send a request."));

  const partner = friends.find((friend) => friend.profile.id === openChat);
  if (partner) $("chat-status").replaceChildren(...statusLine(partner.profile));
  showBadge();
}

function showBadge() {
  const count = incoming.length + Object.values(unread).reduce((sum, value) => sum + value, 0);
  $("friends-badge").hidden = !count;
  $("friends-badge").textContent = count > 99 ? "99+" : String(count);
}

const acceptRequest = (id, name) =>
  guard(async () => {
    dataOf(await db.from("friendships").update({ status: "accepted" }).eq("id", id));
    toast(`${name} is now your friend.`);
    await loadPeople();
  });

const deleteFriendship = (id) =>
  guard(async () => {
    dataOf(await db.from("friendships").delete().eq("id", id));
    await loadPeople();
  });

let userSearchNumber = 0;

async function searchUsers() {
  const number = ++userSearchNumber;
  const text = $("user-search").value.trim();
  const box = $("user-results");
  if (!/^\w{2,16}$/.test(text)) {
    box.hidden = !text;
    box.replaceChildren(el("div", { class: "empty" }, "Type at least 2 letters of the username."));
    return;
  }
  await guard(async () => {
    const pattern = `%${text.replaceAll("_", "\\_")}%`;
    const found = dataOf(await db.from("profiles").select("*").ilike("username", pattern).neq("id", me.id).order("username").limit(10));
    if (number !== userSearchNumber) return;
    box.hidden = false;
    box.replaceChildren(
      ...found.map((profile) => el("div", { class: "person" }, avatar(profile.username), el("div", {}, el("strong", {}, profile.username)), userAction(profile))),
    );
    if (!found.length) box.append(el("div", { class: "empty" }, "No player with this name."));
  });
}

function userAction(profile) {
  if (friends.some((friend) => friend.profile.id === profile.id)) return el("span", { class: "hint" }, "Friend");
  if (sentTo.has(profile.id)) return el("span", { class: "hint" }, "Sent");
  const request = incoming.find((item) => item.profile.id === profile.id);
  const button = el("button", { class: "link" }, request ? "Accept" : "Add");
  button.addEventListener("click", async () => {
    button.disabled = true;
    if (request) await acceptRequest(request.friendshipId, profile.username);
    else {
      await guard(async () => {
        const { error } = await db.from("friendships").insert({ sender_id: me.id, receiver_id: profile.id });
        // 23505: the other player sent a request at the same moment.
        if (error && error.code !== "23505") throw new Error(friendlyDbError(error));
        toast(error ? "There already is a request between you two." : `Request sent to ${profile.username}.`);
        await loadPeople();
      });
    }
    button.replaceWith(userAction(profile));
  });
  return button;
}
$("user-search").addEventListener("input", debounce(searchUsers, 350));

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
  $("chat-window").hidden = true;
  $("chat-empty").hidden = false;
}

function startChat(friendId) {
  const friend = friends.find((item) => item.profile.id === friendId);
  if (!friend) return;
  if (openChat !== friendId) {
    openChat = friendId;
    chatMessages = [];
    $("chat-form").reset();
    $("chat-messages").replaceChildren(el("div", { class: "empty" }, "Loading messages..."));
  }
  $("chat-name").textContent = friend.profile.username;
  setPicture($("chat-avatar"), headUrl(friend.profile.username), friend.profile.username);
  $("chat-empty").hidden = true;
  $("chat-window").hidden = false;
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
const dayName = new Intl.DateTimeFormat("en", { day: "numeric", month: "long", year: "numeric" });

function drawChat() {
  let lastDay = "";
  const nodes = [];
  for (const message of chatMessages) {
    const date = new Date(message.created_at);
    const day = dayName.format(date);
    if (day !== lastDay) nodes.push(el("div", { class: "day" }, day));
    lastDay = day;
    nodes.push(
      el("div", { class: message.sender_id === me.id ? "message mine" : "message" }, message.content, el("time", { dateTime: message.created_at }, clockTime.format(date))),
    );
  }
  if (!nodes.length) nodes.push(el("div", { class: "empty" }, "No messages yet. Say hello!"));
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
$("chat-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const content = $("chat-input").value.trim();
  const friendId = openChat;
  if (!content || !friendId || sendingMessage) return;
  sendingMessage = true;
  await guard(async () => {
    const message = dataOf(await db.from("messages").insert({ sender_id: me.id, receiver_id: friendId, content }).select().single());
    if (openChat === friendId) {
      $("chat-form").reset();
      addMessage(message);
    }
  });
  sendingMessage = false;
});
setupComposer($("chat-input"), $("chat-form"));

// The first click asks, the second one removes the friend.
let removeTimer = null;
function resetRemoveButton() {
  clearTimeout(removeTimer);
  removeTimer = null;
  $("remove-friend").textContent = "Remove friend";
}
$("remove-friend").addEventListener("click", () => {
  if (!removeTimer) {
    $("remove-friend").textContent = "Click again to remove";
    removeTimer = setTimeout(resetRemoveButton, 3000);
    return;
  }
  resetRemoveButton();
  const friend = friends.find((item) => item.profile.id === openChat);
  if (friend) deleteFriendship(friend.friendshipId);
});

// ---------------------------------------------------------------------------
// Settings tab
// ---------------------------------------------------------------------------

const SETTING_FIELDS = {
  "set-groq-key": "groqApiKey",
  "set-groq-model": "groqModel",
  "set-supabase-url": "supabaseUrl",
  "set-supabase-key": "supabaseAnonKey",
  "set-java": "javaPath",
};

function showRam() {
  $("ram-value").textContent = `${$("ram").value} MB`;
}
$("ram").addEventListener("input", showRam);

function fillSettingsForm() {
  $("ram").value = settings.ramMb;
  showRam();
  for (const [id, name] of Object.entries(SETTING_FIELDS)) $(id).value = settings[name];
}

/** Secret keys give full access to the database and must never be used here. */
function isSecretSupabaseKey(key) {
  if (key.startsWith("sb_secret_")) return true;
  try {
    return JSON.parse(atob(key.split(".")[1].replaceAll("-", "+").replaceAll("_", "/"))).role === "service_role";
  } catch {
    return false;
  }
}

$("settings-form").addEventListener("submit", (event) => {
  event.preventDefault();
  guard(async () => {
    const changes = { ramMb: Number($("ram").value) };
    for (const [id, name] of Object.entries(SETTING_FIELDS)) changes[name] = $(id).value.trim();
    if (isSecretSupabaseKey(changes.supabaseAnonKey)) {
      throw new Error("This is the secret Supabase key. Use the anon / publishable key instead.");
    }
    if (changes.supabaseUrl) {
      const url = URL.canParse(changes.supabaseUrl) ? new URL(changes.supabaseUrl) : null;
      if (url?.protocol !== "https:" || !url.hostname.endsWith(".supabase.co")) {
        throw new Error("The Supabase URL must look like https://your-project.supabase.co");
      }
      changes.supabaseUrl = url.origin;
    }
    const saved = await saveSettings(changes);
    for (const name of Object.values(SETTING_FIELDS)) settings[name] = saved[name];
    fillSettingsForm();
    toast("Settings saved.");
  });
});
$("open-root").addEventListener("click", () => openFolder("root"));

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

async function start() {
  settings = await invoke("get_settings");
  await loadBuilds();
  $("nickname").value = settings.username;
  setPicture($("profile-avatar"), headUrl(settings.username), settings.username);
  await showNickname(settings.username);
  drawAiChat();
  openTab("play");

  await Promise.all([
    listen("launch-status", (event) => showLaunchStatus(event.payload)),
    listen("launch-progress", (event) => showDownload(event.payload)),
    listen("game-exited", (event) => gameExited(event.payload)),
  ]);
  showLaunchStatus(await invoke("get_launch_status"));

  loadVersions().catch(() => {}); // the "New build" window tries again if this fails

  // Go online in the background if the player was logged in before.
  if (settings.supabaseUrl && settings.supabaseAnonKey) connectFriends().catch(() => {});
}

guard(start);
