self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('push',event=>{
 let test=false;try{test=!!event.data?.json()?.test}catch{}
 event.waitUntil(self.registration.showNotification(test?'MemoryVerse alerts are connected':'New MemoryVerse payment request',{body:test?'This device can receive admin payment alerts.':'A receipt is ready for manual review. Open the admin panel.',icon:'/admin-icon.png',badge:'/admin-icon.png',tag:test?'mv-admin-test':'mv-payment-'+Date.now(),data:{url:'/admin'}}));
});
self.addEventListener('notificationclick',event=>{event.notification.close();event.waitUntil((async()=>{const list=await self.clients.matchAll({type:'window',includeUncontrolled:true});const admin=list.find(c=>new URL(c.url).pathname==='/admin');if(admin){await admin.focus();return}await self.clients.openWindow('/admin')})())});
