// Manual checkout: immutable payment claims, decisions and publication locks.
// All records are in the private bucket. No customer media is uploaded until approval.
const PRICE=9900;
const claimID=s=>/^[a-f0-9]{64}$/.test(s||'');
const claimPath=id=>'payment-claims/'+id+'.json',decisionPath=id=>'payment-decisions/'+id+'.json',lockPath=id=>'payment-locks/'+id+'.json',receiptPath=id=>'payment-receipts/'+id+'.img';
const couponPath=id=>'coupons/'+id+'.json',couponUsePath=id=>'coupon-uses/'+id+'.json';
const normalizeCoupon=value=>String(value||'').trim().toUpperCase().replace(/[\s-]/g,'');
const couponId=code=>hash('mv-coupon:'+code);
async function createCoupon(env,v){
 const label=String(v?.label||'').trim().slice(0,80),days=Number(v?.days||7);
 if(![1,7,30].includes(days))return fail('Choose a 1, 7 or 30 day expiry.');
 const raw=hex(12).toUpperCase(),code='MV-'+raw.match(/.{4}/g).join('-'),id=await couponId(normalizeCoupon(code)),createdAt=Date.now();
 const coupon={id,label,suffix:raw.slice(-4),createdAt,expires:createdAt+days*86400000};
 await createRecord(env,couponPath(id),coupon);return json({...coupon,code},201)
}
async function redeemCoupon(req,env){
 let v;try{v=await requestJSON(req)}catch{return fail('Invalid coupon request')}
 const code=normalizeCoupon(v?.code),token=v?.token;
 if(!/^MV[A-F0-9]{24}$/.test(code)||!claimID(token))return fail('Enter a valid MemoryVerse coupon code.');
 const id=await couponId(code),coupon=await readRecord(env,couponPath(id));
 if(!coupon)return fail('Invalid or unavailable coupon.',404);
 let used=await readRecord(env,couponUsePath(id));
 if(used){if(used.kind!=='coupon'||!await equalSecret(await hash(token),used.tokenHash))return fail('This coupon has already been redeemed or revoked.',409)}
 else{
   if(coupon.expires<=Date.now())return fail('This coupon has expired.',410);
   const claim={id,kind:'coupon',tokenHash:await hash(token),amount:0,currency:'INR',createdAt:Date.now()};
   try{await createRecord(env,couponUsePath(id),claim);used=claim}catch(e){used=await readRecord(env,couponUsePath(id));if(!used)throw e;if(used.kind!=='coupon'||!await equalSecret(await hash(token),used.tokenHash))return fail('This coupon has already been redeemed or revoked.',409)}
 }
 return json(await claimStatus(env,id,used),201);
}
async function couponAdmin(req,env,p,u){
 if(p==='/api/admin/coupons'&&req.method==='POST'){let v;try{v=await requestJSON(req)}catch{return fail('Invalid request')}return createCoupon(env,v)}
 if(p==='/api/admin/coupons'&&req.method==='GET'){
  const offset=Math.max(0,Math.min(100000,Math.floor(Number(u.searchParams.get('offset'))||0))),limit=8,items=await env.BUCKET.list('coupons',limit,offset);
  const coupons=await Promise.all(items.filter(x=>/^[a-f0-9]{64}\.json$/.test(x)).map(async name=>{const id=name.slice(0,-5),c=await readRecord(env,couponPath(id));if(!c)return null;const use=await readRecord(env,couponUsePath(id));let status=use?.kind==='revoked'?'revoked':use?.kind==='coupon'?'redeemed':c.expires<=Date.now()?'expired':'available';if(status==='redeemed'){const lock=await readRecord(env,lockPath(id));if(lock)status=await getStory(env,lock.storyId)?'published':'consumed'}return {...c,status}}));
  return json({coupons:coupons.filter(Boolean),offset,next:items.length===limit?offset+limit:null})
 }
 const match=p.match(/^\/api\/admin\/coupons\/([a-f0-9]{64})\/revoke$/);
 if(match&&req.method==='POST'){const id=match[1];if(!await readRecord(env,couponPath(id)))return fail('Coupon not found',404);
  try{await createRecord(env,couponUsePath(id),{id,kind:'revoked',createdAt:Date.now()});return json({ok:true})}catch(e){if(await readRecord(env,couponUsePath(id)))return fail('Coupon has already been redeemed or revoked.',409);throw e}
 }
 return fail('Not found',404)
}
const adminPasswordSet=env=>typeof env.PAYMENT_ADMIN_PASSWORD==='string'&&env.PAYMENT_ADMIN_PASSWORD.length>0;
const adminPasswordValid=env=>adminPasswordSet(env)&&env.PAYMENT_ADMIN_PASSWORD.length>=16&&env.PAYMENT_ADMIN_PASSWORD.length<=128;
const adminReady=env=>adminPasswordSet(env)?adminPasswordValid(env):claimID(env.PAYMENT_ADMIN_TOKEN);
const paymentReady=env=>adminReady(env)&&/^[a-zA-Z0-9.\-_]{2,100}@[a-zA-Z0-9.\-_]{2,60}$/.test(env.PAYMENT_UPI_ID||'');
async function readRecord(env,path){const object=await env.BUCKET.get(path);return object?await object.json():null}
async function createRecord(env,path,value){await env.BUCKET.put(path,JSON.stringify(value),{httpMetadata:{contentType:'application/json'}})}
const credentials=req=>req.headers.get('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]||'';
async function equalSecret(a,b){if(!claimID(a)||!claimID(b))return false;const [x,y]=await Promise.all([hash(a),hash(b)]);let difference=0;for(let i=0;i<x.length;i++)difference|=x.charCodeAt(i)^y.charCodeAt(i);return difference===0}
// Admin authentication is separate from customer recovery credentials.
const adminSessionLifetime=30*60*1000,adminAttempts=new Map();
const adminBytes=s=>new TextEncoder().encode(s);
const adminHex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
async function adminSigningKey(env){return crypto.subtle.importKey('raw',adminBytes('mv-admin-session-v1:'+JSON.stringify([adminPasswordSet(env)?env.PAYMENT_ADMIN_PASSWORD:'',claimID(env.PAYMENT_ADMIN_TOKEN)?env.PAYMENT_ADMIN_TOKEN:''])),{name:'HMAC',hash:'SHA-256'},false,['sign','verify'])}
async function createAdminSession(env){const expires=Date.now()+adminSessionLifetime,nonce=adminHex(crypto.getRandomValues(new Uint8Array(16))),body='mv1.'+expires+'.'+nonce;return {session:body+'.'+adminHex(await crypto.subtle.sign('HMAC',await adminSigningKey(env),adminBytes(body))),expires}}
async function adminAuthorized(req,env){
 if(!adminReady(env))return false;
 if(!adminPasswordSet(env)&&await equalSecret(credentials(req),env.PAYMENT_ADMIN_TOKEN))return true;
 const m=req.headers.get('Authorization')?.match(/^Bearer (mv1\.(\d{13})\.[a-f0-9]{32})\.([a-f0-9]{64})$/);
 if(!m||Number(m[2])<=Date.now()||Number(m[2])>Date.now()+adminSessionLifetime)return false;
 return crypto.subtle.verify('HMAC',await adminSigningKey(env),Uint8Array.from(m[3].match(/../g),v=>parseInt(v,16)),adminBytes(m[1]));
}
async function adminLoginAllowed(req,env){
 const key='mv-admin:'+(req.headers.get('CF-Connecting-IP')||'local');
 if(env.ADMIN_LOGIN_LIMITER)return (await env.ADMIN_LOGIN_LIMITER.limit({key})).success;
 const now=Date.now();
 for(const [k,v] of adminAttempts)if(v.until<=now)adminAttempts.delete(k);
 let entry=adminAttempts.get(key);
 if(!entry){if(adminAttempts.size>=2048)return false;entry={count:0,until:now+60000};adminAttempts.set(key,entry)}
 return ++entry.count<=5;
}
async function adminLogin(req,env){
 if(adminPasswordSet(env)&&!adminPasswordValid(env))return fail('Configured admin password must be 16–128 characters. Reset PAYMENT_ADMIN_PASSWORD in Cloudflare.',503);
 if(!adminReady(env))return fail('Admin password secret is missing or empty. Set PAYMENT_ADMIN_PASSWORD on this Worker.',503);
 if(!await adminLoginAllowed(req,env))return fail('Too many login attempts. Wait one minute and try again.',429);
 let v;try{v=await requestJSON(req)}catch{return fail('Invalid login request',400)}
 const password=v?.password;
 if(typeof password!=='string'||password.length>128||!password.length)return fail('Incorrect password.',401);
 const valid=adminPasswordSet(env)?await equalSecret(await hash(password),await hash(env.PAYMENT_ADMIN_PASSWORD)):await equalSecret(password,env.PAYMENT_ADMIN_TOKEN);
 if(!valid)return fail('Incorrect password.',401);
 return json(await createAdminSession(env));
}
async function authorizedClaim(env,id,token){if(!claimID(id)||!claimID(token))return null;const c=await readRecord(env,claimPath(id))||await readRecord(env,couponUsePath(id));if(!c||c.kind==='revoked'||!await equalSecret(await hash(token),c.tokenHash))return null;return c}
async function requestJSON(req){if(!req.headers.get('Content-Type')?.startsWith('application/json'))throw Error('Expected JSON');const raw=await req.text();if(raw.length>2048)throw Error('Request too large');return JSON.parse(raw)}
function paymentConfig(env){return {enabled:!!paymentReady(env),amount:PRICE,currency:'INR',upi:paymentReady(env)?env.PAYMENT_UPI_ID:'',support:'https://www.instagram.com/orangepixelofficial/',merchant:'Orange Pixel'}}
async function claimStatus(env,id,c){const isCoupon=c.kind==='coupon',proof=isCoupon?null:await env.BUCKET.get(receiptPath(id));const receiptReady=!!proof;if(proof?.body?.cancel)await proof.body.cancel();const d=isCoupon?{status:'approved',createdAt:c.createdAt}:await readRecord(env,decisionPath(id));const lock=d?.status==='approved'?await readRecord(env,lockPath(id)):null;let status=d?.status||'pending';if(lock){const story=await getStory(env,lock.storyId);status=story?'published':'locked';}return {id,status,kind:isCoupon?'coupon':'payment',receiptReady,amount:c.amount,createdAt:c.createdAt,decisionAt:d?.createdAt||null,reason:d?.reason||'',storyId:status==='published'?lock.storyId:null}}
async function paymentRouter(req,env,p,u,ctx){
if(p==='/api/payment/config'&&req.method==='GET')return json(paymentConfig(env));
if(!p.startsWith('/api/payment/')&&!p.startsWith('/api/admin/'))return null;
if(req.headers.get('Origin')&&req.headers.get('Origin')!==u.origin)return fail('Invalid origin',403);
if(p==='/api/admin/login'&&req.method==='POST')return adminLogin(req,env);
if(p.startsWith('/api/payment/')&&!paymentReady(env))return fail('Payments are not configured. Preview remains free.',503);
if(p==='/api/payment/coupon/redeem'&&req.method==='POST')return redeemCoupon(req,env);
if(p==='/api/payment/claim'&&req.method==='POST'){
 if(!req.headers.get('Content-Type')?.startsWith('multipart/form-data')||Number(req.headers.get('Content-Length')||0)>2*1024*1024+16384)return fail('Attach one receipt image, maximum 2 MB.',413);
 let v;try{v=await req.formData()}catch{return fail('Invalid claim')}
 const ref=String(v.get('reference')||'').trim(),token=String(v.get('token')||''),proof=v.get('receipt');if(!/^\d{12}$/.test(ref)||!claimID(token))return fail('Enter the 12-digit UPI bank reference number.');
 if(!proof||typeof proof==='string'||!['image/jpeg','image/png','image/webp'].includes(proof.type)||!proof.size||proof.size>2*1024*1024||!await signature(proof))return fail('Upload a JPEG, PNG or WebP receipt up to 2 MB.');
 const id=await hash('mv-payment-ref:'+ref);let claim=await readRecord(env,claimPath(id));
 if(claim){if(!await equalSecret(await hash(token),claim.tokenHash))return fail('This reference has already been submitted. Use your recovery code or contact @orangepixelofficial.',409)}
 else{
   claim={id,reference:ref,tokenHash:await hash(token),amount:PRICE,currency:'INR',upi:env.PAYMENT_UPI_ID,receiptType:proof.type,createdAt:Date.now()};
   try{await createRecord(env,claimPath(id),claim)}catch(e){const winner=await readRecord(env,claimPath(id));if(!winner)throw e;if(!await equalSecret(await hash(token),winner.tokenHash))return fail('This reference has already been submitted. Contact @orangepixelofficial.',409);claim=winner}
 }
 if(claim.receiptType!==proof.type)return fail('Retry with the same receipt image format.');
 let present=await env.BUCKET.get(receiptPath(id));if(present?.body?.cancel)await present.body.cancel();
 if(!present){try{await env.BUCKET.put(receiptPath(id),proof.stream(),{httpMetadata:{contentType:proof.type}});if(pushKeys(env)){const task=notifyAdminPayment(env,u.origin);if(ctx?.waitUntil)ctx.waitUntil(task);else await task}}catch(e){present=await env.BUCKET.get(receiptPath(id));if(!present)throw e;if(present?.body?.cancel)await present.body.cancel()}}
 return json(await claimStatus(env,id,claim),201)

}
const statusMatch=p.match(/^\/api\/payment\/status\/([a-f0-9]{64})$/);
if(statusMatch&&req.method==='GET'){const c=await authorizedClaim(env,statusMatch[1],credentials(req));return c?json(await claimStatus(env,c.id,c)):fail('Payment request not found.',404)}
if(p.startsWith('/api/admin/')){
 if(!await adminAuthorized(req,env))return fail('Sign in to the admin panel.',401);
 if(p.startsWith('/api/admin/coupons'))return couponAdmin(req,env,p,u);
 if(p.startsWith('/api/admin/push/'))return pushApi(req,env,p,u);
 if(p==='/api/admin/payments'&&req.method==='GET'){
   const offset=Math.max(0,Math.min(100000,Math.floor(Number(u.searchParams.get('offset'))||0))),limit=8;
   const items=await env.BUCKET.list('payment-claims',limit,offset);
   const payments=await Promise.all(items.filter(x=>/^[a-f0-9]{64}\.json$/.test(x)).map(async name=>{const id=name.slice(0,-5),c=await readRecord(env,claimPath(id));if(!c)return null;const status=await claimStatus(env,id,c);return {...status,reference:c.reference,upi:c.upi,currency:c.currency}}));
   return json({payments:payments.filter(Boolean),offset,next:items.length===limit?offset+limit:null})
 }
 const receiptMatch=p.match(/^\/api\/admin\/payments\/([a-f0-9]{64})\/receipt$/);
 if(receiptMatch&&req.method==='GET'){const c=await readRecord(env,claimPath(receiptMatch[1]));if(!c)return fail('Receipt not found',404);const obj=await env.BUCKET.get(receiptPath(c.id));if(!obj)return fail('Receipt not found',404);return new Response(obj.body,{headers:{'Content-Type':c.receiptType,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}})}
 const m=p.match(/^\/api\/admin\/payments\/([a-f0-9]{64})\/decision$/);
 if(m&&req.method==='POST'){
   let v;try{v=await requestJSON(req)}catch{return fail('Invalid decision')}
   const id=m[1],c=await readRecord(env,claimPath(id));if(!c)return fail('Claim not found',404);
   if(!['approved','rejected','refunded'].includes(v.status))return fail('Invalid status');
   if(v.confirm!==true)return fail('Confirm you checked the actual bank receipt or refund.');
   if(v.status==='approved'){const receipt=await env.BUCKET.get(receiptPath(id));if(!receipt)return fail('No receipt uploaded yet.',409);if(receipt.body?.cancel)await receipt.body.cancel()}
   if(await readRecord(env,decisionPath(id)))return fail('A final decision already exists.',409);
   const reason=String(v.reason||'').trim().slice(0,300);if(v.status!=='approved'&&!reason)return fail('Provide a reason or refund note.');
   try{await createRecord(env,decisionPath(id),{status:v.status,reason,createdAt:Date.now()})}catch(e){if(await readRecord(env,decisionPath(id)))return fail('A final decision already exists.',409);throw e}
   return json(await claimStatus(env,id,c))
 }
}
return fail('Not found',404)
}
// Locks are create-only. A successful claim always maps to the same story ID.
// The deletion key is derived from the secret recovery token, never from the public claim ID.
async function authorizePublishing(env,form){
 if(!paymentReady(env))return {error:fail('Publishing is not available until payments are configured.',503)};
 const id=String(form.get('paymentId')||''),token=String(form.get('paymentToken')||''),c=await authorizedClaim(env,id,token);
 if(!c)return {error:fail('Payment approval required.',402)};
 const d=c.kind==='coupon'?{status:'approved'}:await readRecord(env,decisionPath(id));if(d?.status!=='approved'||(c.kind==='coupon'?c.amount!==0:c.amount!==PRICE))return {error:fail('Your ₹99 payment has not been approved.',402)};
 const storyId=(await hash('mv-story:'+token+':'+id)).slice(0,32),key=await hash('mv-delete:'+token+':'+id);
 const old=await readRecord(env,lockPath(id));
 if(old){const story=await getStory(env,storyId);return story?{existing:json({id:storyId,key},200)}:{error:fail('This payment is already being used or was consumed. Contact support if no link is available.',409)}}
 return {id,storyId,key}
}
async function reservePublishing(env,payment){
 try{await createRecord(env,lockPath(payment.id),{storyId:payment.storyId,createdAt:Date.now()});return true}catch(e){if(await readRecord(env,lockPath(payment.id)))return false;throw e}
}
