import { change, GameError, lobby, view } from './engine.mjs';

const origin = 'https://elnnnnn.github.io';
const url = Deno.env.get('SUPABASE_URL');
const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const headers = {
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type',
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json; charset=utf-8',
  'Vary': 'Origin'
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body),{status,headers});
const sleep = (ms: number) => new Promise(resolve=>setTimeout(resolve,ms));
// Long-poll: hold a 'get' until the room version changes, checking Postgres (cheap version-only query) every CHECK_MS.
const HOLD_MS = 7000, CHECK_MS = 250;
const hex = (bytes: Uint8Array) => Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');

async function database(operation: string, code: string, state: unknown = null, version: number | null = null) {
  const response = await fetch(url+'/rest/v1/rpc/fuse_cat_deck_room',{
    method:'POST', headers:{apikey:key!,Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify({operation,room_code:code,room_state:state,expected_version:version})
  });
  let result;
  try { result = await response.json(); } catch { throw new Error('Database response '+response.status); }
  if (!response.ok) {
    if (result.code==='P0001') throw new GameError(result.message);
    throw new Error('Database response '+response.status);
  }
  return result;
}

async function readInput(request: Request) {
  if (!request.body) throw new GameError('请求无效');
  const reader=request.body.getReader();
  const decoder=new TextDecoder();
  let length=0;
  let text='';
  while (true) {
    const {done,value}=await reader.read();
    if (done) break;
    length+=value.byteLength;
    if (length>4096) {
      await reader.cancel();
      throw new GameError('请求过长');
    }
    text+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(text+decoder.decode());
}

Deno.serve(async (request) => {
  const requestOrigin=request.headers.get('origin');
  if (requestOrigin && requestOrigin!==origin) return reply({error:'来源无效'},403);
  if (request.method==='OPTIONS') return new Response(null,{status:204,headers});
  if (request.method!=='POST') return reply({error:'请求方式无效'},405);
  try {
    const input=await readInput(request);
    if (!input || !['create','join','get','start','lobby','end','leave','play','pass','tick','order','draw','combo','place','surrender'].includes(input.action)
        || typeof input.token!=='string' || !/^[0-9a-f]{64}$/.test(input.token)) throw new GameError('请求无效');
    if (input.action==='create' || input.action==='join') {
      if (typeof input.name!=='string') throw new GameError('请输入昵称');
      input.name=input.name.trim();
      if (!input.name || [...input.name].length>18 || /[\u0000-\u001f\u007f]/u.test(input.name)) throw new GameError('昵称须为 1–18 个字符');
    }
    if (input.action==='play' && typeof input.card!=='string') throw new GameError('请选择一张牌');
    if (!Number.isInteger(input.target)) input.target=null;
    const guest=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input.token))));
    if (input.action==='create') {
      for (let attempt=0;attempt<3;attempt++) {
        const code=hex(crypto.getRandomValues(new Uint8Array(8))).toUpperCase();
        const state=lobby(code,guest,input.name);
        if (await database('create',code,state)) return reply(view(state,0,Date.now()));
      }
      throw new GameError('暂时无法创建房间，请重试');
    }
    if (typeof input.code!=='string' || !/^[0-9A-F]{16}$/.test(input.code)) throw new GameError('房间码无效');
    if (input.action==='get' && input.wait===true && Number.isInteger(input.knownVersion)) {
      const until=Date.now()+HOLD_MS;
      try {
        while (Date.now()<until) {
          const version=await database('version',input.code);
          if (version===null || version>input.knownVersion) break; // versions only grow
          await sleep(CHECK_MS);
        }
      } catch (error) {
        if (!(error instanceof GameError)) throw error; // older SQL without the 'version' operation: fall through to a normal read
      }
    }
    let known: any = null;
    for (let attempt=0;attempt<15;attempt++) {
      const state=known ?? await database('read',input.code);
      known=null;
      if (!state) throw new GameError('找不到房间或房间已过期');
      const before=state.version;
      const result=change(state,guest,input,Date.now());
      if (result.unchanged) {
        if(input.action==='get' && input.knownVersion===state.version) {
          return reply({unchanged:true,version:state.version,serverTime:Date.now()});
        }
        return reply(view(state,result.index,Date.now()));
      }
      if (result.deleted) {
        if (await database('delete',input.code,null,before)) return reply({left:true});
      } else {
        const written=await database('write',input.code,state,before);
        if (written && !written.conflict) return reply(result.left?{left:true}:view(state,result.index,Date.now()));
        known=written?.conflict ?? null; // newer SQL hands back the current row on a version clash, saving one read
      }
      const scopedReaction=Number.isInteger(input.effectId) && (input.action==='pass'||(input.action==='play'&&input.card==='nope'));
      if (!scopedReaction && ['draw','play','pass','tick','order','combo','place','surrender'].includes(input.action)) throw new GameError('对局已更新，请重试');
    }
    throw new GameError('房间操作较忙，请重试');
  } catch (error) {
    if (error instanceof GameError) return reply({error:error.message},400);
    if (error instanceof SyntaxError) return reply({error:'请求格式无效'},400);
    console.error('Card room failed:',error instanceof Error?error.name:'unknown');
    return reply({error:'房间服务暂时不可用'},502);
  }
});
