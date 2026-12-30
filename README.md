# Exclusive Launcher

A Minecraft launcher for Windows 11, made with Rust, Tauri v2 and plain HTML/CSS/JS.

- **Home:** 3D character, chosen build, automatic Java
- **Builds:** separate games with their own version (1.16.5 to the newest), Fabric, Forge, NeoForge or Vanilla, mods and worlds
- **Mods:** search, categories and one-click install from Modrinth into the chosen build
- **Cosmetics and accounts:** offline nicknames, own skins and 3D hats for the launcher's character
- **Friends:** friend codes, requests, statuses and live chat through Supabase
- **AI assistant:** Minecraft help, puts builds together; the Groq key stays in a Cloudflare Worker

## Requirements

Microsoft C++ Build Tools ("Desktop development with C++"), Rust and Node.js LTS.

## Commands (PowerShell)

```powershell
npm.cmd install
npm.cmd run tauri dev     # start for testing
npm.cmd run tauri build   # create the installer
```

The installer appears in `src-tauri\target\release\bundle\nsis`.

## AI worker

The folder `worker` holds the Cloudflare Worker for the AI assistant. To publish it:

```powershell
cd worker
npx.cmd wrangler login
npx.cmd wrangler deploy
npx.cmd wrangler secret put GROQ_API_KEY
```

If the published address is not `https://pepe-ai.wsmp.workers.dev`, change `AI_URL` in `src-tauri/src/ai.rs`.
Never commit keys to this repository.

The Inter font is used under the SIL Open Font License (`src/fonts/LICENSE-Inter.txt`).

Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.

Разработано gDev
