const CACHE_NAME = 'family-todo-cache-v2';

// Risorse statiche critiche da precache-are per il funzionamento offline
const PRECACHE_ASSETS = [
  '/',
  '/index.html',
  // Aggiungi qui eventuali altri asset statici se ne hai (es. font, css locale)
];

// --- Installazione ---
// Pre-carica le risorse critiche nella cache quando il SW viene installato
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      console.log('[Service Worker] Pre-caching delle risorse critiche');
      return cache.addAll(PRECACHE_ASSETS);
    }).catch((err) => {
      console.warn('[Service Worker] Errore durante il precache:', err);
    })
  );
  // Forza l'attivazione immediata del nuovo SW
  self.skipWaiting();
});

// --- Attivazione ---
// Rimuove le vecchie cache quando una nuova versione del SW viene attivata
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => {
          if (cacheName !== CACHE_NAME) {
            console.log('[Service Worker] Rimozione vecchia cache:', cacheName);
            return caches.delete(cacheName);
          }
        })
      );
    })
  );
  // Prende il controllo dei client aperti immediatamente
  self.clients.claim();
});

// --- Intercettazione Fetch (Network First per API, Cache First per statici) ---
self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);

  // Ignora schemi non HTTP/HTTPS (es. chrome-extension://, moz-extension://, data:, blob:)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return;
  }

  // STRATEGIA 1: Bypass Cache per le chiamate API di sincronizzazione
  // Se l'URL contiene '/api/' o punta al backend Render, va sempre in rete
  const isApiRequest =
    url.pathname.includes('/api/') ||
    url.hostname === 'todo-app-api-i7po.onrender.com' ||
    url.hostname.endsWith('.onrender.com') && url.hostname !== self.location.hostname;

  if (isApiRequest) {
    event.respondWith(
      fetch(request).catch(() => {
        // Se la rete cade durante una chiamata API, la richiesta fallisce
        // (La gestione del fallback locale è già in App.jsx)
        return new Response(JSON.stringify({ error: 'Offline, sync in attesa' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      })
    );
    return;
  }

  // Per richieste non GET statiche (es. POST/PUT/DELETE), lascia passare direttamente alla rete
  if (request.method !== 'GET') {
    return;
  }

  // STRATEGIA 2: Cache First per tutti gli altri asset GET (HTML, JS, CSS, icone, ecc.)
  // Prova a caricare dalla cache, se non presente va in rete e poi la salva
  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      // Ritorna la risorsa dalla cache se trovata
      if (cachedResponse) {
        return cachedResponse;
      }

      // Altrimenti, la scarica dalla rete
      return fetch(request).then((networkResponse) => {
        // Verifica che la risposta sia valida e di tipo basic (stessa origine)
        if (
          !networkResponse ||
          networkResponse.status !== 200 ||
          networkResponse.type !== 'basic'
        ) {
          return networkResponse;
        }

        // Clona la risposta perché il body può essere letto solo una volta
        // (una per salvarla in cache, una per restituirla al browser)
        const responseToCache = networkResponse.clone();

        caches.open(CACHE_NAME).then((cache) => {
          return cache.put(request, responseToCache);
        }).catch((err) => {
          console.warn('[Service Worker] Impossibile salvare in cache:', request.url, err);
        });

        return networkResponse;
      });
    }).catch(() => {
      // Fallback di navigazione su /index.html se la risorsa non è in cache e manca la rete
      if (request.mode === 'navigate') {
        return caches.match('/index.html');
      }
      return new Response('Offline', { status: 503, statusText: 'Service Unavailable' });
    })
  );
});