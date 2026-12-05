(() => {
  'use strict';
  // Set to the Supabase project's database region (e.g. 'ap-southeast-1') so the edge function runs next to Postgres.
  const FUNCTION_REGION='';
  const endpoint='https://yytyntrgqkddfsliooke.supabase.co/functions/v1/fuse-cat-deck-room'
    +(FUNCTION_REGION?'?forceFunctionRegion='+FUNCTION_REGION:'');
  const el=(id)=>document.getElementById(id);
  const tactics=['order','bottom','reverse','choose','bury','trade','skip','attack'];
  const cats=['lamp','scarf','box','bell','umbrella','wild'];
  const cards={
    order:['⤨','调序','私下查看牌堆顶两张，可以交换顺序，随后继续本回合。'],
    bottom:['↴','绕底','立即从牌堆底摸一张，照常结算。'],
    reverse:['↶','折返','改变后续轮转方向，继续本回合。'],
    choose:['◎','点名','指定其他存活玩家接走你完成当前所有回合后的下一回合。'],
    bury:['↓','沉底','把牌堆顶一张盖着移到牌堆底，继续本回合。'],
    trade:['⇄','交换','选一位其他存活玩家，你们各随机交出一张手牌给对方。'],
    skip:['→','跳过','免摸牌，结束当前一个回合。'],
    attack:['✸','攻击','免摸牌，交给下家连续行动两回合。如果你正在被攻击，未完成的回合会叠加给下家。'],
    nope:['⊘','否决','在效果结算前可以出，包括别人的回合。否决可以反制另一张否决。'],
    defuse:['✚','拆弹','摸到爆炸猫时使用。选位置或随机把爆炸猫放回牌堆。'],
    lamp:['◉','夜灯猫','普通猫猫卡，可以组成两张、三张或五种猫猫卡组合。'],
    scarf:['≈','围巾猫','普通猫猫卡，可以组成两张、三张或五种猫猫卡组合。'],
    box:['□','纸箱猫','普通猫猫卡，可以组成两张、三张或五种猫猫卡组合。'],
    bell:['♬','铃铛猫','普通猫猫卡，可以组成两张、三张或五种猫猫卡组合。'],
    umbrella:['☂','伞猫','普通猫猫卡，可以组成两张、三张或五种猫猫卡组合。'],
    wild:['✦','万能猫','在猫猫卡组合里，可以代替任意一种普通猫。'],
    spark:['✷','爆炸猫','摸到时必须处理。没有拆弹牌就立刻出局。']
  };
  const activePhase=(phase)=>['turn','nope','defuse'].includes(phase);
  const normalize=(code)=>code.replace(/[\s-]/g,'').toUpperCase();
  const valid=(code)=>/^[0-9A-F]{16}$/.test(code??'');
  const display=(code)=>code.match(/.{4}/g).join('-');
  const invite=normalize(new URL(location.href).searchParams.get('room')??'');
  const key=(name)=>'fuse-cat-deck-'+name;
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
  let comboMode=false;
  const comboSlots=new Set();
  let comboTarget='';
  let comboChoice='';
  let exchangeIndex=0;
  let exchangeCard='';
  let exchangeSignature='';
  let exchangeFrame=0;
  let placement=1;
  let localDeadline=0;
  const deadlineReached=()=>localDeadline>0 && performance.now()>=localDeadline;
  let retryAt=0;
  let failures=0;
  let syncTimer;

  function message(text,error=false) {
    el('message').textContent=text;
    el('message').dataset.error=String(error);
  }

  async function request(action,values={},timeout=10000) {
    const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action,token,...values}),signal:AbortSignal.timeout(timeout)});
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
    if(data.phase==='defuse' && room?.phase!=='defuse') placement=1;
    if(data.phase!=='turn' || data.actor!==data.you) resetCombo();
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
    if(!room || !card || busy || deadlineReached() || room.players[room.you].life<=0) return false;
    if(room.phase==='nope') return card==='nope';
    if(room.phase!=='turn' || room.actor!==room.you || room.peek.length || !tactics.includes(card)) return false;
    if(['order','bury'].includes(card) && room.stock<2) return false;
    if(card==='bottom' && !room.stock) return false;
    return card!=='trade' || room.hand.length>=2;
  }

  function resetCombo() {
    comboMode=false;comboSlots.clear();comboTarget='';comboChoice='';exchangeIndex=0;exchangeCard='';exchangeSignature='';
  }
  function canCombo() {
    return room?.phase==='turn' && room.actor===room.you && !room.peek.length
      && room.hand.filter(card=>cats.includes(card)).length>=2;
  }
  function selectedCombo() {
    const kinds=[...comboSlots].map(index=>room.hand[index]);
    const ordinary=kinds.filter(card=>card!=='wild');
    if([2,3].includes(kinds.length) && new Set(ordinary).size<=1) return kinds.length;
    if(kinds.length===5 && new Set(kinds).size===5) return 5;
    return 0;
  }
  function renderHand() {
    const hand=el('hand');
    const focusedIndex=hand.contains(document.activeElement)?document.activeElement.dataset.index:undefined;
    if(!canCombo()) resetCombo();
    el('combo-mode').hidden=!canCombo();
    el('combo-mode').disabled=busy || deadlineReached();
    el('combo-mode').setAttribute('aria-pressed',String(comboMode));
    hand.style.setProperty('--hand-count',room.hand.length);
    hand.replaceChildren(...room.hand.map((card,index)=>{
      const [icon,name]=cards[card];
      const isCat=cats.includes(card);
      const button=document.createElement('button');
      button.className='card'+(isCat?' cat':tactics.includes(card)?'':' reaction');
      button.classList.toggle('combo-muted',comboMode && !isCat);
      button.type='button';
      button.dataset.index=String(index);
      button.setAttribute('aria-pressed',String(comboMode?comboSlots.has(index):selectedIndex===index));
      const distance=index-(room.hand.length-1)/2;
      button.style.setProperty('--angle',Math.max(-14,Math.min(14,distance*3.8))+'deg');
      button.style.setProperty('--drop',Math.min(15,distance*distance*1.65)+'px');
      button.style.setProperty('--card-layer',Math.min(index+1,10));
      const mark=document.createElement('i');
      mark.textContent=icon;
      mark.setAttribute('aria-hidden','true');
      const title=document.createElement('b');
      title.textContent=name;
      const category=document.createElement('small');
      category.textContent=isCat?'猫猫卡':card==='nope'?'反应牌':card==='defuse'?'拆弹牌':'功能牌';
      button.append(title,mark,category);
      button.addEventListener('click',()=>{
        if(comboMode) {
          if(!isCat) return;
          if(comboSlots.has(index)) comboSlots.delete(index);
          else if(comboSlots.size<5) comboSlots.add(index);
          button.setAttribute('aria-pressed',String(comboSlots.has(index)));
          renderCombo();
          return;
        }
        target=selected===card?target:'';
        selected=card;
        selectedIndex=index;
        for(const child of hand.children) child.setAttribute('aria-pressed',String(child===button));
        renderDetail();
      });
      return button;
    }));
    if(!room.hand.length) hand.textContent='手牌已用完';
    if(focusedIndex!==undefined) hand.children[focusedIndex]?.focus({preventScroll:true});
    renderDetail();
    renderCombo();
  }
  function blockReason(card,needsTarget,targetChosen) {
    if(!room || busy) return '';
    const {phase,actor,you,players}=room;
    if(players[you].life<=0) return '你已出局，不能再出牌。';
    if(deadlineReached()) return '时间已到。';
    const who=players[actor]?.name??'';
    if(phase==='nope') return card==='nope'?'':'有牌正在等待否决，结算后才能出这张。';
    if(phase==='defuse') return actor===you?'先处理爆炸猫。':who+' 正在处理爆炸猫，稍等。';
    if(phase!=='turn') return '';
    if(card==='nope') return '否决只能在别人出牌后的倒计时里打。';
    if(actor!==you) return '现在是 '+who+' 的回合，轮到你时才能出。';
    if(room.peek.length) return '先确认牌堆顶两张的顺序。';
    if(['order','bury'].includes(card) && room.stock<2) return '牌堆少于两张，暂时不能用。';
    if(card==='bottom' && !room.stock) return '牌堆已空。';
    if(card==='trade' && room.hand.length<2) return '你还需要另一张手牌才能交换。';
    if(needsTarget && !targetChosen) return '先选一位目标玩家。';
    return '';
  }
  function renderDetail() {
    el('card-detail').hidden=!selected || comboMode;
    if(!selected || comboMode) return;
    const [icon,name,rule]=cards[selected];
    el('card-title').textContent=icon+' '+name;
    el('card-description').textContent=rule;
    const needsTarget=['choose','trade'].includes(selected);
    const select=el('target');
    select.hidden=!needsTarget;
    if(needsTarget) {
      const options=room.players.flatMap((p,i)=>i!==room.you && !p.left && p.life>0 && (selected!=='trade' || p.cards)
        ? [new Option(p.name,String(i))]:[]);
      select.replaceChildren(new Option('选择目标',''),...options);
      select.value=options.some(option=>option.value===target)?target:'';
    }
    const play=el('play');
    play.hidden=cats.includes(selected) || selected==='defuse';
    play.disabled=!canPlay(selected) || (needsTarget&&!select.value);
    el('play-reason').textContent=play.hidden?'':blockReason(selected,needsTarget,Boolean(select.value));
  }
  function renderCombo() {
    el('combo-detail').hidden=!comboMode;
    if(!comboMode) return;
    const size=selectedCombo();
    el('combo-title').textContent='已选 '+comboSlots.size+' 张猫猫卡';
    el('combo-description').textContent=size===5?'选一张牌面兑换。换完仍需正常摸牌。':
      size===3?'指定玩家和一张牌名。':size===2?'指定玩家，随机拿走对方一张牌。':'选两张或三张同种猫，或者五种各一张。五张组合最多用一张万能猫。';
    const targetField=el('combo-target');
    targetField.hidden=!(size===2 || size===3);
    targetField.replaceChildren(new Option('选择玩家',''),...room.players.flatMap((p,i)=>!p.left&&p.life>0&&i!==room.you&&p.cards?[new Option(p.name,String(i))]:[]));
    targetField.value=comboTarget;
    const cardField=el('combo-choice');
    cardField.hidden=size!==3;
    if(!cardField.options.length) cardField.append(new Option('选择牌名',''),...Object.keys(cards).filter(card=>card!=='spark').map(card=>new Option(cards[card][1],card)));
    cardField.value=comboChoice;
    const play=el('combo-play');
    play.hidden=targetField.hidden;
    play.disabled=busy || !targetField.value || (size===3 && !cardField.value);
    el('exchange').hidden=size!==5;
    if(size===5) renderExchange();
  }
  function selectExchange(index,scroll=true) {
    const items=room?.exchange??[];
    exchangeIndex=Math.max(0,Math.min(items.length-1,index));
    exchangeCard=items[exchangeIndex]??'';
    const track=el('exchange-track');
    for(const [i,item] of [...track.children].entries()) item.setAttribute('aria-pressed',String(i===exchangeIndex));
    el('exchange-slider').value=exchangeIndex+1;
    el('exchange-prev').disabled=busy || exchangeIndex===0;
    el('exchange-next').disabled=busy || exchangeIndex>=items.length-1;
    el('exchange-confirm').disabled=busy || !items.length || deadlineReached();
    el('exchange-confirm').textContent=exchangeCard?'确认兑换 · '+cards[exchangeCard][1]:'确认兑换';
    const chosen=track.children[exchangeIndex];
    if(scroll && chosen) {
      const current=chosen.getBoundingClientRect();
      const rail=track.getBoundingClientRect();
      track.scrollTo({left:track.scrollLeft+current.left+current.width/2-rail.left-rail.width/2,behavior:'auto'});
    }
  }
  function syncExchangeScroll() {
    if(!comboMode || el('exchange').hidden || exchangeFrame) return;
    exchangeFrame=requestAnimationFrame(()=>{
      exchangeFrame=0;
      const track=el('exchange-track');
      const rail=track.getBoundingClientRect();
      if(!rail.width || !track.children.length) return;
      const center=rail.left+rail.width/2;
      let closest=exchangeIndex,distance=Infinity;
      for(const [index,item] of [...track.children].entries()) {
        const rect=item.getBoundingClientRect();
        const gap=Math.abs(rect.left+rect.width/2-center);
        if(gap<distance) {distance=gap;closest=index;}
      }
      if(closest!==exchangeIndex) selectExchange(closest,false);
    });
  }
  function renderExchange() {
    const items=room.exchange;
    const track=el('exchange-track');
    const signature=items.join(',');
    const changed=signature!==exchangeSignature || !track.children.length;
    if(changed) {
      exchangeSignature=signature;
      exchangeIndex=Math.max(0,items.indexOf(exchangeCard));
      track.replaceChildren(...items.map((card,index)=>{
        const [symbol,name]=cards[card];
        const button=document.createElement('button');
        button.type='button';button.className='exchange-card'+(cats.includes(card)?' cat':'');
        const icon=document.createElement('i');
        icon.textContent=symbol;icon.setAttribute('aria-hidden','true');
        button.append(icon,name);
        button.addEventListener('click',()=>selectExchange(index));
        return button;
      }));
      if(!items.length) track.textContent='公共牌堆暂时没有可兑换的牌。';
    }
    el('exchange-slider').max=Math.max(1,items.length);
    el('exchange-slider').disabled=busy || items.length<2;
    selectExchange(exchangeIndex,changed);
  }

  function describePending(pending,owner) {
    const aimed=pending.target==null?null:room.players[pending.target].name;
    if(pending.rounds && aimed) return owner+' 打出'+pending.name+' → '+aimed+' 连续行动 '+pending.rounds+' 回合';
    if(aimed) return owner+' 对 '+aimed+' 打出'+pending.name;
    return owner+' 打出'+pending.name;
  }
  function setPlacement(value) {
    const total=(room?.stock??0)+1;
    placement=Math.max(1,Math.min(total,Math.round(Number(value))||1));
    el('placement').value=placement;
    el('placement-number').value=placement;
    el('placement-value').textContent=placement;
    el('place').textContent=placement===1?'拆弹 · 放牌堆顶':placement===total?'拆弹 · 放牌堆底':'拆弹 · 放第 '+placement+' 张';
  }

  function render() {
    el('entry').hidden=Boolean(room);
    el('game').hidden=!room;
    for (const button of el('room-form').querySelectorAll('button')) button.disabled=busy;
    if (!room) return;
    const {phase,players,you,actor,host,winner,peek,pending}=room;
    const inTurn=phase==='turn';
    const inDefuse=phase==='defuse';
    const inNope=phase==='nope';
    const active=activePhase(phase);
    const up=actor===you;
    const count=players.filter((p)=>!p.left).length;
    const reacting=inNope && !players[you].left && players[you].life>0;
    const effect=inNope?describePending(pending,players[actor].name):'';
    el('code').textContent=display(room.code);
    el('count').textContent=count+' / 15 人';
    el('phase').textContent=inDefuse?'抽到爆炸猫':inNope?'出牌待结算':inTurn?(up?'轮到你':players[actor].name+' 的回合'):phase==='lobby'?'等待玩家':'对局结束';
    el('status').textContent=inDefuse
      ? (up?'请选择放回的位置，或点击随机放回。':players[actor].name+' 正在处理爆炸猫。')
      : inNope ? effect+(pending.canceled?'（已被否决，可反制）':'（等待响应）')
      : inTurn ? (up?'可以继续出牌，也可以直接摸牌。':'等待 '+players[actor].name+' 出牌或摸牌。')
      : phase==='finished' ? (winner===null?'本局结束。':winner===you?'你是最后的幸存者！':players[winner].name+' 获胜！')
        +(host===you?' 新朋友现在可以用邀请链接加入，到齐后点「再来一局」。':' 等待房主开下一局，新朋友现在可以加入。')
      : count<2?'复制邀请链接。至少两人加入后即可开局。':'玩家已到齐，房主可以开局。';
    el('table').classList.toggle('danger',inDefuse);
    el('table').classList.toggle('in-play',active);
    el('reaction-actions').hidden=!reacting;
    el('reaction-title').textContent=effect+(inNope && pending.canceled?' · 已被否决':'');
    el('nope').hidden=!reacting || !room.hand.includes('nope');
    el('nope').disabled=!canPlay('nope');
    el('reaction-hint').textContent=!inNope?'':room.hand.includes('nope')
      ?'你有否决：倒计时内可以打出，取消这张牌的效果；不打就按原效果自动结算。'
      :'倒计时内没人否决，就按原效果自动结算。';
    if(!inNope) el('reaction-note').textContent='';
    el('defuse-panel').hidden=!inDefuse || !up;
    el('placement').max=el('placement-number').max=room.stock+1;
    el('placement-total').textContent=room.stock+1;
    if(document.activeElement!==el('placement-number')) setPlacement(placement);
    for(const id of ['place','random-place','surrender','placement','placement-number','place-top','place-bottom']) el(id).disabled=busy || deadlineReached();
    el('start').hidden=active || host!==you;
    el('start').disabled=busy || count<2;
    el('start').textContent=phase==='finished'?'再来一局':'开始对局';
    el('back-to-lobby').hidden=phase!=='finished' || host!==you;
    el('back-to-lobby').disabled=busy;
    el('leave').disabled=busy;
    el('end-round').hidden=!active || host!==you;
    el('end-round').disabled=busy;
    el('draw-zone').hidden=!active;
    el('draw').disabled=busy || !inTurn || !up || Boolean(peek.length) || deadlineReached();
    el('draw').classList.toggle('empty-deck',room.stock===0);
    el('draw-title').textContent=inTurn && up ? '抽一张牌' : '公共牌堆';
    el('deck-count').textContent=room.stock+' 张';
    el('fuse-marker').hidden=!inDefuse;
    el('peek').hidden=!peek.length;
    el('peek-cards').textContent=peek.map((card)=>cards[card][1]).join(' → ');
    el('keep').disabled=el('swap').disabled=busy || deadlineReached();
    el('hand-panel').hidden=!active;
    if (active) renderHand();
    el('roster').replaceChildren(...players.flatMap((p,index)=>{
      if (p.left && !active) return [];
      const tile=document.createElement('div');
      tile.className='member'+(p.left||p.life===0?' out':'')+(inTurn&&actor===index?' active':'')+(inDefuse&&actor===index?' fuse':'');
      const marker=document.createElement('span');
      marker.className='seat-icon';
      marker.setAttribute('aria-hidden','true');
      marker.textContent=inDefuse&&actor===index?'✷':inTurn&&actor===index?'▶':'•';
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
    if (!room || !activePhase(room.phase)) {el('clock').textContent='';return;}
    const remaining=room.remaining>1?' · 还需 '+room.remaining+' 轮':'';
    if(room.phase==='turn') {
      el('clock').textContent=(room.direction===1?'顺时针':'逆时针')+remaining;
      return;
    }
    const now=performance.now();
    const seconds=Math.max(0,Math.ceil((localDeadline-now)/1000));
    el('clock').textContent=seconds+' 秒'+remaining;
    if(room.phase==='nope') el('reaction-clock').textContent=seconds+' 秒可响应';
    if(room.phase==='defuse') el('defuse-clock').textContent=seconds+' 秒后随机放回';
    if (seconds===0) {
      for(const id of ['draw','play','keep','swap','nope','place','random-place','surrender','place-top','place-bottom','placement-number','combo-mode','combo-play','exchange-confirm']) el(id).disabled=true;
      const owner=room.actor===room.you;
      if (!busy && now>=retryAt && (owner || now>=localDeadline+1500)) {
        retryAt=now+1800;
        void mutate('tick');
      }
    }
  }

  async function mutate(action,values={}) {
    if (busy) return;
    busy=true;
    let ok=false;
    render();
    try {
      const pending=room?.pending;
      const reacting=action==='play' && values.card==='nope';
      const scope=reacting && pending?{effectId:pending.id,window:pending.window}:{};
      const result=await request(action,{code:room?.code,version:room?.version,...scope,...values});
      if (action==='leave') {
        room=null; selected=null; selectedIndex=-1; target=''; resetCombo();
        save('room',null);
        el('link-fallback').hidden=true;
        history.replaceState(null,'',location.pathname);
      } else {
        receive(result);
        if (values.name) save('name',values.name);
      }
      message('');
      el('reaction-note').textContent='';
      ok=true;
    } catch (error) {
      if (action!=='tick' || !/倒计时尚未结束|对局已更新|没有进行/.test(error.message)) message(error.message,true);
      if (action==='play' && values.card==='nope') el('reaction-note').textContent=error.message;
    } finally {
      busy=false;
      render();
      scheduleSync(ok?undefined:0);
    }
  }

  // With long-polling the server holds 'get' until something changes, so the next poll can start right away.
  // If the server answers 'unchanged' quickly (older backend without long-poll), fall back to timed polling.
  let longPoll=true;
  function scheduleSync(delay) {
    clearTimeout(syncTimer);
    if(!room) return;
    const interval=document.hidden?3500:longPoll?60:room.phase==='nope'?400:activePhase(room.phase)?850:1600;
    syncTimer=setTimeout(()=>void poll(room?.code),delay??interval);
  }

  async function poll(code,restore=false) {
    if (!code || busy || reading) return;
    reading=true;
    try {
      const known=room?.code===code?room.version:undefined;
      const wait=!document.hidden && known!==undefined;
      const started=performance.now();
      const state=await request('get',{code,knownVersion:known,wait},wait?12000:10000);
      if (wait && state.unchanged) longPoll=performance.now()-started>3000;
      if (!busy && (room?.code===code || (restore&&!room))) {
        if (failures>=2) message('');
        if(state.unchanged) failures=0;
        else receive(state);
      }
    } catch (error) {
      if (!busy && (room?.code===code || (restore&&!room))) {
        if (/找不到房间|先加入/.test(error.message)) {
          if (room || !valid(invite)) save('room',null);
          if (room) message(error.message,true);
          room=null;render();
        } else if (++failures>=2) message('正在重新连接房间…',true);
      } else failures++;
    } finally {reading=false;scheduleSync(failures?Math.min(5000,800*failures):undefined);}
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
    if (!activePhase(room.phase) || confirm('确定离开这场对局？')) void mutate('leave');
  });
  el('start').addEventListener('click',()=>void mutate('start'));
  el('end-round').addEventListener('click',()=>{
    if(confirm('结束本局后，所有人回到结算页，可以补人或再来一局。确定结束？')) void mutate('end');
  });
  el('back-to-lobby').addEventListener('click',()=>void mutate('lobby'));
  el('draw').addEventListener('click',()=>void mutate('draw'));
  el('keep').addEventListener('click',()=>void mutate('order',{choice:'keep'}));
  el('swap').addEventListener('click',()=>void mutate('order',{choice:'swap'}));
  el('nope').addEventListener('click',()=>void mutate('play',{card:'nope'}));
  el('placement').addEventListener('input',()=>setPlacement(el('placement').value));
  el('placement-number').addEventListener('change',()=>setPlacement(el('placement-number').value));
  el('place-top').addEventListener('click',()=>setPlacement(1));
  el('place-bottom').addEventListener('click',()=>setPlacement((room?.stock??0)+1));
  el('place').addEventListener('click',()=>{
    setPlacement(el('placement-number').value);
    void mutate('place',{position:placement});
  });
  el('random-place').addEventListener('click',()=>void mutate('place',{position:'random'}));
  el('surrender').addEventListener('click',()=>{
    if(confirm('放弃拆弹后，你将立即出局。确定放弃？')) void mutate('surrender');
  });
  el('combo-mode').addEventListener('click',()=>{
    if(comboMode) resetCombo();
    else comboMode=true;
    renderHand();
  });
  el('combo-target').addEventListener('change',event=>{comboTarget=event.target.value;renderCombo();});
  el('combo-choice').addEventListener('change',event=>{comboChoice=event.target.value;renderCombo();});
  el('combo-play').addEventListener('click',()=>{
    const values={slots:[...comboSlots],target:Number(comboTarget),choice:comboChoice};
    void mutate('combo',values);
  });
  el('exchange-prev').addEventListener('click',()=>selectExchange(exchangeIndex-1));
  el('exchange-next').addEventListener('click',()=>selectExchange(exchangeIndex+1));
  el('exchange-slider').addEventListener('input',event=>selectExchange(Number(event.target.value)-1));
  el('exchange-track').addEventListener('scroll',syncExchangeScroll,{passive:true});
  el('exchange-confirm').addEventListener('click',()=>{
    if(!exchangeCard || !room.exchange.includes(exchangeCard)) {message('请重新选择要兑换的牌。',true);return;}
    void mutate('combo',{slots:[...comboSlots],choice:exchangeCard});
  });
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
  document.addEventListener('visibilitychange',()=>scheduleSync(0));
  window.addEventListener('focus',()=>scheduleSync(0));
  setInterval(clock,250);
})();
