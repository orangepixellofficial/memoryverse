// Private Web Push: only signed-in administrators can register a device.
// RFC 8291 aes128gcm encryption and RFC 8292 VAPID; no personal data in alerts.
const pushText=s=>new TextEncoder().encode(s);
const pushB64=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
const pushUn64=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
function pushJoin(...parts){const a=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let i=0;for(const p of parts){a.set(p,i);i+=p.length}return a}
const pushPath=id=>'notification-subscriptions/'+id+'.json';
function pushKeys(env){try{const k=JSON.parse(env.ADMIN_PUSH_VAPID_KEY||'null');if(k?.kty!=='EC'||k.crv!=='P-256'||![k.x,k.y,k.d].every(s=>typeof s==='string'&&/^[A-Za-z0-9_-]{43}$/.test(s)))return null;return {jwk:{kty:'EC',crv:'P-256',x:k.x,y:k.y,d:k.d},publicKey:pushB64(pushJoin(Uint8Array.of(4),pushUn64(k.x),pushUn64(k.y)))}}catch{return null}}
function validPushEndpoint(endpoint){try{const u=new URL(endpoint),host=u.hostname;return typeof endpoint==='string'&&endpoint.length<=2048&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&(host==='fcm.googleapis.com'||host==='updates.push.services.mozilla.com'||host==='web.push.apple.com'||host.endsWith('.push.apple.com')||host.endsWith('.notify.windows.com'))}catch{return false}}
function cleanSubscription(v){try{if(!validPushEndpoint(v?.endpoint))return null;const p=v.keys?.p256dh,a=v.keys?.auth;if(typeof p!=='string'||typeof a!=='string'||!/^[A-Za-z0-9_-]{87}$/.test(p)||!/^[A-Za-z0-9_-]{22}$/.test(a)||pushUn64(p)[0]!==4)return null;return {endpoint:v.endpoint,keys:{p256dh:p,auth:a}}}catch{return null}}
async function pushHKDF(ikm,salt,info,length){const key=await crypto.subtle.importKey('raw',ikm,'HKDF',false,['deriveBits']);return new Uint8Array(await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt,info},key,length*8))}
async function pushEncrypted(subscription,payload){
 const receiver=pushUn64(subscription.keys.p256dh),auth=pushUn64(subscription.keys.auth),salt=crypto.getRandomValues(new Uint8Array(16));
 const pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']),sender=new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey));
 const other=await crypto.subtle.importKey('raw',receiver,{name:'ECDH',namedCurve:'P-256'},false,[]);
 const shared=new Uint8Array(await crypto.subtle.deriveBits({name:'ECDH',public:other},pair.privateKey,256));
 const ikm=await pushHKDF(shared,auth,pushJoin(pushText('WebPush: info\0'),receiver,sender),32);
 const cek=await pushHKDF(ikm,salt,pushText('Content-Encoding: aes128gcm\0'),16),nonce=await pushHKDF(ikm,salt,pushText('Content-Encoding: nonce\0'),12);
 const key=await crypto.subtle.importKey('raw',cek,'AES-GCM',false,['encrypt']);
 const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce},key,pushJoin(pushText(JSON.stringify(payload)),Uint8Array.of(2))));
 return pushJoin(salt,Uint8Array.of(0,0,16,0,sender.length),sender,encrypted);
}
async function sendWebPush(env,subscription,payload,origin){
 const keys=pushKeys(env);if(!keys||!cleanSubscription(subscription))return false;
 const endpoint=new URL(subscription.endpoint),claims={aud:endpoint.origin,exp:Math.floor(Date.now()/1000)+3600,sub:origin+'/support'};
 const jwt=pushB64(pushText(JSON.stringify({typ:'JWT',alg:'ES256'})))+'.'+pushB64(pushText(JSON.stringify(claims)));
 const key=await crypto.subtle.importKey('jwk',keys.jwk,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
 const signed=jwt+'.'+pushB64(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,pushText(jwt)));
 const body=await pushEncrypted(subscription,payload),controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
 try{const r=await fetch(endpoint,{method:'POST',redirect:'manual',signal:controller.signal,headers:{Authorization:'vapid t='+signed+', k='+keys.publicKey,'Content-Encoding':'aes128gcm','Content-Type':'application/octet-stream',TTL:'86400',Urgency:'high'},body});await r.body?.cancel();return r.status===404||r.status===410?'expired':r.ok}finally{clearTimeout(timer)}
}
async function pushApi(req,env,p,u){
 const keys=pushKeys(env);
 if(p==='/api/admin/push/config'&&req.method==='GET')return json({enabled:!!keys,publicKey:keys?.publicKey||''});
 if(!['/api/admin/push/subscribe','/api/admin/push/unsubscribe','/api/admin/push/test'].includes(p)||req.method!=='POST')return fail('Not found',404);
 let v;try{const raw=await req.text();if(raw.length>4096)return fail('Invalid notification request',400);v=JSON.parse(raw)}catch{return fail('Invalid notification request',400)}
 const s=cleanSubscription(v);if(!s)return fail('This browser notification service is not supported.',400);
 const id=await hash(s.endpoint);
 if(p.endsWith('/unsubscribe')){await env.BUCKET.delete(pushPath(id));return json({ok:true})}
 if(!keys)return fail('Mobile alerts have not been configured yet.',503);
 const old=await readRecord(env,pushPath(id));
 if(p.endsWith('/test')){
   if(!old)return fail('Enable alerts on this device first.',400);
   let ok=false;try{ok=await sendWebPush(env,old,{test:true},u.origin)}catch{}
   if(ok==='expired'){await env.BUCKET.delete(pushPath(id));return fail('Subscription expired. Disable and enable alerts again.',410)}
   return ok?json({ok:true}):fail('Notification service could not accept the test. Check setup.',502)
 }
 if(!old){const list=await env.BUCKET.list('notification-subscriptions',10,0);if(list.length>=10)return fail('Too many registered devices. Disable an old device first.',409);try{await createRecord(env,pushPath(id),s)}catch(e){if(!await readRecord(env,pushPath(id)))throw e}}
 return json({ok:true})
}
async function notifyAdminPayment(env,origin){
 if(!pushKeys(env))return;
 try{const rows=await env.BUCKET.list('notification-subscriptions',10,0);await Promise.allSettled(rows.filter(n=>/^[a-f0-9]{64}\.json$/.test(n)).map(async n=>{const id=n.slice(0,-5),s=await readRecord(env,pushPath(id));if(!s)return;try{const ok=await sendWebPush(env,s,{payment:true},origin);if(ok==='expired')await env.BUCKET.delete(pushPath(id));else if(!ok)console.warn('Admin push delivery not accepted')}catch{console.warn('Admin push delivery failed')}}))}catch{console.warn('Admin notification unavailable')}
}
