"use strict";
// ExLauncher: the battle pass. Experience, rewards and purchases live on the
// server (supabase/pass.sql); this file only shows them.

const TASKS = [
  { title: "Поиграть 30 минут", xp: 300, goal: 30, done: (day) => Math.floor(day.seconds / 60), unit: "мин" },
  { title: "15 минут в игре, пока играет друг", xp: 200, goal: 15, done: (day) => Math.floor(day.together / 60), unit: "мин" },
  { title: "Написать другу в чате", xp: 100, goal: 1, done: (day) => (day.wrote ? 1 : 0), unit: "" },
];
const KINDS = { frame: ["рамка", "рамки", "рамок"], color: ["цвет ника", "цвета ника", "цветов ника"], title: ["титул", "титула", "титулов"], button: ["вид кнопки запуска", "вида кнопки запуска", "видов кнопки запуска"] };
const WORN = { frame: "frame", color: "name_color", title: "title", button: "launch_skin" };

let pass = null; // the answer of pass_state
let passTimer = null; // looks for a payment

// ---------------------------------------------------------------------------
// Looks: frames and name colours of me and my friends
// ---------------------------------------------------------------------------

/** Item names come from the server and become CSS classes, so they are checked. */
const look = (prefix, item) => (/^[a-z]{1,20}$/.test(item ?? "") ? `${prefix}-${item}` : "");

const colored = (text, item) => el("span", { class: `name-look ${look("nc", item)}` }, text);
const nameOf = (profile) => colored(profile.username, profile.name_color);
const titleOf = (profile) => (profile.title ? el("span", { class: "title-tag" }, profile.title.slice(0, 40)) : null);

function addFrame(box, item) {
  for (const name of [...box.classList]) if (name === "framed" || name.startsWith("fr-")) box.classList.remove(name);
  const frame = look("fr", item);
  if (frame) box.classList.add("framed", frame);
  return box;
}

/** My own frame, name colour and launch button. */
function drawOwnLook() {
  addFrame($("profile-avatar"), me?.frame);
  $("profile-name").replaceChildren(colored(settings.username, me?.name_color));
  $("home-nick").replaceChildren(colored(settings.username, me?.name_color));
  $("launch").dataset.skin = look("x", me?.launch_skin).slice(2);
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

const passLevel = () => Math.min(Math.floor(pass.xp / pass.level_xp), pass.levels);
const isClaimed = (reward) => pass.claims.some(([level, premium]) => level === reward.level && premium === reward.premium);
const isReady = (reward) => reward.level <= passLevel() && (pass.premium || !reward.premium) && !isClaimed(reward);
const readyRewards = () => (pass ? pass.rewards.filter(isReady).length : 0);

async function loadPass() {
  if (!me) {
    pass = null;
    return drawPass();
  }
  pass = dataOf(await db.rpc("pass_state"));
  if (pass?.premium && passTimer) {
    stopPassTimer();
    toast("Премиум-пропуск открыт. Заберите награды!");
  }
  drawPass();
}

async function openPassTab() {
  drawPass();
  await connectFriends().catch(() => {});
  await guard(loadPass);
  // Show the level where the player is now.
  $("pass-track").querySelector(".now")?.scrollIntoView({ inline: "center", block: "nearest" });
}

function preview(reward) {
  if (reward.kind === "roubles") return giftPicture("common");
  if (reward.kind === "frame") return addFrame(el("span", { class: "avatar pass-head" }, (settings.username || "?").charAt(0).toUpperCase()), reward.item);
  if (reward.kind === "color") return el("span", { class: "pass-nick" }, colored(settings.username, reward.item));
  if (reward.kind === "title") return el("span", { class: "title-tag" }, reward.name);
  return el("span", { class: "pass-launch", "data-skin": reward.item }, el("i", {}), "Запустить");
}

const KIND_NAMES = { roubles: "Рубли", frame: "Рамка", color: "Цвет ника", title: "Титул", button: "Кнопка" };

const isWorn = (reward) => reward.kind !== "roubles" && Boolean(me?.[WORN[reward.kind]]) && me[WORN[reward.kind]] === (reward.kind === "title" ? reward.name : reward.item);

function rewardCard(reward) {
  if (!reward) return el("span", { class: "pass-empty" });
  const claimed = isClaimed(reward);
  const ready = isReady(reward);
  const worn = claimed && isWorn(reward);
  const state = worn ? "Надето" : claimed ? (reward.kind === "roubles" ? "Получено" : "Надеть") : ready ? "Забрать" : KIND_NAMES[reward.kind];
  const button = el(
    "button",
    { type: "button", class: `pass-card ${reward.premium ? "premium" : ""} ${worn ? "worn" : claimed ? "claimed" : ready ? "ready" : "locked"}`, title: `${KIND_NAMES[reward.kind]}: ${reward.name}` },
    el("span", { class: "pass-preview" }, preview(reward)),
    // A title already shows its own name.
    reward.kind === "title" ? null : el("strong", {}, reward.name),
    el("small", {}, state),
  );
  button.onclick = () => {
    if (ready) return guard(claimRewards);
    if (claimed && reward.kind !== "roubles") return guard(() => wear(reward, worn));
    if (reward.premium && !pass.premium) return openPassDialog();
    if (!claimed) toast(`Откроется на уровне ${reward.level}.`);
  };
  return button;
}

function drawPass() {
  const ready = readyRewards();
  $("pass-badge").hidden = !ready;
  $("pass-badge").textContent = String(ready);
  showBell();
  $("pass-guest").hidden = Boolean(me);
  $("pass-main").hidden = !pass;
  if (!pass) return;

  const level = passLevel();
  const full = level === pass.levels;
  const inLevel = full ? pass.level_xp : pass.xp % pass.level_xp;
  const days = Math.ceil((Date.parse(pass.ends_at) - Date.now()) / 86_400_000);
  $("pass-name").textContent = `Сезон «${pass.name}»`;
  $("pass-days").textContent = pass.active ? `Осталось ${days} ${plural(days, "день", "дня", "дней")}` : "Сезон закончился, награды ещё можно забрать";
  $("pass-level").textContent = String(level);
  $("pass-fill").style.width = `${(inLevel / pass.level_xp) * 100}%`;
  $("pass-xp").textContent = full ? "Все уровни пройдены" : `${inLevel} из ${pass.level_xp} опыта до уровня ${level + 1}`;
  $("pass-claim").hidden = !ready;
  $("pass-claim").textContent = `Забрать всё (${ready})`;
  $("pass-buy").hidden = pass.premium || !pass.active;
  $("pass-buy").textContent = `Купить ${priceText()}`;
  $("pass-owned").hidden = !pass.premium;

  const find = (number, premium) => pass.rewards.find((reward) => reward.level === number && reward.premium === premium);
  const scroll = $("pass-track").scrollLeft;
  $("pass-track").replaceChildren(
    ...Array.from({ length: pass.levels }, (_, index) => {
      const number = index + 1;
      const now = number === Math.min(level + 1, pass.levels);
      return el("div", { class: `pass-step ${number <= level ? "done" : ""} ${now ? "now" : ""}` }, rewardCard(find(number, false)), el("b", {}, String(number)), rewardCard(find(number, true)));
    }),
  );
  $("pass-track").scrollLeft = scroll;

  $("pass-tasks").replaceChildren(
    ...TASKS.map((task) => {
      const made = Math.min(task.done(pass.today), task.goal);
      const done = made >= task.goal;
      return el(
        "div",
        { class: `pass-task ${done ? "done" : ""}` },
        el("span", {}, el("strong", {}, task.title), el("small", {}, done ? "Выполнено" : task.unit ? `${made} из ${task.goal} ${task.unit}` : "Ещё не выполнено")),
        el("em", {}, `+${task.xp}`),
        el("i", { style: `width:${(made / task.goal) * 100}%` }),
      );
    }),
  );
}

const priceText = () => `${Number(pass.price).toLocaleString("ru")} ₽`;

async function claimRewards() {
  const count = readyRewards();
  const won = dataOf(await db.rpc("pass_claim"));
  if (won) {
    store.write("roubles", roubles() + won);
    showRoubles();
  }
  await loadPass();
  toast(`Получено наград: ${count}.${won ? ` Из них +${won} ₽.` : ""} Нажмите на награду, чтобы надеть её.`);
}

async function wear(reward, takeOff) {
  dataOf(await db.rpc("pass_equip", { what: reward.kind, which: takeOff ? "" : reward.item }));
  await setPresence();
  drawOwnLook();
  drawPass();
}

// ---------------------------------------------------------------------------
// Buying
// ---------------------------------------------------------------------------

function openPassDialog() {
  if (!pass.active) return toast("Сезон закончился.");
  const premium = pass.rewards.filter((reward) => reward.premium);
  $("pass-dialog-list").replaceChildren(
    ...Object.entries(KINDS).map(([kind, forms]) => {
      const list = premium.filter((reward) => reward.kind === kind);
      return el("div", {}, el("span", { class: "pass-preview" }, preview(list.at(-1))), el("span", {}, `${list.length} ${plural(list.length, ...forms)}`));
    }),
  );
  const open = passLevel();
  const until = new Date(pass.ends_at).toLocaleDateString("ru", { day: "numeric", month: "long" });
  $("pass-dialog-text").textContent = `${open ? `Сразу откроются премиум-награды за ${open} ${plural(open, "уровень", "уровня", "уровней")}. ` : ""}Опыт копится до ${until}, полученные награды остаются навсегда.`;
  $("pass-pay").textContent = `Купить за ${priceText()}`;
  $("pass-dialog").showModal();
}

function stopPassTimer() {
  clearInterval(passTimer);
  passTimer = null;
}

$("pass-buy").addEventListener("click", openPassDialog);
$("pass-claim").addEventListener("click", () => guard(claimRewards));
$("pass-login").addEventListener("click", () => openTab("friends"));
$("pass-pay").addEventListener("click", () =>
  guard(async () => {
    $("pass-pay").disabled = true;
    try {
      const { data, error } = await db.functions.invoke("pass/order", { method: "POST", body: {} });
      if (error) throw new Error((await error.context?.json?.().catch(() => null))?.error ?? "Оплата сейчас недоступна. Проверьте интернет.");
      await invoke("open_link", { url: data.url });
      $("pass-dialog").close();
      toast("Открыл оплату в браузере. После неё премиум включится сам.");
      stopPassTimer();
      const until = Date.now() + 20 * 60_000;
      passTimer = setInterval(() => (Date.now() > until ? stopPassTimer() : loadPass().catch(() => {})), 10_000);
    } finally {
      $("pass-pay").disabled = false;
    }
  }),
);
// The mouse wheel turns the levels sideways.
$("pass-track").addEventListener("wheel", (event) => {
  if (event.deltaX || !event.deltaY) return;
  event.preventDefault();
  $("pass-track").scrollLeft += event.deltaY;
}, { passive: false });
// The time in the game gives experience, so the numbers are renewed now and then.
setInterval(() => me && loadPass().catch(() => {}), 5 * 60_000);
