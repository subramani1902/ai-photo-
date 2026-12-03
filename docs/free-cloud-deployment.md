# Free-only deployment and recovery

Updated 3 December 2026. No domain purchase, Blaze upgrade or paid infrastructure has been provisioned. Keep the current service during preparation; cloud migration is not enabled.

## Restore the existing free Supabase service

The owner confirmed **Storage Size Exceeded** and all services restricted. The existing project is paused. The Management API returned 402 when asked to restore it, stating that organization restrictions must first be lifted. Do not keep retrying workers or advise customers to resubmit selfies; those actions cannot fix a quota restriction.

1. In the **existing** project/organization dashboard, inspect the usage and restriction notice. Ask Supabase support for the permitted free-plan cleanup/recovery path if the paused project cannot expose its storage inventory. Do not create a substitute database or upgrade automatically.
2. When inventory access is available, privately export bucket/object metadata plus associated job records and expiry timestamps. Confirm all original files remain on the HDD and identify active gallery/showcase references.
3. Produce a dry-run deletion manifest containing only expired temporary selfies/results and expired gallery delivery objects after the existing 30-minute transfer grace. Exclude active jobs/leases, current showcases, all gallery manifest rows, customers, event records, credentials, embeddings and the original archive. Avoid deleting solely by a filename/prefix or an assumed age.
4. Use the existing authenticated cleanup endpoint for those expired objects once available, in bounded batches; retain the deletion manifest and compare reclaimed bytes. Do not delete unknown media or change bucket privacy. **No cleanup has been executed in this task** because the live inventory is blocked.
5. Confirm storage is under the allowance and the organization restriction has cleared; resume the same project. Recheck API health, database/RLS, gallery login, actual image transfer and a selfie search. A calendar reset alone is not proof that stored bytes have been removed.

## Current Windows fallback

`start-studio.ps1 -InstallTask` installs the limited current-user task **SM Photography Studio Gateway**. It starts at Windows sign-in, runs hidden, restarts failures and permits battery operation. `start-studio.ps1` starts the same supervisor manually; duplicate starts exit without taking over other services.

The supervisor uses loopback **8010**, verifies the installed official `cloudflared` checksum, starts/reuses the private gateway and runs its own temporary HTTPS tunnel. It health-checks the public connection and refreshes `website_runtime/photo_api` with a three-minute expiry. It restarts only its own failed tunnel, not the camera importer, other tunnels or AI jobs. Logs are under ignored `.phase2-deps/studio-*`.

Never expose the legacy port 8000, SQLite, HDD directories, embeddings or model files through a static mount. API CORS stays restricted to configured frontend origins. A temporary tunnel URL changes when restarted; the shared frontend discovery module handles this. Public discovery contains no credentials or customer data. Every protected API still verifies its own authorization.

The laptop, network and HDD must remain available for these legacy photo workflows. This is an explicit temporary fallback, **not** evidence of laptop-off cloud operation. A Windows sign-in task is not a pre-login system service.

## Cloud deployment gates

The archive's measured 75.6 GB is larger than Supabase's free file allowance. A possible free CPU/private-storage host must be set up and verified by the owner before deployment. Oracle's currently documented Always Free A1 allocation is 2 OCPUs/12 GB RAM and 200 GB combined boot/block storage, with capacity constraints and possible idle-instance reclamation. This is a candidate, not provisioned capacity or an uptime guarantee. Its free object-storage allowance is smaller than this archive; private block-backed storage would need a secure service and tested backups.

Do not use a paid trial as the permanent free architecture. Do not deploy the existing GPU requirements unchanged to an Arm CPU host. Verify compatible pinned ONNX Runtime CPU/InsightFace/FAISS wheels, model availability, memory, transfer times and restart behavior on the selected architecture. Keep the existing engine source unchanged and compare search results before switching.

Deployment must include: persistent private media, a cloud API enforcing Supabase session/role/event policy, a separately restartable AI worker with persistent database leases, an authenticated asset gateway, bounded retry/cleanup scheduling, protected secrets, storage/egress guards and a tested backup/restore. No such host address or credentials are available yet. `deploy/cloud.env.example` records the required values without inventing them.

For frontend releases, stage only `homepage_publisher.PUBLIC_FILES`, approved public portfolio renditions and sample assets. Build a production deployment without domain assignment, verify files and protected API behavior, then promote. Keep the previous verified deployment for rollback. Never upload repository-root `.env`, keys, private inventories, SQLite, event photos or embeddings.

## Free and paid comparison

| Service | Free-only boundary | Paid option, informational only |
|---|---|---|
| Supabase | 500 MB database, 1 GB file storage, 5 GB uncached + 5 GB cached egress; projects may pause after inactivity. Current organization is restricted. | Pro starts at USD 25/month with larger included allowances; not authorized/provisioned. |
| Supabase Edge Functions | Lightweight API/auth/queue orchestration; 256 MB RAM and 2 seconds CPU per worker cannot host the current Python face engine. | A paid function plan still does not turn this into an arbitrary long-running Python/GPU worker. |
| Existing Vercel site | Keep current deployment while repairing. Confirm the actual account plan and eligibility; Hobby is for non-commercial personal use. | A business-eligible paid plan needs separate owner choice; no upgrade performed. |
| Cloudflare Pages | Candidate free static frontend if a hosting change is later chosen; 500 builds/month, 20,000 files and 25 MiB per asset. Not an original-photo archive. | No paid plan requested. |
| Oracle Always Free | Candidate CPU/private block-volume host; account, capacity and tested stack required. No deployment made. | Do not select non-free shapes/volumes or upgrade the tenancy automatically. |
| Hugging Face Spaces | Not selected as a free compute solution: current docs require a paid plan to create Docker/Gradio compute Spaces even with CPU Basic hardware. | No subscription requested. |
| Firebase | Existing Auth/Firestore continue during transition. Firebase Storage/Blaze remain pending. | No billing linkage or Blaze upgrade requested. |

The InsightFace library code and pretrained model licensing are different. The current engine uses `buffalo_l`; the official pretrained-model terms restrict commercial use without appropriate rights. Verify the owner's existing rights or licensing path before commercial cloud deployment. No model was replaced and no licence cost has been invented.

Primary sources checked on 3 December 2026:

- [Supabase pricing](https://supabase.com/pricing)
- [Supabase Edge Function limits](https://supabase.com/docs/guides/functions/limits)
- [Oracle Always Free allocations and reclamation](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
- [Vercel Hobby plan](https://vercel.com/docs/plans/hobby)
- [Cloudflare Pages limits](https://developers.cloudflare.com/pages/platform/limits/)
- [Hugging Face Spaces resources](https://huggingface.co/docs/hub/spaces-overview)
- [InsightFace library/model terms](https://github.com/deepinsight/insightface/tree/master/python-package)
