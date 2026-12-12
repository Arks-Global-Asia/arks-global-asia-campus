self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{if(e.request.mode==='navigate')e.respondWith(fetch(e.request).catch(()=>new Response('<h1>You’re offline</h1><p>Reconnect to access your Arks campus. Your submitted work is safely stored.</p>',{headers:{'Content-Type':'text/html'}})))});


self.addEventListener("push", (event) => {
  let data;
  try { data = event.data?.json(); } catch {}
  const rich = data?.type === "campus-update" && typeof data.title === "string" && data.title.trim();
  const priority = data?.priority === "urgent" ? "Urgent · " : data?.priority === "important" ? "Important · " : "";
  const title = rich ? priority + data.title.slice(0, 160) : "ARKS Campus";
  const body = rich && typeof data.body === "string" ? data.body.slice(0, 320) : "";
  event.waitUntil((async () => {
    await self.registration.showNotification(title, {
      body: body || "Open ARKS Campus to view this update.",
      icon: "/icon-192.png?v=2",
      ...(rich && typeof data.id === "string" && { tag: `campus-update-${data.id}` }),
      ...(!rich && { tag: "campus-update" }),
    });
    const clients = await self.clients.matchAll({ type: "window" });
    clients.forEach((client) => client.postMessage({ type: "campus-notification-received" }));
  })());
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
