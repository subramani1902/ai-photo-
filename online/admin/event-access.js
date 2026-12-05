const $ = selector => document.querySelector(selector);

export function createEventAccessManager(request) {
  const form = $("#event-access-form"), eventSelect = $("#access-event");
  const uidInput = $("#access-uid"), expiryInput = $("#access-expiry");
  const downloadsInput = $("#access-downloads"), favouritesInput = $("#access-favourites");
  const membersList = $("#event-access-members"), membersStatus = $("#event-access-members-status");
  const notice = $("#event-access-message"), submit = $("#save-event-access");
  let eventsVersion = 0, membersVersion = 0, loading = false, saving = false, dirty = false;

  const post = (path, body) => request(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  function setDefaultExpiry() {
    const expiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    expiry.setMinutes(expiry.getMinutes() - expiry.getTimezoneOffset());
    expiryInput.value = expiry.toISOString().slice(0, 16);
  }

  function renderControls() {
    submit.disabled = loading || saving || !eventSelect.value || !uidInput.value.trim()
      || !expiryInput.value;
    eventSelect.disabled = loading || saving;
    $("#reload-event-access").disabled = loading || saving;
  }

  function renderMembers(members, version) {
    if (version !== membersVersion) return;
    membersList.replaceChildren();
    if (!members.length) {
      membersStatus.textContent = "No active access grants for this event.";
      return;
    }
    const expiredCount = members.filter(member => new Date(member.expires_at) <= new Date()).length;
    membersStatus.textContent = `${members.length} active grant record${members.length === 1 ? "" : "s"}${expiredCount ? ` · ${expiredCount} expired` : ""}.`;
    for (const member of members) {
      const item = document.createElement("li"), details = document.createElement("div");
      const uid = document.createElement("strong"), access = document.createElement("small");
      const revoke = document.createElement("button");
      uid.textContent = member.firebase_uid;
      const expiry = new Date(member.expires_at);
      const expiryText = Number.isNaN(expiry.getTime()) ? "at an invalid date"
        : expiry <= new Date() ? "expired " + new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(expiry)
          : "expires " + new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(expiry);
      access.textContent = `${expiryText} · ${member.permissions.filter(value => value !== "view").join(", ") || "view only"}`;
      revoke.type = "button";
      revoke.className = "selection-button";
      revoke.textContent = "Revoke";
      revoke.addEventListener("click", async () => {
        if (loading || saving || !window.confirm(`Revoke this account's access to ${eventSelect.selectedOptions[0]?.textContent || "this event"}?`)) return;
        const eventId = eventSelect.value;
        saving = true;
        renderControls();
        notice.textContent = "Revoking event access…";
        try {
          await request(`/admin/events/${encodeURIComponent(eventId)}/members/${encodeURIComponent(member.firebase_uid)}`, {
            method: "DELETE",
          });
          notice.textContent = "Event access revoked.";
          await loadMembers();
        } catch (error) {
          notice.textContent = error.message || "Unable to revoke event access.";
        } finally {
          saving = false;
          renderControls();
        }
      });
      details.append(uid, access);
      item.append(details, revoke);
      membersList.append(item);
    }
  }

  async function loadMembers() {
    const eventId = eventSelect.value, version = ++membersVersion;
    membersList.replaceChildren();
    if (!eventId) {
      membersStatus.textContent = "Choose an event to review its access.";
      return;
    }
    membersStatus.textContent = "Loading event members…";
    try {
      const result = await request(`/admin/events/${encodeURIComponent(eventId)}/members`);
      renderMembers(result.members, version);
    } catch (error) {
      if (version === membersVersion) membersStatus.textContent = error.message || "Unable to load event members.";
    }
  }

  async function loadEvents() {
    const version = ++eventsVersion;
    loading = true;
    renderControls();
    notice.textContent = "Loading your events…";
    try {
      const result = await request("/admin/events");
      if (version !== eventsVersion) return;
      const selected = eventSelect.value;
      eventSelect.replaceChildren();
      for (const event of result.events) {
        const option = document.createElement("option");
        option.value = String(event.event_id);
        option.textContent = `${event.event_name} · ${event.event_id}`;
        eventSelect.append(option);
      }
      if (result.events.some(event => String(event.event_id) === selected)) eventSelect.value = selected;
      if (!result.events.length) {
        const option = document.createElement("option");
        option.value = "";
        option.textContent = "No events available";
        eventSelect.append(option);
        notice.textContent = "No event folders are assigned to your admin account yet.";
      } else {
        notice.textContent = "";
        await loadMembers();
      }
    } catch (error) {
      if (version === eventsVersion) notice.textContent = error.message || "Unable to load your events.";
    } finally {
      if (version === eventsVersion) {
        loading = false;
        renderControls();
      }
    }
  }

  form.addEventListener("input", () => { dirty = true; renderControls(); });
  form.addEventListener("change", () => { dirty = true; renderControls(); });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (saving || loading || !form.reportValidity()) return;
    const eventId = eventSelect.value, uid = uidInput.value.trim();
    if (!uid || uid.length > 128) {
      notice.textContent = "Enter the customer's Firebase account ID.";
      uidInput.focus();
      return;
    }
    saving = true;
    renderControls();
    notice.textContent = "Saving event access…";
    try {
      const expiry = new Date(expiryInput.value);
      if (Number.isNaN(expiry.getTime()) || expiry <= new Date()) throw new Error("Choose a future expiry date and time.");
      await post(`/admin/events/${encodeURIComponent(eventId)}/members/${encodeURIComponent(uid)}`, {
        expires_at: expiry.toISOString(),
        downloads: downloadsInput.checked,
        favourites: favouritesInput.checked,
      });
      dirty = false;
      uidInput.value = "";
      setDefaultExpiry();
      notice.textContent = "Event access saved.";
      await loadMembers();
    } catch (error) {
      notice.textContent = error.message || "Unable to save event access.";
    } finally {
      saving = false;
      renderControls();
    }
  });
  eventSelect.addEventListener("change", loadMembers);
  $("#reload-event-access").addEventListener("click", loadEvents);

  return {
    open() {
      if (!expiryInput.value) setDefaultExpiry();
      loadEvents();
    },
    isDirty: () => dirty,
    reset() {
      eventsVersion++;
      membersVersion++;
      dirty = saving = loading = false;
      form.reset();
      setDefaultExpiry();
      eventSelect.replaceChildren();
      membersList.replaceChildren();
      membersStatus.textContent = "";
      notice.textContent = "";
      renderControls();
    },
  };
}
