// Rooms of ExLauncher. The worker only passes the bytes of the game between
// the host and the guests; it cannot see the world or change it.
//
// "Room"  - one Durable Object per room code.
// "Lobby" - one Durable Object that knows the names of all open rooms.

import { DurableObject } from "cloudflare:workers";

const MAX_GUESTS = 8;
const MAX_BUFFER = 1_000_000; // bytes of a guest waiting for the host
const MAX_MANIFEST = 250_000; // characters
const ABANDONED_MS = 90_000; // a room whose host never connected
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0, O, 1, I
const CODE = /^[A-Z0-9]{8}$/;

const json = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const failure = (message, status) => json({ error: message }, status);

function randomCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => LETTERS[byte % LETTERS.length]).join("");
}

function clean(text, length) {
  return typeof text === "string" ? text.replace(/[\u0000-\u001f\u007f§]/g, "").trim().slice(0, length) : "";
}

const lobbyOf = (env) => env.LOBBY.get(env.LOBBY.idFromName("lobby"));
const roomOf = (env, code) => env.ROOMS.get(env.ROOMS.idFromName(code));

async function createRoom(request, env) {
  const text = await request.text();
  if (text.length > MAX_MANIFEST) return failure("Слишком большой список модов.", 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return failure("Неверный запрос.", 400);
  }
  const name = clean(body?.name, 32);
  const host = clean(body?.host, 16);
  const { version, loader, mods } = body?.manifest ?? {};
  if (!name || !host || typeof version !== "string" || typeof loader !== "string" || !Array.isArray(mods) || mods.length > 400) {
    return failure("Неверный запрос.", 400);
  }
  const code = randomCode();
  const key = crypto.randomUUID().replaceAll("-", "");
  const info = { code, name, host, version: clean(version, 16), loader: clean(loader, 10), public: body.public === true };
  await roomOf(env, code).create(key, info, body.manifest);
  return json({ code, key });
}

/** Answers requests under /rooms. `limited` says if this address asks too often. */
export async function handleRooms(request, env, url, limited) {
  if (!env.ROOMS || !env.LOBBY) return failure("Комнаты не настроены на сервере.", 404);
  const parts = url.pathname.split("/").filter(Boolean);

  if (parts.length === 1 && request.method === "POST") {
    if (await limited()) return failure("Слишком много запросов.", 429);
    return createRoom(request, env);
  }
  if (parts.length === 2 && parts[1] === "find" && request.method === "GET") {
    if (await limited()) return failure("Слишком много запросов.", 429);
    const query = clean(url.searchParams.get("q"), 32);
    const byCode = CODE.test(query.toUpperCase()) ? await roomOf(env, query.toUpperCase()).describe() : null;
    if (byCode) return json(byCode);
    // By name only public rooms can be found.
    const code = query && (await lobbyOf(env).find(query));
    const found = code ? await roomOf(env, code).describe() : null;
    return found ? json(found) : failure("Такой комнаты нет. Проверьте код или название.", 404);
  }
  if (parts.length === 3 && ["host", "join", "accept"].includes(parts[2]) && CODE.test(parts[1])) {
    if (request.headers.get("upgrade") !== "websocket") return failure("Нужен WebSocket.", 426);
    return roomOf(env, parts[1]).fetch(request);
  }
  return failure("Не найдено.", 404);
}

export class Room extends DurableObject {
  host = null;
  guests = new Map(); // id -> { guest, game, waiting: [], size }
  nextId = 1;

  async create(key, info, manifest) {
    await this.ctx.storage.put({ key, info, manifest });
    await this.ctx.storage.setAlarm(Date.now() + ABANDONED_MS);
  }

  /** What other players may know about an open room. */
  async describe() {
    if (!this.host) return null;
    const info = await this.ctx.storage.get("info");
    const manifest = await this.ctx.storage.get("manifest");
    return info ? { ...info, players: this.playerCount(), manifest } : null;
  }

  playerCount() {
    return [...this.guests.values()].filter((entry) => entry.proto === "tcp").length;
  }

  async alarm() {
    if (!this.host) await this.close();
  }

  async close() {
    for (const entry of this.guests.values()) {
      safeClose(entry.guest);
      safeClose(entry.game);
    }
    this.guests.clear();
    this.host = null;
    const info = await this.ctx.storage.get("info");
    if (info) await lobbyOf(this.env).remove(info.code);
    await this.ctx.storage.deleteAll();
  }

  async fetch(request) {
    const url = new URL(request.url);
    const role = url.pathname.split("/")[3];
    const info = await this.ctx.storage.get("info");
    if (!info) return failure("Комната уже закрыта.", 404);
    if (role !== "join" && url.searchParams.get("key") !== (await this.ctx.storage.get("key"))) {
      return failure("Это не ваша комната.", 403);
    }
    const [client, server] = Object.values(new WebSocketPair());

    if (role === "host") {
      if (this.host) return failure("Хост уже в комнате.", 409);
      server.accept();
      this.host = server;
      server.addEventListener("message", (event) => event.data === "ping" && safeSend(server, "pong"));
      const left = () => this.host === server && this.ctx.waitUntil(this.close());
      server.addEventListener("close", left);
      server.addEventListener("error", left);
      if (info.public) await lobbyOf(this.env).add(info.name, info.code);
    } else if (role === "join") {
      if (!this.host) return failure("Хост не в сети.", 404);
      const proto = url.searchParams.get("proto") === "udp" ? "udp" : "tcp";
      if (this.guests.size >= MAX_GUESTS * 3) return failure("Комната заполнена.", 429);
      if (proto === "udp" && [...this.guests.values()].filter((e) => e.proto === "udp").length >= MAX_GUESTS) {
        return failure("Комната заполнена.", 429);
      }
      server.accept();
      const id = this.nextId++;
      const entry = { proto, guest: server, game: null, waiting: [], size: 0 };
      this.guests.set(id, entry);
      server.addEventListener("message", (event) => {
        if (typeof event.data === "string") return;
        if (entry.game) return safeSend(entry.game, event.data);
        entry.size += event.data.byteLength;
        if (entry.size > MAX_BUFFER) return this.drop(id);
        entry.waiting.push(event.data);
      });
      server.addEventListener("close", () => this.drop(id));
      server.addEventListener("error", () => this.drop(id));
      safeSend(this.host, JSON.stringify({ open: id, proto }));
      this.reportPlayers();
    } else {
      const id = Number(url.searchParams.get("id"));
      const entry = this.guests.get(id);
      if (!entry || entry.game) return failure("Гость уже ушёл.", 404);
      server.accept();
      entry.game = server;
      server.addEventListener("message", (event) => typeof event.data !== "string" && safeSend(entry.guest, event.data));
      server.addEventListener("close", () => this.drop(id));
      server.addEventListener("error", () => this.drop(id));
      for (const data of entry.waiting) safeSend(server, data);
      entry.waiting = [];
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  drop(id) {
    const entry = this.guests.get(id);
    if (!entry) return;
    this.guests.delete(id);
    safeClose(entry.guest);
    safeClose(entry.game);
    this.reportPlayers();
  }

  reportPlayers() {
    if (this.host) safeSend(this.host, JSON.stringify({ players: this.playerCount() }));
  }
}

function safeSend(socket, data) {
  try {
    socket.send(data);
  } catch {
    /* the other side has just left */
  }
}

function safeClose(socket) {
  try {
    socket?.close(1000);
  } catch {
    /* already closed */
  }
}

export class Lobby extends DurableObject {
  async add(name, code) {
    await this.ctx.storage.put(`name:${name.toLowerCase()}`, code);
  }

  async find(name) {
    return (await this.ctx.storage.get(`name:${name.toLowerCase()}`)) ?? null;
  }

  async remove(code) {
    const all = await this.ctx.storage.list({ prefix: "name:" });
    for (const [key, value] of all) if (value === code) await this.ctx.storage.delete(key);
  }
}
