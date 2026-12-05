-- Card-game rooms have a separate format and lifetime from previous releases.
create table exploding_kitten.deck_rooms (
  code text primary key check (code ~ '^[0-9A-F]{16}$'),
  version integer not null check (version > 0),
  state jsonb not null,
  expires_at timestamptz not null
);
alter table exploding_kitten.deck_rooms enable row level security;
revoke all on exploding_kitten.deck_rooms from public, anon, authenticated;
grant select, insert, update, delete on exploding_kitten.deck_rooms to service_role;
create index on exploding_kitten.deck_rooms(expires_at);

create function public.fuse_cat_deck_room(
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
    insert into exploding_kitten.deck_rooms values(room_code,1,room_state,clock_timestamp()+interval '8 hours')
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
