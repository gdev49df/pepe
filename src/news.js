"use strict";
// ExLauncher: the news card on the home page. News come from the "news" table.

const NEWS_HIDDEN = "newsHidden";
let newsItems = [];

const newsDate = (item) => new Date(item.created_at).toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
const newsMeta = (item) => `${newsDate(item)} · ${item.tag}`;

function newsPicture(item) {
  const box = el("span", { class: "news-picture" });
  const address = String(item.image_url ?? "");
  if (address.startsWith("https://")) {
    const picture = el("img", { src: address, alt: "" });
    picture.addEventListener("error", () => picture.replaceWith(icon("cube")));
    box.append(picture);
  } else box.append(icon("cube"));
  return box;
}

function drawNews() {
  const item = newsItems[0];
  const shown = Boolean(item) && item.id > Number(localStorage.getItem(NEWS_HIDDEN) ?? 0);
  $("news-card").hidden = !shown;
  $("tab-play").classList.toggle("has-news", shown);
  if (!shown) return;
  $("news-image").replaceChildren(newsPicture(item));
  $("news-meta").textContent = newsMeta(item);
  $("news-title").textContent = item.title;
  $("news-title").title = item.title;
  $("news-text").textContent = item.body;
}

/** One news item in full, or all of them. */
function openNews(items) {
  $("news-list").replaceChildren(
    ...items.map((item) =>
      el(
        "article",
        { class: "news-item" },
        el("small", {}, newsMeta(item)),
        el("h3", {}, item.title),
        el("p", {}, item.body),
        item.link ? el("button", { type: "button", class: "btn", onclick: () => guard(() => invoke("open_link", { url: item.link })) }, "Открыть ссылку") : null,
      ),
    ),
  );
  $("news-dialog").showModal();
}

async function loadNews() {
  await connectFriends();
  newsItems = dataOf(await db.from("news").select("*").order("id", { ascending: false }).limit(20)) ?? [];
  drawNews();
}

$("news-read").addEventListener("click", () => openNews(newsItems.slice(0, 1)));
$("news-all").addEventListener("click", () => openNews(newsItems));
$("news-close").addEventListener("click", () => {
  localStorage.setItem(NEWS_HIDDEN, String(newsItems[0]?.id ?? 0));
  drawNews();
});
$("news-dialog").addEventListener("click", (event) => event.target === $("news-dialog") && $("news-dialog").close());

// Fresh news at start and every ten minutes; without a connection the card just stays away.
const refreshNews = () => loadNews().catch(() => {});
refreshNews();
setInterval(refreshNews, 10 * 60_000);
