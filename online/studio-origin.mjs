// Public API origins never contain credentials, paths, query strings or fragments.
export function trustedPhotoApiOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash) return url.origin;
  } catch { /* The caller handles an unconfigured origin. */ }
  return null;
}
