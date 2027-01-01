// Preserve a simulation's exact static build separately from mutable live files.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createObjectStore, strictLocalObjectHead, type StorageConfig } from '../../storage/object-store.js';
import { nexusRootDir } from '../paths.js';
import { appSourceSnapshotFileDigests, appSourceSnapshotObjectKey, createAppSourceSnapshot, restoreAppSourceSnapshot } from './app-source-snapshot.js';
import { loadNexusAppHost, type NexusAppHost } from './app-host.js';
import { loadPreviewLinkPolicy, previewListener, type AppListener } from './generated-app-publish.js';
import { acquireLockAsync } from '../../storage/file-lock.js';

export type PreviewAvailability = 'available' | 'unavailable' | 'unknown';
const previewStorageConfig = (root: string): StorageConfig => ({ provider: 'local', localDir: join(root, 'app-preview-objects'), bucket: '', publicBucket: '', prefix: '' });

/** Check retained metadata and object presence, not the live app. Opening revalidates the full snapshot. */
export function versionPreviewAvailability(slug: string, fingerprint: string, root = nexusRootDir()): PreviewAvailability {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug) || !/^[a-f0-9]{64}$/.test(fingerprint)) return 'unknown';
  let stored: string;
  try { stored = readFileSync(join(root, 'app-preview-snapshots', slug, fingerprint), 'utf8'); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'unavailable' : 'unknown'; }
  if (!/^[a-f0-9]{64}$/.test(stored)) return 'unknown';
  try { return strictLocalObjectHead(previewStorageConfig(root), appSourceSnapshotObjectKey(slug, fingerprint, stored)).exists ? 'available' : 'unavailable'; }
  catch { return 'unknown'; }
}

/** Called under the app source lock. A source fingerprint may not silently select two builds. */
export async function saveVersionPreviewSnapshot(slug: string, fingerprint: string, sourceRoot: string, root = nexusRootDir()): Promise<void> {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug) || !/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error('invalid preview identity');
  const directory = join(root, 'app-preview-snapshots', slug);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, fingerprint);
  const lock = await acquireLockAsync(`${path}.lock`, { breakDeadHolder: true });
  try {
    const objects = createObjectStore(previewStorageConfig(root));
    const saved = createAppSourceSnapshot({ appSlug: slug, deploymentId: fingerprint, sourceRoot,
      includeStaticExport: true, objectStore: objects, record: () => {} });
    if (!lock.stillHeld()) throw new Error('preview snapshot lock lost');
    try { writeFileSync(path, saved.fingerprint, { flag: 'wx', mode: 0o600 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || readFileSync(path, 'utf8') !== saved.fingerprint) throw error;
    }
  } finally { lock.release(); }
}

/** Verify a retained preview and return only source-file digests. */
export function versionPreviewFileDigests(slug: string, fingerprint: string, root = nexusRootDir()): Readonly<Record<string, string>> {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug) || !/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error('invalid preview identity');
  const stored = readFileSync(join(root, 'app-preview-snapshots', slug, fingerprint), 'utf8');
  if (!/^[a-f0-9]{64}$/.test(stored)) throw new Error('snapshot unavailable');
  const files = appSourceSnapshotFileDigests({ appSlug: slug, deploymentId: fingerprint, fingerprint: stored, objectStore: createObjectStore(previewStorageConfig(root)) });
  return Object.fromEntries(Object.entries(files).filter(([path]) => !path.startsWith('out/')));
}

export interface VersionPreviewOptions {
  /** Transport and clock seams are for isolated tests; the production transport binds a separate app origin. */
  readonly listen?: (host: NexusAppHost, slug: string) => Promise<AppListener>;
  readonly now?: () => number;
}

/** The listener owns one immutable app snapshot and a throwaway database, never the live mount. */
export function createVersionPreviewManager(root = nexusRootDir(), options: VersionPreviewOptions = {}) {
  const policy = loadPreviewLinkPolicy();
  const now = options.now ?? (() => Date.now());
  const entries = new Map<string, { slug: string; close: () => void }>();
  let pending = 0;
  const runningRoot = join(root, 'app-preview-running');
  mkdirSync(runningRoot, { recursive: true, mode: 0o700 });
  const processRoot = mkdtempSync(join(runningRoot, 'server-'));
  let stopped = false;
  return {
    async open(slug: string, fingerprint: string): Promise<{ previewUrl: string; expiresAt: string }> {
      if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug) || !/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error('invalid preview identity');
      const expectedFingerprint = readFileSync(join(root, 'app-preview-snapshots', slug, fingerprint), 'utf8');
      if (!/^[a-f0-9]{64}$/.test(expectedFingerprint)) throw new Error('snapshot unavailable');
      if (stopped) throw new Error('preview manager closed');
      const scratch = mkdtempSync(join(processRoot, 'preview-'));
      // A pathname capability prevents the listener's address alone granting preview access.
      const capability = randomBytes(32).toString('base64url');
      const cookieName = `elanous_preview_${createHash('sha256').update(slug).digest('hex').slice(0, 24)}`;
      let host: NexusAppHost | undefined;
      let listener: AppListener | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let closed = false;
      let hostClosed = false;
      let settled = false;
      const id = randomUUID();
      const closeHost = () => {
        if (!hostClosed && host) { hostClosed = true; host.close(); }
        rmSync(scratch, { recursive: true, force: true });
        if (stopped && entries.size === 0 && pending === 0) rmSync(processRoot, { recursive: true, force: true });
      };
      const close = () => {
        if (closed) return;
        closed = true;
        if (timer) clearTimeout(timer);
        entries.delete(id);
        listener?.stop();
        if (settled) closeHost();
      };
      entries.set(id, { slug, close });
      pending++;
      while (entries.size > policy.maxOpen) entries.values().next().value?.close();
      try {
        const objects = createObjectStore(previewStorageConfig(root));
        const restored = restoreAppSourceSnapshot({ appSlug: slug, deploymentId: fingerprint, sourceRoot: scratch,
          expectedFingerprint, includeStaticExport: true, objectStore: objects, record: () => {} });
        const apps = join(scratch, 'apps');
        mkdirSync(apps);
        cpSync(restored.nextBuildInput.sourcePath, join(apps, slug), { recursive: true });
        const loaded = loadNexusAppHost(apps, undefined, { dir: join(scratch, 'auth'), databaseDirectory: join(scratch, 'db'), key: randomBytes(32).toString('hex'), sessionTtlMs: policy.linkTtlMs, now });
        host = loaded.appHost;
        if (loaded.issues.length || !host.getManifest(slug)) throw new Error('snapshot unavailable');
        let sessionToken: string | undefined;
        let sessionExpires = Number.POSITIVE_INFINITY;
        try {
          const session = host.issueOwnerSession(slug, 'preview-owner');
          sessionToken = session.sessionToken;
          sessionExpires = Date.parse(session.expiresAt);
        }
        catch {
          const manifest = host.getManifest(slug);
          const roles = manifest?.roles as Record<string, { via?: string }> | undefined;
          if (roles?.public?.via !== 'public-read') {
            const invitation = host.issueInvitation(slug, 'preview-owner');
            const response = await host.handle(new Request(`http://${slug}.app.localhost/__auth/accept?token=${encodeURIComponent(invitation.token)}`, { headers: { host: `${slug}.app.localhost` } }));
            const cookie = response?.headers.get('set-cookie')?.split(';')[0];
            if (response?.status !== 303 || !cookie?.startsWith('__Host-app-session=')) throw new Error('snapshot authentication unavailable');
            sessionToken = cookie.slice('__Host-app-session='.length);
            sessionExpires = now() + policy.linkTtlMs;
          }
        }
        if (!Number.isFinite(sessionExpires) && sessionToken) throw new Error('invalid preview session expiry');
        const expires = Math.min(now() + policy.linkTtlMs, sessionExpires);
        const previewHost = new Proxy(host, { get(target, property, receiver) {
          if (property !== 'handle') return Reflect.get(target, property, receiver);
          return (request: Request) => {
            if (closed || now() >= expires) return Response.json({ error: 'preview-link-expired' }, { status: 410, headers: { 'cache-control': 'no-store' } });
            const url = new URL(request.url);
            const tokenPath = `/${capability}`;
            const hasCapability = (request.headers.get('cookie') ?? '').split(';').some(part => part.trim() === `${cookieName}=${capability}`);
            if (url.pathname === tokenPath && request.method === 'GET') {
              const body = `<!doctype html><meta name="referrer" content="no-referrer"><title>Opening preview</title><script>history.replaceState(null,'','/');location.replace('/');</script><p>Opening preview…</p>`;
              return new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
                'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
                'set-cookie': `${cookieName}=${capability}; Path=/; HttpOnly; SameSite=Strict` } });
            }
            if (!hasCapability) return new Response('Not Found', { status: 404, headers: { 'cache-control': 'no-store' } });
            const site = request.headers.get('sec-fetch-site');
            if (site && site !== 'same-origin' && site !== 'none') return new Response('Forbidden', { status: 403 });
            // Preview is a read-only screen snapshot: no RPC, invitations, or server actions.
            if ((request.method !== 'GET' && request.method !== 'HEAD') || url.pathname.startsWith('/__') || url.pathname.startsWith('/v1/')) {
              return new Response('Not Found', { status: 404, headers: { 'cache-control': 'no-store' } });
            }
            const forwarded = new Request(request);
            if (sessionToken) forwarded.headers.set('cookie', `__Host-app-session=${sessionToken}`);
            else forwarded.headers.delete('cookie');
            forwarded.headers.delete('authorization');
            return target.handle(forwarded);
          };
        } });
        for (const entry of [...entries.values()]) if (entry.slug === slug && entry.close !== close) entry.close();
        listener = await (options.listen ? options.listen(previewHost, slug) : previewListener(previewHost, slug, undefined, undefined, undefined, true));
        if (closed) { listener.stop(); listener = undefined; throw new Error('preview closed while starting'); }
        const endpoint = new URL(listener.url);
        if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash) throw new Error('invalid preview listener');
        timer = setTimeout(close, Math.max(0, expires + policy.expiredNoticeMs - now()));
        timer.unref();
        settled = true;
        return { previewUrl: new URL(`/${capability}`, endpoint).href, expiresAt: new Date(expires).toISOString() };
      } catch (error) { settled = true; close(); closeHost(); throw error; }
      finally {
        pending--;
        if (stopped && entries.size === 0 && pending === 0) rmSync(processRoot, { recursive: true, force: true });
      }
    },
    close() {
      stopped = true;
      for (const entry of [...entries.values()]) entry.close();
      if (pending === 0) rmSync(processRoot, { recursive: true, force: true });
    },
  };
}

const managers = new Map<string, ReturnType<typeof createVersionPreviewManager>>();
export function versionPreviewManager(root = nexusRootDir()) {
  let manager = managers.get(root);
  if (!manager) { manager = createVersionPreviewManager(root); managers.set(root, manager); }
  return manager;
}
export function closeVersionPreviewManager(root = nexusRootDir()): void {
  const manager = managers.get(root);
  managers.delete(root);
  manager?.close();
}
