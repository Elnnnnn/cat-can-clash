export const TACTICS=['order','bottom','reverse','choose','bury','trade','skip','attack'];
export const CATS=['lamp','scarf','box','bell','umbrella'];
const FUNCTIONS=[...TACTICS,'nope'];
const CARDS=[...FUNCTIONS,'defuse',...CATS,'wild'];
const names={order:'调序',bottom:'绕底',reverse:'折返',choose:'点名',bury:'沉底',trade:'交换',skip:'跳过',
  attack:'攻击',nope:'否决',defuse:'拆弹',lamp:'夜灯猫',scarf:'围巾猫',box:'纸箱猫',bell:'铃铛猫',umbrella:'伞猫',wild:'万能猫'};
const NOPE_MS=6500, PLACEMENT_MS=20000;
export class GameError extends Error {}
const fail=(message)=>{throw new GameError(message);};
const pick=(items)=>items[Math.floor(Math.random()*items.length)];
const present=(player)=>player && !player.left;
const alive=(player)=>present(player) && player.life>0;
const freshPlayer=(name,guest)=>({name,guest,left:false,life:1,hand:[]});

function shuffle(items) {
  for(let i=items.length-1;i>0;i--) {
    const j=Math.floor(Math.random()*(i+1));
    [items[i],items[j]]=[items[j],items[i]];
  }
  return items;
}
function note(state,line) {
  state.history.unshift(line);
  state.history.length=Math.min(9,state.history.length);
}
export function lobby(code,guest,name) {
  return {code,host:0,phase:'lobby',version:1,players:[freshPlayer(name,guest)],history:[name+' 创建了房间。']};
}
function nextLive(state,current) {
  const size=state.players.length;
  for(let distance=1;distance<=size;distance++) {
    const index=(current+distance*state.direction+size)%size;
    if(alive(state.players[index])) return index;
  }
  return null;
}
function beginTurn(state,actor,remaining=1,attacked=false,target=null) {
  Object.assign(state,{phase:'turn',actor,deadline:null,remaining,attacked,target,looking:false,pending:null});
}
function advance(state,allowSame=true) {
  const survivors=state.players.flatMap((player,index)=>alive(player)?[index]:[]);
  if(survivors.length<=1) {
    const winner=survivors[0]??null;
    Object.assign(state,{phase:'finished',winner,actor:null,deadline:null,looking:false,pending:null});
    if(winner!==null) note(state,state.players[winner].name+' 成为最后的幸存者。');
    return;
  }
  if(allowSame && alive(state.players[state.actor]) && state.remaining>1) {
    beginTurn(state,state.actor,state.remaining-1,state.attacked,state.target);
    return;
  }
  const next=alive(state.players[state.target]) && state.target!==state.actor?state.target:nextLive(state,state.actor);
  beginTurn(state,next);
}
function start(state) {
  const seats=state.players.flatMap((p,i)=>present(p)?[i]:[]);
  if(seats.length<2) fail('至少需要两名玩家');
  const functions=shuffle(Array.from({length:Math.ceil(seats.length*9/FUNCTIONS.length)*FUNCTIONS.length},(_,i)=>FUNCTIONS[i%FUNCTIONS.length]));
  for(const seat of seats) {
    const p=state.players[seat];
    p.life=1;
    p.hand=['defuse',...functions.splice(0,5)];
  }
  const copies=Math.max(3,Math.ceil(seats.length*1.35));
  const catDeck=CATS.flatMap(card=>Array(copies).fill(card));
  const deck=shuffle([...functions,...catDeck,...Array(Math.ceil(seats.length/3)).fill('wild'),
    'defuse','defuse',...Array(seats.length-1).fill('spark')]);
  Object.assign(state,{deck,direction:1,winner:null,history:[]});
  beginTurn(state,pick(seats));
  note(state,'对局开始，每人 1 条命、1 张拆弹和 5 张功能牌。');
}
function lose(state) {
  const player=state.players[state.actor];
  player.life=0;
  player.hand=[];
  note(state,player.name+' 被爆炸猫淘汰了。');
  advance(state,false);
}
function draw(state,now,bottom=false) {
  const player=state.players[state.actor];
  const card=bottom?state.deck.pop():state.deck.shift();
  if(!card) {
    note(state,'牌堆已空。');
    advance(state);
  } else if(card==='spark') {
    note(state,player.name+' 摸到了爆炸猫。');
    if(!player.hand.includes('defuse')) { lose(state); return; }
    Object.assign(state,{phase:'defuse',looking:false,deadline:now+PLACEMENT_MS});
  } else {
    player.hand.push(card);
    note(state,player.name+(bottom?' 从牌堆底摸了一张牌。':' 摸了一张牌。'));
    advance(state);
  }
}
function place(state,position) {
  const hand=state.players[state.actor].hand;
  if(!hand.includes('defuse')) fail('你的手里没有拆弹牌');
  if(!Number.isInteger(position) || position<1 || position>state.deck.length+1) fail('请选择有效的放回位置');
  hand.splice(hand.indexOf('defuse'),1);
  state.deck.splice(position-1,0,'spark');
  note(state,state.players[state.actor].name+' 拆除了爆炸猫并把它秘密放回牌堆。');
  advance(state);
}
function legalCats(cards) {
  if(![2,3,5].includes(cards.length) || cards.some(card=>!CATS.includes(card) && card!=='wild')) return false;
  const ordinary=cards.filter(card=>card!=='wild');
  const types=new Set(ordinary).size;
  return cards.length===5?new Set(cards).size===5:types<=1;
}
function choices(deck) {
  return CARDS.filter(card=>deck.includes(card));
}
function targetPlayer(state,index,target) {
  if(index===target || !alive(state.players[target])) fail('请选择一位其他存活玩家');
  return state.players[target];
}
function queue(state,effect,now) {
  state.pending={...effect,id:state.version+1,count:0,lastActor:state.actor,passes:[]};
  state.phase='nope';
  state.deadline=now+NOPE_MS;
}
function effectId(state) {
  return state.pending.id??state.version-state.pending.count;
}
function finishPassedWindow(state,now) {
  const {lastActor=state.actor,passes=[]}=state.pending;
  if(state.players.every((player,index)=>!alive(player)||index===lastActor||passes.includes(index))) resolve(state,now);
}
function play(state,player,index,input,now) {
  const card=input.card;
  if(!player.hand.includes(card)) fail('你的手里没有这张牌');
  if(state.phase==='nope') {
    if(card!=='nope') fail('当前正在等待否决');
    if(state.pending.passes?.includes(index)) fail('你已经选了「不响应」，这一轮不能再否决。');
    if(Number.isInteger(input.window) && (state.pending.count-input.window)%2!==0) {
      const first=state.players[state.pending.lastActor]?.name??'有人';
      fail(state.pending.count%2?first+' 比你先否决了这张牌，效果已经被取消。否决牌还在你手里，没有用掉。'
        :first+' 已经先反制了那张否决，效果恢复生效。否决牌还在你手里，没有用掉。');
    }
    player.hand.splice(player.hand.indexOf(card),1);
    state.pending.id=effectId(state);
    state.pending.count++;
    state.pending.lastActor=index;
    state.pending.passes=[];
    state.deadline=now+NOPE_MS;
    note(state,player.name+(state.pending.count%2?' 打出否决。':' 打出否决，反制了上一张否决。'));
    return;
  }
  if(state.phase!=='turn' || state.actor!==index || state.looking) fail('当前无法出这张牌');
  if(!TACTICS.includes(card)) fail('这张牌有专门的使用时机');
  if(['order','bury'].includes(card) && state.deck.length<2) fail('牌堆至少需要两张牌');
  if(card==='bottom' && !state.deck.length) fail('牌堆已空');
  if(['trade','choose'].includes(card)) {
    const target=targetPlayer(state,index,input.target);
    if(card==='trade' && (!target.hand.length || player.hand.length<2)) fail('双方都需要有一张可交换的牌');
  }
  player.hand.splice(player.hand.indexOf(card),1);
  if(card==='attack') {
    const next=nextLive(state,index);
    note(state,player.name+' 打出了攻击，'+state.players[next].name+' 将连续行动 '+(2+(state.attacked?state.remaining:0))+' 回合（待结算）。');
  } else if(['trade','choose'].includes(card)) note(state,player.name+' 对 '+state.players[input.target].name+' 打出了'+names[card]+'。');
  else note(state,player.name+' 打出了'+names[card]+'。');
  queue(state,{card,target:input.target},now);
}
function combo(state,player,index,input,now) {
  if(state.phase!=='turn' || state.actor!==index || state.looking) fail('请在本回合摸牌前使用组合');
  const slots=input.slots;
  if(!Array.isArray(slots) || ![2,3,5].includes(slots.length) || new Set(slots).size!==slots.length
    || slots.some(slot=>!Number.isInteger(slot) || slot<0 || slot>=player.hand.length)) fail('请选择有效的手牌');
  if(!legalCats(slots.map(slot=>player.hand[slot]))) fail('两张或三张需要同种猫，五张需要五种不同猫');
  if(slots.length===5) {
    if(!choices(state.deck).includes(input.choice)) fail('这张牌无法兑换');
  } else {
    targetPlayer(state,index,input.target);
    if(slots.length===3 && !CARDS.includes(input.choice)) fail('请指定要拿的牌名');
  }
  for(const slot of [...slots].sort((a,b)=>b-a)) player.hand.splice(slot,1);
  note(state,player.name+(slots.length===5?' 打出了五种猫兑换。':' 对 '+state.players[input.target].name+' 打出了 '+slots.length+' 张猫猫卡组合。'));
  queue(state,{card:'combo',size:slots.length,target:input.target,choice:input.choice},now);
}
function resolveCombo(state,effect) {
  const owner=state.players[state.actor];
  if(effect.size===5) {
    const positions=state.deck.flatMap((card,index)=>card===effect.choice?[index]:[]);
    if(positions.length && effect.choice!=='spark') owner.hand.push(state.deck.splice(pick(positions),1)[0]);
    note(state,owner.name+' 完成了五种猫兑换，仍需正常摸牌。');
    return;
  }
  const other=state.players[effect.target];
  if(!alive(other) || !other.hand.length) return;
  const index=effect.size===2?Math.floor(Math.random()*other.hand.length):other.hand.indexOf(effect.choice);
  if(index>=0) {
    owner.hand.push(other.hand.splice(index,1)[0]);
    note(state,owner.name+' 拿走了 '+other.name+' 的一张牌。');
  } else note(state,other.name+' 没有指定的牌。');
}
function resolve(state,now) {
  const effect=state.pending;
  const {card,count,target}=effect;
  const owner=state.players[state.actor];
  Object.assign(state,{phase:'turn',pending:null,deadline:null});
  if(count%2) {note(state,'该效果被否决。');return;}
  if(card==='skip') {advance(state);return;}
  if(card==='attack') {
    const next=nextLive(state,state.actor);
    const turns=2+(state.attacked?state.remaining:0);
    note(state,state.players[next].name+' 要连续行动 '+turns+' 回合。');
    beginTurn(state,next,turns,true);
    return;
  }
  if(card==='bottom') {draw(state,now,true);return;}
  if(card==='order') state.looking=true;
  if(card==='reverse') state.direction*=-1;
  if(card==='choose' && alive(state.players[target])) state.target=target;
  if(card==='bury') state.deck.push(state.deck.shift());
  if(card==='trade' && alive(state.players[target]) && owner.hand.length && state.players[target].hand.length) {
    const other=state.players[target];
    const a=Math.floor(Math.random()*owner.hand.length), b=Math.floor(Math.random()*other.hand.length);
    [owner.hand[a],other.hand[b]]=[other.hand[b],owner.hand[a]];
  }
  if(card==='combo') resolveCombo(state,effect);
}
function activeAction(state,index,input,now) {
  const {action}=input;
  if(!['turn','nope','defuse'].includes(state.phase)) fail('当前没有进行中的对局');
  const reaction=action==='pass' || (action==='play' && input.card==='nope');
  if(reaction && Number.isInteger(input.effectId)) {
    if(state.phase!=='nope' || input.effectId!==effectId(state))
      fail(action==='pass'?'这张牌已经结算了。':'来不及了，这张牌已经结算。否决牌还在你手里，没有用掉。');
    if(action==='pass' && input.window!==state.pending.count) fail('有人刚打出否决，局面变了。请重新选择：否决，或不响应。');
  } else if(input.version!==state.version) fail('对局已更新，请重试');
  const timed=state.phase!=='turn';
  if(action==='tick') {
    if(!timed) fail('普通回合无需计时');
    if(now<state.deadline) fail('倒计时尚未结束');
    if(state.phase==='nope') resolve(state,now);
    else place(state,Math.floor(Math.random()*(state.deck.length+1))+1);
    return;
  }
  const player=state.players[index];
  if(!alive(player)) fail('当前无法操作');
  if(timed && now>=state.deadline) fail(reaction?'来不及了，响应时间已到。'+(action==='play'?'否决牌还在你手里，没有用掉。':''):'时间已到，当前无法操作。');
  if(action==='pass') {
    if(state.phase!=='nope' || !Number.isInteger(input.effectId)) fail('当前没有需要响应的牌');
    const pending=state.pending;
    pending.id=effectId(state);
    pending.passes??=[];
    if(!pending.passes.includes(index)) pending.passes.push(index);
    finishPassedWindow(state,now);
    return;
  }
  if(action==='play') {play(state,player,index,input,now);return;}
  if(state.actor!==index) fail('请等待你的回合');
  if(state.phase==='defuse') {
    if(action==='place') place(state,input.position==='random'?Math.floor(Math.random()*(state.deck.length+1))+1:input.position);
    else if(action==='surrender') lose(state);
    else fail('请先处理爆炸猫');
    return;
  }
  if(state.phase!=='turn') fail('当前正在等待否决');
  if(action==='combo') combo(state,player,index,input,now);
  else if(action==='order') {
    if(!state.looking || !['keep','swap'].includes(input.choice)) fail('当前无法调整顺序');
    if(input.choice==='swap') [state.deck[0],state.deck[1]]=[state.deck[1],state.deck[0]];
    state.looking=false;
  } else if(action==='draw') {
    if(state.looking) fail('请先确认牌的顺序');
    draw(state,now);
  } else fail('请求无效');
}
export function change(state,guest,input,now) {
  const {action}=input;
  let index=state.players.findIndex(p=>present(p) && p.guest===guest);
  if(action==='join') {
    if(index>=0) return {unchanged:true,index};
    if(!['lobby','finished'].includes(state.phase)) fail('对局进行中，请等这一局结束后再加入');
    if(state.players.some(p=>present(p)&&p.name.toLowerCase()===input.name.toLowerCase())) fail('这个昵称已被使用');
    // after a finished round, keep the winner's seat so the result screen still names the right player
    index=state.players.findIndex((p,i)=>p.left && !(state.phase==='finished' && i===state.winner));
    if(index<0) index=state.players.length;
    if(index>=15) fail('房间已满（最多 15 人）');
    state.players[index]=freshPlayer(input.name,guest);
    note(state,input.name+' 加入了房间'+(state.phase==='finished'?'，将参加下一局。':'。'));
  } else {
    if(index<0) fail('请先加入这个房间');
    if(action==='get') return {unchanged:true,index};
    if(action==='leave') {
      const player=state.players[index];
      player.left=true;
      player.hand=[];
      note(state,player.name+' 离开了房间。');
      if(state.host===index) state.host=state.players.findIndex(present);
      if(state.host<0) return {deleted:true};
      if(['turn','nope','defuse'].includes(state.phase) &&
        (state.actor===index || state.players.filter(alive).length<=1)) advance(state,false);
      else if(state.phase==='nope') finishPassedWindow(state,now);
    } else if(action==='start') {
      if(state.host!==index || !['lobby','finished'].includes(state.phase)) fail('只有房主可以开局');
      start(state);
    } else if(action==='end') {
      if(state.host!==index || !['turn','nope','defuse'].includes(state.phase)) fail('只有房主可以在对局中结束本局');
      Object.assign(state,{phase:'finished',winner:null,actor:null,deadline:null,pending:null,looking:false});
      note(state,'房主结束了本局。');
    } else if(action==='lobby') {
      if(state.host!==index || state.phase!=='finished') fail('只有房主可以在结算后返回大厅');
      for(const player of state.players) {player.hand=[];player.life=1;}
      Object.assign(state,{phase:'lobby',winner:null,actor:null,deadline:null,pending:null,looking:false,deck:[],remaining:1,attacked:false,target:null});
      note(state,'房主回到大厅，朋友可以继续加入。');
    } else activeAction(state,index,input,now);
  }
  state.version++;
  return {index,left:action==='leave'};
}
export function view(state,index,now) {
  const {players,deck,pending,looking,target,...shared}=state;
  const actor=players[index];
  const own=state.actor===index && state.phase==='turn' && alive(actor);
  const ordinary=new Set(actor.hand.filter(card=>CATS.includes(card)));
  const wild=actor.hand.includes('wild');
  const pendingTarget=pending?.card==='attack'?nextLive(state,state.actor):pending?.target;
  return {...shared,deadline:state.phase==='turn'?null:state.deadline,you:index,hand:actor.hand,stock:deck?.length??0,serverTime:now,
    peek:own && looking?deck.slice(0,2):[],
    exchange:own && !looking && ordinary.size+(wild?1:0)>=5?choices(deck):[],
    pending:pending?{id:effectId(state),window:pending.count,name:pending.card==='combo'?pending.size+' 张猫猫卡组合':names[pending.card],
      canceled:pending.count%2===1,target:alive(players[pendingTarget])?pendingTarget:null,
      rounds:pending.card==='attack'?2+(state.attacked?state.remaining:0):null,
      passed:pending.passes?.includes(index)??false,canPass:index!==(pending.lastActor??state.actor)}:null,
    players:players.map(p=>({name:p.name,life:p.life,left:p.left,cards:p.hand.length}))};
}
