'use strict';

// Keeps a copy of the app on the device so it works offline. It only handles
// the files listed here; photos never pass through it.
//
// Updates need no version number. Each time the app opens, every file is
// compared with the website. If any changed, the whole new set is stored in
// NEXT, and it replaces CURRENT the next time the page loads. A page therefore
// never runs a mix of old and new files.
//
// When adding a file to the app, add it to this list.
const FILES = [
  './',
  'style.css',
  'images.js',
  'look.js',
  'controls.js',
  'gestures.js',
  'viewer.js',
  'app.js',
  'pwa.js',
  'heic.js',
  'vendor/libheif/libheif-bundle.js',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

// Other sites on the same github.io address share this storage, hence the prefix.
const CURRENT = 'dreamcore-current';
const NEXT = 'dreamcore-next';
const COMPLETE = new URL('complete', registration.scope).href; // stored last, once a set is whole

const urlOf = (file) => new URL(file, registration.scope).href;
const HOME = urlOf('./');
const URLS = new Set(FILES.map(urlOf));

// Storage changes take turns, so a set is never read while half written.
let turn = Promise.resolve();
function inTurn(job) {
  const result = turn.then(job);
  turn = result.catch(() => {});
  return result;
}

function sameBytes(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  return x.every((value, i) => value === y[i]);
}

// Downloads the latest files, and stores them if anything is new.
async function download() {
  const files = await Promise.all([...URLS].map(async (url) => {
    const response = await fetch(url, { cache: 'no-cache' }); // always asks the website
    if (!response.ok) throw new Error(`${response.status} for ${url}`);
    return { url, type: response.headers.get('content-type') || '', body: await response.arrayBuffer() };
  }));
  return inTurn(async () => {
    const current = await caches.open(CURRENT);
    let changed = false;
    for (const { url, body } of files) {
      const old = await current.match(url);
      if (!old || !sameBytes(await old.arrayBuffer(), body)) { changed = true; break; }
    }
    await caches.delete(NEXT);
    if (!changed) return false;
    const next = await caches.open(NEXT);
    for (const { url, type, body } of files) {
      await next.put(url, new Response(body, { headers: { 'content-type': type } }));
    }
    await next.put(COMPLETE, new Response(''));
    return true;
  });
}

// Switches to the newly downloaded set, if there is a whole one.
function useNext() {
  return inTurn(async () => {
    if (!(await caches.has(NEXT))) return;
    const next = await caches.open(NEXT);
    if (!(await next.match(COMPLETE))) return;
    const current = await caches.open(CURRENT);
    // If this is interrupted, NEXT is still there and it is done again.
    for (const url of URLS) {
      const response = await next.match(url);
      if (response) await current.put(url, response);
    }
    await caches.delete(NEXT);
  });
}

let checking = null;
function checkForUpdate() {
  checking ??= (async () => {
    try {
      if (!(await download())) return;
      for (const client of await self.clients.matchAll({ type: 'window' })) client.postMessage('update-ready');
    } catch (error) {
      console.info('Update check skipped:', error.message); // usually just offline
    } finally {
      checking = null;
    }
  })();
  return checking;
}

async function respond(request, url) {
  const saved = await (await caches.open(CURRENT)).match(url);
  return saved || fetch(request);
}

async function openPage(request) {
  try {
    await useNext();
  } catch (error) {
    console.warn('Could not switch to the new version:', error);
  }
  return respond(request, HOME);
}

self.addEventListener('install', (event) => {
  event.waitUntil(download().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // First visit: nothing to protect, so the files are ready right away.
    if (!(await (await caches.open(CURRENT)).match(HOME))) await useNext();
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = request.url.split(/[?#]/)[0].replace(/\/index\.html$/, '/');
  if (!URLS.has(url)) return;
  if (request.mode === 'navigate') {
    const page = openPage(request);
    event.respondWith(page);
    event.waitUntil(page.catch(() => {}).then(checkForUpdate));
  } else {
    event.respondWith(respond(request, url));
  }
});

self.addEventListener('message', (event) => {
  if (event.data === 'check') event.waitUntil(checkForUpdate());
});
