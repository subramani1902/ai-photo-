import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { createStudioConnection } from "../studio-connection.mjs";
import { trustedPhotoApiOrigin } from "../studio-packages.mjs";

const now = Date.parse("2026-12-03T12:00:00Z");
const oldOrigin = "https://old-studio.trycloudflare.com", newOrigin = "https://new-studio.trycloudflare.com";
const configuration = { enabled: true, firebase: { projectId: "demo-studio" }, photoApiBaseUrl: oldOrigin };
const record = (origin = newOrigin, expiry = now + 180000) => ({ fields: {
  api_origin: { stringValue: origin }, expires_at: { timestampValue: new Date(expiry).toISOString() },
} });

test("signed-in connection discovery follows a replacement tunnel and caches only briefly", async () => {
  let time = now, current = newOrigin;
  const calls = [];
  const connection = createStudioConnection({ configuration, now: () => time, request: async (url, options) => {
    calls.push([url, options]);
    assert.equal(options.headers.Authorization, "Bearer test-id-token");
    assert.equal(url.includes("test-id-token"), false);
    return Response.json(record(current));
  } });
  assert.equal(await connection.resolve("test-id-token"), newOrigin);
  assert.equal(await connection.resolve("test-id-token"), newOrigin);
  assert.equal(calls.length, 1);
  current = "https://replacement-studio.trycloudflare.com";
  time += 31000;
  assert.equal(await connection.resolve("test-id-token"), current);
  connection.invalidate();
  await connection.resolve("test-id-token");
  assert.equal(calls.length, 3);
});

test("expired or untrusted discovery records cannot redirect an administrator token", async () => {
  for (const response of [record(newOrigin, now - 1), record("https://attacker.example"),
    record("https://user:pass@new-studio.trycloudflare.com"), record(newOrigin + "/private"),
    { fields: {} }]) {
    const connection = createStudioConnection({ configuration, now: () => now, request: async () => Response.json(response) });
    await assert.rejects(connection.resolve("test-id-token"), /offline/);
  }
  for (const status of [401, 403, 503]) {
    const connection = createStudioConnection({ configuration, request: async () => new Response("", { status }) });
    await assert.rejects(connection.resolve("test-id-token"), /offline/);
  }
});

test("legacy integrations keep their explicit HTTPS origin; missing identity never queries discovery", async () => {
  const missing = createStudioConnection({ configuration, request() { assert.fail("No unauthenticated discovery request"); } });
  await assert.rejects(missing.resolve(""), /offline/);
  assert.equal(await createStudioConnection({ configuration: { photoApiBaseUrl: oldOrigin } }).resolve("token"), oldOrigin);
  const absent = createStudioConnection({ configuration, request: async () => new Response("", { status: 404 }) });
  assert.equal(await absent.resolve("token"), oldOrigin);
});

test("public package and invoice pages can discover only the public connection record without sending credentials", async () => {
  let calls = 0;
  const connection = createStudioConnection({ configuration, publicMetadata: true, now: () => now,
    request: async (url, options) => {
      calls++;
      assert.equal(new URL(url).pathname.endsWith("/documents/website_runtime/photo_api"), true);
      assert.equal(options.headers.Authorization, undefined);
      return Response.json(record());
    },
  });
  assert.equal(await connection.resolve(), newOrigin);
  assert.equal(calls, 1);
});

const studioCode = (await readFile(new URL("../admin/studio.js", import.meta.url), "utf8"))
  .replace(/^import [^\n]+;\r?\n/gm, "")
  .replace('const { default: config } = await import("../firebase-config.js");', "const config = configuration;");

async function studioHarness() {
  const elements = new Map();
  function element(selector) {
    if (!elements.has(selector)) elements.set(selector, { hidden: false, disabled: false, value: "", textContent: "",
      dataset: {}, handlers: new Map(), setAttribute() {}, removeAttribute() {}, reset() {},
      addEventListener(type, handler) { this.handlers.set(type, handler); }, querySelector: element });
    return elements.get(selector);
  }
  const panels = ["clients", "event-access", "billing", "packages", "homepage-manager", "album-manager"].map(name => Object.assign(element("nav-" + name), { dataset: { panel: name } }));
  element("#studio-workspace").hidden = true;
  const state = { user: null, signOuts: 0, offline: false, origin: oldOrigin, fetches: [], failFetch: false, status: 200 };
  const client = { getIdToken: async () => "test-id-token", getCurrentUser: async () => state.user,
    signOut: async () => { state.signOuts++; state.user = null; } };
  const api = await vm.runInNewContext("(async () => {" + studioCode + "\nreturn { authenticate, request }; })()", {
    document: { querySelector: element, querySelectorAll: () => panels },
    window: { addEventListener() {}, confirm: () => true }, location: { hash: "" }, configuration, AbortSignal, FormData,
    createFirebaseClient: () => client, trustedPhotoApiOrigin,
    createStudioConnection: () => ({ invalidate() {}, resolve: async (_token, options) => {
      if (state.offline) throw new Error("The studio connection is offline.");
      if (options?.refresh) state.origin = newOrigin;
      return state.origin;
    } }),
    ...Object.fromEntries(["createClientManager", "createEventAccessManager", "createPackageManager", "createBillingManager", "createHomepageManager", "createAlbumManager"]
      .map(name => [name, () => ({ open() {}, reset() {}, isDirty: () => false })])),
    fetch: async (url, options) => {
      state.fetches.push([url, options]);
      if (state.failFetch && url.startsWith(oldOrigin)) throw new TypeError("Network interrupted");
      return Response.json(state.status === 200 ? { photos: true, studio: true, albums: true } : { detail: "Administrator access denied." }, { status: state.status });
    },
  });
  return { api, state, element };
}

test("a studio outage keeps a verified sign-in and allows reconnection without another login", async () => {
  const { api, state, element } = await studioHarness();
  state.offline = true;
  await api.authenticate(async () => { state.user = { emailVerified: true }; });
  assert.equal(state.signOuts, 0);
  assert.equal(element("#admin-reconnect").hidden, false);
  assert.equal(element("#studio-workspace").hidden, true);
  assert.match(element("#admin-login-message").textContent, /signed in/);
  state.offline = false;
  await api.authenticate(async () => {});
  assert.equal(element("#studio-workspace").hidden, false);
  assert.equal(element("#admin-login").hidden, true);
});

test("an access denial still signs out the account and never opens the admin workspace", async () => {
  const { api, state, element } = await studioHarness();
  state.status = 403;
  await api.authenticate(async () => { state.user = { emailVerified: true }; });
  assert.equal(state.signOuts, 1);
  assert.equal(element("#studio-workspace").hidden, true);
  assert.equal(element("#admin-reconnect").hidden, true);
});

test("connection recovery retries a read on the new tunnel but never replays a save or payment", async () => {
  const read = await studioHarness();
  read.state.failFetch = true;
  assert.equal((await read.api.request("/api/studio/access")).status, 200);
  assert.deepEqual(read.state.fetches.map(([url]) => url), [oldOrigin + "/api/studio/access", newOrigin + "/api/studio/access"]);
  const write = await studioHarness();
  write.state.failFetch = true;
  await assert.rejects(write.api.request("/api/studio/payments", { method: "POST", body: "{}" }), /interrupted/);
  assert.equal(write.state.fetches.length, 1);
});
