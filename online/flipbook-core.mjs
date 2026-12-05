export function fitBook({ width, height, pageWidth, pageHeight, mode = "auto" }) {
  if (![width, height, pageWidth, pageHeight].every(value => Number.isFinite(value) && value > 0)) throw new Error("Invalid album dimensions.");
  const double = mode === "double" || (mode === "auto" && width >= 740);
  const scale = Math.min(Math.max(100, width - 48) / (pageWidth * (double ? 2 : 1)), Math.max(100, height - 48) / pageHeight);
  return { width: Math.max(1, Math.floor(pageWidth * scale)), height: Math.max(1, Math.floor(pageHeight * scale)), double };
}

export function pageWindow(current, count, radius = 3) {
  const first = Math.max(0, current - radius), last = Math.min(count - 1, current + radius + 1);
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => first + index);
}

export function validateFlipbook(manifest) {
  const album = manifest?.album;
  if (!album || !/^[a-f0-9]{32}$/.test(album.id) || !Array.isArray(album.pages) || album.pages.length > 500
      || !["auto", "single", "double"].includes(album.display_mode) || typeof album.allow_download !== "boolean") throw new Error("The album could not be read.");
  const seen = new Set();
  for (const page of [...album.pages, ...(album.cover ? [album.cover] : [])]) {
    if (!/^[a-f0-9]{32}$/.test(page.id) || seen.has(page.id) || ![page.width, page.height].every(value => Number.isInteger(value) && value > 0 && value <= 80000)) throw new Error("An album page is invalid.");
    seen.add(page.id);
  }
  if (typeof manifest.session !== "string" || !manifest.session.startsWith("a1.")) throw new Error("The album session is invalid.");
  return album;
}

export function createPageCache(loader, { maximum = 12, urls = URL } = {}) {
  const cache = new Map();
  let generation = 0;
  return {
    async get(id, variant) {
      const key = id + ":" + variant;
      if (cache.has(key)) { const value = cache.get(key); cache.delete(key); cache.set(key, value); return value.promise; }
      const entry = { url: null }, current = generation;
      entry.promise = Promise.resolve().then(() => loader(id, variant)).then(blob => {
        if (generation !== current || cache.get(key) !== entry) throw new Error("Page loading cancelled.");
        entry.url = urls.createObjectURL(blob);
        return entry.url;
      }).catch(error => { if (cache.get(key) === entry) cache.delete(key); throw error; });
      cache.set(key, entry);
      while (cache.size > maximum) {
        const oldest = cache.keys().next().value, value = cache.get(oldest); cache.delete(oldest);
        if (value.url) urls.revokeObjectURL(value.url);
      }
      return entry.promise;
    },
    retain(ids) {
      for (const [key, entry] of cache) if (!ids.has(key.split(":")[0])) { cache.delete(key); if (entry.url) urls.revokeObjectURL(entry.url); }
    },
    clear() { generation++; for (const entry of cache.values()) if (entry.url) urls.revokeObjectURL(entry.url); cache.clear(); },
    get size() { return cache.size; },
  };
}
