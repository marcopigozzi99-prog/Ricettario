// Service worker del "Nostro ricettario".
// Cache-first per l'app shell: dopo la prima visita, l'app si apre anche offline.
// Quando il contenuto (ricette) viene aggiornato, cambia CACHE_NAME per invalidare la cache vecchia.
var CACHE_NAME = 'ricettario-v16';
var FILES_TO_CACHE = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png'
];

self.addEventListener('install', function(event){
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(function(cache){
      return cache.addAll(FILES_TO_CACHE.map(function(u){ return new Request(u, {cache: 'reload'}); }));
    })
  );
});

self.addEventListener('activate', function(event){
  event.waitUntil(
    caches.keys().then(function(keys){
      return Promise.all(
        keys.filter(function(k){ return k !== CACHE_NAME; })
            .map(function(k){ return caches.delete(k); })
      );
    }).then(function(){ return self.clients.claim(); })
  );
});

self.addEventListener('notificationclick', function(event){
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) || '';
  event.waitUntil(
    clients.matchAll({type:'window', includeUncontrolled:true}).then(function(list){
      for(var i=0;i<list.length;i++){
        if('focus' in list[i]){
          if(url && 'navigate' in list[i]) list[i].navigate(new URL(url, self.registration.scope).href).catch(function(){});
          return list[i].focus();
        }
      }
      if(clients.openWindow) return clients.openWindow(url ? new URL(url, self.registration.scope).href : './index.html');
    })
  );
});

/* ---- avvisi di scadenza della dispensa ----
   Le scadenze le scrive l'app in IndexedDB ('ricettario' / 'kv' / 'scadenze'): i nomi dei prodotti
   restano sul telefono. Si controllano con il "periodic sync" (Chrome su Android, app installata)
   e con la sveglia mattutina mandata dal servizio Cloudflare (push senza contenuto). */
function idbOpen(){
  return new Promise(function(res, rej){
    var r = indexedDB.open('ricettario', 1);
    r.onupgradeneeded = function(){ r.result.createObjectStore('kv'); };
    r.onsuccess = function(){ res(r.result); };
    r.onerror = function(){ rej(r.error); };
  });
}
function idbGet(key){
  return idbOpen().then(function(db){ return new Promise(function(res){
    var q = db.transaction('kv').objectStore('kv').get(key);
    q.onsuccess = function(){ db.close(); res(q.result); }; q.onerror = function(){ db.close(); res(undefined); };
  }); }).catch(function(){ return undefined; });
}
function idbSet(key, val){
  return idbOpen().then(function(db){ return new Promise(function(res){
    var tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(val, key);
    tx.oncomplete = function(){ db.close(); res(); }; tx.onerror = function(){ db.close(); res(); };
  }); }).catch(function(){});
}
function swToday(){ var d = new Date(); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }
function swDiff(a, b){ var pa = a.split('-'), pb = b.split('-'); return Math.round((Date.UTC(+pb[0], +pb[1]-1, +pb[2]) - Date.UTC(+pa[0], +pa[1]-1, +pa[2])) / 864e5); }
function scadMessage(data){
  var t = swToday(), g = (data && data.giorni >= 0) ? data.giorni : 2;
  var list = ((data && data.items) || []).map(function(it){ return {n: it.n, l: swDiff(t, it.s)}; })
    .filter(function(it){ return it.l <= g && it.l >= -1; }).sort(function(a, b){ return a.l - b.l; });
  if(!list.length) return null;
  var when = function(l){ return l < 0 ? 'scaduto ieri' : l === 0 ? 'scade oggi' : l === 1 ? 'domani' : 'tra ' + l + ' giorni'; };
  var title = list.length === 1 ? 'In scadenza: ' + list[0].n : list.length + ' prodotti da usare presto';
  var body = list.slice(0, 6).map(function(it){ return it.n + ' (' + when(it.l) + ')'; }).join(', ') + (list.length > 6 ? '…' : '');
  return {title: title, body: body, count: list.length};
}
function scadNotify(force){
  return idbGet('scadenze').then(function(data){
    if(!data || !data.on) return force ? self.registration.showNotification('Dispensa', {body: 'Dai un’occhiata alle scadenze.', tag: 'scadenze', icon: 'icon-192.png', badge: 'icon-192.png', data: {url: './#/dispensa'}}) : null;
    var m = scadMessage(data), t = swToday();
    try{ if(self.navigator && self.navigator.setAppBadge){ if(m) self.navigator.setAppBadge(m.count); else self.navigator.clearAppBadge(); } }catch(e){}
    if(!m) return force ? self.registration.showNotification('Dispensa', {body: 'Oggi niente in scadenza.', tag: 'scadenze', icon: 'icon-192.png', badge: 'icon-192.png', silent: true, data: {url: './#/dispensa'}}) : null;
    return idbGet('scadenze-ultimo').then(function(last){
      if(last === t && !force) return null;
      return idbSet('scadenze-ultimo', t).then(function(){
        return self.registration.showNotification(m.title, {body: m.body, tag: 'scadenze', renotify: true, icon: 'icon-192.png', badge: 'icon-192.png', data: {url: './#/dispensa'}});
      });
    });
  });
}
self.addEventListener('periodicsync', function(event){
  if(event.tag === 'scadenze') event.waitUntil(scadNotify(false));
});
self.addEventListener('push', function(event){
  /* su iPhone ogni sveglia deve mostrare un avviso, altrimenti il sistema la disattiva */
  event.waitUntil(scadNotify(true));
});

self.addEventListener('fetch', function(event){
  /* vecchio indirizzo del ponte: porta sempre alla 2.0 alla radice */
  try{ if(event.request.mode === 'navigate' && /\/nuova\.html$/.test(new URL(event.request.url).pathname)){ event.respondWith(Response.redirect(new URL('./index.html', self.registration.scope).href, 302)); return; } }catch(e){}
  if(event.request.method !== 'GET') return;
  /* richieste verso altri siti (Firebase per account e famiglia): mai dalla cache */
  try{ if(new URL(event.request.url).origin !== self.location.origin) return; }catch(e){ return; }
  event.respondWith(
    caches.match(event.request).then(function(cached){
      var network = fetch(event.request).then(function(resp){
        if(resp && resp.ok){
          var copy = resp.clone();
          caches.open(CACHE_NAME).then(function(cache){ cache.put(event.request, copy); });
        }
        return resp;
      }).catch(function(){ return cached; });
      return cached || network;
    })
  );
});
