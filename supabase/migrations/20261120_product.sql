-- Run in the NEW personally owned Supabase project. Does not modify prototype tables.
begin;
create table public.bc_photos (
 id uuid primary key, owner_id uuid not null references auth.users(id), object_key text not null unique,
 content_type text not null, assessment jsonb not null, created_at timestamptz not null default now()
);
create table public.bc_facilities (
 id uuid primary key default gen_random_uuid(), title text not null check(length(title) between 3 and 100),
 lat double precision not null check(lat between 22.14 and 22.58), lng double precision not null check(lng between 113.82 and 114.45),
 kind text not null check(kind in ('bin_with_cigarette_tray','dedicated_cigarette_receptacle','needs_identification')),
 status text not null default 'active' check(status in ('active','needs_review','unavailable')),
 photo_id uuid references public.bc_photos(id), note text not null default '', checked_at timestamptz not null,
 created_at timestamptz not null default now(),updated_at timestamptz not null default now()
);
create table public.bc_observations (
 id uuid primary key default gen_random_uuid(), owner_id uuid not null references auth.users(id), facility_id uuid references public.bc_facilities(id),
 photo_id uuid not null references public.bc_photos(id),title text not null check(length(title) between 3 and 100),
 lat double precision not null check(lat between 22.14 and 22.58),lng double precision not null check(lng between 113.82 and 114.45),
 kind text not null check(kind in ('bin_with_cigarette_tray','dedicated_cigarette_receptacle','needs_identification')), report_type text not null check(report_type in ('new','present','missing','moved','covered')),
 note text not null check(length(note) between 10 and 1000),observed_at timestamptz not null,state text not null default 'pending' check(state in ('pending','approved','rejected')),
 created_at timestamptz not null default now(),reviewed_at timestamptz,reviewer_id uuid references auth.users(id),review_note text,
 check (report_type = 'new' or facility_id is not null)
);
create index on public.bc_observations(owner_id,created_at desc);
create index on public.bc_observations(state,created_at);
create index on public.bc_observations(facility_id);
create index bc_facilities_photo_id_idx on public.bc_facilities(photo_id);
create index bc_observations_photo_id_idx on public.bc_observations(photo_id);
create index bc_observations_reviewer_id_idx on public.bc_observations(reviewer_id);
create index bc_photos_owner_id_idx on public.bc_photos(owner_id);
create table public.bc_limits (key text primary key, count integer not null default 1, expires_at timestamptz not null);
create function public.bc_rate_limit(bucket pg_catalog.text, maximum pg_catalog.int4, expiry pg_catalog.timestamptz)
returns pg_catalog.bool language plpgsql security definer set search_path = '' as $$
declare hits pg_catalog.int4;
begin
 if bucket is null or expiry is null or maximum is null or maximum <= 0 then return false; end if;
 delete from public.bc_limits where expires_at < pg_catalog.now();
 insert into public.bc_limits as limits(key,expires_at) values(bucket,expiry) on conflict(key) do update set
  count = case when limits.expires_at < pg_catalog.now() then 1 else limits.count + 1 end,
  expires_at = case when limits.expires_at < pg_catalog.now() then excluded.expires_at else limits.expires_at end
 returning count into hits;
 return hits<=maximum;
end;$$;
-- Both decisions and facility changes commit together. Row lock prevents duplicate review.
create function public.bc_review(observation_id pg_catalog.uuid, reviewer pg_catalog.uuid,
 decision pg_catalog.text, review_message pg_catalog.text, field_checked pg_catalog.bool)
returns pg_catalog.uuid language plpgsql security definer set search_path = '' as $$
declare o public.bc_observations; target pg_catalog.uuid; latest_observed pg_catalog.timestamptz;
begin
 if reviewer is null or decision is null or decision not in ('approved','rejected') or review_message is null or pg_catalog.length(pg_catalog.btrim(review_message)) < 10 then raise exception 'Invalid review'; end if;
 select * into o from public.bc_observations where id=observation_id for update;
 if not found or o.state<>'pending' then raise exception 'Already reviewed';end if;
 if decision='approved' then
  if field_checked is not true then raise exception 'Field verification required';end if;
  if o.kind='needs_identification' and o.report_type in ('new','present') then raise exception 'Identify receptacle before publication';end if;
  if o.report_type='new' then
   insert into public.bc_facilities(title,lat,lng,kind,photo_id,note,checked_at)
   values(o.title,o.lat,o.lng,o.kind,o.photo_id,o.note,pg_catalog.now()) returning id into target;
  else
   target=o.facility_id;
   perform id from public.bc_facilities where id=target for update;
   if not found then raise exception 'Facility missing';end if;
   select pg_catalog.max(observed_at) into latest_observed from public.bc_observations where facility_id=target and state='approved';
   if latest_observed is null or o.observed_at >= latest_observed then
    update public.bc_facilities set
     status=case when o.report_type='missing' then 'unavailable' when o.report_type in ('covered','moved') then 'needs_review' else 'active' end,
     photo_id=o.photo_id,note=o.note,checked_at=pg_catalog.now(),updated_at=pg_catalog.now() where id=target;
   end if;
   -- A moved report does not relocate a pin automatically; requires a separately checked new location.
  end if;
  update public.bc_observations set facility_id=target where id=o.id;
 end if;
 update public.bc_observations set state=decision,reviewed_at=pg_catalog.now(),reviewer_id=reviewer,review_note=review_message where id=o.id;
 return coalesce(target,o.facility_id);
end;$$;

alter table bc_facilities enable row level security;
alter table bc_photos enable row level security;
alter table bc_observations enable row level security;
alter table bc_limits enable row level security;
revoke all on bc_facilities,bc_photos,bc_observations,bc_limits from anon,authenticated;
grant select on bc_facilities to anon,authenticated;
create policy "Public checked facilities" on bc_facilities for select to anon,authenticated using(true);
grant all on bc_facilities,bc_photos,bc_observations,bc_limits to service_role;
revoke all on function public.bc_rate_limit(pg_catalog.text,pg_catalog.int4,pg_catalog.timestamptz) from public,anon,authenticated;
revoke all on function public.bc_review(pg_catalog.uuid,pg_catalog.uuid,pg_catalog.text,pg_catalog.text,pg_catalog.bool) from public,anon,authenticated;
grant execute on function public.bc_rate_limit(pg_catalog.text,pg_catalog.int4,pg_catalog.timestamptz) to service_role;
grant execute on function public.bc_review(pg_catalog.uuid,pg_catalog.uuid,pg_catalog.text,pg_catalog.text,pg_catalog.bool) to service_role;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('facility-evidence','facility-evidence',false,5000000,array['image/jpeg','image/png','image/webp']);
-- No browser object policies: server authorizes each read; writes require verified identity.
commit;
