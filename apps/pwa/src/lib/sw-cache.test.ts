// Service Worker Phase 4 — test the same classic script loaded by sw.js.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createContext, runInContext, runInNewContext } from 'node:vm';

interface StubResponse {
  ok: boolean;
  status: number;
  clone: () => StubResponse;
  body?: string;
}
interface StubCache {
  match: (req: string) => Promise<StubResponse | undefined>;
  put: (req: string, res: StubResponse) => Promise<void>;
}

function makeStubCache(seed: Record<string, StubResponse> = {}): StubCache {
  const store = new Map<string, StubResponse>(Object.entries(seed));
  return {
    match: async (req: string) => store.get(req),
    put: async (req: string, res: StubResponse) => {
      store.set(req, res);
    },
  };
}

function makeResponse(body: string, opts: { ok?: boolean; status?: number } = {}): StubResponse {
  const r: StubResponse = {
    ok: opts.ok ?? true,
    status: opts.status ?? 200,
    body,
    clone: () => r,
  };
  return r;
}

const runtime = 'runtime-cache';
const precache = 'precache';
const strategiesPath = new URL('../../public/sw-strategies.js', import.meta.url);
const source = readFileSync(strategiesPath, 'utf8');
const { cacheFirst, networkFirstWithOfflineFallback } = runInNewContext(
  `${source}\n({ cacheFirst, networkFirstWithOfflineFallback })`,
  { Response },
) as {
  cacheFirst: (
    request: string,
    caches: { open: (name: string) => Promise<StubCache> },
    doFetch: (req: string) => Promise<StubResponse>,
    runtimeCache: string,
  ) => Promise<StubResponse>;
  networkFirstWithOfflineFallback: (
    request: string,
    caches: { open: (name: string) => Promise<StubCache> },
    doFetch: (req: string) => Promise<StubResponse>,
    runtimeCache: string,
    precacheName: string,
  ) => Promise<StubResponse>;
};

function cacheStorage(runtimeCache: StubCache, offlineCache = makeStubCache()) {
  return {
    open: async (name: string) => {
      if (name === runtime) return runtimeCache;
      if (name === precache) return offlineCache;
      throw new Error(`unexpected cache: ${name}`);
    },
  };
}

test('sw.js loads the tested strategies and routes static/navigation requests without changing passthrough', async () => {
  const handlers = new Map<string, (event: any) => void>();
  const cache = makeStubCache();
  const offline = makeStubCache({ '/app/offline.html': makeResponse('offline-shell') });
  const storage = {
    open: async (name: string) => {
      if (name.includes('precache')) return offline;
      return cache;
    },
  };
  const seenScripts: string[] = [];
  const context = createContext({
    Response,
    URL,
    fetch: async () => { throw new Error('offline'); },
    self: {
      caches: storage,
      location: { origin: 'https://example.test' },
      addEventListener: (name: string, handler: (event: any) => void) => handlers.set(name, handler),
    },
    importScripts: (name: string) => {
      seenScripts.push(name);
      runInContext(readFileSync(new URL(`../../public/${name}`, import.meta.url), 'utf8'), context);
    },
  });
  runInContext(readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8'), context);
  expect(seenScripts).toEqual(['sw-strategies.js']);
  const onFetch = handlers.get('fetch');
  expect(onFetch).toBeDefined();
  async function dispatch(path: string, method = 'GET', mode = 'no-cors', accept = '', origin = 'https://example.test') {
    let response: Promise<StubResponse | Response> | undefined;
    onFetch!({
      request: {
        url: `${origin}${path}`, method, mode,
        headers: { get: () => accept },
      },
      respondWith: (value: Promise<StubResponse | Response>) => { response = value; },
    });
    return response;
  }
  expect((await dispatch('/app/_next/static/x.js'))?.status).toBe(504);
  expect(await dispatch('/app/fonts/x.woff2')).toBeUndefined(); // no hash in the name: the browser's own cache asks whether it changed
  expect((await dispatch('/app/term', 'GET', 'navigate'))?.body).toBe('offline-shell');
  expect((await dispatch('/app/term', 'GET', 'no-cors', 'text/html'))?.body).toBe('offline-shell');
  expect(await dispatch('/v1/data')).toBeUndefined();
  expect(await dispatch('/app/term', 'PUT')).toBeUndefined();
  expect(await dispatch('/app/term', 'GET', 'navigate', '', 'https://other.test')).toBeUndefined();
  expect(await dispatch('/outside', 'GET', 'navigate')).toBeUndefined();
});

describe('cacheFirst', () => {
  test('keeps nothing of an answer from behind a sign-in', async () => {
    const cache = makeStubCache();
    const answer = { ...makeResponse('hq'), headers: { get: () => 'private, no-store' } };
    expect((await cacheFirst('/app/_next/static/x.js', cacheStorage(cache), async () => answer, runtime)).body).toBe('hq');
    expect(await cache.match('/app/_next/static/x.js')).toBeUndefined();
  });

  test('returns cached entry without calling fetch', async () => {
    const cache = makeStubCache({ '/app/_next/static/x.js': makeResponse('cached') });
    let fetchCalls = 0;
    const r = await cacheFirst('/app/_next/static/x.js', cacheStorage(cache), async () => {
      fetchCalls += 1;
      return makeResponse('fresh');
    }, runtime);
    expect(r.body).toBe('cached');
    expect(fetchCalls).toBe(0);
  });

  test('falls through to network on cache miss + populates cache', async () => {
    const cache = makeStubCache();
    const r = await cacheFirst('/app/_next/static/y.js', cacheStorage(cache), async () =>
      makeResponse('fresh'), runtime,
    );
    expect(r.body).toBe('fresh');
    const second = await cache.match('/app/_next/static/y.js');
    expect(second?.body).toBe('fresh');
  });

  test('does not cache non-OK responses', async () => {
    const cache = makeStubCache();
    await cacheFirst('/app/_next/static/missing.js', cacheStorage(cache), async () =>
      makeResponse('Not Found', { ok: false, status: 404 }), runtime,
    );
    const cached = await cache.match('/app/_next/static/missing.js');
    expect(cached).toBeUndefined();
  });

  test('returns 504 stub when fetch throws and cache is empty', async () => {
    const cache = makeStubCache();
    const r = await cacheFirst('/app/_next/static/z.js', cacheStorage(cache), async () => {
      throw new Error('offline');
    }, runtime);
    expect(r.ok).toBe(false);
    expect(r.status).toBe(504);
  });
});

describe('networkFirstWithOfflineFallback', () => {
  test('returns fresh response when network succeeds + populates runtime cache', async () => {
    const cache = makeStubCache();
    const r = await networkFirstWithOfflineFallback(
      '/app/term', cacheStorage(cache), async () => makeResponse('live'), runtime, precache,
    );
    expect(r.body).toBe('live');
    const cached = await cache.match('/app/term');
    expect(cached?.body).toBe('live');
  });

  test('falls back to runtime cache on network failure', async () => {
    const cache = makeStubCache({ '/app/term': makeResponse('stale') });
    const r = await networkFirstWithOfflineFallback(
      '/app/term', cacheStorage(cache), async () => { throw new Error('offline'); }, runtime, precache,
    );
    expect(r.body).toBe('stale');
  });

  test('falls back to precache offline.html when both fail', async () => {
    const cache = makeStubCache();
    const offline = makeStubCache({ '/app/offline.html': makeResponse('offline-shell') });
    const r = await networkFirstWithOfflineFallback(
      '/app/term', cacheStorage(cache, offline), async () => { throw new Error('offline'); }, runtime, precache,
    );
    expect(r.body).toBe('offline-shell');
  });

  test('returns 503 when network down, no cache, no offline shell', async () => {
    const cache = makeStubCache();
    const r = await networkFirstWithOfflineFallback(
      '/app/term', cacheStorage(cache), async () => { throw new Error('offline'); }, runtime, precache,
    );
    expect(r.ok).toBe(false);
    expect(r.status).toBe(503);
  });

  test('does NOT cache non-OK responses', async () => {
    const cache = makeStubCache();
    await networkFirstWithOfflineFallback(
      '/app/term', cacheStorage(cache), async () => makeResponse('500', { ok: false, status: 500 }), runtime, precache,
    );
    const cached = await cache.match('/app/term');
    expect(cached).toBeUndefined();
  });
});

describe('a page is shown although the storage refuses (PAGE-SHOWN-WITHOUT-STORAGE)', () => {
  /** The real sw.js with this storage; `online` = what the server answers. */
  function worker(storage: { get(): unknown }, online = true) {
    const handlers = new Map<string, (event: any) => void>();
    const self = {
      location: { origin: 'https://example.test' }, skipWaiting: async () => undefined, told: [] as Array<{ type: string; trouble: { times: number } }>,
      clients: { claimed: false, async claim() { this.claimed = true; }, matchAll: async () => [{ postMessage: (value: { type: string; trouble: { times: number } }) => { self.told.push(value); } }] },
      addEventListener: (name: string, handler: (event: any) => void) => handlers.set(name, handler),
    };
    Object.defineProperty(self, 'caches', storage);
    const context = createContext({
      Response, URL, self,
      fetch: async (req: { url: string }) => { if (!online) throw new Error('offline'); return makeResponse(`live ${new URL(req.url).pathname}`); },
      importScripts: (name: string) => { runInContext(readFileSync(new URL(`../../public/${name}`, import.meta.url), 'utf8'), context); },
    });
    runInContext(readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8'), context);
    const get = async (path: string, mode = 'no-cors') => {
      let answer: Promise<StubResponse> | undefined;
      handlers.get('fetch')!({ request: { url: `https://example.test${path}`, method: 'GET', mode, headers: { get: () => '' } }, respondWith: (value: Promise<StubResponse>) => { answer = value; } });
      return answer!;
    };
    const life = async (name: string) => { let done: Promise<unknown> | undefined; handlers.get(name)!({ waitUntil: (work: Promise<unknown>) => { done = work; } }); await done; };
    const trouble = () => { let said: unknown = 'nothing'; handlers.get('message')!({ data: 'elanous-storage-trouble', ports: [{ postMessage: (value: unknown) => { said = value; } }] }); return said as { reason: string; times: number } | null; };
    return { get, life, trouble, self };
  }
  const refusals: Record<string, { get(): unknown }> = {
    'it does not open (Windows, 12-26)': { get: () => ({ open: async () => { throw new Error('Unexpected internal error.'); }, keys: async () => { throw new Error('Unexpected internal error.'); } }) },
    'a private tab forbids it': { get: () => { throw new Error('The operation is insecure.'); } },
    'the browser has none': { get: () => undefined },
    'it opens but cannot be read': { get: () => ({ keys: async () => [], open: async () => ({ match: async () => { throw new Error('broken'); }, put: async () => { throw new Error('broken'); } }) }) },
  };
  for (const [name, storage] of Object.entries(refusals)) {
    test(`${name}: the page and its files still arrive`, async () => {
      const sw = worker(storage);
      await sw.life('install'); await sw.life('activate');
      expect(sw.self.clients.claimed).toBe(true);
      expect((await sw.get('/app/chat', 'navigate')).body).toBe('live /app/chat');
      expect((await sw.get('/app/_next/static/a.js')).body).toBe('live /app/_next/static/a.js');
      expect(sw.trouble()?.times).toBeGreaterThan(0);
      expect(sw.trouble()?.reason).toBeTruthy();
      expect(sw.self.told.map((one) => [one.type, one.trouble.times])).toEqual([['elanous-storage-trouble', 1]]); // an open page hears once
      expect((await worker(storage, false).get('/app/chat', 'navigate')).status).toBe(503);
    });
  }

  test('a storage that works is not reported', async () => {
    const cache = makeStubCache();
    const sw = worker({ get: () => ({ open: async () => cache, keys: async () => [] }) });
    await sw.get('/app/chat', 'navigate');
    expect(sw.trouble()).toBeNull();
  });
});
