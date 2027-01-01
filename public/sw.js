/*
 * 앰프•마이크 임명 — Service Worker (sw.js)  v2.1.0
 * ---------------------------------------------------------------------------
 * 1) 오프라인 캐시 · 빠른 첫 화면:
 *      · 앱 껍데기(HTML/CSS/JS/아이콘/설정)는 stale-while-revalidate —
 *        캐시가 있으면 기다리지 않고 바로 보여 주고, 새 파일은 뒤에서 조용히 받아 둡니다.
 *      · Firebase SDK(gstatic, 고정 버전 10.12.2)는 전용 캐시(cda-sdk-10.12.2)에 담아 두어
 *        두 번째 접속부터는 LTE 환경에서도 네트워크 대기 0ms 로 엽니다.
 *      · Firestore · FCM 등 API 요청(googleapis.com)은 절대 캐시하지 않고 브라우저에 맡깁니다.
 * 2) Web Push 수신:
 *      · Firebase(FCM) 설정이 있으면 firebase-messaging-compat 으로 백그라운드 알림을 받습니다.
 *        (FCM 이 보낸 알림은 자동으로 표시되므로 여기서는 다시 표시하지 않습니다 — 중복 방지)
 *      · 설정이 없으면(로컬 테스트 모드) 일반 Web Push(JSON)를 받아 직접 표시합니다.
 * 3) 알림 클릭:
 *      · 이 앱이 직접 띄운 알림(data.cdaOwn)은 앱 창을 앞으로 가져오거나 새로 엽니다.
 *      · v2.1.0: Help 알림 클릭 링크(?tab=my&helpId=...)는 주소 그대로 열고, 이미 열린 앱 창이 있으면
 *        focus + postMessage({ type: 'OPEN_HELP', helpId }) 로 즉시 응답 모달을 엽니다.
 *      · FCM 이 자동 표시한 알림은 FCM 의 fcm_options.link 처리에 맡깁니다. (링크 = ?tab=my&helpId=...)
 *
 * 참고: Firebase 공식 문서 안내대로 notificationclick 처리는 FCM 스크립트를 불러오기 전에 등록합니다.
 */
'use strict';

var VERSION = '2.1.2';
var SHELL_CACHE = 'cda-shell-' + VERSION;
var SDK_PREFIX = 'cda-sdk-';                 // Firebase SDK(고정 버전) 스크립트 전용 캐시 이름 앞부분
var SDK_CACHE = SDK_PREFIX + '10.12.2';

var SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './data.js',
  './firebase-config.js',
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
 * v2.1.2: iOS FCM 자동 표시 알림은 data.cdaOwn 이 없고, 기존 앱 창이 열려 있으면
 *         fcm_options.link 의 ?tab=my&helpId=... 쿼리를 무시하고 홈만 focus 할 수 있습니다.
 *         따라서 모든 위치(data / FCM_MSG / fcmOptions / notification.tag)에서 URL 과 helpId 를 추출해
 *         Help 알림(및 일반 알림 URL)을 이 서비스 워커가 직접 처리합니다. */
function extractClickMeta(notification) {
  var data = (notification && notification.data) || {};
  var fcm = (data && data.FCM_MSG && typeof data.FCM_MSG === 'object') ? data.FCM_MSG : {};
  var fcmData = (fcm.data && typeof fcm.data === 'object') ? fcm.data : {};
  var fcmOpt = (fcm.fcmOptions && typeof fcm.fcmOptions === 'object') ? fcm.fcmOptions : {};
  var rawUrl = data.url || fcmData.url || fcmOpt.link || '';
  var helpId = '';
  if (rawUrl) {
    try { helpId = new URL(rawUrl, self.registration.scope).searchParams.get('helpId') || ''; } catch (e) {}
  }
  if (!helpId) {
    helpId = String(data.helpRequestId || fcmData.helpRequestId || '').trim();
  }
  if (!helpId && notification && typeof notification.tag === 'string' && notification.tag.indexOf('help-') === 0) {
    var tagId = notification.tag.slice(5).trim();
    if (tagId && tagId !== 'request') helpId = tagId;
  }
  if (helpId && (!rawUrl || rawUrl.indexOf('helpId=') === -1)) {
    rawUrl = './?tab=my&helpId=' + encodeURIComponent(helpId);
  }
  return { cdaOwn: !!data.cdaOwn, rawUrl: rawUrl, helpId: helpId };
}

self.addEventListener('notificationclick', function (event) {
  var meta = extractClickMeta(event.notification);
  // 우리가 직접 표시한 알림(cdaOwn)이거나 Help 알림·명시 URL 이 있는 FCM 알림은 직접 처리!
  if (!meta.cdaOwn && !meta.helpId && !meta.rawUrl) return;
  try { if (event.stopImmediatePropagation) event.stopImmediatePropagation(); } catch (e) {}
  event.notification.close();
  var targetUrl;
  try {
    targetUrl = new URL(meta.rawUrl || './?tab=my', self.registration.scope).href;
  } catch (e) {
    targetUrl = self.registration.scope;
  }
  var helpId = meta.helpId || '';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
      for (var i = 0; i < clientList.length; i++) {
        var client = clientList[i];
        if (client.url && client.url.indexOf(self.registration.scope) === 0) {
          return client.focus().then(function () {
            try {
              if (helpId) client.postMessage({ type: 'OPEN_HELP', helpId: helpId, url: targetUrl });
              else client.postMessage({ type: 'OPEN_TAB', url: targetUrl });
            } catch (e) {}
          }).catch(function () {
            if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
          });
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
      return showDutyNotification(d.title || '앰프•마이크 임명', d.body || '', {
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
    var title = '앰프•마이크 임명';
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
// 파일 하나가 없어도(로컬 테스트 서버 등) 설치는 계속 진행합니다.
function cacheShellAssets(cache) {
  return Promise.all(SHELL_ASSETS.map(function (asset) {
    return fetch(asset).then(function (res) {
      if (res && (res.ok || res.type === 'opaque')) return cache.put(asset, res);
      return null;
    }).catch(function () { return null; });
  }));
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) {
      return cacheShellAssets(cache);
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) {
        // 이전 버전의 앱 껍데기 캐시와 옛 SDK 버전 캐시만 정리 (지금 쓰는 껍데기·SDK 캐시는 유지)
        return k.indexOf('cda-') === 0 && k !== SHELL_CACHE && k !== SDK_CACHE;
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

/*
 * stale-while-revalidate — 캐시가 있으면 즉시 그 응답을 돌려주고, 새 파일은 뒤에서 받아 캐시를 갱신합니다.
 *   · cacheKey 를 주면 그 키로 캐시를 찾고 저장합니다 (예: 페이지 이동 → './index.html').
 *   · 캐시가 없으면 네트워크를 기다리고, 네트워크도 실패하면 오프라인 안내를 돌려줍니다.
 *   · event.waitUntil 로 백그라운드 갱신을 붙잡아 두어, 응답을 먼저 보낸 뒤에도 갱신이 끝까지 이어집니다.
 */
function staleWhileRevalidate(event, req, cacheKey) {
  var key = cacheKey || req;
  return caches.open(SHELL_CACHE).then(function (cache) {
    return cache.match(key, { ignoreSearch: true, ignoreVary: true }).then(function (cached) {
      var network = fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          cache.put(key, copy).catch(function () {});
        }
        return res;
      }).catch(function () { return null; });
      if (cached) {
        if (event && event.waitUntil) event.waitUntil(network.then(function () {}, function () {}));
        return cached; // 바로 캐시 제공, 새 파일은 뒤에서 갱신
      }
      return network.then(function (res) {
        if (res) return res;
        if (cacheKey === './index.html') {
          return caches.match('./', { ignoreSearch: true, ignoreVary: true }).then(function (root) {
            return root || offlineTextResponse();
          });
        }
        return offlineTextResponse();
      });
    });
  });
}

// Firebase SDK(gstatic, 고정 버전) — cache-first. 한 번 받아 두면 다음부터 네트워크를 기다리지 않습니다.
function cacheFirstSdk(req, cacheName) {
  return caches.open(cacheName).then(function (cache) {
    return cache.match(req, { ignoreVary: true }).then(function (cached) {
      if (cached) return cached; // 두 번째 접속부터 네트워크 대기 0ms
      var network = fetch(req).then(function (res) {
        if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()).catch(function () {});
        return res;
      });
      return withTimeout(network, 8000).then(function (res) {
        return res || new Response('', { status: 504 });
      }).catch(function () { return new Response('', { status: 504 }); });
    });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }

  // 1) 같은 출처(우리 앱 껍데기) — 캐시 먼저(즉시 열림) + 뒤에서 새 파일로 갱신
  if (url.origin === self.location.origin) {
    if (req.mode === 'navigate') {
      event.respondWith(staleWhileRevalidate(event, req, './index.html'));
      return;
    }
    event.respondWith(staleWhileRevalidate(event, req));
    return;
  }

  // 2) Firebase SDK (gstatic, 고정 버전만): 전용 캐시에 담아 두고 꺼내 씁니다.
  if (url.hostname === 'www.gstatic.com' && url.pathname.indexOf('/firebasejs/') === 0) {
    var m = url.pathname.match(/^\/firebasejs\/([0-9]+\.[0-9]+\.[0-9]+)\//);
    if (m) {
      event.respondWith(cacheFirstSdk(req, SDK_PREFIX + m[1]));
      return;
    }
    // 버전이 고정되지 않은(latest 등) 주소는 캐시하지 않고 브라우저 기본 처리에 맡깁니다.
    return;
  }

  // 3) 그 밖의 요청(Firestore · firebaseinstallations · FCM API 등 googleapis.com)은
  //    절대 캐시하지 않고 브라우저 기본 처리에 맡깁니다.
});
