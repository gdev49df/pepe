// A small admin page: it changes the picture of the AI assistant's icon in every
// launcher. The password is the secret ADMIN_PASSWORD of the worker and is never
// written in the code: npx wrangler secret put ADMIN_PASSWORD
import { DurableObject } from "cloudflare:workers";

const MAX_ICON = 200_000; // bytes; the page makes a 128 x 128 picture

/** Keeps the chosen picture. */
export class Panel extends DurableObject {
  async icon() {
    return (await this.ctx.storage.get("icon")) ?? null;
  }

  async setIcon(bytes) {
    if (bytes) await this.ctx.storage.put("icon", bytes);
    else await this.ctx.storage.delete("icon");
  }
}

const reply = (status, text) => new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

/** Compares two texts in the same time for any input. */
async function same(a, b) {
  const [x, y] = await Promise.all([a, b].map((text) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
  return crypto.subtle.timingSafeEqual(x, y);
}

const isPng = (bytes) => bytes.length > 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value);

export async function handlePanel(request, env, url, limited) {
  const store = env.PANEL.get(env.PANEL.idFromName("main"));
  if (url.pathname === "/ai-icon" && request.method === "GET") {
    const icon = await store.icon();
    if (!icon) return reply(404, "no icon");
    return new Response(icon, { headers: { "content-type": "image/png", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  }
  if (url.pathname === "/panel" && request.method === "GET") {
    return new Response(PAGE, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; form-action 'none'",
      },
    });
  }
  if (url.pathname !== "/panel/icon" || !["PUT", "DELETE"].includes(request.method)) return reply(404, "not found");

  // Every try counts, so that the password cannot be guessed quickly.
  if (await limited()) return reply(429, "Слишком много попыток. Подождите минуту.");
  if (!env.ADMIN_PASSWORD) return reply(503, "Пароль ещё не задан: npx wrangler secret put ADMIN_PASSWORD");
  if (!(await same(request.headers.get("x-password") ?? "", env.ADMIN_PASSWORD))) return reply(403, "Неверный пароль.");

  if (request.method === "DELETE") {
    await store.setIcon(null);
    return reply(200, "Вернул обычный значок.");
  }
  if (Number(request.headers.get("content-length")) > MAX_ICON) return reply(413, "Картинка слишком большая.");
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length > MAX_ICON) return reply(413, "Картинка слишком большая.");
  if (!isPng(bytes)) return reply(400, "Нужна картинка PNG.");
  await store.setIcon(bytes);
  return reply(200, "Готово. Значок сменится после перезапуска лаунчера.");
}

const PAGE = `<!doctype html>
<html lang="ru">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ExLauncher: панель</title>
<style>
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #050505; color: #fff; font: 15px "Segoe UI", sans-serif; }
main { width: min(320px, 90vw); display: grid; gap: 12px; padding: 22px; border: 1px solid #232326; border-radius: 14px; background: #0c0c0d; }
h1 { margin: 0; font-size: 18px; }
input, button { box-sizing: border-box; width: 100%; min-height: 40px; padding: 0 12px; border: 1px solid #303036; border-radius: 10px; background: #151516; color: #fff; font: inherit; }
input[type=file] { padding: 8px 12px; }
button { border-color: #6246e3; background: #6246e3; font-weight: 700; cursor: pointer; }
button.plain { border-color: #303036; background: #151516; }
img { width: 72px; height: 72px; border-radius: 16px; justify-self: center; background: #151516; }
p { margin: 0; min-height: 20px; color: #a8a8ad; }
</style>
<main>
  <h1>Значок ИИ-помощника</h1>
  <img id="now" alt="Нынешний значок">
  <input id="password" type="password" placeholder="Пароль" autocomplete="current-password">
  <input id="file" type="file" accept="image/*">
  <button id="save">Поставить это фото</button>
  <button id="reset" class="plain">Вернуть обычный</button>
  <p id="status" role="status"></p>
</main>
<script>
const $ = (id) => document.getElementById(id);
const show = () => { $("now").hidden = false; $("now").src = "/ai-icon?t=" + Date.now(); };
$("now").onerror = () => { $("now").hidden = true; };
show();

async function send(method, body) {
  $("status").textContent = "Отправляю...";
  try {
    const response = await fetch("/panel/icon", { method, body, headers: { "x-password": $("password").value } });
    $("status").textContent = await response.text();
    if (response.ok) show();
  } catch {
    $("status").textContent = "Нет связи с сервером.";
  }
}

$("save").onclick = async () => {
  const file = $("file").files[0];
  if (!file) return ($("status").textContent = "Сначала выберите фото.");
  try {
    // The middle of the photo, 128 x 128.
    const picture = await createImageBitmap(file);
    const side = Math.min(picture.width, picture.height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    canvas.getContext("2d").drawImage(picture, (picture.width - side) / 2, (picture.height - side) / 2, side, side, 0, 0, 128, 128);
    canvas.toBlob((blob) => send("PUT", blob), "image/png");
  } catch {
    $("status").textContent = "Не получилось открыть картинку.";
  }
};
$("reset").onclick = () => send("DELETE");
</script>
</html>`;
