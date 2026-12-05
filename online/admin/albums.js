import { albumCategories, validateAlbumFields } from "../albums-content.mjs";

export function createAlbumManager(request) {
  const $ = selector => document.querySelector(selector);
  const form = $("#album-admin-form"), list = $("#album-admin-list"), notice = $("#album-admin-message");
  let snapshot, selected, busy = false, dirty = false, version = 0;
  const record = () => snapshot?.albums.find(album => album.id === selected);
  const fields = () => Object.fromEntries(new FormData(form));

  function controls() {
    $("#add-album").disabled = busy || !snapshot;
    $("#reload-album-admin").disabled = busy;
    for (const control of form.querySelectorAll("input,select,textarea,button")) control.disabled = busy || !snapshot;
    $("#publish-album").disabled = busy || dirty || !record()?.has_changes;
    $("#unpublish-album").hidden = !record()?.is_published;
    $("#unpublish-album").disabled = busy;
    for (const control of list.querySelectorAll("button")) control.disabled = busy;
  }
  function renderList() {
    const needle = $("#album-admin-query").value.trim().toLocaleLowerCase();
    list.replaceChildren();
    for (const album of snapshot?.albums || []) {
      if (!`${album.title} ${album.event_name}`.toLocaleLowerCase().includes(needle)) continue;
      const item = document.createElement("li"), button = document.createElement("button"), title = document.createElement("strong"), caption = document.createElement("small"), state = document.createElement("span");
      button.type = "button"; if (album.id === selected) button.setAttribute("aria-current", "true");
      title.textContent = album.title; caption.textContent = album.event_name;
      state.className = "album-admin-state"; state.textContent = album.is_published ? album.has_changes ? "Live · draft changes" : "Published" : "Draft";
      button.append(title, state, caption); item.append(button); list.append(item);
      button.addEventListener("click", () => { if (!dirty || window.confirm("Discard unsaved album changes?")) select(album.id); });
    }
    $("#album-admin-count").textContent = snapshot ? `${snapshot.albums.length} of 200 albums · ${snapshot.albums.filter(album => album.is_published).length} published` : "";
    $("#album-admin-empty").hidden = !snapshot || snapshot.albums.length > 0;
    $("#album-admin-no-results").hidden = !snapshot?.albums.length || list.childElementCount > 0;
  }
  function select(id) {
    selected = id; dirty = false; form.reset(); form.hidden = false;
    const album = record();
    $("#album-editor-title").textContent = album ? "Edit album" : "New album";
    for (const [key, value] of Object.entries(album || { category: "traditional" })) {
      const input = form.elements.namedItem(key); if (input) input.value = value;
    }
    $("#album-confirm-public").checked = false;
    $("#album-draft-status").textContent = album?.is_published ? album.has_changes ? "Your saved draft differs from the live album. Publish when ready." : "This album is published on the public Albums page." : "This album is a private draft. Save it, then publish when ready.";
    const source = $("#album-source-preview"); source.hidden = !album; if (album) source.href = album.album_url; else source.removeAttribute("href");
    renderList(); controls();
  }
  function apply(result, preferred = selected) {
    if (!Number.isSafeInteger(result.revision) || !Array.isArray(result.albums) || result.albums.length > 200) throw new Error("Album settings could not be read.");
    snapshot = { revision: result.revision, albums: result.albums.map(album => {
      if (!/^[a-f0-9]{32}$/.test(album.id) || typeof album.is_published !== "boolean" || typeof album.has_changes !== "boolean") throw new Error("Album settings could not be read.");
      return { ...album, ...validateAlbumFields(album) };
    }) };
    if (preferred && snapshot.albums.some(album => album.id === preferred)) select(preferred);
    else { selected = undefined; dirty = false; form.hidden = true; renderList(); controls(); }
  }
  async function run(action) {
    if (busy) return;
    const current = version; busy = true; controls(); notice.textContent = "Saving album changes…";
    try { await action(current); }
    catch (error) { if (version === current) notice.textContent = error.message || "The album change could not be completed. Check status before trying again."; }
    finally { if (version === current) { busy = false; controls(); } }
  }
  async function load() {
    if (busy) return;
    const current = version; busy = true; controls(); notice.textContent = "Loading your albums…";
    try { const result = await request("/admin"); if (current === version) { apply(result); notice.textContent = ""; } }
    catch (error) { if (current === version) notice.textContent = error.message; }
    finally { if (current === version) { busy = false; controls(); } }
  }
  form.addEventListener("input", event => { if (event.target.id !== "album-confirm-public") dirty = true; controls(); });
  form.addEventListener("submit", event => {
    event.preventDefault(); if (busy || !form.reportValidity()) return;
    let values;
    try { values = validateAlbumFields(fields()); } catch (error) { notice.textContent = error.message; return; }
    const before = new Set(snapshot.albums.map(album => album.id));
    run(async current => {
      const result = await request("/save", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...values, revision: snapshot.revision, album_id: selected || null }) });
      if (current !== version) return;
      const preferred = selected || result.albums.find(album => !before.has(album.id))?.id;
      apply(result, preferred); notice.textContent = "Album draft saved. Select Publish album to put it on the website.";
    });
  });
  $("#publish-album").addEventListener("click", () => {
    if (busy || dirty || !record()?.has_changes) return;
    if (!$("#album-confirm-public").checked) { notice.textContent = "Confirm that you have permission to share this album publicly."; $("#album-confirm-public").focus(); return; }
    run(async current => {
      const result = await request("/" + selected + "/publish", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: snapshot.revision, confirm_public: true }) });
      if (current === version) { apply(result); notice.textContent = "Your album is now live on the Albums page."; }
    });
  });
  $("#unpublish-album").addEventListener("click", () => {
    if (busy || !record()?.is_published || (dirty && !window.confirm("Discard unsaved changes and unpublish this album?"))) return;
    run(async current => {
      const result = await request("/" + selected + "/unpublish", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: snapshot.revision }) });
      if (current === version) { apply(result); notice.textContent = "Album removed from the public page. Your saved draft and original album are preserved."; }
    });
  });
  $("#add-album").addEventListener("click", () => { if (!busy && (!dirty || window.confirm("Discard unsaved album changes?"))) { select(undefined); form.elements.namedItem("title").focus(); } });
  $("#reload-album-admin").addEventListener("click", () => { if (!dirty || window.confirm("Discard unsaved album changes and load the latest status?")) load(); });
  $("#album-admin-query").addEventListener("input", renderList);
  controls();
  return {
    open() { if (!snapshot) load(); }, isDirty: () => dirty,
    reset() { version++; snapshot = undefined; selected = undefined; busy = dirty = false; form.reset(); form.hidden = true; list.replaceChildren(); notice.textContent = ""; $("#album-admin-query").value = ""; $("#album-source-preview").removeAttribute("href"); renderList(); controls(); },
  };
}
