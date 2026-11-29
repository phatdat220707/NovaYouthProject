-- Incremental hardening migration for personally owned Supabase project rkeinzqdgrkydkdnwhxl.
-- Safe to run once on an existing project provisioned with the initial 20261120_product.sql schema.
-- Makes zero DROP/TRUNCATE changes and preserves all existing data, RLS policies, and the private facility-evidence bucket.
-- Note: No embedded BEGIN/COMMIT so Supabase's apply_migration runner owns the outer transaction atomically.

-- 1. Add missing integrity constraints (verified 0 violating rows on rkeinzqdgrkydkdnwhxl).
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.bc_facilities'::regclass
      and conname = 'bc_facilities_photo_id_fkey'
  ) then
    alter table public.bc_facilities
      add constraint bc_facilities_photo_id_fkey
      foreign key (photo_id) references public.bc_photos(id);
  end if;

  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.bc_observations'::regclass
      and conname = 'bc_observations_check'
  ) then
    alter table public.bc_observations
      add constraint bc_observations_check
      check (report_type = 'new' or facility_id is not null);
  end if;
end;
$$;

-- 2. Add covering indexes for foreign keys flagged by Supabase Performance Advisor.
create index if not exists bc_facilities_photo_id_idx on public.bc_facilities(photo_id);
create index if not exists bc_observations_photo_id_idx on public.bc_observations(photo_id);
create index if not exists bc_observations_reviewer_id_idx on public.bc_observations(reviewer_id);
create index if not exists bc_photos_owner_id_idx on public.bc_photos(owner_id);

-- 3. Replace SECURITY DEFINER RPCs with empty search_path, schema-qualified refs,
--    NULL/nonpositive guards, atomic expiry reset, and out-of-order overwrite protection.
create or replace function public.bc_rate_limit(
  bucket pg_catalog.text,
  maximum pg_catalog.int4,
  expiry pg_catalog.timestamptz
) returns pg_catalog.bool
language plpgsql
security definer
set search_path = ''
as $$
declare
  hits pg_catalog.int4;
begin
  if bucket is null or expiry is null or maximum is null or maximum <= 0 then
    return false;
  end if;
  delete from public.bc_limits where expires_at < pg_catalog.now();
  insert into public.bc_limits as limits(key, expires_at)
  values (bucket, expiry)
  on conflict (key) do update set
    count = case when limits.expires_at < pg_catalog.now() then 1 else limits.count + 1 end,
    expires_at = case when limits.expires_at < pg_catalog.now() then excluded.expires_at else limits.expires_at end
  returning count into hits;
  return hits <= maximum;
end;
$$;

create or replace function public.bc_review(
  observation_id pg_catalog.uuid,
  reviewer pg_catalog.uuid,
  decision pg_catalog.text,
  review_message pg_catalog.text,
  field_checked pg_catalog.bool
) returns pg_catalog.uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.bc_observations;
  target pg_catalog.uuid;
  latest_observed pg_catalog.timestamptz;
begin
  if reviewer is null
     or decision is null
     or decision not in ('approved', 'rejected')
     or review_message is null
     or pg_catalog.length(pg_catalog.btrim(review_message)) < 10 then
    raise exception 'Invalid review';
  end if;

  select * into o from public.bc_observations where id = observation_id for update;
  if not found or o.state <> 'pending' then
    raise exception 'Already reviewed';
  end if;

  if decision = 'approved' then
    if field_checked is not true then
      raise exception 'Field verification required';
    end if;
    if o.kind = 'needs_identification' and o.report_type in ('new', 'present') then
      raise exception 'Identify receptacle before publication';
    end if;

    if o.report_type = 'new' then
      insert into public.bc_facilities(title, lat, lng, kind, photo_id, note, checked_at)
      values (o.title, o.lat, o.lng, o.kind, o.photo_id, o.note, pg_catalog.now())
      returning id into target;
    else
      target = o.facility_id;
      perform id from public.bc_facilities where id = target for update;
      if not found then
        raise exception 'Facility missing';
      end if;

      select pg_catalog.max(observed_at) into latest_observed
      from public.bc_observations
      where facility_id = target and state = 'approved';

      if latest_observed is null or o.observed_at >= latest_observed then
        update public.bc_facilities
        set status = case
              when o.report_type = 'missing' then 'unavailable'
              when o.report_type in ('covered', 'moved') then 'needs_review'
              else 'active'
            end,
            photo_id = o.photo_id,
            note = o.note,
            checked_at = pg_catalog.now(),
            updated_at = pg_catalog.now()
        where id = target;
      end if;
      -- A moved report does not relocate a pin automatically; requires a separately checked new location.
    end if;

    update public.bc_observations set facility_id = target where id = o.id;
  end if;

  update public.bc_observations
  set state = decision,
      reviewed_at = pg_catalog.now(),
      reviewer_id = reviewer,
      review_note = review_message
  where id = o.id;

  return coalesce(target, o.facility_id);
end;
$$;

-- 4. Re-assert strict RPC execute grants (service_role only).
revoke all on function public.bc_rate_limit(pg_catalog.text, pg_catalog.int4, pg_catalog.timestamptz) from public, anon, authenticated;
revoke all on function public.bc_review(pg_catalog.uuid, pg_catalog.uuid, pg_catalog.text, pg_catalog.text, pg_catalog.bool) from public, anon, authenticated;
grant execute on function public.bc_rate_limit(pg_catalog.text, pg_catalog.int4, pg_catalog.timestamptz) to service_role;
grant execute on function public.bc_review(pg_catalog.uuid, pg_catalog.uuid, pg_catalog.text, pg_catalog.text, pg_catalog.bool) to service_role;
