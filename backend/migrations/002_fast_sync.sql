-- Run once in the Supabase SQL editor (safe to run before or after deploying the new edge function).
-- Adds a version-only read for long-polling, and returns the current row when a write loses a version race.
-- New rooms expire after 1 hour until someone joins or plays (any write extends to 8 hours).
create or replace function public.fuse_cat_deck_room(
  operation text, room_code text, room_state jsonb default null, expected_version integer default null
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  result jsonb;
begin
  if operation = 'read' then
    select r.state into result from exploding_kitten.deck_rooms r
      where r.code=room_code and r.expires_at>clock_timestamp();
    return result;
  elsif operation = 'version' then
    select to_jsonb(r.version) into result from exploding_kitten.deck_rooms r
      where r.code=room_code and r.expires_at>clock_timestamp();
    return result;
  elsif operation = 'create' then
    perform pg_advisory_xact_lock(416712516);
    delete from exploding_kitten.deck_rooms where expires_at<=clock_timestamp();
    if (select count(*) from exploding_kitten.deck_rooms) >= 120
      or (select count(*) from exploding_kitten.deck_rooms r
          where r.state->'players'->0->>'guest'=room_state->'players'->0->>'guest') >= 5 then
      raise exception '房间创建已达上限，请加入已有房间';
    end if;
    insert into exploding_kitten.deck_rooms values(room_code,1,room_state,clock_timestamp()+interval '1 hour')
      on conflict do nothing;
    if found then return room_state; end if;
    return null;
  elsif operation = 'write' then
    update exploding_kitten.deck_rooms r
      set version=expected_version+1, state=room_state, expires_at=clock_timestamp()+interval '8 hours'
      where r.code=room_code and r.version=expected_version and r.expires_at>clock_timestamp();
    if found then return room_state; end if;
    select jsonb_build_object('conflict', r.state) into result from exploding_kitten.deck_rooms r
      where r.code=room_code and r.expires_at>clock_timestamp();
    return result;
  elsif operation = 'delete' then
    delete from exploding_kitten.deck_rooms r where r.code=room_code and r.version=expected_version;
    return to_jsonb(found);
  end if;
  raise exception '请求无效';
end;
$$;
revoke execute on function public.fuse_cat_deck_room(text,text,jsonb,integer) from public, anon, authenticated;
grant execute on function public.fuse_cat_deck_room(text,text,jsonb,integer) to service_role;
