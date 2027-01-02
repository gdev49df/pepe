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
  // A port found by itself is useless after the world is closed.
  if (gameState.lanPort && !state.lanPort) $("room-port").value = "";
  gameState = state;
  // A closed world closes its room.
  if (room?.host && !state.lanPort) leaveRoom("Мир закрыт, комната тоже.");
  drawRooms();
  if (openedLan && !room) {
    if (roomArmed || store.read("room-auto", false)) {
      openRoomsTab();
      createRoom();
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
      opensProfile(el("div", { class: "now-item" }, playerPicture(profile), el("span", {}, el("strong", {}, nickOf(profile)), statusOf(profile).text), joinButton(profile)), profile.id),
    ),
  );
  if (!active.length) $("friends-now").append(el("p", { class: "hint" }, "Никто из друзей сейчас не играет."));
  drawHomeFriends();
  drawRoomFriends();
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
  $("home-online").textContent = `${list.filter((item) => item.status.kind).length} Онлайн`;
  box.replaceChildren(
    ...list.map(({ profile, status }) => {
      const server = status.kind === "playing" && status.text.startsWith("Играет на ") ? status.text.slice("Играет на ".length) : "";
      const text = server || (status.kind ? status.text : "Не в сети");
      const row = el(
        "div",
        { class: `home-friend ${server ? "on-server" : ""}` },
        playerPicture(profile),
        el("strong", { title: profile.username }, nickOf(profile)),
        el("small", { title: text }, text),
        joinButton(profile),
      );
      return opensProfile(row, profile.id);
    }),
  );
  if (!list.length) box.append(el("p", { class: "hint" }, "Добавьте друзей на вкладке «Друзья»."));
}

// ---------------------------------------------------------------------------
// Rooms
// ---------------------------------------------------------------------------

let roomBusy = false;
let roomArmed = false; // the room is made as soon as the world is open

/** The port that leads to the joined world, for the build that fits it. */
const roomPort = (buildId) => (room && !room.host && room.buildId === buildId ? room.port : null);
const inviteText = () => `Комната «${room.name}», код ${room.code}`;

function openRoomsTab() {
  if (!$("room-name").value) $("room-name").value = store.read("room-name", `Мир ${settings.username}`);
  drawRooms();
  // The list of friends needs the account; without one the page still works.
  if (!me) connectFriends().then(drawRoomFriends, () => {});
}

function roomLaunchChanged() {
  if (launchState === "idle") roomArmed = false;
  drawRooms();
}

function drawRooms() {
  const host = Boolean(room?.host);
  $("rooms-badge").hidden = !room;
  $("room-active").hidden = !room;
  $("room-active").classList.toggle("wide", !host);
  $("room-invite").hidden = !host;
  $("room-create").hidden = Boolean(room);
  $("room-enter").hidden = Boolean(room);
  $("room-public").checked = store.read("room-public", false);
  $("room-auto").checked = store.read("room-auto", false);
  drawRoomFriends();
  drawRecentRooms();
  drawRoomSteps();
  if (!room) return;
  $("room-title").textContent = room.name;
  $("room-players").textContent = host ? (room.players ? `Гостей: ${room.players}` : "Комната открыта, ждём гостей") : "Вы в комнате";
  $("room-code").firstElementChild.textContent = room.code;
  $("room-help").textContent = host
    ? "Комната работает, пока открыт мир. Лаунчер можно свернуть к часам."
    : `Игра сама зайдёт в мир. Если не зашла: «Сетевая игра», адрес 127.0.0.1:${room.port}.`;
  $("room-copy").hidden = !host;
  $("room-play").hidden = host || launchState !== "idle";
  $("room-leave").textContent = host ? "Закрыть комнату" : "Выйти из комнаты";
}

/** What is done on the way to an own room, and what the button does next. */
function drawRoomSteps() {
  const playing = launchState === "playing";
  const lan = Boolean(gameState.lanPort);
  $("room-step-game").classList.toggle("done", playing);
  $("room-step-lan").classList.toggle("done", lan);
  $("room-lan").textContent = lan ? `Мир открыт для сети (порт ${gameState.lanPort})` : "В мире нажмите Esc → «Открыть для сети»";
  if (lan) $("room-port").value = String(gameState.lanPort);
  const ready = lan || Number($("room-port").value) >= 1024;
  const button = $("room-create-button");
  button.disabled = roomBusy;
  button.classList.toggle("primary", !roomArmed);
  button.textContent = roomArmed ? "Жду мир... Отменить" : ready ? "Создать комнату" : playing ? "Создать, когда мир откроется" : "Запустить игру и создать комнату";
}

async function createRoom() {
  if (roomBusy || room) return;
  roomBusy = true;
  drawRoomSteps();
  await guard(async () => {
    const port = gameState.lanPort || Number($("room-port").value);
    if (!(port >= 1024 && port <= 65535)) throw new Error("Сначала откройте мир для сети: Esc → «Открыть для сети».");
    const buildId = playedBuild || settings.buildId;
    const name = $("room-name").value.trim() || `Мир ${settings.username}`;
    store.write("room-name", name);
    const manifest = await invoke("room_manifest", { buildId });
    const made = await invoke("create_room", { name, port, public: $("room-public").checked, manifest });
    room = { host: true, code: made.code, name, players: 0 };
    toast(`Комната открыта, код ${made.code}.`);
  });
  roomBusy = false;
  roomArmed = false;
  // The port belonged to this world only.
  $("room-port").value = "";
  drawRooms();
  updatePresence();
}

$("room-create").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (roomBusy) return;
  if (roomArmed) roomArmed = false;
  else if (gameState.lanPort || Number($("room-port").value) >= 1024) return createRoom();
  else {
    roomArmed = true;
    if (launchState === "idle") {
      drawRoomSteps();
      await launch();
      // Nothing was started: no build yet, or an error that is already shown.
      if (launchState === "idle") roomArmed = false;
    }
  }
  drawRoomSteps();
});
$("room-port").addEventListener("input", drawRoomSteps);

// ----- Friends on this page -----

const roomRow = (profile, text, button) =>
  el("div", { class: "room-row" }, playerPicture(profile), el("span", {}, el("strong", {}, profile.username), el("small", {}, text)), button);

/** Rooms of friends before a room is open; whom to invite after that. */
function drawRoomFriends() {
  const login = () => [el("p", { class: "hint" }, "Войдите в аккаунт, и комнаты друзей появятся здесь."), el("button", { type: "button", class: "btn", onclick: () => openTab("friends") }, "Войти в аккаунт")];
  if (room?.host) {
    const online = friends.filter((friend) => statusOf(friend.profile).kind);
    $("room-invite-list").replaceChildren(
      ...(me ? online.map(({ profile }) => roomRow(profile, statusOf(profile).text, inviteButton(profile))) : login()),
      ...(me && !online.length ? [el("p", { class: "hint" }, "Друзей сейчас нет в сети. Скопируйте приглашение и отправьте его в любом мессенджере.")] : []),
    );
    return;
  }
  const open = friends.filter((friend) => friend.profile.room_code && statusOf(friend.profile).kind);
  $("room-friends").replaceChildren(
    ...(me ? open.map(({ profile }) => roomRow(profile, statusOf(profile).text, joinButton(profile))) : login()),
    ...(me && !open.length ? [el("p", { class: "hint" }, "Открытых комнат пока нет. Когда друг создаст комнату, она появится здесь.")] : []),
  );
}

function inviteButton(profile) {
  const invited = room.invited?.includes(profile.id);
  const button = el("button", { type: "button", class: "btn install" }, invited ? "Позвали" : "Позвать");
  button.disabled = Boolean(invited);
  button.onclick = () => {
    button.disabled = true;
    guard(async () => {
      dataOf(await db.from("messages").insert({ sender_id: me.id, receiver_id: profile.id, content: inviteText() }));
      room.invited = [...(room.invited ?? []), profile.id];
      toast(`Приглашение отправлено: ${profile.username}.`);
    }).finally(() => drawRoomFriends());
  };
  return button;
}

$("room-join").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = $("room-query").value.trim();
  // A whole invitation can be pasted, not only the code.
  const query = text.match(/код ([A-Z0-9]{8})(?![A-Z0-9])/i)?.[1] ?? text.slice(0, 32);
  if (query) guard(() => askToJoin(query));
});
// A pasted code or invitation needs no extra click.
$("room-query").addEventListener("paste", () =>
  setTimeout(() => {
    if (/(^|код )[A-Z0-9]{8}$/i.test($("room-query").value.trim())) $("room-join").requestSubmit();
  }),
);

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
    $("sync-yes").textContent = plan.download.length ? "Докачать и играть" : "Играть";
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
    room = { host: false, code: found.code, name: found.name, port: joined.port, buildId, players: 0 };
    const others = store.read("recent-rooms", []).filter((item) => item.name !== found.name);
    store.write("recent-rooms", [{ code: found.code, name: found.name }, ...others].slice(0, 4));
    await loadBuilds();
    selectBuild(buildId);
    $("sync-dialog").close();
    $("room-query").value = "";
    openRoomsTab();
    openTab("play");
    updatePresence();
    toast(`Запускаю игру, она сама зайдёт в «${found.name}».`);
    launch();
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
    ...(recent.length ? [el("span", { class: "hint" }, "Недавние:")] : []),
    ...recent.map((item) => el("button", { type: "button", class: "btn", onclick: () => guard(() => askToJoin(item.code)) }, item.name)),
  );
}

for (const name of ["room-public", "room-auto"]) $(name).addEventListener("change", () => store.write(name, $(name).checked));

$("room-copy").addEventListener("click", () => copyText(inviteText(), "Приглашение скопировано. Отправьте его другу."));
$("room-play").addEventListener("click", () => {
  selectBuild(room.buildId);
  openTab("play");
  launch();
});
$("room-leave").addEventListener("click", () => guard(() => leaveRoom()));
$("room-code").addEventListener("click", () => copyText(room.code, "Код комнаты скопирован."));

guard(start);
