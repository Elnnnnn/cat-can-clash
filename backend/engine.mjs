export const TACTICS = ['order','bottom','reverse','choose','bury','trade'];
export const REACTIONS = ['cool','relay','heat'];
const cardPool = [...TACTICS,...REACTIONS,'cool','cool','relay'];
const cardNames = {order:'调序',bottom:'绕底',reverse:'折返',choose:'点名',bury:'沉底',trade:'交换',
  cool:'冷却',relay:'转接',heat:'加压',spark:'爆弹',flare:'高压爆弹'};

export class GameError extends Error {}
const fail = (message) => { throw new GameError(message); };
const pick = (items) => items[Math.floor(Math.random()*items.length)];
const freshPlayer = (name,guest) => ({name,guest,left:false,life:2,hand:[]});
const present = (player) => player && !player.left;
const alive = (player) => present(player) && player.life>0;

function shuffle(items) {
  for (let i=items.length-1; i>0; i--) {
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
  const state = {code,host:0,phase:'lobby',version:1,players:[freshPlayer(name,guest)],history:[]};
  note(state,name+' 创建了房间。');
  return state;
}

function step(state,current,offset) {
  const size=state.players.length;
  return (current+offset*state.direction+size)%size;
}

function nextLive(state,current) {
  for (let distance=1; distance<=state.players.length; distance++) {
    const index=step(state,current,distance);
    if (alive(state.players[index])) return index;
  }
  return null;
}

function beginTurn(state,actor,now) {
  Object.assign(state,{phase:'turn',actor,deadline:now+30000,used:false,looking:false,target:null,crisis:null});
}

function advance(state,now) {
  const target=alive(state.players[state.target]) ? state.target : nextLive(state,state.actor);
  if (state.players.filter(alive).length<=1) {
    const winner=state.players.findIndex(alive);
    Object.assign(state,{phase:'finished',winner:winner<0?null:winner,actor:null,deadline:null,crisis:null,looking:false});
    if (winner>=0) note(state,state.players[winner].name+' 成为最后的幸存者。');
    return;
  }
  beginTurn(state,target,now);
}

function start(state,now) {
  const seats=state.players.flatMap((player,index)=>present(player)?[index]:[]);
  if (seats.length<2) fail('至少需要两名玩家');
  for (const player of state.players) if (present(player)) {
    player.life=2;
    player.hand=shuffle(['cool',pick(TACTICS),pick(TACTICS),pick(REACTIONS)]);
  }
  const deck=[];
  for (let i=0;i<seats.length*5+4;i++) deck.push(pick(cardPool));
  for (let i=0;i<seats.length*3+2;i++) deck.push(i%3===0?'flare':'spark');
  Object.assign(state,{deck:shuffle(deck),direction:1,winner:null,history:[]});
  beginTurn(state,pick(seats),now);
  note(state,'对局开始，每位玩家有 2 点生命。');
}

function draw(state,now,bottom=false) {
  const actor=state.players[state.actor];
  const card=bottom?state.deck.pop():state.deck.shift();
  if (!card || card==='spark' || card==='flare') {
    const pressure=card==='spark'?1:2;
    const duration=card?15000:10000;
    state.phase='crisis';
    state.looking=false;
    state.crisis={holder:state.actor,pressure,hops:0,heated:[]};
    state.deadline=now+duration;
    note(state,actor.name+' 触发了'+(card ? cardNames[card] : '空牌堆爆弹')+'，威力 '+pressure+'。');
    return;
  }
  if (actor.hand.length<7) {
    actor.hand.push(card);
    note(state,actor.name+(bottom?' 从底部抽了一张功能牌。':' 抽了一张功能牌。'));
  } else note(state,actor.name+' 手牌已满，抽到的功能牌进入弃牌。');
  advance(state,now);
}

function react(state,player,index,card,now) {
  const crisis=state.crisis;
  if (card==='relay' && (crisis.holder!==index || crisis.hops>=2)) fail('只有当前持有者可以转接，每次危机最多两次');
  if (card==='heat' && (crisis.holder===index || crisis.pressure>=3 || crisis.heated.includes(index))) {
    fail('你现在无法加压');
  }
  if (!REACTIONS.includes(card)) fail('引线阶段只能打出反应牌');
  player.hand.splice(player.hand.indexOf(card),1);
  if (card==='cool') {
    crisis.pressure--;
    note(state,player.name+' 打出冷却，威力降至 '+crisis.pressure+'。');
    if (crisis.pressure===0) advance(state,now);
  } else if (card==='relay') {
    crisis.holder=nextLive(state,index);
    crisis.hops++;
    note(state,player.name+' 把引线转给了 '+state.players[crisis.holder].name+'。');
  } else {
    crisis.pressure++;
    crisis.heated.push(index);
    note(state,player.name+' 加压，威力升至 '+crisis.pressure+'。');
  }
}

function play(state,player,index,input,now) {
  const card=input.card;
  if (!player.hand.includes(card)) fail('你的手里没有这张牌');
  if (state.phase==='crisis') return react(state,player,index,card,now);
  if (state.actor!==index || state.used || state.looking) fail('当前无法打出战术牌');
  if (!TACTICS.includes(card)) fail('这张牌只能在引线倒计时中使用');
  if (['order','bury'].includes(card) && state.deck.length<2) fail('牌堆至少需要两张牌');
  if (card==='bottom' && state.deck.length===0) fail('牌堆已经抽空');
  const target=state.players[input.target];
  if (['trade','choose'].includes(card) && (!alive(target) || input.target===index)) fail('请选择一位其他存活玩家');
  if (card==='trade' && (!target.hand.length || player.hand.length<2)) fail('双方至少需要各有一张可交换的手牌');
  player.hand.splice(player.hand.indexOf(card),1);
  state.used=true;
  note(state,player.name+' 打出了'+cardNames[card]+'。');
  if (card==='order') {
    state.looking=true;
  } else if (card==='bottom') {
    draw(state,now,true);
  } else if (card==='reverse') {
    state.direction*=-1;
  } else if (card==='choose') {
    state.target=input.target;
    note(state,'下一回合交给 '+target.name+'。');
  } else if (card==='bury') {
    state.deck.push(state.deck.shift());
  } else if (card==='trade') {
    const ownIndex=Math.floor(Math.random()*player.hand.length);
    const otherIndex=Math.floor(Math.random()*target.hand.length);
    [player.hand[ownIndex],target.hand[otherIndex]]=[target.hand[otherIndex],player.hand[ownIndex]];
  }
}

function settle(state,now) {
  if (state.phase==='turn') {
    note(state,state.players[state.actor].name+' 超时，自动抽牌。');
    draw(state,now);
    return;
  }
  const player=state.players[state.crisis.holder];
  player.life=Math.max(0,player.life-state.crisis.pressure);
  note(state,player.name+' 被爆弹击中'+(player.life?'，剩余 '+player.life+' 点生命。':'，出局。'));
  advance(state,now);
}

export function change(state,guest,input,now) {
  const {action}=input;
  let index=state.players.findIndex((p)=>present(p) && p.guest===guest);
  if (action==='join') {
    if (index>=0) return {unchanged:true,index};
    if (state.phase!=='lobby') fail('游戏已经开始，请等待下一场');
    if (state.players.some((p)=>present(p)&&p.name.toLowerCase()===input.name.toLowerCase())) fail('这个昵称已被使用');
    index=state.players.findIndex((p)=>p.left);
    if (index<0) index=state.players.length;
    if (index>=15) fail('房间已满（最多 15 人）');
    state.players[index]=freshPlayer(input.name,guest);
    note(state,input.name+' 加入了房间。');
  } else {
    if (index<0) fail('请先加入这个房间');
    const player=state.players[index];
    if (action==='get') return {unchanged:true,index};
    if (action==='leave') {
      player.left=true;
      note(state,player.name+' 离开了房间。');
      if (state.host===index) state.host=state.players.findIndex(present);
      if (state.host<0) return {deleted:true};
      if (state.phase==='turn' || state.phase==='crisis') {
        if (state.phase==='crisis' && state.crisis.holder===index) state.crisis.holder=nextLive(state,index);
        if (state.players.filter(alive).length<=1 || (state.phase==='turn' && state.actor===index)) advance(state,now);
      }
    } else if (action==='start') {
      if (state.host!==index || !['lobby','finished'].includes(state.phase)) fail('只有房主可以开局');
      start(state,now);
    } else {
      if (!['turn','crisis'].includes(state.phase)) fail('当前没有进行中的对局');
      if (input.version!==state.version) fail('对局已更新，请重试');
      if (action==='tick') {
        if (now<state.deadline) fail('倒计时尚未结束');
        settle(state,now);
      } else {
        if (!alive(player) || now>=state.deadline) fail('当前无法操作');
        if (action==='play') play(state,player,index,input,now);
        else {
          if (state.phase!=='turn' || state.actor!==index) fail('请等待你的回合');
          if (action==='order') {
            if (!state.looking || !['keep','swap'].includes(input.choice)) fail('当前无法调整顺序');
            if (input.choice==='swap') [state.deck[0],state.deck[1]]=[state.deck[1],state.deck[0]];
            state.looking=false;
          } else if (action==='draw') {
            if (state.looking) fail('请先确认牌的顺序');
            draw(state,now);
          } else fail('请求无效');
        }
      }
    }
  }
  state.version++;
  return {index,left:action==='leave'};
}

export function view(state,index,now) {
  const {players,deck,crisis,looking,...shared}=state;
  const actor=players[index];
  return {...shared, you:index, hand:actor.hand, stock:deck?.length??0, serverTime:now,
    peek:looking && state.actor===index?deck.slice(0,2):[],
    crisis:crisis?{holder:crisis.holder,pressure:crisis.pressure,hops:crisis.hops,heated:crisis.heated.includes(index)}:null,
    players:players.map((p)=>({name:p.name,life:p.life,left:p.left,cards:p.hand.length}))};
}
