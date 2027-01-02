//! Rooms: play a world that a friend opened to the local network, over the
//! internet. The room server (worker/src/rooms.js) only passes bytes on.
//!
//! Host: every guest connection is connected to the world on 127.0.0.1.
//! Guest: the launcher listens on this computer and announces the room as a
//! local world, so it appears by itself under "Multiplayer".

use std::collections::{HashMap, HashSet};
use std::net::{Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio::task::{JoinHandle, JoinSet};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

use crate::builds::{self, Build};
use crate::minecraft::{self, Download};
use crate::{AppState, modrinth, network_error, tools};

const DEFAULT_SERVER: &str = "https://pepe-ai.wsmp.workers.dev";
const VOICE_PORT: u16 = 24454;
/// Small pieces of the game connection are collected for this long, so that
/// the room server gets fewer messages.
const COLLECT: Duration = Duration::from_millis(40);
const BIG_PIECE: usize = 32 * 1024;
const MAX_MODS: usize = 400;

/// The address can be changed for tests.
fn server() -> String {
    std::env::var("EXLAUNCHER_ROOMS").unwrap_or_else(|_| DEFAULT_SERVER.into())
}

/// The open room of this computer. Dropping it closes all connections.
pub struct Tunnel {
    main: JoinHandle<()>,
}

impl Drop for Tunnel {
    fn drop(&mut self) {
        self.main.abort();
    }
}

fn set_tunnel(state: &AppState, tunnel: Option<Tunnel>) {
    *state.room.lock().unwrap_or_else(|e| e.into_inner()) = tunnel;
}

// ---------------------------------------------------------------------------
// The mods of a room
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomMod {
    file: String,
    title: String,
    sha1: String,
    size: u64,
    /// Empty if the file is not from Modrinth.
    #[serde(default)]
    project_id: String,
    #[serde(default)]
    url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Manifest {
    pub version: String,
    pub loader: String,
    pub mods: Vec<RoomMod>,
}

/// The enabled mod files of a build: (path, sha1, size).
async fn hash_mods(folder: PathBuf) -> Result<Vec<(PathBuf, String, u64)>, String> {
    tokio::task::spawn_blocking(move || {
        std::fs::read_dir(folder.join("mods"))
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "jar"))
            .take(MAX_MODS)
            .filter_map(|path| {
                let bytes = std::fs::read(&path).ok()?;
                let sha1 = sha1_smol::Sha1::from(&bytes).digest().to_string();
                Some((path, sha1, bytes.len() as u64))
            })
            .collect()
    })
    .await
    .map_err(|e| e.to_string())
}

/// Asks Modrinth which projects the files come from.
async fn lookup(state: &AppState, hashes: &[&str]) -> Result<HashMap<String, Value>, String> {
    if hashes.is_empty() {
        return Ok(HashMap::new());
    }
    state
        .client
        .post(format!("{}/version_files", modrinth::API))
        .json(&json!({ "hashes": hashes, "algorithm": "sha1" }))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| network_error(&e))?
        .json()
        .await
        .map_err(|_| "Modrinth прислал непонятный ответ.".into())
}

#[tauri::command]
pub async fn room_manifest(state: State<'_, AppState>, build_id: String) -> Result<Manifest, String> {
    let build = builds::load(&state.game_root, &build_id)?;
    let files = hash_mods(builds::folder(&state.game_root, &build_id)?).await?;
    let hashes: Vec<&str> = files.iter().map(|f| f.1.as_str()).collect();
    let known = lookup(&state, &hashes).await?;
    let mods = files
        .iter()
        .map(|(path, sha1, size)| {
            let file = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
            let version = known.get(sha1);
            let found = version.and_then(|v| v["files"].as_array()?.iter().find(|f| f["hashes"]["sha1"] == sha1.as_str()));
            let text = |v: Option<&Value>| v.and_then(Value::as_str).unwrap_or("").to_string();
            let info = tools::read_jar(path);
            RoomMod {
                title: if info.name.is_empty() { file.clone() } else { info.name },
                project_id: text(version.map(|v| &v["project_id"])),
                url: text(found.map(|f| &f["url"])),
                file,
                sha1: sha1.clone(),
                size: *size,
            }
        })
        .collect();
    Ok(Manifest { version: build.version, loader: build.loader, mods })
}

/// A list from another player is not trusted.
fn check_manifest(manifest: &Manifest) -> Result<(), String> {
    minecraft::check_version(&manifest.version)?;
    let bad = || "Список модов комнаты повреждён.".to_string();
    if !crate::loaders::LOADERS.contains(&manifest.loader.as_str()) || manifest.mods.len() > MAX_MODS {
        return Err(bad());
    }
    for item in &manifest.mods {
        modrinth::check_file_name(&item.file, ".jar").map_err(|_| bad())?;
        if item.sha1.len() != 40 || !item.sha1.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(bad());
        }
    }
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPlan {
    /// The build that fits best, or "" if a new one is needed.
    build_id: String,
    build_name: String,
    download: Vec<String>,
    disable: Vec<String>,
    /// Mods the host has that cannot be downloaded from Modrinth.
    unavailable: Vec<String>,
    #[serde(skip)]
    wanted: Vec<RoomMod>,
}

/// Which files of the guest have to go and which have to come.
fn differences(mine: &[(String, String, String)], theirs: &[RoomMod]) -> (Vec<RoomMod>, Vec<String>) {
    let have: HashSet<&str> = mine.iter().map(|m| m.1.as_str()).collect();
    let missing: Vec<RoomMod> = theirs.iter().filter(|m| !have.contains(m.sha1.as_str())).cloned().collect();
    // Another version of a mod the host has must not stay next to the new one.
    let disable = mine
        .iter()
        .filter(|(file, sha1, project)| {
            !theirs.iter().any(|m| &m.sha1 == sha1)
                && missing.iter().any(|m| &m.file == file || (!project.is_empty() && &m.project_id == project))
        })
        .map(|m| m.0.clone())
        .collect();
    (missing, disable)
}

async fn plan(state: &AppState, manifest: &Manifest, room_name: &str) -> Result<SyncPlan, String> {
    check_manifest(manifest)?;
    // The build with the most equal mods wins; an empty one only by its name.
    let new_name: String = format!("Комната: {room_name}").chars().take(32).collect();
    let mut best: Option<(usize, Build, Vec<(PathBuf, String, u64)>)> = None;
    for build in builds::list(&state.game_root) {
        if build.version != manifest.version || build.loader != manifest.loader {
            continue;
        }
        let files = hash_mods(builds::folder(&state.game_root, &build.id)?).await?;
        let equal = files.iter().filter(|f| manifest.mods.iter().any(|m| m.sha1 == f.1)).count();
        let fits = build.name == new_name || (equal * 2 > manifest.mods.len()) || (manifest.mods.is_empty() && files.is_empty());
        let score = equal + usize::from(build.name == new_name);
        if fits && best.as_ref().is_none_or(|b| score > b.0) {
            best = Some((score, build, files));
        }
    }
    let files = best.as_ref().map(|b| b.2.clone()).unwrap_or_default();
    let hashes: Vec<&str> = files.iter().map(|f| f.1.as_str()).collect();
    let known = lookup(state, &hashes).await.unwrap_or_default();
    let mine: Vec<(String, String, String)> = files
        .iter()
        .map(|(path, sha1, _)| {
            let project = known.get(sha1).and_then(|v| v["project_id"].as_str()).unwrap_or("");
            (path.file_name().unwrap_or_default().to_string_lossy().into_owned(), sha1.clone(), project.to_string())
        })
        .collect();
    let (missing, disable) = differences(&mine, &manifest.mods);
    let (wanted, unavailable): (Vec<RoomMod>, Vec<RoomMod>) =
        missing.into_iter().partition(|m| m.url.starts_with(modrinth::FILE_SERVER));
    Ok(SyncPlan {
        build_id: best.as_ref().map(|b| b.1.id.clone()).unwrap_or_default(),
        build_name: best.map_or(new_name, |b| b.1.name),
        download: wanted.iter().map(|m| m.title.clone()).collect(),
        disable,
        unavailable: unavailable.into_iter().map(|m| m.title).collect(),
        wanted,
    })
}

#[tauri::command]
pub async fn plan_room_sync(state: State<'_, AppState>, manifest: Manifest, room_name: String) -> Result<SyncPlan, String> {
    plan(&state, &manifest, &room_name).await
}

/// Makes a build equal to the host's one and returns its id.
#[tauri::command]
pub async fn sync_room(state: State<'_, AppState>, manifest: Manifest, room_name: String) -> Result<String, String> {
    let _one = state.mod_lock.lock().await;
    let plan = plan(&state, &manifest, &room_name).await?;
    let id = if plan.build_id.is_empty() {
        builds::create(&state.game_root, &plan.build_name, &manifest.version, &manifest.loader)?.id
    } else {
        plan.build_id
    };
    tools::not_running(&state, &id)?;
    if !plan.wanted.is_empty() || !plan.disable.is_empty() {
        tools::auto_backup(&state, &id, "room").await?;
    }
    let folder = builds::folder(&state.game_root, &id)?;
    for file in &plan.disable {
        tools::switch_mod(&folder, file, false)?;
    }
    for item in plan.wanted {
        let download = Download {
            url: item.url,
            path: folder.join("mods").join(&item.file),
            sha1: Some(item.sha1),
            size: Some(item.size),
        };
        // A file with the same name but another content is replaced.
        let _ = std::fs::remove_file(&download.path);
        minecraft::download_file(&state.client, &download).await?;
    }
    Ok(id)
}

// ---------------------------------------------------------------------------
// A build a friend sent in the chat
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    build_id: String,
    /// Mods that are not on Modrinth and could not be downloaded.
    missing: Vec<String>,
}

/// Always makes a new build, so that no own build is ever changed.
#[tauri::command]
pub async fn install_shared(state: State<'_, AppState>, manifest: Manifest, name: String) -> Result<Installed, String> {
    let _one = state.mod_lock.lock().await;
    check_manifest(&manifest)?;
    let name: String = name.trim().chars().take(32).collect();
    let build = builds::create(&state.game_root, &name, &manifest.version, &manifest.loader)?;
    let folder = builds::folder(&state.game_root, &build.id)?;
    let (wanted, missing): (Vec<RoomMod>, Vec<RoomMod>) =
        manifest.mods.into_iter().partition(|m| m.url.starts_with(modrinth::FILE_SERVER));
    for item in wanted {
        let download = Download {
            url: item.url,
            path: folder.join("mods").join(&item.file),
            sha1: Some(item.sha1),
            size: Some(item.size),
        };
        minecraft::download_file(&state.client, &download).await?;
    }
    Ok(Installed { build_id: build.id, missing: missing.into_iter().map(|m| m.title).collect() })
}

// ---------------------------------------------------------------------------
// The room server
// ---------------------------------------------------------------------------

async fn answer(request: reqwest::RequestBuilder) -> Result<Value, String> {
    let response = request.send().await.map_err(|e| network_error(&e))?;
    let status = response.status().as_u16();
    let body: Value = response.json().await.unwrap_or(Value::Null);
    match status {
        200 => Ok(body),
        404 => Err(body["error"].as_str().unwrap_or("Сервер комнат ещё не обновлён (wrangler deploy).").to_string()),
        429 => Err("Слишком много запросов. Подождите минуту.".into()),
        _ => Err(format!("Сервер комнат ответил ошибкой {status}.")),
    }
}

/// Codes consist of 8 letters and digits.
fn check_code(code: &str) -> Result<String, String> {
    let code = code.trim().to_uppercase();
    if code.len() == 8 && code.chars().all(|c| c.is_ascii_alphanumeric()) {
        Ok(code)
    } else {
        Err("Код комнаты состоит из 8 букв и цифр.".into())
    }
}

/// Finds a room by its code or name.
#[tauri::command]
pub async fn find_room(state: State<'_, AppState>, query: String) -> Result<Value, String> {
    answer(state.client.get(format!("{}/rooms/find", server())).query(&[("q", query.trim())])).await
}

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

async fn open(path: &str) -> Result<Socket, String> {
    let url = format!("{}{path}", server().replacen("http", "ws", 1));
    tokio::time::timeout(Duration::from_secs(20), connect_async(url))
        .await
        .map_err(|_| "Сервер комнат не отвечает.".to_string())?
        .map(|(socket, _)| socket)
        .map_err(|_| "Не удалось подключиться к комнате.".to_string())
}

/// Copies a game connection into a WebSocket and back.
async fn pipe(game: TcpStream, socket: Socket) {
    let _ = game.set_nodelay(true);
    let (mut read, mut write) = game.into_split();
    let (mut send, mut receive) = socket.split();
    let outgoing = async {
        let mut buffer = vec![0u8; BIG_PIECE * 2];
        loop {
            let Ok(mut length) = read.read(&mut buffer).await else { break };
            if length == 0 {
                break;
            }
            // Collect what follows within a moment.
            let deadline = tokio::time::Instant::now() + COLLECT;
            while length < BIG_PIECE {
                match tokio::time::timeout_at(deadline, read.read(&mut buffer[length..])).await {
                    Ok(Ok(more)) if more > 0 => length += more,
                    _ => break,
                }
            }
            if send.send(Message::binary(buffer[..length].to_vec())).await.is_err() {
                break;
            }
        }
        let _ = send.close().await;
    };
    let incoming = async {
        while let Some(Ok(message)) = receive.next().await {
            match message {
                Message::Binary(data) => {
                    if write.write_all(&data).await.is_err() {
                        break;
                    }
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
        let _ = write.shutdown().await;
    };
    // Both directions end together.
    tokio::select! {
        _ = outgoing => {}
        _ = incoming => {}
    }
}

/// The voice chat of the host: datagrams of one guest to the local port.
async fn pipe_voice_to_server(socket: Socket) {
    let Ok(udp) = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await else { return };
    if udp.connect((Ipv4Addr::LOCALHOST, VOICE_PORT)).await.is_err() {
        return;
    }
    let (mut send, mut receive) = socket.split();
    let mut buffer = vec![0u8; 4096];
    loop {
        tokio::select! {
            message = receive.next() => match message {
                Some(Ok(Message::Binary(data))) => { let _ = udp.send(&data).await; }
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                _ => {}
            },
            received = udp.recv(&mut buffer) => {
                // An error only means that voice chat is not running.
                let Ok(length) = received else { tokio::time::sleep(Duration::from_millis(200)).await; continue };
                if send.send(Message::binary(buffer[..length].to_vec())).await.is_err() { break; }
            }
        }
    }
}

#[derive(Serialize)]
pub struct Room {
    code: String,
}

/// Opens a room for the world on `port` of this computer.
#[tauri::command]
pub async fn create_room(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    port: u16,
    public: bool,
    manifest: Manifest,
) -> Result<Room, String> {
    let name = name.trim().to_string();
    if name.is_empty() || name.chars().count() > 32 {
        return Err("Название комнаты: от 1 до 32 символов.".into());
    }
    if port < 1024 {
        return Err("Сначала откройте мир для сети: Esc → «Открыть для сети».".into());
    }
    set_tunnel(&state, None);
    let body = json!({ "name": name, "host": state.settings().username, "public": public, "manifest": manifest });
    let made = answer(state.client.post(format!("{}/rooms", server())).json(&body)).await?;
    let (Some(code), Some(key)) = (made["code"].as_str(), made["key"].as_str()) else {
        return Err("Сервер комнат прислал непонятный ответ.".into());
    };
    let (code, key) = (check_code(code)?, key.to_string());
    let control = open(&format!("/rooms/{code}/host?key={key}")).await?;
    let room_code = code.clone();
    let main = tokio::spawn(async move {
        let players = app.clone();
        serve_guests(control, room_code, key, port, move |count| {
            let _ = players.emit("room-players", count);
        })
        .await;
        let _ = app.emit("room-closed", ());
    });
    set_tunnel(&state, Some(Tunnel { main }));
    Ok(Room { code })
}

/// Connects every guest to the world until the room server closes the room.
async fn serve_guests(control: Socket, code: String, key: String, port: u16, players: impl Fn(u64)) {
    let mut guests = JoinSet::new();
    let (mut send, mut receive) = control.split();
    let mut ping = tokio::time::interval(Duration::from_secs(30));
    loop {
        tokio::select! {
            _ = ping.tick() => {
                if send.send(Message::text("ping")).await.is_err() { break; }
            }
            message = receive.next() => match message {
                Some(Ok(Message::Text(text))) => {
                    let Ok(value) = serde_json::from_str::<Value>(&text) else { continue };
                    if let Some(count) = value["players"].as_u64() {
                        players(count);
                    }
                    let Some(id) = value["open"].as_u64() else { continue };
                    let voice = value["proto"] == "udp";
                    let path = format!("/rooms/{code}/accept?key={key}&id={id}");
                    while guests.try_join_next().is_some() {}
                    guests.spawn(async move {
                        if voice {
                            if let Ok(socket) = open(&path).await {
                                pipe_voice_to_server(socket).await;
                            }
                        } else if let Ok(game) = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await
                            && let Ok(socket) = open(&path).await
                        {
                            pipe(game, socket).await;
                        }
                    });
                }
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                _ => {}
            }
        }
    }
}

/// Only programs of this computer may use the local end of a room.
fn from_this_computer(peer: SocketAddr, local: SocketAddr) -> bool {
    peer.ip().is_loopback() || peer.ip() == local.ip()
}

/// The message with which Minecraft announces a local world.
fn announcement(name: &str, port: u16) -> String {
    let name: String = name.chars().filter(|c| !matches!(c, '[' | ']' | '§') && !c.is_control()).collect();
    format!("[MOTD]{name}[/MOTD][AD]{port}[/AD]")
}

#[derive(Serialize)]
pub struct Joined {
    port: u16,
}

async fn guest_voice(code: String) {
    let Ok(udp) = UdpSocket::bind((Ipv4Addr::LOCALHOST, VOICE_PORT)).await else { return };
    let mut buffer = vec![0u8; 4096];
    // The channel to the host is opened when the game starts to talk.
    let (mut length, mut game) = loop {
        if let Ok(received) = udp.recv_from(&mut buffer).await {
            break received;
        }
    };
    let Ok(socket) = open(&format!("/rooms/{code}/join?proto=udp")).await else { return };
    let (mut send, mut receive) = socket.split();
    loop {
        if length > 0 && send.send(Message::binary(buffer[..length].to_vec())).await.is_err() {
            break;
        }
        length = 0;
        tokio::select! {
            received = udp.recv_from(&mut buffer) => match received {
                Ok(received) => (length, game) = received,
                Err(_) => continue,
            },
            message = receive.next() => match message {
                Some(Ok(Message::Binary(data))) => { let _ = udp.send_to(&data, game).await; }
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                _ => {}
            },
        }
    }
}

/// The guest's side: the local port, the announcement and the voice chat.
async fn serve_game(listener: TcpListener, code: String, message: String, closed: impl Fn() + Clone + Send + 'static) {
    let mut tasks = JoinSet::new();
    tasks.spawn(guest_voice(code.clone()));
    // The game listens for these messages on the Multiplayer screen.
    tasks.spawn(async move {
        let Ok(udp) = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).await else { return };
        let _ = udp.set_multicast_loop_v4(true);
        loop {
            let _ = udp.send_to(message.as_bytes(), (Ipv4Addr::new(224, 0, 2, 60), 4445)).await;
            tokio::time::sleep(Duration::from_millis(1500)).await;
        }
    });
    loop {
        let Ok((game, peer)) = listener.accept().await else { break };
        if !game.local_addr().is_ok_and(|local| from_this_computer(peer, local)) {
            continue;
        }
        let (code, closed) = (code.clone(), closed.clone());
        tasks.spawn(async move {
            match open(&format!("/rooms/{code}/join?proto=tcp")).await {
                Ok(socket) => pipe(game, socket).await,
                Err(_) => closed(),
            }
        });
    }
}

/// Connects to the room of a friend.
#[tauri::command]
pub async fn join_room(app: AppHandle, state: State<'_, AppState>, code: String, name: String) -> Result<Joined, String> {
    let code = check_code(&code)?;
    set_tunnel(&state, None);
    let listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)).await.map_err(|e| format!("Не удалось открыть порт: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let message = announcement(&name, port);
    let main = tokio::spawn(serve_game(listener, code, message, move || {
        let _ = app.emit("room-closed", ());
    }));
    set_tunnel(&state, Some(Tunnel { main }));
    Ok(Joined { port })
}

#[tauri::command]
pub fn leave_room(state: State<'_, AppState>) {
    set_tunnel(&state, None);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(file: &str, sha: char, project: &str) -> RoomMod {
        RoomMod { file: file.into(), title: file.into(), sha1: sha.to_string().repeat(40), size: 1, project_id: project.into(), url: String::new() }
    }

    /// Needs a room server: run "npx wrangler dev --port 8788" in the worker
    /// folder, then EXLAUNCHER_ROOMS=http://127.0.0.1:8788 cargo test -- --ignored
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn a_game_goes_through_the_room_server() {
        // The "world": answers every byte with the next one.
        let world = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let world_port = world.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = world.accept().await {
                tokio::spawn(async move {
                    let mut buffer = [0u8; 8192];
                    while let Ok(length @ 1..) = stream.read(&mut buffer).await {
                        let changed: Vec<u8> = buffer[..length].iter().map(|b| b.wrapping_add(1)).collect();
                        stream.write_all(&changed).await.unwrap();
                    }
                });
            }
        });
        // The "voice chat server" of the host: sends datagrams back.
        let voice = UdpSocket::bind("127.0.0.1:24454").await.unwrap();

        let body = json!({ "name": "Тест", "host": "Steve", "public": true,
            "manifest": { "version": "1.21.1", "loader": "fabric", "mods": [] } });
        let client = reqwest::Client::new();
        let made = answer(client.post(format!("{}/rooms", server())).json(&body)).await.unwrap();
        let (code, key) = (made["code"].as_str().unwrap().to_string(), made["key"].as_str().unwrap().to_string());
        assert!(open(&format!("/rooms/{code}/host?key=wrong")).await.is_err());
        let control = open(&format!("/rooms/{code}/host?key={key}")).await.unwrap();
        let host = tokio::spawn(serve_guests(control, code.clone(), key, world_port, |_| {}));
        tokio::time::sleep(Duration::from_millis(500)).await;
        for query in [code.as_str(), "тест"] {
            let found = answer(client.get(format!("{}/rooms/find", server())).query(&[("q", query)])).await.unwrap();
            assert_eq!(found["code"], code.as_str());
        }

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        // Port 24454 is taken by the "server" above, so voice is tested by hand below.
        let guest = tokio::spawn(serve_game(listener, code.clone(), "x".into(), || panic!("closed")));
        let sent: Vec<u8> = (0..1_000_000u32).map(|i| (i % 251) as u8).collect();
        let mut game = TcpStream::connect(address).await.unwrap();
        let (mut read, mut write) = game.split();
        let mut got = vec![0u8; sent.len()];
        let exchange = async { tokio::join!(write.write_all(&sent), read.read_exact(&mut got)) };
        let (written, received) = tokio::time::timeout(Duration::from_secs(60), exchange).await.unwrap();
        written.unwrap();
        received.unwrap();
        assert!(got.iter().zip(&sent).all(|(a, b)| *a == b.wrapping_add(1)));

        let mut talk = open(&format!("/rooms/{code}/join?proto=udp")).await.unwrap();
        talk.send(Message::binary(vec![1, 2, 3])).await.unwrap();
        let mut buffer = [0u8; 64];
        let (length, from) = tokio::time::timeout(Duration::from_secs(10), voice.recv_from(&mut buffer)).await.unwrap().unwrap();
        voice.send_to(&buffer[..length], from).await.unwrap();
        let back = tokio::time::timeout(Duration::from_secs(10), talk.next()).await.unwrap().unwrap().unwrap();
        assert_eq!(back.into_data().as_ref(), [1, 2, 3]);

        // When the host leaves, the room disappears.
        host.abort();
        guest.abort();
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert!(answer(client.get(format!("{}/rooms/find", server())).query(&[("q", code.as_str())])).await.is_err());
    }

    #[test]
    fn only_the_differences_are_synced() {
        let mine = [
            ("sodium-1.jar".to_string(), "a".repeat(40), "S".to_string()),
            ("same.jar".to_string(), "b".repeat(40), "B".to_string()),
            ("minimap.jar".to_string(), "c".repeat(40), "M".to_string()),
        ];
        let theirs = [item("sodium-2.jar", 'd', "S"), item("same.jar", 'b', "B"), item("new.jar", 'e', "N")];
        let (missing, disable) = differences(&mine, &theirs);
        assert_eq!(missing.iter().map(|m| m.file.as_str()).collect::<Vec<_>>(), ["sodium-2.jar", "new.jar"]);
        assert_eq!(disable, ["sodium-1.jar"]);
    }

    #[test]
    fn lists_and_codes_of_strangers_are_checked() {
        let good = Manifest { version: "1.21.1".into(), loader: "fabric".into(), mods: vec![item("a.jar", 'a', "")] };
        assert!(check_manifest(&good).is_ok());
        for file in ["../a.jar", "a.exe", "c:\\a.jar"] {
            let bad = Manifest { mods: vec![item(file, 'a', "")], ..good.clone() };
            assert!(check_manifest(&bad).is_err(), "{file}");
        }
        assert_eq!(check_code(" ab12cd34 ").unwrap(), "AB12CD34");
        assert!(check_code("../x?y=1").is_err());
        assert_eq!(announcement("a[/MOTD]b", 5), "[MOTD]a/MOTDb[/MOTD][AD]5[/AD]");
    }
}
