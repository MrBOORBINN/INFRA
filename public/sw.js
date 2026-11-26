// INFRA & INFCLOUD Service Worker (Push Notifications + Best-Effort Background Sync Wakeup)
const CACHE_NAME = 'infra-push-cache-v1';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Best-effort Background Sync wakeup for queued offline INFCLOUD uploads & mutations
self.addEventListener('sync', (event) => {
  if (event.tag === 'infcloud-sync') {
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
        for (const client of clients) {
          client.postMessage({ type: 'INFCLOUD_FLUSH_SYNC' });
        }
      })
    );
  }
});

// Handle Background Push Events
self.addEventListener('push', (event) => {
  let data = {
    title: 'INFRA AI',
    body: 'Your AI task has completed.',
    icon: '/favicon.ico',
    tag: 'infra-notification',
    data: { url: '/' }
  };

  if (event.data) {
    try {
      data = { ...data, ...event.data.json() };
    } catch {
      data.body = event.data.text();
    }
  }

  const options = {
    body: data.body,
    icon: data.icon || '/favicon.ico',
    badge: data.icon || '/favicon.ico',
    tag: data.tag || 'infra-task-notification',
    vibrate: [100, 50, 100],
    data: data.data || { url: '/' },
    actions: [
      { action: 'open', title: 'Open INFRA' },
      { action: 'dismiss', title: 'Dismiss' }
    ]
  };

  event.waitUntil(
    self.registration.showNotification(data.title, options)
  );
});

// Handle Notification Clicks to focus or open INFRA
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  if (event.action === 'dismiss') {
    return;
  }

  const targetUrl = event.notification.data?.url || '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.includes(self.location.origin) && 'focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
