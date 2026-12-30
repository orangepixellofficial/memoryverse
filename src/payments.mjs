// Manual checkout: immutable payment claims, decisions and publication locks.
// All records are in the private bucket. No customer media is uploaded until approval.
const PRICE=9900;
const claimID=s=>/^[a-f0-9]{64}$/.test(s||'');
const claimPath=id=>'payment-claims/'+id+'.json',decisionPath=id=>'payment-decisions/'+id+'.json',lockPath=id=>'payment-locks/'+id+'.json',receiptPath=id=>'payment-receipts/'+id+'.img';
const paymentReady=env=>claimID(env.PAYMENT_ADMIN_TOKEN)&&/^[a-zA-Z0-9.\-_]{2,100}@[a-zA-Z0-9.\-_]{2,60}$/.test(env.PAYMENT_UPI_ID||'');
async function readRecord(env,path){const object=await env.BUCKET.get(path);return object?await object.json():null}
async function createRecord(env,path,value){await env.BUCKET.put(path,JSON.stringify(value),{httpMetadata:{contentType:'application/json'}})}
const credentials=req=>req.headers.get('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]||'';
async function equalSecret(a,b){if(!claimID(a)||!claimID(b))return false;const [x,y]=await Promise.all([hash(a),hash(b)]);let difference=0;for(let i=0;i<x.length;i++)difference|=x.charCodeAt(i)^y.charCodeAt(i);return difference===0}
async function authorizedClaim(env,id,token){if(!claimID(id)||!claimID(token))return null;const c=await readRecord(env,claimPath(id));if(!c||!await equalSecret(await hash(token),c.tokenHash))return null;return c}
async function requestJSON(req){if(!req.headers.get('Content-Type')?.startsWith('application/json'))throw Error('Expected JSON');const raw=await req.text();if(raw.length>2048)throw Error('Request too large');return JSON.parse(raw)}
function paymentConfig(env){return {enabled:!!paymentReady(env),amount:PRICE,currency:'INR',upi:paymentReady(env)?env.PAYMENT_UPI_ID:'',support:'https://www.instagram.com/orangepixelofficial/',merchant:'Orange Pixel'}}
async function claimStatus(env,id,c){const proof=await env.BUCKET.get(receiptPath(id));const receiptReady=!!proof;if(proof?.body?.cancel)await proof.body.cancel();const d=await readRecord(env,decisionPath(id));const lock=d?.status==='approved'?await readRecord(env,lockPath(id)):null;let status=d?.status||'pending';if(lock){const story=await getStory(env,lock.storyId);status=story?'published':'locked';}return {id,status,receiptReady,amount:c.amount,createdAt:c.createdAt,decisionAt:d?.createdAt||null,reason:d?.reason||'',storyId:status==='published'?lock.storyId:null}}
async function paymentRouter(req,env,p,u){
if(p==='/api/payment/config'&&req.method==='GET')return json(paymentConfig(env));
if(!p.startsWith('/api/payment/')&&!p.startsWith('/api/admin/'))return null;
if(req.headers.get('Origin')&&req.headers.get('Origin')!==u.origin)return fail('Invalid origin',403);
if(!paymentReady(env))return fail('Payments are not configured. Preview remains free.',503);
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
 if(!present){try{await env.BUCKET.put(receiptPath(id),proof.stream(),{httpMetadata:{contentType:proof.type}})}catch(e){present=await env.BUCKET.get(receiptPath(id));if(!present)throw e;if(present?.body?.cancel)await present.body.cancel()}}
 return json(await claimStatus(env,id,claim),201)

}
const statusMatch=p.match(/^\/api\/payment\/status\/([a-f0-9]{64})$/);
if(statusMatch&&req.method==='GET'){const c=await authorizedClaim(env,statusMatch[1],credentials(req));return c?json(await claimStatus(env,c.id,c)):fail('Payment request not found.',404)}
if(p.startsWith('/api/admin/')){
 if(!await equalSecret(credentials(req),env.PAYMENT_ADMIN_TOKEN))return fail('Invalid admin access.',401);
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
 const d=await readRecord(env,decisionPath(id));if(d?.status!=='approved'||c.amount!==PRICE)return {error:fail('Your ₹99 payment has not been approved.',402)};
 const storyId=(await hash('mv-story:'+token+':'+id)).slice(0,32),key=await hash('mv-delete:'+token+':'+id);
 const old=await readRecord(env,lockPath(id));
 if(old){const story=await getStory(env,storyId);return story?{existing:json({id:storyId,key},200)}:{error:fail('This payment is already being used or was consumed. Contact support if no link is available.',409)}}
 return {id,storyId,key}
}
async function reservePublishing(env,payment){
 try{await createRecord(env,lockPath(payment.id),{storyId:payment.storyId,createdAt:Date.now()});return true}catch(e){if(await readRecord(env,lockPath(payment.id)))return false;throw e}
}
