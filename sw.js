/*
 * 売るもの帳 — Service Worker
 * アプリ本体（HTML/CSS/JS/アイコン）をキャッシュしてオフラインで起動できるようにする。
 * データは IndexedDB にあるので、ここでは扱わない。
 * アプリを更新したら CACHE_VERSION を上げること（古いキャッシュは activate で削除）。
 */
const CACHE_VERSION = 'urumono-cho-v1.0.0';
// 起動に必須のファイル（1つでも取れなければインストール失敗にする）
const APP_SHELL = [
  './',
  './index.html',
  './style.css',
  './logic.js',
  './app.js',
  './manifest.json',
];
// 見た目用（取れなくてもオフライン起動は妨げない）
const OPTIONAL_ASSETS = [
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL)
        .then(() => Promise.all(OPTIONAL_ASSETS.map((url) => cache.add(url).catch(() => {})))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  // 画面遷移（HTML）：ネット優先、つながらなければキャッシュの index.html
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          const copy = res.clone();
          if (res.ok) caches.open(CACHE_VERSION).then((c) => c.put('./index.html', copy));
          return res;
        })
        .catch(() => caches.match('./index.html', { ignoreSearch: true })),
    );
    return;
  }

  // それ以外（CSS/JS/画像）：キャッシュ優先、なければネットから取得してキャッシュ
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cached) => cached || fetch(request).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE_VERSION).then((c) => c.put(request, copy));
      }
      return res;
    })),
  );
});
