export const albumCategories = Object.freeze({ traditional: "Traditional", wedding: "Wedding", reception: "Reception", engagement: "Engagement", celebration: "Celebrations", other: "Other events" });
const fields = ["title", "event_name", "category", "event_date", "description", "album_url", "cover_url"];
const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/i;

export function safeAlbumLink(value, { cover = false } = {}) {
  if (typeof value !== "string" || value.length > 1500) throw new Error("Use an HTTPS link up to 1,500 characters.");
  value = value.trim();
  if (cover && !value) return "";
  if (!value || /[\s\\\u0000-\u001f\u007f]/u.test(value) || /%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)/i.test(value)) throw new Error("Use a valid public HTTPS link.");
  let url;
  try { url = new URL(value); } catch { throw new Error("Use a valid public HTTPS link."); }
  const host = url.hostname.replace(/\.$/, "");
  if (url.protocol !== "https:" || url.username || url.password || url.port || host.length > 253 || !domain.test(host)
      || /\.(?:localhost|local|internal|lan|test|invalid)$/i.test(host)) throw new Error("Use a public HTTPS website link without a login or custom port in the URL.");
  return value;
}

export function validateAlbumFields(value) {
  const clean = {};
  for (const [key, maximum, required] of [["title", 100, true], ["event_name", 100, true], ["description", 400, false]]) {
    if (typeof value[key] !== "string" || value[key].length > maximum || /[\u0000-\u001f\u007f]/u.test(value[key]) || (required && !value[key].trim())) throw new Error("Enter an album title and event name within the displayed limits.");
    clean[key] = value[key].trim();
  }
  if (!Object.hasOwn(albumCategories, value.category)) throw new Error("Choose an album category.");
  clean.category = value.category;
  const day = value.event_date;
  if (typeof day !== "string" || (day && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith("0000") || !Number.isFinite(Date.parse(day + "T00:00:00Z")) || new Date(day + "T00:00:00Z").toISOString().slice(0, 10) !== day))) throw new Error("Choose a valid event date.");
  clean.event_date = day;
  clean.album_url = safeAlbumLink(value.album_url);
  clean.cover_url = safeAlbumLink(value.cover_url, { cover: true });
  return clean;
}

export function validateAlbumCatalogue(value) {
  if (value?.schema_version !== 1 || !Array.isArray(value.albums) || value.albums.length > 200) throw new Error("Albums are temporarily unavailable.");
  const seen = new Set();
  return value.albums.map(album => {
    if (!album || !/^[a-f0-9]{32}$/.test(album.id) || seen.has(album.id)
        || Object.keys(album).some(key => !["id", ...fields].includes(key))) throw new Error("The album collection could not be read.");
    seen.add(album.id);
    return { id: album.id, ...validateAlbumFields(album) };
  });
}

export function decodeAlbumDocument(document) {
  const data = document?.fields || {};
  if (Object.keys(data).some(key => !["schema_version", "revision", "albums", "updated_at"].includes(key))) throw new Error("The public album collection is invalid.");
  if (!data.albums?.arrayValue || (data.albums.arrayValue.values && !Array.isArray(data.albums.arrayValue.values))) throw new Error("The public album collection is invalid.");
  const albums = (data.albums.arrayValue.values || []).map(item => {
    const entry = item.mapValue?.fields;
    if (!entry) throw new Error("The public album collection is invalid.");
    return Object.fromEntries(Object.entries(entry).map(([key, value]) => [key, value.stringValue]));
  });
  return validateAlbumCatalogue({ schema_version: Number(data.schema_version?.integerValue), albums });
}

export async function loadPublicAlbums({ projectId, request = fetch } = {}) {
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId || "")) throw new Error("Albums are temporarily unavailable.");
  const response = await request(`https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/website_public/albums`, { cache: "no-store", signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("We couldn’t load the albums. Please try again.");
  return decodeAlbumDocument(await response.json());
}

export function findAlbums(albums, { query = "", category = "all" } = {}) {
  const needle = query.normalize("NFKC").trim().toLocaleLowerCase();
  return albums.filter(album => (category === "all" || album.category === category)
    && `${album.title} ${album.event_name} ${album.description}`.normalize("NFKC").toLocaleLowerCase().includes(needle))
    .sort((a, b) => b.event_date.localeCompare(a.event_date) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

export function albumDate(day) {
  return day ? new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(day + "T00:00:00Z")) : "";
}
