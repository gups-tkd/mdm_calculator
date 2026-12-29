const CACHE_NAME = 'mdm-calculator-v59';
const REMINDER_CACHE_NAME = 'mdm-reminder-meta-v1';
const REMINDER_STATE_URL = './__mdm_reminder_state__.json';

const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './manifest.json',
  './icon.png'
];

function getISTInfo(nowDate) {
  const d = nowDate || new Date();
  // Convert to IST (UTC + 05:30 = +330 minutes) reliably regardless of device timezone
  const utcMs = d.getTime() + d.getTimezoneOffset() * 60000;
  const ist = new Date(utcMs + 330 * 60000);
  const y = ist.getFullYear();
  const m = String(ist.getMonth() + 1).padStart(2, '0');
  const day = String(ist.getDate()).padStart(2, '0');
  return {
    iso: `${y}-${m}-${day}`,
    monthKey: `${y}-${m}`,
    dow: ist.getDay(),
    minutesOfDay: ist.getHours() * 60 + ist.getMinutes()
  };
}

async function readReminderState() {
  try {
    const cache = await caches.open(REMINDER_CACHE_NAME);
    const resp = await cache.match(REMINDER_STATE_URL);
    if (!resp) return null;
    return await resp.json();
  } catch (e) {
    return null;
  }
}

async function writeReminderState(obj) {
  try {
    const cache = await caches.open(REMINDER_CACHE_NAME);
    await cache.put(
      REMINDER_STATE_URL,
      new Response(JSON.stringify(obj), {
        headers: { 'Content-Type': 'application/json' }
      })
    );
  } catch (e) {}
}

function isHolidayInConfig(iso, holidays) {
  if (!Array.isArray(holidays)) return false;
  for (const h of holidays) {
    if (h && h.start && h.end && iso >= h.start && iso <= h.end) return true;
  }
  return false;
}

async function evaluateAndNotifyFromSW() {
  try {
    const cfg = await readReminderState();
    if (!cfg || cfg.enabled === false) return;

    const ist = getISTInfo(new Date());
    // केवल 12:00 PM (720 मिनट) या उसके बाद ही सूचना दें
    if (ist.minutesOfDay < 12 * 60) return;

    // अवकाश, रविवार, या पहले से दर्ज होने पर कोई मैसेज नहीं देना
    if (ist.dow === 0) return;
    if (isHolidayInConfig(ist.iso, cfg.holidays)) return;
    if (Array.isArray(cfg.entriesKeys) && cfg.entriesKeys.includes(ist.iso)) return;
    if (Array.isArray(cfg.lockedMonths) && cfg.lockedMonths.includes(ist.monthKey)) return;
    if (cfg.notifiedDate === ist.iso) return;

    cfg.notifiedDate = ist.iso;
    await writeReminderState(cfg);

    const msg =
      cfg.message ||
      'आपने अभी तक मिड डे मील के डाटा मोबाइल एप्प (ऑफलाइन) पर दर्ज नही किया, दर्ज करें।';

    await self.registration.showNotification('MDM Calculator — दैनिक रिमाइंडर', {
      body: msg,
      icon: './icon.png',
      badge: './icon.png',
      tag: 'mdm-12pm-reminder-' + ist.iso,
      renotify: true,
      requireInteraction: true,
      vibrate: [200, 100, 200],
      data: { url: './?open=entry' }
    });
  } catch (e) {}
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        ASSETS_TO_CACHE.map((url) =>
          fetch(new Request(url, { cache: 'reload' }))
            .then((resp) => {
              if (resp && resp.ok) return cache.put(url, resp);
            })
            .catch(() => cache.add(url).catch(() => {}))
        )
      )
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE_NAME && k !== REMINDER_CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
      .then(() => evaluateAndNotifyFromSW())
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SYNC_REMINDER_CONFIG') {
    event.waitUntil(
      (async () => {
        try {
          const prev = (await readReminderState()) || {};
          const mergedNotified =
            data.notifiedDate && (!prev.notifiedDate || data.notifiedDate >= prev.notifiedDate)
              ? data.notifiedDate
              : prev.notifiedDate || '';

          const nextState = {
            enabled: data.enabled !== false,
            message:
              data.message ||
              'आपने अभी तक मिड डे मील के डाटा मोबाइल एप्प (ऑफलाइन) पर दर्ज नही किया, दर्ज करें।',
            holidays: Array.isArray(data.holidays) ? data.holidays : [],
            entriesKeys: Array.isArray(data.entriesKeys) ? data.entriesKeys : [],
            lockedMonths: Array.isArray(data.lockedMonths) ? data.lockedMonths : [],
            notifiedDate: mergedNotified
          };
          await writeReminderState(nextState);

          // Cancel any old scheduled trigger notifications and close active notification if today is now entered/holiday
          const ist = getISTInfo(new Date());
          const todayDone =
            !nextState.enabled ||
            ist.dow === 0 ||
            isHolidayInConfig(ist.iso, nextState.holidays) ||
            nextState.entriesKeys.includes(ist.iso);

          const existing = await self.registration.getNotifications({ includeTriggered: true });
          for (const n of existing) {
            if (n.tag && n.tag.startsWith('mdm-12pm-scheduled-')) {
              n.close();
            }
            if (todayDone && n.tag === 'mdm-12pm-reminder-' + ist.iso) {
              n.close();
            }
          }

          // Also schedule TimestampTrigger if supported by browser
          if (
            nextState.enabled &&
            data.nextTimestamp &&
            typeof self.TimestampTrigger === 'function'
          ) {
            await self.registration.showNotification('MDM Calculator — दैनिक रिमाइंडर', {
              body: nextState.message,
              icon: './icon.png',
              badge: './icon.png',
              tag: 'mdm-12pm-scheduled-' + (data.nextIso || 'next'),
              showTrigger: new self.TimestampTrigger(data.nextTimestamp),
              data: { url: './?open=entry' }
            });
          }

          await evaluateAndNotifyFromSW();
        } catch (e) {}
      })()
    );
  }
});

// Background wakeups even when the app is completely closed
self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'mdm-daily-12pm-check') {
    event.waitUntil(evaluateAndNotifyFromSW());
  }
});

self.addEventListener('sync', (event) => {
  if (event.tag === 'mdm-reminder-sync') {
    event.waitUntil(evaluateAndNotifyFromSW());
  }
});

self.addEventListener('push', (event) => {
  event.waitUntil(evaluateAndNotifyFromSW());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notifData = event.notification.data || {};
  const targetUrl = notifData.url || './?open=entry';
  const shouldNavigate = notifData.navigate !== false;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          if (shouldNavigate) {
            client.navigate(targetUrl).catch(() => {});
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  // Network-first (bypassing browser HTTP cache) so GitHub updates load immediately
  if (event.request.mode === 'navigate' || event.request.url.endsWith('.html')) {
    event.respondWith(
      fetch(new Request(event.request.url, { cache: 'no-cache' }))
        .then((resp) => {
          if (resp && resp.status === 200) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return resp;
        })
        .catch(() => caches.match(event.request).then((c) => c || caches.match('./index.html')))
    );
    return;
  }

  // Cache-first for static assets
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request)
        .then((resp) => {
          if (resp && resp.status === 200 && event.request.url.startsWith(self.location.origin)) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return resp;
        })
        .catch(() => caches.match('./index.html'));
    })
  );
});
