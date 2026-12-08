self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{if(e.request.mode==='navigate')e.respondWith(fetch(e.request).catch(()=>new Response('<h1>You’re offline</h1><p>Reconnect to access your Arks campus. Your submitted work is safely stored.</p>',{headers:{'Content-Type':'text/html'}})))});


self.addEventListener("push", (event) => {
  event.waitUntil(self.registration.showNotification("ARKS Campus", {
    body: "You have a campus update. Open the campus to see what’s new.",
    icon: "/icon-192.png?v=2",
    tag: "campus-update",
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = clients.find((client) => new URL(client.url).origin === self.location.origin);
    if (existing) {
      await existing.focus();
      existing.postMessage({ type: "open-campus-updates" });
    } else await self.clients.openWindow("/?updates=1");
  })());
});
