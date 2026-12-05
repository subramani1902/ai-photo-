import configuration from "./firebase-config.js";
import { createStudioConnection } from "./studio-connection.mjs";
import { createPageCache, fitBook, pageWindow, validateFlipbook } from "./flipbook-core.mjs";

const $ = selector => document.querySelector(selector), stage = $("#book-stage"), space = $("#book-zoom-space");
const id = new URL(location.href).pathname.match(/^\/album\/([a-f0-9]{32})\/?$/)?.[1] || new URLSearchParams(location.search).get("id");
const fragment = new URLSearchParams(location.hash.slice(1)), key = fragment.get("key") || "", previewToken = fragment.get("preview"), customerSession = fragment.get("customer-session");
const connection = createStudioConnection({ configuration, publicMetadata: true });
let album, session, password = "", flip, leaves = [], index = 0, zoom = 1, dimensions, resizeTimer, generation = 0, hydration = 0, loading = false, thumbObserver, refreshing;

async function request(path, { method = "GET", data, authenticated = true, retry = true } = {}) {
  const origin = await connection.resolve();
  let response;
  try { response = await fetch(origin + `/api/albums/${id}` + path, { method, cache: path.startsWith("/pages/") ? "default" : "no-store", headers: { ...(data ? { "Content-Type": "application/json" } : {}), ...(authenticated && session ? { Authorization: "Bearer " + session } : {}) }, body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(25000) }); }
  catch { connection.invalidate(); throw new Error("The studio connection is temporarily unavailable. Please try again."); }
  if (response.status === 401 && authenticated && retry && session) {
    if (!refreshing) refreshing = (async () => {
      const renewal = previewToken || customerSession ? await request("/resume", { method: "POST", retry: false }) : await request("/open", { method: "POST", data: { share_token: key, password }, authenticated: false, retry: false });
      const renewed = await renewal.json(); validateFlipbook(renewed); session = renewed.session;
    })().finally(() => { refreshing = undefined; });
    await refreshing;
    return request(path, { method, data, authenticated, retry: false });
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({})), detail = body.detail;
    const message = customerSession && response.status === 401
      ? "Your assigned-album session expired. Return to Client account and open the album again."
      : typeof detail === "string" ? detail : detail?.message || "The album could not be opened.";
    const error = new Error(message); error.code = detail?.code; error.status = response.status; throw error;
  }
  return response;
}
const cache = createPageCache(async (pageId, variant) => (await request(`/pages/${pageId}/${variant}`)).blob());
const thumbs = createPageCache(async (pageId, variant) => (await request(`/pages/${pageId}/${variant}`)).blob(), { maximum: 40 });

function controls() {
  $("#previous-page").disabled = index <= 0; $("#next-page").disabled = index >= leaves.length - 1;
  $("#page-jump").value = index + 1; $("#page-jump").max = leaves.length; $("#page-total").textContent = "/ " + leaves.length;
  for (const button of $("#book-thumbnails").querySelectorAll("button")) { if (Number(button.dataset.index) === index) button.setAttribute("aria-current", "true"); else button.removeAttribute("aria-current"); }
}
async function loadCustomerReview() {
  const status = $("#album-review-status"), list = $("#album-review-list");
  status.textContent = "Loading your review…";
  list.replaceChildren();
  try {
    const data = await (await request("/review")).json();
    for (const review of data.reviews) {
      const item = document.createElement("li"), heading = document.createElement("strong");
      const message = document.createElement("p"), state = document.createElement("small");
      heading.textContent = `${review.kind === "correction" ? "Correction request" : "Comment"} · ${review.page_name}`;
      message.textContent = review.message;
      state.textContent = review.resolved ? "Handled by the studio" : "Waiting for the studio";
      item.append(heading, message, state);
      list.append(item);
    }
    const approvalStatus = $("#album-approval-status"), approve = $("#album-approve");
    approve.disabled = data.approved;
    approvalStatus.textContent = data.approved ? "You approved this published version." : "When your album is ready, approve this published version.";
    status.textContent = data.reviews.length ? "Your comments and requests are saved with this album." : "You can leave feedback for a specific page.";
  } catch (error) {
    status.textContent = error.message || "Unable to load your album review.";
  }
}
function setZoom(value) {
  zoom = Math.min(3, Math.max(1, value));
  const host = $("#book-host"); if (!host || !dimensions) return;
  host.style.transform = `scale(${zoom})`;
  space.style.width = dimensions.width * (dimensions.double ? 2 : 1) * zoom + "px"; space.style.height = dimensions.height * zoom + "px";
  stage.classList.toggle("is-zoomed", zoom > 1); $("#reset-zoom").textContent = Math.round(zoom * 100) + "%";
  $("#zoom-out").disabled = zoom === 1; $("#zoom-in").disabled = zoom === 3;
  hydrate();
}
async function hydrate() {
  if (!album || !flip) return;
  const current = generation, currentHydration = ++hydration, positions = pageWindow(index, leaves.length), keep = new Set(positions.map(number => leaves[number]?.id).filter(Boolean));
  cache.retain(keep);
  // Current and next pages first; only a small neighbourhood gets preview bytes.
  positions.sort((a,b) => Math.abs(a-index) - Math.abs(b-index));
  for (const offset of positions) {
    if (current !== generation || currentHydration !== hydration) return;
    const page = leaves[offset]; if (!page.id) continue;
    const variant = zoom > 1 && offset >= index && offset <= index + (dimensions.double ? 1 : 0) ? "detail" : "preview";
    try {
      const url = await cache.get(page.id, variant);
      if (current !== generation || currentHydration !== hydration) return;
      for (const image of document.querySelectorAll(`.book-page[data-page-id="${page.id}"] img`)) { image.src = url; image.hidden = false; image.closest(".page-content").querySelector(".page-placeholder").hidden = true; }
    } catch (error) {
      if (current !== generation || currentHydration !== hydration) return;
      for (const label of document.querySelectorAll(`.book-page[data-page-id="${page.id}"] .page-placeholder`)) label.textContent = "Page unavailable. Use the page controls to try again.";
      if (offset === index) $("#flipbook-status").textContent = error.message;
    }
  }
}
function pageElement(page, number) {
  const element = document.createElement("div"); element.className = "book-page"; if (page.hard) element.dataset.density = "hard";
  const content = document.createElement("div"); content.className = "page-content";
  if (page.id) {
    element.dataset.pageId = page.id;
    const image = document.createElement("img"); image.alt = page.name || `Album page ${number + 1}`; image.hidden = true; image.draggable = false;
    const label = document.createElement("span"); label.className = "page-placeholder"; label.textContent = "Preparing this page…";
    content.append(label, image);
  } else {
    const cover = document.createElement("div"); cover.className = "paper-cover";
    const brand = document.createElement("span"), title = document.createElement("b"), footer = document.createElement("span");
    brand.textContent = "SM PHOTOGRAPHY"; title.textContent = page.back ? "A story worth keeping." : album.title; footer.textContent = page.back ? "CHENNAI" : album.customer_names || "YOUR WEDDING ALBUM";
    cover.append(brand, title, footer); content.append(cover);
  }
  const label = document.createElement("span"); label.className = "page-number"; label.textContent = number + 1; content.append(label); element.append(content); return element;
}
function build() {
  if (!album || !window.St?.PageFlip) return;
  const size = fitBook({ width: stage.clientWidth, height: stage.clientHeight, pageWidth: album.pages[0]?.width || 900, pageHeight: album.pages[0]?.height || 600, mode: album.display_mode });
  if (dimensions && size.width === dimensions.width && size.height === dimensions.height && size.double === dimensions.double && flip) return;
  generation++; dimensions = size;
  if (flip) { index = flip.getCurrentPageIndex(); flip.destroy(); }
  space.replaceChildren(); const host = document.createElement("div"); host.id = "book-host"; host.style.width = size.width * (size.double ? 2 : 1) + "px"; host.style.height = size.height + "px"; space.append(host);
  const elements = leaves.map(pageElement); elements.forEach(element => host.append(element));
  flip = new window.St.PageFlip(host, { width: size.width, height: size.height, size: "fixed", usePortrait: !size.double, autoSize: false, showCover: true, drawShadow: true, maxShadowOpacity: .55, flippingTime: matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 850, startPage: Math.min(index, leaves.length - 1), mobileScrollSupport: true, swipeDistance: 25, showPageCorners: true, clickEventForward: false });
  flip.on("flip", event => { index = event.data; $("#flipbook-status").textContent = ""; controls(); hydrate(); });
  flip.on("changeState", event => { if (event.data === "read") hydrate(); });
  flip.loadFromHTML(elements); setZoom(1); controls(); hydrate();
}
function thumbnails() {
  thumbObserver?.disconnect(); $("#book-thumbnails").replaceChildren();
  thumbObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const image = entry.target;
      if (!entry.isIntersecting) { image.removeAttribute("src"); continue; }
      const current = generation;
      thumbs.get(image.dataset.pageId, "thumb").then(url => { if (current === generation && image.isConnected) image.src = url; }).catch(() => {});
    }
  }, { root: $("#book-thumbnails"), rootMargin: "100px" });
  leaves.forEach((page, number) => {
    const button = document.createElement("button"); button.type = "button"; button.dataset.index = number; button.setAttribute("aria-label", "Go to page " + (number + 1));
    if (page.id) { const image = document.createElement("img"); image.alt = ""; image.dataset.pageId = page.id; button.append(image); thumbObserver.observe(image); }
    const label = document.createElement("span"); label.textContent = number + 1; button.append(label); button.addEventListener("click", () => { setZoom(1); flip.turnToPage(number); index = number; controls(); hydrate(); }); $("#book-thumbnails").append(button);
  });
}
async function open() {
  if (loading) return; loading = true;
  $("#album-loading").hidden = false; $("#retry-album").hidden = true; $("#album-access-message").textContent = "Opening your album…";
  try {
    if (!/^[a-f0-9]{32}$/.test(id || "")) throw new Error("Open the album link shared by SM Photography.");
    if (previewToken || customerSession) session = previewToken || customerSession;
    const response = previewToken || customerSession ? await request("/resume", { method: "POST", retry: false }) : await request("/open", { method: "POST", data: { share_token: key, password }, authenticated: false });
    const manifest = await response.json(); album = validateFlipbook(manifest); session = manifest.session;
    if (customerSession) history.replaceState(null, "", location.pathname);
    if (!album.pages.length) throw new Error("This album has no pages yet. Upload pages in Studio admin, then open a new preview.");
    if (!window.St?.PageFlip) throw new Error("The album animation library could not load. Refresh the page to try again.");
    $("#album-title").textContent = album.title; $("#album-event").textContent = album.event_name; $("#album-customers").textContent = album.customer_names; document.title = album.title + " · SM Photography";
    $("#album-preview-label").hidden = !album.preview; $("#download-album").hidden = !album.allow_download || !album.has_pdf;
    $("#album-review").hidden = !customerSession;
    $("#album-review-page").replaceChildren();
    for (const [index, page] of album.pages.entries()) {
      const option = document.createElement("option"); option.value = page.id; option.textContent = `Page ${index + 1} · ${page.name}`; $("#album-review-page").append(option);
    }
    leaves = [{ ...(album.cover || {}), hard: true }, ...album.pages, { hard: true, back: true }];
    $("#album-gate").hidden = true; $("#flipbook-reader").hidden = false; build(); thumbnails();
    if (customerSession) await loadCustomerReview();
  } catch (error) {
    $("#album-access-message").textContent = error.message;
    $("#album-password-form").hidden = error.code !== "PASSWORD_REQUIRED"; $("#retry-album").hidden = error.code === "PASSWORD_REQUIRED";
    if (error.code === "PASSWORD_REQUIRED") $("#album-password").focus();
  } finally { loading = false; $("#album-loading").hidden = true; }
}
$("#album-password-form").addEventListener("submit", event => { event.preventDefault(); password = $("#album-password").value; $("#album-password").value = ""; open(); });
$("#retry-album").addEventListener("click", open);
$("#previous-page").addEventListener("click", () => { setZoom(1); flip?.flipPrev(); }); $("#next-page").addEventListener("click", () => { setZoom(1); flip?.flipNext(); });
$("#page-jump").addEventListener("change", () => { const page = Math.min(leaves.length - 1, Math.max(0, Number($("#page-jump").value) - 1)); if (Number.isInteger(page)) { setZoom(1); flip.turnToPage(page); index = page; controls(); hydrate(); } });
$("#zoom-in").addEventListener("click", () => setZoom(zoom + .5)); $("#zoom-out").addEventListener("click", () => setZoom(zoom - .5)); $("#reset-zoom").addEventListener("click", () => setZoom(1));
$("#toggle-thumbnails").addEventListener("click", () => { $("#book-thumbnails").hidden = !$("#book-thumbnails").hidden; $("#toggle-thumbnails").setAttribute("aria-expanded", String(!$("#book-thumbnails").hidden)); });
$("#fullscreen-album").addEventListener("click", async () => { try { if (document.fullscreenElement) await document.exitFullscreen(); else await $("#flipbook-reader").requestFullscreen(); } catch { $("#flipbook-status").textContent = "Fullscreen isn’t available in this browser. You can still zoom into your album."; } });
$("#download-album").addEventListener("click", async () => { try { const data = await (await request("/download-ticket", { method: "POST" })).json(); const origin = await connection.resolve(); const link = document.createElement("a"); link.href = origin + `/api/albums/${id}/download?ticket=` + encodeURIComponent(data.ticket); link.rel = "noopener noreferrer"; link.referrerPolicy = "no-referrer"; link.download = album.title + ".pdf"; document.body.append(link); link.click(); link.remove(); } catch (error) { $("#flipbook-status").textContent = error.message; } });
$("#album-review-form").addEventListener("submit", async event => {
  event.preventDefault();
  const kind = event.submitter?.value || "comment";
  if (!customerSession || !["comment", "correction"].includes(kind)) return;
  const message = $("#album-review-message"), buttons = [...event.currentTarget.querySelectorAll("button")];
  if (!message.value.trim() || message.value.length > 2000) return;
  buttons.forEach(button => button.disabled = true);
  $("#album-review-status").textContent = "Sending your feedback…";
  try {
    await request("/review", { method: "POST", data: {
      page_id: $("#album-review-page").value, kind, message: message.value,
    } });
    message.value = "";
    $("#album-review-status").textContent = "Your feedback was sent to the studio.";
    await loadCustomerReview();
  } catch (error) {
    $("#album-review-status").textContent = error.message || "Unable to send your feedback.";
  } finally { buttons.forEach(button => button.disabled = false); }
});
$("#album-approve").addEventListener("click", async () => {
  if (!customerSession || $("#album-approve").disabled
      || !window.confirm("Approve this published album version?")) return;
  $("#album-approve").disabled = true;
  $("#album-review-status").textContent = "Recording your approval…";
  try {
    await request("/approve", { method: "POST" });
    await loadCustomerReview();
  } catch (error) {
    $("#album-approve").disabled = false;
    $("#album-review-status").textContent = error.message || "Unable to record approval.";
  }
});
window.addEventListener("keydown", event => { if (!flip || /INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) return; if (event.key === "ArrowRight") { event.preventDefault(); setZoom(1); flip.flipNext(); } if (event.key === "ArrowLeft") { event.preventDefault(); setZoom(1); flip.flipPrev(); } });
let pan;
stage.addEventListener("pointerdown", event => { if (zoom > 1 && event.pointerType === "mouse") { pan = { x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop }; stage.setPointerCapture(event.pointerId); stage.classList.add("is-panning"); } });
stage.addEventListener("pointermove", event => { if (pan) { stage.scrollLeft = pan.left - event.clientX + pan.x; stage.scrollTop = pan.top - event.clientY + pan.y; } });
for (const name of ["pointerup", "pointercancel"]) stage.addEventListener(name, () => { pan = undefined; stage.classList.remove("is-panning"); });
new ResizeObserver(() => { clearTimeout(resizeTimer); resizeTimer = setTimeout(build, 150); }).observe(stage);
window.addEventListener("pagehide", () => { generation++; cache.clear(); thumbs.clear(); thumbObserver?.disconnect(); password = ""; session = undefined; });
open();
