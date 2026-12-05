# Integration verification — 3 December 2026

The current site was retained and the local service remains the authorized fallback. The full cloud platform is **not deployed**. Supabase is paused/restricted for storage-size quota; no AI/gallery cloud end-to-end success is claimed.

## Automated checks

- Python: `python -B -m unittest discover -s tests -q` — **99 passed**, including existing authentication, private event access, gallery/relay worker, matching/index, studio/billing and new upload/inventory/recovery tests.
- JavaScript: `node --test online/tests/*.test.mjs` — **76 passed**. Existing progressive search, Candid/Group filters, folder sections, favourites/CSV, navigation, account separation and payment tests retained.
- New upload coverage: valid JPEG becomes a private WebP draft, longest dimension capped at 1800, metadata removed, published content unchanged; conflicted/invalid saves remove only the rendition created by that request; public-stage allowlist excludes private keys/environment files.
- New connection coverage: replacement origin discovery, short cache/expiry, rejection of untrusted origins, no credentials in URLs, public-metadata-only access for invoices/packages, admin reconnect after outages, 403 sign-out, GET-only recovery and no replay of payments/uploads.
- New inventory coverage: read-only SQLite, stable IDs, missing-source reporting, source traversal rejection, no password/vector/absolute-path export, private-only exclusive output.
- Draft SQL: parsed **35 statements and five function definitions**, including PL/pgSQL bodies, using workspace-only pinned `pglast==8.9`. This proves syntax parsing, **not** a successful migration or live authorization behavior. No staging Postgres server is available; the draft was not applied.

## Live checks

- Existing owner Firebase sign-in exchanged successfully without changing password or role claims.
- `/api/studio/access` returned 200 with the existing studio and homepage permissions.
- `/api/firebase/homepage/admin` returned 200 and all four current photo slots.
- Private homepage preview returned 200 with explicit frontend CORS.
- Unsigned studio/homepage admin requests returned 401.
- Firestore connection rules compiled and deployed. Only the exact safe connection record is client-readable; no client writes/listing or business/gallery reads were enabled.
- The scheduled recovery task ran. A controlled private-API restart recovered through a new tunnel; the camera importer and face-search worker were not restarted.
- Existing live billing, booking-client and invoice helper source was compared with the working tree before staging; unrelated integrations were preserved.
- Vercel staging and live/browser verification are recorded in the release section below.

No real customer draft was overwritten or test photograph published to demonstrate an upload. Valid upload/conversion/public-stage verification used isolated test storage. Actual owner upload and publication from a browser remains a final acceptance step.

## Master-prompt acceptance status

| Check | Status |
|---|---|
| Main website/portfolio/contact | Live site, all six hero/portfolio image elements, six services and unsent service enquiry verified in browser; desktop and 390px mobile layouts have no horizontal overflow |
| Admin login | Google sign-in using the existing owner account succeeded in the live browser; workspace, two existing clients and all four homepage photo slots loaded |
| New event creation, assigned photographers | Cloud schema draft prepared; cloud API/admin controls pending |
| Admin photo upload | Existing homepage upload path tested in isolation and preview verified live; cloud event upload not implemented |
| Event photos private until publication | Existing private access retained; new cloud publication flow pending |
| Published photos in integrated gallery | Existing contracts retained; current Supabase path blocked by service restriction |
| AI face search | Existing regression tests passed; live Supabase search blocked; cloud CPU deployment pending |
| Existing QR links | Route-token regression tests passed; live gallery/search needs restored service |
| Immediate sharing disable/expiry/extensions | Existing access guards retained; proposed canonical cloud lifecycle needs staging/runtime integration tests |
| Customer cannot upload / private downloads | Existing authorization regression tests passed; new cloud API/RLS end-to-end pending |
| Laptop-off operation | **Not achieved**; owner chose current photo service while preparing migration |
| All existing features | Regression suite passed; cannot certify live Supabase-dependent features while restricted |

## Release record

Previous production observed before promotion: `dpl_2vCJriSWYK6mec11zSN37VH9mmrh`, `https://ai-photo-k5fu-m6vn57vmj-smblog.vercel.app`. Deployment state is shared with ongoing repository work; verify the actual target again before rollback.

Final deployment: **`dpl_8oiMgpwUHNgcW1nTBYZ9gLZMA1Y2`**, `https://ai-photo-k5fu-l3vi3tpt9-smblog.vercel.app`, promoted to **`https://sm-photo-studio.vercel.app/`** after 14 staged public files matched the tested source byte-for-byte. Twelve changed live files subsequently matched the staged files. Requests for `.env`, `.secrets/event-3-gallery.json`, `event_photos.db` and `storage/private_embeddings` returned 404. The face-engine, FAISS index service and matching service source checksums still match the pre-migration inventory.

The live browser verified:

- Desktop homepage (1280px viewport), hero/portfolio images and the dedicated Event Photo Sharing link.
- Mobile homepage (390px viewport), six service cards and no horizontal overflow; temporary viewport override reset.
- Baby & family enquiry selection, validation and correctly addressed unsent WhatsApp draft. No enquiry message was sent.
- Google account chooser for the existing owner, successful admin workspace opening and existing client list.
- Homepage photo editor with all four slot thumbnails and the selected private preview loaded (five image elements); no browser console errors. No test photo was saved or published.
- Public runtime metadata GET returned 200 while unsigned business/content document reads remained 403; private API admin routes remain 401 without a token.

Screenshots are private local verification artifacts under `.phase2-deps/`: `platform-home-desktop.jpg`, `platform-home-mobile.jpg`, `platform-homepage-editor.jpg`.

Do not interpret this successful website/admin repair as a successful cloud migration or AI search. The Supabase quota restriction and unprovisioned cloud host remain the explicit blockers.

The final read-only probe of the existing Supabase guest showcase could not connect while the project remained paused. The restore attempt separately returned 402 for the organization restriction. No temporary-object cleanup or Supabase schema change was performed.

## Instagram homepage update — verified 4 December 2026

The owner supplied the corrected public profile, `https://www.instagram.com/sm_photography_co/`. Four visible public profile previews replaced the four sample photographs, including the hero and inset photo. Profile and individual-post links now point to this account. These are optimized copies of public Instagram previews; higher-resolution replacements can be uploaded in the existing homepage editor.

| Homepage photo | Public source |
|---|---|
| Traditions, beautifully remembered | https://www.instagram.com/p/De1KYdWD7Kj/ |
| A quiet moment | https://www.instagram.com/reel/DbdDOvaP2Ky/ |
| Tradition in every frame | https://www.instagram.com/p/DbsqqWajxuY/ |
| Family milestones | https://www.instagram.com/p/DctsOi3PlCY/ |

The four actual owner-authorized multipart uploads returned 200 through the existing private API. Published revision is **6**, with zero sample photos. The existing role documents were used; no role, password, customer, event or gallery permission was changed.

Publication exposed a Windows newline conversion defect: the staged files differed from the bytes checked over HTTP. Staged HTML/JSON now explicitly use LF, with byte-level regression coverage. Approved photos are also retained under `online/assets/home/published/` so later ordinary deployments and fresh checkouts retain the published content and editor previews.

Production is `dpl_GbQnmmzHPduS6MLKUjKoR6KRPiPU`, `https://ai-photo-k5fu-3fo7cttsh-smblog.vercel.app`, serving `https://sm-photo-studio.vercel.app/`. The preceding production was `dpl_8oiMgpwUHNgcW1nTBYZ9gLZMA1Y2`; recheck shared deployment state before any rollback. The live public manifest matched the approved configuration; all four public image responses matched their source bytes (184,708 bytes total). The live desktop browser loaded all six hero/portfolio image elements with nonzero natural widths and the corrected Instagram links.

Final automated verification: **99 Python tests and 77 JavaScript tests passed**. The Python suite was rerun after the newline fix and final publication. A further Instagram-specific mobile/editor browser check could not be completed because the browser became unavailable; the earlier responsive-layout checks above predate this photo replacement.

The final connection check also found an unavailable temporary tunnel. Relaunching the existing recovery service restored it. Local and tunneled health returned 200, the runtime connection record was fresh, owner homepage administration returned 200, and unsigned administration returned 401. All four authenticated previews returned 200, matched the published bytes, used `private, no-store`, and allowed only the configured frontend origin in the tested CORS responses. No additional photo or test content was saved during that final verification.

This homepage publication does not restore the paused Supabase photo relay. Its narrowly authorized cleanup remains blocked with **zero objects deleted**, as recorded in `supabase-cleanup-status-2026-12-03.md`. No paid services were enabled.
