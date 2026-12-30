# Pepe Launcher

A Minecraft launcher for Windows 11, made with Rust, Tauri v2 and plain HTML/CSS/JS.

- **Play:** offline nickname, automatic Java
- **Builds:** separate games with their own version (1.16.5 to the newest), Vanilla or Fabric, mods and worlds
- **Mod Workshop:** search and one-click install from Modrinth into the chosen build
- **Friends & Chat:** accounts, friends and live chat through Supabase
- **AI Assistant:** Minecraft help through the Groq API

## Requirements

Microsoft C++ Build Tools ("Desktop development with C++"), Rust and Node.js LTS.

## Commands (PowerShell)

```powershell
npm.cmd install
npm.cmd run tauri dev     # start for testing
npm.cmd run tauri build   # create the installer
```

The installer appears in `src-tauri\target\release\bundle\nsis`.

API keys are entered in the app's Settings and stay in `%APPDATA%\PepeLauncher\settings.json`.
Never commit them to this repository.

Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.

Разработано gDev
