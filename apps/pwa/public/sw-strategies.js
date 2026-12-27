// Classic service-worker script, loaded by sw.js via importScripts.
// Dependencies and cache names are supplied by the fetch handler.

// PAGE-SHOWN-WITHOUT-STORAGE — the browser's cache storage can refuse to open (12-26, a Windows PC: «Unexpected internal error»
// for a whole run of the app; private tabs may have none). It only makes the next visit faster, so a refusal never costs the
// person the page that did arrive. The last refusal is kept for the page to put in the log (register-sw.ts).
let storageFailure = null;
let onStorageFailure = null; // sw.js: tells the pages already open, once

async function withCache(caches, name, step) {
  try {
    return await step(await caches.open(name));
  } catch (error) {
    storageFailure = { reason: String(error).slice(0, 200), times: (storageFailure ? storageFailure.times : 0) + 1 };
    if (storageFailure.times === 1 && onStorageFailure) onStorageFailure(storageFailure);
    return undefined;
  }
}

/** What the page asks for: null while the storage works. */
function storageTrouble() { return storageFailure; }

async function keep(caches, name, request, response) {
  // Behind a sign-in (the HQ address): nothing stays on this computer.
  if (/\bprivate\b/.test((response.headers && response.headers.get('cache-control')) || '')) return;
  const copy = response.clone(); // taken before the page starts to read the answer
  // Don't cache opaque or partial responses: the callers keep only what came whole. A failed write is no news.
  await withCache(caches, name, (cache) => { cache.put(request, copy).catch(() => { /* swallow */ }); });
}

async function cacheFirst(request, caches, doFetch, runtimeCache) {
  const cached = await withCache(caches, runtimeCache, (cache) => cache.match(request));
  if (cached) return cached;
  let fresh;
  try {
    fresh = await doFetch(request);
  } catch (e) {
    // Cache miss + offline = give the user something. The runtime
    // cache may have a stale fingerprinted asset under a slightly
    // different query — best effort.
    return new Response('', { status: 504, statusText: 'offline + uncached' });
  }
  if (fresh.ok) await keep(caches, runtimeCache, request, fresh);
  return fresh;
}

async function networkFirstWithOfflineFallback(request, caches, doFetch, runtimeCache, precacheName) {
  let fresh;
  try {
    fresh = await doFetch(request);
  } catch {
    const cached = await withCache(caches, runtimeCache, (cache) => cache.match(request));
    if (cached) return cached;
    // Absolute last resort — the precached offline shell.
    const offline = await withCache(caches, precacheName, (cache) => cache.match('/app/offline.html'));
    if (offline) return offline;
    return new Response('Offline · daemon unreachable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }
  if (fresh.ok) await keep(caches, runtimeCache, request, fresh);
  return fresh;
}
