# Native wedding flipbooks

This feature adds `/albums.html`, `/album/<32-character-album-id>` and **Studio admin → Album Management** to the existing site. It keeps the existing homepage, AI search, InsightFace, FAISS, event/QR routes, photo archive and camera importer.

## Software and hosting

- StPageFlip `page-flip@2.0.7`, MIT license, supplies page curl, hard covers, drag/click/swipe and moving shadows. [Project](https://github.com/Nodlik/StPageFlip).
- PDF.js `pdfjs-dist@6.5.438`, Apache 2.0, renders uploaded PDFs in the administrator's browser. [PDF.js](https://mozilla.github.io/pdf.js/).
- Both libraries, worker, fonts and decoders are served from this website's `vendor/` directory. No flipbook subscriptions, remote flipbook embeds, new API keys or paid services are used.
- Hosting, storage and bandwidth are separate from the free software. The existing Vercel site serves the viewer. Firebase Authentication verifies administrators. Firestore contains only the optional approved public showcase and existing role/connection records.
- **Current private files and metadata stay on the Windows computer**, behind the existing authenticated photo API and HTTPS Tunnel. The PC, HDD and tunnel must stay online for viewing and uploads. This is not a completed migration to cloud media storage. Supabase Storage remains restricted, and Firebase Storage/Blaze has not been enabled. No album media was moved to the restricted bucket.
- Supabase Free currently includes 1 GB of Storage; it cannot hold the existing 75.6 GB archive. Storage restrictions can remain after deletion because quota is averaged over the billing period. [Official usage guidance](https://supabase.com/docs/guides/platform/manage-your-usage/storage-size).
- Firestore and Vercel free-tier quotas still apply. The public catalogue uses one exact-document read; image requests go through the private API rather than Firestore. [Firestore quotas](https://firebase.google.com/docs/firestore/quotas).
- The existing Quick Tunnel is a free testing setup with no uptime guarantee and up to 200 in-flight requests. The viewer loads only nearby pages and limits administrator thumbnail requests. [Cloudflare limits](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).

## Administrator workflow

1. Sign in at `/admin/index.html#albums`. Album management requires a dedicated enabled `website_album_admins/{sha256(firebase_uid)}` role with `permission='manage_albums'`, matching verified email and Firebase UID. Event listing/creation additionally requires the existing Firebase-to-local administrator binding. Homepage-photo permission alone does not grant access.
2. Choose **Add album**, select one of your existing events or create one, then enter the album title and customer names. New albums are private, unpublished, with PDF downloading disabled. Find an existing customer by exact Firebase email or account ID; the server verifies that account is active and email-verified. The selected event ID and customer Firebase UID are stored with album metadata, and the server confirms the event belongs to the signed-in studio administrator. Assigned albums must remain private and cannot have an automatic expiry.
3. Choose the upload format. **Completed spreads** divides each SmartAlbums export at its exact centre into two physical leaves; both halves are retained. **Individual pages** keeps each image as one leaf. No content is discarded or stretched. All display images use `object-fit: contain`.
4. Select Automatic, Single page or Double-page spread viewing. Automatic shows desktop spreads and a single physical leaf on mobile. Zoom permits inspection of wide album photographs.
5. Save settings, then upload JPEG/PNG/WebP pages, a cover, or a PDF. Image files are limited to 40 MB/80 megapixels. A PDF is limited to 80 MB and is converted sequentially using a local PDF.js worker, with at most a 5,000-pixel/16-megapixel canvas per source page. Larger exports can be supplied as JPEG spreads. Up to 500 physical pages and 200 albums are supported.
6. Preview page thumbnails, replace or remove individual pages, replace the cover, and drag thumbnails or use Up/Down. **Save page order** before publishing. These edits change only the draft; the published album remains unchanged until republished.
7. Preview the actual native flipbook. Set an optional 8–128 character album password and, for unassigned share links or showcase albums, an optional expiry date. Assigned customer albums stay available until unpublished or moved to recoverable trash. The password is stored only as an Argon2 hash; it is never returned to the browser.
8. Publish. Private publication permits customer access through its unique link; it does not put the album in the public collection. To showcase an album publicly, clear Private, save, and explicitly confirm permission before publishing.
9. Generate a private sharing link. The random secret is in the URL fragment (`#key=...`), not API query strings. The server stores only its SHA-256 digest. Regenerating the link revokes the previous link and existing sessions. Share passwords separately. Do not place passwords or Firebase tokens in URLs.
10. PDF downloading requires an uploaded source PDF and the explicit download setting. The browser requests a file-scoped 60-second download ticket. The server rechecks publication, expiry, access version and download permission before returning the PDF.

## Customer album assignment and review

Verified customers see their published assigned albums under **Client account → My wedding albums**. Opening an assigned album creates a six-hour, album-scoped session derived from the verified Firebase account; it is placed only in the URL fragment and is not sent in HTTP referrers. Reopen an album from Client account after the session expires. The account ID and internal event ID are private admin metadata and are not included in the public showcase or customer album manifest.

Customers can leave a comment or correction request on a specific physical page and approve the current published version. Studio admins see new requests in **Studio admin → Albums → Customer review**, can mark them handled, and see pending counts in the album directory. A new publication creates a new approval version while preserving old comments for admin review. Notifications are in the admin UI; no email notification service is configured.

Saving edits does not change the published snapshot. Publish again to release them. Unpublishing, link rotation and deleting revoke active customer access. Delete moves an album to recoverable trash; restoring returns it to an unpublished private draft, with old links invalidated and downloading disabled. This feature does not permanently purge private files or delete existing photos/customer/event records.

## Storage, performance and backup

The default directory is `storage/private-albums`, outside `online/`. It contains isolated `catalogue.sqlite3` metadata, source uploads, source PDFs, and WebP thumb/preview/detail renditions. None is part of the Vercel public-file allowlist. There is no customer endpoint for raw JPEG originals.

`ALBUM_STORAGE_ROOT` can select another private HDD directory; leave it blank for the default. `ALBUM_STORAGE_LIMIT_BYTES` defaults to 5 GiB for new album storage, with an additional 512 MiB disk-space reserve. These limits do not change the existing original-photo archive. Move the complete directory and its database together when changing roots; do not change the setting before copying and validating the backup. Keep the HDD encrypted and use restricted Windows account permissions.

WebP thumbnails are capped at 320 pixels, normal previews at 1,600, and zoom detail at 5,000. EXIF/GPS/creator metadata is omitted from renditions. Only a small page neighbourhood loads previews, detail loads on zoom, object URLs are bounded/released, and thumbnails load lazily. Served private renditions use short browser-private caching. The viewer supports fullscreen, keyboard navigation and zoom/pan. Download restrictions govern the original PDF; displayed pixels can still be captured by a viewer.

Back up the private directory plus `.env`/existing signing-key configuration securely and separately from the public site. Album sessions use a domain-separated HMAC key derived from the existing JWT secret; rotating that secret invalidates sessions without exposing legacy JWTs as album access.

## Deployment and rollback

1. With Node 22.13+ and the existing Python environment, run `npm ci --ignore-scripts --omit=optional` from `online/`, then `npm run build:albums`. Vendored versions are pinned; review before upgrading. Commit the lockfile, vendor assets and license notices.
2. Run `node --test online/tests/*.test.mjs` and `venv\Scripts\python.exe -B -m unittest discover -s tests -q` from the repository root. Firebase rules must compile before deployment.
3. Deploy only `firestore:rules` to `smphotography-f8c83`. Only exact reads of `website_public/albums` and the existing safe connection record are allowed. All client writes, collection listing, roles and private business/gallery documents remain blocked. Server-side publication validates and projects public fields.
4. Grant the existing verified owner the dedicated album role server-side, checking their pre-existing studio/homepage roles and actual Firebase UID. Do not grant roles through public client code or email-only matching.
5. Restart only `uvicorn app.photo_gateway:app` on loopback 8010 through the existing `start-studio.ps1` recovery service. Leave the importer, matching engine and legacy service untouched. Confirm local and tunneled `/health`, authenticated album administration and unsigned denial.
6. Stage the public allowlist using `prepare_public_stage` in `app/services/homepage_publisher.py`; this includes the native viewer, admin module, lockfile, vendor manifest and listed vendor assets. Deploy to the existing Vercel project with `--prod --skip-domain`. Test staged routes and selected files before promoting that same deployment.
7. Test a private synthetic album, mobile/desktop page turns, PDF import and disabled/enabled downloads. Remove only the disposable QA data after validation. Never publish invented client albums or actual customer work to demonstrate the feature.

Rollback the Vercel alias to the verified preceding deployment, and restore the recorded previous Firestore rules if needed. Keep private album files/database for recovery; do not drop the album database or touch legacy photo/customer records. Disable an album role or unpublish an affected album if access must be revoked during rollback.

The Firestore changes are prototype rules with a narrow read-only scope. Review their assumptions before broad sharing. Cloud media migration remains blocked until a usable private cloud-storage quota and backend host are available; do not enable a paid plan or copy originals to a public bucket as a workaround.

## Verification record

Release details and live desktop/mobile checks are appended after deployment. Isolated tests cover authentication/role separation, draft/published snapshots, whole-spread preservation, private assets, password hashing, link rotation, expiry, page ordering, deleted-album recovery, scoped sessions and PDF tickets. Browser acceptance must also verify real PDF.js conversion and StPageFlip interactions; passing API tests alone does not prove that visual workflow.
