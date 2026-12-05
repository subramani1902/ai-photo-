export const albumCategories = Object.freeze({ traditional: "Traditional", wedding: "Wedding", reception: "Reception", engagement: "Engagement", celebration: "Celebrations", other: "Other events" });
const allowed = ["id", "title", "event_name", "category", "event_date", "description", "has_cover"];

export function validateAlbumCatalogue(value) {
  if (value?.schema_version !== 2 || !Array.isArray(value.albums) || value.albums.length > 200) throw new Error("Albums are temporarily unavailable.");
  const seen = new Set();
  return value.albums.map(album => {
    if (!album || !/^[a-f0-9]{32}$/.test(album.id) || seen.has(album.id) || Object.keys(album).some(key => !allowed.includes(key))) throw new Error("The public album collection could not be read.");
    seen.add(album.id);
    for (const [key, maximum] of [["title", 100], ["event_name", 100], ["description", 400]]) if (typeof album[key] !== "string" || album[key].length > maximum) throw new Error("The public album collection is invalid.");
    if (!album.title.trim() || !album.event_name.trim() || !Object.hasOwn(albumCategories, album.category) || typeof album.has_cover !== "boolean" || typeof album.event_date !== "string") throw new Error("The public album collection is invalid.");
    if (album.event_date && (!/^\d{4}-\d{2}-\d{2}$/.test(album.event_date) || !Number.isFinite(Date.parse(album.event_date + "T00:00:00Z")) || new Date(album.event_date + "T00:00:00Z").toISOString().slice(0,10) !== album.event_date)) throw new Error("The album date is invalid.");
    return { ...album };
  });
}

export function decodeAlbumDocument(document) {
  const fields = document?.fields || {};
  if (Object.keys(fields).some(key => !["schema_version", "revision", "albums", "updated_at"].includes(key)) || !fields.albums?.arrayValue) throw new Error("The public album collection is invalid.");
  const albums = (fields.albums.arrayValue.values || []).map(item => {
    const entry = item.mapValue?.fields;
    if (!entry) throw new Error("The public album collection is invalid.");
    return Object.fromEntries(Object.entries(entry).map(([key, value]) => [key, key === "has_cover" ? value.booleanValue : value.stringValue]));
  });
  return validateAlbumCatalogue({ schema_version: Number(fields.schema_version?.integerValue), albums });
}

export async function loadPublicAlbums({ projectId, request = fetch } = {}) {
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId || "")) throw new Error("Albums are temporarily unavailable.");
  const response = await request(`https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/website_public/albums`, { cache: "no-store", signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("We couldn’t load the albums. Please try again.");
  return decodeAlbumDocument(await response.json());
}

export function findAlbums(albums, { query = "", category = "all" } = {}) {
  const needle = query.normalize("NFKC").trim().toLocaleLowerCase();
  return albums.filter(album => (category === "all" || album.category === category) && `${album.title} ${album.event_name} ${album.description}`.normalize("NFKC").toLocaleLowerCase().includes(needle))
    .sort((a,b) => b.event_date.localeCompare(a.event_date) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}
export function albumDate(day) { return day ? new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(day + "T00:00:00Z")) : ""; }
