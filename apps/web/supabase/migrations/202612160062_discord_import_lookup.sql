begin;

-- Match the exact stored PNG/JPEG data URL, not the random evidence ID.
-- Only roster screenshots matter. Never transfer private images back to the bot.
create index if not exists discord_roster_evidence_digest
  on public.activity_evidence (guild_id, encode(sha256(image::bytea), 'hex'))
  where kind = 'roster';

create or replace function public.discord_import_lookup(
  p_server text, p_channel text, p_parent text, p_user text, p_message text,
  p_starts_at timestamptz, p_title text, p_roster_hashes text[]
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  g constant uuid := '00000000-0000-4000-8000-000000000001';
  exact_match jsonb;
  conflict boolean := false;
begin
  perform private.discord_actor(p_server, p_channel, p_parent, p_user);
  perform set_config('xd.discord_actor', '', true);
  if coalesce(p_message, '') !~ '^[0-9]{17,22}$' or char_length(p_title) > 120 or
     cardinality(p_roster_hashes) > 8 or exists (
       select 1 from unnest(p_roster_hashes) h where coalesce(h, '') !~ '^[0-9a-f]{64}$'
     ) then
    raise exception 'INVALID_INPUT';
  end if;

  -- Only the original authorized message can recover a saved event link.
  -- Do not resurrect removed events or claim they are still published.
  select case when e.deleted_at is not null or e.status <> 'completed'
    then jsonb_build_object('event_id', null, 'conflict', true)
    else jsonb_build_object('event_id', e.id, 'title', e.title, 'weight', e.activity_weight,
      'archived', e.activity_archive_id is not null,
      'startsAt', to_char(e.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS'))
    end into exact_match
  from public.discord_imports d join public.events e on e.guild_id = d.guild_id and e.id = d.event_id
  where d.guild_id = g and d.discord_guild_id = p_server and d.channel_id = p_channel and d.message_id = p_message;
  if found then return exact_match; end if;

  -- Also consider website-created and archived activities. Never expose their details.
  if cardinality(p_roster_hashes) > 0 then
    conflict := exists (
      select 1 from public.activity_evidence v
      where v.guild_id = g and v.kind = 'roster'
        and encode(sha256(v.image::bytea), 'hex') = any(p_roster_hashes)
    );
  end if;
  if not conflict and p_starts_at is not null and nullif(btrim(p_title), '') is not null then
    conflict := exists (
      select 1 from public.events e
      where e.guild_id = g and not e.inventory_receipt and e.deleted_at is null and e.status <> 'cancelled'
        and e.starts_at between p_starts_at - interval '5 minutes' and p_starts_at + interval '5 minutes'
        and lower(regexp_replace(btrim(p_title), '[[:space:]]+', ' ', 'g')) in
          (lower(regexp_replace(btrim(e.title), '[[:space:]]+', ' ', 'g')), lower(e.activity_banner_name))
    );
  end if;
  return jsonb_build_object('event_id', null, 'conflict', conflict);
end $$;
revoke all on function public.discord_import_lookup(text,text,text,text,text,timestamptz,text,text[]) from public, anon, authenticated;
grant execute on function public.discord_import_lookup(text,text,text,text,text,timestamptz,text,text[]) to service_role;

-- Recheck under the same guild lock as record_discord_activity. Two distinct
-- messages can both pass a preflight check before either transaction commits.
-- A human-confirmed publication keeps its original contract and replay handling.
create or replace function public.record_automatic_discord_activity(
  p_server text, p_channel text, p_parent text, p_user text, p_message text, p_request uuid, p_payload jsonb
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  hashes text[];
  matched jsonb;
begin
  if auth.jwt()->>'role' is distinct from 'service_role' then raise exception 'FORBIDDEN'; end if;
  hashes := array(
    select encode(sha256((v->>'image')::bytea), 'hex')
    from jsonb_array_elements(p_payload->'evidence') v where v->>'kind' = 'roster'
  );
  if cardinality(hashes) = 0 then raise exception 'ROSTER_EVIDENCE_REQUIRED'; end if;
  perform 1 from public.guilds where id = '00000000-0000-4000-8000-000000000001' for update;
  matched := public.discord_import_lookup(p_server, p_channel, p_parent, p_user, p_message,
    (p_payload->>'starts_at')::timestamptz, p_payload->>'title', hashes);
  if (matched->>'conflict')::boolean then raise exception 'DUPLICATE_ACTIVITY'; end if;
  return public.record_discord_activity(p_server, p_channel, p_parent, p_user, p_message, p_request, p_payload);
end $$;
revoke all on function public.record_automatic_discord_activity(text,text,text,text,text,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.record_automatic_discord_activity(text,text,text,text,text,uuid,jsonb) to service_role;

notify pgrst, 'reload schema';
commit;
