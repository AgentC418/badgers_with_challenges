self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : { title: 'Badgers with Challenges', body: 'Time to lock in!' };
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      badge: 'https://cdn-icons-png.flaticon.com/512/2964/2964514.png',
      icon: 'https://cdn-icons-png.flaticon.com/512/2964/2964514.png',
      vibrate: [200, 100, 200],
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(clients.openWindow('/'));
});
