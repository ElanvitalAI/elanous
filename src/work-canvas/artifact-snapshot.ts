// DESKTOP-HTML-WIDGET-INLINE-RENDER (대표 12-08 23:4x) — the daemon's picture of an HTML artifact: headless Chrome draws the
// registered file once per file version (path · size · mtime) and the PNG is kept under <instance root>/artifacts/<cache_dir>.
// The chat's HTML card shows it when it cannot read the page's HTML (GET /v1/artifacts/<id>/snapshot · work-canvas-api.ts).
// Numbers = graphs/policies/desktop-html-widget.yaml (snapshot). No Chrome on this host → null (the card says so and keeps
// «Open beside chat for detail»).
//
// 세 얼굴: 관측 = debug work.snapshot { ok, ms, reason } / 판단 근거 = the cache key (one picture per file version) /
//          수복과 인계 = a failed draw leaves no file (the next request tries again) · the card falls back to its own line.

import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { discoverChromeBinary } from '../browser-cdp/client.js';
import { debug } from '../debug/log.js';

export interface SnapshotPolicy { widthPx: number; heightPx: number; settleMs: number; timeoutMs: number; cacheDir: string; cacheMaxFiles: number }

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const HTML_WIDGET_POLICY_PATH = resolve(repoRoot, 'graphs', 'policies', 'desktop-html-widget.yaml');

const posInt = (o: Record<string, unknown>, key: string): number => {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw new Error(`desktop-html-widget policy: snapshot.${key} must be a positive integer`);
  return v;
};

export function parseSnapshotPolicy(text: string): SnapshotPolicy {
  const doc = parseYaml(text) as { version?: unknown; snapshot?: unknown } | null;
  if (!doc || doc.version !== 1) throw new Error('desktop-html-widget policy: version must be 1');
  const s = doc.snapshot && typeof doc.snapshot === 'object' ? doc.snapshot as Record<string, unknown> : {};
  const cacheDir = typeof s.cache_dir === 'string' && /^[a-z0-9-]+$/.test(s.cache_dir) ? s.cache_dir : null;
  if (!cacheDir) throw new Error('desktop-html-widget policy: snapshot.cache_dir must be one plain folder name');
  return { widthPx: posInt(s, 'width_px'), heightPx: posInt(s, 'height_px'), settleMs: posInt(s, 'settle_ms'), timeoutMs: posInt(s, 'timeout_ms'), cacheDir, cacheMaxFiles: posInt(s, 'cache_max_files') };
}

let cached: SnapshotPolicy | null = null;
export function snapshotPolicy(): SnapshotPolicy {
  return cached ??= parseSnapshotPolicy(readFileSync(HTML_WIDGET_POLICY_PATH, 'utf8'));
}

/** Draw `target` (the artifact's file:// address) to `out` as PNG — the default drawer is headless Chrome. */
export type SnapshotDrawer = (target: string, out: string, policy: SnapshotPolicy) => Promise<boolean>;

/**
 * review r4 — the drawn page gets no network at all: every http(s)/ws request (IP literals and loopback included) goes to
 * a proxy that does not exist, and no host name resolves. The report's own file and its file:// neighbours still load —
 * an organ's report is self-contained — so the picture is drawn while the page cannot reach the daemon host's loopback,
 * its private network or a cloud metadata address.
 */
export const NO_NETWORK_ARGS: readonly string[] = [
  '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>', '--host-resolver-rules=MAP * ~NOTFOUND',
];

type Spawn = (cmd: string, args: readonly string[], opts: { stdio: 'ignore' }) => { on(e: 'error' | 'exit', l: (code?: number | null) => void): unknown; kill(sig: string): unknown };

export const chromeDrawer = (chrome: string | null = discoverChromeBinary(), run: Spawn = spawn as unknown as Spawn): SnapshotDrawer => (target, out, policy) => new Promise((done) => {
  if (!chrome) { done(false); return; }
  const profile = mkdtempSync(join(tmpdir(), 'elanous-snapshot-'));
  const child = run(chrome, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, `--window-size=${policy.widthPx},${policy.heightPx}`, ...NO_NETWORK_ARGS,
    `--virtual-time-budget=${policy.settleMs}`, `--screenshot=${out}`, target,
  ], { stdio: 'ignore' });
  const timer = setTimeout(() => child.kill('SIGKILL'), policy.timeoutMs);
  let settled = false;
  // Answer first, then tidy: a profile Chrome still holds (EBUSY · EPERM) never keeps the caller waiting or throws.
  const finish = (ok: boolean) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    let drawn = false;
    try { drawn = ok && existsSync(out) && statSync(out).size > 0; } catch { drawn = false; }
    done(drawn);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* a temp folder left behind */ }
  };
  child.on('error', () => finish(false));
  child.on('exit', (code) => finish(code === 0));
});

// review r2 ④ — one draw per picture at a time: concurrent requests for the same key share the draw in flight (no two
// Chromes racing on one temp file · no ENOENT on rename). Keyed by the final PNG path.
const inFlight = new Map<string, Promise<string | null>>();

async function drawOnce(key: string, target: string, artifactsDir: string, policy: SnapshotPolicy, draw: SnapshotDrawer): Promise<string | null> {
  const dir = join(artifactsDir, policy.cacheDir);
  const png = join(dir, `${key}.png`);
  if (existsSync(png)) return png;
  const pending = inFlight.get(png);
  if (pending) return pending;
  const job = (async () => {
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `${key}.${process.pid}.${randomUUID()}.tmp.png`);
    const started = Date.now();
    const ok = await draw(target, tmp, policy).catch(() => false);
    debug.log('work.snapshot', ok ? 'drawn' : 'failed', { ok, ms: Date.now() - started });
    if (!ok) { rmSync(tmp, { force: true }); return null; }
    try { renameSync(tmp, png); } catch { rmSync(tmp, { force: true }); return existsSync(png) ? png : null; }
    prune(dir, png, policy.cacheMaxFiles);
    return png;
  })().finally(() => inFlight.delete(png));
  inFlight.set(png, job);
  return job;
}

/** review r3 — the cache stays bounded: past cache_max_files pictures the oldest go (never the one just drawn). */
function prune(dir: string, keep: string, max: number): void {
  try {
    const pngs = readdirSync(dir).filter((n) => n.endsWith('.png') && !n.includes('.tmp.')).map((n) => join(dir, n))
      .filter((p) => p !== keep).map((p) => ({ p, at: statSync(p).mtimeMs })).sort((a, b) => a.at - b.at);
    for (const old of pngs.slice(0, Math.max(0, pngs.length + 1 - max))) rmSync(old.p, { force: true });
  } catch { /* a picture left behind */ }
}

const keyOf = (parts: string): string => createHash('sha256').update(parts).digest('hex').slice(0, 24);

/** The PNG of the artifact's current file version: cached, else drawn now (shared with a draw already running). Null when it cannot be drawn. */
export async function artifactSnapshot(file: string, artifactsDir: string, deps: { policy?: SnapshotPolicy; draw?: SnapshotDrawer } = {}): Promise<string | null> {
  const policy = deps.policy ?? snapshotPolicy();
  let st;
  try { st = statSync(file); if (!st.isFile()) return null; } catch { return null; }
  const key = keyOf(`${file}\u0000${st.size}\u0000${st.mtimeMs}\u0000${policy.widthPx}x${policy.heightPx}`);
  return drawOnce(key, pathToFileURL(file).href, artifactsDir, policy, deps.draw ?? chromeDrawer());
}
