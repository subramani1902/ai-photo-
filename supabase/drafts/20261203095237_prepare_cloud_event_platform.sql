-- DRAFT ONLY: move into migrations only after staging verification.
-- Additive: existing event IDs, tokens, active flags and photo IDs are preserved.
-- No automatic Auth grants, bucket creation, file transfer or paid resources.
begin;

create schema if not exists cloud_private;
revoke all on schema cloud_private from public, anon, authenticated;
grant usage on schema cloud_private to service_role;

alter table public.photo_finder_events
  add column if not exists legacy_local_id bigint unique,
  add column if not exists event_date date,
  add column if not exists event_timezone text not null default 'Asia/Kolkata',
  add column if not exists lifecycle_enabled boolean not null default false,
  add column if not exists access_expires_at timestamptz,
  add column if not exists upload_expires_at timestamptz,
  add column if not exists allow_upload boolean not null default true,
  add column if not exists allow_publish boolean not null default true,
  add column if not exists allow_download boolean not null default true,
  add column if not exists delivery_backend text not null default 'local'
    check (delivery_backend in ('local','cloud')),
  add column if not exists metadata_revision bigint not null default 1;

-- Existing rows have no known event dates. Do not invent dates or expire them.
-- New cloud API creations must enable lifecycle and supply the actual date.
alter table public.photo_finder_events
  add constraint photo_finder_lifecycle_dates check (
    not lifecycle_enabled or
    (event_date is not null and access_expires_at is not null and upload_expires_at is not null)
  );

create table public.photography_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('super_admin','photographer','customer')),
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);
create table public.photo_finder_event_staff (
  event_id uuid not null references public.photo_finder_events(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (event_id,user_id)
);
create table public.photography_admin_activity (
  id bigint generated always as identity primary key,
  actor_id uuid not null references auth.users(id),
  event_id uuid references public.photo_finder_events(id),
  action text not null check (length(action) between 1 and 80),
  occurred_at timestamptz not null default now()
);
alter table public.photography_roles enable row level security;
alter table public.photo_finder_event_staff enable row level security;
alter table public.photography_admin_activity enable row level security;
revoke all on public.photography_roles,public.photo_finder_event_staff,public.photography_admin_activity
  from public,anon,authenticated;
grant select,insert,update,delete on public.photography_roles,public.photo_finder_event_staff,public.photography_admin_activity
  to service_role;
grant usage,select on sequence public.photography_admin_activity_id_seq to service_role;

create function cloud_private.can_manage(p_actor uuid,p_event uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.photography_roles r
    where r.user_id=p_actor and r.enabled
      and (r.role='super_admin' or (r.role='photographer' and exists (
        select 1 from public.photo_finder_event_staff s
        where s.event_id=p_event and s.user_id=p_actor
      )))
  );
$$;

-- The trusted API calls this only after Supabase Auth getUser() verification.
-- Never fill p_actor from user_metadata, an email match, or an unverified JWT.
create function public.photography_configure_event(
  p_actor uuid,p_event uuid,p_name text,p_date date,p_timezone text,p_revision bigint
) returns public.photo_finder_events
language plpgsql security invoker set search_path = '' as $$
declare
  v_event public.photo_finder_events;
  v_expiry timestamptz;
  v_reset_windows boolean;
begin
  if not cloud_private.can_manage(p_actor,p_event) then
    raise exception 'Event management denied' using errcode='42501';
  end if;
  if p_event is null or p_name is null or length(btrim(p_name)) not between 1 and 120 or p_date is null
     or p_timezone is null or not exists(select 1 from pg_catalog.pg_timezone_names where name=p_timezone) then
    raise exception 'A name, event date and valid time zone are required' using errcode='22023';
  end if;
  v_expiry := (p_date::timestamp + interval '7 days') at time zone p_timezone;
  select * into v_event from public.photo_finder_events where id=p_event for update;
  if not found then
    -- Assigned photographers cannot create new events or self-assign events.
    if p_revision <> 0 or not exists(select 1 from public.photography_roles
      where user_id=p_actor and enabled and role='super_admin') then
      raise exception 'Event creation denied' using errcode='42501';
    end if;
    insert into public.photo_finder_events(id,name,active,event_date,event_timezone,lifecycle_enabled,
      access_expires_at,upload_expires_at)
      values(p_event,btrim(p_name),false,p_date,p_timezone,true,v_expiry,v_expiry)
      returning * into v_event;
  else
    if v_event.metadata_revision <> p_revision then
      raise exception 'Event changed; reload before saving' using errcode='40001';
    end if;
    -- A name-only edit retains sharing and any access extension.
    v_reset_windows := not v_event.lifecycle_enabled or v_event.event_date is distinct from p_date
      or v_event.event_timezone is distinct from p_timezone;
    -- Changing a date deliberately recalculates both windows and turns sharing off.
    update public.photo_finder_events set name=btrim(p_name),event_date=p_date,event_timezone=p_timezone,
      lifecycle_enabled=true,active=case when v_reset_windows then false else active end,
      access_expires_at=case when v_reset_windows then v_expiry else access_expires_at end,
      upload_expires_at=case when v_reset_windows then v_expiry else upload_expires_at end,
      metadata_revision=metadata_revision+1 where id=p_event returning * into v_event;
  end if;
  insert into public.photography_admin_activity(actor_id,event_id,action)
    values(p_actor,p_event,'event_configured');
  return v_event;
end;
$$;

create function public.photography_set_sharing(p_actor uuid,p_event uuid,p_enabled boolean,p_revision bigint)
returns public.photo_finder_events
language plpgsql security invoker set search_path = '' as $$
declare v_event public.photo_finder_events;
begin
  if not cloud_private.can_manage(p_actor,p_event) then
    raise exception 'Event management denied' using errcode='42501';
  end if;
  select * into v_event from public.photo_finder_events where id=p_event for update;
  if not found or v_event.metadata_revision <> p_revision then
    raise exception 'Event changed; reload before saving' using errcode='40001';
  end if;
  if p_enabled is null or (p_enabled and (not v_event.lifecycle_enabled or v_event.access_expires_at <= now())) then
    raise exception 'Set or extend the event access period before enabling sharing' using errcode='22023';
  end if;
  update public.photo_finder_events set active=p_enabled,metadata_revision=metadata_revision+1
    where id=p_event returning * into v_event;
  insert into public.photography_admin_activity(actor_id,event_id,action)
    values(p_actor,p_event,case when p_enabled then 'sharing_enabled' else 'sharing_disabled' end);
  return v_event;
end;
$$;

create function public.photography_extend_event(
  p_actor uuid,p_event uuid,p_view_until timestamptz,p_upload_until timestamptz,p_revision bigint
) returns public.photo_finder_events
language plpgsql security invoker set search_path = '' as $$
declare v_event public.photo_finder_events;
begin
  if not cloud_private.can_manage(p_actor,p_event) then
    raise exception 'Event management denied' using errcode='42501';
  end if;
  select * into v_event from public.photo_finder_events where id=p_event for update;
  if not found or v_event.metadata_revision <> p_revision then
    raise exception 'Event changed; reload before saving' using errcode='40001';
  end if;
  if not v_event.lifecycle_enabled or p_view_until is null or p_upload_until is null
     or p_view_until < v_event.access_expires_at or p_upload_until < v_event.upload_expires_at
     or p_view_until <= now() then
    raise exception 'Extensions must retain or increase the existing access windows' using errcode='22023';
  end if;
  update public.photo_finder_events set access_expires_at=p_view_until,upload_expires_at=p_upload_until,
    metadata_revision=metadata_revision+1 where id=p_event returning * into v_event;
  insert into public.photography_admin_activity(actor_id,event_id,action)
    values(p_actor,p_event,'access_extended');
  return v_event;
end;
$$;

alter table public.photo_finder_gallery_photos
  add column if not exists cloud_state text not null default 'local'
    check(cloud_state in ('local','uploading','pending','ready','failed')),
  add column if not exists content_sha256 text check(content_sha256 ~ '^[0-9a-f]{64}$'),
  add column if not exists byte_size bigint check(byte_size >= 0),
  add column if not exists cloud_original_path text,
  add column if not exists cloud_preview_path text,
  add column if not exists published_at timestamptz;

-- Preserve already-existing duplicate photo IDs; new upload reservations must
-- deduplicate by this digest without dropping or renumbering historic photos.
create index photo_finder_cloud_content_idx on public.photo_finder_gallery_photos(event_id,content_sha256)
  where content_sha256 is not null;

create table public.photo_finder_processing_jobs (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null,
  photo_id bigint not null,
  kind text not null check(kind in ('index_photo','preview')),
  status text not null default 'pending' check(status in ('pending','processing','completed','failed')),
  attempt integer not null default 0 check(attempt >= 0),
  max_attempts integer not null default 4 check(max_attempts between 1 and 8),
  available_at timestamptz not null default now(),
  lease_id uuid,
  lease_expires_at timestamptz,
  worker_id uuid,
  error_code text check(length(error_code)<=80),
  created_at timestamptz not null default now(),
  foreign key(event_id,photo_id) references public.photo_finder_gallery_photos(event_id,photo_id) on delete cascade,
  unique(event_id,photo_id,kind)
);
create index photo_finder_processing_claim_idx on public.photo_finder_processing_jobs(event_id,status,available_at);
alter table public.photo_finder_processing_jobs enable row level security;
revoke all on public.photo_finder_processing_jobs from public,anon,authenticated;
grant select,insert,update,delete on public.photo_finder_processing_jobs to service_role;

create function public.photography_claim_processing_job(p_event uuid,p_worker uuid)
returns setof public.photo_finder_processing_jobs
language plpgsql security invoker set search_path = '' as $$
begin
  -- Called by the server after checking this event's existing worker-token hash.
  if p_worker is null then raise exception 'Worker identity required' using errcode='22023'; end if;
  update public.photo_finder_processing_jobs set
    status=case when attempt>=max_attempts then 'failed' else 'pending' end,
    available_at=now()+interval '30 seconds',lease_id=null,lease_expires_at=null,worker_id=null,
    error_code='lease_expired'
    where event_id=p_event and status='processing' and lease_expires_at<=now();
  return query update public.photo_finder_processing_jobs j set
    status='processing',attempt=j.attempt+1,lease_id=gen_random_uuid(),
    lease_expires_at=now()+interval '5 minutes',worker_id=p_worker,error_code=null
    where j.id=(select q.id from public.photo_finder_processing_jobs q
      where q.event_id=p_event and q.status='pending' and q.available_at<=now() and q.attempt<q.max_attempts
      order by q.available_at,q.created_at for update skip locked limit 1)
    returning j.*;
end;
$$;

-- Server-only RPCs: no authenticated/anonymous caller can supply another user's ID.
revoke all on function cloud_private.can_manage(uuid,uuid) from public,anon,authenticated;
revoke all on function public.photography_configure_event(uuid,uuid,text,date,text,bigint) from public,anon,authenticated;
revoke all on function public.photography_set_sharing(uuid,uuid,boolean,bigint) from public,anon,authenticated;
revoke all on function public.photography_extend_event(uuid,uuid,timestamptz,timestamptz,bigint) from public,anon,authenticated;
revoke all on function public.photography_claim_processing_job(uuid,uuid) from public,anon,authenticated;
grant execute on function cloud_private.can_manage(uuid,uuid),
  public.photography_configure_event(uuid,uuid,text,date,text,bigint),
  public.photography_set_sharing(uuid,uuid,boolean,bigint),
  public.photography_extend_event(uuid,uuid,timestamptz,timestamptz,bigint),
  public.photography_claim_processing_job(uuid,uuid) to service_role;

notify pgrst, 'reload schema';
commit;
