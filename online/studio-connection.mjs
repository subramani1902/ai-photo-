// Public connection metadata contains only an origin and freshness timestamps.
// It grants no access to invoice, gallery, administrator or biometric data.
import { trustedPhotoApiOrigin } from "./studio-origin.mjs";

export class StudioConnectionError extends Error {}

export function createStudioConnection({ configuration, request = fetch, now = Date.now, publicMetadata = false } = {}) {
  let cached, validUntil = 0;
  const fallback = trustedPhotoApiOrigin(configuration?.photoApiBaseUrl);
  const project = configuration?.firebase?.projectId;
  const offline = () => new StudioConnectionError("The studio connection is offline. Keep the studio computer online, then choose Connect again or Check status.");
  return {
    invalidate() { cached = undefined; validUntil = 0; },
    async resolve(idToken, { refresh = false } = {}) {
      if (!refresh && cached && validUntil > now()) return cached;
      // Preserve existing local/demo integrations that supply an explicit API origin only.
      if (!project) {
        if (!fallback) throw offline();
        return fallback;
      }
      if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) || (!idToken && !publicMetadata)) throw offline();
      const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(project)}/databases/(default)/documents/website_runtime/photo_api`;
      let response;
      try {
        response = await request(url, { headers: idToken ? { Authorization: "Bearer " + idToken } : {}, cache: "no-store", signal: AbortSignal.timeout(8000) });
      } catch { throw offline(); }
      if (response.status === 404 && fallback) return fallback;
      if (!response.ok) throw offline();
      const data = await response.json().catch(() => ({}));
      const fields = data.fields || {};
      const origin = trustedPhotoApiOrigin(fields.api_origin?.stringValue);
      const expires = Date.parse(fields.expires_at?.timestampValue);
      if (!origin || (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(origin) && origin !== fallback)
          || !Number.isFinite(expires) || expires <= now()) throw offline();
      cached = origin; validUntil = Math.min(expires, now() + 30000);
      return cached;
    },
  };
}
