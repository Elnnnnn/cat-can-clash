(() => {
  'use strict';
  const endpoint='https://yytyntrgqkddfsliooke.supabase.co/functions/v1/fuse-cat-room';
  const el=(id)=>document.getElementById(id);
  const tactics=['order','bottom','reverse','choose','bury','trade'];
  const cards={
    order:['🔀','调序','战术牌。私下查看牌堆顶两张，选择保留或交换，然后抽牌。'],
    bottom:['↪','绕底','战术牌。立即从牌堆底抽一张，照常结算这张牌。'],
    reverse:['↻','折返','战术牌。改变后续的轮转方向，再照常抽牌。'],
    choose:['🎯','点名','战术牌。指定一位其他存活玩家接下一回合。你仍需先抽牌并结算可能出现的爆弹。'],
    bury:['⬇','沉底','战术牌。把牌堆顶的一张盖着移到牌堆底，再抽新的顶牌。'],
    trade:['⇄','交换','战术牌。选一位其他存活玩家，你们各随机交出一张手牌给对方。'],
    cool:['❄','冷却','反应牌。爆弹倒计时中，任何存活玩家都可让威力减 1。威力变为 0 时，危机立即解除。'],
    relay:['⚡','转接','反应牌。你持有引线时，可把它交给下一个存活玩家，计时继续。一次危机最多转接两次。'],
    heat:['✹','加压','反应牌。引线在别人手上时，可以让爆弹威力加 1。每位玩家每次危机限一次，威力最高 3。'],
    spark:['💣','爆弹','事件牌。抽到时触发 15 秒公开倒计时，初始威力为 1。'],
    flare:['🔥','高压爆弹','事件牌。抽到时触发 15 秒公开倒计时，初始威力为 2。']
  };
  const cardMarks={order:'⤨',bottom:'↴',reverse:'↶',choose:'◎',bury:'↓',trade:'⇄',cool:'❄',relay:'ϟ',heat:'✹'};
  const normalize=(code)=>code.replace(/[\s-]/g,'').toUpperCase();
  const valid=(code)=>/^[0-9A-F]{16}$/.test(code??'');
  const display=(code)=>code.match(/.{4}/g).join('-');
  const invite=normalize(new URL(location.href).searchParams.get('room')??'');
  const key=(name)=>'fuse-cat-'+name;
  function read(name) { try { return localStorage.getItem(key(name)); } catch { return null; } }
  function save(name,value) { try {
    if (value===null) localStorage.removeItem(key(name));
    else localStorage.setItem(key(name),value);
  } catch {} }

  let token=read('guest');
  if (!/^[0-9a-f]{64}$/.test(token??'')) {
    token=Array.from(crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('');
    save('guest',token);
  }
  let room=null;
  let busy=false;
  let reading=false;
  let selected=null;
  let selectedIndex=-1;
  let target='';
  let localDeadline=0;
  let retryAt=0;
  let failures=0;

  function message(text,error=false) {
    el('message').textContent=text;
    el('message').dataset.error=String(error);
  }

  async function request(action,values={}) {
    const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action,token,...values}),signal:AbortSignal.timeout(10000)});
    const data=await response.json();
    if (data?.error) throw new Error(data.error);
    if (!response.ok || !data) throw new Error('房间服务暂时不可用');
    return data;
  }

  function receive(data) {
    if (room?.code===data.code && data.version<room.version) return;
    const changed=!room || room.version!==data.version;
    if (data.deadline) {
      const estimate=performance.now()+data.deadline-data.serverTime;
      if (changed || data.deadline!==room?.deadline) localDeadline=estimate;
      else localDeadline=Math.min(localDeadline,estimate);
    } else localDeadline=0;
    room=data;
    save('room',room.code);
    failures=0;
    if (selected!==null && room.hand[selectedIndex]!==selected) {
      selectedIndex=room.hand.indexOf(selected);
      if (selectedIndex<0) {selected=null;target='';}
    }
    if (changed) render();
  }

  function canPlay(card) {
    if (!room || !card || busy || performance.now()>=localDeadline || room.players[room.you].life<=0) return false;
    if (room.phase==='crisis') {
      const {holder,hops,pressure,heated}=room.crisis;
      return card==='cool' || (card==='relay' && holder===room.you && hops<2) ||
        (card==='heat' && holder!==room.you && pressure<3 && !heated);
    }
    if (room.phase!=='turn' || room.actor!==room.you || room.used || room.peek.length || !tactics.includes(card)) return false;
    if (['order','bury'].includes(card) && room.stock<2) return false;
    if (card==='bottom' && !room.stock) return false;
    return card!=='trade' || room.hand.length>=2;
  }

  function renderHand() {
    const hand=el('hand');
    const focusedIndex=hand.contains(document.activeElement) ? document.activeElement.dataset.index : undefined;
    hand.style.setProperty('--hand-count',room.hand.length);
    hand.replaceChildren(...room.hand.map((card,index)=>{
      const [,name]=cards[card];
      const button=document.createElement('button');
      button.className='card'+(tactics.includes(card)?'':' reaction');
      button.type='button';
      button.dataset.index=String(index);
      button.setAttribute('aria-pressed',String(selectedIndex===index));
      const distance=index-(room.hand.length-1)/2;
      button.style.setProperty('--angle',(distance*3.8)+'deg');
      button.style.setProperty('--drop',(distance*distance*1.65)+'px');
      button.style.setProperty('--card-layer',index+1);
      const mark=document.createElement('i');
      mark.textContent=cardMarks[card];
      mark.setAttribute('aria-hidden','true');
      const title=document.createElement('b');
      title.textContent=name;
      const category=document.createElement('small');
      category.textContent=tactics.includes(card)?'战术牌':'反应牌';
      button.append(title,mark,category);
      button.addEventListener('click',()=>{
        target=selected===card?target:'';
        selected=card;
        selectedIndex=index;
        for (const child of hand.children) child.setAttribute('aria-pressed',String(child===button));
        renderDetail();
      });
      return button;
    }));
    if (!room.hand.length) hand.textContent='手牌已用完';
    if (focusedIndex!==undefined) hand.children[focusedIndex]?.focus({preventScroll:true});
    renderDetail();
  }

  function renderDetail() {
    el('card-detail').hidden=!selected;
    if (!selected) return;
    const [icon,name,rule]=cards[selected];
    el('card-title').textContent=icon+' '+name;
    el('card-description').textContent=rule;
    const needsTarget=['choose','trade'].includes(selected);
    const select=el('target');
    select.hidden=!needsTarget;
    if (needsTarget) {
      const options=room.players.flatMap((p,i)=>i!==room.you && !p.left && p.life>0 && (selected!=='trade' || p.cards)
        ? [new Option(p.name,String(i))] : []);
      select.replaceChildren(new Option('选择目标',''),...options);
      select.value=options.some((option)=>option.value===target)?target:'';
    }
    el('play').disabled=!canPlay(selected) || (needsTarget&&!select.value);
  }

  function render() {
    el('entry').hidden=Boolean(room);
    el('game').hidden=!room;
    for (const button of el('room-form').querySelectorAll('button')) button.disabled=busy;
    if (!room) return;
    const {phase,players,you,actor,host,crisis,winner,peek}=room;
    const inTurn=phase==='turn';
    const inCrisis=phase==='crisis';
    const active=inTurn || inCrisis;
    const up=actor===you;
    const count=players.filter((p)=>!p.left).length;
    el('code').textContent=display(room.code);
    el('count').textContent=count+' / 15 人';
    el('phase').textContent=inCrisis?'引线点燃':inTurn?(up?'轮到你':players[actor].name+' 的回合'):phase==='lobby'?'等待玩家':'对局结束';
    el('status').textContent=inCrisis
      ? (crisis.holder===you?'引线在你手里。':'引线在 '+players[crisis.holder].name+' 手里。')+' 威力 '+crisis.pressure+'，可出反应牌。'
      : inTurn ? (up?(room.used?'从公共牌堆抽牌。':'打出 1 张战术牌，或直接抽牌。'):'等待 '+players[actor].name+' 出牌或抽牌。')
      : phase==='finished' ? (winner===null?'本局结束。':winner===you?'你是最后的幸存者！':players[winner].name+' 获胜！')
      : count<2?'复制邀请链接。至少两人加入后即可开局。':'玩家已到齐，房主可以开局。';
    el('table').classList.toggle('danger',inCrisis);
    el('table').classList.toggle('in-play',active);
    el('start').hidden=active || host!==you;
    el('start').disabled=busy || count<2;
    el('start').textContent=phase==='finished'?'再来一局':'开始对局';
    el('leave').disabled=busy;
    el('draw-zone').hidden=!active;
    el('draw').disabled=busy || !inTurn || !up || Boolean(peek.length) || performance.now()>=localDeadline;
    el('draw').classList.toggle('empty-deck',room.stock===0);
    el('draw-title').textContent=inTurn && up ? '抽一张牌' : '公共牌堆';
    el('deck-count').textContent=room.stock+' 张';
    el('fuse-marker').hidden=!inCrisis;
    el('fuse-power').textContent=inCrisis ? '威力 '+crisis.pressure : '';
    el('peek').hidden=!peek.length;
    el('peek-cards').textContent=peek.map((card)=>cards[card][1]).join(' → ');
    el('keep').disabled=el('swap').disabled=busy || performance.now()>=localDeadline;
    el('hand-panel').hidden=!active;
    if (active) renderHand();
    el('roster').replaceChildren(...players.flatMap((p,index)=>{
      if (p.left && !active) return [];
      const tile=document.createElement('div');
      tile.className='member'+(p.left||p.life===0?' out':'')+(inTurn&&actor===index?' active':'')+(inCrisis&&crisis.holder===index?' fuse':'');
      const marker=document.createElement('span');
      marker.className='seat-icon';
      marker.setAttribute('aria-hidden','true');
      marker.textContent=inCrisis&&crisis.holder===index?'✷':inTurn&&actor===index?'▶':'•';
      const details=document.createElement('div');
      const name=document.createElement('b');
      name.textContent=p.name+(index===you?' · 你':'')+(index===host?' · 房主':'');
      const status=document.createElement('small');
      status.textContent=p.left?'已退出':phase==='lobby'?'已加入':p.life===0?'已出局':'♥'.repeat(p.life)+' · '+p.cards+' 张牌';
      details.append(name,status);
      tile.append(marker,details);
      return [tile];
    }));
    el('records').replaceChildren(...room.history.map((line)=>{
      const li=document.createElement('li');
      li.textContent=line;
      return li;
    }));
    clock();
  }

  function clock() {
    if (!room || !['turn','crisis'].includes(room.phase)) {el('clock').textContent='';return;}
    const now=performance.now();
    const seconds=Math.max(0,Math.ceil((localDeadline-now)/1000));
    el('clock').textContent=seconds+' 秒'+(room.phase==='turn'?(room.direction===1?' · 顺时针':' · 逆时针'):'');
    if (seconds===0) {
      el('draw').disabled=el('play').disabled=el('keep').disabled=el('swap').disabled=true;
      if (!busy && !reading && now>=retryAt) {
        retryAt=now+1800;
        void mutate('tick');
      }
    }
  }

  async function mutate(action,values={}) {
    if (busy) return;
    busy=true;
    render();
    try {
      const result=await request(action,{code:room?.code,version:room?.version,...values});
      if (action==='leave') {
        room=null; selected=null; selectedIndex=-1; target='';
        save('room',null);
        el('link-fallback').hidden=true;
        history.replaceState(null,'',location.pathname);
      } else {
        receive(result);
        if (values.name) save('name',values.name);
      }
      message('');
    } catch (error) {
      if (action!=='tick' || !/倒计时尚未结束|对局已更新|没有进行/.test(error.message)) message(error.message,true);
    } finally {
      busy=false;
      render();
    }
  }

  async function poll(code,restore=false) {
    if (!code || busy || reading) return;
    reading=true;
    try {
      const state=await request('get',{code});
      if (!busy && (room?.code===code || (restore&&!room))) {
        if (failures>=2) message('');
        receive(state);
      }
    } catch (error) {
      if (!busy && (room?.code===code || (restore&&!room))) {
        if (/找不到房间|先加入/.test(error.message)) {
          if (room || !valid(invite)) save('room',null);
          if (room) message(error.message,true);
          room=null;render();
        } else if (++failures>=2) message('正在重新连接房间…',true);
      }
    } finally {reading=false;}
  }

  el('room-form').addEventListener('submit',(event)=>{
    event.preventDefault();
    const action=event.submitter?.value??'join';
    const code=normalize(el('invite').value);
    const name=el('name').value.trim();
    if (!name) return message('请输入昵称。',true);
    if (action==='join'&&!valid(code)) return message('请输入有效的 16 位房间码。',true);
    void mutate(action,{code,name});
  });
  el('copy').addEventListener('click',async()=>{
    const url=new URL(location.href);
    url.search=''; url.hash=''; url.searchParams.set('room',room.code);
    try {await navigator.clipboard.writeText(url.href); message('邀请链接已复制。');}
    catch {const input=el('link-fallback');input.value=url.href;input.hidden=false;input.select();}
  });
  el('leave').addEventListener('click',()=>{
    if (!['turn','crisis'].includes(room.phase) || confirm('确定离开这场对局？')) void mutate('leave');
  });
  el('start').addEventListener('click',()=>void mutate('start'));
  el('draw').addEventListener('click',()=>void mutate('draw'));
  el('keep').addEventListener('click',()=>void mutate('order',{choice:'keep'}));
  el('swap').addEventListener('click',()=>void mutate('order',{choice:'swap'}));
  el('target').addEventListener('change',(event)=>{target=event.target.value;renderDetail();});
  el('play').addEventListener('click',()=>{
    void mutate('play',{card:selected,target:el('target').hidden?null:Number(el('target').value)});
  });
  for (const [icon,name,rule] of Object.values(cards)) {
    const item=document.createElement('details');
    const title=document.createElement('summary');
    title.textContent=icon+' '+name;
    const description=document.createElement('p');
    description.textContent=rule;
    item.append(title,description);
    el('card-rules').append(item);
  }
  el('help').addEventListener('click',()=>el('guide').showModal());
  el('close-guide').addEventListener('click',()=>el('guide').close());
  el('guide').addEventListener('close',()=>el('help').focus());
  el('name').value=read('name')??'';
  if (valid(invite)) el('invite').value=display(invite);
  const restore=valid(invite)?invite:read('room');
  if (valid(restore)) void poll(restore,true);
  setInterval(()=>{if(room) void poll(room.code);},1600);
  setInterval(clock,250);
})();
