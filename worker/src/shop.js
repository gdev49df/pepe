// The market: paid home page backgrounds.
// The launcher makes an order, the player pays on our page, the payment service
// reports it back with a signed request, and the launcher asks what was bought.
import { DurableObject } from "cloudflare:workers";

// Prices in roubles. Change them here and deploy again.
const ITEMS = {
  camp: ["Лагерь у озера", 149],
  lighthouse: ["Маяк на закате", 149],
  balloons: ["Воздушные шары", 149],
  sakura: ["Цветущий сад", 149],
  autumn: ["Осенний домик", 149],
  jungle: ["Водопад в джунглях", 149],
  castle: ["Ночной замок", 249],
  moon: ["Высадка на Луне", 249],
  newyear: ["Новогодняя деревня", 249],
  pirates: ["Пиратский корабль", 249],
};

const PAY_API = "https://rollypay.io/api/v1/payments";
const SUPABASE_URL = "https://wwiiqzqsvgenpxcxibyh.supabase.co";
const SUPABASE_KEY = "sb_publishable_3lXnYzOBvx3p-aV5MWwZPg_hb1_pl5f"; // public
const PICTURES = "https://raw.githubusercontent.com/gdev49df/pepe/main/src/backgrounds";

export class Shop extends DurableObject {
  async create(user, item, price) {
    const id = crypto.randomUUID().replaceAll("-", "");
    await this.ctx.storage.put({
      [`order:${id}`]: { id, user, item, price, status: "new" },
      [`user:${user}:${id}`]: item,
    });
    return id;
  }

  async order(id) {
    return (await this.ctx.storage.get(`order:${id}`)) ?? null;
  }

  async setPayUrl(id, payUrl) {
    const order = await this.order(id);
    if (order) await this.ctx.storage.put(`order:${id}`, { ...order, payUrl });
  }

  /** A report from the payment service. The same report may come many times. */
  async report(id, status, amount) {
    const order = await this.order(id);
    if (!order) return false;
    const taken = order.status === "refunded";
    const back = status === "refunded" || status === "chargeback";
    if (back) order.status = "refunded";
    else if (status === "paid" && !taken && amount === order.price.toFixed(2)) order.status = "paid";
    else if ((status === "expired" || status === "canceled") && order.status === "new") order.status = "closed";
    await this.ctx.storage.put(`order:${id}`, order);
    return true;
  }

  async owned(user) {
    const ids = [...(await this.ctx.storage.list({ prefix: `user:${user}:` })).keys()].map((key) => key.split(":")[2]);
    const items = new Set();
    for (const id of ids) {
      const order = await this.order(id);
      if (order?.status === "paid") items.add(order.item);
    }
    return [...items];
  }
}

const json = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** The Supabase user behind the launcher's token, or null. */
async function userOf(request) {
  const token = request.headers.get("authorization") ?? "";
  if (!token.startsWith("Bearer ")) return null;
  const answer = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_KEY, authorization: token } });
  if (!answer.ok) return null;
  return (await answer.json()).id ?? null;
}

const escape = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

function page(title, body, status = 200, refresh = false) {
  const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">${refresh ? '<meta http-equiv="refresh" content="5">' : ""}
<title>${escape(title)} · ExLauncher</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#151416;color:#eee;font:16px system-ui,sans-serif}
main{width:min(92vw,460px);background:#1f1d21;border:1px solid #302d33;border-radius:16px;padding:24px;text-align:center}
img{width:100%;border-radius:10px;image-rendering:pixelated}
button{width:100%;padding:14px;border:0;border-radius:10px;background:#8a77f8;color:#fff;font:600 16px system-ui;cursor:pointer}
p{color:#a9a5ae}</style></head><body><main>${body}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src https://raw.githubusercontent.com; frame-ancestors 'none'",
    },
  });
}

const note = (title, text, status = 200, refresh = false) =>
  page(title, `<h2>${escape(title)}</h2><p>${escape(text)}</p>`, status, refresh);

async function signatureOk(request, body, secret) {
  const given = request.headers.get("x-signature") ?? "";
  if (!/^[0-9a-f]{64}$/i.test(given)) return false;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const bytes = Uint8Array.from(given.match(/../g), (pair) => parseInt(pair, 16));
  return crypto.subtle.verify("HMAC", key, bytes, encoder.encode(`${request.headers.get("x-timestamp")}.${body}`));
}

export async function handleShop(request, env, url, limited) {
  const shop = env.SHOP.get(env.SHOP.idFromName("main"));
  const ready = Boolean(env.PAY_API_KEY && env.PAY_SECRET);
  const testing = env.PAY_TEST === "1";
  const [, , action, id] = url.pathname.split("/");

  if (action === "webhook" && request.method === "POST") {
    if (!env.PAY_SECRET) return json({ error: "closed" }, 503);
    const body = await request.text();
    if (body.length > 20_000 || !(await signatureOk(request, body, env.PAY_SECRET))) return json({ error: "signature" }, 403);
    let event;
    try {
      event = JSON.parse(body);
    } catch {
      return json({ error: "bad_json" }, 400);
    }
    // Test payments never give anything, except while testing is switched on.
    if (event.test && !testing) return json({ ok: true });
    if (event.currency && event.currency !== "RUB") return json({ ok: true });
    await shop.report(String(event.order_id), event.status, event.amount);
    return json({ ok: true });
  }

  if (action === "catalog" && request.method === "GET") {
    return json({ open: ready, prices: Object.fromEntries(Object.entries(ITEMS).map(([key, [, price]]) => [key, price])) });
  }
  // Only the launcher's own requests are counted; the payment pages refresh themselves.
  if ((action === "owned" || action === "order") && (await limited())) return json({ error: "Слишком много попыток. Подождите минуту." }, 429);

  if (action === "owned" && request.method === "GET") {
    const user = await userOf(request);
    return user ? json({ items: await shop.owned(user) }) : json({ error: "Войдите в аккаунт заново." }, 401);
  }

  if (action === "order" && request.method === "POST") {
    if (!ready) return json({ error: "Маркет ещё не открыт." }, 503);
    const user = await userOf(request);
    if (!user) return json({ error: "Войдите в аккаунт заново." }, 401);
    const item = (await request.json().catch(() => null))?.item;
    if (!Object.hasOwn(ITEMS, item)) return json({ error: "Такого товара нет." }, 400);
    if ((await shop.owned(user)).includes(item)) return json({ error: "Этот фон уже куплен." }, 409);
    return json({ url: `${url.origin}/shop/pay/${await shop.create(user, item, ITEMS[item][1])}` });
  }

  if ((action === "pay" || action === "done") && /^[0-9a-f]{32}$/.test(id ?? "")) {
    const order = await shop.order(id);
    if (!order) return note("Заказ не найден", "Нажмите «Купить» в лаунчере ещё раз.", 404);
    if (order.status === "paid") return note("Оплачено", "Вернитесь в лаунчер: фон уже ваш.");
    if (order.status === "closed") return note("Заказ закрыт", "Нажмите «Купить» в лаунчере ещё раз.");
    if (order.status === "refunded") return note("Деньги возвращены", "Этот заказ отменён.");
    if (action === "done") return note("Проверяем оплату", "Страница обновится сама. Это занимает до минуты.", 200, true);

    const [name, price] = [ITEMS[order.item][0], order.price];
    if (request.method === "GET") {
      return page(
        name,
        `<img src="${PICTURES}/${order.item}.webp" alt=""><h2>${escape(name)}</h2><p>Фон для главной страницы ExLauncher</p>` +
          `<form method="post"><button>Оплатить ${price} ₽</button></form>`,
      );
    }
    if (request.method === "POST") {
      if (!ready) return note("Маркет закрыт", "Попробуйте позже.", 503);
      let payUrl = order.payUrl;
      if (!payUrl) {
        const answer = await fetch(PAY_API, {
          method: "POST",
          headers: { "content-type": "application/json", "x-api-key": env.PAY_API_KEY, "x-nonce": crypto.randomUUID() },
          body: JSON.stringify({
            amount: price.toFixed(2),
            payment_currency: "RUB",
            order_id: id,
            description: `ExLauncher: фон «${name}»`,
            success_redirect_url: `${url.origin}/shop/done/${id}`,
            ...(testing && { test: true }),
          }),
        });
        payUrl = answer.ok ? (await answer.json().catch(() => null))?.pay_url : null;
        if (!payUrl?.startsWith("https://")) {
          console.error("payment not created", answer.status);
          return note("Оплата не открылась", "Попробуйте ещё раз через минуту.", 502);
        }
        await shop.setPayUrl(id, payUrl);
      }
      return new Response(null, { status: 303, headers: { location: payUrl } });
    }
  }
  return json({ error: "not_found" }, 404);
}
