const CACHE_NAME = 'family-todo-cache-v1';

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
  const url = new URL(event.request.url);

  // STRATEGIA 1: Bypass Cache per le chiamate API di sincronizzazione
  // Se l'URL contiene '/api/', va sempre prima in rete (Network Only / Network First)
  if (url.pathname.includes('/api/')) {
    event.respondWith(
      fetch(event.request)
        .catch(() => {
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

  // STRATEGIA 2: Cache First per tutti gli altri asset (HTML, JS, CSS, icone, ecc.)
  // Prova a caricare dalla cache, se non presente va in rete e poi la salva
  event.respondWith(
    caches.match(event.request).then((response) => {
      // Ritorna la risorsa dalla cache se trovata
      if (response) {
        return response;
      }

      // Altrimenti, la scarica dalla rete
      return fetch(event.request).then((networkResponse) => {
        // Verifica che la risposta sia valida
        if (!networkResponse || networkResponse.status !== 200 || networkResponse.type !== 'basic') {
          return networkResponse;
        }

        // Clona la risposta perché il body può essere letto solo una volta
        // (una per salvarla in cache, una per restituirla al browser)
        const responseToCache = networkResponse.clone();

        caches.open(CACHE_NAME).then((cache) => {
          cache.put(event.request, responseToCache);
        });

        return networkResponse;
      });
    }).catch(() => {
        // Opzionale: se non c'è rete e l'asset non è in cache, mostra una pagina offline generica
        // (Per questa PWA, ci aspettiamo che /index.html sia sempre in cache)
    })
  );
});