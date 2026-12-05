export function createAlbumManager(rawRequest) {
  const $ = selector => document.querySelector(selector), form = $("#album-admin-form"), notice = $("#album-admin-message");
  const eventSelect = $("#album-event-select"), customerSelect = $("#album-customer-select");
  let directory = [], events = [], current, previewSession, ready = false, busy = false, dirty = false, orderDirty = false, version = 0, importing = false, stopRequested = false, observer, dragged, activeThumbs = 0;
  const thumbUrls = new Map(), thumbQueue = [];
  const json = async (path, options) => (await rawRequest(path, options)).json();
  const post = (path, body) => json(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  function controls() {
    const deleted = !!current?.deleted;
    $("#add-album").disabled = busy || !ready; $("#reload-album-admin").disabled = busy;
    for (const input of form.querySelectorAll("input,select,textarea,button")) input.disabled = busy || deleted || !ready;
    for (const id of ["#album-images", "#album-pdf", "#album-cover-file", "#generate-album-link", "#delete-album"]) $(id).disabled = busy || deleted || !current || dirty || orderDirty;
    $("#save-album-order").disabled = busy || deleted || !orderDirty || dirty;
    $("#publish-album").disabled = busy || dirty || orderDirty || deleted || !current?.has_changes || !current?.pages.length;
    $("#unpublish-album").hidden = !current?.published; $("#unpublish-album").disabled = busy || dirty || orderDirty;
    $("#restore-album").hidden = !deleted; $("#restore-album").disabled = busy;
    $("#album-public-confirm-label").hidden = form.elements.namedItem("private").checked;
    const assigned = !!customerSelect.value;
    if (assigned) form.elements.namedItem("expires_on").value = "";
    form.elements.namedItem("private").disabled = busy || deleted || !ready || assigned;
    form.elements.namedItem("expires_on").disabled = busy || deleted || !ready || assigned;
    $("#album-expiry-control").classList.toggle("is-disabled", assigned);
    $("#album-expiry-status").textContent = assigned
      ? "This assigned album stays available until you archive or move it to trash."
      : "Assigned customer albums do not expire automatically; archive or move them to trash to revoke access.";
    const passwordSet = $("#album-password-action").value === "set";
    $("#album-new-password-label").hidden = !passwordSet; form.elements.namedItem("password").required = passwordSet;
    $("#album-stop-import").hidden = !importing; $("#album-stop-import").disabled = false;
    const preview = $("#album-source-preview"); preview.hidden = !previewSession || dirty || orderDirty || busy || deleted;
    if (!preview.hidden) preview.href = `/album/${current.id}#preview=` + encodeURIComponent(previewSession); else preview.removeAttribute("href");
    for (const button of $("#album-pages-grid").querySelectorAll("button")) button.disabled = busy || deleted;
  }
  function clearThumbs() {
    observer?.disconnect(); thumbQueue.length = 0;
    for (const url of thumbUrls.values()) URL.revokeObjectURL(url);
    thumbUrls.clear();
  }
  function pumpThumbs() {
    while (activeThumbs < 3 && thumbQueue.length) {
      const { image, albumId, pageId, generation } = thumbQueue.shift(); activeThumbs++;
      rawRequest(`/${albumId}/thumbnail/${pageId}`).then(response => response.blob()).then(blob => {
        if (generation !== version || !image.isConnected) return;
        const key = albumId + ":" + pageId, url = URL.createObjectURL(blob); thumbUrls.set(key,url); image.src = url;
        while (thumbUrls.size > 60) { const first = thumbUrls.keys().next().value; URL.revokeObjectURL(thumbUrls.get(first)); thumbUrls.delete(first); }
      }).catch(() => {}).finally(() => { activeThumbs--; pumpThumbs(); });
    }
  }
  function observeThumb(image, page) { image.dataset.pageId = page.id; observer.observe(image); }
  function renderPages() {
    clearThumbs(); const grid = $("#album-pages-grid"), cover = $("#album-cover-preview"); grid.replaceChildren(); cover.replaceChildren();
    if (!current) return;
    const albumId = current.id;
    observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const image = entry.target, key = albumId + ":" + image.dataset.pageId;
        if (!entry.isIntersecting) { image.removeAttribute("src"); continue; }
        if (thumbUrls.has(key)) image.src = thumbUrls.get(key);
        else if (!current.deleted) { thumbQueue.push({ image, albumId, pageId: image.dataset.pageId, generation: version }); pumpThumbs(); }
      }
    }, { rootMargin: "100px" });
    if (current.cover) {
      const label = document.createElement("p"); label.textContent = "Album cover"; label.className = "studio-hint";
      const image = document.createElement("img"); image.alt = "Your album cover"; const remove = document.createElement("button"); remove.type = "button"; remove.className = "selection-button"; remove.textContent = "Remove cover"; remove.disabled = current.deleted; remove.addEventListener("click", () => removePage("cover"));
      cover.append(label,image,remove); observeThumb(image,current.cover);
    }
    current.pages.forEach((page,index) => {
      const tile = document.createElement("div"); tile.className = "album-page-tile"; tile.draggable = !busy && !current.deleted;
      const image = document.createElement("img"); image.alt = "Page " + (index + 1); image.draggable = false;
      const label = document.createElement("p"); label.textContent = `${index + 1}. ${page.name}`;
      const actions = document.createElement("div"); actions.className = "album-page-actions";
      const replace = document.createElement("button"), replacement = document.createElement("input");
      replace.type = "button"; replace.textContent = "Replace"; replace.setAttribute("aria-label", "Replace page " + (index + 1));
      replacement.type = "file"; replacement.accept = "image/jpeg,image/png,image/webp"; replacement.hidden = true;
      replace.disabled = busy || current.deleted;
      replace.addEventListener("click", () => replacement.click());
      replacement.addEventListener("change", () => {
        const file = replacement.files[0]; replacement.value = "";
        if (file) replacePage(page.id, file);
      });
      actions.append(replace, replacement);
      for (const [title, action, disabled] of [["Up", () => movePage(index,index-1), index === 0], ["Down", () => movePage(index,index+1), index === current.pages.length-1], ["Remove", () => removePage(page.id), false]]) {
        const button = document.createElement("button"); button.type = "button"; button.textContent = title; button.disabled = disabled || busy || current.deleted; button.setAttribute("aria-label", title + " page " + (index+1)); button.addEventListener("click",action); actions.append(button);
      }
      tile.addEventListener("dragstart", event => { if (busy || current.deleted) { event.preventDefault(); return; } dragged = page.id; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain",page.id); });
      tile.addEventListener("dragover", event => { if (dragged) event.preventDefault(); });
      tile.addEventListener("drop", event => { event.preventDefault(); const from = current.pages.findIndex(item => item.id === dragged); dragged = undefined; if (from >= 0) movePage(from,index); });
      tile.addEventListener("dragend", () => { dragged = undefined; });
      tile.append(image,label,actions); grid.append(tile); observeThumb(image,page);
    });
  }
  function movePage(from,to) {
    if (busy || !current || to < 0 || to >= current.pages.length || from === to) return;
    const [page] = current.pages.splice(from,1); current.pages.splice(to,0,page); orderDirty = true; renderPages(); controls(); notice.textContent = "Page order changed. Choose Save page order before publishing or uploading.";
  }
  function renderDirectory() {
    const list = $("#album-admin-list"), query = $("#album-admin-query").value.trim().toLocaleLowerCase(), showDeleted = $("#album-show-trash").checked; list.replaceChildren();
    for (const item of directory) {
      if ((!showDeleted && item.deleted) || !`${item.title} ${item.event_name}`.toLocaleLowerCase().includes(query)) continue;
      const li = document.createElement("li"), button = document.createElement("button"), title = document.createElement("strong"), status = document.createElement("span"), event = document.createElement("small");
      button.type = "button"; button.disabled = busy; if (current?.id === item.id) button.setAttribute("aria-current","true");
      title.textContent = item.title; status.className = "album-admin-state"; status.textContent = item.deleted ? "In trash" : item.published ? item.private ? "Private · published" : "Showcase · published" : "Draft"; event.textContent = `${item.event_name} · ${item.page_count} pages${item.pending_review_count ? ` · ${item.pending_review_count} reviews waiting` : ""}`;
      button.append(title,status,event); button.addEventListener("click", () => { if (!busy && (!dirty && !orderDirty || window.confirm("Discard unsaved album changes?"))) select(item.id); }); li.append(button); list.append(li);
    }
    $("#album-admin-count").textContent = `${directory.filter(item=>!item.deleted).length} albums · ${directory.filter(item=>item.published && !item.deleted).length} published`;
    $("#album-admin-empty").hidden = !ready || directory.length > 0; $("#album-admin-no-results").hidden = !ready || !directory.length || !!list.childElementCount;
  }
  function updateDirectory(album) {
    const entry = { id:album.id, revision:album.revision, title:album.settings.title, event_name:album.settings.event_name, page_count:album.pages.length, published:album.published, private:album.settings.private, deleted:album.deleted };
    const at = directory.findIndex(item=>item.id===album.id); if (at < 0) directory.push(entry); else directory[at]=entry; renderDirectory();
  }
  function apply(result, { pages = true } = {}) {
    current = result.album; previewSession = result.preview_session; dirty = orderDirty = false; form.reset();
    for (const [name,value] of Object.entries(current.settings)) { const input = form.elements.namedItem(name); if (input) { if (input.type === "checkbox") input.checked = value; else input.value = value; } }
    if (current.settings.customer_uid) setCustomerOption(current.settings.customer_uid, `Assigned account · ${current.settings.customer_uid}`);
    else setCustomerOption("", "");
    eventSelect.value = current.settings.event_id ? String(current.settings.event_id) : "";
    if (current.settings.event_id && !eventSelect.value) {
      const option = document.createElement("option"); option.value = String(current.settings.event_id);
      option.textContent = `${current.settings.event_name} · ${current.settings.event_id} (unavailable to this account)`;
      eventSelect.append(option); eventSelect.value = option.value;
    }
    if (current.settings.customer_uid) findCustomer(current.settings.customer_uid, { markDirty: false }).catch(error => {
      $("#album-customer-status").textContent = error.message || "Unable to verify the assigned account.";
    });
    form.hidden = current.deleted; $("#album-upload-panel").hidden = false;
    $("#album-editor-title").textContent = "Edit flipbook"; $("#album-confirm-public").checked = false;
    $("#album-password-status").textContent = current.password_protected ? "This draft has an album password." : "No album password is set. Private albums still require their unique link.";
    $("#album-draft-status").textContent = current.published ? current.has_changes ? "Saved draft changes are ready to publish. The live album is unchanged." : "Your album is published." : "This is a private draft. Upload pages and publish when ready.";
    $("#sync-album-showcase").hidden = !current.public_sync_pending;
    $("#album-review-panel").hidden = !current.published || current.deleted;
    updateDirectory(current); if (pages) renderPages(); controls();
  }
  function setCustomerOption(uid, label) {
    customerSelect.replaceChildren();
    const empty = document.createElement("option"); empty.value = ""; empty.textContent = "Not assigned to a customer account";
    customerSelect.append(empty);
    if (uid) {
      const option = document.createElement("option"); option.value = uid; option.textContent = label;
      customerSelect.append(option); customerSelect.value = uid;
    }
  }
  async function findCustomer(query, { markDirty = true } = {}) {
    const value = query.trim();
    if (!value) throw new Error("Enter an exact customer email address or account ID.");
    const generation = version;
    $("#album-customer-status").textContent = "Checking the existing Firebase account…";
    const result = await json("/admin/customers?query=" + encodeURIComponent(value));
    if (generation !== version) return;
    const customer = result.customer;
    setCustomerOption(customer.uid, [customer.display_name, customer.email].filter(Boolean).join(" · ") || customer.uid);
    $("#album-customer-query").value = "";
    $("#album-customer-status").textContent = `Verified customer account selected: ${customer.email}.`;
    if (markDirty) dirty = true;
    controls();
    return customer;
  }
  async function loadEvents() {
    const generation = version;
    $("#album-event-status").textContent = "Loading your existing events…";
    try {
      const result = await json("/admin/events");
      if (generation !== version) return;
      events = result.events;
      const selected = eventSelect.value;
      eventSelect.replaceChildren();
      const placeholder = document.createElement("option"); placeholder.value = ""; placeholder.textContent = "Choose an existing event";
      eventSelect.append(placeholder);
      for (const event of events) {
        const option = document.createElement("option"); option.value = String(event.event_id);
        option.textContent = `${event.event_name} · ${event.event_id}`; eventSelect.append(option);
      }
      if (selected && events.some(event => String(event.event_id) === selected)) eventSelect.value = selected;
      $("#album-event-status").textContent = `${events.length} event${events.length === 1 ? "" : "s"} available. Create an event here if needed.`;
      if (current?.settings.event_id) {
        eventSelect.value = String(current.settings.event_id);
        if (!eventSelect.value) apply({ album: current, preview_session: previewSession }, { pages: false });
      }
    } catch (error) {
      if (generation === version) $("#album-event-status").textContent = error.message || "Unable to load your existing events.";
    }
  }
  async function loadReviews(albumId = current?.id) {
    const panel = $("#album-review-panel"), status = $("#album-review-admin-status"), list = $("#album-review-admin-list");
    const generation = version;
    if (!albumId || !current?.published || current.deleted) { panel.hidden = true; return; }
    panel.hidden = false; list.replaceChildren(); status.textContent = "Loading customer feedback…";
    try {
      const result = await json(`/admin/${albumId}/review`);
      if (generation !== version || current?.id !== albumId) return;
      const pending = result.reviews.filter(review => !review.resolved).length;
      status.textContent = `${pending} request${pending === 1 ? "" : "s"} waiting.${result.approved ? " Customer approval is recorded for the current publication." : ""}`;
      for (const review of result.reviews) {
        const item = document.createElement("li"), heading = document.createElement("strong");
        const details = document.createElement("small"), message = document.createElement("p");
        heading.textContent = `${review.kind === "correction" ? "Correction request" : "Comment"} · ${review.page_name}${review.resolved ? " · Handled" : ""}${review.current_version ? "" : " · Previous publication"}`;
        details.textContent = `Customer ${review.customer_uid} · ${new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(review.created_at * 1000))}`;
        message.textContent = review.message;
        item.append(heading, details, message);
        if (!review.resolved) {
          const button = document.createElement("button"); button.type = "button"; button.className = "selection-button"; button.textContent = "Mark handled";
          button.addEventListener("click", async () => {
            if (busy || !window.confirm("Mark this customer request as handled?")) return;
            button.disabled = true;
            try {
              await post(`/admin/${albumId}/reviews/${encodeURIComponent(review.id)}/resolve`, {});
              await loadReviews(albumId);
              const refreshed = await json("/admin");
              if (generation === version) { directory = refreshed.albums; renderDirectory(); }
            } catch (error) {
              button.disabled = false;
              status.textContent = error.message || "Unable to update this customer request.";
            }
          });
          item.append(button);
        }
        list.append(item);
      }
    } catch (error) {
      if (generation === version) status.textContent = error.message || "Unable to load customer feedback.";
    }
  }
  async function run(action, text="Saving album changes…") {
    if (busy) return; const generation = version; busy = true; controls(); renderDirectory(); notice.textContent = text;
    try { await action(generation); } catch (error) { if (generation === version) notice.textContent = error.message || "Album management is temporarily unavailable."; }
    finally { if (generation === version) { busy = false; importing = false; $("#album-upload-progress").hidden = true; controls(); renderDirectory(); } }
  }
  async function load() {
    await run(async generation => { const result = await json("/admin"); if (generation!==version) return; ready=true; directory=result.albums; $("#sync-album-showcase").hidden=!result.public_sync_pending; renderDirectory(); if (current) { const response=await json("/admin/"+current.id); if(generation===version) { apply(response); await loadReviews(current.id); } } notice.textContent=""; },"Loading albums…");
  }
  async function select(id) {
    $("#album-share-panel").hidden=true; $("#album-share-url").value="";
    await run(async generation => { const result=await json("/admin/"+id); if(generation===version) { apply(result); await loadReviews(id); notice.textContent=current.deleted?"This album is in trash. Restore it as a private draft to continue editing.":""; } },"Opening album settings…");
  }
  function settings() {
    const data=Object.fromEntries(new FormData(form));
    data.private=form.elements.namedItem("private").checked; data.allow_download=form.elements.namedItem("allow_download").checked;
    data.event_id = eventSelect.value ? Number(eventSelect.value) : null;
    data.customer_uid = customerSelect.value;
    if (data.customer_uid) { data.private = true; data.expires_on = ""; }
    return { ...data, revision:current?.revision||0, album_id:current?.id||null };
  }
  form.addEventListener("input", event=>{ if(event.target.id!=="album-confirm-public" && event.target.id!=="album-customer-query" && event.target.id!=="album-create-event-name") dirty=true; if(event.target.id==="album-password-action" && event.target.value!=="set") form.elements.namedItem("password").value=""; controls(); });
  eventSelect.addEventListener("change", () => {
    const event = events.find(item => String(item.event_id) === eventSelect.value);
    $("#album-event-name").value = event?.event_name || "";
    dirty = true; controls();
  });
  customerSelect.addEventListener("change", () => {
    if (customerSelect.value) {
      form.elements.namedItem("private").checked = true;
      form.elements.namedItem("expires_on").value = "";
      $("#album-customer-status").textContent = "Assigned customer albums remain private and do not expire automatically.";
    } else {
      $("#album-customer-status").textContent = "Only existing active accounts with verified email can be assigned.";
    }
    dirty = true; controls();
  });
  $("#album-find-customer").addEventListener("click", async () => {
    try { await findCustomer($("#album-customer-query").value); }
    catch (error) { $("#album-customer-status").textContent = error.message || "Unable to find that customer account."; }
  });
  $("#album-create-event").addEventListener("click", async () => {
    const input = $("#album-create-event-name"), name = input.value.trim();
    if (!name) { $("#album-event-status").textContent = "Enter a name for the new event."; input.focus(); return; }
    if (busy || !ready) return;
    run(async generation => {
      try {
        const result = await post("/admin/events", { event_name: name });
        if (generation !== version) return;
        events.unshift(result.event);
        const option = document.createElement("option"); option.value = String(result.event.event_id);
        option.textContent = `${result.event.event_name} · ${result.event.event_id}`; eventSelect.append(option);
        eventSelect.value = option.value; $("#album-event-name").value = result.event.event_name;
        input.value = ""; dirty = true;
        $("#album-event-status").textContent = "Event created and selected for this album.";
        controls();
      } catch (error) {
        $("#album-event-status").textContent = error.message || "Unable to create the event.";
        throw error;
      }
    }, "Creating a new event…");
  });
  form.addEventListener("submit", event=>{ event.preventDefault(); if(busy||!form.reportValidity())return; run(async generation=>{ const result=await post("/save",settings()); if(generation===version){ apply(result); notice.textContent="Album settings saved as a private draft. Upload your pages, then publish."; } }); });
  $("#add-album").addEventListener("click",()=>{ if(busy||(!(!dirty&&!orderDirty)&&!window.confirm("Discard unsaved album changes?")))return; version++; current=undefined; previewSession=undefined; dirty=orderDirty=false; clearThumbs(); form.reset(); form.hidden=false; $("#album-upload-panel").hidden=true; $("#album-editor-title").textContent="New wedding album"; $("#album-draft-status").textContent="Save the album settings to start uploading pages."; $("#album-password-status").textContent="Private by default. Add an optional password for another layer of access control."; $("#album-share-url").value=""; $("#album-share-panel").hidden=true; notice.textContent=""; renderDirectory(); controls(); form.elements.namedItem("title").focus(); });
  $("#reload-album-admin").addEventListener("click",()=>{ if(!dirty&&!orderDirty||window.confirm("Discard unsaved album changes and check status?"))load(); });
  $("#album-admin-query").addEventListener("input",renderDirectory); $("#album-show-trash").addEventListener("change",renderDirectory);
  $("#save-album-order").addEventListener("click",()=>{ if(!current||busy||!orderDirty)return; run(async generation=>{const result=await post(`/${current.id}/order`,{revision:current.revision,page_ids:current.pages.map(page=>page.id)}); if(generation===version){apply(result);notice.textContent="Page order saved in your draft.";} }); });
  async function removePage(pageId) { if(busy||dirty||orderDirty){notice.textContent="Save your album settings and page order first.";return;} if(!window.confirm(pageId==="cover"?"Remove the cover from this draft?":"Remove this page from the draft? The published album stays unchanged."))return; run(async generation=>{const result=await post(`/${current.id}/remove-page`,{revision:current.revision,page_id:pageId});if(generation===version){apply(result);notice.textContent="Page removed from the draft.";}}); }
  $("#publish-album").addEventListener("click",()=>{ if(!current||busy||dirty||orderDirty)return; const confirmPublic=$("#album-confirm-public").checked; if(!current.settings.private&&!confirmPublic){notice.textContent="Confirm permission to display this album publicly.";return;}run(async generation=>{const result=await post(`/${current.id}/publish`,{revision:current.revision,confirm_public:confirmPublic});if(generation===version){apply(result);await loadReviews(current.id);notice.textContent=current.public_sync_pending?"Album access is published. Choose Refresh public album listing to retry its showcase update.":current.settings.private?current.settings.customer_uid?"Private album published. Your assigned customer can now open it from Client account.":"Private album published. Generate a sharing link for your customer.":"Your flipbook is live on the public Albums page.";}}); });
  $("#unpublish-album").addEventListener("click",()=>{if(!current||busy||dirty||orderDirty)return;run(async generation=>{const result=await post(`/${current.id}/unpublish`,{revision:current.revision});if(generation===version){apply(result);notice.textContent="Album unpublished. Customer sessions and downloads are blocked; your pages are preserved.";}});});
  $("#generate-album-link").addEventListener("click",()=>{if(!current||busy||dirty||orderDirty)return;if(current.share_active&&!window.confirm("Generate a new sharing link? The previous link and customer sessions will stop working."))return;run(async generation=>{const result=await post(`/${current.id}/share`,{revision:current.revision});if(generation===version){apply(result);$("#album-share-url").value=location.origin+`/album/${current.id}#key=`+encodeURIComponent(result.share_token);$("#album-share-panel").hidden=false;notice.textContent="Private sharing link generated. Share the password separately, if you set one.";}});});
  $("#copy-album-link").addEventListener("click",async()=>{try{await navigator.clipboard.writeText($("#album-share-url").value);notice.textContent="Album link copied.";}catch{$("#album-share-url").select();notice.textContent="Select and copy the album link above.";}});
  for(const [button,action,message] of [["#delete-album","delete","Move this album to trash? Its sharing links stop working immediately, and you can restore it later."],["#restore-album","restore","Restore this album as an unpublished private draft?"]])$(button).addEventListener("click",()=>{if(!current||busy||!window.confirm(message))return;run(async generation=>{const result=await post(`/${current.id}/${action}`,{revision:current.revision});if(generation===version){apply(result);notice.textContent=action==="delete"?"Album moved to trash. Private files are retained.":"Album restored as a draft. Review privacy before publishing and generate a new sharing link.";}});});
  $("#sync-album-showcase").addEventListener("click",()=>run(async generation=>{await post("/sync",{});if(generation===version){$("#sync-album-showcase").hidden=true;notice.textContent="Public Albums page refreshed.";}}));
  $("#reload-album-review").addEventListener("click",()=>loadReviews());
  $("#album-stop-import").addEventListener("click",()=>{stopRequested=true;$("#album-upload-status").textContent="Stopping after the current page. Uploaded pages stay in your private draft.";});
  function progress(text,value,max){$("#album-upload-status").textContent=text;const bar=$("#album-upload-progress");bar.hidden=false;bar.max=max;bar.value=value;}
  async function upload(file,kind,generation){const data=new FormData();data.set("revision",current.revision);data.set("file",file,file.name||"Album page.jpg");const result=await json(`/${current.id}/${kind}`,{method:"POST",body:data,timeoutMs:180000});if(generation!==version)throw new Error("Upload cancelled.");current=result.album;previewSession=result.preview_session;return result;}
  function canUpload(){if(!current||dirty||orderDirty){notice.textContent="Save the album settings and page order before uploading.";return false;}return!busy;}
  function replacePage(pageId, file) {
    if (!canUpload()) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 40 * 1024 * 1024) {
      notice.textContent = "Choose a JPEG, PNG or WebP replacement up to 40 MB."; return;
    }
    run(async generation => {
      const data = new FormData(); data.set("revision", current.revision); data.set("file", file, file.name);
      const result = await json(`/${current.id}/pages/${pageId}`, { method: "PUT", body: data, timeoutMs: 180000 });
      if (generation === version) { apply(result); notice.textContent = "Page replaced in the private draft. Publish to update the customer album."; }
    }, "Replacing album page…");
  }
  $("#album-images").addEventListener("change",event=>{const files=[...event.target.files].sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));event.target.value="";if(!files.length||!canUpload())return;run(async generation=>{importing=true;stopRequested=false;controls();let done=0;try{for(const file of files){if(stopRequested||generation!==version)break;if(!["image/jpeg","image/png","image/webp"].includes(file.type)||file.size>40*1024*1024)throw new Error("Choose JPEG, PNG or WebP files up to 40 MB each.");progress(`Uploading ${done+1} of ${files.length}: ${file.name}`,done,files.length);await upload(file,"pages",generation);done++;}if(generation===version)notice.textContent=`${done} files prepared. Your pages remain private until published.`;}finally{if(generation===version&&current){apply({album:current,preview_session:previewSession});progress(stopRequested?"Import stopped. Saved pages remain in your draft.":"Image upload finished.",done,files.length);}}},"Preparing album pages…");});
  $("#album-cover-file").addEventListener("change",event=>{const file=event.target.files[0];event.target.value="";if(!file||!canUpload())return;run(async generation=>{await upload(file,"cover",generation);if(generation===version){apply({album:current,preview_session:previewSession});notice.textContent="Cover saved in your draft.";}},"Preparing album cover…");});
  $("#album-pdf").addEventListener("change",event=>{const file=event.target.files[0];event.target.value="";if(!file||!canUpload())return;run(async generation=>{
    if(file.size>80*1024*1024)throw new Error("Choose a PDF up to 80 MB. Larger SmartAlbums exports can be uploaded as JPEG spreads instead.");
    importing=true;stopRequested=false;controls();progress("Loading the local PDF.js renderer…",0,100);
    const pdfjs=await import("../vendor/pdfjs/pdf.mjs");pdfjs.GlobalWorkerOptions.workerSrc=new URL("../vendor/pdfjs/pdf.worker.mjs",import.meta.url).href;
    const assets=new URL("../vendor/pdfjs/",import.meta.url).href;
    const task=pdfjs.getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,cMapUrl:assets+"cmaps/",cMapPacked:true,standardFontDataUrl:assets+"standard_fonts/",wasmUrl:assets+"wasm/",iccUrl:assets+"iccs/"});
    let pdf,done=0;
    try{pdf=await task.promise;const multiplier=current.settings.source_layout==="spreads"?2:1;if(current.pages.length+pdf.numPages*multiplier>500)throw new Error("This import would exceed 500 physical pages. Use another album or remove draft pages first.");
      await upload(file,"pdf",generation);
      for(let number=1;number<=pdf.numPages;number++){
        if(stopRequested||generation!==version)break;progress(`Preparing PDF page ${number} of ${pdf.numPages}…`,number-1,pdf.numPages);
        const page=await pdf.getPage(number),base=page.getViewport({scale:1}),scale=Math.min(5000/Math.max(base.width,base.height),Math.sqrt(16000000/(base.width*base.height))),viewport=page.getViewport({scale});
        const canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.floor(viewport.width));canvas.height=Math.max(1,Math.floor(viewport.height));
        try{await page.render({canvasContext:canvas.getContext("2d"),viewport,background:"rgb(255,255,255)"}).promise;const blob=await new Promise((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(new Error("This PDF page could not be converted.")),"image/jpeg",.94));const image=new File([blob],`PDF page ${String(number).padStart(3,"0")}.jpg`,{type:"image/jpeg"});await upload(image,"pages",generation);done++;}finally{page.cleanup();canvas.width=canvas.height=1;}
      }
      if(generation===version)notice.textContent=`${done} PDF pages prepared as optimized flipbook pages. The source PDF remains private; downloads follow your album setting.`;
    }catch(error){if(error.name==="PasswordException")throw new Error("Export an unlocked PDF from SmartAlbums for import. You can protect the finished album with its own password.");throw error;}
    finally{if(pdf)await pdf.destroy();else await task.destroy();if(generation===version&&current){apply({album:current,preview_session:previewSession});$("#album-upload-status").textContent=stopRequested?"Import stopped. Uploaded pages remain in your private draft.":`${done} PDF pages converted.`;}}
  },"Importing PDF album…");});
  controls();
  return{open(){if(!ready){load();loadEvents();}},isDirty:()=>dirty||orderDirty||importing,reset(){version++;stopRequested=true;clearThumbs();directory=[];events=[];current=previewSession=undefined;ready=busy=dirty=orderDirty=importing=false;form.reset();form.hidden=true;$("#album-upload-panel").hidden=true;$("#album-share-panel").hidden=true;$("#album-share-url").value="";$("#album-admin-query").value="";$("#album-customer-query").value="";$("#album-event-select").replaceChildren();$("#album-customer-select").replaceChildren();$("#album-upload-status").textContent="";$("#album-pages-grid").replaceChildren();$("#album-cover-preview").replaceChildren();notice.textContent="";renderDirectory();controls();}};
}
