"use strict";
// ExLauncher: the battle pass. Experience, rewards and purchases live on the
// server (supabase/pass.sql); this file only shows them.

const TASKS = [
  { title: "Поиграть 30 минут", xp: 300, goal: 30, done: (day) => Math.floor(day.seconds / 60), unit: "мин" },
  { title: "15 минут в игре, пока играет друг", xp: 200, goal: 15, done: (day) => Math.floor(day.together / 60), unit: "мин" },
  { title: "Написать другу в чате", xp: 100, goal: 1, done: (day) => (day.wrote ? 1 : 0), unit: "" },
];
const KINDS = { badge: ["значок у ника", "значка у ника", "значков у ника"], frame: ["рамка", "рамки", "рамок"], color: ["цвет ника", "цвета ника", "цветов ника"], button: ["вид кнопки запуска", "вида кнопки запуска", "видов кнопки запуска"] };
const WORN = { frame: "frame", color: "name_color", title: "title", button: "launch_skin", badge: "badge" };

let pass = null; // the answer of pass_state
let passTimer = null; // looks for a payment

// ---------------------------------------------------------------------------
// Looks: frames and name colours of me and my friends
// ---------------------------------------------------------------------------

/** Item names come from the server and become CSS classes, so they are checked. */
const look = (prefix, item) => (/^[a-z]{1,20}$/.test(item ?? "") ? `${prefix}-${item}` : "");

const colored = (text, item) => el("span", { class: `name-look ${look("nc", item)}` }, text);
// Pixel pictures shown next to the nick, 8×8. Each letter is a colour of BADGE_INK.
const BADGES = {
  snowflake: ["...w....", ".w.w.w..", "..www...", "wwwbwww.", "..www...", ".w.w.w..", "...w....", "........"],
  apple: ["....g...", "...n....", ".rr.rr..", "rwrrrrr.", "rrrrrrr.", "rrrrrrr.", ".rrrrr..", "..r.r..."],
  pickaxe: [".ssss...", "....sss.", ".....ns.", "....n.s.", "...n..s.", "..n.....", ".n......", "n......."],
  heart: [".rr..rr.", "rwrrrrrr", "rrrrrrrr", "rrrrrrrr", ".rrrrrr.", "..rrrr..", "...rr...", "........"],
  sword: ["......bb", ".....bwb", "....bwb.", "y..bwb..", ".yybb...", "..yy....", ".n.yy...", "n......."],
  potion: ["..nn....", "..ww....", "..ww....", ".wppw...", "wppwpw..", "wppppw..", "wppppw..", ".wwww..."],
  bomb: [".....y..", "....o...", "...s....", ".kkkk...", "kkwkkk..", "kwkkkk..", "kkkkkk..", ".kkkk..."],
  ghost: ["..wwww..", ".wwwwww.", "wwkwwkww", "wwkwwkww", "wwwwwwww", "wwwwwwww", "wwwwwwww", "w.ww.w.w"],
  diamond: ["........", ".bbbbbb.", "bwwbbbbb", "bbwbbbbb", ".bbbbbb.", "..bbbb..", "...bb...", "........"],
  fire: ["...o....", "...oo...", "..ooo.o.", ".ooyooo.", "ooyyyoo.", "ooywyyo.", ".oywwyo.", "..oyyo.."],
  crown: ["........", "y..yy..y", "yy.yy.yy", "yyyyyyyy", "yryybyyr", "yyyyyyyy", "oooooooo", "........"],
  skull: [".wwwwww.", "wwwwwwww", "wkkwwkkw", "wkkwwkkw", "wwwkkwww", ".wwwwww.", ".w.ww.w.", "........"],
};
const BADGE_INK = { w: "#f4f7ff", b: "#52c7ff", g: "#5fd07f", n: "#9a6a3c", r: "#ff5a6a", s: "#aab3c5", y: "#ffd35c", o: "#ff8a2e", p: "#c774ff", k: "#454352" };

function badgePicture(item) {
  if (!Object.hasOwn(BADGES, item ?? "")) return null;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 8 8");
  svg.setAttribute("class", "badge-art");
  BADGES[item].forEach((row, y) =>
    [...row].forEach((ink, x) => {
      if (ink === ".") return;
      const dot = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      for (const [name, value] of Object.entries({ x, y, width: 1.03, height: 1.03, fill: BADGE_INK[ink] })) dot.setAttribute(name, value);
      svg.append(dot);
    }),
  );
  return svg;
}

/** A nick with its colour and badge. */
const decorated = (text, color, item) => el("span", { class: "nick" }, colored(text, color), badgePicture(item) ?? "");
const nameOf = (profile) => decorated(profile.username, profile.name_color, profile.badge);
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
  $("profile-name").replaceChildren(decorated(settings.username, me?.name_color, me?.badge));
  $("home-nick").replaceChildren(decorated(settings.username, me?.name_color, me?.badge));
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
  showMyLevel(false);
  drawScroll();
}

const initial = () => (settings.username || "?").charAt(0).toUpperCase();

function preview(reward) {
  if (reward.kind === "badge") return badgePicture(reward.item);
  if (reward.kind === "frame") return addFrame(el("span", { class: "avatar pass-head" }, initial()), reward.item);
  if (reward.kind === "color") return el("span", { class: "pass-nick" }, colored(settings.username, reward.item));
  if (reward.kind === "title") return el("span", { class: "title-tag" }, reward.name);
  return el("span", { class: "pass-launch", "data-skin": reward.item }, el("i", {}), "Запустить");
}

const KIND_NAMES = { badge: "Значок", frame: "Рамка", color: "Цвет ника", title: "Титул", button: "Кнопка" };

const isWorn = (reward) => Boolean(me?.[WORN[reward.kind]]) && me[WORN[reward.kind]] === (reward.kind === "title" ? reward.name : reward.item);

function rewardCard(reward) {
  if (!reward) return el("span", { class: "pass-empty" });
  const claimed = isClaimed(reward);
  const ready = isReady(reward);
  const worn = claimed && isWorn(reward);
  const state = worn ? "Надето" : claimed ? "Надеть" : ready ? "Забрать" : KIND_NAMES[reward.kind];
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
    openLook(reward);
  };
  return button;
}

// ---------------------------------------------------------------------------
// Trying a reward on
// ---------------------------------------------------------------------------

/** Shows how I would look with the reward, on top of what I wear now. */
function openLook(reward) {
  const worn = { frame: me?.frame, color: me?.name_color, title: me?.title, button: me?.launch_skin, badge: me?.badge };
  worn[reward.kind] = reward.kind === "title" ? reward.name : reward.item;
  const claimed = isClaimed(reward);
  const on = claimed && isWorn(reward);
  $("look-kind").textContent = `${KIND_NAMES[reward.kind]} · уровень ${reward.level} · ${reward.premium ? "премиум" : "бесплатно"}`;
  $("look-name").textContent = reward.name;
  $("look-stage").replaceChildren(
    addFrame(el("span", { class: "avatar look-head" }, initial()), worn.frame),
    el("strong", {}, decorated(settings.username, worn.color, worn.badge)),
    worn.title ? el("span", { class: "title-tag" }, worn.title) : "",
    el("span", { class: "pass-launch look-launch", "data-skin": worn.button ?? "" }, el("i", {}), "Запустить"),
  );
  const locked = reward.premium && !pass.premium;
  $("look-note").textContent = claimed ? "Награда ваша." : locked ? "Эта награда входит в премиум-пропуск." : `Откроется на уровне ${reward.level}.`;
  const action = $("look-action");
  action.hidden = !claimed && !(locked && pass.active);
  action.textContent = claimed ? (on ? "Снять" : "Надеть") : `Купить за ${priceText()}`;
  action.onclick = () => {
    $("look-dialog").close();
    if (claimed) return guard(() => wear(reward, on));
    openPassDialog();
  };
  $("look-dialog").showModal();
}

// ---------------------------------------------------------------------------
// Moving along the levels: arrows, the slider, the wheel and dragging
// ---------------------------------------------------------------------------

const track = () => $("pass-track");

function drawScroll() {
  const room = track().scrollWidth - track().clientWidth;
  const at = room > 0 ? track().scrollLeft / room : 0;
  $("pass-slider").value = String(Math.round(at * 1000));
  $("pass-prev").disabled = at <= 0.001;
  $("pass-next").disabled = at >= 0.999;
}

const turnPage = (side) => track().scrollBy({ left: side * Math.max(track().clientWidth - 108, 108), behavior: "smooth" });
const showMyLevel = (smooth) => {
  const step = track().querySelector(".now");
  if (step) track().scrollTo({ left: step.offsetLeft - (track().clientWidth - step.offsetWidth) / 2, behavior: smooth ? "smooth" : "auto" });
};

function drawPass() {
  drawWardrobe();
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
      return el("div", { class: `pass-step ${number <= level ? "done" : ""} ${now ? "now" : ""} ${number % 10 === 0 ? "big" : ""}` }, rewardCard(find(number, false)), el("b", {}, String(number)), rewardCard(find(number, true)));
    }),
  );
  $("pass-track").scrollLeft = scroll;
  drawScroll();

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
  dataOf(await db.rpc("pass_claim"));
  await loadPass();
  toast(`Получено наград: ${count}. Нажмите на награду, чтобы надеть её.`);
}

async function wear(reward, takeOff) {
  dataOf(await db.rpc("pass_equip", { what: reward.kind, which: takeOff ? "" : reward.item }));
  await setPresence();
  drawOwnLook();
  drawPass();
}

// ---------------------------------------------------------------------------
// The wardrobe in the profile: everything I own, of this and earlier seasons
// ---------------------------------------------------------------------------

const WARDROBE = { badge: "Значки", frame: "Рамки", color: "Цвета ника", title: "Титулы", button: "Кнопка запуска" };

function drawWardrobe() {
  $("wardrobe").hidden = !me || !pass;
  if (!me || !pass) return;
  $("wardrobe-look").replaceChildren(
    addFrame(el("span", { class: "avatar look-head" }, initial()), me.frame),
    el("strong", {}, decorated(settings.username, me.name_color, me.badge)),
    me.title ? el("span", { class: "title-tag" }, me.title) : "",
    el("span", { class: "pass-launch look-launch", "data-skin": me.launch_skin ?? "" }, el("i", {}), "Запустить"),
  );
  if (!pass.owned.length) {
    const open = el("button", { type: "button", class: "btn primary" }, "Открыть батл пасс");
    open.onclick = () => openTab("pass");
    return $("wardrobe-items").replaceChildren(el("p", { class: "hint" }, "Здесь появятся награды, которые вы заберёте в батл пассе."), open);
  }
  $("wardrobe-items").replaceChildren(
    ...Object.entries(WARDROBE).flatMap(([kind, heading]) => {
      const list = pass.owned.filter((item) => item.kind === kind);
      if (!list.length) return [];
      const chips = list.map((item) => {
        const on = isWorn(item);
        const chip = el(
          "button",
          { type: "button", class: `wear-chip ${on ? "worn" : ""}`, "aria-pressed": String(on), title: `${KIND_NAMES[kind]}: ${item.name}` },
          // A title already shows its own name.
          el("span", { class: "pass-preview" }, preview(item)),
          kind === "title" ? null : el("strong", {}, item.name),
          el("small", {}, on ? "Снять" : "Надеть"),
        );
        chip.onclick = () => guard(() => wear(item, on));
        return chip;
      });
      return [el("h3", {}, heading), el("div", { class: "wear-list" }, ...chips)];
    }),
  );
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
$("pass-prev").addEventListener("click", () => turnPage(-1));
$("pass-next").addEventListener("click", () => turnPage(1));
$("pass-here").addEventListener("click", () => showMyLevel(true));
$("pass-slider").addEventListener("input", () => {
  track().scrollLeft = ($("pass-slider").value / 1000) * (track().scrollWidth - track().clientWidth);
});
track().addEventListener("scroll", drawScroll, { passive: true });
window.addEventListener("resize", () => pass && drawScroll());
track().addEventListener("wheel", (event) => {
  if (event.deltaX || !event.deltaY) return;
  event.preventDefault();
  track().scrollLeft += event.deltaY;
}, { passive: false });

// Dragging with the mouse; a drag must not press the card under it.
let drag = null;
let dragged = false;
track().addEventListener("pointerdown", (event) => {
  dragged = false;
  if (event.button === 0 && event.pointerType === "mouse") drag = { x: event.clientX, left: track().scrollLeft };
});
window.addEventListener("pointermove", (event) => {
  if (!drag) return;
  if (!(event.buttons & 1)) return (drag = null);
  const moved = event.clientX - drag.x;
  if (Math.abs(moved) > 5) dragged = true;
  if (dragged) track().scrollLeft = drag.left - moved;
  track().classList.toggle("dragging", dragged);
});
window.addEventListener("pointerup", () => {
  drag = null;
  track().classList.remove("dragging");
});
track().addEventListener("click", (event) => {
  if (!dragged) return;
  dragged = false;
  event.stopPropagation();
  event.preventDefault();
}, true);
// The time in the game gives experience, so the numbers are renewed now and then.
setInterval(() => me && loadPass().catch(() => {}), 5 * 60_000);
