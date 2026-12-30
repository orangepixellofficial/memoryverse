import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
export const testEnv={PAYMENT_UPI_ID:'testmerchant@example',PAYMENT_ADMIN_TOKEN:'a'.repeat(64)};
export const hash=s=>createHash('sha256').update(s).digest('hex');
export const auth=token=>({Authorization:'Bearer '+token});
export const decision=(id,status='approved')=>({method:'POST',headers:{...auth(testEnv.PAYMENT_ADMIN_TOKEN),'Content-Type':'application/json'},body:JSON.stringify({status,confirm:true,reason:status==='approved'?'':'Verified test rejection'})});
export function receiptForm(reference,token,bytes=Uint8Array.of(255,216,255,0)){const fd=new FormData();fd.append('reference',reference);fd.append('token',token);fd.append('receipt',new Blob([bytes],{type:'image/jpeg'}),'test.jpg');return fd}
export async function approvePayment(fetcher,form,reference='123456789012',token='b'.repeat(64)){
const r=await fetcher('/api/payment/claim',{method:'POST',body:receiptForm(reference,token)});assert.equal(r.status,201,await r.clone().text());const v=await r.json();assert.equal(v.status,'pending');assert.equal(v.receiptReady,true);assert.equal((await fetcher('/api/admin/payments/'+v.id+'/decision',decision(v.id))).status,200);form.append('paymentId',v.id);form.append('paymentToken',token);return v.id}
