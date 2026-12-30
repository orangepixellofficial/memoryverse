// Server-only Storage adapter. It intentionally never sends the secret key to browsers.
export function createSupabaseBucket(env, fetcher=fetch) {
  const raw=String(env.SUPABASE_URL||'').trim();
  const key=String(env.SUPABASE_SECRET_KEY||'').trim();
  if(!raw||!key)return null;
  const origin=new URL(raw);
  if(origin.protocol!=='https:' || origin.username || origin.password || origin.pathname!=='/' || origin.search || origin.hash)throw Error('Invalid SUPABASE_URL');
  const bucket=String(env.SUPABASE_BUCKET||'memoryverse-media');
  if(!/^[a-zA-Z0-9_-]{1,80}$/.test(bucket))throw Error('Invalid bucket name');
  const base=origin.origin+'/storage/v1/object';
  const auth={'apikey':key};
  // Legacy service-role JWTs need Authorization; new sb_secret_* keys go in apikey only.
  if(!key.startsWith('sb_secret_'))auth.Authorization='Bearer '+key;
  const safePath=k=>{if(!/^(?:surprises\/[a-f0-9]{32}\/(?:story\.json|m[0-9])|(?:payment-(?:claims|decisions|locks)|notification-subscriptions|coupons|coupon-uses)\/[a-f0-9]{64}\.json|payment-receipts\/[a-f0-9]{64}\.img)$/.test(k))throw Error('Invalid object path');return k.split('/').map(encodeURIComponent).join('/')};
  const path=k=>encodeURIComponent(bucket)+'/'+safePath(k);
  async function missing(r){
    if(r.status===404)return true;
    if(r.status===400){let j=await r.clone().json().catch(()=>({}));return String(j.statusCode)==='404'||['NoSuchKey','ObjectNotFound','not_found'].includes(j.code||j.error)}
    return false;
  }
  function check(r,op){if(!r.ok)throw Error('Storage '+op+' failed ('+r.status+')')}
  return {
    async put(k,v,opts={}){
      const type=opts.httpMetadata?.contentType||'application/octet-stream';
      const body=typeof v==='string'?new Blob([v],{type}):v instanceof Blob?v:new Blob([await new Response(v).arrayBuffer()],{type});
      const r=await fetcher(base+'/'+path(k),{method:'POST',headers:{...auth,'Content-Type':type,'x-upsert':'false','Cache-Control':'private, no-store'},body,redirect:'manual'});
      check(r,'upload');await r.body?.cancel();
    },
    async get(k,opts={}){
      const want=opts.range?.get?.('Range');
      const headers={...auth,'Cache-Control':'no-cache'};
      if(want&&/^bytes=\d*-\d*$/.test(want))headers.Range=want;
      const r=await fetcher(base+'/authenticated/'+path(k),{headers,redirect:'manual'});
      if(await missing(r)){await r.body?.cancel();return null}
      check(r,'download');
      const range=r.headers.get('content-range')?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
      if(r.status===206&&range){const offset=Number(range[1]),length=Number(range[2])-offset+1;return {body:r.body,size:Number(range[3]),range:{offset,length},json:()=>r.json()}}
      const size=Number(r.headers.get('content-length'));
      if(want||!r.headers.has('content-length')||!Number.isFinite(size)){
        const bytes=new Uint8Array(await r.arrayBuffer());const m=want?.match(/^bytes=(\d*)-(\d*)$/);
        if(m&&(m[1]||m[2])){
          const start=m[1]?Number(m[1]):Math.max(0,bytes.length-Number(m[2]));
          const end=m[1]&&m[2]?Math.min(bytes.length-1,Number(m[2])):bytes.length-1;
          if(start>=0&&start<=end&&start<bytes.length)return {body:bytes.slice(start,end+1),size:bytes.length,range:{offset:start,length:end-start+1},json:async()=>JSON.parse(new TextDecoder().decode(bytes))};
        }
        return {body:bytes,size:bytes.length,json:async()=>JSON.parse(new TextDecoder().decode(bytes))}
      }
      return {body:r.body,size,json:()=>r.json()};
    },
    async list(prefix,limit=8,offset=0){
      if(!['payment-claims','notification-subscriptions','coupons'].includes(prefix))throw Error('Invalid list prefix');
      const r=await fetcher(base+'/list/'+encodeURIComponent(bucket),{method:'POST',headers:{...auth,'Content-Type':'application/json','Cache-Control':'no-store'},body:JSON.stringify({prefix,limit,offset,sortBy:{column:'created_at',order:'desc'}}),redirect:'manual'});
      check(r,'list');const rows=await r.json();if(!Array.isArray(rows))throw Error('Invalid list response');return rows.map(x=>x.name);
    },
    async delete(keys){
      const list=(Array.isArray(keys)?keys:[keys]).map(k=>{safePath(k);return k});
      if(!list.length)return;
      const r=await fetcher(base+'/'+encodeURIComponent(bucket),{method:'DELETE',headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify({prefixes:list}),redirect:'manual'});
      check(r,'delete');await r.body?.cancel();
    }
  };
}
