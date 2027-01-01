/*
 * 앰프/마이크 임명 — Service Worker (sw.js)
 * ---------------------------------------------------------------------------
 * 1) 오프라인 캐시: 앱 껍데기(HTML/CSS/JS/아이콘)를 캐시하고, 바뀐 파일은 뒤에서 조용히 새로 받습니다.
 * 2) Web Push 수신:
 *      · Firebase(FCM) 설정이 있으면 firebase-messaging-compat 으로 백그라운드 알림을 받습니다.
 *        (FCM 이 보낸 알림은 자동으로 표시되므로 여기서는 다시 표시하지 않습니다 — 중복 방지)
 *      · 설정이 없으면(로컬 테스트 모드) 일반 Web Push(JSON)를 받아 직접 표시합니다.
 * 3) 알림 클릭:
 *      · 이 앱이 직접 띄운 알림(data.cdaOwn)은 앱 창을 앞으로 가져오거나 새로 엽니다.
 *      · FCM 이 자동 표시한 알림은 FCM 의 fcm_options.link 처리에 맡깁니다.
 *
 * 참고: Firebase 공식 문서 안내대로 notificationclick 처리는 FCM 스크립트를 불러오기 전에 등록합니다.
 */
'use strict';

var VERSION = '1.5.4';
var SHELL_CACHE = 'cda-shell-' + VERSION;
var RUNTIME_CACHE = 'cda-runtime-' + VERSION;

var SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './data.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-64.png'
];

/* ------------------------------------------------------------------ 설정 */
function isFirebaseConfigReady(cfg) {
  if (!cfg || typeof cfg !== 'object') return false;
  if (!cfg.apiKey || !cfg.projectId || !cfg.appId) return false;
  if (/YOUR_|PLACEHOLDER/i.test(String(cfg.apiKey)) || /YOUR_|PLACEHOLDER/i.test(String(cfg.projectId))) return false;
  return true;
}
try {
  importScripts('firebase-config.js');
} catch (e) {
  // firebase-config.js 가 없으면 로컬 테스트 모드 (일반 Web Push만 처리)
}

/* ------------------------------------------------------------- 알림 표시 */
function showDutyNotification(title, body, opts) {
  opts = opts || {};
  var data = opts.data || {};
  data.cdaOwn = true;
  if (!data.url) data.url = './?tab=my';
  var options = {
    body: body || '',
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    lang: 'ko',
    tag: opts.tag || ('cda-' + Date.now()),
    renotify: true,
    data: data
  };
  return self.registration.showNotification(title, options);
}

/* ------------------------------------------------------- 알림 클릭 → 앱 열기
 * FCM 스크립트를 불러오기 전에 등록해야 합니다. (Firebase 문서 안내)
 * 이 앱이 직접 띄운 알림(data.cdaOwn === true)만 여기서 처리합니다. */
self.addEventListener('notificationclick', function (event) {
  var data = event.notification ? (event.notification.data || {}) : {};
  if (!data.cdaOwn) return; // FCM 자동 표시 알림 → FCM 의 fcm_options.link 가 처리
  event.notification.close();
  var targetUrl;
  try {
    targetUrl = new URL(data.url || './?tab=my', self.registration.scope).href;
  } catch (e) {
    targetUrl = self.registration.scope;
  }
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
      for (var i = 0; i < clientList.length; i++) {
        var client = clientList[i];
        if (client.url && client.url.indexOf(self.registration.scope) === 0) {
          return client.focus().then(function () {
            try { client.postMessage({ type: 'OPEN_TAB', url: targetUrl }); } catch (e) {}
          }).catch(function () {});
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
      return null;
    })
  );
});

/* ------------------------------------- Firebase(FCM) 초기화 + 백그라운드 처리 */
var FCM_READY = false;
try {
  if (isFirebaseConfigReady(self.FIREBASE_CONFIG)) {
    importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js');
    importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');
    if (!firebase.apps || !firebase.apps.length) firebase.initializeApp(self.FIREBASE_CONFIG);
    var messaging = firebase.messaging();
    messaging.onBackgroundMessage(function (payload) {
      var n = (payload && payload.notification) || {};
      var d = (payload && payload.data) || {};
      // notification 이 있으면 FCM 이 자동으로 표시하므로 중복 표시하지 않습니다.
      if (n.title || n.body) return;
      return showDutyNotification(d.title || '앰프/마이크 임명', d.body || '', {
        tag: d.tag || ('duty-' + (d.date || '')),
        data: { url: d.url || './?tab=my', date: d.date || '' }
      });
    });
    FCM_READY = true;
  }
} catch (e) {
  FCM_READY = false;
}

// Firebase(FCM)를 쓰지 않을 때: 일반 Web Push 페이로드(JSON)를 직접 처리
if (!FCM_READY) {
  self.addEventListener('push', function (event) {
    var title = '앰프/마이크 임명';
    var body = '임명 알림이 도착했습니다.';
    var data = { url: './?tab=my', date: '', tag: '' };
    try {
      if (event.data) {
        var raw = event.data.text();
        try {
          var parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            title = parsed.title || title;
            body = parsed.body || body;
            var pd = parsed.data && typeof parsed.data === 'object' ? parsed.data : {};
            data.url = parsed.url || pd.url || data.url;
            data.date = parsed.date || pd.date || '';
            data.tag = parsed.tag || pd.tag || '';
          } else if (raw) {
            body = raw;
          }
        } catch (err) {
          if (raw) body = raw;
        }
      }
    } catch (e) { /* 기본 문구 사용 */ }
    event.waitUntil(showDutyNotification(title, body, {
      tag: data.tag || ('duty-' + Date.now()),
      data: { url: data.url, date: data.date }
    }));
  });
}

/* --------------------------------------------------------------- 설치/활성 */
self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) {
      return cache.addAll(SHELL_ASSETS).catch(function (e) {
        // 일부 파일이 없어도 설치는 계속 진행
        console.warn('[sw] 일부 앱 파일을 미리 캐시하지 못했습니다.', e);
      });
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) {
        return k.indexOf('cda-') === 0 && k !== SHELL_CACHE && k !== RUNTIME_CACHE;
      }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

/* -------------------------------------------------------------------- fetch */
function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise(function (resolve) { setTimeout(function () { resolve(null); }, ms); })
  ]);
}

function offlineTextResponse() {
  return new Response('오프라인 상태입니다. 인터넷에 연결한 뒤 다시 열어 주세요.', {
    status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
  });
}

// opts.fallbackToIndex = true  → 페이지 이동(navigation): 실패 시 캐시된 index.html 반환, 캐시 키는 './index.html'
// opts.fallbackToIndex = false → 그 외 파일: 실패 시 같은 URL 의 캐시 반환
function networkFirst(req, opts) {
  opts = opts || {};
  var cacheKey = opts.fallbackToIndex ? './index.html' : req;
  return fetch(req).then(function (res) {
    if (res && res.ok) {
      var copy = res.clone();
      caches.open(SHELL_CACHE).then(function (cache) { cache.put(cacheKey, copy); }).catch(function () {});
    }
    return res;
  }).catch(function () {
    return caches.match(cacheKey, { ignoreSearch: true }).then(function (r) {
      if (r) return r;
      if (opts.fallbackToIndex) {
        return caches.match('./', { ignoreSearch: true }).then(function (root) { return root || offlineTextResponse(); });
      }
      return new Response('/* 오프라인 상태여서 이 파일을 불러오지 못했습니다. */', {
        status: 504, headers: { 'Content-Type': 'application/javascript; charset=utf-8' }
      });
    });
  });
}

function staleWhileRevalidate(req) {
  return caches.open(SHELL_CACHE).then(function (cache) {
    return cache.match(req, { ignoreSearch: true }).then(function (cached) {
      var network = fetch(req).then(function (res) {
        if (res && res.ok) cache.put(req, res.clone()).catch(function () {});
        return res;
      }).catch(function () { return null; });
      if (cached) return cached; // 바로 캐시 제공, 새 파일은 뒤에서 갱신
      return network.then(function (res) {
        if (res) return res;
        return new Response('오프라인 상태입니다.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      });
    });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }

  // 1) 같은 출처(우리 앱)
  if (url.origin === self.location.origin) {
    if (req.mode === 'navigate') {
      event.respondWith(networkFirst(req, { fallbackToIndex: true }));
      return;
    }
    // firebase-config.js 는 배포 직후 새 값을 빨리 받도록 네트워크 우선 (오프라인에서만 캐시)
    if (url.pathname.slice(-18) === 'firebase-config.js') {
      event.respondWith(networkFirst(req, { fallbackToIndex: false }));
      return;
    }
    event.respondWith(staleWhileRevalidate(req));
    return;
  }

  // 2) Firebase SDK (gstatic): 한 번 받아 두면 오프라인에서도 앱이 열리도록 캐시 사용
  if (url.hostname === 'www.gstatic.com' && url.pathname.indexOf('/firebasejs/') !== -1) {
    event.respondWith(
      caches.open(RUNTIME_CACHE).then(function (cache) {
        return cache.match(req).then(function (cached) {
          if (cached) return cached;
          return withTimeout(fetch(req), 8000).then(function (res) {
            if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()).catch(function () {});
            return res || new Response('', { status: 504 });
          }).catch(function () { return new Response('', { status: 504 }); });
        });
      })
    );
    return;
  }

  // 그 밖의 요청(Firestore 등)은 브라우저 기본 처리에 맡깁니다.
});
