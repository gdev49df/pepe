// Buying the premium battle pass.
// Secrets (Supabase -> Edge Functions -> Secrets): PAY_API_KEY and PAY_SECRET.
// The callback URL of the payment terminal: <project>/functions/v1/pass/webhook
import { createClient } from "npm:@supabase/supabase-js@2.121.0";

const PAY_API = "https://rollypay.io/api/v1/payments";
const PROJECT = Deno.env.get("SUPABASE_URL")!;
const SELF = `${PROJECT}/functions/v1/pass`;
const db = createClient(PROJECT, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
  "access-control-allow-methods": "POST, GET, OPTIONS",
};
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { ...CORS, "cache-control": "no-store" } });
const text = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

async function signatureOk(request: Request, body: string, secret: string) {
  const given = request.headers.get("x-signature") ?? "";
  if (!/^[0-9a-f]{64}$/i.test(given)) return false;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const bytes = Uint8Array.from(given.match(/../g)!, (pair) => parseInt(pair, 16));
  return crypto.subtle.verify("HMAC", key, bytes, encoder.encode(`${request.headers.get("x-timestamp")}.${body}`));
}

/** Makes an order for the running season and returns the link that opens the payment. */
async function order(request: Request) {
  const key = Deno.env.get("PAY_API_KEY");
  if (!key || !Deno.env.get("PAY_SECRET")) return json({ error: "Покупка пропуска скоро откроется." }, 503);
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  const { data: { user } } = await db.auth.getUser(token);
  if (!user) return json({ error: "Войдите в аккаунт заново." }, 401);

  const now = new Date().toISOString();
  const { data: season } = await db.from("pass_seasons").select("*").lte("starts_at", now).gt("ends_at", now).order("starts_at", { ascending: false }).limit(1).maybeSingle();
  if (!season) return json({ error: "Сезон закончился. Дождитесь нового." }, 409);
  const { data: progress } = await db.from("pass_progress").select("premium").eq("user_id", user.id).eq("season", season.id).maybeSingle();
  if (progress?.premium) return json({ error: "Премиум уже куплен." }, 409);

  // An unpaid order of the last minutes is used again, so that nobody pays twice.
  const recent = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const { data: orders } = await db.from("pass_orders").select("id, pay_url, status, created_at").eq("user_id", user.id).eq("season", season.id).gt("created_at", recent(60)).order("created_at", { ascending: false });
  const open = orders?.find((item) => item.status === "new" && item.pay_url && new Date(item.created_at).toISOString() > recent(10));
  if (open) return json({ url: `${SELF}/go/${open.id}` });
  if ((orders?.length ?? 0) >= 10) return json({ error: "Слишком много попыток. Подождите час." }, 429);

  const { data: made, error } = await db.from("pass_orders").insert({ user_id: user.id, season: season.id, amount: season.price }).select().single();
  if (error) throw error;
  const answer = await fetch(PAY_API, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "x-nonce": crypto.randomUUID() },
    body: JSON.stringify({
      amount: Number(season.price).toFixed(2),
      payment_currency: "RUB",
      order_id: made.id,
      description: `ExLauncher: премиум-пропуск, сезон «${season.name}»`,
      success_redirect_url: `${SELF}/done`,
    }),
  });
  const payUrl = answer.ok ? (await answer.json().catch(() => null))?.pay_url : null;
  if (typeof payUrl !== "string" || !payUrl.startsWith("https://")) {
    console.error("payment not created", answer.status);
    return json({ error: "Оплата не открылась. Попробуйте через минуту." }, 502);
  }
  await db.from("pass_orders").update({ pay_url: payUrl }).eq("id", made.id);
  return json({ url: `${SELF}/go/${made.id}` });
}

async function webhook(request: Request) {
  const secret = Deno.env.get("PAY_SECRET");
  if (!secret) return json({ error: "closed" }, 503);
  const body = await request.text();
  if (body.length > 20_000 || !(await signatureOk(request, body, secret))) return json({ error: "signature" }, 403);
  const event = JSON.parse(body);
  // Test payments never give anything.
  if (event.test || (event.currency && event.currency !== "RUB") || !/^[0-9a-f-]{36}$/i.test(event.order_id ?? "") || !event.status) return json({ ok: true });
  const { error } = await db.rpc("pass_payment", { order_id: event.order_id, new_status: event.status, paid_amount: Number(event.amount) || 0 });
  if (error) throw error; // the payment service repeats the report
  return json({ ok: true });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
  const [action, id] = new URL(request.url).pathname.split("/pass/")[1]?.split("/") ?? [];
  try {
    if (request.method === "POST" && action === "order") return await order(request);
    if (request.method === "POST" && action === "webhook") return await webhook(request);
    if (request.method === "GET" && action === "done") return text("Спасибо! Вернитесь в ExLauncher: премиум-пропуск включится сам в течение минуты.");
    if (request.method === "GET" && action === "go" && /^[0-9a-f-]{36}$/i.test(id ?? "")) {
      const { data } = await db.from("pass_orders").select("pay_url, status").eq("id", id).maybeSingle();
      if (data?.status === "new" && data.pay_url) return new Response(null, { status: 303, headers: { location: data.pay_url, "cache-control": "no-store" } });
      return text(data?.status === "paid" ? "Уже оплачено. Вернитесь в ExLauncher." : "Ссылка устарела. Нажмите «Купить» в лаунчере ещё раз.", data ? 200 : 404);
    }
    return json({ error: "not_found" }, 404);
  } catch (error) {
    console.error(error);
    return json({ error: "Ошибка сервера. Попробуйте позже." }, 500);
  }
});
