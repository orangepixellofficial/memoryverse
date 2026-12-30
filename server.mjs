import http from 'node:http';
import { promises as fs, createReadStream, createWriteStream } from 'node:fs';
import { resolve, dirname, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import worker from './dist/server/index.js';

const root=resolve(process.env.DATA_DIR || './data');
await fs.mkdir(root,{recursive:true});
function pathFor(key){
  if(!/^(?:surprises\/[a-f0-9]{32}\/(?:story\.json|m[0-9])|(?:payment-(?:claims|decisions|locks)|notification-subscriptions|coupons|coupon-uses)\/[a-f0-9]{64}\.json|payment-receipts\/[a-f0-9]{64}\.img)$/.test(key)) throw new Error('Invalid object key');
  const path=resolve(root,key);
  if(!path.startsWith(root+sep)) throw new Error('Invalid object path');
  return path;
}
const bucket={
  async put(key,value){
    const dest=pathFor(key),tmp=dest+'.'+randomUUID()+'.tmp';
    await fs.mkdir(dirname(dest),{recursive:true});
    try{
      if(typeof value==='string' || value instanceof Uint8Array) await fs.writeFile(tmp,value,{flag:'wx'});
      else await pipeline(Readable.fromWeb(value),createWriteStream(tmp,{flags:'wx'}));
      await fs.link(tmp,dest);await fs.rm(tmp,{force:true});
    }catch(e){await fs.rm(tmp,{force:true});throw e}
  },
  async get(key,options={}){
    const path=pathFor(key);let info;try{info=await fs.stat(path)}catch(e){if(e.code==='ENOENT')return null;throw e}
    let offset=0,length=info.size;
    let range=options.range?.get?.('Range');
    if(range){
      const m=range.match(/^bytes=(\d*)-(\d*)$/);
      if(m&&(m[1]||m[2])){
        if(!m[1]){length=Math.min(Number(m[2]),info.size);offset=info.size-length}
        else{offset=Number(m[1]);length=Math.min(info.size-offset,m[2]?Number(m[2])-offset+1:info.size-offset)}
        if(offset<0||offset>=info.size||length<=0){offset=0;length=info.size;range=null}
      }else range=null;
    }
    const body=length?Readable.toWeb(createReadStream(path,{start:offset,end:offset+length-1})):new ReadableStream({start(c){c.close()}});
    const result={size:info.size,body,json:async()=>JSON.parse(await new Response(body).text())};
    if(range)result.range={offset,length};return result;
  },
  async list(prefix,limit=8,offset=0){if(!['payment-claims','notification-subscriptions','coupons'].includes(prefix))throw Error('Invalid list prefix');let names;try{names=await fs.readdir(resolve(root,prefix))}catch(e){if(e.code==='ENOENT')return [];throw e}const rows=await Promise.all(names.filter(x=>/^[a-f0-9]{64}\.json$/.test(x)).map(async name=>({name,time:(await fs.stat(pathFor(prefix+'/'+name))).mtimeMs})));return rows.sort((a,b)=>b.time-a.time).slice(offset,offset+limit).map(x=>x.name)},
  async delete(keys){for(const key of Array.isArray(keys)?keys:[keys])await fs.rm(pathFor(key),{force:true})}
};
const MAX=20*1024*1024+128*1024;
const port=Number(process.env.PORT||3000);
http.createServer(async(req,res)=>{
  try{
    const method=req.method||'GET';
    if(!['GET','HEAD','POST','DELETE'].includes(method)){res.writeHead(405);return res.end()}
    const declared=Number(req.headers['content-length']||0);
    if(declared>MAX){res.writeHead(413,{'Content-Type':'application/json'});res.end('{"error":"Upload exceeds 20 MB."}');req.resume();return}
    const headers=new Headers();for(const [k,v] of Object.entries(req.headers))if(v!==undefined)headers.set(k,Array.isArray(v)?v.join(', '):v);
    const origin=process.env.PUBLIC_ORIGIN || ((req.headers['x-forwarded-proto']==='https'?'https':'http')+'://'+(req.headers.host||'localhost:'+port));
    const url=new URL(req.url||'/',origin);
    if(url.origin!==new URL(origin).origin){res.writeHead(400);return res.end('Invalid request URL')}
    let body;
    if(!['GET','HEAD'].includes(method)){let size=0,parts=[];for await(const chunk of req){size+=chunk.length;if(size>MAX){res.writeHead(413,{'Content-Type':'application/json'});res.end('{"error":"Upload exceeds 20 MB."}');return}parts.push(chunk)}body=Buffer.concat(parts)}
    const response=await worker.fetch(new Request(url,{method:method==='HEAD'?'GET':method,headers,...(body?{body}:{} )}),{PAYMENT_UPI_ID:process.env.PAYMENT_UPI_ID,PAYMENT_SUPPORT_EMAIL:process.env.PAYMENT_SUPPORT_EMAIL,PAYMENT_ADMIN_TOKEN:process.env.PAYMENT_ADMIN_TOKEN,PAYMENT_ADMIN_PASSWORD:process.env.PAYMENT_ADMIN_PASSWORD,ADMIN_PUSH_VAPID_KEY:process.env.ADMIN_PUSH_VAPID_KEY,...(process.env.SUPABASE_URL&&process.env.SUPABASE_SECRET_KEY?{SUPABASE_URL:process.env.SUPABASE_URL,SUPABASE_SECRET_KEY:process.env.SUPABASE_SECRET_KEY,SUPABASE_BUCKET:process.env.SUPABASE_BUCKET}:{BUCKET:bucket})});
    res.writeHead(response.status,Object.fromEntries(response.headers));
    if(method==='HEAD'||!response.body){await response.body?.cancel();return res.end()}
    await pipeline(Readable.fromWeb(response.body),res);
  }catch(e){console.error(e.message);if(!res.headersSent)res.writeHead(500,{'Content-Type':'application/json'});if(!res.destroyed)res.end('{"error":"Server error."}')}
}).listen(port,'0.0.0.0',()=>console.log('MemoryVerse listening on port '+port));
