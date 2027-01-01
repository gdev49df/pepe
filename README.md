# ExLauncher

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

## Боевой пропуск

Награды: рамки, цвета ника, значки у ника, титулы и виды кнопки запуска. Сезоны, уровни, награды и цена лежат в таблицах `pass_seasons` и `pass_rewards` (`supabase/pass.sql`). Оплату премиума ведёт функция `supabase/functions/pass`: ей нужны два секрета, `PAY_API_KEY` и `PAY_SECRET` (Supabase → Edge Functions → Secrets), а в настройках кассы callback URL `https://wwiiqzqsvgenpxcxibyh.supabase.co/functions/v1/pass/webhook`.
