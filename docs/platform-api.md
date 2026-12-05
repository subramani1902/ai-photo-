# Current contracts and proposed cloud API

Updated 3 December 2026. Current endpoints below exist in source. Supabase routes cannot be verified live until the existing organization restriction is lifted. Proposed routes are a specification, not a claim of deployed functionality.

## Current studio/private API

Base: current HTTPS origin from Firestore document `website_runtime/photo_api`. The exact document is readable because its only fields are public `api_origin`, `updated_at` and `expires_at`; clients cannot list or write it. All other Firestore paths deny direct client access. An expired/invalid discovery record fails closed. Authenticated API calls put Firebase ID tokens in the Authorization header; custom sign-in tokens are not API tokens.

| Method/path | Authorization and behavior |
|---|---|
| `GET /health` | Liveness only; does not certify database, archive or AI readiness |
| `GET /api/firebase/auth/me` | Verified Firebase ID token |
| `GET /api/firebase/auth/admin` | Explicit Firebase-to-local admin binding; email/claims alone never grant it |
| `GET /api/studio/access` | Verified email + active protected studio/homepage role; returns allowed admin capabilities |
| `GET /api/studio/packages` | Published package data only |
| `GET`, `PUT /api/studio/admin/packages` | Studio administrator |
| `POST /api/studio/admin/clients/search` | Studio administrator; search/pagination |
| `GET`, `PUT /api/studio/admin/clients/{record_id}` | Studio administrator; existing booking/payment IDs preserved |
| `GET /api/studio/admin/billing` | Studio administrator |
| `POST /api/studio/admin/clients/{record_id}/invoice` | Studio administrator; issue/update existing booking invoice |
| `POST /api/studio/admin/clients/{record_id}/payments` | Studio administrator; no automatic retries |
| `POST /api/studio/admin/clients/{record_id}/payment-link` | Studio administrator; private invoice capability |
| `POST /api/studio/admin/clients/{record_id}/payment-link/revoke` | Studio administrator |
| `POST /api/studio/invoice-payment` | Private invoice capability in JSON body; never URL query or discovery record |
| `GET /api/firebase/homepage/admin` | Protected homepage admin role; draft, revision and publishing status |
| `POST /api/firebase/homepage/photos/{slot_id}` | Same role, checked before multipart parsing; revision, title, alt, position, Instagram URL, optional photo; JPG/PNG/WebP up to 20 MiB |
| `GET /api/firebase/homepage/previews/{slot_id}` | Same role; private WebP rendition; no-store |
| `POST /api/firebase/homepage/publish` | Same role; JSON revision; 202 leased publishing job; only explicit public files/renditions can be published |
| `GET /api/firebase/events/{event_id}` | Firebase identity plus event membership |
| `GET /api/firebase/events/{event_id}/photos` | Same; pagination/category checks |
| `GET /api/firebase/events/{event_id}/photos/{photo_id}/preview` | Membership, event validity and photo association |
| `GET /api/firebase/events/{event_id}/photos/{photo_id}/download` | Same plus download permission |
| `PUT /api/firebase/events/{event_id}/photos/{photo_id}/favourite` | Authenticated authorized client; favourite selection |
| `POST /api/firebase/events/{event_id}/download-zip` | Authorized client; bounded selection and download permission |
| `GET /api/firebase/admin/events` | Explicit administrator binding; returns only owned events |
| `GET /api/firebase/admin/events/{event_id}/members` | Event owner; returns active member IDs, expiry and permissions |
| `PUT`, `DELETE /api/firebase/admin/events/{event_id}/members/{uid}` | Explicit administrator binding; changes event membership |
| `GET`, `POST /api/firebase/albums/admin/events` | Album manager role plus explicit Firebase-admin binding; lists or creates only events owned by that admin |
| `GET /api/firebase/albums/admin/customers?query={email_or_uid}` | Album manager role; exact lookup of an existing active Firebase account with verified email |
| `POST /api/firebase/albums/save` | Album manager role; validates the selected customer and owner-scoped event before saving metadata |
| `PUT /api/firebase/albums/{album_id}/pages/{page_id}` | Album manager role; replaces one draft image while preserving its page position |

Album assignment metadata remains in the existing private album catalogue; media remains in the existing private local storage directory and is delivered through scoped server sessions. These endpoints do not use Supabase Storage or Supabase RLS.

Studio admin → **Event access** uses these routes to grant, inspect and revoke existing Firebase customer accounts. New grants default to seven days from the time the form is opened. The current local `Event` record has no event date or time zone, so this is not event-date-based enforcement; admins can still set a later expiry for an approved extension. Do not treat this default as a substitute for the event-date policy in the proposed cloud API.

Connection recovery retries a failed **GET** only when discovery supplies a different valid origin. It never automatically replays uploads, publication, payments or other writes after a lost response. Admins stay signed in on transport failure and can select **Connect again**; authorization denial still signs them out.

## Current Supabase relay

Base: `https://dtfxnuxluuwvjdcyxmnc.supabase.co/functions/v1/relay`. RLS-protected tables and private bucket are accessed by the Edge Function's injected server key, never a browser service-role key.

| Routes | Existing authorization contract |
|---|---|
| `GET /guest/showcase`, `GET /guest/showcase/{event_uuid}/{photo_id}` | Active event/current showcase or existing `X-Event-Token` capability |
| `POST /guest/submit` | Multipart selfie, existing event token/ID rules and consent flow; returns job ID and private job token |
| `GET /guest/jobs/{job_id}` | `X-Job-Token`; job + active event + expiry checks; progressive status/results |
| `GET /guest/jobs/{job_id}/photos/{result_id}` | Same job capability; private result transfer |
| `POST /guest/gallery/login` | Existing gallery capability and password; hashed, expiring gallery session |
| `GET /guest/gallery/photos` | `X-Gallery-Session`; current gallery/event/expiry; cursor + folder pagination |
| `POST /guest/gallery/jobs` | Same session; validated photo ID and thumbnail/original variant |
| `GET /guest/gallery/jobs/{id}`, `GET .../{id}/file` | Same session and job access; private delivery |
| `/worker/showcase`, `/worker/showcase/{photo_id}` | Existing event worker bearer secret |
| `/worker/gallery/manifest`, `/create`, `/cleanup`, `/{id}/revoke` | Existing event worker secret; preserve event UUID/photo IDs and link credentials |
| `POST /worker/gallery/claim`, `POST /worker/gallery/jobs/{id}/complete` or `/fail` | Worker secret plus gallery lease header for leased delivery |
| `POST /worker/claim` | Existing event worker secret; search-job lease |
| `/worker/jobs/{id}/selfie`, `/matches`, `/results`, `/complete`, `/fail`, `/heartbeat`, `/release` | Worker secret plus `X-Job-Lease`; job/event/lease/expiry checks |
| `POST /maintenance/cleanup` | Separate hashed maintenance authorization; expired temporary objects only |

Do not rename capability headers, make tokens URL query parameters, repurpose numeric local photo IDs as cloud event UUIDs, or discard folder/face-count fields. 401 is authentication, 403 is access denial, 409 is a conflict/lease state, 429 is rate limiting, and 402 now produces a clear service-unavailable message without retrying a selfie upload.

## Proposed cloud API, not yet deployed

| Endpoint group | Required server checks |
|---|---|
| `/platform/auth/*`, `/platform/me` | Supabase Auth verification and explicit protected role/identity bindings |
| `/platform/admin/events` and `/{event_uuid}` | Super Admin creation, assigned-photographer edits, expected metadata revision; preserve existing UUIDs |
| `.../{event_uuid}/sharing`, `/extensions`, `/members`, `/links` | Current role/assignment; canonical active/expiry fields; audit record; QR for existing event |
| `.../{event_uuid}/uploads` and `/uploads/{receipt}` | Actual upload deadline, role/assignment, byte quota reservation, content digest, bounded streaming, resumable idempotent receipt |
| `.../{event_uuid}/photos/{photo_id}/publish` | Assigned admin only; AI/renditions ready; manual publication |
| `/platform/events/{event_uuid}/photos`, `/search` | Authorized guest capability or client identity; sharing and view expiry; published photos only |
| `/platform/photos/{photo_id}/preview`, `/download`, `/favourite` | Revalidate event and photo on every request; no public object path |
| `/platform/events/{event_uuid}/zip` and `/zip/{job}` | Persistent bounded ZIP job; validate each selected photo and permission again on transfer |
| `/platform/admin/content`, `/enquiries`, `/testimonials`, `/health` | Protected roles; approved publication, private enquiry data, real readiness/usage/worker metrics |
| `/platform/worker/*` | Narrow event worker authorization, leased jobs, bounded retries, heartbeat and private objects; no browser biometric access |

API implementation, request schemas, real Storage integration and integration tests must be added before enabling any proposed route. The draft SQL RPC actor parameters must be set by a verified server session, never accepted as trusted browser input.
