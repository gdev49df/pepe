"use strict";
// ExLauncher: a build sent to a friend in the chat, with its mods and an install button.

const BUILD_TAG = /\s*\[build:([0-9a-f-]{36})\]$/;
const SHOWN_MODS = 4;
const sharedBuilds = new Map(); // id -> row, or null if it cannot be read

/** The text of a message without the technical tag. */
const plainText = (content) => content.replace(BUILD_TAG, "");

async function shareBuild() {
  const build = currentBuild();
  if (!build) return toast("Сначала создайте сборку.");
  if (!openChat) return;
  const button = $("chat-build");
  button.disabled = true;
  try {
    const manifest = await invoke("room_manifest", { buildId: build.id });
    const row = dataOf(await db.from("shared_builds").insert({ name: build.name, manifest }).select().single());
    sharedBuilds.set(row.id, row);
    await sendMessage(`📦 Сборка «${build.name.slice(0, 64)}» [build:${row.id}]`);
  } finally {
    button.disabled = false;
  }
}

async function loadShared(id) {
  if (sharedBuilds.has(id)) return;
  sharedBuilds.set(id, undefined); // loading
  const { data, error } = await db.from("shared_builds").select("*").eq("id", id).maybeSingle();
  // A failed request may be tried again when the chat is drawn the next time.
  if (error) return void sharedBuilds.delete(id);
  sharedBuilds.set(id, data ?? null);
  drawChat();
}

async function installShared(row, button) {
  button.disabled = true;
  button.textContent = "Устанавливаю...";
  try {
    const made = await invoke("install_shared", { manifest: row.manifest, name: row.name });
    await loadBuilds();
    selectBuild(made.buildId);
    toast(made.missing.length ? `Сборка установлена. Нет на Modrinth: ${made.missing.join(", ")}` : `Сборка «${row.name}» установлена.`);
    button.textContent = "Установлено";
  } catch (error) {
    button.disabled = false;
    button.textContent = "Установить";
    throw error;
  }
}

/** The card of a shared build inside a message. */
function buildMessage(message, id) {
  const row = sharedBuilds.get(id);
  if (row === undefined) loadShared(id).catch(() => {});
  if (!row) return [el("strong", {}, plainText(message.content)), el("span", { class: "hint" }, row === null ? "Сборка больше не доступна." : "Загружаю...")];
  const mods = Array.isArray(row.manifest?.mods) ? row.manifest.mods : [];
  const rest = mods.length - SHOWN_MODS;
  return [
    el(
      "div",
      { class: "shared-build" },
      el("strong", {}, `📦 ${row.name}`),
      el("small", {}, `${LOADER_NAMES[row.manifest.loader] ?? row.manifest.loader} ${row.manifest.version} · ${mods.length ? `модов: ${mods.length}` : "без модов"}`),
      mods.length ? el("ul", {}, ...mods.slice(0, SHOWN_MODS).map((mod) => el("li", {}, String(mod.title).slice(0, 40))), rest > 0 ? el("li", { class: "more" }, `и ещё ${rest}`) : null) : null,
      message.sender_id === me.id ? null : el("button", { type: "button", class: "btn primary", onclick: (event) => guard(() => installShared(row, event.currentTarget)) }, "Установить"),
    ),
  ];
}
