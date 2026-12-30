import assert from 'node:assert/strict';
import {testEnv,approvePayment,auth} from './test-payment-helper.mjs';
import worker,{createSupabaseBucket} from './dist/server/index.js';
const objects=new Map(),origin='https://test-project.supabase.co',secret='sb_secret_test_only';
let calls=[];
const mock=async(url,init={})=>{
  const u=new URL(url),method=init.method||'GET',h=new Headers(init.headers);
  assert.equal(u.origin,origin);assert.equal(h.get('apikey'),secret);assert.equal(h.get('Authorization'),null);
  calls.push([method,u.pathname]);let p=u.pathname.replace('/storage/v1/object/','');
  if(method==='POST'&&p==='list/memoryverse-media'){let q=JSON.parse(init.body);assert.ok(['payment-claims','coupons'].includes(q.prefix));return Response.json([...objects.keys()].filter(k=>k.startsWith(q.prefix+'/')).map(k=>({name:k.split('/')[1]})).slice(q.offset,q.offset+q.limit))}
  if(method==='POST'){const k=p.replace('memoryverse-media/','');if(objects.has(k))return Response.json({error:'Duplicate'},{status:409});objects.set(k,new Uint8Array(await init.body.arrayBuffer()));return Response.json({Key:k})}
  if(method==='DELETE'){assert.equal(p,'memoryverse-media');for(const k of JSON.parse(init.body).prefixes)objects.delete(k);return Response.json([])}
  const k=p.replace('authenticated/memoryverse-media/','');const v=objects.get(k);
  if(!v)return Response.json({statusCode:'404',error:'Object not found'},{status:400});
  const range=h.get('Range')?.match(/^bytes=(\d+)-(\d+)$/);
  if(range){let a=Number(range[1]),b=Math.min(v.length-1,Number(range[2]));return new Response(v.slice(a,b+1),{status:206,headers:{'Content-Range':'bytes '+a+'-'+b+'/'+v.length,'Content-Length':String(b-a+1)}})}
  return new Response(v,{headers:{'Content-Length':String(v.length)}});
};
const env={...testEnv,BUCKET:createSupabaseBucket({SUPABASE_URL:origin,SUPABASE_SECRET_KEY:secret},mock)};
const fetcher=(p,init)=>worker.fetch(new Request('https://memoryverse.example'+p,init),env);
let form=new FormData();let story={to:'Test',from:'Creator',title:'Surprise',dialogue:'Hi',dialogue2:'Walk with me',giftMessage:'For you',endMessage:'See you soon',reply1:'Yes',reply2:'No',letter:'Private letter',memoryTitle:'Memories',occasion:'birthday',theme:'garden',unlockAt:Date.now()+60000};
form.append('story',JSON.stringify(story));const bytes=Uint8Array.of(255,216,255,0,1,2,3,4);form.append('media',new Blob([bytes],{type:'image/jpeg'}),'demo.jpg');
const claim=await approvePayment(fetcher,form);let adminList=await fetcher('/api/admin/payments',{headers:auth(testEnv.PAYMENT_ADMIN_TOKEN)});assert.equal(adminList.status,200);assert.equal((await adminList.json()).payments[0].id,claim);assert.equal((await fetcher('/api/admin/payments/'+claim+'/receipt',{headers:auth(testEnv.PAYMENT_ADMIN_TOKEN)})).status,200);let r=await fetcher('/api/publish',{method:'POST',body:form});assert.equal(r.status,201);let {id,key}=await r.json();
let response=await(await fetcher('/api/s/'+id)).json();assert.equal(response.letter,undefined);assert.equal((await fetcher('/api/media/'+id+'/0')).status,404);
let k='surprises/'+id+'/story.json',s=JSON.parse(new TextDecoder().decode(objects.get(k)));s.unlockAt=0;objects.set(k,new TextEncoder().encode(JSON.stringify(s)));
response=await(await fetcher('/api/s/'+id)).json();assert.equal(response.letter,'Private letter');assert.equal(response.dialogue2,'Walk with me');assert.equal(response.giftMessage,'For you');assert.equal(response.endMessage,'See you soon');assert.equal(response.deleteHash,undefined);
r=await fetcher('/api/media/'+id+'/0',{headers:{Range:'bytes=0-3'}});assert.equal(r.status,206);assert.deepEqual(new Uint8Array(await r.arrayBuffer()),bytes.slice(0,4));
assert.equal((await fetcher('/api/s/'+id,{method:'DELETE',headers:{Authorization:'Bearer '+'0'.repeat(64)}})).status,403);
assert.equal((await fetcher('/api/s/'+id,{method:'DELETE',headers:{Authorization:'Bearer '+key}})).status,200);
assert.equal([...objects.keys()].filter(k=>k.startsWith('surprises/')).length,0);assert.equal((await fetcher('/api/s/'+id)).status,404);
console.log('PASS: Supabase REST adapter, private access, scheduling, media range, deletion, missing object and secret header.');

// Simulate runtime-provided secrets that are accessible by name but not enumerable.
const adminPassword='Regression-test-password!42';
const runtimeBindings={SUPABASE_URL:origin,SUPABASE_SECRET_KEY:secret,SUPABASE_BUCKET:'memoryverse-media'};
let limitCalls=0;
Object.defineProperties(runtimeBindings,{
 PAYMENT_ADMIN_PASSWORD:{value:adminPassword},
 PAYMENT_UPI_ID:{value:'testmerchant@example'},
 ADMIN_LOGIN_LIMITER:{value:{async limit(){limitCalls++;return {success:true}}}}
});
const realFetch=globalThis.fetch;
try{
 globalThis.fetch=mock;
 const request=(path,init)=>worker.fetch(new Request('https://memoryverse.example'+path,init),runtimeBindings);
 const login=await request('/api/admin/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:adminPassword})});
 assert.equal(login.status,200,await login.clone().text());
 assert.equal(limitCalls,1);
 const {session}=await login.json();
 const queue=await request('/api/admin/payments',{headers:auth(session)});
 assert.equal(queue.status,200);
 assert.equal((await queue.json()).payments[0].id,claim);
 assert.equal((await(await request('/api/payment/config')).json()).enabled,true);
}finally{globalThis.fetch=realFetch}
console.log('PASS: non-enumerable Worker secret and rate-limiter bindings survive Supabase adapter initialization.');

const gift=await fetcher('/api/admin/coupons',{method:'POST',headers:{...auth(testEnv.PAYMENT_ADMIN_TOKEN),'Content-Type':'application/json'},body:JSON.stringify({label:'REST coupon test',days:7})});
assert.equal(gift.status,201);const coupon=await gift.json();
const couponList=await fetcher('/api/admin/coupons',{headers:auth(testEnv.PAYMENT_ADMIN_TOKEN)});assert.equal(couponList.status,200);assert.equal((await couponList.json()).coupons[0].id,coupon.id);
const giftToken='e'.repeat(64);
const redemption=await fetcher('/api/payment/coupon/redeem',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:coupon.code,token:giftToken})});assert.equal(redemption.status,201);
const couponForm=new FormData();couponForm.append('story',JSON.stringify(story));couponForm.append('paymentId',coupon.id);couponForm.append('paymentToken',giftToken);
assert.equal((await fetcher('/api/publish',{method:'POST',body:couponForm})).status,201);
console.log('PASS: coupon storage, listing, redemption and free publication through the Supabase REST adapter.');
