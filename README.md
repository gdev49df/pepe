# ExLauncher

## Маркет

Сейчас все фоны бесплатные (`ALL_FREE` в `src/extras.js`), оплату включать не нужно.

Цены лежат в `worker/src/shop.js`. Чтобы включить оплату, запустите `worker/shop.bat`, вставьте два ключа кассы и укажите в настройках кассы callback URL, который покажет скрипт.

A Minecraft launcher for Windows 11, made with Rust, Tauri v2 and plain HTML/CSS/JS.

- **Home:** 3D character, chosen build, automatic Java
- **Builds:** separate games with their own version (1.16.5 to the newest), Fabric, Forge, NeoForge or Vanilla, mods and worlds
- **Mods:** search, categories and one-click install from Modrinth into the chosen build
- **Accounts and profile:** offline nicknames, skins for the launcher's character, avatar and level
- **Friends:** friend codes, requests, statuses and live chat through Supabase
- **Rooms:** play in a friend's local world through the internet, by code or name, with mods synced in one click
- **Build manager:** mods on and off, repair, FPS boost, backups of worlds and settings, Simple Voice Chat presets, crash fixes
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

GitHub builds the program after every push too: the branch `launcher-files` holds `ExLauncher.exe` and the installer.

## Friends and chat

1. Create a project on supabase.com and turn off "Confirm email" (Authentication, Email provider).
2. Run `supabase/setup.sql` in the SQL Editor.
3. Run `supabase/rooms.sql` too: the "Join" button, where friends play and the activity feed.
4. Put the Project URL and the publishable key into `src/config.js`, so that players do not need them (done for the project "launcher").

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

## Admin page

`<worker address>/panel` changes the picture of the AI assistant's icon in every launcher.
Set its password once: `npx.cmd wrangler secret put ADMIN_PASSWORD` in the folder `worker` (`deploy.bat` asks for it).
