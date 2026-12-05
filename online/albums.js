import configuration from "./firebase-config.js";
import { albumCategories, albumDate, findAlbums, loadPublicAlbums } from "./albums-content.mjs";

const $ = selector => document.querySelector(selector);
const reader = $("#album-reader"), grid = $("#album-grid"), status = $("#album-status");
let albums = [], visible = 9, loaded = false;

function readerUrl(id) {
  const url = new URL(location.href); url.searchParams.set("album", id); return url;
}
function closeReaderUrl() {
  const url = new URL(location.href); url.searchParams.delete("album"); history.replaceState(null, "", url);
}
function openAlbum(album, updateUrl = true) {
  $("#reader-title").textContent = album.title;
  $("#reader-event").textContent = album.event_name;
  $("#reader-external").href = album.album_url;
  const frame = document.createElement("iframe");
  frame.title = album.title + " album viewer"; frame.referrerPolicy = "no-referrer";
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-popups");
  frame.setAttribute("allow", "fullscreen"); frame.allowFullscreen = true; frame.src = album.album_url;
  $("#album-frame-container").replaceChildren(frame);
  if (!reader.open) reader.showModal();
  document.body.classList.add("album-reading");
  if (updateUrl) history.pushState(null, "", readerUrl(album.id));
}
function cardFor(album) {
  const card = document.createElement("article"); card.className = "album-card";
  const cover = document.createElement("a"); cover.className = "album-cover"; cover.href = readerUrl(album.id); cover.setAttribute("aria-label", "View album: " + album.title);
  if (album.cover_url) {
    const image = document.createElement("img"); image.src = album.cover_url; image.alt = album.title + " album cover"; image.loading = "lazy"; image.decoding = "async"; image.referrerPolicy = "no-referrer";
    image.addEventListener("error", () => image.remove(), { once: true }); cover.append(image);
  }
  const copy = document.createElement("div"); copy.className = "album-card-copy";
  const category = document.createElement("p"); category.className = "album-card-category"; category.textContent = albumCategories[album.category];
  const title = document.createElement("h3"); title.textContent = album.title;
  const event = document.createElement("p"); event.className = "album-card-event"; event.textContent = [album.event_name, albumDate(album.event_date)].filter(Boolean).join(" · ");
  copy.append(category, title, event);
  if (album.description) { const description = document.createElement("p"); description.className = "album-card-description"; description.textContent = album.description; copy.append(description); }
  const view = document.createElement("a"); view.href = readerUrl(album.id); view.textContent = "View album"; view.className = "album-view";
  for (const link of [cover, view]) link.addEventListener("click", event => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) { event.preventDefault(); openAlbum(album); } });
  copy.append(view); card.append(cover, copy); return card;
}
function render() {
  const matches = findAlbums(albums, { query: $("#album-query").value, category: $("#album-category").value });
  grid.replaceChildren(...matches.slice(0, visible).map(cardFor));
  $("#album-empty").hidden = !loaded || albums.length > 0;
  $("#album-no-results").hidden = !loaded || !albums.length || matches.length > 0;
  $("#more-albums").hidden = matches.length <= visible;
  $("#album-count").textContent = loaded ? `${matches.length} ${matches.length === 1 ? "album" : "albums"}` : "";
  $("#album-filters").hidden = loaded && !albums.length;
}
function openLinkedAlbum() {
  const id = new URLSearchParams(location.search).get("album");
  const album = albums.find(item => item.id === id);
  if (album) openAlbum(album, false);
  else if (id && loaded) status.textContent = "This album is no longer available. Explore the collection or contact the studio.";
  else if (reader.open) reader.close();
}
async function load() {
  status.textContent = "Opening the album collection…"; $("#reload-albums").hidden = true;
  try {
    if (!configuration.enabled) throw new Error("The album collection is temporarily unavailable.");
    albums = await loadPublicAlbums({ projectId: configuration.firebase.projectId });
    loaded = true; visible = 9; status.textContent = ""; render(); openLinkedAlbum();
  } catch (error) { status.textContent = error.message || "We couldn’t load the albums. Please try again."; $("#reload-albums").hidden = false; }
}
$("#album-filters").addEventListener("submit", event => event.preventDefault());
for (const id of ["#album-query", "#album-category"]) $(id).addEventListener("input", () => { visible = 9; render(); });
$("#more-albums").addEventListener("click", () => { visible += 9; render(); });
$("#reload-albums").addEventListener("click", load);
$("#close-album").addEventListener("click", () => reader.close());
reader.addEventListener("close", () => { $("#album-frame-container").replaceChildren(); document.body.classList.remove("album-reading"); closeReaderUrl(); });
window.addEventListener("popstate", openLinkedAlbum);
load();
