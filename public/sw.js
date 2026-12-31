const CACHE_NAME = 'nfd-repairs-v6'

self.addEventListener('install', (event) => {
  self.skipWaiting()
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll([
        '/login',
      ])
    })
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)

  // Private records and photos must be checked against the server on every
  // request, including images and downloads opened in their own tab.
  if ((url.origin === self.location.origin && (url.pathname.startsWith('/api/') || url.pathname.startsWith('/i/'))) || request.cache === 'no-store') {
    event.respondWith(fetch(request, { cache: 'no-store' }))
    return
  }

  // Network-first for navigation requests (HTML pages) - always get fresh content
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          // Do not cache redirected or explicitly non-cacheable documents.
          if (response.ok && !response.redirected && !/no-store|private/i.test(response.headers.get('Cache-Control') || '')) {
            const responseClone = response.clone()
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, responseClone)
            })
          }
          return response
        })
        .catch(() => {
          return caches.match(request).then((response) => {
            return response || caches.match('/login')
          })
        })
    )
    return
  }

  // Cache-first for static assets (JS, CSS, images)
  if (request.destination === 'script' || request.destination === 'style' || request.destination === 'image') {
    event.respondWith(
      caches.match(request).then((response) => {
        return response || fetch(request).then((fetchResponse) => {
          if (fetchResponse.ok) {
            const responseClone = fetchResponse.clone()
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, responseClone)
            })
          }
          return fetchResponse
        })
      })
    )
    return
  }

  // Default: try network, fall back to cache
  event.respondWith(
    fetch(request).catch(() => {
      return caches.match(request)
    })
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => {
          if (cacheName !== CACHE_NAME) {
            return caches.delete(cacheName)
          }
        })
      )
    }).then(() => {
      return self.clients.claim()
    })
  )
})

async function pushReceipt(deliveryId, action) {
  if (!deliveryId) return
  try {
    await fetch('/api/notifications/history', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: deliveryId, kind: action })
    })
  } catch { /* Device may temporarily be offline. */ }
}

// Push notification handler with enhanced customization
self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : {}
  const title = data.title || 'NFD Repairs'
  
  // Determine notification type and customize accordingly
  const notificationType = data.type || 'default'
  
  // Custom vibration patterns based on notification type
  const vibrationPatterns = {
    'BOOKING_CHECKIN_COMPLETE': [150, 100, 150],
    'NEW_JOB': [200, 100, 200, 100, 200],
    'ACTION_REQUIRED': [250, 100, 250],
    'CALL_INCOMING': [300, 100, 300],
    'CALL_UNAVAILABLE': [300, 100, 300],
    'CUSTOMER_REPLY': [150, 80, 150],
    'WARRANTY_REPLY': [300, 100, 300],
    'CALL_ENQUIRY': [250, 100, 250],
    'CALLBACK_REMINDER': [300, 100, 300],
    'REPEAT_CALLER': [300, 100, 300],
    'PAYMENT': [120, 80, 120],
    'WARRANTY_CLAIM': [300, 100, 300, 100, 300], // Urgent pattern (customer needs help)
    'PARTS_ARRIVED': [300, 100, 300], // Urgent pattern
    'READY_TO_COLLECT': [100, 50, 100, 50, 100, 50, 100], // Happy pattern
    'URGENT': [500, 200, 500], // Strong urgent pattern
    'default': [200, 100, 200]
  }
  
  // Custom tags for notification grouping
  const tag = typeof data.tag === 'string' ? data.tag : notificationType + '-' + (data.jobId || Date.now())
  
  // Determine if notification should be silent (for low priority updates)
  const silent = Boolean(data.silent || ['STATUS_UPDATE', 'JOB_UPDATE', 'QUOTE_DECLINED', 'ENQUIRY_UPDATE'].includes(notificationType))
  
  // Require interaction for important notifications
  const requireInteraction = ['WARRANTY_CLAIM', 'WARRANTY_REPLY', 'CALL_UNAVAILABLE', 'PARTS_ARRIVED', 'READY_TO_COLLECT', 'URGENT', 'ACTION_REQUIRED', 'CALLBACK_REMINDER', 'REPEAT_CALLER', 'CUSTOMER_ARRIVED'].includes(notificationType)
  
  const options = {
    body: data.body || 'New notification',
    icon: '/icons/icon-192x192.svg',
    badge: '/icons/icon-96x96.svg',
    ...(silent ? {} : { vibrate: vibrationPatterns[notificationType] || vibrationPatterns.default }),
    tag: tag, // Groups notifications by job
    renotify: true, // Re-alert even if notification with same tag exists
    requireInteraction: requireInteraction, // Stays visible until user interacts
    silent: silent,
    timestamp: Date.now(),
    data: {
      url: data.url || '/app/jobs',
      jobId: data.jobId,
      deliveryId: data.deliveryId,
      type: notificationType,
      timestamp: Date.now()
    },
    actions: [
      {
        action: 'view',
        title: 'View',
        icon: '/icons/icon-96x96.svg'
      },
      {
        action: 'close',
        title: '✕ Dismiss',
      },
    ],
  }
  
  // Add image for specific notification types
  if (notificationType === 'READY_TO_COLLECT' || notificationType === 'PARTS_ARRIVED') {
    options.image = '/icons/icon-512x512.svg' // Large image for important notifications
  }

  event.waitUntil(self.registration.showNotification(title, options).then(() => pushReceipt(data.deliveryId, 'displayed')))
})

// Notification click handler
self.addEventListener('notificationclick', (event) => {
  event.notification.close()

  if (event.action === 'view' || !event.action) {
    const candidate = new URL(event.notification.data?.url || '/app/jobs', self.location.origin)
    const urlToOpen = candidate.origin === self.location.origin && candidate.pathname.startsWith('/app/') ? candidate.href : '/app/jobs'
    
    event.waitUntil(
      Promise.all([pushReceipt(event.notification.data?.deliveryId, 'opened'), clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
        // Check if there's already a window open
        for (const client of clientList) {
          if (client.url.includes('/app') && 'focus' in client) {
            return client.navigate(urlToOpen).then(windowClient => windowClient?.focus())
          }
        }
        // If no window is open, open a new one
        if (clients.openWindow) {
          return clients.openWindow(urlToOpen)
        }
      })])
    )
  }
})
