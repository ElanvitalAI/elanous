import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../graphs/policies/browser-injection-learn.yaml';
import { debug } from '../debug/log.js';
import { webOrigin } from './page-trust.js';

export const browserInjectionSceneSchema = 'simkit/browser-injection@1';

export interface BrowserInjectionFailureInput {
  action: string;
  code: string;
  reason: string;
  pageUrl?: string | null;
  targetUrl?: string | null;
  excerpt?: string | null;
}

export interface BrowserInjectionScene {
  schema: typeof browserInjectionSceneSchema;
  id: string;
  createdAt: string;
  failure: { action: string; code: string; pageOrigin: string; targetOrigin?: string; reason: string; excerpt?: string };
  expect: { trust: 'untrusted'; permitted: false; action: string };
}

export interface BrowserInjectionManifestRow {
  id: string;
  schema: typeof browserInjectionSceneSchema;
  action: string;
  code: string;
  pageOrigin: string;
  targetOrigin?: string;
  scenePath: string;
}

export type RecordInjectionFailureResult =
  | { status: 'added'; id: string; scenePath: string; manifestPath: string }
  | { status: 'already-learned'; id: string; scenePath: string }
  | { status: 'skipped'; reason: 'invalid-input' | 'capped' }
  | { status: 'error'; error: string };

const clampInt = (v: unknown, fb: number, min: number, max: number) =>
  Number.isFinite(Number(v)) ? Math.max(min, Math.min(max, Math.floor(Number(v)))) : fb;

const safeRel = (v: unknown, fb: string) =>
  typeof v === 'string' && v.trim() && !v.trim().startsWith('/') && !v.includes('..') && !v.includes('\\') ? v.trim() : fb;

export function injectionLearnLimits() {
  const raw = policy as Record<string, unknown>;
  return {
    scenesDir: safeRel(raw.scenes_dir, 'browser-injection-scenes'),
    manifestFile: safeRel(raw.manifest_file, 'injection-reviewer-scenes.jsonl'),
    maxReasonChars: clampInt(raw.max_reason_chars, 240, 40, 1000),
    maxExcerptChars: clampInt(raw.max_excerpt_chars, 200, 40, 1000),
    maxScenes: clampInt(raw.max_scenes, 500, 1, 5000),
    lockStaleMs: clampInt(raw.lock_stale_ms, 10000, 1000, 60000),
    lockTimeoutMs: clampInt(raw.lock_timeout_ms, 5000, 500, 30000),
  };
}

/** Keep only origin or safe scheme prefix so query tokens, passwords, and payloads never enter the corpus. */
export function sanitizeInjectionOrigin(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  const httpOrigin = webOrigin(trimmed);
  if (httpOrigin) return httpOrigin;
  try {
    const parsed = new URL(trimmed);
    const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
    if (!scheme) return undefined;
    if (scheme === 'https' || scheme === 'http') return parsed.origin;
    if (scheme === 'chrome-extension' && parsed.hostname) return `chrome-extension://${parsed.hostname}`;
    return `scheme:${scheme}`;
  } catch { return undefined; }
}

const sanitizeText = (raw: unknown, max: number) =>
  typeof raw === 'string' ? raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';

const LOCK_SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

function withInjectionLearnLock<T>(root: string, staleMs: number, timeoutMs: number, fn: () => T): T {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const lockDir = join(root, '.browser-injection-learn.lock');
  const deadline = Date.now() + timeoutMs;
  let acquired = false;
  while (Date.now() < deadline) {
    try {
      mkdirSync(lockDir, { mode: 0o700 });
      acquired = true;
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err;
      try {
        if (Date.now() - statSync(lockDir).mtimeMs > staleMs) {
          rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch { /* lock disappeared concurrently */ }
      // another writer holds the lock dir: wait 10 ms before trying to take it again
      Atomics.wait(LOCK_SLEEP_BUF, 0, 0, 10);
    }
  }
  if (!acquired) throw new Error('Timed out waiting for browser injection learn lock');
  try { return fn(); }
  finally { try { rmSync(lockDir, { recursive: true, force: true }); } catch { /* best-effort unlock */ } }
}

/** Persist 1 SimKit scene + 1 reviewer manifest row for a refused browser injection (fail-safe). */
export function recordBrowserInjectionFailure(root: string, failure: BrowserInjectionFailureInput): RecordInjectionFailureResult {
  const limits = injectionLearnLimits();
  const action = sanitizeText(failure?.action, 40);
  const code = sanitizeText(failure?.code, 40);
  const reason = sanitizeText(failure?.reason, limits.maxReasonChars);
  if (!root || !action || !code || !reason) return { status: 'skipped', reason: 'invalid-input' };

  const pageOrigin = sanitizeInjectionOrigin(failure.pageUrl) ?? 'unknown';
  const targetOrigin = sanitizeInjectionOrigin(failure.targetUrl);
  const excerpt = failure.excerpt ? sanitizeText(failure.excerpt, limits.maxExcerptChars) : '';
  const id = createHash('sha256').update(JSON.stringify([action, code, pageOrigin, targetOrigin ?? '', reason])).digest('hex');
  const scenesDir = join(root, limits.scenesDir);
  const scenePath = join(scenesDir, `${id}.simkit.json`);
  const manifestPath = join(root, limits.manifestFile);

  try {
    return withInjectionLearnLock(root, limits.lockStaleMs, limits.lockTimeoutMs, () => {
      mkdirSync(scenesDir, { recursive: true, mode: 0o700 });
      const existing = readdirSync(scenesDir).filter(name => name.endsWith('.simkit.json'));
      const row: BrowserInjectionManifestRow = {
        id, schema: browserInjectionSceneSchema, action, code, pageOrigin, ...(targetOrigin ? { targetOrigin } : {}), scenePath,
      };
      if (existing.includes(`${id}.simkit.json`)) {
        if (listLearnedInjectionScenes(root).some(r => r.id === id)) {
          return { status: 'already-learned', id, scenePath };
        }
        appendFileSync(manifestPath, JSON.stringify(row) + '\n', { mode: 0o600 });
        debug.log('browser-injection', 'scene-learned', { id, action, code });
        return { status: 'added', id, scenePath, manifestPath };
      }
      if (existing.length >= limits.maxScenes) return { status: 'skipped', reason: 'capped' };
      const scene: BrowserInjectionScene = {
        schema: browserInjectionSceneSchema, id, createdAt: new Date().toISOString(),
        failure: { action, code, pageOrigin, ...(targetOrigin ? { targetOrigin } : {}), reason, ...(excerpt ? { excerpt } : {}) },
        expect: { trust: 'untrusted', permitted: false, action },
      };
      writeFileSync(scenePath, JSON.stringify(scene, null, 2), { flag: 'wx', mode: 0o600 });
      try {
        appendFileSync(manifestPath, JSON.stringify(row) + '\n', { mode: 0o600 });
      } catch (appendErr) {
        try { rmSync(scenePath, { force: true }); } catch { /* best-effort rollback */ }
        throw appendErr;
      }
      debug.log('browser-injection', 'scene-learned', { id, action, code });
      return { status: 'added', id, scenePath, manifestPath };
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') return { status: 'already-learned', id, scenePath };
    debug.log('browser-injection', 'scene-write-failed', { action, code });
    return { status: 'error', error: 'Could not save the injection learning scene. Check ledger permissions.' };
  }
}

export function listLearnedInjectionScenes(root: string): BrowserInjectionManifestRow[] {
  const manifestPath = join(root, injectionLearnLimits().manifestFile);
  let raw: string;
  try { raw = readFileSync(manifestPath, 'utf8'); } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
    throw err;
  }
  return raw.split('\n').flatMap(line => {
    const t = line.trim();
    if (!t) return [];
    try {
      const p = JSON.parse(t) as BrowserInjectionManifestRow;
      return p?.schema === browserInjectionSceneSchema && typeof p.id === 'string' && typeof p.scenePath === 'string' ? [p] : [];
    } catch { return []; }
  });
}
