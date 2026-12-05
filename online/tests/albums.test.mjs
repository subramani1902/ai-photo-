import assert from "node:assert/strict";
import test from "node:test";
import { albumDate, decodeAlbumDocument, findAlbums, loadPublicAlbums, safeAlbumLink, validateAlbumCatalogue, validateAlbumFields } from "../albums-content.mjs";

const example = { id: "a".repeat(32), title: "Wedding album", event_name: "Test celebration", category: "wedding", event_date: "2026-12-01", description: "Traditions and memories", album_url: "https://albums.example.com/view/story?mode=book#page=1", cover_url: "" };
const documentFor = albums => ({ fields: { schema_version: { integerValue: "1" }, revision: { integerValue: "2" }, updated_at: { timestampValue: "2026-12-05T00:00:00Z" }, albums: { arrayValue: { values: albums.map(album => ({ mapValue: { fields: Object.fromEntries(Object.entries(album).map(([key, value]) => [key, { stringValue: value }])) } })) } } } });

test("album links allow public HTTPS viewers but reject scripts, credentials and local addresses", () => {
  assert.equal(safeAlbumLink(example.album_url), example.album_url);
  assert.equal(safeAlbumLink("", { cover: true }), "");
  for (const value of ["javascript:alert(1)", "http://albums.example.com", "//albums.example.com", "file:///D:/photo.jpg", "/gallery.html", "https://user:secret@albums.example.com/", "https://127.1/photo", "https://[::1]/", "https://192.168.0.1/", "https://localhost/", "https://studio.local/", "https://albums.example.com:8443/", "https://albums.example.com/%0afoo", "https://albums.example.com\\@localhost", "https://albums.example.com/%5cfoo"]) assert.throws(() => safeAlbumLink(value), value);
});

test("album fields validate real calendar dates and category values", () => {
  assert.equal(validateAlbumFields({ ...example, event_date: "2028-02-29" }).event_date, "2028-02-29");
  for (const extra of [{ title: " " }, { event_date: "2026-02-29" }, { event_date: "0000-01-01" }, { category: "private" }, { description: "x".repeat(401) }, { cover_url: "javascript:alert(1)" }]) assert.throws(() => validateAlbumFields({ ...example, ...extra }));
  assert.match(albumDate("2026-12-01"), /December/);
  assert.equal(albumDate(""), "");
});

test("public album decoding rejects draft or private metadata, duplicates and malformed data", () => {
  assert.deepEqual(decodeAlbumDocument(documentFor([example])), [example]);
  assert.deepEqual(decodeAlbumDocument({ fields: { schema_version: { integerValue: "1" }, albums: { arrayValue: {} } } }), []);
  assert.throws(() => decodeAlbumDocument(documentFor([{ ...example, customer_email: "private@example.test" }])));
  assert.throws(() => decodeAlbumDocument({ fields: { ...documentFor([]).fields, draft: { stringValue: "private" } } }));
  assert.throws(() => validateAlbumCatalogue({ schema_version: 1, albums: [example, example] }));
  assert.throws(() => validateAlbumCatalogue({ schema_version: 1, albums: [{ ...example, id: "../private" }] }));
  assert.throws(() => decodeAlbumDocument({ fields: { schema_version: { integerValue: "1" } } }));
});

test("many event albums can be filtered and sorted without changing the source collection", () => {
  const reception = { ...example, id: "b".repeat(32), category: "reception", title: "Evening reception", event_date: "2026-12-02" };
  const tamil = { ...example, id: "c".repeat(32), title: "தமிழ் திருமணம்", category: "traditional" };
  const source = [example, reception, tamil];
  assert.equal(findAlbums(source)[0].id, reception.id);
  assert.deepEqual(findAlbums(source, { query: "  evening ", category: "reception" }), [reception]);
  assert.deepEqual(findAlbums(source, { query: "தமிழ்" }), [tamil]);
  assert.deepEqual(findAlbums(source, { query: "no matching event" }), []);
  assert.deepEqual(source, [example, reception, tamil]);
});

test("the public catalogue uses one fresh exact-document read and surfaces service errors", async () => {
  let observed;
  assert.deepEqual(await loadPublicAlbums({ projectId: "demo-studio", request: async (url, options) => { observed = { url, options }; return { ok: true, json: async () => documentFor([example]) }; } }), [example]);
  assert.equal(observed.url, "https://firestore.googleapis.com/v1/projects/demo-studio/databases/(default)/documents/website_public/albums");
  assert.equal(observed.options.cache, "no-store");
  assert.equal(observed.options.headers, undefined);
  await assert.rejects(loadPublicAlbums({ projectId: "demo-studio", request: async () => ({ ok: false, status: 403 }) }), /load the albums/);
  await assert.rejects(loadPublicAlbums({ projectId: "../other-project" }));
});
