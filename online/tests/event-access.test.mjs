import assert from "node:assert/strict";
import test from "node:test";
import { createEventAccessManager } from "../admin/event-access.js";

class Element {
  constructor(id = "") {
    this.id = id;
    this.children = [];
    this.listeners = new Map();
    this.dataset = {};
    this.value = "";
    this.textContent = "";
    this.disabled = false;
    this.checked = false;
  }
  addEventListener(type, handler) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(handler);
    this.listeners.set(type, listeners);
  }
  async dispatch(type, event = {}) {
    for (const handler of this.listeners.get(type) ?? []) await handler(event);
  }
  append(...children) {
    this.children.push(...children);
    if (this.tagName === "SELECT" && !this.value && children.length) this.value = children[0].value;
  }
  replaceChildren(...children) {
    this.children = children;
    if (this.tagName === "SELECT") this.value = children[0]?.value ?? "";
  }
  reportValidity() { return true; }
  reset() {}
  focus() {}
  get selectedOptions() {
    const selected = this.children.find(option => option.value === this.value);
    return selected ? [selected] : [];
  }
}

function createDocument() {
  const elements = new Map();
  for (const id of ["event-access-form", "access-event", "access-uid", "access-expiry",
    "access-downloads", "access-favourites", "event-access-members",
    "event-access-members-status", "event-access-message", "save-event-access",
    "reload-event-access"]) elements.set("#" + id, new Element(id));
  elements.get("#access-event").tagName = "SELECT";
  return {
    elements,
    querySelector: selector => elements.get(selector),
    createElement: tag => Object.assign(new Element(), { tagName: tag.toUpperCase() }),
  };
}

test("event access manager lists members and sends explicit grant permissions", async () => {
  const document = createDocument();
  globalThis.document = document;
  globalThis.window = { confirm: () => true };
  const requests = [];
  const manager = createEventAccessManager(async (path, options = {}) => {
    requests.push({ path, options });
    if (path === "/admin/events") return { events: [{ event_id: 7, event_name: "Wedding" }] };
    if (path === "/admin/events/7/members") return { members: [{
      firebase_uid: "customer-uid", expires_at: "2030-01-01T00:00:00Z", permissions: ["view", "download"],
    }] };
    return {};
  });

  manager.open();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(document.elements.get("#event-access-members").children.length, 1);
  assert.match(document.elements.get("#event-access-members").children[0].children[0].children[0].textContent, /customer-uid/);

  document.elements.get("#access-uid").value = "  new-customer  ";
  document.elements.get("#access-downloads").checked = false;
  document.elements.get("#access-favourites").checked = true;
  const requestedExpiry = new Date(document.elements.get("#access-expiry").value).toISOString();
  await document.elements.get("#event-access-form").dispatch("submit", { preventDefault() {} });

  const grant = requests.find(request => request.path === "/admin/events/7/members/new-customer");
  assert.equal(grant.options.method, "PUT");
  assert.deepEqual(JSON.parse(grant.options.body), {
    expires_at: requestedExpiry,
    downloads: false,
    favourites: true,
  });
  assert.equal(document.elements.get("#event-access-message").textContent, "Event access saved.");
  delete globalThis.document;
  delete globalThis.window;
});

test("event access manager revokes only after confirmation", async () => {
  const document = createDocument();
  globalThis.document = document;
  globalThis.window = { confirm: () => true };
  const requests = [];
  const manager = createEventAccessManager(async (path, options = {}) => {
    requests.push({ path, options });
    if (path === "/admin/events") return { events: [{ event_id: 7, event_name: "Wedding" }] };
    if (path === "/admin/events/7/members") return { members: [{
      firebase_uid: "customer-uid", expires_at: "2030-01-01T00:00:00Z", permissions: ["view"],
    }] };
    return {};
  });
  manager.open();
  await new Promise(resolve => setImmediate(resolve));
  const revoke = document.elements.get("#event-access-members").children[0].children[1];
  await revoke.dispatch("click");
  assert.ok(requests.some(request => request.path === "/admin/events/7/members/customer-uid"
    && request.options.method === "DELETE"));
  delete globalThis.document;
  delete globalThis.window;
});
