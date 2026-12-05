import configuration from "./firebase-config.js";
import { createStudioConnection } from "./studio-connection.mjs";
import { albumCategories, albumDate, findAlbums, loadPublicAlbums } from "./albums-content.mjs";
const $ = selector => document.querySelector(selector), grid = $("#album-grid"), status = $("#album-status");
const connection = createStudioConnection({ configuration, publicMetadata: true });
let albums = [], visible = 9, loaded = false;
function cardFor(album) {
  const article = document.createElement("article"); article.className = "album-card";
  const cover = document.createElement("a"); cover.className = "album-cover"; cover.href = "/album/" + album.id; cover.setAttribute("aria-label", "View album: " + album.title);
  if (album.has_cover) connection.resolve().then(origin => {
    if (!cover.isConnected) return;
    const image = document.createElement("img"); image.src = origin + `/api/albums/${album.id}/cover`; image.alt = album.title + " album cover"; image.loading = "lazy"; image.decoding = "async"; image.referrerPolicy = "no-referrer"; image.addEventListener("error", () => image.remove(), { once: true }); cover.append(image);
  }).catch(() => {});
  const copy = document.createElement("div"); copy.className = "album-card-copy";
  const category = document.createElement("p"); category.className = "album-card-category"; category.textContent = albumCategories[album.category];
  const title = document.createElement("h3"); title.textContent = album.title;
  const event = document.createElement("p"); event.className = "album-card-event"; event.textContent = [album.event_name, albumDate(album.event_date)].filter(Boolean).join(" · "); copy.append(category,title,event);
  if (album.description) { const description = document.createElement("p"); description.className = "album-card-description"; description.textContent = album.description; copy.append(description); }
  const view = document.createElement("a"); view.href = "/album/" + album.id; view.className = "album-view"; view.textContent = "Open flipbook"; copy.append(view); article.append(cover,copy); return article;
}
function render() {
  const matches = findAlbums(albums, { query: $("#album-query").value, category: $("#album-category").value });
  grid.replaceChildren(...matches.slice(0,visible).map(cardFor)); $("#album-empty").hidden = !loaded || !!albums.length; $("#album-no-results").hidden = !loaded || !albums.length || !!matches.length; $("#more-albums").hidden = matches.length <= visible;
  $("#album-count").textContent = loaded ? `${matches.length} ${matches.length === 1 ? "album" : "albums"}` : ""; $("#album-filters").hidden = loaded && !albums.length;
}
async function load() {
  status.textContent = "Opening the album collection…"; $("#reload-albums").hidden = true;
  try { if (!configuration.enabled) throw new Error("The album collection is temporarily unavailable."); albums = await loadPublicAlbums({ projectId: configuration.firebase.projectId }); loaded = true; visible = 9; status.textContent = ""; render(); }
  catch (error) { status.textContent = error.message; $("#reload-albums").hidden = false; }
}
$("#album-filters").addEventListener("submit", event => event.preventDefault());
for (const selector of ["#album-query", "#album-category"]) $(selector).addEventListener("input", () => { visible = 9; render(); });
$("#more-albums").addEventListener("click", () => { visible += 9; render(); }); $("#reload-albums").addEventListener("click",load); load();
