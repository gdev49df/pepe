"use strict";
// ExLauncher: rooms and "who plays now". Loaded last.

// ---------------------------------------------------------------------------
// What I am doing
// ---------------------------------------------------------------------------

let gameState = { kind: "", server: "", lanPort: 0 };
/** {host, code, name, players, port} of the open or joined room */
let room = null;
let socialExtras = true; // false until supabase/rooms.sql has been run

/** Addresses of a home network are not shown to friends. */
const isLocalAddress = (server) => /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(server);

/** The text friends see under the name. */
function myActivity() {
  if (!settings.shareActivity) return "";
  if (room) return `${room.host ? "Открыл комнату" : "В комнате"} «${room.name}»`;
  if (launchState !== "playing") return "";
  if (gameState.kind === "server") return isLocalAddress(gameState.server) ? "Играет в локальной сети" : `Играет на ${gameState.server}`;
  if (gameState.kind === "single") return "В одиночном мире";
  return `В игре · ${playingVersion}`;
}

async function sendActivity() {
  if (!db || !me || !socialExtras) return;
  const code = room?.host && settings.shareActivity ? room.code : null;
  const { error } = await db.from("profiles").update({ activity: myActivity().slice(0, 80) || null, room_code: code }).eq("id", me.id);
  // 42703 / PGRST204: the columns do not exist yet.
  if (error && ["42703", "PGRST204", "42501"].includes(error.code)) socialExtras = false;
}

function gameStateChanged(state) {
  const openedLan = state.lanPort && state.lanPort !== gameState.lanPort;
  gameState = state;
  // A closed world closes its room.
  if (room?.host && !state.lanPort) leaveRoom("Мир закрыт, комната тоже.");
  drawRooms();
  if (openedLan && !room) {
    if (store.read("room-auto", false)) {
      openRoomsTab();
      $("room-create").requestSubmit();
    } else toast("Мир открыт для сети. Можно создать комнату.");
  }
  updatePresence();
}

// ---------------------------------------------------------------------------
// Friends: who plays now and the join button
// ---------------------------------------------------------------------------

function joinButton(profile) {
  if (!profile.room_code || statusOf(profile).kind === "") return null;
  return el("button", { class: "btn install", onclick: () => guard(() => askToJoin(profile.room_code)) }, "Присоединиться");
}

function drawFriendsNow() {
  const active = friends.filter((friend) => {
    const kind = statusOf(friend.profile).kind;
    return kind === "playing" || (kind && friend.profile.room_code);
  });
  $("friends-now").replaceChildren(
    ...active.map(({ profile }) =>
      el("div", { class: "now-item" }, playerPicture(profile), el("span", {}, el("strong", {}, profile.username), statusOf(profile).text), joinButton(profile)),
    ),
  );
  if (!active.length) $("friends-now").append(el("p", { class: "hint" }, "Никто из друзей сейчас не играет."));
  drawHomeFriends();
}

/** The panel on the home page: the nickname and the server a friend plays on. */
function drawHomeFriends() {
  const box = $("home-friends");
  $("home-online").textContent = "";
  if (!me) {
    box.replaceChildren(
      el("p", { class: "hint" }, "Войдите в аккаунт, чтобы видеть друзей."),
      el("button", { class: "btn", onclick: () => openTab("friends") }, "Войти"),
    );
    return;
  }
  const list = friends.map((friend) => ({ profile: friend.profile, status: statusOf(friend.profile) }));
  list.sort((a, b) => (a.status.kind ? 0 : 1) - (b.status.kind ? 0 : 1) || a.profile.username.localeCompare(b.profile.username));
  const online = list.filter((item) => item.status.kind).length;
  if (online) $("home-online").textContent = `${online} в сети`;
  box.replaceChildren(
    ...list.map(({ profile, status }) => {
      const server = status.kind === "playing" && status.text.startsWith("Играет на ") ? status.text.slice("Играет на ".length) : "";
      const text = server || (status.kind ? status.text : "Не в сети");
      return el(
        "div",
        { class: `home-friend ${server ? "on-server" : ""}` },
        playerPicture(profile),
        el("span", {}, el("strong", {}, profile.username), el("small", { title: text }, text)),
        joinButton(profile),
      );
    }),
  );
  if (!list.length) box.append(el("p", { class: "hint" }, "Добавьте друзей на вкладке «Друзья»."));
}

// ---------------------------------------------------------------------------
// Rooms
// ---------------------------------------------------------------------------

let roomBusy = false;

function openRoomsTab() {
  if (!$("room-name").value) $("room-name").value = store.read("room-name", `Мир ${settings.username}`);
  drawRooms();
}

function drawRooms() {
  $("rooms-badge").hidden = !room;
  $("room-active").hidden = !room;
  $("room-create").hidden = Boolean(room);
  $("room-join").hidden = Boolean(room);
  $("room-public").checked = store.read("room-public", false);
  $("room-auto").checked = store.read("room-auto", false);
  $("room-lan-dot").className = `dot ${gameState.lanPort ? "online" : ""}`;
  drawRecentRooms();
  if (gameState.lanPort) $("room-port").value = String(gameState.lanPort);
  $("room-lan").textContent = gameState.lanPort
    ? `Мир открыт для сети (порт ${gameState.lanPort}).`
    : "Откройте мир в игре, нажмите Esc → «Открыть для сети».";
  if (!room) return;
  $("room-title").textContent = room.name;
  $("room-players").textContent = room.host ? `Гостей: ${room.players}` : "";
  $("room-code").firstElementChild.textContent = room.code;
  $("room-help").textContent = room.host
    ? "Отправьте код другу. Комната работает, пока открыт мир. Лаунчер можно свернуть к часам."
    : `Откройте «Сетевую игру»: мир появится внизу списка. Если нет, добавьте адрес 127.0.0.1:${room.port}.`;
  $("room-leave").textContent = room.host ? "Закрыть комнату" : "Выйти из комнаты";
}

$("room-create").addEventListener("submit", (event) => {
  event.preventDefault();
  if (roomBusy) return;
  roomBusy = true;
  $("room-create-button").disabled = true;
  guard(async () => {
    const port = Number($("room-port").value);
    if (!(port >= 1024 && port <= 65535)) throw new Error("Сначала откройте мир для сети: Esc → «Открыть для сети».");
    const buildId = playedBuild || settings.buildId;
    const name = $("room-name").value.trim();
    store.write("room-name", name);
    const manifest = await invoke("room_manifest", { buildId });
    const made = await invoke("create_room", { name, port, public: $("room-public").checked, manifest });
    room = { host: true, code: made.code, name, players: 0 };
    drawRooms();
    updatePresence();
  }).finally(() => {
    roomBusy = false;
    $("room-create-button").disabled = false;
  });
});

$("room-join").addEventListener("submit", (event) => {
  event.preventDefault();
  const query = $("room-query").value.trim();
  if (query) guard(() => askToJoin(query));
});

/** Shows what has to be downloaded and joins after one click. */
async function askToJoin(query) {
  if (roomBusy) return;
  if (launchState !== "idle") throw new Error("Сначала закройте Minecraft: моды комнаты подключаются при запуске.");
  roomBusy = true;
  $("room-join-button").disabled = true;
  try {
    const found = await invoke("find_room", { query });
    const plan = await invoke("plan_room_sync", { manifest: found.manifest, roomName: found.name });
    const lines = [
      `${LOADER_NAMES[found.loader] ?? found.loader} ${found.version} · хост ${found.host}`,
      plan.buildId ? `Сборка: ${plan.buildName}` : "Будет создана новая сборка.",
      plan.download.length ? `Докачать (${plan.download.length}): ${plan.download.join(", ")}` : "Все моды уже есть.",
      plan.disable.length ? `Отключить другие версии: ${plan.disable.join(", ")}` : "",
      plan.unavailable.length ? `Нет на Modrinth, возьмите у хоста: ${plan.unavailable.join(", ")}` : "",
    ];
    $("sync-title").textContent = `Комната «${found.name}»`;
    $("sync-text").textContent = lines.filter(Boolean).join("\n");
    $("sync-yes").textContent = plan.download.length ? "Докачать и войти" : "Войти";
    $("sync-yes").onclick = () => joinRoom(found);
    $("sync-dialog").showModal();
  } finally {
    roomBusy = false;
    $("room-join-button").disabled = false;
  }
}

async function joinRoom(found) {
  $("sync-yes").disabled = true;
  $("sync-yes").textContent = "Готовлю...";
  await guard(async () => {
    if (room) await leaveRoom();
    const buildId = await invoke("sync_room", { manifest: found.manifest, roomName: found.name });
    const joined = await invoke("join_room", { code: found.code, name: found.name });
    room = { host: false, code: found.code, name: found.name, port: joined.port, players: 0 };
    const others = store.read("recent-rooms", []).filter((item) => item.name !== found.name);
    store.write("recent-rooms", [{ code: found.code, name: found.name }, ...others].slice(0, 4));
    await loadBuilds();
    selectBuild(buildId);
    $("sync-dialog").close();
    openTab("play");
    updatePresence();
    toast("Подключено. Нажмите «Играть», потом откройте «Сетевую игру».");
  });
  $("sync-yes").disabled = false;
}

async function leaveRoom(message) {
  room = null;
  await invoke("leave_room");
  drawRooms();
  updatePresence();
  if (message) toast(message);
}

function roomPlayers(count) {
  if (!room?.host) return;
  room.players = count;
  drawRooms();
}

function roomClosed() {
  if (room) guard(() => leaveRoom("Комната закрыта или связь с ней потеряна."));
}

function drawRecentRooms() {
  const recent = store.read("recent-rooms", []);
  $("room-recent").replaceChildren(
    ...(recent.length ? [el("p", { class: "hint" }, "Недавние")] : []),
    ...recent.map((item) => el("button", { type: "button", class: "btn", onclick: () => guard(() => askToJoin(item.code)) }, item.name)),
  );
}

for (const name of ["room-public", "room-auto"]) $(name).addEventListener("change", () => store.write(name, $(name).checked));

$("room-leave").addEventListener("click", () => guard(() => leaveRoom()));
$("room-code").addEventListener("click", () => copyText(room.code, "Код комнаты скопирован."));

guard(start);
