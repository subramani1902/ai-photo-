import { createSelectionCsv } from "./selection-csv.mjs";
import { createStudioConnection } from "./studio-connection.mjs";

// All image requests carry a verified Firebase ID token; no tokens go in URLs.
export function createClientGallery({ client, onClose, configuration } = {}) {
  const $ = selector => document.querySelector(selector);
  const section = $("#client-gallery"), grid = $("#client-photos"), message = $("#client-gallery-message");
  const more = $("#client-load-more"), zip = $("#download-event-selection");
  const exportFavourites = $("#export-client-favourites");
  const viewer = $("#client-photo-viewer"), viewerImage = $("#client-viewer-image");
  const viewerName = $("#client-viewer-name"), viewerPosition = $("#client-viewer-position");
  const viewerStatus = $("#client-viewer-status"), viewerDownload = $("#client-viewer-download");
  const viewerPrevious = $("#client-viewer-previous"), viewerNext = $("#client-viewer-next");
  const viewerZoomOut = $("#client-viewer-zoom-out"), viewerZoomIn = $("#client-viewer-zoom-in");
  const viewerResetZoom = $("#client-viewer-reset-zoom");
  let base, connection, event, after = 0, category = "all", generation = 0, busy = false;
  let favouriteWrites = 0;
  const selected = new Map(), urls = new Set(), displayedPhotos = [];
  let viewerIndex = -1, viewerZoom = 1, viewerReturnFocus;
  let abort = new AbortController();

  function resetPhotos() {
    generation++;
    abort.abort();
    abort = new AbortController();
    viewerReturnFocus = undefined;
    if (viewer.open) viewer.close();
    viewerImage.removeAttribute("src");
    displayedPhotos.length = 0;
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear(); selected.clear(); grid.replaceChildren();
    after = 0;
    zip.disabled = true;
    exportFavourites.disabled = true;
  }

  function setViewerZoom(value) {
    viewerZoom = Math.min(3, Math.max(1, value));
    viewerImage.style.transform = `scale(${viewerZoom})`;
    viewerResetZoom.textContent = Math.round(viewerZoom * 100) + "%";
    viewerZoomOut.disabled = viewerZoom === 1;
    viewerZoomIn.disabled = viewerZoom === 3;
  }

  function availablePhotos() {
    return displayedPhotos.filter(item => item.url);
  }

  function showViewerPhoto(index) {
    const available = availablePhotos();
    const item = available[index];
    if (!item) return;
    viewerIndex = index;
    viewerImage.src = item.url;
    viewerImage.alt = item.photo.filename;
    viewerName.textContent = item.photo.filename;
    viewerPosition.textContent = `${index + 1} of ${available.length}`;
    viewerPrevious.disabled = index === 0;
    viewerNext.disabled = index === available.length - 1;
    viewerDownload.hidden = !event.permissions.includes("download");
  }

  function openViewer(item, opener) {
    const index = availablePhotos().indexOf(item);
    if (index < 0) return;
    viewerReturnFocus = opener;
    viewerStatus.textContent = "";
    setViewerZoom(1);
    showViewerPhoto(index);
    viewer.showModal();
  }

  function closeViewer() {
    if (viewer.open) viewer.close();
  }

  function close() {
    resetPhotos();
    busy = false;
    event = undefined;
    section.hidden = true;
    onClose?.();
  }

  async function request(path, options = {}, retry = true) {
    const token = await client.getIdToken();
    if (connection) base = await connection.resolve(token);
    const response = await fetch(base + path, { ...options, signal: abort.signal,
      headers: { ...options.headers, Authorization: "Bearer " + token }, cache: "no-store", credentials: "omit" });
    if (response.status === 401 && retry) {
      await client.getIdToken(true);
      return request(path, options, false);
    }
    if (!response.ok) {
      let text = response.status === 403 ? "This event has not been shared with your account, or access has expired." : "The gallery is temporarily unavailable. Please try again.";
      if (response.status === 413) text = "Choose fewer photos. ZIP downloads are limited to 512 MB.";
      if (response.status === 429) text = "Please wait a moment before trying again.";
      if ([401, 403].includes(response.status) && event) { close(); }
      throw new Error(text);
    }
    return response;
  }

  function endpoint(suffix = "") { return "/api/firebase/events/" + event.event_id + suffix; }

  function save(blob, filename) {
    const url = URL.createObjectURL(blob), link = document.createElement("a");
    link.href = url; link.download = filename; link.rel = "noopener";
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  function updateSelection() {
    zip.disabled = !selected.size || busy;
    zip.textContent = selected.size ? "Download selected (" + selected.size + ") .zip" : "Download selected (.zip)";
    exportFavourites.hidden = !event?.permissions.includes("favourite");
    exportFavourites.disabled = !event || busy || favouriteWrites > 0;
  }

  async function render(photo, version) {
    const card = document.createElement("article");
    card.className = "result client-photo";
    const image = document.createElement("img");
    image.alt = photo.filename; image.loading = "lazy";
    const open = document.createElement("button");
    open.type = "button"; open.className = "client-photo-open"; open.disabled = true;
    open.setAttribute("aria-label", "View " + photo.filename);
    open.setAttribute("aria-busy", "true");
    const viewerItem = { photo, url: "" };
    displayedPhotos.push(viewerItem);
    open.addEventListener("click", () => openViewer(viewerItem, open));
    open.append(image);
    const name = document.createElement("p");
    name.className = "client-photo-name"; name.textContent = photo.filename;
    const controls = document.createElement("div"); controls.className = "client-photo-controls";
    if (event.permissions.includes("favourite")) {
      const favourite = document.createElement("button"); favourite.type = "button";
      const setLabel = value => { favourite.textContent = value ? "♥ Favourite" : "♡ Favourite"; favourite.setAttribute("aria-pressed", String(value)); };
      setLabel(photo.favourite);
      favourite.addEventListener("click", async () => {
        if (busy) return;
        favouriteWrites++; updateSelection();
        favourite.disabled = true;
        try {
          await request(endpoint("/photos/" + photo.id + "/favourite"), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ selected: !photo.favourite }) });
          photo.favourite = !photo.favourite; setLabel(photo.favourite);
          if (category === "favourites" && !photo.favourite) {
            card.remove();
            const index = displayedPhotos.indexOf(viewerItem);
            if (index >= 0) displayedPhotos.splice(index, 1);
          }
        } catch (error) { message.textContent = error.message; }
        finally { favourite.disabled = false; favouriteWrites--; updateSelection(); }
      });
      controls.append(favourite);
    }
    if (event.permissions.includes("download")) {
      const download = document.createElement("button"); download.type = "button"; download.textContent = "Download ↓";
      download.addEventListener("click", async () => {
        download.disabled = true;
        try { save(await (await request(endpoint("/photos/" + photo.id + "/download"))).blob(), photo.filename); }
        catch (error) { message.textContent = error.message; }
        finally { download.disabled = false; }
      });
      const label = document.createElement("label"), input = document.createElement("input");
      input.type = "checkbox"; input.setAttribute("aria-label", "Select " + photo.filename);
      input.addEventListener("change", () => {
        if (input.checked && selected.size >= event.zip_max_photos) {
          input.checked = false; message.textContent = "Select up to " + event.zip_max_photos + " photos per ZIP download."; return;
        }
        if (input.checked) selected.set(photo.id, photo); else selected.delete(photo.id);
        updateSelection();
      });
      label.append(input, document.createTextNode("Select")); controls.append(download, label);
    }
    card.append(open, controls, name); grid.append(card);
    try {
      const blob = await (await request(endpoint("/photos/" + photo.id + "/preview"))).blob();
      if (version !== generation) return;
      const url = URL.createObjectURL(blob); urls.add(url); image.src = url;
      viewerItem.url = url;
      open.disabled = false; open.setAttribute("aria-busy", "false");
    } catch (error) { if (version === generation) { image.alt = "Preview unavailable: " + photo.filename; message.textContent = error.message; } }
  }

  async function loadPhotos() {
    if (busy || !event) return;
    busy = true; more.disabled = true; updateSelection();
    const version = generation;
    try {
      const page = await (await request(endpoint("/photos?after=" + after + "&limit=24&category=" + category))).json();
      if (version !== generation) return;
      after = page.next_after;
      more.hidden = after === null;
      message.textContent = !page.photos.length && !grid.childElementCount ? "No photos in this category yet." : "";
      // Keep concurrent HDD preview requests bounded.
      for (let i = 0; i < page.photos.length; i += 4) {
        if (version !== generation) return;
        await Promise.all(page.photos.slice(i, i + 4).map(photo => render(photo, version)));
      }
    } finally {
      if (version === generation) { busy = false; more.disabled = false; updateSelection(); }
    }
  }

  async function open(eventIdentifier) {
    const identifier = String(eventIdentifier ?? "").trim();
    if (!identifier || identifier.length > 150 || /[/\\\u0000-\u001f\u007f]/.test(identifier)) {
      throw new Error("Enter the exact event folder name shared by your photographer.");
    }
    const config = configuration ?? (await import("./firebase-config.js")).default;
    if (!config.photoApiBaseUrl) throw new Error("Your studio gallery service is not available yet. Please contact your photographer.");
    const parsed = new URL(config.photoApiBaseUrl);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) throw new Error("The gallery is temporarily unavailable.");
    base = parsed.origin;
    connection = createStudioConnection({ configuration: config });
    resetPhotos();
    const details = await (await request("/api/firebase/events/" + encodeURIComponent(identifier))).json();
    event = details; category = "all";
    $("#client-event-name").textContent = details.event_name;
    $("#client-event-summary").textContent = "Folder: " + details.event_name + " · Available until " + new Date(details.expires_at).toLocaleDateString();
    document.querySelectorAll("[data-client-category]").forEach(button => {
      const active = button.dataset.clientCategory === "all";
      button.setAttribute("aria-pressed", String(active)); button.classList.toggle("active", active);
    });
    section.hidden = false;
    try { await loadPhotos(); }
    catch (error) { close(); throw error; }
  }

  $("#close-event").addEventListener("click", close);
  more.addEventListener("click", () => loadPhotos().catch(error => { message.textContent = error.message; }));
  document.querySelectorAll("[data-client-category]").forEach(button => button.addEventListener("click", async () => {
    if (busy || !event) return;
    category = button.dataset.clientCategory; resetPhotos();
    document.querySelectorAll("[data-client-category]").forEach(item => { const active = item === button; item.classList.toggle("active", active); item.setAttribute("aria-pressed", String(active)); });
    try { await loadPhotos(); } catch (error) { message.textContent = error.message; }
  }));
  zip.addEventListener("click", async () => {
    if (busy || !event || !selected.size) return;
    busy = true; updateSelection(); message.textContent = "Preparing your ZIP download…";
    try {
      const result = await request(endpoint("/download-zip"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ photo_ids: [...selected.keys()] }) });
      save(await result.blob(), "event-" + event.event_id + "-photos.zip"); message.textContent = "Your ZIP download is ready.";
    } catch (error) { message.textContent = error.message; }
    finally { busy = false; updateSelection(); }
  });
  viewer.addEventListener("close", () => {
    viewerIndex = -1;
    setViewerZoom(1);
    viewerImage.removeAttribute("src");
    viewerReturnFocus?.focus();
    viewerReturnFocus = undefined;
  });
  viewer.addEventListener("keydown", event => {
    if (event.key === "ArrowLeft" && viewerIndex > 0) {
      event.preventDefault(); showViewerPhoto(viewerIndex - 1);
    } else if (event.key === "ArrowRight" && viewerIndex < availablePhotos().length - 1) {
      event.preventDefault(); showViewerPhoto(viewerIndex + 1);
    }
  });
  $("#client-viewer-close").addEventListener("click", closeViewer);
  viewerPrevious.addEventListener("click", () => showViewerPhoto(viewerIndex - 1));
  viewerNext.addEventListener("click", () => showViewerPhoto(viewerIndex + 1));
  viewerZoomOut.addEventListener("click", () => setViewerZoom(viewerZoom - 0.5));
  viewerZoomIn.addEventListener("click", () => setViewerZoom(viewerZoom + 0.5));
  viewerResetZoom.addEventListener("click", () => setViewerZoom(1));
  $("#client-viewer-fullscreen").addEventListener("click", async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await viewer.requestFullscreen();
    } catch {
      viewerStatus.textContent = "Full screen is unavailable in this browser.";
    }
  });
  viewerDownload.addEventListener("click", async () => {
    const item = availablePhotos()[viewerIndex];
    if (!item || !event?.permissions.includes("download")) return;
    viewerDownload.disabled = true;
    try {
      save(await (await request(endpoint("/photos/" + item.photo.id + "/download"))).blob(), item.photo.filename);
      viewerStatus.textContent = "Your download is ready.";
    } catch (error) { viewerStatus.textContent = error.message; }
    finally { viewerDownload.disabled = false; }
  });
  exportFavourites.addEventListener("click", async () => {
    if (exportFavourites.disabled || !event) return;
    busy = true; updateSelection(); message.textContent = "Preparing all your favourites for the editor…";
    const version = generation, details = event;
    try {
      const photos = [];
      let cursor = 0;
      do {
        const page = await (await request(endpoint("/photos?after=" + cursor + "&limit=100&category=favourites"))).json();
        if (version !== generation) return;
        photos.push(...page.photos);
        if (photos.length > 10000 || (page.next_after !== null && page.next_after <= cursor)) throw new Error("The favourites list could not be loaded. Please try again.");
        cursor = page.next_after;
      } while (cursor !== null);
      if (!photos.length) { message.textContent = "Choose at least one Favourite photo before downloading the editor CSV."; return; }
      save(createSelectionCsv(photos, { eventId: details.event_id, eventName: details.event_name }), "event-" + details.event_id + "-favourites.csv");
      message.textContent = "CSV downloaded with " + photos.length + " favourite photos. Send it to your editor with the original photo folder.";
    } catch (error) { message.textContent = error.message; }
    finally { if (version === generation) { busy = false; updateSelection(); } }
  });
  window.addEventListener("pagehide", close);
  return { open, close };
}

