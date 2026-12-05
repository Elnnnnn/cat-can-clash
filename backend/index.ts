const origin = 'https://elnnnnn.github.io';
const url = Deno.env.get('SUPABASE_URL');
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

Deno.serve(async (request) => {
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type',
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'Vary': 'Origin'
  };
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
  const requestOrigin = request.headers.get('origin');
  if (requestOrigin && requestOrigin !== origin) return reply({error:'来源无效'},403);
  if (request.method === 'OPTIONS') return new Response(null,{status:204,headers});
  if (request.method !== 'POST') return reply({error:'请求方式无效'},405);

  try {
    if (!request.body) return reply({error:'请求无效'},400);
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let raw = '';
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 4096) {
        await reader.cancel();
        return reply({error:'请求过长'},413);
      }
      raw += decoder.decode(chunk.value,{stream:true});
    }
    const data = JSON.parse(raw+decoder.decode());
    if (!data || typeof data !== 'object' || !['create','join','get','start','move','timeout','leave'].includes(data.action) ||
      typeof data.token !== 'string' || !/^[0-9a-f]{64}$/.test(data.token)) return reply({error:'请求无效'},400);
    const values = {
      action:data.action,
      guest_token:data.token,
      room_code:typeof data.code === 'string' ? data.code : null,
      nickname:typeof data.name === 'string' ? data.name : null,
      slot:Number.isInteger(data.slot) ? data.slot : null,
      tool:typeof data.tool === 'string' ? data.tool : null,
      expected:Number.isInteger(data.version) ? data.version : null
    };
    const response = await fetch(url+'/rest/v1/rpc/exploding_kitten_room',{
      method:'POST',
      headers:{apikey:serviceKey!,Authorization:'Bearer '+serviceKey,'Content-Type':'application/json'},
      body:JSON.stringify(values)
    });
    const result = await response.json();
    if (!response.ok) {
      if (result.code === 'P0001') return reply({error:result.message},400);
      console.error('Game database error:',result.code);
      return reply({error:'房间服务暂时不可用'},502);
    }
    return reply(result);
  } catch (error) {
    if (error instanceof SyntaxError) return reply({error:'请求格式无效'},400);
    console.error('Game service error:',error instanceof Error ? error.name : 'unknown');
    return reply({error:'房间服务暂时不可用'},502);
  }
});
