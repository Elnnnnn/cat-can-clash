(() => {
  'use strict';
  const endpoint = 'https://yytyntrgqkddfsliooke.supabase.co/functions/v1/exploding-kitten-room';
  const el = (id) => document.getElementById(id);
  const cans = Array.from(document.querySelectorAll('.room-can'));
  const tools = Array.from(document.querySelectorAll('.room-tool'));
  const inviteCode = new URL(location.href).searchParams.get('room')?.toUpperCase();
  const prompts = {scan:'挑一罐查看，随后再决定开哪罐。',swap:'挑一罐换掉，随后再开罐。',shield:'选择要用护盾打开的罐头。'};
  const tiles = {fish:['🐟','鱼罐','获得 1 条鱼'],chili:['🌶️','辣椒罐','扣 1 点生命'],empty:['🫙','空罐','没有收获']};
  const validCode = (code) => /^[0-9A-F]{16}$/.test(code ?? '');
  const displayCode = (code) => code.match(/.{4}/g).join('-');
  const normalizeCode = (code) => code.replace(/[\s-]/g,'').toUpperCase();

  function read(key) { try { return localStorage.getItem('ek-'+key); } catch { return null; } }
  function save(key,value) {
    try {
      if (value === null) localStorage.removeItem('ek-'+key);
      else localStorage.setItem('ek-'+key,value);
    } catch {}
  }

  let token = read('guest');
  if (!/^[0-9a-f]{64}$/.test(token ?? '')) {
    token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2,'0')).join('');
    save('guest',token);
  }
  let room = null;
  let busy = false;
  let reading = false;
  let online = true;
  let mode = null;
  let deadlineAt = 0;
  let timeoutRetryAt = 0;
  let pollFailures = 0;
  let flash = '';

  function message(text, error = false) {
    el('online-message').textContent = text;
    el('online-message').dataset.error = String(error);
  }

  async function call(action, values = {}) {
    const response = await fetch(endpoint,{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action,token,...values}),
      signal:AbortSignal.timeout(9500)
    });
    const result = await response.json();
    if (result.error) throw new Error(result.error);
    if (!response.ok || !result) throw new Error('房间服务暂时不可用');
    return result;
  }

  function inviteLink() {
    const url = new URL(location.href);
    url.search = '';
    url.hash = '';
    url.searchParams.set('room',room.code);
    return url.href;
  }

  function accept(data, measuredAt) {
    if (!data?.code) return;
    if (room?.code === data.code && data.version < room.version) return;
    if (!room || data.version !== room.version) mode = null;
    deadlineAt = data.deadline ? measuredAt+Date.parse(data.deadline)-Date.parse(data.serverTime) : 0;
    room = data;
    save('room',data.code);
    pollFailures = 0;
    render();
  }

  function render() {
    const code = room?.code;
    el('room-entry').hidden = Boolean(code);
    el('room-game').hidden = !code;
    for (const button of el('room-form').querySelectorAll('button')) button.disabled = busy;
    if (!code) return;

    const playing = room.phase === 'playing';
    const finished = room.phase === 'finished';
    const yours = playing && room.turn === room.you;
    const active = room.players.filter((p) => !p.left).length;
    const host = room.host === room.you;
    el('room-code').textContent = displayCode(code);
    el('player-count').textContent = active+' / 15 人';
    el('room-phase').textContent = playing ? (yours ? '轮到你' : '轮到 '+room.players[room.turn].name) : finished ? '本局结束' : '等待玩家';
    el('room-status').textContent = playing
      ? (yours ? (prompts[mode] ?? '开一个罐头，或先用道具。') : '正在等待 '+room.players[room.turn].name+' 操作。')
      : finished ? (room.winner === null ? '本局平手。' : room.winner === room.you ? '你赢了！' : room.players[room.winner].name+' 赢了！')
      : (active < 2 ? '复制邀请链接给朋友。至少两人到齐即可开局。' : '玩家已到齐，房主可以开始。');
    el('room-controls').hidden = !playing;
    el('start-room').hidden = playing || !host;
    el('start-room').disabled = active < 2 || busy;
    el('start-room').textContent = finished ? '再来一局' : '开始游戏';
    el('leave-room').disabled = busy;

    for (const [index,button] of cans.entries()) {
      const type = room.board[index];
      const [icon,title,hint] = tiles[type] ?? ['🥫','罐头 '+(index+1),'待开启'];
      button.className = 'can room-can '+(!type ? 'empty' : type === 'chili' ? 'danger' : tiles[type] ? 'safe' : '');
      button.disabled = !yours || !type || busy || Date.now() >= deadlineAt;
      button.innerHTML = '<span class="can-icon" aria-hidden="true">'+icon+'</span><b>'+title+'</b><small>'+hint+'</small>';
    }
    for (const button of tools) {
      const key = button.dataset.tool;
      const count = room.tools[key];
      button.disabled = !yours || busy || room.used || count === 0 || Date.now() >= deadlineAt || (key === 'swap' && room.stock === 0);
      button.setAttribute('aria-pressed',String(mode === key));
      button.querySelector('span').textContent = '剩余 '+count+' 次';
    }

    el('roster').replaceChildren(...room.players.flatMap((participant,index) => {
      if (participant.left && !playing) return [];
      const card = document.createElement('div');
      card.className = 'player'+(room.turn === index ? ' active' : '')+(participant.left || !participant.life ? ' out' : '');
      const name = document.createElement('strong');
      name.textContent = participant.name+(index === room.you ? ' · 你' : '')+(index === room.host ? ' · 房主' : '');
      const score = document.createElement('div');
      score.className = 'meter';
      const fish = document.createElement('span');
      fish.className = 'fish';
      fish.textContent = '🐟 '+participant.fish+'/5';
      const hearts = document.createElement('span');
      hearts.className = 'hearts';
      hearts.textContent = participant.left ? '已退出' : participant.life === 0 ? '已出局' : '♥'.repeat(participant.life)+'♡'.repeat(3-participant.life);
      hearts.setAttribute('aria-label',participant.left ? '已退出' : '生命值 '+participant.life+'/3');
      score.append(fish,hearts);
      card.append(name,score);
      return [card];
    }));
    el('room-history').replaceChildren(...room.history.map((entry) => {
      const line = document.createElement('li');
      line.textContent = entry;
      return line;
    }));
    updateClock();
  }

  function updateClock() {
    if (room?.phase !== 'playing') {
      el('room-counter').textContent = '';
      return;
    }
    const remaining = Math.max(0,Math.ceil((deadlineAt-Date.now())/1000));
    el('room-counter').textContent = '库存 '+room.stock+' 罐 · '+remaining+' 秒';
    if (remaining === 0 && !busy && !reading && online && Date.now() >= timeoutRetryAt) {
      timeoutRetryAt = Date.now()+2000;
      void mutate('timeout',{version:room.version});
    }
  }

  async function mutate(action, values = {}) {
    if (busy) return;
    busy = true;
    render();
    try {
      const result = await call(action,{code:room?.code,...values});
      if (action === 'leave') {
        room = null;
        mode = null;
        save('room',null);
        el('invite-fallback').hidden = true;
        history.replaceState(null,'',location.pathname);
      } else {
        accept(result,Date.now());
        if (values.name) save('name',values.name);
      }
      flash = '';
      message('');
    } catch (error) {
      mode = null;
      if (action !== 'timeout' || !/已更新|未超时|没有进行/.test(error.message)) message(error.message,true);
    } finally {
      busy = false;
      render();
    }
  }

  async function poll(code, restoring = false) {
    if (reading || busy || !online || !code) return;
    reading = true;
    try {
      const state = await call('get',{code});
      if (!busy && (room?.code === code || (restoring && !room))) {
        accept(state,Date.now());
        if (flash === 'connection') { flash = ''; message(''); }
      }
    } catch (error) {
      if (!busy && (room?.code === code || (restoring && !room))) {
        if (/找不到房间|先加入/.test(error.message)) {
          if (room) message(error.message,true);
          room = null;
          save('room',null);
          render();
        } else if (++pollFailures >= 2) {
          flash = 'connection';
          message('暂时连不上房间，正在重连…',true);
        }
      }
    } finally {
      reading = false;
    }
  }

  el('room-form').addEventListener('submit',(event) => {
    event.preventDefault();
    const action = event.submitter?.value ?? 'join';
    const code = normalizeCode(el('invite-code').value);
    const name = el('guest-name').value.trim();
    if (!name) { message('请输入昵称。',true); return; }
    if (action === 'join' && !validCode(code)) { message('请输入有效的 16 位房间码。',true); return; }
    void mutate(action,{code,name});
  });
  el('copy-invite').addEventListener('click',async () => {
    const link = inviteLink();
    try { await navigator.clipboard.writeText(link); message('邀请链接已复制。'); }
    catch {
      const fallback = el('invite-fallback');
      fallback.value = link;
      fallback.hidden = false;
      fallback.select();
    }
  });
  el('leave-room').addEventListener('click',() => {
    if (room.phase !== 'playing' || window.confirm('退出会让你离开本局。确定退出？')) void mutate('leave');
  });
  el('start-room').addEventListener('click',() => { void mutate('start'); });
  for (const button of tools) button.addEventListener('click',() => {
    mode = mode === button.dataset.tool ? null : button.dataset.tool;
    render();
  });
  for (const button of cans) button.addEventListener('click',() => {
    void mutate('move',{slot:Number(button.dataset.slot),tool:mode ?? 'open',version:room.version});
  });
  function switchMode(isOnline) {
    online = isOnline;
    el('online-game').hidden = !isOnline;
    el('solo-game').hidden = isOnline;
    el('reset').hidden = isOnline;
    el('online-mode').setAttribute('aria-pressed',String(isOnline));
    el('solo-mode').setAttribute('aria-pressed',String(!isOnline));
    if (isOnline) void poll(room?.code ?? restoreCode,true);
  }
  el('online-mode').addEventListener('click',() => switchMode(true));
  el('solo-mode').addEventListener('click',() => switchMode(false));
  el('guest-name').value = read('name') ?? '';
  if (validCode(inviteCode)) el('invite-code').value = displayCode(inviteCode);
  const restoreCode = validCode(inviteCode) ? inviteCode : read('room');
  if (validCode(restoreCode)) void poll(restoreCode,true);
  setInterval(() => { if (room) void poll(room.code); },2400);
  setInterval(updateClock,250);
})();
