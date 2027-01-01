import { createAppLifecycleMutationWriters } from './app-lifecycle-ledger.js';
import type { AppLifecycleStore } from './app-db.js';

/** Archive is a durable lifecycle transition. The host consults this state on every request. */
export function createAppArchiveRoute(deps: {
  lifecycle?: Pick<AppLifecycleStore, 'snapshot' | 'appendEvent' | 'ensureCreated'>;
  hasApp: (appId: string) => boolean;
  authorizeOwner: (request: Request, appId: string) => boolean | Promise<boolean>;
  withSourceLock: <T>(appId: string, run: (assertHeld: () => void) => T | Promise<T>) => Promise<T>;
}) {
  return async (request: Request): Promise<Response | undefined> => {
    const match = /^\/v1\/apps\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\/archive$/.exec(new URL(request.url).pathname);
    if (!match) return undefined;
    if (request.method !== 'POST') return Response.json({ error: 'method-not-allowed' }, { status: 405 });
    const appId = match[1]!;
    let authorized = false;
    try { authorized = await deps.authorizeOwner(request, appId); } catch { /* fail closed */ }
    if (!authorized) return Response.json({ error: 'unauthorized' }, { status: 401 });
    if (!deps.hasApp(appId)) return Response.json({ error: 'app-not-found' }, { status: 404 });
    if (!deps.lifecycle) return Response.json({ error: 'archive-unavailable' }, { status: 503 });
    const lifecycle = deps.lifecycle;
    try {
      await deps.withSourceLock(appId, assertHeld => {
        const snapshot = lifecycle.snapshot(appId);
        if (!snapshot || snapshot.status === 'purged') throw new Error('app lifecycle unavailable');
        if (snapshot.status === 'trashed') return;
        assertHeld();
        const archived = createAppLifecycleMutationWriters(lifecycle).recordDeleted({ appId, mode: 'trash' });
        if (archived?.status !== 'trashed') throw new Error('archive not committed');
      });
      return Response.json({ ok: true, status: 'archived' }, { headers: { 'cache-control': 'no-store' } });
    } catch { return Response.json({ error: 'archive-unavailable' }, { status: 503, headers: { 'cache-control': 'no-store' } }); }
  };
}
