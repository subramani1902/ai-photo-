# Expired-selfie and preview cleanup status

3 December 2026. Project: `dtfxnuxluuwvjdcyxmnc`; bucket expected from the existing code: `photo-finder-private`.

The owner authorized removing **only expired selfies and cached previews**, preserving every original photo, event and customer record, with no paid services.

## Access checks

- Project status: `INACTIVE` (paused).
- Owner-authenticated read-only database inventory: HTTP 400, database inaccessible.
- Official direct Storage endpoint with the existing server key: HTTP 540, “Project paused. Please unpause the project before proceeding.”
- Free restore request: HTTP 402, organization service restrictions must first be lifted.
- No new key, permissions, subscription, project or billing change was created.

**Objects deleted: 0. Bytes reclaimed: 0.** No event, customer, job, session, manifest or photo records were deleted or modified. The unavailable inventory means no object has yet been proven eligible for deletion.

## Scope for cleanup when access returns

Use an object-level deletion manifest verified against current database metadata. Eligible selfies require a corresponding search job whose expiry is past the existing 30-minute transfer grace and no live processing lease. Eligible cached thumbnails require `variant='thumbnail'`, expired delivery metadata, no live lease and no current showcase/active request reference. Recheck those conditions immediately before each bounded Storage API deletion.

Exclude every `variant='original'` object and all search-result objects that may contain original image bytes. The current worker uploads original bytes for ordinary-size search matches, so a `results/` prefix alone does **not** prove something is a preview. Do not remove active thumbnails, source files, gallery manifests, events, customer records, tokens, sessions or biometric files. Do not delete `storage.objects` rows directly: that does not remove the underlying file.

The existing general `/maintenance/cleanup` and worker gallery cleanup routines also delete records/original delivery objects, so they were intentionally not used for this narrower request. No broad bucket-empty operation is authorized.

## Provider assistance needed

The free recovery path is to ask Supabase for temporary resume/Storage inventory-and-delete access without changing the plan. No support message has been sent automatically. Suggested request:

> Project dtfxnuxluuwvjdcyxmnc is paused under Storage Size Exceeded. Its database inventory returns 400, direct Storage returns 540 Project paused, and resume returns 402 due to organization restrictions. Please provide a free temporary unlock/resume for safe object-level cleanup of expired selfies and cached thumbnail previews. Keep originals, events, customer records and the Free plan intact. We do not authorize a bucket wipe or paid upgrade.

Once access returns, inventory and delete only confirmed eligible objects, compare byte totals, resume the same project, then verify private gallery login/photo bytes and a consented selfie-search request. Do not claim restoration from a static website health check.

Supabase measures storage quota over time; cleanup may not immediately erase the current period's usage. [Official storage-usage guidance](https://supabase.com/docs/guides/platform/manage-your-usage/storage-size).
