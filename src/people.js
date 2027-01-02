"use strict";
// ExLauncher: public profiles, roles and the pixel star of X1ps visuals.

// A big four-pointed star and a small one, 14×11 pixels.
const STAR_ART = [
  "....w.........",
  "....w......s..",
  "...www....sss.",
  "...www.....s..",
  "..wwwww.......",
  "wwwwwwwww.....",
  "..wwwww.......",
  "...www........",
  "...www........",
  "....w.........",
  "....w.........",
];

function starMark() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 14 11");
  svg.setAttribute("class", "x-star");
  svg.setAttribute("aria-hidden", "true");
  STAR_ART.forEach((row, y) =>
    [...row].forEach((ink, x) => {
      if (ink === ".") return;
      const dot = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      for (const [name, value] of Object.entries({ x, y, width: 1.04, height: 1.04, class: ink })) dot.setAttribute(name, value);
      svg.append(dot);
    }),
  );
  return svg;
}

/** Puts a nick into a box, with the star on its left for those who have it. */
function drawNick(box, name, profile) {
  box.replaceChildren(...(profile?.star ? [starMark()] : []), name);
  return box;
}
const nickOf = (profile) => drawNick(el("span", { class: "nick" }), profile.username, profile);

const ROLE_STYLES = { "Разработчик": "dev", "Бета-тестер": "beta" };
const roleChips = (profile) => (profile.roles?.length ? profile.roles : ["Игрок"]).map((role) => el("span", { class: `role ${ROLE_STYLES[role] ?? ""}` }, String(role).slice(0, 30)));

/** My own nick on the home page, in the header and in the profile. */
function drawMyNick() {
  for (const id of ["home-nick", "profile-name"]) drawNick($(id), settings.username, me);
  if (!me) return;
  drawNick($("my-name"), me.username, me);
  $("my-roles").replaceChildren(...roleChips(me));
}

/** The public profile of a friend (or of someone who asks to be one). */
function openProfile(id) {
  const person = [...friends, ...incoming, ...sent].find((item) => item.profile.id === id);
  if (!person) return;
  const { profile } = person;
  const isFriend = friends.includes(person);
  const status = statusOf(profile);
  const hoursPlayed = Math.floor(profile.play_seconds / 3600);
  $("person-picture").replaceChildren(playerPicture(profile));
  drawNick($("person-name"), profile.username, profile);
  $("person-roles").replaceChildren(...roleChips(profile));
  $("person-status").textContent = status.kind ? status.text : "Не в сети";
  $("person-status").className = `status ${status.kind}`;
  $("person-level").textContent = String(levelOf(profile));
  $("person-time").textContent = `${hoursPlayed} ч ${Math.floor((profile.play_seconds % 3600) / 60)} мин`;
  $("person-chat").hidden = !isFriend;
  $("person-chat").onclick = () => {
    $("person-dialog").close();
    openTab("friends");
    startChat(profile.id);
  };
  const join = isFriend ? joinButton(profile) : null;
  $("person-join").replaceChildren(...(join ? [join] : []));
  join?.addEventListener("click", () => $("person-dialog").close());
  $("person-dialog").showModal();
}

/** A click anywhere on the row, but not on its buttons, opens the profile. */
function opensProfile(row, id) {
  row.classList.add("opens-profile");
  row.tabIndex = 0;
  row.addEventListener("click", (event) => !event.target.closest("button, .menu") && openProfile(id));
  row.addEventListener("keydown", (event) => event.key === "Enter" && event.target === row && openProfile(id));
  return row;
}

$("person-dialog").addEventListener("click", (event) => event.target === $("person-dialog") && $("person-dialog").close());
