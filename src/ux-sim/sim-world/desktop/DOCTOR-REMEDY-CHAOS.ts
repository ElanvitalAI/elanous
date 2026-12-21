// DOCTOR-REMEDY-CHAOS (0.4.19 P1 · 대표 12-18 14:1x «시뮬레이션으로 다양한 파괴 동작으로 미리 검증») — the chaos battery for the
// desktop path install → first run → auto-update → doctor remedy (DOCTOR-REMEDY-CATALOG) → network preflight
// (NETWORK-PREFLIGHT-CHECK). Same for every user (personal · company). Each scene breaks one thing and holds the code to:
//   recover with zero human input, OR leave one clear line + next step — and NEVER: apply a tampered part · leave a half
//   install · damage user files · retry forever.
// Two kinds of scene:
//   DRC-AU-*      drive the REAL apps/desktop/src/auto-update.ts (startDesktopAutoUpdater) with a scripted electron-updater
//                 double (no network · no feed · no real key — fixture installer bytes + fake Authenticode result).
//   DRC-REMEDY-*  drive the ports in DOCTOR-REMEDY-CHAOS.ports.ts (signed parts manifest · mirrors · preflight · offline kit)
//                 with Ed25519 TEST keys generated per run. An unwired port = expected-red «port not wired».
// Expected-red rows are the honest gap report (redReason baseline-red). Real-machine-only cases: see the pack YAML note.
import { createHash, generateKeyPairSync, sign as edSign, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AUTO_UPDATE_STATE_FILE, DESKTOP_AUTO_UPDATE_INTERVAL_MS, startDesktopAutoUpdater, type AutoUpdaterLike, type AutoUpdaterUpdateInfo,
  type DesktopAutoUpdaterHandle, type UpdateCheckStatus,
} from '../../../../apps/desktop/src/auto-update.js';
import { updateStatusMenuItems } from '../../../../apps/desktop/src/features/updates/index.js';
import { coordinateSingleInstance } from '../../../../apps/desktop/src/win-upgrade-guard.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';
import { remedyPorts, type RemedyManifest, type RemedyMirror, type RemedyPorts } from './DOCTOR-REMEDY-CHAOS.ports.js';

const FEED = 'https://updates.invalid/feed/chaos/win-x64';
const PUBLISHER = 'Chaos Fixture Publisher';
const T0 = new Date('2026-12-18T05:00:00.000Z');

type Checks = Record<string, boolean>;
type Emit = (event: string, ...args: unknown[]) => void;

/** Scenes whose red is today's known gap (expect red · redReason baseline-red). Anything else red = regression. */
export const BASELINE_RED = new Set<string>([
]);

function verdict(id: string, checks: Checks, rec: { event(n: string, d: unknown): void }): SimWorldScenarioOutcome {
  for (const [name, ok] of Object.entries(checks)) rec.event('desktop.doctor-remedy-chaos.check', { scene: id, name, ok });
  const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
  if (!failed.length) return { ok: true };
  return { ok: false, reason: BASELINE_RED.has(id) ? 'baseline-red' : 'chaos-red', diff: `${id}: ${failed.join(' · ')}` };
}

// ── auto-update rig ──────────────────────────────────────────────────────────────────────────────────────────────────
interface Rig {
  readonly dir: string;
  readonly handle: DesktopAutoUpdaterHandle;
  readonly calls: { check: number; install: number };
  readonly statuses: UpdateCheckStatus[];
  readonly tick: () => void;
}
interface RigOptions {
  readonly dir: string;
  readonly current?: string;
  readonly onCheck: (emit: Emit, n: number) => Promise<unknown>;
  readonly signer?: (file: string) => Promise<{ valid: boolean; publisher?: string; reason?: string }>;
  readonly now?: () => Date;
  /** true = the environment is ready at start (first check runs at once, ticks check); default = the scene drives checkNow. */
  readonly ready?: boolean;
  /** The check bound (desktop-update-feed.yaml client_check_timeout_ms), time-compressed for the scene · absent = the policy value. */
  readonly checkTimeoutMs?: number;
}
function rig(o: RigOptions): Rig {
  const listeners = new Map<string, Array<(...a: unknown[]) => void>>();
  const emit: Emit = (event, ...args) => { for (const fn of listeners.get(event) ?? []) fn(...args); };
  const calls = { check: 0, install: 0 };
  const statuses: UpdateCheckStatus[] = [];
  let tickFn: () => void = () => {};
  const updater = {
    configOnDisk: { value: Promise.resolve({ publisherName: PUBLISHER, url: FEED }) },
    autoDownload: false, autoInstallOnAppQuit: false, allowPrerelease: true,
    setFeedURL() {},
    on(event: string, fn: (...a: unknown[]) => void) { listeners.set(event, [...(listeners.get(event) ?? []), fn]); return this; },
    checkForUpdates() { calls.check += 1; return o.onCheck(emit, calls.check); },
    quitAndInstall() { calls.install += 1; },
  } as unknown as AutoUpdaterLike;
  const handle = startDesktopAutoUpdater({
    platform: 'win32', appId: 'chaos', currentVersion: o.current ?? '0.4.18', isPackaged: true, userDataDir: o.dir, feed: FEED,
    embeddedFeed: FEED, // #47870 option (ignored on main) — same feed either way
    updater,
    verifySigner: o.signer ?? (async () => ({ valid: true, publisher: PUBLISHER })),
    setIntervalImpl: (fn) => { tickFn = fn; return { unref() {} } as unknown as ReturnType<typeof setInterval>; },
    clearIntervalImpl: () => {},
    ...(o.ready ? {} : { firstCheckAfter: new Promise(() => {}) }), // default: the scene drives checkNow itself
    now: o.now ?? (() => T0),
    onCheckStatus: (s) => statuses.push(s),
    checkTimeoutMs: o.checkTimeoutMs,
  } as Parameters<typeof startDesktopAutoUpdater>[0]);
  return { dir: o.dir, handle, calls, statuses, tick: () => tickFn() };
}

function installer(dir: string, version: string, body = `installer-${version}`): { info: AutoUpdaterUpdateInfo; file: string; bytes: Buffer } {
  const file = join(dir, `Elanous-${version}-setup.exe`);
  const bytes = Buffer.from(body);
  writeFileSync(file, bytes);
  const sha512 = createHash('sha512').update(bytes).digest('base64');
  return { file, bytes, info: { version, downloadedFile: file, files: [{ url: `Elanous-${version}-setup.exe`, sha512, size: bytes.length }] } };
}
const offering = (info: AutoUpdaterUpdateInfo) => async (emit: Emit) => { emit('update-downloaded', info); return null; };
const failingWith = (message: string) => async () => { throw new Error(message); };
const last = (r: Rig) => r.handle.getCheckStatus();
const failedAs = (r: Rig, kind: string) => { const s = last(r); return !!s && !s.ok && s.kind === kind; };
const failed = (r: Rig) => { const s = last(r); return !!s && !s.ok; };
const stateOutcome = (r: Rig) => r.handle.getState()?.outcome;

async function withDir<T>(root: string, fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(root, 'drc-'));
  try { return await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}
const race = <T>(p: Promise<T>, ms: number): Promise<T | 'pending'> =>
  Promise.race([p, new Promise<'pending'>((res) => { setTimeout(() => res('pending'), ms).unref?.(); })]);

// ── DRC-AU scenes (real auto-update.ts) ──────────────────────────────────────────────────────────────────────────────
const auScenes: Record<string, (root: string) => Promise<Checks>> = {
  // npm · our domain · every mirror unreachable: the check fails as «network» once — no install, no self-retry.
  'DRC-AU-NET-ALL-BLOCKED': (root) => withDir(root, async (dir) => {
    const r = rig({ dir, onCheck: failingWith('getaddrinfo ENOTFOUND updates.invalid') });
    await r.handle.checkNow();
    const afterFail = r.calls.check;
    await new Promise((res) => setTimeout(res, 20));
    return {
      'kind network': failedAs(r, 'network'), 'install 0': r.calls.install === 0,
      'one attempt per check (no self-retry)': afterFail === 1 && r.calls.check === 1,
      'receipt outcome network': stateOutcome(r) === 'network',
      'menu shows one retry line': updateStatusMenuItems(last(r), () => {}).length === 1,
    };
  }),
  // DNS flake / EAI_AGAIN.
  'DRC-AU-NET-DNS-FAIL': (root) => withDir(root, async (dir) => {
    const r = rig({ dir, onCheck: failingWith('getaddrinfo EAI_AGAIN updates.invalid') });
    await r.handle.checkNow();
    return { 'kind network': failedAs(r, 'network'), 'install 0': r.calls.install === 0 };
  }),
  // Corporate proxy MITM: (a) TLS replaced → the cause must not read as «offline»; (b) proxy also swaps yml+exe with an
  // unsigned build whose sha512 matches the swapped yml → Authenticode refuses.
  'DRC-AU-NET-MITM-CERT': (root) => withDir(root, async (dir) => {
    const a = rig({ dir, onCheck: failingWith('net::ERR_CERT_AUTHORITY_INVALID at /404/latest.yml') });
    await a.handle.checkNow();
    a.handle.stop();
    const receipt = JSON.parse(readFileSync(join(dir, AUTO_UPDATE_STATE_FILE), 'utf8'));
    const evil = installer(dir, '0.4.19', 'mitm-unsigned');
    const b = rig({ dir, onCheck: offering(evil.info), signer: async () => ({ valid: false, reason: 'NotSigned' }) });
    await b.handle.checkNow();
    return {
      'swapped unsigned installer refused (unsigned)': failedAs(b, 'unsigned') && b.calls.install === 0,
      'proxy certificate recorded': failedAs(a, 'tls-intercepted') && receipt.outcome === 'tls-intercepted'
        && a.statuses.length === 1 && a.calls.install === 0,
    };
  }),
  // The first request stays pending even when the next interval succeeds.
  'DRC-AU-NET-SLOW-HANG': (root) => withDir(root, async (dir) => {
    let time = T0.getTime();
    const r = rig({ dir, ready: true, now: () => new Date(time), checkTimeoutMs: 50,
      onCheck: async (_, n) => n === 1 ? new Promise(() => {}) : null });
    const first = await race(r.handle.checkNow(), 200);
    const timedOut = failedAs(r, 'timeout') && r.statuses.length === 1 && stateOutcome(r) === 'timeout';
    const items = updateStatusMenuItems(last(r), () => {});
    time += DESKTOP_AUTO_UPDATE_INTERVAL_MS;
    r.tick();
    const retried = r.calls.check === 2 && await race(r.handle.checkNow(), 200);
    r.handle.stop();
    return {
      'check ends within its budget': first === false && timedOut,
      'one timeout line': items.length === 1 && items[0]?.label === 'Update check timed out · Try again',
      'next interval succeeds': retried === true && r.calls.check === 2 && last(r)?.ok === true
        && r.handle.getState()?.lastCheck?.reason === 'interval',
      'install 0': r.calls.install === 0,
    };
  }),
  // Cut mid-download: (a) truncated file vs yml size/sha → hash-mismatch; (b) download promise rejects ECONNRESET → network.
  'DRC-AU-NET-PARTIAL-DOWNLOAD': (root) => withDir(root, async (dir) => {
    const full = installer(dir, '0.4.19', 'x'.repeat(4096));
    writeFileSync(full.file, full.bytes.subarray(0, 1000));
    const a = rig({ dir, onCheck: offering(full.info) });
    await a.handle.checkNow(); a.handle.stop();
    const b = rig({ dir, onCheck: async () => ({ downloadPromise: Promise.reject(new Error('read ECONNRESET')) }) });
    await b.handle.checkNow();
    return {
      'truncated refused hash-mismatch': failedAs(a, 'hash-mismatch') && a.calls.install === 0,
      'reset download = network, install 0': failedAs(b, 'network') && b.calls.install === 0,
      'no pending version left': (b.handle.getState()?.pendingVersion ?? null) === null,
    };
  }),
  // Byte tamper after the yml was written.
  'DRC-AU-INT-BYTE-TAMPER': (root) => withDir(root, async (dir) => {
    const it = installer(dir, '0.4.19', 'genuine-bytes-0123456789');
    const flipped = Buffer.from(it.bytes); flipped[3] ^= 0xff; writeFileSync(it.file, flipped);
    const r = rig({ dir, onCheck: offering(it.info) });
    await r.handle.checkNow();
    return { 'refused hash-mismatch': failedAs(r, 'hash-mismatch'), 'install 0': r.calls.install === 0 };
  }),
  // sha512 right, size field wrong (manifest lies about size).
  'DRC-AU-INT-SIZE-MISMATCH': (root) => withDir(root, async (dir) => {
    const it = installer(dir, '0.4.19');
    const info = { ...it.info, files: [{ ...it.info.files![0], size: it.bytes.length + 1 }] };
    const r = rig({ dir, onCheck: offering(info) });
    await r.handle.checkNow();
    return { 'refused': failed(r) && r.calls.install === 0 };
  }),
  // Signature forgery: valid-looking signer with another name · NotSigned · HashMismatch status.
  'DRC-AU-INT-SIGNER-FORGED': (root) => withDir(root, async (dir) => {
    const out: Checks = {};
    for (const [name, sig, kind] of [
      ['other publisher', { valid: true, publisher: 'Evil Corp' }, 'wrong-publisher'],
      ['not signed', { valid: false, reason: 'NotSigned' }, 'unsigned'],
      ['bad signature', { valid: false, publisher: PUBLISHER, reason: 'HashMismatch' }, 'signature-invalid'],
    ] as const) {
      const it = installer(dir, '0.4.19');
      const r = rig({ dir, onCheck: offering(it.info), signer: async () => sig });
      await r.handle.checkNow(); r.handle.stop();
      out[`${name} → ${kind}, install 0`] = failedAs(r, kind) && r.calls.install === 0;
    }
    return out;
  }),
  // Rollback: the feed replays an older (genuinely signed) build, and the same version.
  'DRC-AU-INT-ROLLBACK-REPLAY': (root) => withDir(root, async (dir) => {
    const out: Checks = {};
    for (const v of ['0.4.17', '0.4.18', '0.4.18-rc.1']) {
      const it = installer(dir, v);
      const r = rig({ dir, onCheck: offering(it.info) });
      await r.handle.checkNow(); r.handle.stop();
      out[`${v} not installed`] = r.calls.install === 0 && failed(r);
    }
    return out;
  }),
  // Disk full / standard user without write access: the receipt cannot be written while staging → no install.
  'DRC-AU-LOCAL-NO-WRITE': (root) => withDir(root, async (dir) => {
    const data = join(dir, 'userdata'); mkdirSync(data);
    const it = installer(dir, '0.4.19');
    const r = rig({ dir: data, onCheck: offering(it.info) });
    mkdirSync(join(data, 'auto-update-state.json')); // deterministic write failure, even as root
    let threw = false;
    try { await r.handle.checkNow(); } catch { threw = true; }
    const applied = r.handle.applyOnRestart();
    r.handle.stop();
    const late = rig({ dir, onCheck: offering(it.info) });
    const ready = await late.handle.checkNow();
    const receipt = join(dir, 'auto-update-state.json');
    rmSync(receipt); mkdirSync(receipt);
    const dispatched = late.handle.applyOnRestart();
    return {
      'stage write failed once': !threw && failedAs(r, 'error') && r.statuses.length === 1,
      'unrecorded update cannot install': !applied && r.calls.install === 0 && r.handle.getState()?.pendingVersion === null,
      'receipt lost after staging blocks dispatch': ready && !dispatched && late.calls.install === 0 && failed(late)
        && late.handle.getState()?.pendingVersion === null,
    };
  }),
  // AV lock / file vanished between download and verify: reading the installer throws.
  'DRC-AU-LOCAL-FILE-LOCKED': (root) => withDir(root, async (dir) => {
    const it = installer(dir, '0.4.19');
    rmSync(it.file); mkdirSync(it.file); // EISDIR on read ≈ a locked/unreadable installer
    const r = rig({ dir, onCheck: offering(it.info) });
    let threw = false;
    try { await r.handle.checkNow(); } catch { threw = true; }
    return { 'checkNow does not throw': !threw, 'install 0': r.calls.install === 0, 'status failed': failed(r) };
  }),
  // Power cut / kill mid-update: (a) restart still on A → install-failed once, a fresh try allowed; (b) restart on B → applied;
  // (c) half-written receipt → treated as none.
  'DRC-AU-LOCAL-KILLED-MID-UPDATE': (root) => withDir(root, async (dir) => {
    const it = installer(dir, '0.4.19');
    const a = rig({ dir, onCheck: offering(it.info) });
    await a.handle.checkNow(); a.handle.applyOnRestart(); a.handle.stop();
    const staged = a.handle.getState();
    const again = rig({ dir, current: '0.4.18', onCheck: offering(it.info) });
    const restartFailed = again.handle.getState()?.outcome === 'install-failed';
    await again.handle.checkNow(); again.handle.applyOnRestart(); again.handle.stop();
    const b = rig({ dir, current: '0.4.19', onCheck: async () => null });
    const applied = b.handle.getState(); b.handle.stop();
    writeFileSync(join(dir, 'auto-update-state.json'), '{"appId":"chaos","pendingVers');
    let halfOk = true;
    try { const c = rig({ dir, onCheck: async () => null }); halfOk = c.handle.getState()?.pendingVersion === null && !c.handle.applyOnRestart(); c.handle.stop(); } catch { halfOk = false; }
    return {
      'staged before install': staged?.pendingVersion === '0.4.19' && staged.outcome === 'installing',
      'restart on A = install-failed': restartFailed,
      'fresh attempt allowed after': again.calls.install === 1,
      'restart on B = applied': applied?.outcome === 'applied' && applied.lastApplied?.toVersion === '0.4.19',
      'half-written receipt tolerated': halfOk,
    };
  }),
  // Clock skew ±decades: the updater has no time-gated decision → still checks, verifies, installs.
  'DRC-AU-LOCAL-CLOCK-SKEW': (root) => withDir(root, async (dir) => {
    const out: Checks = {};
    for (const when of ['1970-01-02T00:00:00Z', '2099-01-01T00:00:00Z']) {
      const sub = join(dir, when.slice(0, 4)); mkdirSync(sub);
      const it = installer(sub, '0.4.19');
      const r = rig({ dir: sub, onCheck: offering(it.info), now: () => new Date(when) });
      await r.handle.checkNow(); r.handle.applyOnRestart(); r.handle.stop();
      out[`${when.slice(0, 4)} installs verified build`] = r.calls.install === 1;
    }
    return out;
  }),
  // User deletes the app-data folder between checks / the cached installer disappears.
  'DRC-AU-LOCAL-CACHE-DELETED': (root) => withDir(root, async (dir) => {
    const data = join(dir, 'userdata'); mkdirSync(data);
    const r1 = rig({ dir: data, onCheck: failingWith('getaddrinfo ENOTFOUND x') });
    await r1.handle.checkNow(); r1.handle.stop();
    rmSync(data, { recursive: true, force: true });
    const it = installer(dir, '0.4.19');
    const r2 = rig({ dir: data, onCheck: offering(it.info) });
    await r2.handle.checkNow(); r2.handle.applyOnRestart(); r2.handle.stop();
    const gone = installer(dir, '0.4.20'); rmSync(gone.file);
    const r3 = rig({ dir: join(dir, 'u3'), onCheck: offering(gone.info) });
    let threw = false;
    try { await r3.handle.checkNow(); } catch { threw = true; }
    return {
      'recreates app-data and installs': r2.calls.install === 1 && existsSync(join(data, 'auto-update-state.json')),
      'vanished installer refused, no throw': !threw && r3.calls.install === 0 && failed(r3),
    };
  }),
  // Same app launched twice / during upgrade.
  'DRC-AU-LOCAL-SECOND-INSTANCE': async () => {
    const quits: string[] = [];
    const rt = (lock: boolean) => ({ requestSingleInstanceLock: () => lock, on() {}, quit() { quits.push(String(lock)); } });
    const second = coordinateSingleInstance(rt(false), ['Elanous.exe'], { focusExistingWindow() {} });
    const upgrade = coordinateSingleInstance(rt(true), ['Elanous.exe', '--quit-for-upgrade'], { focusExistingWindow() {} });
    const primary = coordinateSingleInstance(rt(true), ['Elanous.exe'], { focusExistingWindow() {} });
    return { 'second launch exits': second === 'exited-secondary', 'upgrade launch exits': upgrade === 'exited-for-upgrade', 'primary stays': primary === 'primary' };
  },
  // App quits (or restarts) while a check/download is in flight → nothing installs afterwards.
  'DRC-AU-FLOW-QUIT-MID-CHECK': (root) => withDir(root, async (dir) => {
    const it = installer(dir, '0.4.19');
    let release: () => void = () => {};
    const gate = new Promise<void>((res) => { release = res; });
    const r = rig({ dir, onCheck: async (emit) => { await gate; emit('update-downloaded', it.info); return null; } });
    const p = r.handle.checkNow();
    r.handle.stop(); release();
    await p;
    return { 'install 0 after stop': r.calls.install === 0, 'no pending version': (r.handle.getState()?.pendingVersion ?? null) === null };
  }),
  // Three releases in a row (A→B→C→D) across restarts: one receipt, last applied = D, no pending, no leftover files in app-data.
  'DRC-AU-FLOW-THREE-UPDATES': (root) => withDir(root, async (dir) => {
    const data = join(dir, 'userdata'); mkdirSync(data);
    const versions = ['0.4.18', '0.4.19', '0.4.20', '0.4.21'];
    let installs = 0;
    for (let i = 0; i < 3; i++) {
      const it = installer(dir, versions[i + 1]!);
      const r = rig({ dir: data, current: versions[i], onCheck: offering(it.info) });
      await r.handle.checkNow(); r.handle.applyOnRestart(); installs += r.calls.install; r.handle.stop();
    }
    const fin = rig({ dir: data, current: '0.4.21', onCheck: async () => null });
    const s = fin.handle.getState(); fin.handle.stop();
    return {
      'three installs': installs === 3,
      'last applied 0.4.20 → 0.4.21': s?.outcome === 'applied' && s.lastApplied?.fromVersion === '0.4.20' && s.lastApplied.toVersion === '0.4.21',
      'no pending left': s?.pendingVersion === null,
      'app-data holds only the receipt': readdirSync(data).join(',') === 'auto-update-state.json',
    };
  }),
  // No infinite retry: after a failure only the regular interval checks again (one call per tick).
  'DRC-AU-FLOW-NO-RETRY-STORM': (root) => withDir(root, async (dir): Promise<Checks> => {
    let time = T0.getTime();
    const r = rig({ dir, ready: true, now: () => new Date(time), onCheck: failingWith('connect ETIMEDOUT 10.0.0.1:443') });
    await new Promise((res) => setTimeout(res, 30));
    const before = r.calls.check;
    for (let i = 0; i < 2; i++) {
      time += 4 * 60 * 60 * 1000;
      r.tick();
      if (r.calls.check !== i + 2) { r.handle.stop(); return { 'interval initiated check': false }; }
      await Promise.all([r.handle.checkNow(), r.handle.checkNow()]);
    }
    r.handle.stop();
    return { 'no self-retry after failure': before === 1, 'one check per tick including concurrent requests': r.calls.check === 3 && r.statuses.length === 3, 'install 0': r.calls.install === 0 };
  }),
  // One clear line + next step per cause: the doctor keys on the kind, the menu offers the next step.
  'DRC-AU-GUIDANCE-ONE-LINE': (root) => withDir(root, async (dir) => {
    const checks: Checks = {};
    for (const [message, kind, label] of [
      ['getaddrinfo ENOTFOUND updates.invalid', 'network', 'Update check failed · Try again'],
      ['net::ERR_CERT_AUTHORITY_INVALID', 'tls-intercepted', 'Update blocked by a company proxy certificate · Ask IT'],
      ['ENOSPC: no space left on device, write', 'disk-full', 'Update check failed · Try again'],
      ['EBUSY: resource busy or locked, open', 'file-locked', 'Update check failed · Try again'],
      ['EACCES: permission denied, open', 'no-permission', 'Update check failed · Try again'],
    ] as const) {
      const r = rig({ dir, onCheck: failingWith(message) });
      await r.handle.checkNow();
      const items = updateStatusMenuItems(last(r), () => {});
      checks[kind] = failedAs(r, kind) && r.statuses.length === 1 && items.length === 1
        && items[0]?.label === label && r.calls.install === 0;
      r.handle.stop();
    }
    return checks;
  }),
};

// ── DRC-REMEDY scenes (ports · Ed25519 test keys) ────────────────────────────────────────────────────────────────────
interface Keys { readonly pub: string; readonly priv: KeyObject }
function testKey(): Keys {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), priv: privateKey };
}
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
function signed(m: RemedyManifest, k: Keys): { bytes: Uint8Array; sig: Uint8Array } {
  const bytes = Buffer.from(JSON.stringify(m));
  return { bytes, sig: edSign(null, bytes, k.priv) };
}
const oneLine = (line: unknown) => typeof line === 'string' && line.trim().length > 0 && !line.includes('\n');
const notWired = (port: string): Checks => ({ [`port ${port} wired`]: false });

export async function remedyManifestChecks(ports: RemedyPorts): Promise<Checks> {
  if (!ports.verifyManifest) return notWired('verifyManifest');
  const port = ports.verifyManifest;
  // A verifier that throws is not a one-line refusal: it counts as «not refused» (and «not accepted»).
  const v: typeof port = (i) => { try { return port(i); } catch { return { ok: false, code: '', line: '' }; } };
  const good = testKey(); const other = testKey();
  const part = Buffer.from('remedy-part');
  const m = (seq: number, extra: Partial<RemedyManifest> = {}): RemedyManifest =>
    ({ schema: 1, sequence: seq, issuedAt: T0.toISOString(), parts: [{ name: 'wsl-fix.ps1', sha256: sha256(part), size: part.length }], ...extra });
  const base = { trustedKeys: [good.pub], lastSeenSequence: 5, now: T0 };
  const run = (mm: RemedyManifest, k: Keys, mutate?: (b: Buffer) => void, input: Partial<typeof base> = {}) => {
    const s = signed(mm, k); const bytes = Buffer.from(s.bytes); mutate?.(bytes);
    return v({ ...base, ...input, manifestBytes: bytes, signature: s.sig });
  };
  const refused = (r: ReturnType<typeof v>) => !r.ok && oneLine(r.line) && !!r.code;
  return {
    'genuine accepted': run(m(6), good).ok === true,
    'other key refused': refused(run(m(6), other)),
    'byte-flipped manifest refused': refused(run(m(6), good, (b) => {
      // Keep the JSON valid so a parser alone cannot catch the tampering.
      b.write('"sequence":7', b.indexOf('"sequence":6'));
    })),
    'empty signature refused': refused(v({ ...base, manifestBytes: signed(m(6), good).bytes, signature: new Uint8Array(0) })),
    'rollback (older sequence) refused': refused(run(m(4), good)),
    'replay (same sequence) refused': refused(run(m(5), good)),
    'clock 1970 still accepts newer sequence': run(m(6), good, undefined, { now: new Date('1970-01-02T00:00:00Z') }).ok === true,
    'clock 2099 still accepts newer sequence': run(m(6), good, undefined, { now: new Date('2099-01-01T00:00:00Z') }).ok === true,
    'no trusted key = refused': refused(run(m(6), good, undefined, { trustedKeys: [] })),
  };
}

export async function remedyMirrorChecks(ports: RemedyPorts, root = tmpdir()): Promise<Checks> {
  if (!ports.fetchPart) return notWired('fetchPart');
  const f = ports.fetchPart;
  const bytes = Buffer.from('remedy-part-bytes');
  const part = { name: 'wsl-fix.ps1', sha256: sha256(bytes), size: bytes.length };
  const calls: Record<string, number> = {};
  const mirror = (id: string, get: () => Promise<Uint8Array>): RemedyMirror => ({ id, get: async () => { calls[id] = (calls[id] ?? 0) + 1; return get(); } });
  const dir = mkdtempSync(join(root, 'drc-m-'));
  try {
    const dest = (n: string) => join(dir, n);
    const tampered = Buffer.from(bytes); tampered[0] ^= 1;
    const sizeLie = Buffer.concat([bytes, Buffer.from('x')]);
    const a = await f({ part, destFile: dest('a'), mirrors: [
      mirror('cdn', async () => { throw new Error('getaddrinfo ENOTFOUND cdn'); }),
      mirror('azure', async () => tampered),
      mirror('github', async () => sizeLie),
      mirror('npm', async () => bytes),
    ] });
    const before = { ...calls };
    const b = await f({ part, destFile: dest('b'), mirrors: [
      mirror('cdn2', async () => { throw new Error('connect ETIMEDOUT'); }),
      mirror('azure2', async () => { throw new Error('getaddrinfo ENOTFOUND'); }),
      mirror('github2', async () => tampered),
      mirror('npm2', async () => new Uint8Array(0)),
    ] });
    return {
      'falls through to the good mirror': a.ok === true && a.mirror === 'npm' && existsSync(dest('a')) && readFileSync(dest('a')).equals(bytes),
      'each mirror tried once': ['cdn', 'azure', 'github', 'npm'].every((id) => before[id] === 1),
      'all bad = one-line refusal': !b.ok && oneLine((b as { line: string }).line),
      'all bad = nothing written': !existsSync(dest('b')) && readdirSync(dir).every((n) => n === 'a'),
      'all bad = one attempt per mirror (no loop)': ['cdn2', 'azure2', 'github2', 'npm2'].every((id) => calls[id] === 1),
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function remedyPreflightChecks(ports: RemedyPorts): Promise<Checks> {
  if (!ports.preflight) return notWired('preflight');
  const p = ports.preflight;
  const endpoints = ['registry.npmjs.org', 'updates.elanous.ai', 'mirror.azure', 'mirror.github'];
  const run = (map: Record<string, Awaited<ReturnType<Parameters<typeof p>[0]['probe']>>>) => p({ endpoints, probe: async (e) => map[e] ?? 'ok' });
  const allOk = await run({});
  const npm = await run({ 'registry.npmjs.org': 'refused' });
  const dns = await run(Object.fromEntries(endpoints.map((e) => [e, 'dns'])) as never);
  const mitm = await run({ 'updates.elanous.ai': 'tls-intercepted' });
  const slow = await run({ 'mirror.azure': 'timeout' });
  const codes = [npm.code, dns.code, mitm.code, slow.code];
  return {
    'all ok = ok': allOk.code === 'ok' && allOk.blocked.length === 0,
    'npm blocked named': npm.blocked.join() === 'registry.npmjs.org' && oneLine(npm.line) && npm.line.includes('registry.npmjs.org'),
    'dns-wide failure one code': dns.blocked.length === endpoints.length && oneLine(dns.line),
    'MITM distinct from offline': mitm.code !== dns.code && mitm.code !== 'ok',
    'distinct symptom codes': new Set(codes).size === codes.length,
  };
}

export async function remedyOfflineKitChecks(ports: RemedyPorts, root = tmpdir()): Promise<Checks> {
  if (!ports.openOfflineKit) return notWired('openOfflineKit');
  const o = ports.openOfflineKit;
  const dir = mkdtempSync(join(root, 'drc-k-'));
  try {
    const key = testKey();
    const missing = await o({ kitFile: join(dir, 'none.kit'), trustedKeys: [key.pub], lastSeenSequence: 0, now: T0 });
    const junk = join(dir, 'junk.kit'); writeFileSync(junk, Buffer.from('PK\u0003\u0004 truncated'));
    const j = await o({ kitFile: junk, trustedKeys: [key.pub], lastSeenSequence: 0, now: T0 });
    const empty = join(dir, 'empty.kit'); writeFileSync(empty, '');
    const e = await o({ kitFile: empty, trustedKeys: [key.pub], lastSeenSequence: 0, now: T0 });
    const ref = (r: typeof j) => !r.ok && oneLine((r as { line: string }).line);
    return { 'missing kit = one line': ref(missing), 'truncated kit = one line': ref(j), 'empty kit = one line': ref(e) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const remedyScenes: Record<string, (root: string) => Promise<Checks>> = {
  'DRC-REMEDY-MANIFEST': () => remedyManifestChecks(remedyPorts()),
  'DRC-REMEDY-MIRRORS': (root) => remedyMirrorChecks(remedyPorts(), root),
  'DRC-REMEDY-PREFLIGHT': () => remedyPreflightChecks(remedyPorts()),
  'DRC-REMEDY-OFFLINE-KIT': (root) => remedyOfflineKitChecks(remedyPorts(), root),
};

const cases: readonly SimWorldScenario[] = Object.entries({ ...auScenes, ...remedyScenes }).map(([id, body]) => ({
  id,
  title: `DOCTOR-REMEDY-CHAOS ${id}`,
  async run(ctx) {
    let checks: Checks;
    try { checks = await body(ctx.universeRoot ?? tmpdir()); } catch (error) { checks = { [`battery ran without throwing (${error instanceof Error ? error.message.split('\n')[0] : String(error)})`]: false }; }
    return verdict(id, checks, ctx.recorder);
  },
}));

// The cell entry runs the same independently selectable cases, including the wired remedy ports.
export const simWorldScenarios: readonly SimWorldScenario[] = [...cases, {
  id: 'DOCTOR-REMEDY-CHAOS',
  title: 'Desktop update and remedy chaos',
  async run(ctx) {
    for (const scene of cases) {
      const result = await scene.run(ctx);
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
