// Browser-side payment state is a recovery credential, not proof of payment.
// Every publish and admin decision is independently verified by the Worker.
let paymentSettings=null,paymentStatus=null,checkoutBusy=false,adminToken='',adminOffset=0,adminRows=[],receiptURLs=[];
function paymentRecovery(){try{return JSON.parse(localStorage.getItem('mv-payment')||'null')}catch{return null}}
function storePayment(v){try{v?localStorage.setItem('mv-payment',JSON.stringify(v)):localStorage.removeItem('mv-payment')}catch{}}
function newPaymentToken(){return Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('')}
async function apiJSON(path,opts={}){const r=await fetch(path,{cache:'no-store',...opts});let v;try{v=await r.json()}catch{throw Error('Service unavailable. Try again.')}if(!r.ok){const e=Error(v.error||'Request failed.');e.status=r.status;throw e}return v}
function recoveryCode(p){return p?.id&&p?.token?p.id+'.'+p.token:''}
function supportLink(){return '<a href="https://www.instagram.com/orangepixelofficial/" target="_blank" rel="noopener noreferrer">Contact @orangepixelofficial on Instagram ↗</a>'}
function checkoutMessage(s,kind='info'){const el=$('claim-feedback')||$('checkout-status');if(el){el.textContent=s;el.dataset.kind=kind;el.hidden=!s}}
const receiptLimit=2*1024*1024;
function receiptType(file){const t=(file.type||'').toLowerCase();if(t==='image/jpg')return 'image/jpeg';if(['image/jpeg','image/png','image/webp'].includes(t))return t;if(!t){if(/\.jpe?g$/i.test(file.name))return 'image/jpeg';if(/\.png$/i.test(file.name))return 'image/png';if(/\.webp$/i.test(file.name))return 'image/webp'}return ''}
async function prepareReceipt(file){
 if(!file||!file.size)throw Error('Choose a payment receipt screenshot first.');
 if(file.size>20*1024*1024)throw Error('Receipt image is too large. Choose a screenshot smaller than 20 MB.');
 const type=receiptType(file);
 if(type&&file.size<=receiptLimit)return file.type===type?file:new Blob([file],{type});
 if(!type&&!/^(image\/)|\.(heic|heif|jpe?g|png|webp)$/i.test((file.type||'')+' '+file.name))throw Error('Choose a JPEG, PNG, WebP or readable phone image.');
 const url=URL.createObjectURL(file);
 try{
   const image=new Image();
   await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Image could not be opened. Try a JPEG or PNG screenshot.')),12000);image.onload=()=>{clearTimeout(timer);resolve()};image.onerror=()=>{clearTimeout(timer);reject(Error('This image format cannot be opened. Use a JPEG or PNG screenshot.'))};image.src=url});
   if(!image.naturalWidth||!image.naturalHeight||image.naturalWidth*image.naturalHeight>64e6)throw Error('Image dimensions are too large. Take a smaller screenshot.');
   const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
   if(!ctx)throw Error('Image processing is unavailable. Choose a screenshot under 2 MB.');
   let scale=Math.min(1,2400/Math.max(image.naturalWidth,image.naturalHeight));
   for(let pass=0;pass<3;pass++){
     canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
     for(const quality of [.9,.78,.65]){const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));if(blob?.size&&blob.size<=receiptLimit)return blob}
     scale*=.8;
   }
   throw Error('Could not reduce this receipt to 2 MB. Choose a smaller screenshot with readable text.');
 }finally{URL.revokeObjectURL(url)}
}
function checkoutHTML(){return '<div class="checkout-panel"><div class="price-heading"><div><strong>Publish one surprise</strong><small>Free to design and preview</small></div><b>₹99</b></div><div id="checkout-content"><p>Checking payment availability…</p></div><p id="checkout-status" role="status" aria-live="polite" class="status"></p></div><button class="primary" id="publish" onclick="publish()" disabled>Create share link</button>'}
async function refreshCheckout(){
 const el=$('checkout-content');if(!el)return;
 try{
   paymentSettings=await apiJSON('/api/payment/config');
   const current=paymentRecovery();
   if(current?.id&&current?.token){paymentStatus=await apiJSON('/api/payment/status/'+current.id,{headers:{Authorization:'Bearer '+current.token}})}else paymentStatus=null;
   if(!$('checkout-content'))return;drawCheckout();
 }catch(e){if($('checkout-content'))$('checkout-content').innerHTML='<p>'+esc(e.message)+'</p><button class="secondary" onclick="refreshCheckout()">Try again</button><div class="recovery-area">'+recoveryForm()+'</div>';checkoutMessage('Publishing requires a verified payment. If you already submitted a claim, contact @orangepixelofficial on Instagram.')}
}
function recoveryForm(){return '<details class="recovery-area"><summary>Already paid or redeemed? Restore your request</summary><label class="field"><span>Recovery code</span><input id="restore-payment" placeholder="Paste your private recovery code" autocomplete="off"></label><button class="secondary" onclick="restorePayment()">Restore request</button></details>'}
function drawCheckout(){
 const el=$('checkout-content'),button=$('publish');if(!el||!button)return;button.disabled=true;
 if(!paymentSettings?.enabled){el.innerHTML='<p>Publishing is temporarily unavailable. You can continue designing and previewing for free.</p>'+recoveryForm();return}
 const p=paymentRecovery(),s=paymentStatus;const price=document.querySelector('.price-heading b');if(price)price.textContent=s?.kind==='coupon'?'₹0':'₹99';
 if(s){
   const statusNames={pending:'Awaiting manual verification',approved:s.kind==='coupon'?'Gift coupon applied · ₹0':'Payment approved',published:'Surprise already published',rejected:'Payment request rejected',refunded:'Refund recorded',locked:'Publication in progress or consumed'};
   const msg={pending:'Orange Pixel will check the actual UPI receipt. Do not pay again. If you close the creator, re-add your selected memories before publishing.',approved:s.kind==='coupon'?'Your free surprise is ready to publish. No payment or receipt needed.':'You can now publish one surprise.',published:'You can retrieve your existing link without paying again.',rejected:'Contact support with your reference if you paid.',refunded:'The administrator recorded a refund. Contact support if it has not arrived.',locked:'Check again later or contact support. Do not pay again.'};
   el.innerHTML='<div class="pay-state '+esc(s.status)+'"><strong>'+esc(statusNames[s.status]||s.status)+'</strong><p>'+esc(msg[s.status]||'')+'</p>'+(s.reason?'<p>'+esc(s.reason)+'</p>':'')+'</div><div class="pay-actions"><button class="secondary" onclick="refreshCheckout()">Refresh status</button>'+(s.status==='published'?'<button class="secondary" onclick="recoverPublished()">Retrieve link</button>':'')+'</div><details class="recovery-area"><summary>Save your private recovery code</summary><p>Keep this code secret. It lets you recover this request on another browser.</p><input readonly id="payment-code" value="'+esc(recoveryCode(p))+'"><button class="secondary" onclick="copyPaymentCode()">Copy recovery code</button></details><p class="pay-support">'+supportLink()+'</p>'+(['published','rejected','refunded','locked'].includes(s.status)?'<button class="secondary" onclick="startNewPayment()">Create another surprise</button>':'');
   button.disabled=s.status!=='approved';
   return
 }
 const upi=paymentSettings.upi,query='pa='+encodeURIComponent(upi)+'&pn='+encodeURIComponent(paymentSettings.merchant)+'&am=99.00&cu=INR&tn='+encodeURIComponent('MemoryVerse publishing');
 const mobile=/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)||(/Macintosh/i.test(navigator.userAgent)&&navigator.maxTouchPoints>1);
 const app='upi://pay?'+query;
 el.innerHTML=couponCheckoutHTML(p)+'<div class="pay-progress"><span class="current">Pay ₹99</span><i></i><span>Verify</span><i></i><span>Publish</span></div><div class="upi-box"><div><span>Pay to Orange Pixel</span><strong>'+esc(upi)+'</strong></div><button class="secondary" onclick="copyUPI()">Copy UPI ID</button></div>'+(mobile?'<a class="primary upi-continue" href="'+esc(app)+'">Open UPI app <span>↗</span></a>':'<p class="pay-fallback">Open your preferred UPI app on your phone and pay ₹99 to this ID.</p>')+'<p class="pay-fallback">Verify the payee before sending. If an app does not open or your phone chooses the wrong app, copy the UPI ID and pay manually. Return here after paying.</p><div class="receipt-section"><h3>Confirm your payment</h3><p>Upload your receipt so we can verify the transaction.</p><label class="field"><span>12-digit UPI reference number</span><input id="upi-reference" inputmode="numeric" maxlength="12" autocomplete="off" placeholder="Enter bank reference / UTR" value="'+esc(p?.reference||'')+'"></label><label class="field receipt-upload"><span>Payment receipt screenshot</span><input id="payment-receipt" type="file" accept="image/*" onchange="receiptSelected()"><small>Choose a readable screenshot. Larger images are reduced to 2 MB when supported. Hide unrelated personal information.</small></label><label class="payment-confirm"><input id="paid-confirm" type="checkbox"> I have sent ₹99 and understand this request needs manual verification.</label><button type="button" class="primary" id="submit-claim" onclick="submitPayment()">Submit payment for approval</button><p id="claim-feedback" class="claim-feedback" role="status" aria-live="polite" hidden></p></div><p class="pay-support">'+supportLink()+'</p>'+recoveryForm();
}
function couponCheckoutHTML(p){return '<details class="coupon-checkout" '+(p?.couponRef?'open':'')+'><summary><span>Have a special coupon?</span><small>Redeem a free surprise</small></summary><div class="coupon-apply"><label class="field"><span>Gift code</span><input id="coupon-code" type="text" autocapitalize="characters" autocomplete="off" maxlength="40" placeholder="Enter your gift code"></label><button type="button" class="secondary" id="redeem-coupon" onclick="redeemGiftCoupon()">Apply coupon</button></div><p>One coupon unlocks one free published surprise. If you already paid, restore your payment request instead.</p><p id="coupon-feedback" class="claim-feedback" role="status" hidden></p></details>'}
window.redeemGiftCoupon=async()=>{
 if(checkoutBusy)return;const input=$('coupon-code'),button=$('redeem-coupon'),feedback=$('coupon-feedback');if(!input||!button||!feedback)return;
 const say=(text,kind='error')=>{feedback.hidden=false;feedback.textContent=text;feedback.dataset.kind=kind};
 const code=input.value.trim().toUpperCase().replace(/[\s-]/g,'');if(!/^MV[A-F0-9]{24}$/.test(code)){say('Enter the complete MemoryVerse gift code.');return}
 if(paymentStatus){say('Your existing request must be completed first.');return}
 const prev=paymentRecovery();if(prev?.reference||prev?.id){say('A payment request is already saved. Restore it or contact support before using a coupon.');return}
 checkoutBusy=true;button.disabled=true;button.textContent='Applying…';say('Checking your gift code…','info');
 try{
  const raw=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code)),couponRef=Array.from(new Uint8Array(raw),b=>b.toString(16).padStart(2,'0')).join('');
  if(prev?.couponRef&&prev.couponRef!==couponRef){say('Retry the same code from your previous attempt.');return}
  const token=prev?.token||newPaymentToken(),local={couponRef,token};storePayment(local);
  if(paymentRecovery()?.token!==token)throw Error('Browser storage is unavailable. Open the creator in Safari or Chrome first.');
  let v;try{v=await apiJSON('/api/payment/coupon/redeem',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code,token})})}catch(e){if([400,404,409,410].includes(e.status))storePayment(null);throw e}
  storePayment({id:v.id,token});paymentStatus=v;drawCheckout();checkoutMessage('Gift coupon applied. Save your recovery code, then create your share link.','success');
 }catch(e){say(e.message||'Unable to redeem. Retry the same coupon.')}finally{checkoutBusy=false;if(button.isConnected){button.disabled=false;button.textContent='Apply coupon'}}
};
window.refreshCheckout=refreshCheckout;
window.copyUPI=async()=>{try{await navigator.clipboard.writeText(paymentSettings.upi);checkoutMessage('UPI ID copied.')}catch{checkoutMessage('Select the UPI ID and copy it manually.')}};
window.copyPaymentCode=async()=>{const input=$('payment-code');try{await navigator.clipboard.writeText(input.value);checkoutMessage('Recovery code copied. Keep it private.')}catch{input.select();checkoutMessage('Select and copy your recovery code.')}};
window.receiptSelected=()=>{const f=$('payment-receipt')?.files?.[0];if(!f){checkoutMessage('');return}checkoutMessage(f.size>20*1024*1024?'This file is too large. Choose a screenshot under 20 MB.':f.size>receiptLimit?'Receipt selected. We will reduce the image before uploading.':'Receipt selected. Ready to submit.',f.size>20*1024*1024?'error':'info')};
window.submitPayment=async()=>{
 if(checkoutBusy)return;
 if(paymentRecovery()?.couponRef){checkoutMessage('Finish or retry your gift coupon first.','error');return}
 const button=$('submit-claim'),ref=$('upi-reference')?.value.trim(),file=$('payment-receipt')?.files?.[0];
 if(!button)return;
 if(!/^\d{12}$/.test(ref||'')){checkoutMessage('Enter the exact 12-digit bank reference number.','error');$('upi-reference')?.focus();return}
 if(!file||!file.size){checkoutMessage('Choose your payment receipt screenshot.','error');return}
 if(!$('paid-confirm')?.checked){checkoutMessage('Confirm that you have sent ₹99 before submitting.','error');return}
 checkoutBusy=true;button.disabled=true;button.textContent='Preparing receipt…';checkoutMessage('Preparing your receipt image…');
 let timer;
 try{
   const receipt=await prepareReceipt(file);
   const prev=paymentRecovery(),token=prev?.reference===ref&&prev?.token?prev.token:newPaymentToken(),local={reference:ref,token};
   storePayment(local);
   button.textContent='Submitting…';checkoutMessage('Uploading receipt and payment reference. Please wait…');
   const fd=new FormData();fd.append('reference',ref);fd.append('token',token);fd.append('receipt',receipt,'receipt.'+(receipt.type==='image/png'?'png':receipt.type==='image/webp'?'webp':'jpg'));
   const controller=new AbortController();timer=setTimeout(()=>controller.abort(),45000);
   const v=await apiJSON('/api/payment/claim',{method:'POST',body:fd,signal:controller.signal});
   storePayment({...local,id:v.id});paymentStatus=v;
   if(button.isConnected){drawCheckout();checkoutMessage('Request submitted. Awaiting manual verification. Save your private recovery code.','success');$('checkout-content')?.scrollIntoView({block:'nearest',behavior:'smooth'})}
 }catch(e){if(button.isConnected)checkoutMessage(e.name==='AbortError'?'Upload timed out. Retry using the same reference and receipt. Do not pay again.':(e.message==='Failed to fetch'||e.message==='Load failed'?'Network error. Retry with the same reference and receipt. Do not pay again.':e.message||'Unable to submit. Please try again.'),'error')}
 finally{clearTimeout(timer);checkoutBusy=false;if(button.isConnected){button.disabled=false;button.textContent='Submit payment for approval'}}
};
window.restorePayment=async()=>{const v=$('restore-payment')?.value.trim().match(/^([a-f0-9]{64})\.([a-f0-9]{64})$/);if(!v){checkoutMessage('Enter the complete recovery code.');return}try{const s=await apiJSON('/api/payment/status/'+v[1],{headers:{Authorization:'Bearer '+v[2]}});storePayment({id:v[1],token:v[2]});paymentStatus=s;drawCheckout();checkoutMessage('Payment request restored.')}catch(e){checkoutMessage(e.message)}};
window.startNewPayment=()=>{if(!confirm('Start another payment request? Save your previous recovery code first.'))return;storePayment(null);paymentStatus=null;drawCheckout();checkoutMessage('New payment request ready.')};
function showPublished(id,key){const url=location.origin+'/s/'+id,p=getProjects();if(!p.some(x=>x.id===id)){p.unshift({id,key,to:data.to});setProjects(p)}$('result').innerHTML='<div class="sharebox"><strong>Your surprise is ready!</strong><input readonly id="shareUrl" value="'+esc(url)+'"><button class="primary" onclick="copyLink()">Copy link</button> <a href="'+esc(url)+'" target="_blank" rel="noopener">Open surprise</a><details style="margin-top:10px"><summary>Deletion key (keep private)</summary><input readonly value="'+esc(key)+'"></details></div>';$('publishstatus').textContent='Link available.';renderProjects()}
window.recoverPublished=async()=>{const p=paymentRecovery();if(!p?.id||!p?.token)return;try{const status=await apiJSON('/api/payment/status/'+p.id,{headers:{Authorization:'Bearer '+p.token}});if(status.status!=='published')throw Error('No published surprise is available.');const raw=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('mv-delete:'+p.token+':'+p.id));const key=Array.from(new Uint8Array(raw),x=>x.toString(16).padStart(2,'0')).join('');showPublished(status.storyId,key)}catch(e){checkoutMessage(e.message)}};
