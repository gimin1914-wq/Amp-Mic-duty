/*
 * 앰프•마이크 임명 — app.js
 * ---------------------------------------------------------------------------
 * · 로컬 테스트 모드(localStorage)와 Firebase 모드(Firestore)를 같은 코드로 동작시킵니다.
 * · 로그인/승인: 이름 + 비밀번호(SHA-256 + 사용자별 salt). 관리자가 승인해야 로그인됩니다.
 * · 알림 시각 계산은 scripts/send_notifications.py 와 같은 규칙을 씁니다.
 */
(function () {
  'use strict';

  /* =========================================================================
   * 0. 도우미
   * ========================================================================= */
  var APP_VERSION = '2.1.0';
  var FIREBASE_SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
  var DEMO_KEY = 'cda_demo_store_v2';
  var SESSION_KEY = 'cda_session_v1';
  var CACHE_KEY = 'cda_cache_v1'; // v1.5.5: Stale-While-Revalidate 즉시 표시 캐시 (Firebase 모드 · 로그인 세션 전용)
  var CACHE_MAX_ASSIGNMENTS = 1200;
  var CACHE_MAX_LOGS = 25;
  var THEME_KEY = 'cda_theme_v1'; // 화면 테마: 'light' | 'dark' 저장, 없으면 'system'(기기 설정 따름)
  var KST_OFFSET_MS = 9 * 3600 * 1000;
  var HOUR_MS = 3600 * 1000;
  var DAY_MS = 24 * HOUR_MS;
  var GRACE_MS = 60 * 60 * 1000; // 발송기가 예정 시각 이후 이 시간 안에 실행되면 발송 (send_notifications.py 와 동일)

  function $(sel, root) { return (root || document).querySelector(sel); }
  var ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(v) { return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) { return ESC_MAP[c]; }); }
  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /* =========================================================================
   * 0-1. 화면 테마 (시스템 · 화이트 · 다크) — v1.5.0
   *   · 저장값: localStorage 'cda_theme_v1' = 'light' | 'dark' (없으면 시스템 설정)
   *   · 적용: <html data-theme="light|dark"> + <meta name="theme-color"> 갱신
   * ========================================================================= */
  var THEME_META = { light: '#f2f4f6', dark: '#101012' };
  function readStoredTheme() {
    var v = null;
    try { v = localStorage.getItem(THEME_KEY); } catch (e) {}
    return (v === 'light' || v === 'dark') ? v : 'system';
  }
  function systemPrefersDark() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches); } catch (e) { return false; }
  }
  function effectiveTheme(t) {
    if (t === 'light' || t === 'dark') return t;
    return systemPrefersDark() ? 'dark' : 'light';
  }
  function applyTheme(t) {
    var root = document.documentElement;
    if (!root) return;
    if (t === 'light' || t === 'dark') root.setAttribute('data-theme', t);
    else root.removeAttribute('data-theme');
    var meta = document.getElementById('theme-color-meta');
    if (meta) meta.setAttribute('content', THEME_META[effectiveTheme(t)] || THEME_META.light);
  }
  function setThemePreference(t) {
    if (t !== 'light' && t !== 'dark') t = 'system';
    try {
      if (t === 'system') localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, t);
    } catch (e) {}
    applyTheme(t);
    render({ keepScroll: true });
  }
  function themeSegmentHtml() {
    var cur = readStoredTheme();
    var icons = {
      system: '<svg class="theme-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2.5"/><path d="M8 20h8M12 16v4"/></svg>',
      light: '<svg class="theme-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.2 5.2l1.6 1.6M17.2 17.2l1.6 1.6M18.8 5.2l-1.6 1.6M6.8 17.2l-1.6 1.6"/></svg>',
      dark: '<svg class="theme-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a6.8 6.8 0 0 0 10.5 10.5z"/></svg>'
    };
    var opts = [
      { v: 'system', l: '시스템' },
      { v: 'light', l: '화이트' },
      { v: 'dark', l: '다크' }
    ];
    var desc = cur === 'system'
      ? ('기기 설정 따름 · 지금 ' + (effectiveTheme('system') === 'dark' ? '다크' : '화이트'))
      : (cur === 'light' ? '밝은 화이트 모드' : '어두운 다크 모드');
    return '<div class="theme-block" id="theme-setting">' +
      '<div class="theme-head"><div class="theme-title">화면 테마</div><div class="theme-desc">' + esc(desc) + '</div></div>' +
      '<div class="theme-seg" role="radiogroup" aria-label="화면 테마">' + opts.map(function (o) {
        var on = cur === o.v;
        return '<button type="button" class="theme-seg-btn' + (on ? ' active' : '') + '" role="radio" aria-checked="' + on + '" data-action="set-theme" data-theme-value="' + o.v + '">' +
          icons[o.v] + '<span>' + o.l + '</span></button>';
      }).join('') + '</div></div>';
  }

  var SEED = window.DUTY_DATA || {};
  var DUTY_KEYS = ['mic1', 'mic2', 'audio', 'video'];
  var DUTY_META = SEED.duties || {
    mic1: { key: 'mic1', group: 'mic', label: '이동 마이크 1', shortLabel: 'MIC1', fullLabel: '이동 마이크 1 (MIC1)', needsArrival: false },
    mic2: { key: 'mic2', group: 'mic', label: '이동 마이크 2', shortLabel: 'MIC2', fullLabel: '이동 마이크 2 (MIC2)', needsArrival: false },
    audio: { key: 'audio', group: 'av', label: '오디오', shortLabel: '오디오', fullLabel: '회중 앰프 · 오디오', needsArrival: true },
    video: { key: 'video', group: 'av', label: '비디오', shortLabel: '비디오', fullLabel: '회중 앰프 · 비디오', needsArrival: true }
  };
  var DEFAULT_NOTIFY = SEED.defaultNotifySettings || { dayBeforeEvening: true, dayBeforeSame: false, hours3: true, hours2: false, hours1: false };

  /* =========================================================================
   * 1. 한국 시간(KST) 계산 — 기기 시간대와 상관없이 항상 한국 시간 기준
   * ========================================================================= */
  var DOW_KEYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  var DOW_KO = { sunday: '일요일', monday: '월요일', tuesday: '화요일', wednesday: '수요일', thursday: '목요일', friday: '금요일', saturday: '토요일' };
  var DOW_SHORT = { sunday: '일', monday: '월', tuesday: '화', wednesday: '수', thursday: '목', friday: '금', saturday: '토' };

  /* =========================================================================
   * v2.0.0: Help 요청
   *   · 평일 집회(목요일 등) 사유 8개 / 주말 집회(토·일) 사유 4개 — 임명 날짜의 dayType·요일로 자동 판별
   *   · 다가오는 임명 카드의 사유 4개 (외부 강연 · 병가 · 졸업식 · 기타)
   *   · 관리자 설정(config/app.helpRequestEnabled, 기본 true)이 false면 모든 버튼·메뉴를 숨깁니다.
   *   · HELP_TRIGGER_URL(또는 window.FIREBASE_CONFIG.helpTriggerUrl · config.helpTriggerUrl)이 있으면
   *     요청 저장 직후 즉시 알림 트리거를 fire-and-forget 으로 호출합니다. (방법 A — Cloudflare Worker)
   * ========================================================================= */
  var HELP_WEEKDAY_REASONS = ['사회', '기도', '10분 연설', '영보찾', '성경 낭독', '실연', '프로', '회중성서연구'];
  var HELP_WEEKEND_REASONS = ['공강', '파사', '낭독', '기도'];
  var HELP_UPCOMING_REASONS = ['외부 강연', '병가', '졸업식', '기타'];
  // v2.1.0: Help 응답(수락/거부) · 알림 클릭 링크(?helpId=) · 실시간 지원 플로팅 알림
  var HELP_UNAVAILABLE_REASONS = ['대면 집회 참석 불가', '외부 강연', '병가', '졸업식', '기타'];
  var HELP_DECLINED_KEY = 'cda_help_declined_v1'; // 거부한 helpId 기록 (localStorage)
  var HELP_BANNER_MS = 5000; // 지원 소식 플로팅 알림 표시 시간
  var HELP_TRIGGER_URL = '';
  function isWeekendAssignment(a) {
    if (!a) return false;
    var dt = String(a.dayType || '').trim().toLowerCase();
    if (dt === 'sat' || dt === 'sun' || dt === 'saturday' || dt === 'sunday' || dt === '토' || dt === '일' || dt === '토요일' || dt === '일요일') return true;
    if (a.date) {
      var dow = dowOfDate(a.date);
      if (dow === 'saturday' || dow === 'sunday') return true;
    }
    return false;
  }
  function helpReasonsFor(a) {
    return isWeekendAssignment(a) ? HELP_WEEKEND_REASONS.slice() : HELP_WEEKDAY_REASONS.slice();
  }
  function helpRequestEnabled() {
    return !(state && state.config && state.config.helpRequestEnabled === false);
  }
  function helpTriggerUrl() {
    var fromCfg = (window.FIREBASE_CONFIG && window.FIREBASE_CONFIG.helpTriggerUrl) || '';
    var fromState = (state && state.config && state.config.helpTriggerUrl) || '';
    return String(fromCfg || fromState || HELP_TRIGGER_URL || '').trim();
  }

  function kstToMs(dateStr, timeStr) {
    var dp = String(dateStr || '').split('-').map(Number);
    var tp = String(timeStr || '00:00').split(':').map(Number);
    if (dp.length !== 3 || isNaN(dp[0]) || isNaN(dp[1]) || isNaN(dp[2])) return NaN;
    var hh = isNaN(tp[0]) ? 0 : tp[0];
    var mm = isNaN(tp[1]) ? 0 : tp[1];
    return Date.UTC(dp[0], dp[1] - 1, dp[2], hh, mm, 0, 0) - KST_OFFSET_MS;
  }
  function kstParts(ms) {
    var d = new Date(ms + KST_OFFSET_MS);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes(), dow: d.getUTCDay() };
  }
  function kstDateOfMs(ms) { var p = kstParts(ms); return p.y + '-' + pad2(p.m) + '-' + pad2(p.d); }
  function hhmmOfMs(ms) { var p = kstParts(ms); return pad2(p.hh) + pad2(p.mm); }
  function msToDisplay(ms) { var p = kstParts(ms); return { date: p.m + '월 ' + p.d + '일 (' + DOW_SHORT[DOW_KEYS[p.dow]] + ')', time: pad2(p.hh) + ':' + pad2(p.mm) }; }

  function dateObj(dateStr) {
    var p = String(dateStr || '').split('-').map(Number);
    return new Date(Date.UTC(p[0], (p[1] || 1) - 1, p[2] || 1));
  }
  function shiftDate(dateStr, deltaDays) {
    var d = dateObj(dateStr);
    d.setUTCDate(d.getUTCDate() + deltaDays);
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
  }
  function dowOfDate(dateStr) { return DOW_KEYS[dateObj(dateStr).getUTCDay()]; }
  function dateDiffDays(fromDateStr, toDateStr) {
    return Math.round((dateObj(toDateStr).getTime() - dateObj(fromDateStr).getTime()) / DAY_MS);
  }
  function isValidDateStr(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(dateObj(s).getTime()); }
  function isValidTimeStr(s) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || '')); }
  function monthKey(dateStr) { return String(dateStr || '').slice(0, 7); }
  function monthLabel(key) { var p = String(key).split('-'); return Number(p[1]) + '월'; }
  function monthLabelFull(key) { var p = String(key).split('-'); return p[0] + '년 ' + Number(p[1]) + '월'; }
  function dateLabel(dateStr) { var d = dateObj(dateStr); return (d.getUTCMonth() + 1) + '월 ' + d.getUTCDate() + '일 (' + DOW_SHORT[DOW_KEYS[d.getUTCDay()]] + ')'; }
  function dateShort(dateStr) { var d = dateObj(dateStr); return (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + ' (' + DOW_SHORT[DOW_KEYS[d.getUTCDay()]] + ')'; }
  function time12(t) {
    var p = String(t || '00:00').split(':').map(Number);
    var hh = p[0] || 0, mm = p[1] || 0;
    var ap = hh < 12 ? '오전' : '오후';
    var h12 = hh % 12; if (h12 === 0) h12 = 12;
    return ap + ' ' + h12 + ':' + pad2(mm);
  }
  function fmtRelativeDay(atMs, meetingDate) {
    var diff = dateDiffDays(kstDateOfMs(atMs), meetingDate);
    if (diff === 0) return '오늘';
    if (diff === 1) return '내일';
    var p = kstParts(atMs);
    return p.m + '월 ' + p.d + '일';
  }

  /* =========================================================================
   * 2. SHA-256 (Web Crypto 우선, 없으면 순수 JS) + 비밀번호 해시
   * ========================================================================= */
  var SHA_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
  function utf8Bytes(text) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text);
    var encoded = unescape(encodeURIComponent(text));
    var out = new Uint8Array(encoded.length);
    for (var i = 0; i < encoded.length; i++) out[i] = encoded.charCodeAt(i);
    return out;
  }
  function sha256Fallback(text) {
    var bytes = utf8Bytes(text);
    var l = bytes.length;
    var bitLen = l * 8;
    var total = Math.ceil((l + 1 + 8) / 64) * 64;
    var msg = new Uint8Array(total);
    msg.set(bytes);
    msg[l] = 0x80;
    var hi = Math.floor(bitLen / 0x100000000);
    var lo = bitLen >>> 0;
    msg[total - 8] = (hi >>> 24) & 255; msg[total - 7] = (hi >>> 16) & 255; msg[total - 6] = (hi >>> 8) & 255; msg[total - 5] = hi & 255;
    msg[total - 4] = (lo >>> 24) & 255; msg[total - 3] = (lo >>> 16) & 255; msg[total - 2] = (lo >>> 8) & 255; msg[total - 1] = lo & 255;
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var w = new Uint32Array(64);
    for (var off = 0; off < total; off += 64) {
      var i;
      for (i = 0; i < 16; i++) {
        w[i] = ((msg[off + i * 4] << 24) | (msg[off + i * 4 + 1] << 16) | (msg[off + i * 4 + 2] << 8) | msg[off + i * 4 + 3]) >>> 0;
      }
      for (i = 16; i < 64; i++) {
        var s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        var s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (i = 0; i < 64; i++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + SHA_K[i] + w[i]) >>> 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return H.map(function (x) { return ('00000000' + x.toString(16)).slice(-8); }).join('');
  }
  function bufToHex(buf) {
    var bytes = new Uint8Array(buf), out = '';
    for (var i = 0; i < bytes.length; i++) out += ('0' + bytes[i].toString(16)).slice(-2);
    return out;
  }
  function sha256Hex(text) {
    try {
      if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
        return crypto.subtle.digest('SHA-256', utf8Bytes(text)).then(bufToHex, function () { return sha256Fallback(text); });
      }
    } catch (e) { /* 아래 fallback 사용 */ }
    return Promise.resolve(sha256Fallback(text));
  }
  function hashPassword(password, salt) { return sha256Hex(String(salt || '') + ':' + String(password || '')); }
  function randomSalt() {
    var arr = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(arr);
    else for (var i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
    return bufToHex(arr);
  }
  function normalizeName(raw) { return String(raw || '').replace(/\s+/g, ' ').trim(); }
  function isValidName(name) { return /^[가-힣A-Za-z][가-힣A-Za-z0-9 ]{1,11}$/.test(name); }

  /* =========================================================================
   * 3. 알림 규칙 (scripts/send_notifications.py 와 동일한 로직)
   * ========================================================================= */
  var NOTIFY_ORDER = ['dayBeforeEvening', 'dayBeforeSame', 'hours3', 'hours2', 'hours1'];
  var NOTIFY_TYPES = {
    dayBeforeEvening: { label: '하루 전 저녁 8시', short: '하루 전 저녁', desc: '집회 전날 저녁 8시에 알려 드려요.' },
    dayBeforeSame: { label: '하루 전 같은 시각 (24시간 전)', short: '24시간 전', desc: '집회 시작 시각과 같은 시각, 하루 전에 알려 드려요.' },
    hours3: { label: '당일 3시간 전', short: '3시간 전', desc: '집회 시작 3시간 전에 알려 드려요.' },
    hours2: { label: '당일 2시간 전', short: '2시간 전', desc: '집회 시작 2시간 전에 알려 드려요.' },
    hours1: { label: '당일 1시간 전', short: '1시간 전', desc: '집회 시작 1시간 전에 알려 드려요.' }
  };

  function normalizeSettings(s) {
    var out = {};
    NOTIFY_ORDER.forEach(function (k) {
      out[k] = (s && typeof s[k] === 'boolean') ? s[k] : !!DEFAULT_NOTIFY[k];
    });
    return out;
  }
  function dutiesOf(assignment, name) {
    if (!assignment || !name) return [];
    return DUTY_KEYS.filter(function (k) { return assignment[k] && assignment[k] === name; });
  }
  function meetingStartMs(a) { return kstToMs(a.date, a.startTime); }

  // 한 사람의 한 집회에 대한 알림 시점 목록: [{ atMs, types: [...] }] (같은 시각은 합침)
  function triggersFor(assignment, duties, settings) {
    var st = normalizeSettings(settings);
    var startMs = meetingStartMs(assignment);
    var cands = [];
    if (st.dayBeforeEvening) cands.push({ type: 'dayBeforeEvening', atMs: kstToMs(shiftDate(assignment.date, -1), '20:00') });
    if (st.dayBeforeSame) cands.push({ type: 'dayBeforeSame', atMs: startMs - DAY_MS });
    if (st.hours3) cands.push({ type: 'hours3', atMs: startMs - 3 * HOUR_MS });
    if (st.hours2) cands.push({ type: 'hours2', atMs: startMs - 2 * HOUR_MS });
    if (st.hours1) cands.push({ type: 'hours1', atMs: startMs - 1 * HOUR_MS });
    var map = {};
    cands.forEach(function (c) { if (!map[c.atMs]) map[c.atMs] = []; map[c.atMs].push(c.type); });
    return Object.keys(map).map(Number).sort(function (x, y) { return x - y; }).map(function (atMs) {
      return {
        atMs: atMs,
        types: NOTIFY_ORDER.filter(function (t) { return map[atMs].indexOf(t) !== -1; })
      };
    });
  }
  function triggerStamp(ms) {
    var p = kstParts(ms);
    return pad2(p.m) + pad2(p.d) + '-' + pad2(p.hh) + pad2(p.mm);
  }
  function triggerKey(assignment, name, atMs) {
    return assignment.date + '__' + name + '__' + triggerStamp(atMs);
  }
  function buildMessage(assignment, duties, types, name, atMs) {
    var avKeys = duties.filter(function (k) { return k === 'audio' || k === 'video'; });
    var micKeys = duties.filter(function (k) { return k === 'mic1' || k === 'mic2'; });
    var parts = [];
    if (avKeys.length) {
      parts.push('집회 ' + avKeys.map(function (k) { return DUTY_META[k].label; }).join('·') + ' 담당입니다.');
    }
    if (micKeys.length) {
      parts.push(micKeys.map(function (k) { return DUTY_META[k].label; }).join('·') + ' 담당입니다.');
    }
    var rel = fmtRelativeDay(atMs, assignment.date);
    var body = name + ' — ' + rel + ' ' + parts.join(' ');
    var dutyTitle = duties.map(function (k) { return DUTY_META[k].label; }).join('·');
    var title = '[임명] ' + rel + ' ' + time12(assignment.startTime) + ' 집회 · ' + dutyTitle;
    return {
      title: title,
      body: body,
      url: './?tab=my&date=' + encodeURIComponent(assignment.date),
      tag: 'duty-' + assignment.date + '-' + triggerStamp(atMs),
      date: assignment.date,
      name: name,
      duties: duties.join(','),
      types: types.join(','),
      atMs: atMs
    };
  }
  // 앞으로의 알림 예정 목록 (사용자 1명)
  function upcomingNotificationsForUser(user, assignments, nowMs, opts) {
    opts = opts || {};
    var st = normalizeSettings(user.notify);
    var out = [];
    (assignments || []).forEach(function (a) {
      var duties = dutiesOf(a, user.name);
      if (!duties.length) return;
      triggersFor(a, duties, st).forEach(function (t) {
        if (t.atMs >= nowMs - (opts.includeRecentMs || 0)) {
          out.push({
            key: triggerKey(a, user.name, t.atMs),
            assignment: a, duties: duties, atMs: t.atMs, types: t.types,
            message: buildMessage(a, duties, t.types, user.name, t.atMs)
          });
        }
      });
    });
    out.sort(function (x, y) { return x.atMs - y.atMs; });
    return out;
  }

  /* =========================================================================
   * 4. 저장소 — 로컬(localStorage) / Firebase(Firestore)
   * ========================================================================= */
  function defaultNotify() { return normalizeSettings(DEFAULT_NOTIFY); }

  function makeAdminUser() {
    var now = Date.now();
    return {
      name: SEED.admin.name, role: 'admin', status: 'approved',
      passwordHash: SEED.admin.passwordHash, salt: SEED.admin.salt,
      createdAt: now, approvedAt: now, approvedBy: '시스템',
      fcmTokens: [], notify: defaultNotify(), mustChangePassword: false, isSeed: true
    };
  }

  function LocalStore() {
    this.mode = 'local';
    this.canWriteLogs = true;
    this.db = null;
  }
  LocalStore.prototype._persist = function () {
    try { localStorage.setItem(DEMO_KEY, JSON.stringify(this.db)); }
    catch (e) { console.warn('로컬 저장 실패', e); }
  };
  LocalStore.prototype._seed = function () {
    var users = {};
    users[SEED.admin.name] = makeAdminUser();
    var assignments = {};
    (SEED.assignments || []).forEach(function (a) { assignments[a.id] = clone(a); });
    return {
      version: 2, createdAt: Date.now(), users: users, assignments: assignments, sentLogs: [], helpRequests: [],
      config: { seeded: true, adminName: SEED.admin.name, seededAt: Date.now(), helpRequestEnabled: true }
    };
  };
  LocalStore.prototype.init = function () {
    var raw = null;
    try { raw = localStorage.getItem(DEMO_KEY); } catch (e) { raw = null; }
    if (raw) { try { this.db = JSON.parse(raw); } catch (e) { this.db = null; } }
    if (!this.db || !this.db.users || !this.db.assignments) {
      this.db = this._seed();
      this._persist();
    }
    if (!this.db.sentLogs) this.db.sentLogs = [];
    if (!Array.isArray(this.db.helpRequests)) this.db.helpRequests = [];
    if (!this.db.config) this.db.config = { seeded: true, adminName: SEED.admin.name };
    return Promise.resolve({ mode: 'local' });
  };
  LocalStore.prototype.getConfig = function () { return Promise.resolve(clone(this.db.config || {})); };
  LocalStore.prototype.updateConfig = function (patch) {
    this.db.config = Object.assign({}, this.db.config || {}, clone(patch || {}));
    this._persist();
    return Promise.resolve(clone(this.db.config));
  };
  LocalStore.prototype.listHelpRequests = function () {
    return Promise.resolve(clone(this.db.helpRequests || []));
  };
  LocalStore.prototype.createHelpRequest = function (doc) {
    var rec = Object.assign({ id: 'local-help-' + Date.now() + '-' + Math.floor(Math.random() * 1000) }, clone(doc));
    if (!Array.isArray(this.db.helpRequests)) this.db.helpRequests = [];
    this.db.helpRequests.push(rec);
    this._persist();
    return Promise.resolve(clone(rec));
  };
  LocalStore.prototype.deleteHelpRequest = function (id) {
    this.db.helpRequests = (this.db.helpRequests || []).filter(function (x) { return x && x.id !== id; });
    this._persist();
    return Promise.resolve(true);
  };
  // v2.1.0: Help 요청 하나 읽기
  LocalStore.prototype.getHelpRequest = function (id) {
    var list = this.db.helpRequests || [];
    for (var i = 0; i < list.length; i++) { if (list[i] && list[i].id === id) return Promise.resolve(clone(list[i])); }
    return Promise.resolve(null);
  };
  // v2.1.0: Help 요청 수락 — open 일 때만 accepted 로 바꿉니다 (Firebase runTransaction 과 같은 반환 구조)
  LocalStore.prototype.acceptHelpRequest = function (id, acceptorName) {
    var list = this.db.helpRequests || [];
    var rec = null;
    for (var i = 0; i < list.length; i++) { if (list[i] && list[i].id === id) { rec = list[i]; break; } }
    if (!rec) return Promise.resolve({ ok: false, reason: 'missing', request: null });
    if (rec.status === 'accepted') {
      return Promise.resolve({ ok: false, reason: 'accepted', acceptedBy: rec.acceptedBy || '', acceptedAt: rec.acceptedAt || 0, request: clone(rec) });
    }
    if (rec.status !== 'open') return Promise.resolve({ ok: false, reason: 'closed', status: rec.status, request: clone(rec) });
    rec.status = 'accepted';
    rec.acceptedBy = String(acceptorName || '');
    rec.acceptedAt = Date.now();
    this._persist();
    return Promise.resolve({ ok: true, request: clone(rec) });
  };
  LocalStore.prototype.listAssignments = function () {
    var db = this.db;
    return Promise.resolve(Object.keys(db.assignments).sort().map(function (k) { return clone(db.assignments[k]); }));
  };
  LocalStore.prototype.saveAssignment = function (a) { this.db.assignments[a.id] = clone(a); this._persist(); return Promise.resolve(clone(a)); };
  // v1.5.0: 엑셀 일괄 등록 — 여러 날짜를 한 번에 저장 (localStorage에는 한 번만 기록)
  LocalStore.prototype.saveAssignmentsMany = function (list) {
    var db = this.db, n = 0;
    (list || []).forEach(function (a) { if (a && a.id) { db.assignments[a.id] = clone(a); n++; } });
    if (n) this._persist();
    return Promise.resolve(n);
  };
  LocalStore.prototype.deleteAssignment = function (id) { delete this.db.assignments[id]; this._persist(); return Promise.resolve(); };
  // v1.6.2: 한 달치 임명표 일괄 삭제 — id 목록을 지우고 지운 건수를 돌려줍니다.
  LocalStore.prototype.deleteAssignments = function (ids) {
    var db = this.db, n = 0;
    (ids || []).forEach(function (id) { if (db.assignments && db.assignments[id]) { delete db.assignments[id]; n++; } });
    if (n) this._persist();
    return Promise.resolve(n);
  };
  LocalStore.prototype.listUsers = function () {
    var db = this.db;
    return Promise.resolve(Object.keys(db.users).map(function (k) { return clone(db.users[k]); }));
  };
  LocalStore.prototype.getUser = function (name) { return Promise.resolve(this.db.users[name] ? clone(this.db.users[name]) : null); };
  LocalStore.prototype.createUser = function (user) {
    if (this.db.users[user.name]) return Promise.reject(new Error('이미 등록된 이름입니다.'));
    this.db.users[user.name] = clone(user); this._persist();
    return Promise.resolve(clone(user));
  };
  LocalStore.prototype.createUsersMany = function (users) {
    var db = this.db;
    var created = 0;
    users.forEach(function (u) { if (!db.users[u.name]) { db.users[u.name] = clone(u); created++; } });
    this._persist();
    return Promise.resolve(created);
  };
  LocalStore.prototype.updateUser = function (name, patch) {
    var cur = this.db.users[name];
    if (!cur) return Promise.reject(new Error('사용자를 찾을 수 없습니다.'));
    this.db.users[name] = Object.assign({}, cur, clone(patch)); this._persist();
    return Promise.resolve(clone(this.db.users[name]));
  };
  LocalStore.prototype.deleteUser = function (name) { delete this.db.users[name]; this._persist(); return Promise.resolve(); };
  LocalStore.prototype.listSentLogs = function (limit) {
    var logs = (this.db.sentLogs || []).slice().sort(function (a, b) { return (b.sentAtMs || 0) - (a.sentAtMs || 0); });
    return Promise.resolve(clone(logs.slice(0, limit || 30)));
  };
  LocalStore.prototype.addSentLog = function (log) {
    var rec = Object.assign({ id: 'local-' + Date.now() + '-' + Math.floor(Math.random() * 1000) }, clone(log));
    this.db.sentLogs.push(rec);
    if (this.db.sentLogs.length > 80) this.db.sentLogs = this.db.sentLogs.slice(-80);
    this._persist();
    return Promise.resolve(rec);
  };

  function FirebaseStore(db) {
    this.mode = 'firebase';
    this.db = db;
    this.canWriteLogs = false;
  }
  FirebaseStore.prototype.init = function () {
    return this.ensureSeeded().then(function () { return { mode: 'firebase' }; });
  };
  FirebaseStore.prototype.ensureSeeded = function () {
    var db = this.db;
    var cfgRef = db.collection('config').doc('app');
    return cfgRef.get().then(function (snap) {
      if (snap.exists) return null;
      var batch = db.batch();
      var now = Date.now();
      batch.set(cfgRef, { seeded: true, adminName: SEED.admin.name, seededAt: now, year: (SEED.meta || {}).year || 2027, appVersion: APP_VERSION });
      batch.set(db.collection('users').doc(SEED.admin.name), makeAdminUser());
      (SEED.assignments || []).forEach(function (a) { batch.set(db.collection('assignments').doc(a.id), clone(a)); });
      return batch.commit();
    });
  };
  FirebaseStore.prototype.getConfig = function () {
    return this.db.collection('config').doc('app').get().then(function (s) { return s.exists ? s.data() : {}; });
  };
  FirebaseStore.prototype.updateConfig = function (patch) {
    var db = this.db;
    return db.collection('config').doc('app').set(clone(patch || {}), { merge: true }).then(function () {
      return clone(patch || {});
    });
  };
  FirebaseStore.prototype.listHelpRequests = function () {
    return this.db.collection('helpRequests').get().then(function (q) {
      var list = [];
      q.forEach(function (doc) {
        var d = doc.data() || {};
        d.id = d.id || doc.id;
        list.push(d);
      });
      list.sort(function (x, y) { return (y.createdAt || 0) - (x.createdAt || 0); });
      return list;
    });
  };
  FirebaseStore.prototype.createHelpRequest = function (doc) {
    var db = this.db;
    var data = clone(doc);
    return db.collection('helpRequests').add(data).then(function (ref) {
      data.id = ref.id;
      return clone(data);
    });
  };
  FirebaseStore.prototype.deleteHelpRequest = function (id) {
    return this.db.collection('helpRequests').doc(id).delete().then(function () { return true; });
  };
  // v2.1.0: Help 요청 하나 읽기
  FirebaseStore.prototype.getHelpRequest = function (id) {
    return this.db.collection('helpRequests').doc(id).get().then(function (snap) {
      if (!snap.exists) return null;
      var d = snap.data() || {};
      d.id = d.id || snap.id || id;
      return d;
    });
  };
  // v2.1.0: Help 요청 수락 — runTransaction 으로 status === 'open' 을 확인한 뒤 원자적으로 accepted 로 바꿉니다.
  //   반환: { ok:true, request } | { ok:false, reason:'accepted', acceptedBy, request } | { ok:false, reason:'closed'|'missing', request }
  FirebaseStore.prototype.acceptHelpRequest = function (id, acceptorName) {
    var db = this.db;
    var ref = db.collection('helpRequests').doc(id);
    return db.runTransaction(function (tx) {
      return tx.get(ref).then(function (snap) {
        if (!snap.exists) return { ok: false, reason: 'missing', request: null };
        var d = snap.data() || {};
        d.id = d.id || id;
        if (d.status === 'accepted') {
          return { ok: false, reason: 'accepted', acceptedBy: d.acceptedBy || '', acceptedAt: d.acceptedAt || 0, request: d };
        }
        if (d.status !== 'open') return { ok: false, reason: 'closed', status: d.status, request: d };
        var patch = { status: 'accepted', acceptedBy: String(acceptorName || ''), acceptedAt: Date.now() };
        tx.update(ref, patch);
        return { ok: true, request: Object.assign({}, d, patch) };
      });
    });
  };
  FirebaseStore.prototype.listAssignments = function () {
    return this.db.collection('assignments').get().then(function (q) {
      var list = [];
      q.forEach(function (doc) {
        var a = doc.data() || {};
        a.id = a.id || doc.id;
        list.push(a);
      });
      list.sort(function (x, y) { return x.date < y.date ? -1 : (x.date > y.date ? 1 : 0); });
      return list;
    });
  };
  FirebaseStore.prototype.saveAssignment = function (a) {
    return this.db.collection('assignments').doc(a.id).set(clone(a)).then(function () { return clone(a); });
  };
  // v1.5.0: 엑셀 일괄 등록 — Firestore writeBatch로 한 번에 저장 (400개 단위로 나눔)
  FirebaseStore.prototype.saveAssignmentsMany = function (list) {
    var items = (list || []).filter(function (a) { return a && a.id; });
    if (!items.length) return Promise.resolve(0);
    var db = this.db;
    var chunks = [];
    for (var i = 0; i < items.length; i += 400) chunks.push(items.slice(i, i + 400));
    var chain = Promise.resolve();
    chunks.forEach(function (chunk) {
      chain = chain.then(function () {
        var batch = db.batch();
        chunk.forEach(function (a) { batch.set(db.collection('assignments').doc(a.id), clone(a)); });
        return batch.commit();
      });
    });
    return chain.then(function () { return items.length; });
  };
  FirebaseStore.prototype.deleteAssignment = function (id) {
    return this.db.collection('assignments').doc(id).delete();
  };
  // v1.6.2: 한 달치 임명표 일괄 삭제 — Firestore writeBatch로 400건씩 나눠 지웁니다.
  FirebaseStore.prototype.deleteAssignments = function (ids) {
    var clean = (ids || []).filter(function (id) { return !!id; });
    if (!clean.length) return Promise.resolve(0);
    var db = this.db, chunks = [];
    for (var i = 0; i < clean.length; i += 400) chunks.push(clean.slice(i, i + 400));
    var chain = Promise.resolve();
    chunks.forEach(function (chunk) {
      chain = chain.then(function () {
        var batch = db.batch();
        chunk.forEach(function (id) { batch.delete(db.collection('assignments').doc(id)); });
        return batch.commit();
      });
    });
    return chain.then(function () { return clean.length; });
  };
  FirebaseStore.prototype.listUsers = function () {
    return this.db.collection('users').get().then(function (q) {
      var list = [];
      q.forEach(function (doc) {
        var u = doc.data() || {};
        u.name = u.name || doc.id;
        list.push(u);
      });
      return list;
    });
  };
  FirebaseStore.prototype.getUser = function (name) {
    return this.db.collection('users').doc(name).get().then(function (snap) {
      if (!snap.exists) return null;
      var u = snap.data() || {};
      u.name = u.name || name;
      return u;
    });
  };
  FirebaseStore.prototype.createUser = function (user) {
    var db = this.db;
    return db.collection('users').doc(user.name).get().then(function (snap) {
      if (snap.exists) throw new Error('이미 등록된 이름입니다.');
      return db.collection('users').doc(user.name).set(clone(user));
    }).then(function () { return clone(user); });
  };
  FirebaseStore.prototype.createUsersMany = function (users) {
    var db = this.db;
    var created = 0;
    var chain = Promise.resolve();
    // 400개 단위로 나눠 batch 쓰기 (현재는 13명 수준)
    var chunks = [];
    for (var i = 0; i < users.length; i += 400) chunks.push(users.slice(i, i + 400));
    chunks.forEach(function (chunk) {
      chain = chain.then(function () {
        var batch = db.batch();
        chunk.forEach(function (u) { batch.set(db.collection('users').doc(u.name), clone(u)); created++; });
        return batch.commit();
      });
    });
    return chain.then(function () { return created; });
  };
  FirebaseStore.prototype.updateUser = function (name, patch) {
    return this.db.collection('users').doc(name).set(clone(patch), { merge: true }).then(function () {
      return Object.assign({ name: name }, clone(patch));
    });
  };
  FirebaseStore.prototype.deleteUser = function (name) {
    return this.db.collection('users').doc(name).delete();
  };
  FirebaseStore.prototype.listSentLogs = function (limit) {
    return this.db.collection('sentLogs').orderBy('sentAtMs', 'desc').limit(limit || 30).get().then(function (q) {
      var list = [];
      q.forEach(function (doc) { var d = doc.data() || {}; d.id = doc.id; list.push(d); });
      return list;
    });
  };
  FirebaseStore.prototype.addSentLog = function () { return Promise.resolve(null); };

  /* =========================================================================
   * 5. 앱 상태
   * ========================================================================= */
  var store = null;
  var MODE = 'local';
  var FIREBASE_CFG = null;
  var TABLE_KIND_KEY = 'cda_table_kind_v1';
  function readTableKind() {
    try { return sessionStorage.getItem(TABLE_KIND_KEY) === 'mic' ? 'mic' : 'av'; } catch (e) { return 'av'; }
  }
  function writeTableKind(v) {
    try { sessionStorage.setItem(TABLE_KIND_KEY, v === 'mic' ? 'mic' : 'av'); } catch (e) {}
  }
  var state = {
    user: null,
    assignments: [],
    users: [],
    sentLogs: [],
    tab: 'my',
    authView: 'login',
    tableMonth: null,
    tableKind: readTableKind(),
    tableFilter: '',
    pendingCount: 0,
    focusDate: null,
    swReg: null,
    messagingBound: false,
    urlParamsApplied: false,
    accountAnchor: false,
    config: {}, // v2.0.0: config/app 문서 (helpRequestEnabled · helpTriggerUrl 등)
    helpRequests: [], // v2.0.0: helpRequests 컬렉션 (내 Help 요청 · 실시간 지원 현황)
    pendingHelpId: null, // v2.1.0: 알림 클릭(?helpId=...)으로 전달된 Help 요청 — 로그인 세션이 열리면 응답 모달을 엽니다
    excel: null, // v1.5.0: 엑셀 일괄 등록 폼 상태(열림/종류/연도/월/텍스트/미리보기)
    adminOpenMonths: {} // v1.5.4: 관리자 > 임명표 관리 — 펼쳐 둔 월(예: '2027-01') 기억. 기본은 모두 접힘
  };
  var pendingConfirm = null;

  /* 탭 id와 권한에 따른 대체 규칙
   * · 관리자: my · table · notify · admin(안에 내 계정)
   * · 일반 사용자: my · table · notify · account
   * 관리자가 아닌 사람이 admin을 요청하면 내 임명으로, 관리자가 account를 요청하면 관리자 탭(내 계정 영역)으로 보낸다. */
  var TAB_IDS = ['my', 'table', 'notify', 'admin', 'account'];
  function resolveTab(tab) {
    if (TAB_IDS.indexOf(tab) === -1) return null;
    var isAdmin = !!(state.user && state.user.role === 'admin');
    if (tab === 'admin' && !isAdmin) return 'my';
    if (tab === 'account' && isAdmin) return 'admin';
    return tab;
  }

  function publicUser(u) {
    var out = Object.assign({}, u);
    delete out.passwordHash;
    delete out.salt;
    out.notify = normalizeSettings(u.notify);
    if (!Array.isArray(out.fcmTokens)) out.fcmTokens = [];
    return out;
  }

  // v1.6.2: 알림 발송 로그는 지민 님(최초 관리자, SEED.admin.name) 본인에게만 보여 줍니다.
  //          나중에 admin 역할을 받은 다른 관리자에게는 카드도, logs 조회도 하지 않습니다.
  function isSuperAdmin() {
    var owner = (SEED.admin && SEED.admin.name) || '박지민';
    return !!(state.user && state.user.name === owner);
  }

  /* =========================================================================
   * 6. 세션
   * ========================================================================= */
  function readSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { return null; }
  }
  function writeSession(name, passwordHash) {
    try { localStorage.setItem(SESSION_KEY, JSON.stringify({ name: name, pwTag: String(passwordHash || '').slice(0, 12), at: Date.now() })); } catch (e) {}
  }
  function clearSession() { try { localStorage.removeItem(SESSION_KEY); } catch (e) {} }

  // 세션·캐시·구독을 모두 비우고 로그인 화면 상태로 되돌립니다 (로그아웃 · 세션 만료 공용)
  function resetSessionState() {
    stopRealtime();
    clearCache();
    clearSession();
    state.user = null;
    state.users = [];
    state.sentLogs = [];
    state.helpRequests = [];
    state.excel = null; // 로그아웃 시 엑셀 일괄 등록 입력값도 비움
    state.adminOpenMonths = {}; // v1.5.4: 로그아웃 시 월별 명단 펼침 상태 초기화
    state._userPickedTableKind = false;
    state.pendingCount = 0;
    state.focusDate = null;
    state.authView = 'login';
    state.tab = 'my';
    state.accountAnchor = false;
  }

  function startSession(user, opts) {
    opts = opts || {};
    state.user = publicUser(user);
    writeSession(user.name, user.passwordHash);
    if (!opts.fromCache) {
      state.users = [];
      state.sentLogs = [];
      state.pendingCount = 0;
    }
    state.tableFilter = '';
    if (!opts.silent) state.tab = 'my';
    // v2.0.4: 알림이 꺼져 있으면 직접 로그인·자동 접속 모두 앱 진입 시 1회 플로팅 안내 표시
    if (!state._notifCoachShownThisBoot && state.tab !== 'notify' && !pushEnabledForUser()) {
      state.showNotifCoach = true;
      state._notifCoachShownThisBoot = true;
    }
    applyUrlParams();
    var jobs = [];
    if (state.user.role === 'admin') jobs.push(loadAdminData());
    else jobs.push(Promise.resolve());
    jobs.push(reloadConfig());
    jobs.push(reloadHelpRequests());
    if (MODE === 'firebase') {
      // v1.5.5: 메시징은 로그인 후 백그라운드에서 지연 로드·연결 — 첫 화면 표시를 막지 않습니다.
      jobs.push(setupForegroundMessaging());
      ensureMessagingSdk().then(function () { return setupForegroundMessaging(); }).catch(function () {});
    }
    return Promise.all(jobs).then(function () {
      if (opts.fromCache && opts.prevSig && opts.prevSig === snapshotSignature()) {
        // v1.5.5: 캐시로 그린 화면과 내용이 똑같으면 다시 그리지 않습니다 (스크롤·포커스 유지)
        saveCacheNow();
        ensureRealtime();
        consumePendingHelpId(); // v2.1.0: 알림 클릭으로 전달된 Help 요청 응답 모달
        return;
      }
      render(opts.fromCache ? { keepScroll: true } : undefined);
      if (state.focusDate) scrollToFocusDate();
      saveCacheSoon();
      ensureRealtime();
      consumePendingHelpId(); // v2.1.0: 알림 클릭으로 전달된 Help 요청 응답 모달
    });
  }

  function logout() {
    var u = state.user;
    var tasks = [];
    if (u && store) {
      var patch = null;
      if (u.localPush) patch = Object.assign(patch || {}, { localPush: false });
      if (MODE === 'firebase' && u.fcmTokens && u.fcmTokens.length && currentDeviceToken) {
        var rest = u.fcmTokens.filter(function (t) { return t.token !== currentDeviceToken; });
        patch = Object.assign(patch || {}, { fcmTokens: rest });
      }
      if (patch) tasks.push(store.updateUser(u.name, patch).catch(function () {}));
    }
    stopRealtime(); // v1.5.5: 실시간 구독 해제
    return Promise.all(tasks).then(function () {
      resetSessionState(); // v1.5.5: 로그아웃 시 세션과 함께 즉시 표시 캐시도 삭제 (개인정보 보호)
      render();
      toast('로그아웃했습니다.');
    });
  }

  /* =========================================================================
   * 7. 데이터 불러오기
   * ========================================================================= */
  function reloadAssignments() {
    if (!store) return Promise.resolve(state.assignments);
    return store.listAssignments().then(function (list) {
      list.sort(function (a, b) { return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0); });
      state.assignments = list;
      saveCacheSoon();
      return list;
    });
  }
  function reloadConfig() {
    if (!store) return Promise.resolve(state.config);
    return store.getConfig().then(function (cfg) {
      state.config = (cfg && typeof cfg === 'object') ? cfg : {};
      if (!helpRequestEnabled()) hideAllHelpUi(); // v2.1.0: Help 기능이 꺼지면 모든 Help 모달·배너를 숨김
      saveCacheSoon();
      return state.config;
    }).catch(function (e) {
      console.warn('설정 불러오기 실패', e);
      return state.config;
    });
  }
  function reloadHelpRequests() {
    if (!store || !state.user) return Promise.resolve([]);
    return store.listHelpRequests().then(function (list) {
      state.helpRequests = sortHelpRequests(list || []);
      return state.helpRequests;
    }).catch(function (e) {
      console.warn('Help 요청 불러오기 실패', e);
      return state.helpRequests;
    });
  }
  // v2.1.0: Help 요청 정렬 (최신순)
  function sortHelpRequests(list) {
    return (list || []).filter(function (r) { return r && r.id; }).sort(function (a, b) {
      return (b.createdAt || 0) - (a.createdAt || 0) || String(a.id).localeCompare(String(b.id));
    });
  }
  // v2.1.0: 내가 보낸 Help 요청 중 아직 유효한 것 (open 또는 accepted)
  function myHelpRequestFor(assignmentId, dutyKey) {
    var name = state.user && state.user.name;
    var list = (state.helpRequests || []).filter(function (r) {
      return r && r.requesterName === name && r.assignmentId === assignmentId && r.dutyKey === dutyKey &&
        (r.status === 'open' || r.status === 'accepted');
    });
    list.sort(function (a, b) {
      var ax = a.status === 'accepted' ? 1 : 0, bx = b.status === 'accepted' ? 1 : 0;
      if (ax !== bx) return bx - ax;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
    return list[0] || null;
  }
  // v2.1.0: Help 버튼 상태 — Help → 요청됨 → 수락됨
  function helpButtonState(assignmentId, dutyKey) {
    var req = myHelpRequestFor(assignmentId, dutyKey);
    if (!req) return { cls: '', label: 'Help' };
    if (req.status === 'accepted') return { cls: ' is-accepted', label: '수락됨' };
    return { cls: ' is-sent', label: '요청됨' };
  }
  function loadAdminData() {
    if (!state.user || state.user.role !== 'admin') { state.users = []; state.pendingCount = 0; return Promise.resolve(); }
    if (!store) return Promise.resolve();
    var logsJob = isSuperAdmin() ? store.listSentLogs(40) : Promise.resolve([]);
    return Promise.all([store.listUsers(), logsJob]).then(function (res) {
      state.users = res[0].sort(function (a, b) {
        return (a.createdAt || 0) - (b.createdAt || 0) || String(a.name).localeCompare(String(b.name), 'ko');
      });
      state.sentLogs = res[1] || [];
      state.pendingCount = state.users.filter(function (u) { return u.status === 'pending'; }).length;
      saveCacheSoon();
    }).catch(function (e) {
      console.warn('관리자 데이터 불러오기 실패', e);
    });
  }

  /* =========================================================================
   * 7-1. 즉시 표시 캐시 — Stale-While-Revalidate (v1.5.5)
   *   · Firebase 모드에서 로그인 세션이 있으면 마지막 스냅샷을 localStorage('cda_cache_v1')에 저장합니다.
   *   · 다음에 앱을 열 때 Firebase SDK 로드·Firestore 첫 응답을 기다리지 않고 이 캐시로 먼저 그립니다.
   *   · 뒤에서 SDK → Firestore → onSnapshot 최신 데이터가 도착하면 조용히 화면과 캐시를 갱신합니다.
   *   · passwordHash · salt · FCM 토큰 같은 인증 비밀값은 캐시에 넣지 않습니다 (표시에 필요한 최소 필드만).
   *   · 로그아웃 · 세션 만료 시 즉시 삭제합니다.
   * ========================================================================= */
  var cacheSaveTimer = null;

  function byDateAsc(a, b) { return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0); }

  function readCache() {
    var raw = null;
    try { raw = localStorage.getItem(CACHE_KEY); } catch (e) { return null; }
    if (!raw) return null;
    var c = null;
    try { c = JSON.parse(raw); } catch (e) { return null; }
    if (!c || typeof c !== 'object' || c.v !== 1 || c.mode !== 'firebase') return null;
    if (!c.session || !c.session.name || !c.user || c.user.name !== c.session.name) return null;
    if (!Array.isArray(c.assignments)) c.assignments = [];
    if (!Array.isArray(c.users)) c.users = [];
    if (!Array.isArray(c.sentLogs)) c.sentLogs = [];
    return c;
  }

  function clearCache() {
    if (cacheSaveTimer) { clearTimeout(cacheSaveTimer); cacheSaveTimer = null; }
    try { localStorage.removeItem(CACHE_KEY); } catch (e) {}
  }

  // 캐시에는 화면 표시에 필요한 최소 필드만 (passwordHash · salt · fcmTokens 제외)
  function cacheUserForDisplay(u) {
    if (!u || !u.name) return null;
    return {
      name: u.name,
      role: u.role === 'admin' ? 'admin' : 'member',
      status: u.status || 'approved',
      notify: normalizeSettings(u.notify),
      mustChangePassword: !!u.mustChangePassword,
      localPush: !!u.localPush,
      createdAt: u.createdAt || 0,
      approvedAt: u.approvedAt || 0,
      fcmCount: Array.isArray(u.fcmTokens) ? u.fcmTokens.length : (u.fcmCount || 0)
    };
  }
  function cacheUserRowForAdmin(u) {
    if (!u || !u.name) return null;
    return {
      name: u.name,
      role: u.role === 'admin' ? 'admin' : 'member',
      status: u.status || 'member',
      mustChangePassword: !!u.mustChangePassword,
      localPush: !!u.localPush,
      createdAt: u.createdAt || 0,
      approvedAt: u.approvedAt || 0,
      fcmCount: Array.isArray(u.fcmTokens) ? u.fcmTokens.length : (u.fcmCount || 0)
    };
  }
  function cacheLogRow(l) {
    return {
      sentAtMs: l.sentAtMs || 0, kind: l.kind || '', name: l.name || '', date: l.date || '',
      duties: l.duties || '', types: l.types || '', ok: !!l.ok, status: l.status || '',
      reason: l.reason || '', title: l.title || '', requesterName: l.requesterName || '', body: l.body || ''
    };
  }
  function userFromCache(cu) {
    var u = publicUser({
      name: cu.name,
      role: cu.role === 'admin' ? 'admin' : 'member',
      status: cu.status || 'approved',
      notify: cu.notify,
      mustChangePassword: !!cu.mustChangePassword,
      localPush: !!cu.localPush,
      createdAt: cu.createdAt || 0,
      approvedAt: cu.approvedAt || 0,
      fcmTokens: []
    });
    if (cu.fcmCount) u._cachedFcmCount = cu.fcmCount; // 표시용('알림 켜짐') — 실제 데이터가 오면 대체됩니다
    return u;
  }

  function buildCachePayload() {
    if (MODE !== 'firebase' || !state.user) return null;
    var sess = readSession();
    if (!sess || !sess.name || sess.name !== state.user.name) return null;
    var isAdmin = state.user.role === 'admin';
    return {
      v: 1,
      mode: 'firebase',
      session: { name: sess.name, pwTag: sess.pwTag || '' },
      user: cacheUserForDisplay(state.user),
      assignments: (state.assignments || []).slice(0, CACHE_MAX_ASSIGNMENTS),
      users: isAdmin ? (state.users || []).map(cacheUserRowForAdmin).filter(Boolean) : [],
      sentLogs: (isAdmin && isSuperAdmin()) ? (state.sentLogs || []).slice(0, CACHE_MAX_LOGS).map(cacheLogRow) : [],
      config: { helpRequestEnabled: helpRequestEnabled(), helpTriggerUrl: (state.config && state.config.helpTriggerUrl) || '' },
      updatedAt: Date.now()
    };
  }
  function saveCacheNow() {
    if (cacheSaveTimer) { clearTimeout(cacheSaveTimer); cacheSaveTimer = null; }
    if (MODE !== 'firebase' || !state.user) return;
    try {
      var payload = buildCachePayload();
      if (payload) localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
    } catch (e) { /* 저장 공간 부족 등은 무시 — 캐시는 없으면 새로 받으면 됩니다 */ }
  }
  function saveCacheSoon() {
    if (MODE !== 'firebase' || !state.user) return;
    if (cacheSaveTimer) return;
    cacheSaveTimer = setTimeout(function () { cacheSaveTimer = null; saveCacheNow(); }, 250);
  }

  // 앱 시작 시 캐시로 즉시 화면 그리기 — Firebase SDK · Firestore 응답을 기다리지 않습니다.
  function tryRestoreFromCache() {
    if (!isFirebaseConfigReady(window.FIREBASE_CONFIG)) return false;
    var sess = readSession();
    if (!sess || !sess.name) return false;
    var c = readCache();
    if (!c) return false;
    if (c.session.name !== sess.name || String(c.session.pwTag || '') !== String(sess.pwTag || '')) {
      clearCache(); // 다른 계정/바뀐 비밀번호의 옛 캐시는 버립니다
      return false;
    }
    MODE = 'firebase';
    state.user = userFromCache(c.user);
    state.assignments = c.assignments.filter(function (a) { return a && a.id && a.date; }).map(clone).sort(byDateAsc);
    state.users = state.user.role === 'admin' ? c.users.filter(function (u) { return u && u.name; }).map(clone) : [];
    state.sentLogs = (state.user.role === 'admin' && isSuperAdmin()) ? c.sentLogs.map(clone) : [];
    state.config = (c.config && typeof c.config === 'object') ? clone(c.config) : {};
    state.helpRequests = [];
    state.pendingCount = state.users.filter(function (u) { return u.status === 'pending'; }).length;
    state.tableFilter = '';
    state.authView = 'login';
    applyUrlParams();
    state.urlParamsApplied = false; // 세션이 확인되면 startSession 이 URL 파라미터를 다시 적용할 수 있게 둡니다
    render();
    if (state.focusDate) scrollToFocusDate();
    return true;
  }

  /* =========================================================================
   * 7-2. 실시간 구독 (Firebase 모드 · onSnapshot) — v1.5.5
   *   · 임명표 · 사용자 · 발송 로그가 바뀌면 Firestore 가 곧바로 밀어 주므로 새로고침 없이 조용히 갱신합니다.
   *   · 받은 목록은 캐시에 저장하고, 내용이 그대로면 다시 그리지 않아 스크롤 · 포커스가 튀지 않습니다.
   * ========================================================================= */
  var realtime = { unsubs: [], active: false };

  function assignmentSigList(list) {
    return (list || []).map(function (a) {
      return [a.id, a.date, a.dayType || '', a.startTime || '', a.arrivalTime || '', a.mic1 || '', a.mic2 || '', a.audio || '', a.video || '', a.isSpecialDay ? 1 : 0, a.note || ''].join('|');
    }).join('\n');
  }
  function userSigList(list) {
    return (list || []).map(function (u) {
      return [u.name, u.role || '', u.status || '', u.mustChangePassword ? 1 : 0, u.localPush ? 1 : 0, u.createdAt || 0, u.approvedAt || 0, Array.isArray(u.fcmTokens) ? u.fcmTokens.length : (u.fcmCount || 0)].join('|');
    }).join('\n');
  }
  function logSigList(list) {
    return (list || []).map(function (l) {
      return [l.sentAtMs || 0, l.kind || '', l.name || '', l.date || '', l.duties || '', l.types || '', l.ok ? 1 : 0, l.status || '', l.reason || '', l.title || ''].join('|');
    }).join('\n');
  }
  // v2.1.0: Help 요청 실시간 구독 서명 (상태·수락자 변경 감지)
  function helpSigList(list) {
    return (list || []).map(function (r) {
      return [r.id, r.status || '', r.acceptedBy || '', r.acceptedAt || 0, r.requesterName || '', r.date || '', r.dutyKey || '', r.dutyLabel || '', r.reason || '', r.customReason || ''].join('|');
    }).join('\n');
  }
  function snapshotSignature() {
    if (!state.user) return '';
    try {
      return JSON.stringify({
        u: [state.user.name, state.user.role, state.user.status, state.user.mustChangePassword ? 1 : 0,
            normalizeSettings(state.user.notify), state.user._cachedFcmCount || (state.user.fcmTokens || []).length],
        a: assignmentSigList(state.assignments),
        us: userSigList(state.users),
        l: logSigList(state.sentLogs),
        c: helpRequestEnabled() ? 1 : 0,
        t: state.tab
      });
    } catch (e) { return ''; }
  }

  function stopRealtime() {
    (realtime.unsubs || []).forEach(function (fn) { try { fn(); } catch (e) {} });
    realtime.unsubs = [];
    realtime.active = false;
    realtime.helpReady = false; // v2.1.0: Help 최초 스냅샷 기준 초기화
  }

  function realtimeApplyAssignments(list) {
    list.sort(byDateAsc);
    if (assignmentSigList(list) === assignmentSigList(state.assignments)) return; // 같은 내용 → 그리지 않음
    state.assignments = list;
    saveCacheSoon();
    if (state.user) render({ keepScroll: true });
  }
  function realtimeApplyUsers(list) {
    if (!state.user || state.user.role !== 'admin') return;
    list.sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0) || String(a.name).localeCompare(String(b.name), 'ko'); });
    if (userSigList(list) === userSigList(state.users)) return;
    state.users = list;
    state.pendingCount = list.filter(function (u) { return u.status === 'pending'; }).length;
    saveCacheSoon();
    render({ keepScroll: true });
  }
  function realtimeApplyLogs(list) {
    if (!state.user || state.user.role !== 'admin' || !isSuperAdmin()) return;
    list.sort(function (a, b) { return (b.sentAtMs || 0) - (a.sentAtMs || 0); });
    if (logSigList(list) === logSigList(state.sentLogs)) return;
    state.sentLogs = list.slice(0, 40);
    saveCacheSoon();
    render({ keepScroll: true });
  }
  function realtimeApplyConfig(cfg) {
    var next = (cfg && typeof cfg === 'object') ? cfg : {};
    var beforeOn = helpRequestEnabled();
    var beforeUrl = (state.config && state.config.helpTriggerUrl) || '';
    var afterUrl = next.helpTriggerUrl || '';
    var afterOn = next.helpRequestEnabled !== false;
    if (beforeOn === afterOn && beforeUrl === afterUrl) return;
    state.config = next;
    if (!afterOn) hideAllHelpUi(); // v2.1.0: Help 기능이 꺼지면 모든 Help 모달·배너를 숨김
    saveCacheSoon();
    if (state.user) render({ keepScroll: true });
  }
  // v2.1.0: helpRequests 실시간 반영
  //   · 요청자 화면의 버튼 라벨(요청됨 → 수락됨) 즉시 갱신
  //   · 열어 둔 Help 모달(응답/요청) 상태 즉시 갱신
  //   · 새로 accepted 된 건이 최초 로드 스냅샷이 아니면 나머지 형제에게 플로팅 알림
  function realtimeApplyHelpRequests(list) {
    if (!state.user) return;
    var next = sortHelpRequests(list || []);
    var prevList = state.helpRequests || [];
    var prevById = {};
    prevList.forEach(function (r) { if (r && r.id) prevById[r.id] = r; });
    var first = !realtime.helpReady;
    realtime.helpReady = true;
    var sigChanged = helpSigList(next) !== helpSigList(prevList);
    state.helpRequests = next;

    // 열어 둔 Help 응답 모달 갱신 (다른 형제가 먼저 수락한 경우 등)
    if (helpRespond && !helpRespond.loading) {
      var fr = findHelpRequestById(helpRespond.id, next);
      var cur = helpRespond.request;
      if (fr && (!cur || (cur.status || '') !== (fr.status || '') || (cur.acceptedBy || '') !== (fr.acceptedBy || ''))) {
        helpRespond.request = fr;
        helpRespond.notice = '';
        if (!helpRespond.submitting) renderHelpModal();
      }
    }
    // 열어 둔 Help 요청 모달(요청자) 갱신 — 요청이 수락되면 「{acceptedBy} 님이 수락했습니다.」로 바로 바뀝니다.
    if (helpModal && helpModal.existing && !helpModal.submitting) {
      var fex = findHelpRequestById(helpModal.existing.id, next);
      if (fex && ((fex.status || '') !== (helpModal.existing.status || '') || (fex.acceptedBy || '') !== (helpModal.existing.acceptedBy || ''))) {
        helpModal.existing = fex;
        renderHelpModal();
      }
    }
    if (!first) {
      next.forEach(function (r) {
        if (!r || r.status !== 'accepted') return;
        var old = prevById[r.id];
        if (old && old.status === 'accepted') return;
        showHelpLiveBanner(r);
      });
    }
    if (sigChanged) {
      saveCacheSoon();
      if (state.user) render({ keepScroll: true });
    }
  }

  function ensureRealtime() {
    if (MODE !== 'firebase' || !store || !state.user) return;
    var db = store.db;
    if (!db || typeof db.collection !== 'function') return;
    if (realtime.unsubs.length) return; // 이미 구독 중

    function watch(label, ref, onDocs) {
      if (!ref || typeof ref.onSnapshot !== 'function') return false;
      try {
        var unsub = ref.onSnapshot(function (snap) {
          var list = [];
          snap.forEach(function (doc) {
            var d = doc.data() || {};
            d.id = d.id || doc.id;
            list.push(d);
          });
          try { onDocs(list); } catch (e) { console.warn('[realtime] 반영 실패: ' + label, e); }
        }, function (err) {
          console.warn('[realtime] ' + label + ' 구독 오류', err);
        });
        if (typeof unsub === 'function') { realtime.unsubs.push(unsub); return true; }
      } catch (e) { console.warn('[realtime] ' + label + ' 구독 실패', e); }
      return false;
    }

    var any = false;
    any = watch('assignments', db.collection('assignments'), realtimeApplyAssignments) || any;
    // v2.1.0: Help 요청 실시간 구독 — 요청자 버튼(수락됨)·응답 모달·지원 소식 플로팅 알림
    any = watch('helpRequests', db.collection('helpRequests'), realtimeApplyHelpRequests) || any;
    if (state.user.role === 'admin') {
      any = watch('users', db.collection('users'), realtimeApplyUsers) || any;
      if (isSuperAdmin()) {
        try {
          any = watch('sentLogs', db.collection('sentLogs').orderBy('sentAtMs', 'desc').limit(40), realtimeApplyLogs) || any;
        } catch (e) { /* orderBy/limit 미지원 환경은 건너뜀 */ }
      }
    }
    if (any) realtime.active = true;
    // v2.0.0: Help 요청 기능 ON/OFF 설정(config/app)을 실시간으로 따라갑니다.
    try {
      var cfgRef = db.collection('config').doc('app');
      if (cfgRef && typeof cfgRef.onSnapshot === 'function') {
        var unsubCfg = cfgRef.onSnapshot(function (snap) {
          try { realtimeApplyConfig(snap && snap.exists ? (snap.data() || {}) : {}); } catch (e) { console.warn('[realtime] config 반영 실패', e); }
        }, function (err) {
          console.warn('[realtime] config 구독 오류', err);
        });
        if (typeof unsubCfg === 'function') { realtime.unsubs.push(unsubCfg); realtime.active = true; }
      }
    } catch (e) { console.warn('[realtime] config 구독 실패', e); }
  }

  /* =========================================================================
   * 8. 화면 — 아이콘 · 상단바 · 탭바
   * ========================================================================= */
  var ICONS = {
    my: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="16" rx="3"/><path d="M8 3v4M16 3v4M4 11h16"/><path d="M9 15.5l2 2 4-4"/></svg>',
    table: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9.5h18M3 15h18M9 4v16M15 4v16"/></svg>',
    bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10.3 21a2 2 0 0 0 3.4 0"/></svg>',
    admin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3v5c0 4.4-2.9 8.2-7 10-4.1-1.8-7-5.6-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/></svg>',
    account: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4.5 20c0-3.6 3.4-5.6 7.5-5.6s7.5 2 7.5 5.6"/></svg>'
  };

  function modeBadgeHtml() {
    if (MODE === 'local') return '<span class="mode-badge" title="로컬 테스트 모드: 이 브라우저에만 저장됩니다">로컬 테스트 모드</span>';
    return '';
  }

  function topbarHtml() {
    return '' +
      '<header class="topbar"><div class="topbar-inner">' +
        '<div class="brand"><img class="brand-logo" src="icons/icon-192.png" alt="">' +
          '<div class="brand-text"><div class="brand-title">앰프•마이크 임명</div>' +
          '<div class="brand-sub">2027 · 오디오·비디오 · 이동 마이크</div></div></div>' +
        '<div class="topbar-right">' + modeBadgeHtml() +
          '<span class="user-pill" title="로그인한 이름">' + esc(state.user.name) + '</span>' +
        '</div>' +
      '</div></header>';
  }

  function tabbarHtml() {
    var isAdmin = state.user.role === 'admin';
    var tabs = [
      { id: 'my', label: '내 임명', icon: ICONS.my },
      { id: 'table', label: '임명표', icon: ICONS.table },
      { id: 'notify', label: '알림', icon: ICONS.bell }
    ];
    if (isAdmin) tabs.push({ id: 'admin', label: '관리자', icon: ICONS.admin, badge: state.pendingCount });
    else tabs.push({ id: 'account', label: '계정', icon: ICONS.account });
    var activeIdx = 0;
    for (var ti = 0; ti < tabs.length; ti++) { if (tabs[ti].id === state.tab) { activeIdx = ti; break; } }
    var startIdx = (typeof state._tabSlideFrom === 'number') ? state._tabSlideFrom : activeIdx;
    return (state.showNotifCoach ?
      '<div class="notif-coach" role="status" aria-live="polite">' +
        '<button type="button" class="notif-coach-bubble" data-action="go-notify-coach">여기서 알림을 허용해 주세요</button>' +
      '</div>' : '') +
      '<nav class="tabbar" aria-label="주요 화면"><div class="tabbar-inner">' +
      '<span class="tab-indicator" id="tab-indicator" aria-hidden="true" style="width:' + (100 / tabs.length) + '%;transform:translateX(' + (startIdx * 100) + '%);' + (startIdx !== activeIdx ? 'transition:none;' : '') + '"></span>' +
      tabs.map(function (t) {
        var active = state.tab === t.id;
        return '<button type="button" class="tab-btn' + (active ? ' active' : '') + '" data-action="tab" data-tab="' + t.id + '"' +
          (active ? ' aria-current="page"' : '') + '>' + t.icon + '<span>' + esc(t.label) + '</span>' +
          (t.badge ? '<span class="tab-badge">' + t.badge + '</span>' : '') + '</button>';
      }).join('') + '</div></nav>';
  }
  function tabIndexFor(id) {
    var order = ['my', 'table', 'notify', (state.user && state.user.role === 'admin') ? 'admin' : 'account'];
    var idx = order.indexOf(id);
    return idx >= 0 ? idx : 0;
  }

  /* =========================================================================
   * 9. 로그인 / 신규 등록 화면
   * ========================================================================= */
  function authHtml() {
    var body = '';
    if (state.authView === 'pending-sent') {
      body = '' +
        '<div class="pending-box">' +
          '<div class="pending-icon" aria-hidden="true">📨</div>' +
          '<h3>등록 요청을 보냈습니다</h3>' +
          '<p>관리자가 승인하면 로그인할 수 있습니다.</p>' +
          '<button type="button" class="btn btn-primary btn-block" data-action="auth-view" data-view="login">로그인 화면으로</button>' +
        '</div>';
    } else if (state.authView === 'register') {
      body = '' +
        '<form data-form="register" id="register-form" novalidate>' +
          '<div class="field"><label for="reg-name">이름 (아이디로 사용)</label>' +
            '<input class="input" id="reg-name" name="name" autocomplete="username" placeholder="예: 홍길동" maxlength="12" required></div>' +
          '<div class="field"><label for="reg-pw">비밀번호 (4자 이상)</label>' +
            '<input class="input" id="reg-pw" name="password" type="password" autocomplete="new-password" placeholder="사용할 비밀번호" required></div>' +
          '<div class="field"><label for="reg-pw2">비밀번호 확인</label>' +
            '<div class="pw-confirm-wrap" id="reg-pw2-wrap">' +
              '<input class="input" id="reg-pw2" name="password2" type="password" autocomplete="new-password" placeholder="비밀번호를 한 번 더" required>' +
              '<span class="pw-match-check" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>' +
            '</div></div>' +
          '<div id="auth-error" class="form-error hidden" role="alert"></div>' +
          '<button type="submit" class="btn btn-primary btn-block" id="register-submit" style="margin-top:12px">등록 요청 보내기</button>' +
        '</form>' +
        '<p class="note-line center">요청하면 <b>승인 대기</b> 상태가 됩니다. 관리자가 승인한 뒤 로그인해 알림을 설정할 수 있어요.</p>';
    } else {
      body = '' +
        '<form data-form="login" id="login-form" novalidate>' +
          '<div class="field"><label for="login-name">아이디 (이름)</label>' +
            '<input class="input" id="login-name" name="name" autocomplete="username" placeholder="본인 이름 입력" maxlength="12" required></div>' +
          '<div class="field"><label for="login-pw">비밀번호</label>' +
            '<input class="input" id="login-pw" name="password" type="password" autocomplete="current-password" placeholder="비밀번호" required></div>' +
          '<div id="auth-error" class="form-error hidden" role="alert"></div>' +
          '<button type="submit" class="btn btn-primary btn-block" id="login-submit" style="margin-top:12px">로그인</button>' +
        '</form>' +
        '<div class="auth-help info-box">' + (MODE === 'local'
          ? '지금은 <b>로컬 테스트 모드</b>입니다(이 브라우저에만 저장). 기본 관리자 계정 <b>박지민</b> / 비밀번호 <b>1914</b> 로 바로 들어가 볼 수 있어요.'
          : '처음 오셨다면 <b>신규 등록 요청</b>에서 이름과 비밀번호를 등록해 주세요. 관리자가 승인하면 로그인할 수 있습니다.') + '</div>';
    }
    return '' +
      '<div class="auth-wrap"><div class="auth-card">' +
        '<div class="auth-head">' +
          '<img class="auth-logo" src="icons/icon-192.png" alt="">' +
          '<h1 class="auth-title">앰프•마이크 임명</h1>' +
          '<p class="auth-sub">오디오·비디오 · 이동 마이크 임명을 미리 알려 드려요</p>' +
        '</div>' +
        (state.authView === 'pending-sent' ? '' :
          '<div class="auth-tabs" role="tablist">' +
            '<span class="auth-tab-indicator" id="auth-tab-indicator" aria-hidden="true" style="transform:translateX(' + (((typeof state._authSlideFrom === 'number') ? state._authSlideFrom : (state.authView === 'register' ? 1 : 0)) * 100) + '%);' + ((typeof state._authSlideFrom === 'number' && state._authSlideFrom !== (state.authView === 'register' ? 1 : 0)) ? 'transition:none;' : '') + '"></span>' +
            '<button type="button" class="auth-tab' + (state.authView === 'login' ? ' active' : '') + '" data-action="auth-view" data-view="login" role="tab">로그인</button>' +
            '<button type="button" class="auth-tab' + (state.authView === 'register' ? ' active' : '') + '" data-action="auth-view" data-view="register" role="tab">신규 등록 요청</button>' +
          '</div>') +
        body +
        '<div class="auth-foot">' + modeBadgeHtml() + '</div>' +
      '</div><div class="auth-version">v' + esc(APP_VERSION) + '</div></div>';
  }

  function showAuthError(msg) {
    var el = $('#auth-error');
    if (el) { el.textContent = msg; el.classList.remove('hidden'); }
  }

  function doLogin(form) {
    var name = normalizeName(form.querySelector('[name="name"]').value);
    var pw = form.querySelector('[name="password"]').value;
    var btn = form.querySelector('button[type="submit"]');
    if (!name) return showAuthError('아이디(이름)를 입력해 주세요.');
    if (!pw) return showAuthError('비밀번호를 입력해 주세요.');
    if (btn) btn.disabled = true;
    return store.getUser(name).then(function (user) {
      if (!user) throw { friendly: '등록되지 않은 이름입니다. 처음이라면 [신규 등록 요청]에서 등록을 요청해 주세요.' };
      if (user.status === 'pending') throw { friendly: '아직 관리자 승인을 기다리고 있습니다. 승인되면 로그인할 수 있어요.' };
      if (user.status === 'rejected') throw { friendly: '등록 요청이 거절되었습니다. 관리자에게 문의해 주세요.' };
      if (user.status !== 'approved') throw { friendly: '로그인할 수 없는 계정 상태입니다. 관리자에게 문의해 주세요.' };
      return hashPassword(pw, user.salt || '').then(function (hash) {
        if (hash !== user.passwordHash) throw { friendly: '비밀번호가 올바르지 않습니다.' };
        return startSession(user);
      });
    }).catch(function (e) {
      if (btn) btn.disabled = false;
      showAuthError((e && e.friendly) || '로그인에 실패했습니다. 잠시 후 다시 시도해 주세요.');
      console.warn('로그인 실패', e);
    });
  }

  function doRegister(form) {
    var name = normalizeName(form.querySelector('[name="name"]').value);
    var pw = form.querySelector('[name="password"]').value;
    var pw2 = form.querySelector('[name="password2"]').value;
    var btn = form.querySelector('button[type="submit"]');
    if (!isValidName(name)) return showAuthError('이름은 한글/영문으로 시작하는 2~12자(공백 포함 가능)로 입력해 주세요.');
    if (!pw || pw.length < 4) return showAuthError('비밀번호는 4자 이상으로 정해 주세요.');
    if (pw.length > 60) return showAuthError('비밀번호가 너무 깁니다.');
    if (pw !== pw2) return showAuthError('비밀번호와 비밀번호 확인이 서로 다릅니다.');
    if (btn) btn.disabled = true;
    return store.getUser(name).then(function (existing) {
      if (existing) {
        if (existing.status === 'pending') throw { friendly: '이미 등록 요청이 접수되어 승인을 기다리고 있습니다.' };
        if (existing.status === 'approved') throw { friendly: '이미 등록된 이름입니다. [로그인]에서 비밀번호로 로그인해 주세요. 비밀번호를 잊었다면 관리자에게 초기화를 요청하세요.' };
        throw { friendly: '이미 등록 기록이 있는 이름입니다. 관리자에게 문의해 주세요.' };
      }
      var salt = randomSalt();
      return hashPassword(pw, salt).then(function (hash) {
        var now = Date.now();
        return store.createUser({
          name: name, role: 'member', status: 'pending', passwordHash: hash, salt: salt,
          createdAt: now, fcmTokens: [], notify: defaultNotify(), mustChangePassword: false
        });
      });
    }).then(function () {
      state.authView = 'pending-sent';
      render();
    }).catch(function (e) {
      if (btn) btn.disabled = false;
      showAuthError((e && e.friendly) || (e && e.message) || '등록 요청에 실패했습니다. 잠시 후 다시 시도해 주세요.');
    });
  }

  /* =========================================================================
   * 10. 내 임명 화면
   * ========================================================================= */
  /* v1.5.2: 내 임명 탭 역할 키 — 오디오·비디오=토스 블루, 이동 마이크=중립 그레이 */
  function roleOfDuty(key) {
    var meta = DUTY_META[key];
    if (!meta || meta.group === 'mic') return 'mic';
    return key === 'video' ? 'video' : 'audio';
  }
  /* v1.9.2: 오디오 아이콘을 앱 아이콘의 5줄 음높낮이(사운드 바)로 통일 */
  var ROLE_ICON_SVG = {
    audio: '<svg class="role-chip-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/></svg>',
    video: '<svg class="role-chip-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3.2" y="6.8" width="11.6" height="10.4" rx="2.4"/><path d="M14.8 10.6l5.4-3v8.8l-5.4-3"/></svg>',
    mic: '<svg class="role-chip-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="9" y="3.2" width="6" height="10.6" rx="3"/><path d="M5.6 11.2a6.4 6.4 0 0 0 12.8 0"/><path d="M12 17.6v3.2"/></svg>'
  };
  function dutyChipHtml(key) {
    var meta = DUTY_META[key];
    var role = roleOfDuty(key);
    return '<span class="role-chip role-chip-' + role + '">' + (ROLE_ICON_SVG[role] || '') +
      '<span class="role-chip-label">' + esc(meta.label) + '</span></span>';
  }

  function countdownLabel(a, nowMs) {
    var todayKst = kstDateOfMs(nowMs);
    var diff = dateDiffDays(todayKst, a.date);
    if (diff === 0) return '오늘';
    if (diff === 1) return '내일';
    if (diff > 1) return 'D-' + diff;
    return '지난 임명';
  }

  function myScreenHtml() {
    var name = state.user.name;
    var nowMs = Date.now();
    var mine = state.assignments.filter(function (a) { return dutiesOf(a, name).length > 0; });
    var upcoming = mine.filter(function (a) { return meetingStartMs(a) + 2 * HOUR_MS >= nowMs; });
    var past = mine.filter(function (a) { return meetingStartMs(a) + 2 * HOUR_MS < nowMs; }).reverse();
    var html = '';

    if (state.user.mustChangePassword) {
      var acctIsAdmin = state.user.role === 'admin';
      html += '<div class="warn-box" style="margin-bottom:12px"><b>임시 비밀번호로 로그인했습니다.</b><br>다른 사람이 아는 비밀번호일 수 있으니 [' + (acctIsAdmin ? '관리자' : '계정') + '] 탭의 <b>내 계정</b>에서 새 비밀번호로 바꿔 주세요. ' +
        '<button type="button" class="btn btn-sm btn-secondary" data-action="tab" data-tab="' + (acctIsAdmin ? 'admin' : 'account') + '" style="margin-left:6px">바꾸러 가기</button></div>';
    }

    if (!mine.length) {
      html += '<div class="card"><div class="empty-state"><span class="emoji" aria-hidden="true">📋</span>' +
        '아직 ' + esc(name) + ' 에게 배정된 임명이 없습니다.<br><span class="small">관리자가 임명표를 등록하면 여기에 나타납니다.</span></div></div>';
    }

    if (upcoming.length) {
      var next = upcoming[0];
      var nextDuties = dutiesOf(next, name);
      var hasAV = nextDuties.indexOf('audio') !== -1 || nextDuties.indexOf('video') !== -1;
      var isNextToday = next.date === kstDateOfMs(nowMs);
      // v1.5.1: 히어로 카드는 역할과 관계없이 항상 토스 블루로 고정
      html += '<section class="hero-card" data-date="' + esc(next.date) + '">' +
        (isNextToday ? '' : '<span class="hero-countdown">' + esc(countdownLabel(next, nowMs)) + '</span>') +
        '<div class="hero-label">다음 임명</div>' +
        '<div class="hero-date">' + esc(isNextToday ? '오늘' : dateLabel(next.date)) + '</div>' +
        '<div class="hero-dayline">' + esc(DOW_KO[next.dayType] || '') + ' · ' + esc(time12(next.startTime)) + ' 집회 시작' + (next.isSpecialDay ? ' · 특별 일정' : '') + '</div>' +
        '<div class="hero-duties">' + nextDuties.map(function (k) {
          var meta = DUTY_META[k];
          var role = roleOfDuty(k);
          var dutyBox = '<span class="hero-duty">' + (ROLE_ICON_SVG[role] || '') + '<span>' + esc(meta.label) + '</span></span>';
          if (!helpRequestEnabled()) return dutyBox;
          var hBtn = helpButtonState(next.id, k);
          return '<div class="hero-duty-row">' + dutyBox +
            '<button type="button" class="hero-help-btn' + hBtn.cls + '" data-action="help-open" data-source="hero" data-id="' + esc(next.id) + '" data-duty="' + esc(k) + '">' + hBtn.label + '</button></div>';
        }).join('') + '</div>' +
        (hasAV
          ? '<div class="hero-arrival"><div class="arrival-clock" aria-label="도착 시각 ' + esc(next.arrivalTime) + '">' + esc(next.arrivalTime) + '</div>' +
            '<div class="arrival-text"><div class="arrival-sub">집회 시작 30분 전까지 도착해주세요.</div></div></div>'
          : '') +
        (next.isSpecialDay && next.note ? '<div class="hero-note">' + esc(next.note) + '</div>' : '') +
      '</section>';

      if (upcoming.length > 1) {
        html += '<div class="section-title">다가오는 임명 <span class="count-badge calm">' + (upcoming.length - 1) + '</span></div>';
        html += upcoming.slice(1).map(function (a) { return assignCardHtml(a, name, nowMs); }).join('');
      }
    } else if (mine.length) {
      html += '<div class="card"><div class="empty-state"><span class="emoji" aria-hidden="true">✅</span>' +
        '다가오는 임명이 없습니다.<br><span class="small">다음 임명표가 등록되면 여기에 보여 드릴게요.</span></div></div>';
    }

    if (mine.length) html += summaryHtml(mine);

    if (past.length) {
      html += '<details class="fold"><summary>지난 임명 <span class="count-badge calm">' + past.length + '</span></summary><div class="fold-body">' +
        past.map(function (a) { return assignCardHtml(a, name, nowMs, true); }).join('') + '</div></details>';
    }

    html += '<p class="note-line center">전체 일정은 아래 <b>임명표</b> 탭에서 볼 수 있습니다. ' +
      '<button type="button" class="btn btn-ghost btn-sm" data-action="tab" data-tab="table">임명표 보기</button></p>';
    return html;
  }

  function assignCardHtml(a, name, nowMs, isPast) {
    var duties = dutiesOf(a, name);
    var isToday = kstDateOfMs(nowMs) === a.date;
    var cls = 'assign-card' + (isToday ? ' is-today' : '') + (a.isSpecialDay ? ' is-special' : '');
    var d = dateObj(a.date);
    var dow = DOW_KEYS[d.getUTCDay()];
    var boxCls = 'date-box' + (dow === 'sunday' ? ' is-sun' : (dow === 'saturday' ? ' is-sat' : ''));
    /* v1.5.2: 목록 카드에서 「집회 시작 …」 시각 줄과 「도착 … 30분 전」 배지 삭제.
       날짜 옆에 역할 칩(15px·700)을 크게 두고, 우측에는 D-day만 담백하게 표시한다. */
    var dday = '';
    if (!isPast) {
      var dd = countdownLabel(a, nowMs);
      if (dd !== '오늘') dday = '<span class="assign-dday">' + esc(dd) + '</span>';
    }
    var helpOn = helpRequestEnabled() && !isPast;
    var dutiesHtml = '<div class="assign-duties">' + duties.map(dutyChipHtml).join('') + '</div>';
    if (helpOn) {
      var cardKey = duties[0];
      var cBtn = helpButtonState(a.id, cardKey);
      dutiesHtml = '<div class="assign-foot">' + dutiesHtml +
        '<button type="button" class="assign-help-btn' + cBtn.cls + '" data-action="help-open" data-source="upcoming" data-id="' + esc(a.id) + '" data-duty="' + esc(cardKey) + '">' + cBtn.label + '</button></div>';
    }
    return '<div class="' + cls + '" data-date="' + esc(a.date) + '">' +
      '<div class="' + boxCls + '"><div class="db-month">' + (d.getUTCMonth() + 1) + '월</div><div class="db-day">' + d.getUTCDate() + '</div><div class="db-dow">' + DOW_SHORT[dow] + '</div></div>' +
      '<div class="assign-body">' +
        '<div class="assign-head">' +
          '<div class="assign-date-line">' + esc(dateLabel(a.date)) +
            (isToday && !isPast ? ' <span class="pill pill-today">오늘</span>' : '') +
            (a.isSpecialDay ? ' <span class="pill pill-special">' + esc(a.note || '특별 일정') + '</span>' : '') +
            (isPast ? ' <span class="pill pill-muted">지남</span>' : '') +
          '</div>' +
          dday +
        '</div>' +
        dutiesHtml +
      '</div></div>';
  }

  function summaryHtml(mine) {
    var months = [];
    mine.forEach(function (a) { var mk = monthKey(a.date); if (months.indexOf(mk) === -1) months.push(mk); });
    months.sort();
    var totals = { mic1: 0, mic2: 0, audio: 0, video: 0 };
    var rows = months.map(function (mk) {
      var counts = { mic1: 0, mic2: 0, audio: 0, video: 0 };
      mine.forEach(function (a) {
        if (monthKey(a.date) !== mk) return;
        DUTY_KEYS.forEach(function (k) { if (a[k] === state.user.name) { counts[k]++; totals[k]++; } });
      });
      var total = counts.mic1 + counts.mic2 + counts.audio + counts.video;
      return '<tr>' +
        '<td class="month-cell">' + esc(monthLabel(mk)) + '</td>' +
        DUTY_KEYS.map(function (k) { return '<td class="' + (counts[k] ? 'num-on' : 'num-zero') + '">' + counts[k] + '</td>'; }).join('') +
        '<td class="num-on">' + total + '</td></tr>';
    }).join('');
    var grand = totals.mic1 + totals.mic2 + totals.audio + totals.video;
    var html = '<div class="section-title">월별 임명 횟수</div><div class="card" style="padding:0;overflow:hidden">' +
      '<div class="table-wrap" style="border:0;border-radius:0"><table class="summary-table"><thead><tr>' +
      '<th>월</th><th class="sum-mic">MIC1</th><th class="sum-mic">MIC2</th><th class="sum-audio">오디오</th><th class="sum-video">비디오</th><th>합계</th></tr></thead>' +
      '<tbody>' + rows + '</tbody>' +
      '<tfoot><tr><td class="month-cell">전체</td>' +
      DUTY_KEYS.map(function (k) { return '<td>' + totals[k] + '</td>'; }).join('') +
      '<td>' + grand + '</td></tr></tfoot></table></div></div>';
    return html;
  }

  /* =========================================================================
   * 11. 전체 임명표 화면
   * ========================================================================= */
  function allNames() {
    var set = {};
    (SEED.members || []).forEach(function (n) { set[n] = true; });
    state.assignments.forEach(function (a) { DUTY_KEYS.forEach(function (k) { if (a[k]) set[a[k]] = true; }); });
    return Object.keys(set).sort(function (a, b) { return a.localeCompare(b, 'ko'); });
  }
  function monthsOf(assignments) {
    var set = {};
    assignments.forEach(function (a) { set[monthKey(a.date)] = true; });
    return Object.keys(set).sort();
  }

  function tableScreenHtml() {
    var months = monthsOf(state.assignments);
    var nowMs = Date.now();
    var todayKst = kstDateOfMs(nowMs);
    if (!months.length) {
      return '<div class="card"><div class="empty-state"><span class="emoji" aria-hidden="true">🗓️</span>등록된 임명표가 없습니다.<br><span class="small">관리자가 임명표를 추가하면 여기에 표시됩니다.</span></div></div>';
    }
    if (!state.tableMonth || months.indexOf(state.tableMonth) === -1) {
      var cur = monthKey(todayKst);
      if (months.indexOf(cur) !== -1) {
        state.tableMonth = cur;
      } else {
        // 이번 달이 없으면: 앞으로 남은 임명이 있는 첫 달 → 없으면 마지막 달
        var upcomingMonths = months.filter(function (m) {
          return state.assignments.some(function (a) { return monthKey(a.date) === m && a.date >= todayKst; });
        });
        state.tableMonth = upcomingMonths.length ? upcomingMonths[0] : months[months.length - 1];
      }
    }
    var mk = state.tableMonth;
    var filter = state.tableFilter;
    var highlightName = filter || state.user.name;
    var kind = state.tableKind === 'mic' ? 'mic' : 'av';
    var html = '';

    // 임명표 종류(오디오/비디오 ↔ 이동 마이크) 서브 탭
    var segTarget = kind === 'mic' ? 1 : 0;
    var segStart = (typeof state._segSlideFrom === 'number') ? state._segSlideFrom : segTarget;
    html += '<div class="table-seg" role="tablist" aria-label="임명표 종류">' +
      '<span class="table-seg-indicator" id="table-seg-indicator" aria-hidden="true" style="transform:translateX(' + (segStart * 100) + '%);' + (segStart !== segTarget ? 'transition:none;' : '') + '"></span>' +
      '<button type="button" class="table-seg-btn' + (kind === 'av' ? ' active' : '') + '" role="tab" aria-selected="' + (kind === 'av') + '" data-action="table-sub" data-sub="av">오디오/비디오</button>' +
      '<button type="button" class="table-seg-btn' + (kind === 'mic' ? ' active' : '') + '" role="tab" aria-selected="' + (kind === 'mic') + '" data-action="table-sub" data-sub="mic">이동 마이크</button>' +
      '</div>';

    html += '<div class="chips" role="tablist" aria-label="월 선택">' + months.map(function (m) {
      return '<button type="button" class="chip' + (m === mk ? ' active' : '') + '" data-action="table-month" data-month="' + esc(m) + '" role="tab" aria-selected="' + (m === mk) + '">' +
        esc(monthLabel(m)) + '<span class="chip-sub">' + (Number(m.split('-')[0]) === (SEED.meta || {}).year ? '' : m.split('-')[0] + '.') + '</span></button>';
    }).join('') + '</div>';

    html += '<div class="filter-bar">' +
      '<label class="sr-only" for="name-filter">이름으로 찾기</label>' +
      '<select class="select" id="name-filter" data-change="table-filter">' +
        '<option value="">전체 이름 보기</option>' +
        allNames().map(function (n) { return '<option value="' + esc(n) + '"' + (filter === n ? ' selected' : '') + '>' + esc(n) + (n === state.user.name ? ' (나)' : '') + '</option>'; }).join('') +
      '</select>' +
      '<button type="button" class="btn btn-sm ' + (filter === state.user.name ? 'btn-primary' : 'btn-secondary') + '" data-action="table-filter-me">내 임명만</button>' +
    '</div>';

    var inMonth = state.assignments.filter(function (a) { return monthKey(a.date) === mk; });
    var micRows = inMonth.filter(function (a) { return a.mic1 || a.mic2; });
    var avRows = inMonth.filter(function (a) { return a.audio || a.video; });

    if (kind === 'mic') {
      html += '<div class="card table-card">' +
        '<div class="table-card-head"><div class="table-card-title">' + esc(DOW_KO.thursday || '') + ' · 주일 이동 마이크</div><div class="table-card-note">' + esc(monthLabelFull(mk)) + '</div></div>' +
        (micRows.length
          ? '<div class="table-wrap"><table class="duty-table" id="mic-table"><colgroup><col class="c-date"><col class="c-role"><col class="c-role"></colgroup><thead><tr><th class="col-date">날짜</th><th class="col-role col-mic">MIC1</th><th class="col-role col-mic">MIC2</th></tr></thead><tbody>' +
            micRows.map(function (a) { return micRowHtml(a, highlightName, filter, todayKst); }).join('') +
            '</tbody></table></div>'
          : '<div class="empty-state"><span class="emoji" aria-hidden="true">🎤</span>이 달에는 이동 마이크 임명이 없습니다.</div>') +
        '</div>';
    } else {
      html += '<div class="card table-card">' +
        '<div class="table-card-head"><div class="table-card-title">회중 앰프 · 오디오 / 비디오</div><div class="table-card-note">' + esc(monthLabelFull(mk)) + '</div></div>' +
        (avRows.length
          ? '<div class="table-wrap"><table class="duty-table" id="av-table"><colgroup><col class="c-date"><col class="c-role"><col class="c-role"></colgroup><thead><tr><th class="col-date">날짜</th><th class="col-role col-audio">오디오</th><th class="col-role col-video">비디오</th></tr></thead><tbody>' +
            avRows.map(function (a) { return avRowHtml(a, highlightName, filter, todayKst); }).join('') +
            '</tbody></table></div>'
          : '<div class="empty-state"><span class="emoji" aria-hidden="true">🎚️</span>이 달에는 오디오/비디오 임명이 없습니다.</div>') +
        '</div>';
    }

    // v1.5.0: 범례의 「내 임명」 점도 현재 탭·이 달의 역할 색(오디오 블루 · 비디오 에메랄드 · 마이크 퍼플)에 맞춘다.
    var legendRole = ' is-mic';
    if (kind !== 'mic') {
      var roleAudioOn = inMonth.some(function (a) { return a.audio === highlightName; });
      var roleVideoOn = inMonth.some(function (a) { return a.video === highlightName; });
      if (roleAudioOn && !roleVideoOn) legendRole = ' is-audio';
      else if (roleVideoOn && !roleAudioOn) legendRole = ' is-video';
      else legendRole = ' is-audio is-video';
    }
    html += '<div class="legend">' +
      '<span><i class="sw me' + legendRole + '"></i>내 임명' + (filter && filter !== state.user.name ? ' / ' + esc(filter) + ' 임명' : '') + '</span>' +
      '<span><i class="sw sp"></i>특별 일정</span>' +
      '<span>굵은 테두리 = 오늘</span>' +
      '</div>';
    html += '<p class="note-line">' + (kind === 'mic'
      ? '이동 마이크 담당은 <b>집회 시작 시각</b>에 맞춰 오시면 됩니다.'
      : '오디오/비디오는 집회 시작 30분 전까지 도착해주세요.') + '</p>';
    if (inMonth.some(function (a) { return a.isSpecialDay; })) {
      html += '<p class="note-line"><span class="pill pill-special">특별 일정</span> ' + inMonth.filter(function (a) { return a.isSpecialDay; }).map(function (a) {
        return esc(dateShort(a.date)) + ' ' + esc(a.note || '특별 일정');
      }).join(' · ') + '</p>';
    }
    return html;
  }

  function rowClasses(a, todayKst) {
    var cls = [];
    if (a.isSpecialDay) cls.push('row-special');
    if (a.date === todayKst) cls.push('row-today');
    if (a.date < todayKst) cls.push('row-past');
    return cls.join(' ');
  }
  // role: 'audio' | 'video' | 'mic' — 내 임명 셀에만 역할별 강조 색을 입힌다.
  function nameCellHtml(name, highlightName, filter, role) {
    if (!name) return '<td class="name-cell empty">—</td>';
    var own = name === state.user.name;
    var hl = name === highlightName;
    var tag = '';
    if (own) tag = '<span class="me-tag">내 임명</span>';
    else if (hl && filter) tag = '<span class="me-tag">선택</span>';
    var cls = 'name-cell' + (hl ? ' me' : '') + (own && role ? ' is-' + role : '');
    return '<td class="' + cls + '">' + esc(name) + tag + '</td>';
  }
  function dateCellHtml(a, todayKst) {
    var d = dateObj(a.date);
    var dow = DOW_KEYS[d.getUTCDay()];
    var cls = dow === 'sunday' ? ' is-sun' : '';
    var isToday = a.date === todayKst;
    // v1.3.0: 날짜와 요일을 한 줄로 — "1/3 (일)"
    return '<td class="col-date"><span class="date-line"><span class="date-main">' + (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + '</span> ' +
      '<span class="date-dow' + cls + '">(' + DOW_SHORT[dow] + ')</span></span>' +
      (isToday ? '<span class="date-today">오늘</span>' : '') +
      (a.isSpecialDay ? '<span class="pill pill-special date-special">' + esc(a.note || '특별') + '</span>' : '') +
      '</td>';
  }
  function micRowHtml(a, highlightName, filter, todayKst) {
    var show = !filter || a.mic1 === filter || a.mic2 === filter;
    return '<tr class="' + rowClasses(a, todayKst) + '"' + (show ? '' : ' hidden') + '>' +
      dateCellHtml(a, todayKst) +
      nameCellHtml(a.mic1, highlightName, filter, 'mic') + nameCellHtml(a.mic2, highlightName, filter, 'mic') + '</tr>';
  }
  function avRowHtml(a, highlightName, filter, todayKst) {
    var show = !filter || a.audio === filter || a.video === filter;
    return '<tr class="' + rowClasses(a, todayKst) + '"' + (show ? '' : ' hidden') + '>' +
      dateCellHtml(a, todayKst) +
      nameCellHtml(a.audio, highlightName, filter, 'audio') + nameCellHtml(a.video, highlightName, filter, 'video') + '</tr>';
  }

  /* =========================================================================
   * 12. 알림 설정 화면
   * ========================================================================= */
  function isIOS() { return /iphone|ipad|ipod/i.test(navigator.userAgent || ''); }
  function isStandalone() {
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
    } catch (e) {}
    return window.navigator.standalone === true;
  }
  function pushSupport() {
    var hasNotif = (typeof window.Notification !== 'undefined');
    var perm = hasNotif ? Notification.permission : 'unsupported';
    var hasSW = ('serviceWorker' in navigator);
    var secure = (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1');
    return { hasNotif: hasNotif, perm: perm, hasSW: hasSW, secure: secure, standalone: isStandalone(), ios: isIOS() };
  }
  function pushEnabledForUser() {
    if (!state.user) return false;
    if (MODE === 'firebase') return !!((state.user.fcmTokens && state.user.fcmTokens.length) || state.user._cachedFcmCount);
    return !!state.user.localPush;
  }

  function notifyScreenHtml() {
    var sup = pushSupport();
    var u = state.user;
    var enabled = pushEnabledForUser();
    var st = normalizeSettings(u.notify);
    var html = '';

    if (sup.ios && !sup.standalone) {
      html += '<div class="card" id="ios-guide">' +
        '<div class="card-head"><div><h3 class="card-title">아이폰에서 알림 받기</h3>' +
        '<p class="card-sub">아이폰은 <b>홈 화면에 추가</b>한 앱에서만 푸시 알림을 받을 수 있습니다. (iOS 16.4 이상)</p></div></div>' +
        '<ol class="steps">' +
          '<li>Safari 하단 가운데의 <b>공유</b> 버튼(□↑)을 누릅니다.</li>' +
          '<li>목록을 내려 <b>홈 화면에 추가</b>를 누르고, 오른쪽 위 <b>추가</b>를 누릅니다.</li>' +
          '<li>홈 화면에 생긴 <b>앰프•마이크 임명</b> 아이콘으로 앱을 연 뒤, 이 화면에서 <b>알림 켜기</b>를 누릅니다.</li>' +
        '</ol></div>';
    }

    // --- 알림 상태 카드 ---
    var nowMs = Date.now();
    var all = upcomingNotificationsForUser(u, state.assignments, nowMs, { includeRecentMs: 0 });
    var nextAlertText = all.length ? msToDisplay(all[0].atMs).date : '없음';
    var nextAlertCls = all.length ? '' : 'muted';
    var permText = sup.perm === 'granted' ? '허용됨' : (sup.perm === 'denied' ? '차단됨' : (sup.perm === 'default' ? '아직 묻지 않음' : '지원 안 함'));
    var permCls = sup.perm === 'granted' ? 'st-ok' : (sup.perm === 'denied' ? 'st-bad' : 'st-warn');
    var deviceText = sup.standalone ? '홈 화면 앱' : (sup.ios ? 'Safari 브라우저' : '브라우저');
    html += '<div class="card">' +
      '<div class="card-head"><div><h3 class="card-title">알림 상태</h3><p class="card-sub">임명 시각에 맞춰 이 기기로 알림을 보내 드립니다.</p></div></div>' +
      '<div class="status-grid">' +
        '<div class="status-tile"><div class="st-label">알림 권한</div><div class="st-value ' + permCls + '">' + permText + '</div></div>' +
        '<div class="status-tile"><div class="st-label">이 기기의 알림</div><div class="st-value ' + (enabled ? 'st-ok' : 'st-warn') + '">' + (enabled ? '켜짐' : '꺼짐') + '</div></div>' +
        '<div class="status-tile"><div class="st-label">실행 방식</div><div class="st-value">' + deviceText + '</div></div>' +
        '<div class="status-tile"><div class="st-label">다음 알림</div><div class="st-value ' + nextAlertCls + '">' + esc(nextAlertText) + '</div></div>' +
      '</div>' +
      '<div class="btn-row" style="margin-top:12px">' +
        '<button type="button" class="btn btn-primary' + ((!enabled && state.highlightEnablePush) ? ' is-soft-pulse' : '') + '" data-action="enable-push" id="btn-enable-push">' + (enabled ? '알림 다시 연결' : '알림 켜기') + '</button>' +
        '<button type="button" class="btn btn-secondary" data-action="send-test" id="btn-send-test">테스트 알림 보내기</button>' +
      '</div>' +
      (sup.perm === 'denied' ? '<div class="warn-box" style="margin-top:10px"><b>알림이 차단되어 있습니다.</b> 브라우저(또는 아이폰 설정 → 알림 → 앰프•마이크 임명)에서 이 사이트의 알림을 허용으로 바꾼 뒤 다시 시도해 주세요.</div>' : '') +
      (!sup.hasSW || !sup.secure ? '<div class="warn-box" style="margin-top:10px"><b>이 주소에서는 알림을 켤 수 없습니다.</b> 알림은 HTTPS 주소(Firebase 배포 주소)에서만 동작합니다.<br>' + esc(MODE === 'local' ? '로컬 테스트 모드에서도 이 브라우저에 한해 알림 권한을 시험해 볼 수 있지만, 실제 자동 알림은 Firebase 배포 후에 동작합니다.' : '') + '</div>' : '') +
      (MODE === 'local' ? '<div class="info-box" style="margin-top:10px"><b>로컬 테스트 모드 안내</b><br>지금은 이 브라우저에만 저장되며 <b>자동 예약 발송은 실행되지 않습니다</b>. [테스트 알림 보내기]로 기기 알림 표시를 확인할 수 있고, 아래 <b>예정 알림 미리보기</b>로 배포 후 실제 발송될 시각을 확인할 수 있습니다.</div>' : '') +
    '</div>';

    // --- 알림 시점 ---
    html += '<div class="card">' +
      '<div class="card-head"><div><h3 class="card-title">알림 받을 시점</h3><p class="card-sub">여러 개를 켜면 켠 만큼 알림이 옵니다. 바꾸면 바로 저장됩니다.</p></div></div>' +
      NOTIFY_ORDER.map(function (k) {
        var t = NOTIFY_TYPES[k];
        return '<label class="notify-option"><input type="checkbox" data-change="notify-setting" data-key="' + k + '"' + (st[k] ? ' checked' : '') + '>' +
          '<span class="no-text"><span class="no-title">' + esc(t.label) + '</span>' +
          '<span class="no-desc">' + esc(t.desc) + '</span></span></label>';
      }).join('') +
    '</div>';

    // --- 예정 알림 미리보기 ---
    var nextFew = all.slice(0, 8);
    html += '<div class="card">' +
      '<div class="card-head"><div><h3 class="card-title">예정 알림 미리보기</h3><p class="card-sub">지금 설정대로라면 이 시각에 알림이 발송됩니다. (한국 시간)</p></div></div>' +
      (nextFew.length
        ? '<ul class="preview-list">' + nextFew.map(function (n) {
            var when = msToDisplay(n.atMs);
            return '<li class="preview-item"><div class="preview-when">' + esc(when.date) + '<br>' + esc(when.time) + '</div>' +
              '<div class="preview-what"><b>' + esc(dateShort(n.assignment.date)) + ' ' + esc(n.assignment.startTime) + ' · ' + esc(n.duties.map(function (k) { return DUTY_META[k].label; }).join(' · ')) + '</b><br>' +
              esc(n.types.map(function (t) { return NOTIFY_TYPES[t].short; }).join(' + ')) + '</div></li>';
          }).join('') + '</ul>'
        : '<p class="muted small" style="margin:0">예정된 알림이 없습니다. 임명표에 배정이 생기면 여기에 표시됩니다.</p>') +
      '<p class="note-line" style="margin:10px 0 0">발송기는 5분마다 실행되며, 예정 시각에 맞춰 정확하게 알림을 보내 드립니다.</p>' +
    '</div>';

    // --- 안내(홈 화면 추가 등) ---
    if (!sup.ios) {
      html += '<details class="fold"><summary>홈 화면에 추가하는 방법 (앱처럼 사용하기)</summary><div class="fold-body">' +
        '<ol class="steps">' +
          '<li>브라우저 오른쪽 위 메뉴(⋮)를 누릅니다.</li>' +
          '<li><b>앱 설치</b> 또는 <b>홈 화면에 추가</b>를 누릅니다.</li>' +
          '<li>홈 화면에 생긴 <b>앰프•마이크 임명</b> 아이콘으로 열고, 이 화면에서 <b>알림 켜기</b>를 누릅니다.</li>' +
        '</ol></div></details>';
    } else if (sup.standalone) {
      html += '<p class="note-line center">홈 화면 앱으로 실행 중입니다. 이 상태에서 [알림 켜기]를 누르면 아이폰에서도 푸시 알림을 받을 수 있습니다.</p>';
    }

    return html;
  }

  /* --- 비밀번호 변경 폼 (계정 탭 · 관리자 탭 내 계정 공용) --- */
  function passwordFormHtml(prefix, formId, btnClass, btnLabel) {
    return '<form data-form="change-password" id="' + formId + '" novalidate>' +
      '<div class="field"><label for="' + prefix + '-current">현재 비밀번호</label><input class="input" id="' + prefix + '-current" name="current" type="password" autocomplete="current-password" required></div>' +
      '<div class="form-grid">' +
        '<div class="field"><label for="' + prefix + '-new">새 비밀번호 (4자 이상)</label><input class="input" id="' + prefix + '-new" name="next" type="password" autocomplete="new-password" required></div>' +
        '<div class="field"><label for="' + prefix + '-new2">새 비밀번호 확인</label><input class="input" id="' + prefix + '-new2" name="next2" type="password" autocomplete="new-password" required></div>' +
      '</div>' +
      '<div id="' + prefix + '-msg" class="hidden"></div>' +
      '<button type="submit" class="btn btn-secondary btn-block" id="' + prefix + '-submit" disabled>' + esc(btnLabel) + '</button>' +
    '</form>';
  }

  // 계정 · 관리자 화면 맨 아래에 붙는 앱 버전 줄
  function versionNoteHtml() {
    return '<p class="note-line center">앰프•마이크 임명 v' + esc(APP_VERSION) + (MODE === 'local' ? ' · 로컬 테스트 모드' : '') + '</p>';
  }

  /* =========================================================================
   * 12-2. 계정 화면 (일반 사용자 4번째 탭 — 관리자는 관리자 탭 안「내 계정」)
   * ========================================================================= */
  function accountScreenHtml() {
    var u = state.user;
    var nowMs = Date.now();
    var mine = state.assignments.filter(function (a) { return dutiesOf(a, u.name).length > 0; });
    var upcoming = mine.filter(function (a) { return meetingStartMs(a) + 2 * HOUR_MS >= nowMs; });
    var counts = { mic1: 0, mic2: 0, audio: 0, video: 0 };
    mine.forEach(function (a) { DUTY_KEYS.forEach(function (k) { if (a[k] === u.name) counts[k]++; }); });
    var total = counts.mic1 + counts.mic2 + counts.audio + counts.video;
    var approved = u.status === 'approved';
    var statusText = approved ? '승인됨' : (u.status === 'rejected' ? '거절됨' : '승인 대기');
    var statusCls = approved ? 'st-ok' : (u.status === 'rejected' ? 'st-bad' : 'st-warn');
    var perm = (typeof Notification !== 'undefined') ? Notification.permission : 'default';
    var hasToken = !!(u.fcmTokens && u.fcmTokens.length);
    var notifyOn = (perm === 'granted') && (MODE === 'local' || hasToken);
    var notifyText = notifyOn ? '켜짐' : (perm === 'denied' ? '차단됨' : '꺼짐');
    var notifyCls = notifyOn ? 'st-ok' : (perm === 'denied' ? 'st-bad' : 'st-warn');
    var html = '';

    /* --- 1) 내 프로필 --- */
    html += '<div class="card" id="account-profile">' +
      '<div class="profile-head">' +
        '<div class="profile-avatar" aria-hidden="true">' + esc(String(u.name || '?').slice(0, 1)) + '</div>' +
        '<div class="profile-main"><div class="profile-name">' + esc(u.name) + '</div>' +
          '<div class="profile-badges"><span class="pill pill-muted">일반 사용자</span> ' + userStatusPill(u) +
            (u.mustChangePassword ? ' <span class="pill pill-muted">임시 비번</span>' : '') +
          '</div></div>' +
      '</div>' +
      '<div class="status-grid">' +
        '<div class="status-tile"><div class="st-label">승인 상태</div><div class="st-value ' + statusCls + '">' + statusText + '</div></div>' +
        '<div class="status-tile"><div class="st-label">임명 횟수</div><div class="st-value">' + total + '회</div></div>' +
        '<div class="status-tile"><div class="st-label">다가오는 임명</div><div class="st-value">' + upcoming.length + '회</div></div>' +
        '<div class="status-tile"><div class="st-label">알림 상태</div><div class="st-value ' + notifyCls + '">' + notifyText + '</div></div>' +
      '</div>' +
      '<p class="acct-breakdown">역할별 · MIC1 <b>' + counts.mic1 + '</b>회 · MIC2 <b>' + counts.mic2 + '</b>회 · 오디오 <b>' + counts.audio + '</b>회 · 비디오 <b>' + counts.video + '</b>회</p>' +
      '<div class="acct-divider"></div>' +
      themeSegmentHtml() +
    '</div>';

    /* --- 2) 비밀번호 변경 --- */
    html += '<div class="card" id="account-password">' +
      '<div class="card-head"><div><h3 class="card-title">비밀번호 변경</h3><p class="card-sub">임시 비밀번호를 새 비밀번호로 바꿔 주세요.</p></div></div>' +
      passwordFormHtml('cp', 'change-password-form', 'btn-secondary', '비밀번호 변경') +
    '</div>';

    /* --- 3) 로그아웃 --- */
    html += '<div class="card" id="account-logout">' +
      '<button type="button" class="btn btn-secondary btn-block" data-action="logout" id="account-logout-btn">로그아웃</button>' +
      '<p class="note-line center" style="margin:10px 0 0">이 기기의 알림 연결을 끄고 로그인 화면으로 돌아갑니다.</p>' +
    '</div>';

    html += versionNoteHtml();
    return html;
  }

  /* =========================================================================
   * 13. 관리자 화면
   * ========================================================================= */
  function userStatusPill(u) {
    if (u.status === 'pending') return '<span class="pill pill-pending">승인 대기</span>';
    if (u.status === 'rejected') return '<span class="pill pill-rejected">거절됨</span>';
    return '<span class="pill pill-approved">승인됨</span>';
  }
  function fmtDateTime(ms) {
    if (!ms) return '-';
    var p = kstParts(ms);
    return p.m + '/' + p.d + ' ' + pad2(p.hh) + ':' + pad2(p.mm);
  }

  function adminScreenHtml() {
    if (!state.user || state.user.role !== 'admin') {
      return '<div class="card"><div class="empty-state">관리자만 볼 수 있는 화면입니다.</div></div>';
    }
    var users = state.users || [];
    var byName = {};
    users.forEach(function (u) { byName[u.name] = u; });
    var pending = users.filter(function (u) { return u.status === 'pending'; });
    var members = (SEED.members || []).slice();
    var html = '';

    /* --- 1) 승인 대기 --- */
    html += '<div class="card" id="admin-pending">' +
      '<div class="card-head"><div><h3 class="card-title">승인 대기</h3><p class="card-sub">전용 링크로 등록 요청한 사람을 승인하면 로그인할 수 있습니다.</p></div>' +
      '<span class="count-badge' + (pending.length ? '' : ' calm') + '">' + pending.length + '</span></div>';
    if (!pending.length) {
      html += '<p class="muted small" style="margin:0">승인을 기다리는 등록 요청이 없습니다.</p>';
    } else {
      html += pending.map(function (u) {
        return '<div class="list-row" data-user="' + esc(u.name) + '">' +
          '<div class="lr-main"><div class="lr-name">' + esc(u.name) + ' <span class="pill pill-pending">대기</span></div>' +
          '<div class="lr-sub">요청 시각 ' + esc(fmtDateTime(u.createdAt)) + '</div></div>' +
          '<div class="lr-actions">' +
            '<button type="button" class="btn btn-sm btn-primary" data-action="admin-approve" data-name="' + esc(u.name) + '">승인</button>' +
            '<button type="button" class="btn btn-sm btn-danger" data-action="admin-reject" data-name="' + esc(u.name) + '">거절</button>' +
          '</div></div>';
      }).join('');
    }
    html += '</div>';

    /* --- 1-2) Help 요청 기능 ON/OFF (v2.0.0) --- */
    var helpOn = helpRequestEnabled();
    html += '<div class="card" id="admin-help-setting">' +
      '<div class="card-head"><div><h3 class="card-title">Help 기능</h3><p class="card-sub">끄면 내 임명·다가오는 일정의 Help 버튼이 숨겨집니다.</p></div></div>' +
      '<label class="setting-row" for="help-request-toggle">' +
        '<div class="setting-main"><div class="setting-title">Help 버튼 표시</div>' +
          '<div class="setting-sub">' + (helpOn ? '지금 <b>켜짐</b> — 임명 옆에 Help 버튼이 보이고, 요청하면 같은 날 임명이 없는 형제들에게 알림이 갑니다.' : '지금 <b>꺼짐</b> — 버튼과 요청 메뉴가 모두 숨겨지고 알림도 발송되지 않습니다.') + '</div></div>' +
        '<span class="switch"><input type="checkbox" id="help-request-toggle" data-change="help-request-enabled"' + (helpOn ? ' checked' : '') + ' aria-label="Help 기능 켜기/끄기"><span class="switch-track" aria-hidden="true"></span></span>' +
      '</label>' +
    '</div>';

    /* --- 2) 형제 사전 등록 --- */
    var missing = members.filter(function (n) { return !byName[n]; });
    html += '<div class="card" id="admin-preregister">' +
      '<div class="card-head"><div><h3 class="card-title">형제 사전 등록 · 승인</h3><p class="card-sub">임명표에 있는 이름을 한 번에 등록해 둘 수 있습니다. 임시 비밀번호로 바로 로그인할 수 있고, 로그인하면 비밀번호를 바꾸도록 안내됩니다.</p></div></div>' +
      '<div class="inline-field"><label for="seed-pw">임시 비밀번호</label>' +
        '<input class="input" id="seed-pw" type="text" inputmode="numeric" autocomplete="off" value="1914" aria-label="사전 승인 시 사용할 임시 비밀번호"></div>' +
      '<button type="button" class="btn btn-primary btn-block" data-action="admin-preregister-all" id="btn-preregister-all"' + (missing.length ? '' : ' disabled') + '>' +
        (missing.length ? '미등록 형제 ' + missing.length + '명 모두 사전 승인' : '임명표의 모든 형제가 이미 등록되어 있습니다') + '</button>' +
      '<div style="margin-top:8px">' + members.map(function (n) {
        var u = byName[n];
        return '<div class="list-row"><div class="lr-main"><div class="lr-name">' + esc(n) + (u ? ' ' + userStatusPill(u) : ' <span class="pill pill-muted">미등록</span>') + (u && u.mustChangePassword ? ' <span class="pill pill-muted">임시 비번</span>' : '') + '</div></div>' +
          (u ? '' : '<div class="lr-actions"><button type="button" class="btn btn-sm btn-ok" data-action="admin-preregister" data-name="' + esc(n) + '">사전 승인</button></div>') + '</div>';
      }).join('') + '</div></div>';

    /* --- 3) 등록된 사용자 --- */
    var registered = users.filter(function (u) { return u.status !== 'pending'; });
    var approvedAdmins = registered.filter(function (u) { return u.role === 'admin' && u.status === 'approved'; }).length;
    html += '<div class="card" id="admin-users">' +
      '<div class="card-head"><div><h3 class="card-title">등록된 사용자</h3><p class="card-sub">비밀번호 초기화·관리자 지정/해제·승인 취소·삭제를 할 수 있습니다.</p></div><span class="count-badge calm">' + registered.length + '</span></div>';
    if (!registered.length) html += '<p class="muted small" style="margin:0">등록된 사용자가 없습니다.</p>';
    html += registered.map(function (u) {
      var isSelf = u.name === state.user.name;
      var tokens = Array.isArray(u.fcmTokens) ? u.fcmTokens.length : (u.fcmCount || 0);
      var sub = '가입 ' + fmtDateTime(u.createdAt) + (u.approvedAt ? ' · 승인 ' + fmtDateTime(u.approvedAt) : '') +
        ' · ' + (MODE === 'firebase' ? ('알림 기기 ' + tokens + '대') : (u.localPush ? '알림 켜짐' : '알림 꺼짐'));
      var actions = '';
      if (isSelf) {
        actions = '<span class="pill pill-admin">관리자 · 나</span>';
      } else {
        actions += '<button type="button" class="btn btn-sm btn-secondary" data-action="admin-reset-pw" data-name="' + esc(u.name) + '">비번 초기화</button>';
        // v1.5.0: 관리자 지정·해제 — 승인된 사용자만. 본인 행에는 해제 버튼을 두지 않고,
        //          승인된 관리자가 1명뿐이면 해제 버튼을 비활성화해 최소 1명 관리자를 유지한다.
        if (u.status === 'approved') {
          if (u.role === 'admin') {
            actions += '<button type="button" class="btn btn-sm btn-secondary" data-action="admin-revoke-role" data-name="' + esc(u.name) + '"' + ((approvedAdmins <= 1) ? ' disabled aria-disabled="true" title="관리자는 최소 1명 이상 있어야 합니다"' : '') + '>관리자 해제</button>';
          } else {
            actions += '<button type="button" class="btn btn-sm btn-ok" data-action="admin-grant-role" data-name="' + esc(u.name) + '">관리자 지정</button>';
          }
        }
        if (u.status === 'approved') actions += '<button type="button" class="btn btn-sm btn-secondary" data-action="admin-revoke" data-name="' + esc(u.name) + '">승인 취소</button>';
        if (u.status === 'rejected') actions += '<button type="button" class="btn btn-sm btn-ok" data-action="admin-approve" data-name="' + esc(u.name) + '">다시 승인</button>';
        actions += '<button type="button" class="btn btn-sm btn-danger" data-action="admin-delete-user" data-name="' + esc(u.name) + '">삭제</button>';
      }
      return '<div class="list-row' + (isSelf ? '' : ' has-actions') + '" data-user="' + esc(u.name) + '">' +
        '<div class="lr-main"><div class="lr-name">' + esc(u.name) +
          (u.role === 'admin' ? ' <span class="pill pill-admin">관리자</span>' : '') +
          (u.status === 'rejected' ? ' <span class="pill pill-rejected">거절됨</span>' : '') +
          (u.mustChangePassword ? ' <span class="pill pill-muted">임시 비번</span>' : '') +
        '</div><div class="lr-sub">' + esc(sub) + '</div></div>' +
        '<div class="lr-actions">' + actions + '</div></div>';
    }).join('') + '</div>';

    /* --- 4) 임명표 관리 --- */
    var months = monthsOf(state.assignments);
    html += '<div class="card" id="admin-assignments">' +
      '<div class="card-head"><div><h3 class="card-title">임명표 관리</h3><p class="card-sub">총 ' + state.assignments.length + '개 일정 · 월을 누르면 명단이 펼쳐집니다.</p></div>' +
      '<button type="button" class="btn btn-sm btn-primary" data-action="admin-add-assignment" id="btn-add-assignment">+ 임명 추가</button></div>';
    html += excelBulkHtml();
    if (!state.assignments.length) html += '<p class="muted small" style="margin:0">등록된 임명표가 없습니다. [+ 임명 추가]로 새 달 임명을 넣어 보세요.</p>';
    months.forEach(function (mk) {
      var list = state.assignments.filter(function (a) { return monthKey(a.date) === mk; });
      // v1.5.4: 월별 명단 접기·펼치기 — 기본은 접힘(open: false), 헤더를 누르면 그 달만 펼쳐진다.
      var open = !!state.adminOpenMonths[mk];
      html += '<section class="admin-month' + (open ? ' is-open' : '') + '" data-month-key="' + esc(mk) + '">' +
        '<button type="button" class="admin-month-head" data-action="admin-toggle-month" data-month="' + esc(mk) + '" aria-expanded="' + (open ? 'true' : 'false') + '" aria-controls="admin-month-' + esc(mk) + '">' +
          '<span class="am-title">' + esc(monthLabelFull(mk)) + '</span>' +
          '<span class="count-badge calm">' + list.length + '</span>' +
          '<svg class="am-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>' +
        '</button>';
      if (open) {
        // v1.6.2: 펼친 달 안쪽 상단에 한 달치 통째 삭제 버튼
        html += '<div class="admin-month-body" id="admin-month-' + esc(mk) + '">' +
          '<div class="admin-month-tools">' +
            '<button type="button" class="btn btn-sm btn-danger" data-action="admin-delete-month" data-month="' + esc(mk) + '">이 달 전체 삭제 (' + list.length + '건)</button>' +
          '</div>' +
          list.map(function (a) {
          var summary = DUTY_KEYS.filter(function (k) { return a[k]; }).map(function (k) { return DUTY_META[k].shortLabel + ' ' + a[k]; }).join(' · ');
          return '<details class="admin-assign" data-assign="' + esc(a.id) + '"><summary>' +
            '<span class="aa-date">' + esc(dateShort(a.date)) + ' ' + esc(a.startTime) + '</span>' +
            (a.isSpecialDay ? '<span class="pill pill-special">' + esc(a.note || '특별') + '</span>' : '') +
            '<span class="aa-sum">' + esc(summary || '배정 없음') + '</span></summary>' +
            '<div class="aa-body"><div class="aa-grid">' +
              '<div><div class="k">요일</div><div class="v">' + esc(DOW_KO[a.dayType] || a.dayType || '-') + '</div></div>' +
              '<div><div class="k">시작 / 도착</div><div class="v">' + esc(a.startTime) + ' / ' + esc(a.arrivalTime) + '</div></div>' +
              '<div><div class="k">오디오</div><div class="v">' + esc(a.audio || '—') + '</div></div>' +
              '<div><div class="k">비디오</div><div class="v">' + esc(a.video || '—') + '</div></div>' +
              '<div><div class="k">MIC1</div><div class="v">' + esc(a.mic1 || '—') + '</div></div>' +
              '<div><div class="k">MIC2</div><div class="v">' + esc(a.mic2 || '—') + '</div></div>' +
              (a.note ? '<div style="grid-column:1/-1"><div class="k">메모</div><div class="v">' + esc(a.note) + '</div></div>' : '') +
            '</div>' +
            '<div class="btn-row">' +
              '<button type="button" class="btn btn-sm btn-secondary" data-action="admin-edit-assignment" data-id="' + esc(a.id) + '">수정</button>' +
              '<button type="button" class="btn btn-sm btn-danger" data-action="admin-delete-assignment" data-id="' + esc(a.id) + '">삭제</button>' +
            '</div></div></details>';
        }).join('') + '</div>';
      }
      html += '</section>';
    });
    html += '</div>';

    /* --- 5) 전용 링크 --- */
    var link = shareLink();
    html += '<div class="card" id="admin-link">' +
      '<div class="card-head"><div><h3 class="card-title">전용 링크</h3><p class="card-sub">이 링크를 받은 사람만 앱에 들어와 등록을 요청할 수 있습니다.</p></div></div>' +
      '<div class="code-box"><code id="share-link-text">' + esc(link) + '</code>' +
        '<button type="button" class="btn btn-sm btn-primary" data-action="copy-link" id="btn-copy-link">복사</button></div>' +
      (MODE === 'local' ? '<p class="note-line" style="margin:6px 0 0">지금은 로컬 테스트 주소입니다. Firebase에 배포하면 <b>https://프로젝트.web.app</b> 주소가 생기고, 그 주소를 공유하면 됩니다.</p>' : '') +
      '<p class="note-line" style="margin:6px 0 0">사용 방법: 링크 공유 → 들어온 사람이 [신규 등록 요청]으로 이름·비밀번호 등록 → 위 <b>승인 대기</b>에서 [승인] → 그때부터 로그인해 홈 화면에 추가하고 알림을 켤 수 있습니다.</p>' +
    '</div>';

    /* --- 6) 알림 발송 로그 (v1.6.2: 지민 님 본인에게만 표시) --- */
    if (isSuperAdmin()) {
    html += '<div class="card" id="admin-logs">' +
      '<div class="card-head"><div><h3 class="card-title">알림 발송 로그</h3><p class="card-sub">' + (MODE === 'firebase' ? 'GitHub Actions 발송기가 10분마다 기록합니다.' : '로컬 테스트 모드에서는 [테스트 알림 보내기] 기록만 남습니다.') + '</p></div>' +
      '<button type="button" class="btn btn-sm btn-secondary" data-action="admin-refresh-logs">새로고침</button></div>';
    if (!state.sentLogs || !state.sentLogs.length) {
      html += '<p class="muted small" style="margin:0">' + (MODE === 'firebase' ? '아직 발송 기록이 없습니다. 첫 알림 시각이 지나면 여기에 기록됩니다.' : '아직 기록이 없습니다. [알림] 탭에서 테스트 알림을 보내 보세요.') + '</p>';
    } else {
      html += '<div class="table-wrap"><table class="log-table"><thead><tr><th>시각</th><th>대상</th><th>내용</th><th>결과</th></tr></thead><tbody>' +
        state.sentLogs.slice(0, 25).map(function (log) {
          var kindText = log.kind === 'test' ? '테스트' : ((log.date || '') + ' ' + (log.name || ''));
          var what = log.kind === 'test' ? (log.title || '테스트 알림') : ((log.duties || '') + ' · ' + (log.types || ''));
          if (log.kind === 'help') {
            kindText = 'Help · ' + (log.date || '') + ' ' + (log.requesterName || log.name || '');
            what = (log.title || 'Help') + ' · ' + (log.body || '');
          }
          var skipped = log.status === 'skipped';
          var resText = skipped ? '건너뜀' : (log.ok ? '성공' : '실패');
          var resCls = skipped ? '' : (log.ok ? 'ok' : 'fail');
          return '<tr><td class="nowrap">' + esc(fmtDateTime(log.sentAtMs)) + '</td><td>' + esc(kindText) + '</td><td>' + esc(what) + (skipped && log.reason ? ' <span class="muted">(' + esc(log.reason) + ')</span>' : '') + '</td>' +
            '<td class="' + resCls + '">' + resText + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }
    html += '</div>';
    }

    /* --- 7) 내 계정 (계정 정보 · 비밀번호 변경 · 로그아웃) --- */
    html += '<div class="card" id="admin-account">' +
      '<div class="card-head"><div><h3 class="card-title">내 계정</h3><p class="card-sub">지금 로그인한 관리자 계정입니다.</p></div></div>' +
      '<div class="profile-head">' +
        '<div class="profile-avatar" aria-hidden="true">' + esc(String(state.user.name || '?').slice(0, 1)) + '</div>' +
        '<div class="profile-main"><div class="profile-name">' + esc(state.user.name) + '</div>' +
          '<div class="profile-badges"><span class="pill pill-admin">관리자</span> ' + userStatusPill(state.user) + ' ' + modeBadgeHtml() + '</div></div>' +
      '</div>' +
      '<div class="acct-divider"></div>' +
      themeSegmentHtml() +
      '<div class="acct-divider"></div>' +
      '<div class="card-title" style="font-size:0.95rem;margin:0 0 4px">비밀번호 변경</div>' +
      '<p class="card-sub" style="margin:0 0 10px">처음 배포했다면 기본 비밀번호 1914를 꼭 바꿔 주세요.</p>' +
      passwordFormHtml('ap', 'admin-change-password-form', 'btn-primary', '비밀번호 변경') +
      '<div class="acct-divider"></div>' +
      '<button type="button" class="btn btn-secondary btn-block" data-action="logout" id="admin-logout-btn">로그아웃</button>' +
    '</div>';

    html += versionNoteHtml();
    return html;
  }

  function shareLink() {
    try {
      if (location.protocol === 'http:' || location.protocol === 'https:') return location.origin + location.pathname;
    } catch (e) {}
    return String(location.href || '').split('?')[0];
  }

  /* =========================================================================
   * 14. 렌더링
   * ========================================================================= */
  function currentScreenHtml() {
    if (state.tab === 'table') return tableScreenHtml();
    if (state.tab === 'notify') return notifyScreenHtml();
    if (state.tab === 'account') return accountScreenHtml();
    if (state.tab === 'admin') return adminScreenHtml();
    return myScreenHtml();
  }

  // 탭 · 세그먼트 표시등을 이전 위치에서 새 위치로 미끄러뜨립니다 (offsetWidth 를 한 번 읽어 transition 을 살림)
  function playIndicatorSlide(el, fromIdx, toIdx) {
    if (!el || fromIdx === toIdx) return;
    void el.offsetWidth;
    var run = function () {
      el.style.transition = '';
      el.classList.add('is-sliding');
      el.style.transform = 'translateX(' + (toIdx * 100) + '%)';
    };
    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(run);
    else run();
  }

  function render(opts) {
    opts = opts || {};
    var root = document.getElementById('app');
    if (!root) return;
    var scrollY = (typeof window.scrollY === 'number') ? window.scrollY : 0;
    if (!state.user) {
      root.setAttribute('data-mode', MODE);
      root.innerHTML = authHtml();
      if (typeof state._authSlideFrom === 'number') {
        var authFrom = state._authSlideFrom;
        state._authSlideFrom = null;
        playIndicatorSlide(document.getElementById('auth-tab-indicator'), authFrom, state.authView === 'register' ? 1 : 0);
      }
      if (opts.keepScroll) safeScrollTo(scrollY);
      return;
    }
    if (state.tab === 'admin' && state.user.role !== 'admin') state.tab = 'my';
    if (state.tab === 'account' && state.user.role === 'admin') state.tab = 'admin';
    root.setAttribute('data-mode', MODE);
    root.innerHTML = topbarHtml() +
      '<main class="main" id="main">' + currentScreenHtml() + '</main>' +
      tabbarHtml();
    if (typeof state._tabSlideFrom === 'number') {
      var fromIdx = state._tabSlideFrom;
      state._tabSlideFrom = null;
      playIndicatorSlide(document.getElementById('tab-indicator'), fromIdx, tabIndexFor(state.tab));
    }
    if (typeof state._segSlideFrom === 'number') {
      var segFrom = state._segSlideFrom;
      state._segSlideFrom = null;
      playIndicatorSlide(document.getElementById('table-seg-indicator'), segFrom, state.tableKind === 'mic' ? 1 : 0);
    }
    if (opts.keepScroll) safeScrollTo(scrollY);
    if (state.accountAnchor) {
      state.accountAnchor = false;
      var acctEl = document.getElementById('admin-account');
      if (acctEl && typeof acctEl.scrollIntoView === 'function') {
        try { acctEl.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {}
      }
    }
    if (state.highlightEnablePush) state.highlightEnablePush = false;
  }

  function safeScrollTo(y) { try { if (typeof window.scrollTo === 'function') window.scrollTo(0, y); } catch (e) {} }

  function scrollToFocusDate() {
    if (!state.focusDate) return;
    if (state.tab === 'table' && state.user) {
      var fa = null;
      for (var i = 0; i < state.assignments.length; i++) {
        if (state.assignments[i].date === state.focusDate) { fa = state.assignments[i]; break; }
      }
      if (fa) {
        var fd = dutiesOf(fa, state.user.name);
        var fAv = fd.indexOf('audio') !== -1 || fd.indexOf('video') !== -1;
        var fMic = fd.indexOf('mic1') !== -1 || fd.indexOf('mic2') !== -1;
        if (fMic && !fAv && state.tableKind !== 'mic') { state.tableKind = 'mic'; writeTableKind('mic'); render(); }
        else if (fAv && !fMic && state.tableKind !== 'av') { state.tableKind = 'av'; writeTableKind('av'); render(); }
      }
    }
    var el = document.querySelector('[data-date="' + state.focusDate + '"]');
    if (el) {
      try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
      el.classList.add('is-focus');
    }
    state.focusDate = null;
  }

  function friendlyBootError(err) {
    var m = (err && err.message) || '';
    if (/permission|insufficient/i.test(m)) {
      return 'Firestore 보안 규칙(firestore.rules)이 아직 배포되지 않았거나 접근이 막혀 있습니다. 배포 워크플로가 성공했는지 확인해 주세요.';
    }
    if (/offline|unavailable|network|Failed to get document|timeout/i.test(m)) {
      return '서버에 연결할 수 없습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.';
    }
    return m || '인터넷 연결을 확인한 뒤 다시 시도해 주세요.';
  }

  function renderBootError(err) {
    var root = document.getElementById('app');
    if (!root) return;
    root.innerHTML = '<div class="boot-screen"><img src="icons/icon-192.png" alt="" width="72" height="72" class="boot-logo">' +
      '<p class="boot-title">불러오지 못했습니다</p>' +
      '<p class="boot-desc">' + esc(friendlyBootError(err)) + '</p>' +
      '<button type="button" class="btn btn-primary" data-action="retry-boot" style="margin-top:14px">다시 시도</button></div>';
  }

  /* =========================================================================
   * 15. 토스트 · 모달
   * ========================================================================= */
  function toast(message, kind) {
    var root = document.getElementById('toast-root');
    if (!root) return;
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = message;
    root.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 3600);
  }

  function openModal(html) {
    var root = document.getElementById('modal-root');
    root.innerHTML = '<div class="modal-backdrop" data-modal-backdrop="1"><div class="modal" role="dialog" aria-modal="true">' + html + '</div></div>';
    try { document.body.style.overflow = 'hidden'; } catch (e) {}
  }
  function confirmDialog(opts) {
    return new Promise(function (resolve) {
      pendingConfirm = resolve;
      openModal(
        '<div class="modal-head"><h3 class="modal-title">' + esc(opts.title || '확인') + '</h3>' +
        '<button type="button" class="modal-close" data-action="modal-cancel" aria-label="닫기">✕</button></div>' +
        '<p class="modal-msg">' + esc(opts.message || '') + '</p>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-secondary" data-action="modal-cancel">취소</button>' +
          '<button type="button" class="btn ' + (opts.danger ? 'btn-danger' : 'btn-primary') + '" data-action="modal-confirm" id="modal-confirm-btn">' + esc(opts.confirmLabel || '확인') + '</button>' +
        '</div>'
      );
    });
  }
  function resolveConfirm(value) {
    var r = pendingConfirm; pendingConfirm = null;
    closeModalSilent();
    if (r) r(value);
  }
  function closeModalSilent() {
    var root = document.getElementById('modal-root');
    if (root) root.innerHTML = '';
    try { document.body.style.overflow = ''; } catch (e) {}
  }

  /* =========================================================================
   * 15-2. Help 요청 모달 (v2.0.0)
   *   · 히어로(다음 임명): 역할별 평일 8개 / 주말 4개 사유
   *   · 다가오는 임명 카드: 수행 불가 사유 4개(외부 강연 · 병가 · 졸업식 · 기타 + 선택 직접 입력)
   *   · 요청 확정 → helpRequests 문서 생성 → (트리거 URL 있으면) 즉시 알림 트리거 호출
   * ========================================================================= */
  var helpModal = null;
  function findAssignmentById(id) {
    for (var i = 0; i < state.assignments.length; i++) {
      if (state.assignments[i].id === id || state.assignments[i].date === id) return state.assignments[i];
    }
    return null;
  }
  function helpReasonText(req) {
    var reason = String((req && req.reason) || '');
    var custom = String((req && req.customReason) || '').trim();
    if (reason === '기타' && custom) return '기타 (' + custom + ')';
    return reason;
  }
  function openHelpRequestModal(source, assignmentId, dutyKey) {
    if (!helpRequestEnabled()) return;
    var a = findAssignmentById(assignmentId);
    if (!a || !state.user) return;
    var mine = dutiesOf(a, state.user.name);
    if (!mine.length) return;
    var key = mine.indexOf(dutyKey) !== -1 ? dutyKey : mine[0];
    var isHero = source === 'hero';
    var dutyLabel = isHero
      ? ((DUTY_META[key] && DUTY_META[key].label) || String(key))
      : mine.map(function (k) { return (DUTY_META[k] && DUTY_META[k].label) || k; }).join('·');
    var upcomingExtra = isWeekendAssignment(a) ? HELP_UPCOMING_REASONS : ['병가', '기타'];
    var reasons = isHero
      ? helpReasonsFor(a)
      : helpReasonsFor(a).concat(upcomingExtra);
    helpModal = {
      source: isHero ? 'hero' : 'upcoming',
      assignmentId: a.id || a.date,
      date: a.date,
      dutyKey: key,
      dutyLabel: dutyLabel,
      reasons: reasons,
      reason: null,
      customReason: '',
      submitting: false,
      loading: true,
      existing: null
    };
    renderHelpModal();
    if (!store) { helpModal.loading = false; renderHelpModal(); return; }
    var myName = state.user.name;
    var snapshot = helpModal;
    store.listHelpRequests().then(function (list) {
      state.helpRequests = sortHelpRequests(list || []);
      if (!helpModal || helpModal !== snapshot) return;
      // v2.1.0: 수락된 요청(accepted)도 함께 찾아 수락됨 상태를 보여 줍니다.
      var exList = (list || []).filter(function (r) {
        return r && (r.status === 'open' || r.status === 'accepted') && r.requesterName === myName &&
          r.assignmentId === snapshot.assignmentId && r.dutyKey === snapshot.dutyKey;
      });
      exList.sort(function (a, b) {
        var ax = a.status === 'accepted' ? 1 : 0, bx = b.status === 'accepted' ? 1 : 0;
        if (ax !== bx) return bx - ax;
        return (b.createdAt || 0) - (a.createdAt || 0);
      });
      var ex = exList[0] || null;
      helpModal.existing = ex;
      helpModal.loading = false;
      renderHelpModal();
    }).catch(function (e) {
      console.warn('Help 요청 확인 실패', e);
      if (helpModal === snapshot) { helpModal.loading = false; renderHelpModal(); }
    });
  }
  function helpModalHtml() {
    var h = helpModal;
    if (!h) return '';
    var head = '<div class="modal-head"><h3 class="modal-title">Help</h3>' +
      '<button type="button" class="modal-close" data-action="help-close" aria-label="닫기">✕</button></div>';
    var meta = '<div class="help-modal-meta"><span class="help-meta-date">' + esc(dateLabel(h.date)) + '</span>' +
      '<span class="help-meta-duty">' + esc(h.dutyLabel) + '</span></div>';
    if (h.loading) return head + meta + '<div class="help-modal-loading">확인 중…</div>';
    if (h.existing) {
      // v2.1.0: 요청이 수락되면 「{acceptedBy} 님이 수락했습니다.」 + 닫기 버튼만 (취소 버튼 숨김)
      if (h.existing.status === 'accepted') {
        var accBy = String(h.existing.acceptedBy || '').trim();
        return head + meta +
          '<div class="help-already help-accepted"><b>' + (accBy ? esc(accBy) + ' 님이 수락했습니다.' : 'Help가 수락되었습니다.') + '</b>' +
            '<div class="help-already-sub">' + esc(dateLabel(h.date)) + ' · ' + esc(h.dutyLabel) + ' · ' + esc(helpReasonText(h.existing)) + '</div></div>' +
          '<div class="modal-actions">' +
            '<button type="button" class="btn btn-secondary" data-action="help-close">닫기</button>' +
          '</div>';
      }
      return head + meta +
        '<div class="help-already"><b>이미 Help를 보냈습니다.</b>' +
          '<div class="help-already-sub">' + esc(dateLabel(h.date)) + ' · ' + esc(h.dutyLabel) + ' · ' + esc(helpReasonText(h.existing)) + '</div>' +
          '<div class="help-already-sub">같은 날 임명이 없는 형제들에게 알림이 갑니다.</div></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-secondary" data-action="help-close">닫기</button>' +
          '<button type="button" class="btn btn-danger" data-action="help-cancel"' + (h.submitting ? ' disabled' : '') + '>' + (h.submitting ? '취소 중…' : '요청 취소') + '</button>' +
        '</div>';
    }
    var opts = h.reasons.map(function (r) {
      var on = h.reason === r;
      return '<button type="button" class="help-reason-btn' + (on ? ' active' : '') + '" data-action="help-reason" data-reason="' + esc(r) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(r) + '</button>';
    }).join('');
    var custom = h.reason === '기타'
      ? '<input class="input help-custom-input" id="help-custom-reason" type="text" maxlength="40" placeholder="사유를 직접 입력해 주세요 (선택)" value="' + esc(h.customReason) + '" aria-label="기타 사유 직접 입력">'
      : '';
    var isHero = h.source === 'hero';
    return head + meta +
      '<p class="help-modal-sub">' + (isHero
        ? esc(state.user.name) + ' 님이 이 임명을 대신해 줄 Help를 요청합니다. 사유를 고르면 <b>같은 날 임명이 없는 형제들</b>에게 알림이 갑니다.'
        : '이날 임명을 수행하기 어려우신가요? 사유를 고르면 <b>같은 날 임명이 없는 형제들</b>에게 알림이 갑니다.') + '</p>' +
      '<div class="help-reason-label">사유 선택</div>' +
      '<div class="help-reason-grid">' + opts + '</div>' + custom +
      '<div class="modal-actions">' +
        '<button type="button" class="btn btn-secondary" data-action="help-close">취소</button>' +
        '<button type="button" class="btn btn-primary" data-action="help-confirm" id="btn-help-confirm"' + ((!h.reason || h.submitting) ? ' disabled' : '') + '>' + (h.submitting ? '보내는 중…' : '요청 확정') + '</button>' +
      '</div>';
  }
  function renderHelpModal() {
    if (helpRespond) { openModal(helpRespondHtml()); return; } // v2.1.0: 알림 클릭으로 열린 응답 모달
    if (!helpModal) return;
    openModal(helpModalHtml());
  }
  function closeHelpModal() {
    helpModal = null;
    helpRespond = null;
    closeModalSilent();
  }
  // v2.1.0: Help 기능이 꺼지면 열려 있는 Help 모달·배너를 모두 숨깁니다.
  function hideAllHelpUi() {
    closeHelpLiveBanner();
    state.pendingHelpId = null;
    if (helpModal || helpRespond) closeHelpModal();
  }

  /* =========================================================================
   * 15-3. Help 응답 모달 (v2.1.0) — 푸시 알림 클릭(?helpId=...)으로 열림
   *   · 수락: Firestore runTransaction / LocalStore 로 open 인지 확인 뒤 원자적으로
   *           { status:'accepted', acceptedBy, acceptedAt } 으로 바꿉니다.
   *   · 거부: 서버 데이터는 그대로 두고 localStorage 에만 조용히 기록합니다.
   *   · 이미 accepted 된 요청이면 「이미 {acceptedBy} 님이 지원했습니다.」 + 닫기 버튼만 보여줍니다.
   * ========================================================================= */
  var helpRespond = null;
  var helpBannerEl = null;
  var helpBannerTimer = null;
  var helpBannerShown = {};

  function findHelpRequestById(id, list) {
    var arr = list || state.helpRequests || [];
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] && arr[i].id === id) return arr[i];
    }
    return null;
  }
  function upsertHelpRequestInState(req) {
    if (!req || !req.id) return;
    var list = (state.helpRequests || []).slice();
    var found = false;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === req.id) { list[i] = Object.assign({}, list[i], req); found = true; break; }
    }
    if (!found) list.unshift(req);
    state.helpRequests = list;
  }
  // v2.1.0: Help 요청 문구 — send_notifications.py 의 build_help_message 와 같은 규칙
  function helpRequestPhrase(req) {
    var requester = String((req && req.requesterName) || '').trim();
    var raw = String((req && req.reason) || '').trim();
    var reason = helpReasonText(req);
    if (HELP_UNAVAILABLE_REASONS.indexOf(raw) !== -1) {
      return requester + ' · ' + reason + ' / 당일 교대가 필요합니다.';
    }
    return requester + ' · ' + reason + '할 동안 대신해줄 형제가 필요합니다.';
  }
  function readHelpDeclined() {
    var out = {};
    try {
      var raw = localStorage.getItem(HELP_DECLINED_KEY);
      if (!raw) return out;
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        out = parsed;
      } else if (Array.isArray(parsed)) {
        parsed.forEach(function (id) { if (id) out[String(id)] = Date.now(); });
      }
    } catch (e) {}
    return out;
  }
  function isHelpDeclined(id) {
    if (!id) return false;
    return Object.prototype.hasOwnProperty.call(readHelpDeclined(), String(id));
  }
  function markHelpDeclined(id) {
    if (!id) return;
    try {
      var map = readHelpDeclined();
      map[String(id)] = Date.now();
      // 오래된 기록은 100개까지만 유지
      var keys = Object.keys(map).sort(function (a, b) { return (map[b] || 0) - (map[a] || 0); }).slice(0, 100);
      var trimmed = {};
      keys.forEach(function (k) { trimmed[k] = map[k]; });
      localStorage.setItem(HELP_DECLINED_KEY, JSON.stringify(trimmed));
    } catch (e) {}
  }
  // 알림 클릭으로 전달된 helpId — 로그인 세션이 준비되면 한 번만 꺼내 씁니다.
  function consumePendingHelpId() {
    if (!state.pendingHelpId) return;
    var id = state.pendingHelpId;
    state.pendingHelpId = null;
    if (!state.user || !helpRequestEnabled()) return;
    openHelpRespondModal(id);
  }
  function openHelpRespondModal(helpId, opts) {
    opts = opts || {};
    helpId = String(helpId || '').trim();
    if (!helpId || !state.user || !helpRequestEnabled()) return;
    var cached = findHelpRequestById(helpId);
    // 이미 거부한 요청은 다시 띄우지 않습니다 (수락됐거나 마감된 요청은 안내를 보여 줍니다).
    if (!opts.force && cached && cached.status === 'open' && isHelpDeclined(helpId)) return;
    helpModal = null;
    helpRespond = {
      id: helpId,
      request: cached || null,
      loading: !cached,
      submitting: false,
      force: !!opts.force,
      notice: ''
    };
    renderHelpModal();
    if (!store) { helpRespond.loading = false; renderHelpModal(); return; }
    var snap = helpRespond;
    store.getHelpRequest(helpId).then(function (req) {
      if (helpRespond !== snap) return;
      helpRespond.loading = false;
      helpRespond.request = req || null;
      if (req) upsertHelpRequestInState(req);
      if (req && req.status === 'open' && isHelpDeclined(helpId) && !snap.force) {
        helpRespond = null;
        closeModalSilent();
        return;
      }
      renderHelpModal();
    }).catch(function (e) {
      console.warn('Help 요청 확인 실패', e);
      if (helpRespond === snap) { helpRespond.loading = false; renderHelpModal(); }
    });
  }
  function helpRespondHtml() {
    var h = helpRespond;
    if (!h) return '';
    var head = '<div class="modal-head"><h3 class="modal-title">Help</h3>' +
      '<button type="button" class="modal-close" data-action="help-close" aria-label="닫기">✕</button></div>';
    var closeOnly = '<div class="modal-actions"><button type="button" class="btn btn-secondary" data-action="help-close">닫기</button></div>';
    if (h.loading) return head + '<div class="help-modal-loading">확인 중…</div>';
    var req = h.request;
    if (!req) {
      return head +
        '<div class="help-already"><b>' + esc(h.notice || 'Help 요청을 찾을 수 없습니다.') + '</b>' +
          '<div class="help-already-sub">이미 취소되었거나 삭제된 요청입니다.</div></div>' + closeOnly;
    }
    var duty = String(req.dutyLabel || (DUTY_META[req.dutyKey] && DUTY_META[req.dutyKey].label) || req.dutyKey || '').trim();
    var meta = '<div class="help-modal-meta"><span class="help-meta-date">' + esc(dateShort(req.date)) + '</span>' +
      '<span class="help-meta-duty">' + esc(duty) + '</span></div>';
    if (h.notice) {
      return head + meta + '<div class="help-already"><b>' + esc(h.notice) + '</b></div>' + closeOnly;
    }
    var phrase = '<div class="help-respond-phrase">' + esc(helpRequestPhrase(req)) + '</div>';
    var me = state.user && state.user.name;
    // 이미 다른 형제가 수락한 경우: 「이미 {acceptedBy} 님이 지원했습니다.」 + 닫기만
    if (req.status === 'accepted') {
      var who = String(req.acceptedBy || '').trim();
      return head + meta + phrase +
        '<div class="help-already help-accepted"><b>' + (who ? '이미 ' + esc(who) + ' 님이 지원했습니다.' : '이미 지원했습니다.') + '</b></div>' +
        closeOnly;
    }
    if (req.status !== 'open') {
      return head + meta + '<div class="help-already"><b>이미 마감된 Help 요청입니다.</b></div>' + closeOnly;
    }
    if (me && req.requesterName === me) {
      return head + meta + phrase +
        '<div class="help-already"><b>내가 보낸 Help 요청입니다.</b>' +
          '<div class="help-already-sub">아직 지원한 형제가 없습니다. 같은 날 임명이 없는 형제들에게 알림이 갑니다.</div></div>' + closeOnly;
    }
    var busy = h.submitting;
    var requester = String(req.requesterName || '').trim();
    return head + meta + phrase +
      '<p class="help-modal-sub">이 Help를 <b>수락</b>하면 ' + esc(requester) + ' 님의 화면에 <b>수락됨</b>으로 표시되고, 나머지 형제들에게 지원 소식이 알려집니다.</p>' +
      '<div class="modal-actions">' +
        '<button type="button" class="btn btn-secondary" data-action="help-decline"' + (busy ? ' disabled' : '') + '>거부</button>' +
        '<button type="button" class="btn btn-primary" data-action="help-accept" id="btn-help-accept"' + (busy ? ' disabled' : '') + '>' + (busy ? '수락 중…' : '수락') + '</button>' +
      '</div>';
  }
  function declineHelpRespond() {
    if (!helpRespond || helpRespond.submitting) return;
    markHelpDeclined(helpRespond.id); // 서버 데이터는 건드리지 않음 — 다른 형제는 계속 수락 가능
    helpRespond = null;
    closeModalSilent();
  }
  function acceptHelpRespond() {
    if (!helpRespond || helpRespond.submitting) return;
    if (!helpRequestEnabled()) { closeHelpModal(); return; }
    if (!store) { toast('서버에 연결 중입니다. 잠시 후 다시 눌러 주세요.', 'err'); return; }
    var r = helpRespond;
    if (r.request && r.request.status === 'accepted') { renderHelpModal(); return; }
    r.submitting = true;
    r.notice = '';
    renderHelpModal();
    store.acceptHelpRequest(r.id, state.user.name).then(function (res) {
      res = res || {};
      if (res.request) upsertHelpRequestInState(res.request);
      if (res.ok) {
        if (helpRespond === r) { helpRespond = null; closeModalSilent(); }
        toast('Help를 수락했습니다.', 'ok');
        if (state.user) render({ keepScroll: true });
        return;
      }
      if (res.reason === 'accepted') {
        if (helpRespond === r) {
          var rr = res.request || {};
          var cur = r.request || {};
          r.request = Object.assign({}, cur, rr, {
            status: 'accepted',
            acceptedBy: rr.acceptedBy || res.acceptedBy || cur.acceptedBy || '',
            acceptedAt: rr.acceptedAt || res.acceptedAt || cur.acceptedAt || 0
          });
          r.submitting = false;
          renderHelpModal();
        }
        if (state.user) render({ keepScroll: true });
        return;
      }
      if (helpRespond === r) {
        r.submitting = false;
        r.notice = (res.reason === 'missing') ? 'Help 요청을 찾을 수 없습니다.' : '이미 마감된 Help 요청입니다.';
        if (res.request) r.request = Object.assign({}, r.request || {}, res.request);
        renderHelpModal();
      }
    }).catch(function (e) {
      console.warn('Help 수락 실패', e);
      if (helpRespond === r) { r.submitting = false; renderHelpModal(); }
      toast('수락하지 못했습니다. 잠시 후 다시 시도해 주세요.', 'err');
    });
  }

  /* =========================================================================
   * 15-4. 실시간 지원 소식 플로팅 알림 (v2.1.0)
   *   · 요청자·수락자 본인을 제외한 나머지 형제에게
   *     「{acceptedBy} 님이 {M/D (요일)} {역할} Help에 지원했습니다.」를 약 5초간 보여 줍니다 (탭하면 닫힘).
   * ========================================================================= */
  function closeHelpLiveBanner() {
    if (helpBannerTimer) { clearTimeout(helpBannerTimer); helpBannerTimer = null; }
    if (helpBannerEl && helpBannerEl.parentNode) helpBannerEl.parentNode.removeChild(helpBannerEl);
    helpBannerEl = null;
  }
  function showHelpLiveBanner(req) {
    if (!req || !state.user || !helpRequestEnabled()) return;
    var acceptor = String(req.acceptedBy || '').trim();
    if (!acceptor) return;
    if (acceptor === state.user.name) return;      // 수락자 본인 제외
    if (req.requesterName === state.user.name) return; // 요청자 본인 제외
    if (helpBannerShown[req.id]) return;
    helpBannerShown[req.id] = Date.now();
    var duty = String(req.dutyLabel || (DUTY_META[req.dutyKey] && DUTY_META[req.dutyKey].label) || '').trim();
    var text = acceptor + ' 님이 ' + dateShort(req.date) + (duty ? ' ' + duty : '') + ' Help에 지원했습니다.';
    closeHelpLiveBanner();
    var el = document.createElement('button');
    el.type = 'button';
    el.className = 'help-live-banner';
    el.id = 'help-live-banner';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.title = '탭하면 닫힙니다';
    el.innerHTML = '<span class="help-live-dot" aria-hidden="true"></span><span class="help-live-text">' + esc(text) + '</span>';
    el.addEventListener('click', closeHelpLiveBanner);
    document.body.appendChild(el);
    helpBannerEl = el;
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(function () { if (helpBannerEl === el) el.classList.add('show'); });
    } else {
      el.classList.add('show');
    }
    helpBannerTimer = setTimeout(function () { closeHelpLiveBanner(); }, HELP_BANNER_MS);
  }
  function notifyHelpTrigger(requestId) {
    try {
      var url = helpTriggerUrl();
      if (!url) return;
      if (typeof fetch !== 'function') return;
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: String(requestId || '') })
      }).catch(function () {});
    } catch (e) {}
  }
  function submitHelpRequest() {
    if (!helpModal || !helpModal.reason || helpModal.submitting) return;
    if (!helpRequestEnabled()) { closeHelpModal(); return; }
    if (!store) { toast('서버에 연결 중입니다. 잠시 후 다시 눌러 주세요.', 'err'); return; }
    var h = helpModal;
    var ci = document.getElementById('help-custom-reason');
    if (ci) h.customReason = ci.value;
    var custom = h.reason === '기타' ? String(h.customReason || '').replace(/\s+/g, ' ').trim().slice(0, 40) : '';
    var a = findAssignmentById(h.assignmentId);
    var doc = {
      date: h.date,
      assignmentId: h.assignmentId,
      dutyKey: h.dutyKey,
      dutyLabel: h.dutyLabel,
      requesterName: state.user.name,
      source: h.source === 'hero' ? 'hero' : 'upcoming',
      reason: h.reason,
      customReason: custom,
      dayKind: isWeekendAssignment(a) ? 'weekend' : 'weekday',
      status: 'open',
      createdAt: Date.now(),
      notifiedAt: null
    };
    h.submitting = true;
    renderHelpModal();
    var snapshot = h;
    store.createHelpRequest(doc).then(function (saved) {
      if (helpModal === snapshot) { helpModal = null; closeModalSilent(); }
      upsertHelpRequestInState(saved || doc);
      toast('Help를 보냈습니다. 같은 날 임명이 없는 형제들에게 알림이 갑니다.', 'ok');
      notifyHelpTrigger((saved && saved.id) || '');
      render({ keepScroll: true });
    }).catch(function (e) {
      console.warn('Help 요청 저장 실패', e);
      if (helpModal === snapshot) { helpModal.submitting = false; renderHelpModal(); }
      toast('Help를 보내지 못했습니다. 잠시 후 다시 시도해 주세요.', 'err');
    });
  }
  function setHelpRequestEnabled(enabled) {
    if (!state.user || state.user.role !== 'admin' || !store) return;
    var next = !!enabled;
    if (helpRequestEnabled() === next) { render({ keepScroll: true }); return; }
    store.updateConfig({ helpRequestEnabled: next }).then(function (res) {
      state.config = Object.assign({}, state.config || {}, (res && typeof res === 'object') ? res : { helpRequestEnabled: next }, { helpRequestEnabled: next });
      if (!next) hideAllHelpUi();
      saveCacheSoon();
      render({ keepScroll: true });
      toast(next ? 'Help 기능을 켰습니다.' : 'Help 기능을 껐습니다.', next ? 'ok' : undefined);
    }).catch(function (e) {
      console.warn('Help 요청 설정 저장 실패', e);
      render({ keepScroll: true });
      toast('설정을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.', 'err');
    });
  }

  /* =========================================================================
   * 16. 푸시 알림 (FCM) · 알림 표시
   * ========================================================================= */
  var currentDeviceToken = null;

  function detectPlatform() {
    var ua = navigator.userAgent || '';
    if (/iphone|ipad|ipod/i.test(ua)) return 'ios';
    if (/android/i.test(ua)) return 'android';
    return 'web';
  }

  var scriptLoads = {}; // v1.5.5: 같은 스크립트를 두 번 불러오지 않도록 진행 중인 로드를 공유합니다.
  function loadScript(src) {
    if (scriptLoads[src]) return scriptLoads[src];
    var p = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src; s.async = false;
      s.onload = function () { resolve(); };
      s.onerror = function () { delete scriptLoads[src]; reject(new Error('스크립트를 불러오지 못했습니다: ' + src)); };
      document.head.appendChild(s);
    });
    scriptLoads[src] = p;
    return p;
  }

  function ensureMessagingSdk() {
    if (typeof firebase !== 'undefined' && typeof firebase.messaging === 'function') return Promise.resolve();
    return loadScript(FIREBASE_SDK + 'firebase-messaging-compat.js').then(function () {
      if (typeof firebase === 'undefined' || typeof firebase.messaging !== 'function') throw new Error('메시징 SDK를 불러오지 못했습니다.');
    });
  }

  function showLocalNotification(title, body, extra) {
    extra = extra || {};
    // data.cdaOwn = 이 앱이 직접 띄운 알림 → sw.js 의 notificationclick 이 처리합니다.
    var data = Object.assign({ cdaOwn: true, url: './?tab=my' }, extra.data || {});
    var options = Object.assign({ body: body || '', icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', lang: 'ko' }, extra);
    options.data = data;
    return Promise.resolve().then(function () {
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        return Promise.race([
          navigator.serviceWorker.ready,
          sleep(1800).then(function () { return null; })
        ]).then(function (reg) {
          var r = reg || state.swReg;
          if (r && typeof r.showNotification === 'function') return r.showNotification(title, options).then(function () { return true; });
          return false;
        });
      }
      return false;
    }).catch(function (e) { console.warn('서비스 워커 알림 실패', e); return false; }).then(function (ok) {
      if (ok) return true;
      try {
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') { new Notification(title, options); return true; }
      } catch (e) { console.warn('Notification 표시 실패', e); }
      return false;
    });
  }

  function registerFirebasePushToken() {
    var cfg = FIREBASE_CFG || window.FIREBASE_CONFIG || {};
    if (!cfg.vapidKey || /YOUR_|PLACEHOLDER/i.test(cfg.vapidKey)) {
      return Promise.reject(new Error('firebase-config.js 의 vapidKey 가 비어 있습니다. Firebase 콘솔 → Cloud Messaging → 웹 푸시 인증서에서 키를 만들어 넣어 주세요.'));
    }
    if (!('serviceWorker' in navigator)) return Promise.reject(new Error('이 브라우저에서는 서비스 워커를 사용할 수 없습니다. (HTTPS 주소 필요)'));
    return ensureMessagingSdk().then(function () {
      var messaging = firebase.messaging();
      var opts = { vapidKey: cfg.vapidKey };
      if (state.swReg) opts.serviceWorkerRegistration = state.swReg;
      return messaging.getToken(opts);
    }).then(function (token) {
      if (!token) throw new Error('알림 토큰을 받지 못했습니다. 알림 권한을 확인해 주세요.');
      currentDeviceToken = token;
      var tokens = (state.user.fcmTokens || []).filter(function (t) { return t && t.token !== token; });
      tokens.push({ token: token, platform: detectPlatform(), updatedAt: Date.now() });
      tokens = tokens.slice(-5);
      return store.updateUser(state.user.name, { fcmTokens: tokens }).then(function () {
        // 서버에서 병합된 결과가 아니라 우리가 보낸 배열이 최종값임
        state.user.fcmTokens = tokens;
        try { delete state.user._cachedFcmCount; } catch (e) {}
        saveCacheSoon();
        return setupForegroundMessaging();
      });
    });
  }

  function setupForegroundMessaging() {
    if (MODE !== 'firebase' || state.messagingBound) return Promise.resolve();
    if (typeof firebase === 'undefined' || typeof firebase.messaging !== 'function') {
      // 메시징 SDK는 알림을 켤 때 지연 로드되므로 여기서는 조용히 넘어감
      return Promise.resolve();
    }
    try {
      var messaging = firebase.messaging();
      messaging.onMessage(function (payload) {
        var d = (payload && payload.data) || {};
        var title = d.title || '앰프•마이크 임명';
        showLocalNotification(title, d.body || '', { tag: d.tag || 'duty-fg', data: { url: d.url || './' } });
        toast(title + ' — ' + (d.body || ''));
      });
      state.messagingBound = true;
    } catch (e) { console.warn('포그라운드 메시징 설정 실패', e); }
    return Promise.resolve();
  }

  function enablePush() {
    var sup = pushSupport();
    if (!sup.hasNotif) { toast('이 브라우저는 알림을 지원하지 않습니다.', 'err'); return Promise.resolve(); }
    if (sup.perm === 'denied') { toast('알림이 차단되어 있습니다. 브라우저 설정에서 알림을 허용으로 바꿔 주세요.', 'err'); return Promise.resolve(); }
    var ask = (sup.perm === 'granted') ? Promise.resolve('granted') : Notification.requestPermission();
    return Promise.resolve(ask).then(function (perm) {
      if (perm !== 'granted') { toast('알림 권한이 허용되지 않았습니다.', 'err'); render({ keepScroll: true }); return; }
      if (MODE === 'firebase') {
        return registerFirebasePushToken().then(function () {
          toast('알림을 켰습니다. 이 기기로 임명 알림이 옵니다.', 'ok');
          render({ keepScroll: true });
        });
      }
      return store.updateUser(state.user.name, { localPush: true }).then(function () {
        state.user.localPush = true;
        toast('이 기기에서 알림을 켰습니다. (로컬 테스트 모드)', 'ok');
        render({ keepScroll: true });
      });
    }).catch(function (e) {
      console.warn('알림 켜기 실패', e);
      var msg = (e && e.message) || '';
      if (/unsupported-browser|not supported|unsupported/i.test(msg)) {
        msg = '이 브라우저에서는 알림을 켤 수 없습니다. 아이폰은 [홈 화면에 추가]한 앱에서, 안드로이드는 Chrome에서 열어 주세요.';
      } else if (/token-subscribe|no-token|SenderId|registration-token/i.test(msg)) {
        msg = '알림 서버에 기기를 등록하지 못했습니다. firebase-config.js 의 vapidKey 와 인터넷 연결을 확인해 주세요.';
      } else if (/permission-blocked|permission/i.test(msg)) {
        msg = '알림 권한이 차단되어 있습니다. 브라우저(또는 아이폰 설정)에서 알림을 허용으로 바꿔 주세요.';
      }
      toast(msg || '알림을 켜지 못했습니다.', 'err');
    });
  }

  function sendTestNotification() {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
      toast('먼저 [알림 켜기]를 눌러 알림 권한을 허용해 주세요.', 'err');
      return Promise.resolve();
    }
    var nowMs = Date.now();
    var mine = state.assignments.filter(function (a) { return dutiesOf(a, state.user.name).length && meetingStartMs(a) + 2 * HOUR_MS >= nowMs; });
    var title = '[테스트] 앰프•마이크 임명';
    var body = '알림이 정상적으로 도착했습니다. 실제 알림은 임명 시각에 맞춰 이렇게 도착합니다.';
    if (mine.length) {
      var a = mine[0];
      var duties = dutiesOf(a, state.user.name);
      var msg = buildMessage(a, duties, ['hours3'], state.user.name, meetingStartMs(a) - 3 * HOUR_MS);
      title = '[테스트] ' + msg.title;
      body = msg.body;
    }
    return showLocalNotification(title, body, { tag: 'cda-test-' + nowMs, data: { url: './?tab=my' }, requireInteraction: false }).then(function (ok) {
      if (!ok) { toast('알림을 표시하지 못했습니다. 홈 화면에 추가한 뒤 다시 시도해 주세요.', 'err'); return; }
      var logP = (MODE === 'local' && store.addSentLog)
        ? store.addSentLog({ key: 'test__' + nowMs, kind: 'test', name: state.user.name, title: title, body: body, ok: true, sentAtMs: nowMs }).catch(function () {})
        : Promise.resolve();
      return logP.then(function () {
        toast('테스트 알림을 보냈습니다. 알림 센터나 화면 위쪽을 확인해 보세요.', 'ok');
        if (state.user.role === 'admin') return loadAdminData().then(function () { render({ keepScroll: true }); });
        render({ keepScroll: true });
      });
    });
  }

  /* =========================================================================
   * 17. 비밀번호 변경
   * ========================================================================= */
  function submitChangePassword(form) {
    var msgEl = form.querySelector('#cp-msg, #ap-msg, .form-msg');
    function setMsg(text, ok) {
      if (!msgEl) { toast(text, ok ? 'ok' : 'err'); return; }
      msgEl.className = ok ? 'form-ok' : 'form-error';
      msgEl.textContent = text;
      msgEl.classList.remove('hidden');
    }
    var current = form.querySelector('[name="current"]').value;
    var next = form.querySelector('[name="next"]').value;
    var next2 = form.querySelector('[name="next2"]').value;
    var btn = form.querySelector('button[type="submit"]');
    if (!current) return setMsg('현재 비밀번호를 입력해 주세요.', false);
    if (!next || next.length < 4) return setMsg('새 비밀번호는 4자 이상으로 정해 주세요.', false);
    if (next !== next2) return setMsg('새 비밀번호와 확인이 서로 다릅니다.', false);
    if (!store) { setMsg('서버에 연결 중입니다. 잠시 후 다시 시도해 주세요.', false); return; }
    if (btn) btn.disabled = true;
    return store.getUser(state.user.name).then(function (fresh) {
      if (!fresh) throw new Error('계정을 찾을 수 없습니다.');
      return hashPassword(current, fresh.salt || '').then(function (curHash) {
        if (curHash !== fresh.passwordHash) throw new Error('현재 비밀번호가 올바르지 않습니다.');
        var salt = randomSalt();
        return hashPassword(next, salt).then(function (hash) {
          return store.updateUser(state.user.name, { passwordHash: hash, salt: salt, mustChangePassword: false, passwordChangedAt: Date.now() }).then(function () {
            state.user.mustChangePassword = false;
            writeSession(state.user.name, hash);
            saveCacheSoon(); // v1.5.5: 세션 태그(pwTag)가 바뀌었으니 캐시도 새 값으로 갱신
            if (btn) btn.disabled = false;
            setMsg('비밀번호를 변경했습니다.', true);
            form.querySelector('[name="current"]').value = '';
            form.querySelector('[name="next"]').value = '';
            form.querySelector('[name="next2"]').value = '';
            toast('비밀번호를 변경했습니다.', 'ok');
            if (state.tab === 'admin') loadAdminData().then(function () { render({ keepScroll: true }); });
            else if (state.tab === 'account') render({ keepScroll: true });
          });
        });
      });
    }).catch(function (e) {
      if (btn) btn.disabled = false;
      setMsg((e && e.message) || '비밀번호를 변경하지 못했습니다.', false);
    });
  }

  /* =========================================================================
   * 18. 관리자 동작
   * ========================================================================= */
  function findUser(name) {
    for (var i = 0; i < state.users.length; i++) if (state.users[i].name === name) return state.users[i];
    return null;
  }

  function adminApprove(name) {
    return store.updateUser(name, { status: 'approved', approvedAt: Date.now(), approvedBy: state.user.name }).then(function () {
      toast(name + ' 을(를) 승인했습니다. 이제 로그인할 수 있습니다.', 'ok');
      return loadAdminData();
    }).then(function () { render({ keepScroll: true }); }).catch(function (e) { toast('승인하지 못했습니다: ' + (e.message || e), 'err'); });
  }
  function adminReject(name) {
    return confirmDialog({ title: '등록 요청 거절', message: name + ' 의 등록 요청을 거절할까요?\n거절된 이름은 로그인할 수 없으며, 나중에 [다시 승인]할 수 있습니다.', confirmLabel: '거절', danger: true }).then(function (ok) {
      if (!ok) return;
      return store.updateUser(name, { status: 'rejected', rejectedAt: Date.now(), rejectedBy: state.user.name }).then(function () {
        toast(name + ' 의 요청을 거절했습니다.');
        return loadAdminData();
      }).then(function () { render({ keepScroll: true }); }).catch(function (e) { toast('거절하지 못했습니다: ' + (e.message || e), 'err'); });
    });
  }
  function adminRevoke(name) {
    return confirmDialog({ title: '승인 취소', message: name + ' 의 승인을 취소할까요?\n다시 승인 대기 상태가 되며, 다시 승인하기 전까지 로그인할 수 없습니다.', confirmLabel: '승인 취소', danger: true }).then(function (ok) {
      if (!ok) return;
      return store.updateUser(name, { status: 'pending', revokedAt: Date.now(), revokedBy: state.user.name }).then(function () {
        toast(name + ' 의 승인을 취소했습니다.');
        return loadAdminData();
      }).then(function () { render({ keepScroll: true }); }).catch(function (e) { toast('승인을 취소하지 못했습니다: ' + (e.message || e), 'err'); });
    });
  }
  // v1.5.0: 관리자 지정·해제 (최소 1명 이상 관리자 유지)
  function adminSetRole(name, nextRole) {
    var u = findUser(name);
    if (!u) { toast('사용자를 찾을 수 없습니다.', 'err'); return Promise.resolve(); }
    if (name === state.user.name) { toast('본인 계정의 관리자 권한은 바꿀 수 없습니다.', 'err'); return Promise.resolve(); }
    if (nextRole === 'admin') {
      if (u.role === 'admin') { toast(name + ' 님은 이미 관리자입니다.'); return Promise.resolve(); }
      if (u.status !== 'approved') { toast('승인된 사용자만 관리자로 지정할 수 있습니다.', 'err'); return Promise.resolve(); }
      return confirmDialog({
        title: '관리자 지정',
        message: name + '을(를) 관리자로 지정할까요?\n임명표 수정, 사용자 승인, 관리자 관리 권한이 생깁니다.',
        confirmLabel: '관리자 지정'
      }).then(function (ok) {
        if (!ok) return;
        return store.updateUser(name, { role: 'admin', roleChangedAt: Date.now(), roleChangedBy: state.user.name }).then(function () {
          toast(name + ' 을(를) 관리자로 지정했습니다. 이제 이 이름으로도 관리자 탭이 보입니다.', 'ok');
          return loadAdminData();
        }).then(function () { render({ keepScroll: true }); }).catch(function (e) { toast('관리자로 지정하지 못했습니다: ' + (e.message || e), 'err'); });
      });
    }
    // 관리자 해제
    if (u.role !== 'admin') { toast(name + ' 님은 관리자가 아닙니다.'); return Promise.resolve(); }
    var approvedAdmins = (state.users || []).filter(function (x) { return x.role === 'admin' && x.status === 'approved'; }).length;
    if (approvedAdmins <= 1) {
      toast('관리자는 최소 1명 이상 남아 있어야 해제할 수 없습니다.', 'err');
      return Promise.resolve();
    }
    return confirmDialog({
      title: '관리자 해제',
      message: name + ' 님의 관리자 권한을 해제할까요?\n임명표 수정, 사용자 승인, 관리자 관리 권한이 사라지고 일반 사용자가 됩니다.',
      confirmLabel: '관리자 해제',
      danger: true
    }).then(function (ok) {
      if (!ok) return;
      return store.updateUser(name, { role: 'member', roleChangedAt: Date.now(), roleChangedBy: state.user.name }).then(function () {
        toast(name + ' 님의 관리자 권한을 해제했습니다.');
        return loadAdminData();
      }).then(function () { render({ keepScroll: true }); }).catch(function (e) { toast('관리자 권한을 해제하지 못했습니다: ' + (e.message || e), 'err'); });
    });
  }
  function adminDeleteUser(name) {
    return confirmDialog({ title: '사용자 삭제', message: name + ' 의 계정과 알림 설정을 삭제할까요?\n삭제하면 이 이름으로는 더 이상 로그인할 수 없습니다.', confirmLabel: '삭제', danger: true }).then(function (ok) {
      if (!ok) return;
      return store.deleteUser(name).then(function () {
        toast(name + ' 의 계정을 삭제했습니다.');
        return loadAdminData();
      }).then(function () { render({ keepScroll: true }); }).catch(function (e) { toast('삭제하지 못했습니다: ' + (e.message || e), 'err'); });
    });
  }
  function adminResetPasswordModal(name) {
    openModal(
      '<div class="modal-head"><h3 class="modal-title">비밀번호 초기화</h3><button type="button" class="modal-close" data-action="modal-cancel" aria-label="닫기">✕</button></div>' +
      '<p class="modal-msg"><b>' + esc(name) + '</b> 의 비밀번호를 임시 비밀번호로 바꿉니다. 로그인하면 비밀번호를 바꾸도록 안내됩니다.</p>' +
      '<form data-form="reset-password" data-name="' + esc(name) + '" novalidate>' +
        '<div class="field"><label for="rp-value">임시 비밀번호 (4자 이상)</label><input class="input" id="rp-value" name="tempPassword" type="text" value="1914" autocomplete="off"></div>' +
        '<div class="form-error hidden" role="alert"></div>' +
        '<div class="modal-actions"><button type="button" class="btn btn-secondary" data-action="modal-cancel">취소</button>' +
        '<button type="submit" class="btn btn-primary" id="rp-submit">초기화</button></div>' +
      '</form>'
    );
  }
  function submitResetPassword(form) {
    var name = form.getAttribute('data-name');
    var pw = form.querySelector('[name="tempPassword"]').value;
    var errEl = form.querySelector('.form-error');
    if (!pw || pw.length < 4) { errEl.textContent = '임시 비밀번호는 4자 이상으로 정해 주세요.'; errEl.classList.remove('hidden'); return; }
    var salt = randomSalt();
    hashPassword(pw, salt).then(function (hash) {
      return store.updateUser(name, { passwordHash: hash, salt: salt, mustChangePassword: true, passwordResetAt: Date.now(), passwordResetBy: state.user.name });
    }).then(function () {
      closeModalSilent();
      toast(name + ' 의 임시 비밀번호를 ' + pw + ' 로 초기화했습니다.', 'ok');
      return loadAdminData();
    }).then(function () { render({ keepScroll: true }); }).catch(function (e) {
      errEl.textContent = '초기화하지 못했습니다: ' + (e.message || e); errEl.classList.remove('hidden');
    });
  }

  function makePreregisteredUser(name, tempPw, salt, hash) {
    var now = Date.now();
    return {
      name: name, role: 'member', status: 'approved', passwordHash: hash, salt: salt,
      createdAt: now, approvedAt: now, approvedBy: state.user.name, mustChangePassword: true,
      fcmTokens: [], notify: defaultNotify(), isSeed: false
    };
  }
  function adminPreregister(names) {
    var pwInput = document.getElementById('seed-pw');
    var tempPw = (pwInput && pwInput.value) || '';
    if (!/^\S{4,}$/.test(tempPw)) { toast('임시 비밀번호는 공백 없이 4자 이상으로 정해 주세요.', 'err'); return Promise.resolve(); }
    if (!names.length) return Promise.resolve();
    // 방금 새로 등록 요청한 사람이 있을 수 있으니 최신 명단을 다시 받아서 기존 계정은 건너뜁니다.
    return store.listUsers().then(function (freshUsers) {
      var existing = {};
      freshUsers.forEach(function (u) { existing[u.name] = true; });
      var toCreate = names.filter(function (n) { return !existing[n]; });
      if (!toCreate.length) { toast('이미 모두 등록되어 있습니다.'); return null; }
      var chain = Promise.resolve();
      var users = [];
      toCreate.forEach(function (n) {
        chain = chain.then(function () {
          var salt = randomSalt();
          return hashPassword(tempPw, salt).then(function (hash) { users.push(makePreregisteredUser(n, tempPw, salt, hash)); });
        });
      });
      return chain.then(function () { return store.createUsersMany(users); }).then(function (count) {
        toast(count + '명을 사전 승인했습니다. 임시 비밀번호 ' + tempPw + ' 로 로그인하고 바꾸도록 알려 주세요.', 'ok');
        return loadAdminData();
      });
    }).then(function () { render({ keepScroll: true }); }).catch(function (e) { toast('사전 승인하지 못했습니다: ' + (e.message || e), 'err'); });
  }

  function assignmentFormModal(mode, assignmentId) {
    var a = assignmentId ? state.assignments.filter(function (x) { return x.id === assignmentId; })[0] : null;
    if (mode === 'edit' && !a) { toast('임명을 찾을 수 없습니다.', 'err'); return; }
    var isEdit = mode === 'edit';
    var names = allNames();
    function nameSelect(field, value) {
      return '<select class="select" id="af-' + field + '" name="' + field + '">' +
        '<option value="">— 없음 —</option>' +
        names.map(function (n) { return '<option value="' + esc(n) + '"' + (value === n ? ' selected' : '') + '>' + esc(n) + '</option>'; }).join('') +
        '</select>';
    }
    var d = a || { date: '', dayType: 'thursday', startTime: '19:30', arrivalTime: '19:00', mic1: '', mic2: '', audio: '', video: '', isSpecialDay: false, note: '' };
    var dowOptions = ['thursday', 'sunday', 'saturday', 'monday', 'tuesday', 'wednesday', 'friday'].map(function (k) {
      return '<option value="' + k + '"' + (d.dayType === k ? ' selected' : '') + '>' + DOW_KO[k] + '</option>';
    }).join('');
    openModal(
      '<div class="modal-head"><h3 class="modal-title">' + (isEdit ? '임명 수정 — ' + esc(dateShort(d.date)) : '새 임명 추가') + '</h3>' +
      '<button type="button" class="modal-close" data-action="modal-cancel" aria-label="닫기">✕</button></div>' +
      '<form data-form="assignment-form" data-mode="' + mode + '" id="assignment-form" novalidate>' +
        '<div class="form-grid">' +
          '<div class="field"><label for="af-date">날짜</label><input class="input" type="date" id="af-date" name="date" value="' + esc(d.date) + '"' + (isEdit ? ' readonly' : ' data-change="assignment-date"') + ' required></div>' +
          '<div class="field"><label for="af-daytype">요일</label><select class="select" id="af-daytype" name="dayType">' + dowOptions + '</select></div>' +
          '<div class="field"><label for="af-start">집회 시작 시각</label><input class="input" type="time" id="af-start" name="startTime" value="' + esc(d.startTime) + '" required></div>' +
          '<div class="field"><label for="af-arrival">도착 시각 (오디오·비디오)</label><input class="input" type="time" id="af-arrival" name="arrivalTime" value="' + esc(d.arrivalTime) + '" required></div>' +
          '<div class="field"><label for="af-audio">오디오</label>' + nameSelect('audio', d.audio) + '</div>' +
          '<div class="field"><label for="af-video">비디오</label>' + nameSelect('video', d.video) + '</div>' +
          '<div class="field"><label for="af-mic1">이동 마이크 1 (MIC1)</label>' + nameSelect('mic1', d.mic1) + '</div>' +
          '<div class="field"><label for="af-mic2">이동 마이크 2 (MIC2)</label>' + nameSelect('mic2', d.mic2) + '</div>' +
          '<div class="field full"><label for="af-note">메모</label><input class="input" type="text" id="af-note" name="note" maxlength="40" placeholder="예: 토요일 변경" value="' + esc(d.note || '') + '"></div>' +
          '<div class="field full"><label class="check-line"><input type="checkbox" name="isSpecialDay"' + (d.isSpecialDay ? ' checked' : '') + '> 특별 일정으로 표시 (예: 토요일 변경)</label></div>' +
        '</div>' +
        '<div class="form-error hidden" role="alert"></div>' +
        '<div class="modal-actions"><button type="button" class="btn btn-secondary" data-action="modal-cancel">취소</button>' +
        '<button type="submit" class="btn btn-primary" id="af-submit">저장</button></div>' +
      '</form>'
    );
  }

  function submitAssignmentForm(form) {
    var errEl = form.querySelector('.form-error');
    function fail(msg) { errEl.textContent = msg; errEl.classList.remove('hidden'); }
    var mode = form.getAttribute('data-mode');
    var date = (form.querySelector('[name="date"]').value || '').trim();
    var dayType = form.querySelector('[name="dayType"]').value;
    var startTime = form.querySelector('[name="startTime"]').value;
    var arrivalTime = form.querySelector('[name="arrivalTime"]').value;
    var payload = {
      id: date, date: date, dayType: dayType, startTime: startTime, arrivalTime: arrivalTime,
      mic1: form.querySelector('[name="mic1"]').value,
      mic2: form.querySelector('[name="mic2"]').value,
      audio: form.querySelector('[name="audio"]').value,
      video: form.querySelector('[name="video"]').value,
      isSpecialDay: !!form.querySelector('[name="isSpecialDay"]').checked,
      note: (form.querySelector('[name="note"]').value || '').trim()
    };
    if (!isValidDateStr(date)) return fail('날짜를 올바르게 입력해 주세요.');
    if (!isValidTimeStr(startTime)) return fail('집회 시작 시각을 입력해 주세요.');
    if (!isValidTimeStr(arrivalTime)) return fail('도착 시각을 입력해 주세요.');
    if (arrivalTime > startTime) return fail('도착 시각은 집회 시작 시각보다 늦을 수 없습니다.');
    if (mode === 'add' && state.assignments.some(function (x) { return x.id === date; })) {
      return fail('이 날짜에는 이미 임명표가 있습니다. 아래 목록에서 그 날짜를 펼쳐 [수정]해 주세요.');
    }
    if (!payload.mic1 && !payload.mic2 && !payload.audio && !payload.video && !payload.isSpecialDay) {
      return fail('적어도 한 가지 임명(오디오·비디오·MIC1·MIC2)을 골라 주세요.');
    }
    var btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    store.saveAssignment(payload).then(function () {
      return reloadAssignments();
    }).then(function () {
      closeModalSilent();
      toast(mode === 'add' ? dateLabel(date) + ' 임명을 추가했습니다.' : '임명표를 수정했습니다.', 'ok');
      render({ keepScroll: true });
    }).catch(function (e) {
      if (btn) btn.disabled = false;
      fail('저장하지 못했습니다: ' + (e.message || e));
    });
  }

  function adminDeleteAssignment(id) {
    var a = state.assignments.filter(function (x) { return x.id === id; })[0];
    if (!a) return Promise.resolve();
    return confirmDialog({ title: '임명 삭제', message: dateLabel(a.date) + ' 임명을 삭제할까요?\n삭제하면 알림도 더 이상 발송되지 않습니다.', confirmLabel: '삭제', danger: true }).then(function (ok) {
      if (!ok) return;
      return store.deleteAssignment(id).then(function () { return reloadAssignments(); }).then(function () {
        toast(dateLabel(id) + ' 임명을 삭제했습니다.');
        render({ keepScroll: true });
      }).catch(function (e) { toast('삭제하지 못했습니다: ' + (e.message || e), 'err'); });
    });
  }

  // v1.6.2: 관리자 > 임명표 관리 — 한 달치 임명표를 통째로 삭제
  function adminDeleteMonth(ym) {
    if (!ym) return Promise.resolve();
    var list = state.assignments.filter(function (a) { return monthKey(a.date) === ym; });
    if (!list.length) return Promise.resolve();
    var label = monthLabelFull(ym);
    var n = list.length;
    return confirmDialog({
      title: '월별 임명표 삭제',
      message: label + '의 임명표 ' + n + '건을 모두 삭제할까요?\n삭제 후에는 되돌릴 수 없습니다.',
      confirmLabel: '전체 삭제', danger: true
    }).then(function (ok) {
      if (!ok) return;
      var ids = list.map(function (a) { return a.id; });
      return store.deleteAssignments(ids).then(function () { return reloadAssignments(); }).then(function () {
        if (state.adminOpenMonths[ym]) delete state.adminOpenMonths[ym];
        toast(label + ' 임명표 ' + n + '건을 삭제했습니다.');
        render({ keepScroll: true });
      }).catch(function (e) { toast('삭제하지 못했습니다: ' + (e.message || e), 'err'); });
    });
  }

  function copyShareLink() {
    var text = shareLink();
    var done = function () { toast('전용 링크를 복사했습니다.', 'ok'); };
    var fallback = function () {
      try {
        var ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        var ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) done(); else toast('복사하지 못했습니다. 링크를 길게 눌러 복사해 주세요.', 'err');
      } catch (e) { toast('복사하지 못했습니다. 링크를 길게 눌러 복사해 주세요.', 'err'); }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(fallback);
    } else fallback();
  }

  /* =========================================================================
   * 19. 알림 설정 저장
   * ========================================================================= */
  function saveNotifySetting(key, value) {
    if (!state.user) return Promise.resolve();
    var nextNotify = Object.assign({}, state.user.notify || {});
    nextNotify[key] = !!value;
    state.user.notify = nextNotify;
    return store.updateUser(state.user.name, { notify: nextNotify }).then(function () {
      saveCacheSoon();
      toast('알림 설정을 저장했습니다.', 'ok');
      if (state.tab === 'notify') render({ keepScroll: true });
    }).catch(function (e) {
      toast('설정을 저장하지 못했습니다: ' + (e.message || e), 'err');
      render({ keepScroll: true });
    });
  }

  /* =========================================================================
   * 20. URL 파라미터 · 서비스 워커 메시지
   * ========================================================================= */
  function applyUrlParams() {
    if (state.urlParamsApplied) return;
    try {
      var p = new URLSearchParams(location.search || '');
      var tab = p.get('tab');
      var date = p.get('date');
      // v2.1.0: Help 알림 클릭 링크(?tab=my&helpId=...) — 응답 모달을 열기 위해 보관하고 주소에서는 깔끔하게 제거
      var helpId = String(p.get('helpId') || '').trim();
      if (date && isValidDateStr(date)) {
        state.focusDate = date;
        if (state.tab === 'table') state.tableMonth = monthKey(date);
      }
      if (tab) {
        var resolvedTab = resolveTab(tab);
        if (resolvedTab) {
          state.tab = resolvedTab;
          // 관리자가 ?tab=account로 들어오면 관리자 탭의 「내 계정」 영역으로 이동
          if (tab === 'account' && resolvedTab === 'admin') state.accountAnchor = true;
        }
      }
      if (tab === 'table' && date && isValidDateStr(date)) state.tableMonth = monthKey(date);
      if (helpId) {
        state.pendingHelpId = helpId;
        try {
          if (window.history && typeof window.history.replaceState === 'function') {
            var np = new URLSearchParams(location.search || '');
            np.delete('helpId');
            var qs = np.toString();
            window.history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + (location.hash || ''));
          }
        } catch (e2) { /* 주소 정리 실패는 무시 */ }
      }
      state.urlParamsApplied = true;
    } catch (e) { /* 구형 브라우저 무시 */ }
  }

  function handleSwMessage(ev) {
    var data = ev && ev.data;
    if (!data || !state.user) return;
    // v2.1.0: 이미 열린 앱 창에 Help 알림 클릭이 전달된 경우 — 응답 모달을 바로 엽니다.
    if (data.type === 'OPEN_HELP' && data.helpId) {
      var directId = String(data.helpId || '').trim();
      if (!directId) return;
      state.tab = resolveTab('my') || state.tab;
      reloadHelpRequests().then(function () {
        return reloadAssignments();
      }).then(function () {
        render({ keepScroll: true });
        if (helpRequestEnabled()) openHelpRespondModal(directId);
      }).catch(function () {
        if (helpRequestEnabled()) openHelpRespondModal(directId);
      });
      return;
    }
    if (data.type !== 'OPEN_TAB') return;
    try {
      var url = new URL(data.url, location.href);
      var p = new URLSearchParams(url.search || '');
      var tab = p.get('tab') || 'my';
      var date = p.get('date');
      var helpId = String(p.get('helpId') || '').trim();
      var swTab = resolveTab(tab);
      state.tab = swTab || 'my';
      if (tab === 'account' && state.tab === 'admin') state.accountAnchor = true;
      if (date && isValidDateStr(date)) state.focusDate = date;
      reloadHelpRequests().then(function () {
        return reloadAssignments();
      }).then(function () {
        if (state.user.role === 'admin') return loadAdminData();
      }).then(function () {
        render();
        scrollToFocusDate();
        if (helpId && helpRequestEnabled()) openHelpRespondModal(helpId);
      });
    } catch (e) { /* 무시 */ }
  }

  /* =========================================================================
   * 20-2. 엑셀 표 복사·붙여넣기 일괄 등록 (관리자 > 임명표 관리) — v1.5.0
   *   · 형식 A(원본 양식): 요일 헤더(목요일/일요일…) 아래 [날짜 줄 → 이름 줄]이 번갈아 나오는 4열 표
   *       예)  3월 회중 앰프
   *            목요일 <탭><탭> 일요일
   *            4 <탭><탭> 7
   *            이학남 <탭> 강현석 <탭> 이학남 <탭> 박지민
   *            11 <탭><탭> 13(토요일)
   *            …
   *   · 형식 B(행별 표): 3/4 <탭> 박지민 <탭> 최현우  또는  2027-03-04 <탭> …  또는  4 <탭> …  (4번째 칸: 시각/메모)
   *   · 같은 날짜에 이미 임명이 있으면 그 날짜의 ‘해당 종류’ 칸만 바꾸고 다른 종류(오디오↔마이크)는 그대로 둔다.
   * ========================================================================= */
  var EXCEL_SLOT_FALLBACK = {
    thursday: { startTime: '19:30', arrivalTime: '19:00' },
    sunday: { startTime: '13:00', arrivalTime: '12:30' },
    saturday: { startTime: '13:00', arrivalTime: '12:30' }
  };
  var EXCEL_DOW_WORDS = { '일': 'sunday', '월': 'monday', '화': 'tuesday', '수': 'wednesday', '목': 'thursday', '금': 'friday', '토': 'saturday' };
  var EXCEL_MAX_LINES = 300;

  function excelSlot(dayType) {
    var s = (SEED.slots || {})[dayType] || EXCEL_SLOT_FALLBACK[dayType] || null;
    return s ? { startTime: s.startTime, arrivalTime: s.arrivalTime } : null;
  }
  function excelMinus30(hhmm) {
    var p = String(hhmm || '').split(':').map(Number);
    if (p.length !== 2 || isNaN(p[0]) || isNaN(p[1])) return '';
    var mins = p[0] * 60 + p[1] - 30;
    if (mins < 0) mins = 0;
    return pad2(Math.floor(mins / 60)) + ':' + pad2(mins % 60);
  }
  function excelNormTime(h, mm) { return pad2(Number(h)) + ':' + pad2(Number(mm)); }
  function excelDowFromText(v) {
    var s = String(v || '').trim();
    var m = s.match(/(일|월|화|수|목|금|토)요일/) || s.match(/^(일|월|화|수|목|금|토)$/);
    return m ? EXCEL_DOW_WORDS[m[1]] : '';
  }
  // 요일 머리줄 전용: 칸 전체가 '목요일' 같은 요일 이름이어야 한다 ('13(토요일)'과 구분)
  function excelDowHeader(v) {
    var m = String(v || '').trim().match(/^(일|월|화|수|목|금|토)(요일)?$/);
    return m ? EXCEL_DOW_WORDS[m[1]] : '';
  }
  function excelCleanName(v) {
    var s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    if (!s) return '';
    if (/^(x|×|✕|—|–|-|없음|\.)$/i.test(s)) return '';
    return s;
  }
  // '7', '13(토요일)', '13 (토)' → { day, dow, tag }  (dow = 괄호 안 요일에서 읽은 이동 요일)
  function excelParseDayCell(v) {
    var s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    var m = s.match(/^(\d{1,2})\s*(?:\(\s*([^)]+?)\s*\)|\[\s*([^\]]+?)\s*\])?$/);
    if (!m) return null;
    var day = Number(m[1]);
    if (!(day >= 1 && day <= 31)) return null;
    var tag = (m[2] || m[3] || '').trim();
    return { day: day, dow: tag ? excelDowFromText(tag) : '', tag: tag };
  }
  // '2027-03-04', '2027.3.4', '3/4', '3.4', '3월 4일' → { year?, month, day }
  function excelParseFullDate(v) {
    var s = String(v == null ? '' : v).replace(/\s+/g, '');
    if (!s) return null;
    var m = s.match(/^(\d{4})[-.\/년](\d{1,2})[-.\/월](\d{1,2})일?$/);
    if (m) return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
    m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})$/);
    if (m) return { month: Number(m[1]), day: Number(m[2]) };
    m = s.match(/^(\d{1,2})월(\d{1,2})일$/);
    if (m) return { month: Number(m[1]), day: Number(m[2]) };
    return null;
  }
  // 4번째 칸: '19:30' · '19:30/19:00' · '19:30~19:00' → 시각, 그 밖의 글은 메모
  function excelParseExtra(v) {
    var s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    if (!s || /^(x|×|✕|—|–|-)$/i.test(s)) return null;
    var m = s.match(/^([01]?\d|2[0-3]):([0-5]\d)\s*(?:[\/~\-→]\s*([01]?\d|2[0-3]):([0-5]\d))?$/);
    if (m) {
      var start = excelNormTime(m[1], m[2]);
      var arrival = m[3] !== undefined ? excelNormTime(m[3], m[4]) : excelMinus30(start);
      return { startTime: start, arrivalTime: arrival };
    }
    return { note: s };
  }
  function excelResolveDate(y, m, d) {
    if (!(y >= 2000 && y <= 2100) || !(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return null;
    var dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return { date: y + '-' + pad2(m) + '-' + pad2(d), dow: DOW_KEYS[dt.getUTCDay()] };
  }

  /* --- 붙여넣은 텍스트 파싱 ---
   * opt: { year, month, kind }  →  { items, errors, detected:{year,month,kind} } */
  function excelParse(text, opt) {
    opt = opt || {};
    var out = { items: [], errors: [], detected: { year: null, month: null, kind: null } };
    var lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    var year = Number(opt.year) || (SEED.meta || {}).year || 2027;
    var month = Number(opt.month) || 1;
    var kind = opt.kind === 'mic' ? 'mic' : 'av';

    // 1) 제목 줄에서 연도·월·종류 자동 감지 (예: '3월 회중 앰프', '3월 이동 마이크', '2027년 3월 …')
    for (var t = 0; t < lines.length && t < EXCEL_MAX_LINES; t++) {
      var titleLine = lines[t].replace(/\t+/g, ' ').trim();
      if (!titleLine) continue;
      var yM = titleLine.match(/(\d{4})\s*년\s*(\d{1,2})?\s*월?/) || titleLine.match(/(\d{4})\s*년/);
      var mM = titleLine.match(/(\d{1,2})\s*월/);
      if (!yM && !mM) continue;
      if (yM) out.detected.year = Number(yM[1]);
      if (mM && Number(mM[1]) >= 1 && Number(mM[1]) <= 12) out.detected.month = Number(mM[1]);
      else if (yM && yM[2] && Number(yM[2]) >= 1 && Number(yM[2]) <= 12) out.detected.month = Number(yM[2]);
      if (/이동\s*마이크|마이크|MIC/i.test(titleLine)) out.detected.kind = 'mic';
      else if (/회중\s*앰프|앰프|오디오|비디오/.test(titleLine)) out.detected.kind = 'av';
    }
    if (out.detected.year) year = out.detected.year;
    if (out.detected.month) month = out.detected.month;
    if (out.detected.kind) kind = out.detected.kind;

    var groupDow = null;   // 열 인덱스별 요일(병합 셀은 앞 열의 요일을 이어받음)
    var colCount = 0;
    var pending = null;    // 형식 A: 날짜 줄 다음의 이름 줄을 기다리는 중

    function pushError(lineNo, msg) { out.errors.push({ line: lineNo, message: msg }); }

    function buildItem(info) {
      var rd = excelResolveDate(info.year, info.month, info.day);
      if (!rd) { pushError(info.line, '날짜가 올바르지 않습니다: ' + info.year + '년 ' + info.month + '월 ' + info.day + '일'); return; }
      var dow = info.dowHint || rd.dow;
      if (info.dowHint && rd.dow !== info.dowHint) {
        pushError(info.line, rd.date + '은(는) ' + DOW_KO[info.dowHint] + '이 아니라 ' + DOW_KO[rd.dow] + '입니다. 연도·월을 확인해 주세요.');
        return;
      }
      var extra = excelParseExtra(info.extra);
      var slot = excelSlot(dow);
      var startTime = slot ? slot.startTime : '';
      var arrivalTime = slot ? slot.arrivalTime : '';
      var timeExplicit = false, special = false, note = '';
      if (extra && extra.startTime) { timeExplicit = true; startTime = extra.startTime; arrivalTime = extra.arrivalTime; }
      if (extra && extra.note) { special = true; note = extra.note; }
      if (info.overrideDow && info.overrideDow !== info.colDow) {
        // 예: 일요일 열의 '13(토요일)' → 토요일로 옮긴 특별 일정
        special = true;
        note = (DOW_KO[info.overrideDow] || '').replace(/^([일월화수목금토])요일$/, '$1요일 변경') || '특별 변경';
      }
      if (!slot && !timeExplicit) {
        pushError(info.line, rd.date + '(' + DOW_SHORT[rd.dow] + ')은(는) 기본 시각이 없는 요일입니다. 4번째 칸에 시작 시각(예: 19:30)을 적어 주세요.');
        return;
      }
      if (!slot && timeExplicit) { special = true; note = note || '특별 집회'; }
      if (dow === 'saturday' && !special) { special = true; note = '토요일 변경'; }
      var names = info.names || [];
      var fields = kind === 'mic'
        ? { mic1: names[0] || '', mic2: names[1] || '' }
        : { audio: names[0] || '', video: names[1] || '' };
      var allEmpty = !(fields.mic1 || fields.mic2 || fields.audio || fields.video);
      out.items.push({
        line: info.line, date: rd.date, dow: rd.dow, dayType: dow,
        startTime: startTime, arrivalTime: arrivalTime, timeExplicit: timeExplicit,
        isSpecialDay: special, note: note, overrideDow: info.overrideDow || '',
        fields: fields, nameA: names[0] || '', nameB: names[1] || '', allEmpty: allEmpty
      });
    }

    for (var i = 0; i < lines.length && i < EXCEL_MAX_LINES; i++) {
      var raw = lines[i];
      if (!raw.trim()) continue;
      var cells = raw.replace(/\r/g, '').split('\t').map(function (c) { return String(c).replace(/\s+/g, ' ').trim(); });
      while (cells.length && cells[cells.length - 1] === '') cells.pop();
      if (!cells.length) continue;
      var lineNo = i + 1;
      var filled = cells.filter(Boolean);

      // (1) 제목 줄 (한 칸짜리 · 'N월'/'N년' 포함 · 날짜 형식은 아님)
      if (filled.length === 1 && /(\d{1,2}\s*월)|(\d{4}\s*년)/.test(filled[0]) && !excelParseFullDate(filled[0]) && !excelParseDayCell(filled[0])) continue;

      // (2) 요일 머리줄 (목요일 / 일요일 …)
      var dowCells = cells.map(function (c) { return excelDowHeader(c); });
      if (dowCells.some(Boolean) && !filled.some(function (c) { return !!excelParseFullDate(c); })) {
        var lastDow = '';
        groupDow = [];
        colCount = Math.max(cells.length, 4);
        for (var c0 = 0; c0 < colCount; c0++) {
          if (dowCells[c0]) lastDow = dowCells[c0];
          groupDow.push(lastDow);
        }
        pending = null;
        continue;
      }

      // (3) 형식 A: 날짜 줄 다음의 이름 줄
      if (pending) {
        var pd = pending;
        pending = null;
        pd.dates.forEach(function (dc) {
          var gw = groupDow[dc.col] || '';
          var grp = [];
          for (var k = 0; k < colCount; k++) if (groupDow[k] === gw) grp.push(k);
          var nameCols = grp.length <= 2 ? grp.slice() : grp.slice(-2);
          var n1 = excelCleanName(cells[nameCols[0]] || '');
          var n2 = nameCols.length > 1 ? excelCleanName(cells[nameCols[1]] || '') : '';
          buildItem({
            line: dc.line, year: pd.year, month: pd.month, day: dc.day,
            dowHint: dc.dow || gw, colDow: gw, overrideDow: (dc.dow && dc.dow !== gw) ? dc.dow : '',
            names: [n1, n2], extra: dc.extra || ''
          });
        });
        continue;
      }

      // (4) 형식 A: 날짜 줄 (날짜 칸들로만 이루어진 줄)
      if (groupDow) {
        var dateCells = [], allDateLike = true;
        for (var g = 0; g < colCount; g++) {
          var cv = cells[g] || '';
          if (!cv) continue;
          if (/^(x|×|✕|—|–|-)$/i.test(cv)) continue;
          var pdc = excelParseDayCell(cv);
          if (!pdc) { allDateLike = false; break; }
          dateCells.push({ col: g, day: pdc.day, dow: pdc.dow, tag: pdc.tag, line: lineNo });
        }
        if (allDateLike && dateCells.length) { pending = { dates: dateCells, year: year, month: month }; continue; }
      }

      // (5) 형식 B: 날짜 · 담당1 · 담당2 (· 시각/메모)
      var first = cells[0] || '';
      var fd = excelParseFullDate(first);
      var dayOnly = null;
      if (!fd) {
        var p0 = excelParseDayCell(first);
        if (p0 && !p0.dow && cells.slice(1).filter(Boolean).length > 0) dayOnly = p0;
      }
      if (fd || dayOnly) {
        var dy = fd ? (fd.year || year) : year;
        var dm = fd ? (fd.month || month) : month;
        var dd = fd ? fd.day : dayOnly.day;
        var rd0 = excelResolveDate(dy, dm, dd);
        if (!rd0) { pushError(lineNo, '날짜가 올바르지 않습니다: ' + dy + '년 ' + dm + '월 ' + dd + '일'); continue; }
        var extraCell = cells.slice(3).filter(Boolean).join(' ');
        buildItem({
          line: lineNo, year: dy, month: dm, day: dd,
          dowHint: rd0.dow, colDow: '', overrideDow: '',
          names: [excelCleanName(cells[1] || ''), excelCleanName(cells[2] || '')], extra: extraCell
        });
        continue;
      }

      // 해석하지 못한 줄
      out.errors.push({ line: lineNo, message: '이 줄은 날짜/이름 형식으로 읽지 못했습니다: “' + filled.join(' ').slice(0, 40) + '”' });
    }
    if (pending) pushError(pending.dates.length ? pending.dates[0].line : 0, '날짜 줄 다음에 이름 줄이 없습니다.');
    return out;
  }

  /* --- 기존 임명표와 비교해 미리보기 행 만들기 --- */
  function excelPreviewData(parsed, assignments, kind) {
    var byDate = {};
    (assignments || []).forEach(function (a) { byDate[a.date] = a; });
    var kindKeys = kind === 'mic' ? ['mic1', 'mic2'] : ['audio', 'video'];
    var rows = parsed.items.map(function (it) {
      var cur = byDate[it.date] || null;
      var row = { item: it, status: 'new', badges: [] };
      if (it.allEmpty && !cur) { row.status = 'skip'; return row; }
      if (cur) {
        var changed = [];
        kindKeys.forEach(function (k) { if (String(cur[k] || '') !== String(it.fields[k] || '')) changed.push(k); });
        if (it.timeExplicit && (cur.startTime !== it.startTime || cur.arrivalTime !== it.arrivalTime)) changed.push('time');
        if (it.isSpecialDay && it.overrideDow && (cur.dayType !== it.dayType || !cur.isSpecialDay)) changed.push('special');
        row.status = changed.length ? 'overwrite' : 'same';
      }
      if (it.isSpecialDay) row.badges.push('special');
      return row;
    });
    var counts = { 'new': 0, overwrite: 0, same: 0, skip: 0 };
    rows.forEach(function (r) { counts[r.status] = (counts[r.status] || 0) + 1; });
    return { rows: rows, counts: counts, errors: parsed.errors, kind: kind };
  }

  /* --- 기존 기록에 병합: 그 날짜의 ‘해당 종류’ 칸만 바꾼다 --- */
  function excelMergeAssignment(cur, it, kind) {
    var kindKeys = kind === 'mic' ? ['mic1', 'mic2'] : ['audio', 'video'];
    var rec;
    if (cur) rec = clone(cur);
    else {
      rec = {
        id: it.date, date: it.date, dayType: it.dayType, startTime: it.startTime, arrivalTime: it.arrivalTime,
        mic1: '', mic2: '', audio: '', video: '', isSpecialDay: !!it.isSpecialDay, note: it.note || ''
      };
    }
    kindKeys.forEach(function (k) { rec[k] = it.fields[k] || ''; });
    if (!cur) return rec;
    rec.id = rec.id || it.date; rec.date = rec.date || it.date;
    if (it.timeExplicit) { rec.startTime = it.startTime; rec.arrivalTime = it.arrivalTime; }
    if (it.isSpecialDay && it.overrideDow) {
      if (!cur.isSpecialDay) { rec.isSpecialDay = true; rec.dayType = it.dayType; rec.startTime = it.startTime; rec.arrivalTime = it.arrivalTime; rec.note = it.note || rec.note || ''; }
      else if (!rec.note) rec.note = it.note || '';
    }
    return rec;
  }

  /* --- 폼 상태 --- */
  function defaultExcelState() {
    var y = (SEED.meta || {}).year || 2027;
    var m = 3;
    var latest = null;
    (state.assignments || []).forEach(function (a) { if (!latest || a.date > latest) latest = a.date; });
    if (latest && /^\d{4}-\d{2}-\d{2}$/.test(latest)) {
      var p = latest.split('-').map(Number);
      y = p[0]; m = p[1] + 1;
      if (m > 12) { m = 1; y += 1; }
    }
    return { open: false, kind: 'av', year: y, month: m, text: '', preview: null, hint: '', error: '', notice: '' };
  }
  function excelState() {
    if (!state.excel) state.excel = defaultExcelState();
    return state.excel;
  }
  function excelKindLabel(kind) { return kind === 'mic' ? '이동 마이크' : '오디오/비디오'; }
  function excelRoleLabels(kind) { return kind === 'mic' ? ['MIC1', 'MIC2'] : ['오디오', '비디오']; }

  function excelXBadge(status) {
    if (status === 'new') return '<span class="xbadge x-new">신규</span>';
    if (status === 'overwrite') return '<span class="xbadge x-over">기존 덮어쓰기</span>';
    if (status === 'same') return '<span class="xbadge x-same">변경 없음</span>';
    if (status === 'skip') return '<span class="xbadge x-same">건너뜀</span>';
    return '';
  }

  function excelPreviewHtml(ex) {
    var pv = ex.preview;
    if (!pv) return '';
    var labels = excelRoleLabels(pv.kind);
    var html = '<div class="excel-preview" id="excel-preview">';
    html += '<div class="excel-sum" id="excel-sum">' +
      '<span class="xsum xsum-new">신규 <b>' + pv.counts['new'] + '</b></span>' +
      '<span class="xsum xsum-over">기존 덮어쓰기 <b>' + pv.counts.overwrite + '</b></span>' +
      (pv.counts.same ? '<span class="xsum">변경 없음 <b>' + pv.counts.same + '</b></span>' : '') +
      (pv.counts.skip ? '<span class="xsum">건너뜀 <b>' + pv.counts.skip + '</b></span>' : '') +
      (pv.errors.length ? '<span class="xsum xsum-err">오류 <b>' + pv.errors.length + '</b></span>' : '') +
      '</div>';
    if (pv.rows.length) {
      html += '<div class="table-wrap excel-table-wrap"><table class="excel-table" id="excel-preview-table"><thead><tr>' +
        '<th>날짜</th><th>요일</th><th>시작 / 도착</th><th>' + esc(labels[0]) + '</th><th>' + esc(labels[1]) + '</th><th>상태</th></tr></thead><tbody>' +
        pv.rows.map(function (r) {
          var it = r.item;
          var d = dateObj(it.date);
          var badges = excelXBadge(r.status) + (r.badges.indexOf('special') !== -1 ? '<span class="xbadge x-special">특별 변경</span>' : '');
          return '<tr class="xrow-' + r.status + '" data-date="' + esc(it.date) + '">' +
            '<td class="xt-date">' + (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + '</td>' +
            '<td class="xt-dow">' + esc(DOW_SHORT[it.dow]) + '</td>' +
            '<td class="xt-time">' + esc(it.startTime) + ' / ' + esc(it.arrivalTime) + '</td>' +
            '<td class="xt-name">' + (it.nameA ? esc(it.nameA) : '<span class="xt-empty">—</span>') + '</td>' +
            '<td class="xt-name">' + (it.nameB ? esc(it.nameB) : '<span class="xt-empty">—</span>') + '</td>' +
            '<td class="xt-status">' + badges + '</td></tr>';
        }).join('') + '</tbody></table></div>';
      html += '<p class="note-line" style="margin:8px 2px 0">' + (pv.kind === 'mic'
        ? '같은 날짜의 <b>오디오/비디오</b> 임명은 그대로 유지됩니다.'
        : '같은 날짜의 <b>이동 마이크</b> 임명은 그대로 유지됩니다.') + '</p>';
    }
    if (pv.errors.length) {
      html += '<ul class="excel-errors" id="excel-errors">' + pv.errors.map(function (e) {
        return '<li>' + (e.line ? e.line + '번째 줄 · ' : '') + esc(e.message) + '</li>';
      }).join('') + '</ul>';
    }
    var applyCount = pv.counts['new'] + pv.counts.overwrite;
    html += '<div class="excel-actions">' +
      '<button type="button" class="btn btn-primary" data-action="excel-apply" id="btn-excel-apply"' + (applyCount ? '' : ' disabled') + '>' +
      (applyCount ? applyCount + '건 적용하기' : '적용할 변경 없음') + '</button></div>';
    html += '</div>';
    return html;
  }

  /* --- 접이식 카드: 엑셀 일괄 등록 --- */
  function excelBulkHtml() {
    var ex = excelState();
    var years = [2025, 2026, 2027, 2028, 2029, 2030];
    if (years.indexOf(ex.year) === -1) years.push(ex.year);
    years.sort(function (a, b) { return a - b; });
    var html = '<div class="excel-card" id="admin-excel-bulk" data-open="' + (ex.open ? '1' : '0') + '">' +
      '<button type="button" class="excel-toggle" data-action="excel-toggle" id="btn-excel-toggle" aria-expanded="' + (ex.open ? 'true' : 'false') + '" aria-controls="excel-body">' +
        '<span class="excel-toggle-text"><span class="excel-toggle-title">엑셀 일괄 등록</span>' +
        '<span class="excel-toggle-sub">엑셀에서 복사한 임명표를 붙여넣어 한 번에 저장</span></span>' +
        '<svg class="excel-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>' +
      '</button>';
    if (!ex.open) return html + '</div>';

    html += '<div class="excel-body" id="excel-body">';
    html += '<div class="excel-field"><div class="excel-label" id="excel-kind-label">종류</div>' +
      '<div class="table-seg excel-seg" role="tablist" aria-labelledby="excel-kind-label">' +
      '<button type="button" class="table-seg-btn' + (ex.kind === 'av' ? ' active' : '') + '" data-action="excel-kind" data-kind="av" role="tab" aria-selected="' + (ex.kind === 'av') + '">오디오/비디오</button>' +
      '<button type="button" class="table-seg-btn' + (ex.kind === 'mic' ? ' active' : '') + '" data-action="excel-kind" data-kind="mic" role="tab" aria-selected="' + (ex.kind === 'mic') + '">이동 마이크</button>' +
      '</div></div>';
    html += '<div class="excel-row2">' +
      '<div class="excel-field"><label class="excel-label" for="excel-year">연도</label><select class="select excel-select" id="excel-year" data-change="excel-year">' +
        years.map(function (y) { return '<option value="' + y + '"' + (y === ex.year ? ' selected' : '') + '>' + y + '년</option>'; }).join('') +
      '</select></div>' +
      '<div class="excel-field"><label class="excel-label" for="excel-month">월</label><select class="select excel-select" id="excel-month" data-change="excel-month">' +
        [1,2,3,4,5,6,7,8,9,10,11,12].map(function (m) { return '<option value="' + m + '"' + (m === ex.month ? ' selected' : '') + '>' + m + '월</option>'; }).join('') +
      '</select></div>' +
    '</div>';
    html += '<div class="excel-field"><label class="excel-label" for="excel-text">엑셀에서 복사한 표 붙여넣기</label>' +
      '<p class="excel-guide"><b>표 그대로</b>: 요일 머리(목요일·일요일) 아래 <b>날짜 줄 ↔ 이름 줄</b>이 번갈아 나오는 4열 표 · <b>한 줄씩</b>: 날짜 <b>담당1</b> <b>담당2</b>(선택: 시각·메모)<br>' +
      (ex.kind === 'mic' ? '왼쪽 이름부터 MIC1 · MIC2 순서입니다.' : '왼쪽 이름부터 오디오 · 비디오 순서입니다.') + '</p>' +
      '<textarea class="input excel-textarea" id="excel-text" rows="7" spellcheck="false" autocomplete="off" placeholder="' + esc(ex.kind === 'mic' ? '예) 3월 이동 마이크\n목요일\t\t일요일\n4\t\t7\n홍길동\t김철수\t이영희\t박민수' : '예) 3/4\t홍길동\t김철수  또는 엑셀 표를 그대로 붙여넣기') + '">' + esc(ex.text) + '</textarea></div>';
    html += '<div class="excel-tools">' +
      '<button type="button" class="btn btn-sm btn-secondary" data-action="excel-clear" id="btn-excel-clear">지우기</button>' +
      '<button type="button" class="btn btn-sm btn-primary" data-action="excel-preview" id="btn-excel-preview">미리보기</button>' +
      '</div>';
    if (ex.hint) html += '<div class="excel-hint" id="excel-hint">' + esc(ex.hint) + '</div>';
    if (ex.error) html += '<div class="form-error" id="excel-error" role="alert">' + esc(ex.error) + '</div>';
    if (ex.notice) html += '<div class="form-ok" id="excel-notice">' + esc(ex.notice) + '</div>';
    html += excelPreviewHtml(ex);
    html += '</div>';
    return html + '</div>';
  }

  function excelReadForm() {
    var ex = excelState();
    var ta = document.getElementById('excel-text');
    if (ta) ex.text = ta.value;
    return ex;
  }
  function excelResetMessages(ex) { ex.hint = ''; ex.error = ''; ex.notice = ''; }
  function excelToggle() {
    var ex = excelReadForm();
    ex.open = !ex.open;
    render({ keepScroll: true });
    if (ex.open) {
      var el = document.getElementById('admin-excel-bulk');
      if (el && el.scrollIntoView) { try { el.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
    }
  }
  function excelSetKind(kind) {
    var ex = excelReadForm();
    ex.kind = kind === 'mic' ? 'mic' : 'av';
    ex.preview = null;
    excelResetMessages(ex);
    render({ keepScroll: true });
  }
  function excelClear() {
    var ex = excelReadForm();
    ex.text = '';
    ex.preview = null;
    excelResetMessages(ex);
    render({ keepScroll: true });
  }
  function excelDoPreview() {
    var ex = excelReadForm();
    excelResetMessages(ex);
    var text = String(ex.text || '').trim();
    if (!text) { ex.preview = null; ex.error = '붙여넣은 내용이 없습니다. 엑셀에서 표를 복사해 붙여넣어 주세요.'; render({ keepScroll: true }); return; }
    var parsed = excelParse(text, { year: ex.year, month: ex.month, kind: ex.kind });
    if (parsed.detected.year) ex.year = parsed.detected.year;
    if (parsed.detected.month) ex.month = parsed.detected.month;
    if (parsed.detected.kind) ex.kind = parsed.detected.kind;
    if (parsed.detected.year || parsed.detected.month || parsed.detected.kind) {
      var bits = [];
      if (parsed.detected.year) bits.push(parsed.detected.year + '년');
      if (parsed.detected.month) bits.push(parsed.detected.month + '월');
      if (parsed.detected.kind) bits.push(excelKindLabel(parsed.detected.kind));
      ex.hint = '제목에서 ' + bits.join(' · ') + '을(를) 찾아 자동으로 맞췄습니다.';
    }
    var pv = excelPreviewData(parsed, state.assignments, ex.kind);
    ex.preview = pv;
    if (!pv.rows.length && !pv.errors.length) ex.error = '표에서 날짜와 이름을 찾지 못했습니다. 엑셀에서 복사한 탭 구분 표인지 확인해 주세요.';
    else if (!pv.rows.length && pv.errors.length) ex.error = '날짜를 해석하지 못했습니다. 아래 오류를 확인해 주세요.';
    render({ keepScroll: true });
  }
  function excelApply() {
    var ex = excelReadForm();
    excelResetMessages(ex);
    var text = String(ex.text || '').trim();
    if (!text) { toast('붙여넣은 내용이 없습니다.', 'err'); return Promise.resolve(); }
    var parsed = excelParse(text, { year: ex.year, month: ex.month, kind: ex.kind });
    if (parsed.detected.year) ex.year = parsed.detected.year;
    if (parsed.detected.month) ex.month = parsed.detected.month;
    if (parsed.detected.kind) ex.kind = parsed.detected.kind;
    var kind = ex.kind;
    // 다른 기기에서 바뀐 내용을 지우지 않도록 저장소의 최신 임명표를 다시 읽어 병합한다.
    return store.listAssignments().then(function (fresh) {
      var pv = excelPreviewData(parsed, fresh, kind);
      var targets = pv.rows.filter(function (r) { return r.status === 'new' || r.status === 'overwrite'; });
      if (!targets.length) {
        ex.preview = pv;
        if (pv.errors.length && !pv.rows.length) ex.error = '적용할 수 있는 항목이 없습니다. 오류를 확인해 주세요.';
        else ex.notice = '적용할 변경이 없습니다.';
        render({ keepScroll: true });
        return null;
      }
      var byDate = {};
      fresh.forEach(function (a) { byDate[a.date] = a; });
      var saveMap = {};
      targets.forEach(function (r) {
        var merged = excelMergeAssignment(byDate[r.item.date] || null, r.item, kind);
        byDate[r.item.date] = merged; saveMap[r.item.date] = merged;
      });
      var saves = Object.keys(saveMap).sort().map(function (k) { return saveMap[k]; });
      return store.saveAssignmentsMany(saves).then(function () {
        var nNew = pv.counts['new'], nOver = pv.counts.overwrite;
        ex.preview = null; ex.text = ''; ex.hint = '';
        ex.notice = saves.length + '건을 저장했습니다. (신규 ' + nNew + '건 · 기존 덮어쓰기 ' + nOver + '건)' +
          (pv.errors.length ? ' 오류 ' + pv.errors.length + '건은 건너뛰었습니다.' : '');
        toast(saves.length + '건을 저장했습니다.', 'ok');
        return reloadAssignments();
      });
    }).then(function () { render({ keepScroll: true }); }).catch(function (e) { toast('저장하지 못했습니다: ' + (e.message || e), 'err'); });
  }

  /* =========================================================================
   * 21. 이벤트 처리 (위임)
   * ========================================================================= */
  // v1.8.3: 이동 마이크 임명만 있는 사람은 임명표 탭 기본값을 'mic'로, 양쪽 다 있거나 기타면 'av'로
  function defaultTableKindForUser() {
    if (!state.user || !state.assignments || !state.assignments.length) return 'av';
    var name = state.user.name;
    var hasAv = false, hasMic = false;
    for (var i = 0; i < state.assignments.length; i++) {
      var d = dutiesOf(state.assignments[i], name);
      if (d.indexOf('audio') !== -1 || d.indexOf('video') !== -1) hasAv = true;
      if (d.indexOf('mic1') !== -1 || d.indexOf('mic2') !== -1) hasMic = true;
      if (hasAv) return 'av';
    }
    return hasMic ? 'mic' : 'av';
  }

  function setTab(tab) {
    if (tab === 'admin' && state.user.role !== 'admin') return;
    var resolved = resolveTab(tab);
    if (!resolved) return;
    try { if (navigator.vibrate) navigator.vibrate(10); } catch (e) {}
    if (resolved === 'table' && !state._userPickedTableKind) {
      state.tableKind = defaultTableKindForUser();
    }
    if (state.showNotifCoach) {
      if (resolved === 'notify' && !pushEnabledForUser()) state.highlightEnablePush = true;
      state.showNotifCoach = false;
    }
    state._tabSlideFrom = tabIndexFor(state.tab);
    state.tab = resolved;
    if (tab === 'account' && resolved === 'admin') state.accountAnchor = true;
    safeScrollTo(0);
    var after = (state.tab === 'admin') ? loadAdminData() : Promise.resolve();
    after.then(function () { render(); });
  }

  function handleClick(ev) {
    var el = ev.target && ev.target.closest ? ev.target.closest('[data-action]') : null;
    if (!el) {
      var backdrop = ev.target && ev.target.closest ? ev.target.closest('[data-modal-backdrop]') : null;
      if (backdrop && ev.target === backdrop) { if (helpModal || helpRespond) { helpModal = null; helpRespond = null; } resolveConfirm(false); }
      return;
    }
    var action = el.getAttribute('data-action');
    if (action === 'go-notify-coach') { setTab('notify'); return; }
    if (action === 'tab') {
      if (state._lastTouchTabAt && Date.now() - state._lastTouchTabAt < 400) return;
      setTab(el.getAttribute('data-tab')); return;
    }
    if (action === 'auth-view') {
      var nextView = el.getAttribute('data-view') || 'login';
      if (nextView === state.authView) return;
      try { if (navigator.vibrate) navigator.vibrate(10); } catch (e) {}
      if ((state.authView === 'login' || state.authView === 'register') && (nextView === 'login' || nextView === 'register')) {
        state._authSlideFrom = state.authView === 'register' ? 1 : 0;
      }
      state.authView = nextView;
      render();
      var first = document.querySelector('#login-name, #reg-name');
      if (first && first.focus) { try { first.focus(); } catch (e) {} }
      return;
    }
    if (action === 'logout') { logout(); return; }
    if (action === 'set-theme') { setThemePreference(el.getAttribute('data-theme-value')); return; }
    if (action === 'table-month') {
      state.tableMonth = el.getAttribute('data-month');
      render();
      return;
    }
    if (action === 'admin-toggle-month') {
      // v1.5.4: 관리자 > 임명표 관리 — 월별 헤더를 누르면 그 달의 날짜 명단을 접거나 펼친다.
      var openMonth = el.getAttribute('data-month');
      if (openMonth) {
        if (state.adminOpenMonths[openMonth]) delete state.adminOpenMonths[openMonth];
        else state.adminOpenMonths[openMonth] = true;
        render({ keepScroll: true });
      }
      return;
    }
    if (action === 'table-sub') {
      var nextKind = el.getAttribute('data-sub') === 'mic' ? 'mic' : 'av';
      if (nextKind === state.tableKind) return;
      try { if (navigator.vibrate) navigator.vibrate(10); } catch (e) {}
      state._segSlideFrom = state.tableKind === 'mic' ? 1 : 0;
      state._userPickedTableKind = true;
      state.tableKind = nextKind;
      writeTableKind(state.tableKind);
      render();
      return;
    }
    if (action === 'table-filter-me') {
      state.tableFilter = (state.tableFilter === state.user.name) ? '' : state.user.name;
      render({ keepScroll: true });
      return;
    }
    // v2.0.0: Help 요청 열기 · 닫기 · 사유 선택
    if (action === 'help-open') {
      openHelpRequestModal(el.getAttribute('data-source'), el.getAttribute('data-id'), el.getAttribute('data-duty'));
      return;
    }
    if (action === 'help-close') { closeHelpModal(); return; }
    // v2.1.0: Help 응답 모달 — 거부(로컬 기록만) / 수락(트랜잭션)
    if (action === 'help-decline') { declineHelpRespond(); return; }
    if (action === 'help-cancel') {
      if (!helpModal || !helpModal.existing || helpModal.submitting) return;
      if (helpModal.existing.status === 'accepted') { renderHelpModal(); return; } // 수락된 요청은 취소 불가
      var cancelId = helpModal.existing.id;
      helpModal.submitting = true;
      renderHelpModal();
      var cancelSnap = helpModal;
      store.deleteHelpRequest(cancelId).then(function () {
        state.helpRequests = (state.helpRequests || []).filter(function (x) { return x && x.id !== cancelId; });
        if (helpModal === cancelSnap) { helpModal = null; closeModalSilent(); }
        toast('Help를 취소했습니다.', 'ok');
        render();
      }).catch(function (e) {
        console.warn('Help 요청 취소 실패', e);
        if (helpModal === cancelSnap) { helpModal.submitting = false; renderHelpModal(); }
        toast('요청 취소에 실패했습니다.', 'err');
      });
      return;
    }
    if (action === 'help-reason') {
      if (!helpModal) return;
      var customEl = document.getElementById('help-custom-reason');
      if (customEl) helpModal.customReason = customEl.value;
      helpModal.reason = el.getAttribute('data-reason') || '';
      renderHelpModal();
      return;
    }
    // v1.5.5: 캐시 화면을 먼저 보여 주는 중 — 서버 연결이 끝나기 전에는 서버가 필요한 동작을 잠시 미룹니다.
    if (!store) { toast('서버에 연결 중입니다. 잠시 후 다시 눌러 주세요.', 'err'); return; }
    if (action === 'enable-push') { enablePush(); return; }
    if (action === 'send-test') { sendTestNotification(); return; }
    if (action === 'modal-cancel') { resolveConfirm(false); return; }
    if (action === 'modal-confirm') { resolveConfirm(true); return; }
    if (action === 'help-confirm') { submitHelpRequest(); return; }
    if (action === 'help-accept') { acceptHelpRespond(); return; }
    if (action === 'retry-boot') { location.reload(); return; }

    // ---- 관리자 ----
    if (state.user && state.user.role === 'admin') {
      var name = el.getAttribute('data-name');
      if (action === 'admin-approve') { adminApprove(name); return; }
      if (action === 'admin-reject') { adminReject(name); return; }
      if (action === 'admin-revoke') { adminRevoke(name); return; }
      if (action === 'admin-delete-user') { adminDeleteUser(name); return; }
      if (action === 'admin-reset-pw') { adminResetPasswordModal(name); return; }
      if (action === 'admin-grant-role') { adminSetRole(name, 'admin'); return; }
      if (action === 'admin-revoke-role') { adminSetRole(name, 'member'); return; }
      if (action === 'admin-preregister') { adminPreregister([name]); return; }
      if (action === 'admin-preregister-all') {
        var byName = {};
        (state.users || []).forEach(function (u) { byName[u.name] = u; });
        var missingMembers = (SEED.members || []).filter(function (n) { return !byName[n]; });
        adminPreregister(missingMembers);
        return;
      }
      if (action === 'admin-add-assignment') { assignmentFormModal('add'); return; }
      if (action === 'admin-edit-assignment') { assignmentFormModal('edit', el.getAttribute('data-id')); return; }
      if (action === 'admin-delete-assignment') { adminDeleteAssignment(el.getAttribute('data-id')); return; }
      if (action === 'admin-delete-month') { adminDeleteMonth(el.getAttribute('data-month')); return; }
      // v1.5.0: 엑셀 일괄 등록
      if (action === 'excel-toggle') { excelToggle(); return; }
      if (action === 'excel-kind') { excelSetKind(el.getAttribute('data-kind')); return; }
      if (action === 'excel-clear') { excelClear(); return; }
      if (action === 'excel-preview') { excelDoPreview(); return; }
      if (action === 'excel-apply') { excelApply(); return; }
      if (action === 'admin-refresh-logs') {
        loadAdminData().then(function () { toast('새로 불러왔습니다.'); render({ keepScroll: true }); });
        return;
      }
      if (action === 'copy-link') { copyShareLink(); return; }
    }
  }

  function handleSubmit(ev) {
    var form = ev.target && ev.target.closest ? ev.target.closest('form[data-form]') : null;
    if (!form) return;
    ev.preventDefault();
    var kind = form.getAttribute('data-form');
    if (kind === 'login') { doLogin(form); return; }
    if (kind === 'register') { doRegister(form); return; }
    if (kind === 'change-password') { submitChangePassword(form); return; }
    if (kind === 'reset-password') { submitResetPassword(form); return; }
    if (kind === 'assignment-form') { submitAssignmentForm(form); return; }
  }

  function handleChange(ev) {
    var el = ev.target && ev.target.closest ? ev.target.closest('[data-change]') : null;
    if (!el) return;
    var kind = el.getAttribute('data-change');
    if (kind === 'notify-setting') {
      saveNotifySetting(el.getAttribute('data-key'), el.checked);
      return;
    }
    if (kind === 'help-request-enabled') {
      setHelpRequestEnabled(el.checked);
      return;
    }
    if (kind === 'table-filter') {
      state.tableFilter = el.value || '';
      render({ keepScroll: true });
      return;
    }
    if (kind === 'excel-year' || kind === 'excel-month') {
      var ex = excelReadForm();
      var val = Number(el.value);
      if (kind === 'excel-year' && val >= 2000 && val <= 2100) ex.year = val;
      if (kind === 'excel-month' && val >= 1 && val <= 12) ex.month = val;
      ex.preview = null;
      excelResetMessages(ex);
      render({ keepScroll: true });
      return;
    }
    if (kind === 'assignment-date') {
      var form = el.closest('form');
      if (!form || form.getAttribute('data-mode') !== 'add') return;
      var date = el.value;
      if (!isValidDateStr(date)) return;
      var dow = dowOfDate(date);
      var daySel = form.querySelector('[name="dayType"]');
      if (daySel) daySel.value = dow;
      var slot = (SEED.slots || {})[dow];
      if (slot) {
        var st = form.querySelector('[name="startTime"]');
        var at = form.querySelector('[name="arrivalTime"]');
        if (st) st.value = slot.startTime;
        if (at) at.value = slot.arrivalTime;
      }
    }
  }

  // v1.5.0: 입력 중에도 엑셀 붙여넣기 내용을 상태에 보관 (다시 그릴 때 유지)
  // v1.7.3: 로그인 아이디에 완성형 한글 3글자 입력이 끝나면 비밀번호 칸으로 자동 이동
  // v1.7.5: 신규 등록 요청의 이름(3글자) → 비밀번호(4자 이상, 입력 멈춤 1초) → 비밀번호 확인 자동 이동
  var regPwTimer = null;
  var nameJumpTimer = null;
  function scheduleNameAdvance(input, ev) {
    if (nameJumpTimer) { clearTimeout(nameJumpTimer); nameJumpTimer = null; }
    if (!input) return;
    var val = (input.value || '').trim();
    if (val.length < 3) { delete input.dataset.autoJumped; return; }
    if (input.dataset.autoJumped === '1') return;
    if (/^[가-힣]{3}$/.test(val)) {
      var snap = val;
      nameJumpTimer = setTimeout(function () {
        nameJumpTimer = null;
        if (document.activeElement === input && (input.value || '').trim() === snap) {
          maybeAdvanceLoginPw(input, ev);
        }
      }, 800);
    }
  }
  function maybeAdvanceLoginPw(input, ev) {
    if (!input) return;
    var nextId = input.id === 'login-name' ? 'login-pw' : (input.id === 'reg-name' ? 'reg-pw' : '');
    if (!nextId) return;
    var val = (input.value || '').trim();
    if (val.length < 3) { delete input.dataset.autoJumped; return; }
    if (input.dataset.autoJumped === '1') return;
    if (ev && ev.inputType && ev.inputType.indexOf('delete') === 0) return;
    if (!/^[가-힣]{3}$/.test(val)) return;
    var pw = document.getElementById(nextId);
    if (!pw || pw.value) return;
    input.dataset.autoJumped = '1';
    try { pw.focus(); } catch (e) {}
  }

  function updatePasswordSubmitState(form) {
    if (!form) return;
    var cur = (form.elements.current && form.elements.current.value) || '';
    var nw = (form.elements.next && form.elements.next.value) || '';
    var nw2 = (form.elements.next2 && form.elements.next2.value) || '';
    var btn = form.querySelector('button[type="submit"]');
    if (!btn) return;
    var ready = cur.length > 0 && nw.length >= 4 && nw === nw2;
    btn.disabled = !ready;
    btn.classList.toggle('btn-primary', ready);
    btn.classList.toggle('btn-secondary', !ready);
  }

  function handleInput(ev) {
    var t = ev.target;
    if (!t) return;
    if (t.id === 'excel-text') { excelState().text = t.value; return; }
    if (t.id === 'help-custom-reason') { if (helpModal) helpModal.customReason = t.value; return; }
    if (t.id === 'cp-current' || t.id === 'cp-new' || t.id === 'cp-new2' ||
        t.id === 'ap-current' || t.id === 'ap-new' || t.id === 'ap-new2') {
      updatePasswordSubmitState(t.form);
      return;
    }
    if (t.id === 'login-name' || t.id === 'reg-name') {
      if (nameJumpTimer) { clearTimeout(nameJumpTimer); nameJumpTimer = null; }
      if (!ev.isComposing) scheduleNameAdvance(t, ev);
      return;
    }
    if (t.id === 'reg-pw' || t.id === 'reg-pw2') {
      var pwEl = document.getElementById('reg-pw');
      var pw2El = document.getElementById('reg-pw2');
      var wrap = document.getElementById('reg-pw2-wrap');
      if (wrap && pwEl && pw2El) {
        var matched = pwEl.value.length >= 4 && pwEl.value === pw2El.value;
        wrap.classList.toggle('is-match', matched);
      }
    }
    if (t.id === 'reg-pw') {
      if (regPwTimer) { clearTimeout(regPwTimer); regPwTimer = null; }
      var pv = t.value || '';
      if (pv.length < 4) { delete t.dataset.autoJumped; return; }
      if (ev && ev.inputType && ev.inputType.indexOf('delete') === 0) return;
      if (t.dataset.autoJumped === '1') return;
      regPwTimer = setTimeout(function () {
        regPwTimer = null;
        if (document.activeElement !== t) return;
        if ((t.value || '').length < 4) return;
        var pw2 = document.getElementById('reg-pw2');
        if (!pw2 || pw2.value) return;
        t.dataset.autoJumped = '1';
        try { pw2.focus(); } catch (e) {}
      }, 1000);
    }
  }

  /* =========================================================================
   * 22. 부팅
   * ========================================================================= */
  function isFirebaseConfigReady(cfg) {
    if (!cfg || typeof cfg !== 'object') return false;
    if (!cfg.apiKey || !cfg.projectId || !cfg.appId) return false;
    if (/YOUR_|PLACEHOLDER/i.test(String(cfg.apiKey)) || /YOUR_|PLACEHOLDER/i.test(String(cfg.projectId))) return false;
    return true;
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return Promise.resolve(null);
    if (!/^https?:$/.test(location.protocol)) return Promise.resolve(null);
    return navigator.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' }).then(function (reg) {
      state.swReg = reg;
      return reg;
    }).catch(function (e) {
      console.warn('서비스 워커 등록 실패', e);
      return null;
    });
  }

  /* v1.5.5: 첫 방문에서도 Firebase SDK 3개를 서비스 워커 캐시(cda-sdk-10.12.2)에 담아 두어
   *         두 번째 접속부터는 네트워크를 기다리지 않고 바로 꺼내 쓰게 합니다.
   *         (서비스 워커가 페이지를 제어한 뒤에만 캐시에 들어가므로 controllerchange 에서도 다시 시도) */
  var sdkWarmed = false;
  function warmSdkCache() {
    if (sdkWarmed || MODE !== 'firebase') return;
    if (typeof navigator === 'undefined' || !navigator.serviceWorker || typeof fetch !== 'function') return;
    if (!navigator.serviceWorker.controller) return; // 아직 SW 가 페이지를 제어하지 않으면 다음 기회에
    sdkWarmed = true;
    ['firebase-app-compat.js', 'firebase-firestore-compat.js', 'firebase-messaging-compat.js'].forEach(function (name) {
      try { fetch(FIREBASE_SDK + name, { mode: 'no-cors' }).catch(function () {}); } catch (e) {}
    });
  }

  function initStore() {
    var cfg = window.FIREBASE_CONFIG;
    if (!isFirebaseConfigReady(cfg)) {
      MODE = 'local';
      return Promise.resolve(new LocalStore());
    }
    return loadScript(FIREBASE_SDK + 'firebase-app-compat.js').then(function () {
      // v1.5.5: app 이 준비되면 firestore(첫 화면에 필요)와 messaging(알림 — 뒤에서 쓸 것)을
      //          병렬로 받기 시작합니다. messaging 은 기다리지 않으므로 로그인 화면이 먼저 뜹니다.
      if (typeof firebase !== 'undefined' && typeof firebase.initializeApp === 'function' && (!firebase.apps || !firebase.apps.length)) {
        firebase.initializeApp(cfg);
      }
      var firestoreP = loadScript(FIREBASE_SDK + 'firebase-firestore-compat.js');
      ensureMessagingSdk().catch(function () {}); // 병렬 다운로드 시작 (실패해도 무시 — 알림을 켜거나 로그인한 뒤 다시 시도)
      return firestoreP;
    }).then(function () {
      if (typeof firebase === 'undefined') throw new Error('Firebase SDK를 불러오지 못했습니다.');
      if (!firebase.apps || !firebase.apps.length) firebase.initializeApp(cfg);
      var db = firebase.firestore();
      return db.enablePersistence({ synchronizeTabs: true }).catch(function () { return null; }).then(function () { return db; });
    }).then(function (db) {
      FIREBASE_CFG = cfg;
      MODE = 'firebase';
      return new FirebaseStore(db);
    });
  }

  function restoreSession(opts) {
    opts = opts || {};
    var sess = readSession();
    if (!sess || !sess.name) { clearCache(); return Promise.resolve(); }
    return store.getUser(sess.name).then(function (user) {
      if (user && user.status === 'approved' && user.passwordHash && String(user.passwordHash).slice(0, 12) === sess.pwTag) {
        return startSession(user, { silent: true, fromCache: !!opts.fromCache, prevSig: opts.prevSig || null });
      }
      // 세션이 더 이상 유효하지 않음(비밀번호 변경 · 승인 취소 · 삭제 등) → 세션 · 캐시 정리 후 로그인 화면
      resetSessionState();
      render();
      return null;
    });
  }

  var backendConnecting = false;
  var reconnectTimer = null;
  var reconnectAttempts = 0;

  // v1.5.5: Firebase Hosting(또는 설정의 authDomain)으로 서빙 중인지 판단 — 배포된 앱에서만 오류 화면을 보입니다.
  function isFirebaseHostedOrigin(cfg) {
    try {
      var h = String(location.hostname || '').toLowerCase();
      if (!h) return false;
      var pid = String((cfg && cfg.projectId) || '').toLowerCase();
      var ad = String((cfg && cfg.authDomain) || '').toLowerCase();
      return (!!pid && (h === pid + '.web.app' || h === pid + '.firebaseapp.com')) || (!!ad && h === ad);
    } catch (e) { return false; }
  }

  // v1.5.5: Firebase 설정은 있지만 SDK·Firestore 에 닿지 못하는 미리보기 환경
  //         (예: 네트워크가 막힌 미니앱 화면)에서는 오류 화면 대신 로컬 테스트 모드로 엽니다.
  function bootLocalPreview() {
    MODE = 'local';
    FIREBASE_CFG = null;
    clearCache();
    store = new LocalStore();
    return store.init().then(function () {
      return reloadAssignments();
    }).then(function () {
      return reloadConfig();
    }).then(function () {
      return restoreSession({});
    }).then(function () {
      if (!state.user) render();
    }).catch(function (err) {
      console.error('로컬 미리보기 부팅 실패', err);
      renderBootError(err);
    });
  }

  function connectBackend(fromCache, prevSig) {
    if (backendConnecting) return Promise.resolve();
    backendConnecting = true;
    var initP = initStore();
    if (!isFirebaseHostedOrigin(window.FIREBASE_CONFIG)) {
      // v1.5.5: 미리보기(미니앱)처럼 네트워크가 막힌 곳에서 스크립트 응답이 아예 없을 때도
      //         오래 기다리지 않고 로컬 테스트 모드로 대체할 수 있게 시간 제한을 둘니다.
      initP = Promise.race([initP, new Promise(function (_, reject) {
        setTimeout(function () { reject(new Error('Firebase SDK 응답 시간 초과')); }, 4000);
      })]);
    }
    return initP.then(function (s) {
      store = s;
      MODE = s.mode;
      try { localStorage.setItem('cda_last_mode', MODE); } catch (e) {}
      if (MODE !== 'firebase') clearCache(); // 로컬 테스트 모드에서는 캐시를 쓰지 않습니다
      return store.init();
    }).then(function () {
      return reloadAssignments();
    }).then(function () {
      return reloadConfig();
    }).then(function () {
      return restoreSession({ fromCache: fromCache, prevSig: prevSig });
    }).then(function () {
      backendConnecting = false;
      reconnectAttempts = 0;
      if (!state.user) render();
      warmSdkCache(); // v1.5.5: 다음 방문을 위해 SDK 3개를 SW 캐시에 담아 둠
    }).catch(function (e) {
      backendConnecting = false;
      console.error('부팅 실패', e);
      if (fromCache && state.user) {
        // v1.5.5: 캐시로 이미 화면을 보여 주고 있으므로 화면을 지우지 않고 잠시 뒤 다시 연결합니다.
        if (!reconnectTimer && reconnectAttempts < 6) {
          reconnectAttempts++;
          reconnectTimer = setTimeout(function () { reconnectTimer = null; connectBackend(true, prevSig); }, 3000);
        }
        return;
      }
      if (!isFirebaseHostedOrigin(window.FIREBASE_CONFIG)) {
        bootLocalPreview();
        return;
      }
      renderBootError(e);
    });
  }

  function boot() {
    applyTheme(readStoredTheme());
    try {
      // 시스템 테마가 바뀌면: '시스템' 설정 중일 때만 메타 theme-color·data-theme를 따라 갱신
      var themeMq = window.matchMedia('(prefers-color-scheme: dark)');
      var onThemeScheme = function () { if (readStoredTheme() === 'system') applyTheme('system'); };
      if (themeMq.addEventListener) themeMq.addEventListener('change', onThemeScheme);
      else if (themeMq.addListener) themeMq.addListener(onThemeScheme);
    } catch (e) {}
    document.addEventListener('click', handleClick);
    // v1.8.7: iOS 관성 스크롤 중 click이 씹혀도 하단 탭바를 누르면 즉시 전환
    var tabTouch = null;
    document.addEventListener('touchstart', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('.tabbar button[data-action="tab"]') : null;
      if (!btn || !ev.touches || ev.touches.length !== 1) { tabTouch = null; return; }
      var t0 = ev.touches[0];
      tabTouch = { btn: btn, tab: btn.getAttribute('data-tab'), x: t0.clientX, y: t0.clientY, ts: Date.now() };
    }, { passive: true });
    document.addEventListener('touchend', function (ev) {
      if (!tabTouch || !ev.changedTouches || !ev.changedTouches.length) return;
      var info = tabTouch; tabTouch = null;
      var t1 = ev.changedTouches[0];
      if (Math.hypot(t1.clientX - info.x, t1.clientY - info.y) > 10) return;
      if (Date.now() - info.ts > 450) return;
      if (!info.tab || info.tab === state.tab) return;
      ev.preventDefault();
      state._lastTouchTabAt = Date.now();
      setTab(info.tab);
    }, { passive: false });
    document.addEventListener('submit', handleSubmit);
    document.addEventListener('change', handleChange);
    document.addEventListener('input', handleInput);
    document.addEventListener('compositionend', function (ev) {
      if (ev.target && (ev.target.id === 'login-name' || ev.target.id === 'reg-name')) scheduleNameAdvance(ev.target, ev);
    });
    if ('serviceWorker' in navigator) {
      try { navigator.serviceWorker.addEventListener('message', handleSwMessage); } catch (e) {}
      try { navigator.serviceWorker.addEventListener('controllerchange', warmSdkCache); } catch (e) {}
    }
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible' || !state.user) return;
      if (document.getElementById('modal-root') && document.getElementById('modal-root').innerHTML) return;
      // v1.5.5: Firebase 실시간 구독이 살아 있으면 굳이 다시 읽지 않습니다 (구독이 없을 때만 새로고침)
      if (MODE === 'firebase' && realtime.active) return;
      if (!store) return;
      reloadAssignments().then(function () {
        return Promise.all([reloadConfig(), reloadHelpRequests(), state.user.role === 'admin' ? loadAdminData() : null]);
      }).then(function () { render({ keepScroll: true }); }).catch(function () {});
    });

    // v1.5.5: 캐시가 있으면 Firebase SDK 로드 · Firestore 응답을 기다리지 않고 먼저 화면을 그립니다.
    var fromCache = false;
    try { fromCache = tryRestoreFromCache(); } catch (e) { console.warn('캐시 복원 실패', e); fromCache = false; }
    var cacheSig = fromCache ? snapshotSignature() : null; // 캐시로 그린 화면의 내용 (다를 때만 다시 그림)
    // 서비스 워커 등록은 백그라운드로 — 첫 화면 · 부팅을 막지 않습니다.
    registerServiceWorker();
    return connectBackend(fromCache, cacheSig);
  }

  /* 테스트/검증용으로 순수 함수 일부를 노출 (앱 동작에는 영향 없음) */
  window.__dutyCore = {
    kstToMs: kstToMs, kstParts: kstParts, kstDateOfMs: kstDateOfMs, hhmmOfMs: hhmmOfMs,
    shiftDate: shiftDate, dateDiffDays: dateDiffDays, dowOfDate: dowOfDate, dateLabel: dateLabel, time12: time12,
    normalizeSettings: normalizeSettings, dutiesOf: dutiesOf, triggersFor: triggersFor, triggerKey: triggerKey, triggerStamp: triggerStamp,
    buildMessage: buildMessage, upcomingNotificationsForUser: upcomingNotificationsForUser,
    sha256Hex: sha256Hex, sha256Fallback: sha256Fallback, hashPassword: hashPassword,
    NOTIFY_ORDER: NOTIFY_ORDER, NOTIFY_TYPES: NOTIFY_TYPES, GRACE_MS: GRACE_MS, APP_VERSION: APP_VERSION,
    THEME_KEY: THEME_KEY, readStoredTheme: readStoredTheme, effectiveTheme: effectiveTheme, applyTheme: applyTheme,
    excelParse: excelParse, excelPreviewData: excelPreviewData,
    helpReasonsFor: helpReasonsFor, isWeekendAssignment: isWeekendAssignment, helpRequestEnabled: helpRequestEnabled,
    helpReasonText: helpReasonText, helpTriggerUrl: helpTriggerUrl,
    helpRequestPhrase: helpRequestPhrase, helpButtonState: helpButtonState,
    openHelpRespondModal: openHelpRespondModal, realtimeApplyHelpRequests: realtimeApplyHelpRequests,
    showHelpLiveBanner: showHelpLiveBanner, closeHelpLiveBanner: closeHelpLiveBanner,
    acceptHelpRespond: acceptHelpRespond, declineHelpRespond: declineHelpRespond,
    HELP_DECLINED_KEY: HELP_DECLINED_KEY,
    HELP_WEEKDAY_REASONS: HELP_WEEKDAY_REASONS, HELP_WEEKEND_REASONS: HELP_WEEKEND_REASONS, HELP_UPCOMING_REASONS: HELP_UPCOMING_REASONS,
    CACHE_KEY: CACHE_KEY, readCache: readCache, clearCache: clearCache, saveCacheNow: saveCacheNow,
    tryRestoreFromCache: tryRestoreFromCache, ensureRealtime: ensureRealtime, stopRealtime: stopRealtime,
    snapshotSignature: snapshotSignature,
    getRealtime: function () { return realtime; },
    getState: function () { return state; },
    getStore: function () { return store; }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
