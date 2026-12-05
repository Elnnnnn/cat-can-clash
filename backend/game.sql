-- Multiplayer state is separate from the project's other applications.
create schema exploding_kitten;
revoke all on schema exploding_kitten from public, anon, authenticated;
grant usage on schema exploding_kitten to service_role;

create table exploding_kitten.rooms (
  code text primary key,
  state jsonb not null,
  expires_at timestamptz not null
);
alter table exploding_kitten.rooms enable row level security;
revoke all on exploding_kitten.rooms from public, anon, authenticated;
grant select, insert, update, delete on exploding_kitten.rooms to service_role;
create index on exploding_kitten.rooms (expires_at);

create function public.exploding_kitten_room(
  action text, room_code text, guest_token text, nickname text default null,
  slot integer default null, tool text default null, expected integer default null
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  now_at timestamptz := clock_timestamp();
  room_id text := upper(room_code);
  guest text;
  s jsonb;
  roster jsonb;
  candidate jsonb;
  me integer;
  turn_index integer;
  next_index integer;
  n integer;
  idx integer;
  label text;
  phase text;
  bag jsonb;
  board jsonb;
  tile text;
  event text;
  mode text := coalesce(tool,'open');
  winner integer;
  timer_at timestamptz;
  alive integer;
  updated boolean := false;
  own_move boolean;
  offset_index integer;
begin
  if action is null or action not in ('create','join','get','start','move','timeout','leave')
    or guest_token is null or guest_token !~ '^[0-9a-f]{64}$' then
    raise exception '请求无效';
  end if;
  guest := encode(sha256(convert_to(guest_token,'UTF8')),'hex');
  if action in ('create','join') then
    label := btrim(nickname);
    if label is null or char_length(label) not between 1 and 18 or label ~ '[[:cntrl:]]' then
      raise exception '昵称须为 1–18 个字符';
    end if;
    candidate := jsonb_build_object('name',label,'guest',guest,'life',3,'fish',0,
      'scan',2,'swap',1,'shield',1,'left',false);
  end if;
  if action = 'create' then
    perform pg_advisory_xact_lock(416712514);
    delete from exploding_kitten.rooms where expires_at <= now_at;
    if (select count(*) from exploding_kitten.rooms) >= 120 or (
      select count(*) from exploding_kitten.rooms where state->'players'->0->>'guest' = guest
    ) >= 5 then raise exception '房间创建已达上限，请加入已有房间'; end if;
    loop
      room_id := upper(substr(replace(gen_random_uuid()::text,'-',''),1,16));
      s := jsonb_build_object('phase','lobby','code',room_id,'host',0,'players',jsonb_build_array(candidate),
        'turn',null,'winner',null,'version',1,'history',jsonb_build_array(label||' 创建了房间。'));
      insert into exploding_kitten.rooms values(room_id,s,now_at+interval '8 hours') on conflict do nothing;
      exit when found;
    end loop;
    me := 0;
  else
    if room_id is null or room_id !~ '^[0-9A-F]{16}$' then raise exception '房间码无效'; end if;
    if action = 'get' then
      select r.state into s from exploding_kitten.rooms r where r.code = room_id and r.expires_at > now_at;
    else
      select r.state into s from exploding_kitten.rooms r where r.code = room_id and r.expires_at > now_at for update;
    end if;
    if s is null then raise exception '找不到房间或房间已过期'; end if;
    roster := s->'players';
    phase := s->>'phase';
    n := jsonb_array_length(roster);
    select (member.position-1)::integer into me
      from jsonb_array_elements(roster) with ordinality as member(data,position)
      where member.data->>'guest'=guest and not (member.data->>'left')::boolean;
    if action <> 'join' and me is null then raise exception '请先加入这个房间'; end if;

    if action = 'join' and me is null then
      if phase <> 'lobby' then raise exception '本局已经开始'; end if;
      if exists(select 1 from jsonb_array_elements(roster) p where lower(p->>'name')=lower(label) and not (p->>'left')::boolean) then
        raise exception '这个昵称已经有人使用';
      end if;
      select (p.position-1)::integer into me
        from jsonb_array_elements(roster) with ordinality p(data,position)
        where (p.data->>'left')::boolean order by p.position limit 1;
      if me is null then
        if n >= 15 then raise exception '房间已满（最多 15 人）'; end if;
        me := n;
        roster := roster || jsonb_build_array(candidate);
      else
        roster := jsonb_set(roster,array[me::text],candidate);
      end if;
      s := jsonb_set(s,'{players}',roster);
      event := label||' 加入了房间。';
      updated := true;
    elsif action = 'start' then
      if me <> (s->>'host')::integer or phase not in ('lobby','finished') then raise exception '只有房主可以开局'; end if;
      select count(*) into alive from jsonb_array_elements(roster) p where not (p->>'left')::boolean;
      if alive < 2 then raise exception '至少需要两名玩家'; end if;
      select jsonb_agg(item order by random()) into bag from (
        select case when i <= alive*4+1 then 'fish' when i <= alive*7+1 then 'chili' else 'empty' end as item
          from generate_series(1,alive*8+1) i
      ) shuffled;
      board := jsonb_build_array(bag->0,bag->1,bag->2);
      bag := (bag - 0 - 0 - 0);
      select jsonb_agg(p.data || '{"life":3,"fish":0,"scan":2,"swap":1,"shield":1}'::jsonb order by p.position)
        into roster from jsonb_array_elements(roster) with ordinality p(data,position);
      select (p.position-1)::integer into turn_index
        from jsonb_array_elements(roster) with ordinality p(data,position)
        where not (p.data->>'left')::boolean order by random() limit 1;
      s := s || jsonb_build_object('phase','playing','players',roster,'turn',turn_index,'winner',null,
        'board',board,'bag',bag,'deadline',now_at+interval '35 seconds','used',false,'peek',null,'history','[]'::jsonb);
      event := '游戏开始，先集齐 5 条鱼或成为最后一名存活玩家。';
      updated := true;
    elsif action = 'leave' then
      roster := jsonb_set(roster,array[me::text,'left'],'true');
      s := jsonb_set(s,'{players}',roster);
      if me = (s->>'host')::integer then
        select (p.position-1)::integer into next_index from jsonb_array_elements(roster) with ordinality p(data,position)
          where not (p.data->>'left')::boolean order by p.position limit 1;
        if next_index is null then
          delete from exploding_kitten.rooms r where r.code = room_id;
          return jsonb_build_object('left',true);
        end if;
        s := jsonb_set(s,'{host}',to_jsonb(next_index));
      end if;
      event := (roster->me->>'name')||' 离开了房间。';
      updated := true;
    elsif action in ('move','timeout') then
      if phase <> 'playing' then raise exception '当前没有进行中的游戏'; end if;
      if expected is distinct from (s->>'version')::integer then raise exception '房间状态已更新，请重试'; end if;
      turn_index := (s->>'turn')::integer;
      timer_at := (s->>'deadline')::timestamptz;
      if action = 'timeout' then
        if now_at < timer_at then raise exception '当前回合还未超时'; end if;
        select i into slot from generate_series(0,2) i where s->'board'->>i is not null order by random() limit 1;
        mode := 'open';
      elsif me <> turn_index or now_at >= timer_at then
        raise exception '当前无法操作，请等待自己的回合';
      end if;
      if slot is null or slot not between 0 and 2 or mode not in ('open','scan','swap','shield') or s->'board'->>slot is null then
        raise exception '请选择有效罐头和道具';
      end if;
      candidate := roster->turn_index;
      label := candidate->>'name';
      board := s->'board';
      bag := s->'bag';
      tile := board->>slot;
      if mode <> 'open' then
        if (s->>'used')::boolean or (candidate->>mode)::integer <= 0 or
           (mode = 'swap' and jsonb_array_length(bag)=0) then raise exception '当前无法使用这个道具'; end if;
        candidate := jsonb_set(candidate,array[mode],to_jsonb((candidate->>mode)::integer-1));
        s := jsonb_set(s,'{used}','true');
      end if;
      if mode = 'scan' then
        s := jsonb_set(s,'{peek}',to_jsonb(slot));
        event := label||' 探查了一个罐头。';
      elsif mode = 'swap' then
        board := jsonb_set(board,array[slot::text],bag->0);
        bag := (bag - 0) || jsonb_build_array(tile);
        event := label||' 换掉了一个罐头。';
      else
        board := jsonb_set(board,array[slot::text],coalesce(bag->0,'null'::jsonb));
        bag := bag - 0;
        if tile = 'fish' then
          candidate := jsonb_set(candidate,'{fish}',to_jsonb((candidate->>'fish')::integer+1));
        elsif tile = 'chili' and mode <> 'shield' then
          candidate := jsonb_set(candidate,'{life}',to_jsonb((candidate->>'life')::integer-1));
        end if;
        event := label || case when action = 'timeout' then ' 超时，自动' else ' ' end ||
          case when tile = 'fish' then '开出一条鱼。' when tile = 'empty' then '开出空罐。'
               when mode = 'shield' then '用护盾挡住了辣椒。'
               when (candidate->>'life')::integer = 0 then '开到辣椒，出局了。' else '开到辣椒，失去 1 点生命。' end;
      end if;
      roster := jsonb_set(roster,array[turn_index::text],candidate);
      s := s || jsonb_build_object('players',roster,'board',board,'bag',bag);
      updated := true;
    end if;

    own_move := action in ('move','timeout') and mode in ('open','shield');
    if updated and (s->>'phase')='playing' and (own_move or action='leave') then
      turn_index := (s->>'turn')::integer;
      select count(*) into alive from jsonb_array_elements(roster) p where not (p->>'left')::boolean and (p->>'life')::integer > 0;
      if own_move and (roster->turn_index->>'fish')::integer >= 5 then
        winner := turn_index;
      elsif alive = 1 then
        select (p.position-1)::integer into winner from jsonb_array_elements(roster) with ordinality p(data,position)
          where not (p.data->>'left')::boolean and (p.data->>'life')::integer > 0;
      end if;
      if winner is not null or alive = 0 or s->'board' = '[null,null,null]'::jsonb then
        s := s || jsonb_build_object('phase','finished','winner',winner,'turn',null,'deadline',null,'peek',null);
      elsif own_move or me=turn_index then
        for offset_index in 1..n loop
          idx := (turn_index+offset_index)%n;
          if not (roster->idx->>'left')::boolean and (roster->idx->>'life')::integer > 0 then
            s := s || jsonb_build_object('turn',idx,'deadline',now_at+interval '35 seconds','used',false,'peek',null);
            exit;
          end if;
        end loop;
      end if;
    end if;
    if updated then
      s := jsonb_set(s,'{version}',to_jsonb((s->>'version')::integer+1));
      if event is not null then
        s := jsonb_set(s,'{history}',jsonb_path_query_array(jsonb_build_array(event) || (s->'history'),'$[0 to 7]'));
      end if;
      update exploding_kitten.rooms r set state=s, expires_at=now_at+interval '8 hours' where r.code = room_id;
    end if;
    if action='leave' then return jsonb_build_object('left',true); end if;
  end if;

  roster := s->'players';
  phase := s->>'phase';
  turn_index := (s->>'turn')::integer;
  select jsonb_agg((p.data - 'guest' - 'scan' - 'swap' - 'shield') order by p.position)
    into candidate from jsonb_array_elements(roster) with ordinality p(data,position);
  board := case when phase='playing' then (
    select jsonb_agg(case when slot_data.val='null'::jsonb then 'null'::jsonb
      when me=turn_index and slot_data.position-1=(s->>'peek')::integer then slot_data.val else '"hidden"'::jsonb end order by slot_data.position)
    from jsonb_array_elements(s->'board') with ordinality slot_data(val,position)
  ) else '[]'::jsonb end;
  return (s - 'bag' - 'players' - 'board' - 'peek') || jsonb_build_object('players',candidate,'board',board,
    'you',me,'tools',jsonb_build_object('scan',roster->me->'scan','swap',roster->me->'swap','shield',roster->me->'shield'),
    'stock',coalesce(jsonb_array_length(s->'bag'),0),'serverTime',now_at);
end;
$$;

revoke execute on function public.exploding_kitten_room(text,text,text,text,integer,text,integer) from public, anon, authenticated;
grant execute on function public.exploding_kitten_room(text,text,text,text,integer,text,integer) to service_role;
