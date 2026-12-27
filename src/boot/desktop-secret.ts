// SKYDIVE-APP-ENTRY — per-start secret proving an ACP WebSocket upgrade came from this PC's Electron main process.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  desktopBrowserDiscoveryDir,
  isDesktopBridgePidAlive,
  resolveDesktopBrowserHome,
} from '../tool-runtime/desktop-browser-runtimes.js';

export const DESKTOP_SECRET_HEADER = 'x-elanous-desktop-secret';

export interface DesktopSecretHandle {
  readonly token: string;
  readonly path: string;
  remove(): void;
}

/** Remove an existing secret file only when it is a regular file whose owner is dead or the current PID. */
function clearStaleDesktopSecret(path: string, currentPid: number): string | null {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return 'existing path is a symlink or non-regular file';
  }
  let ownerPid: unknown;
  try {
    ownerPid = (JSON.parse(readFileSync(path, 'utf8')) as { pid?: unknown }).pid;
  } catch {
    return 'could not read existing desktop secret owner';
  }
  if (typeof ownerPid !== 'number' || !Number.isInteger(ownerPid) || ownerPid < 1) {
    return 'invalid desktop secret owner pid';
  }
  if (ownerPid !== currentPid && isDesktopBridgePidAlive(ownerPid)) {
    return 'existing file is owned by a live process';
  }
  rmSync(path, { force: true });
  return null;
}

/** Create a per-start secret file (0600) in ~/.elanous/desktop; removed on app quit. */
export function issueDesktopSecret(home = resolveDesktopBrowserHome(), pid = process.pid): DesktopSecretHandle {
  const dir = desktopBrowserDiscoveryDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const token = randomBytes(24).toString('hex');
  const path = join(dir, `desktop-secret-${pid}.json`);
  const refusal = clearStaleDesktopSecret(path, pid);
  try {
    writeFileSync(path, JSON.stringify({ token, pid }), { mode: 0o600, flag: 'wx' });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (refusal && (code === 'EEXIST' || code === 'EISDIR')) {
      throw Object.assign(new Error(refusal), { code: 'EEXIST' });
    }
    throw error;
  }
  return {
    token,
    path,
    remove() { try { rmSync(path, { force: true }); } catch {} },
  };
}

/** The app still opens when the file cannot be written: without it no request counts as this desktop window, so screen control stays closed. */
export function tryIssueDesktopSecret(home: string, log: (line: string) => void): DesktopSecretHandle | null {
  try { return issueDesktopSecret(home); } catch (error) {
    const err = error as NodeJS.ErrnoException | undefined;
    const code = err?.code ?? 'error';
    const refusalReasons = [
      'existing path is a symlink or non-regular file',
      'could not read existing desktop secret owner',
      'invalid desktop secret owner pid',
      'existing file is owned by a live process',
    ];
    const detail = refusalReasons.includes(err?.message ?? '') ? ` - ${err!.message}` : '';
    log(`[desktop] desktop secret not written (${code}${detail}): screen control stays closed`);
    return null;
  }
}

/** True only when the header matches a live local desktop process's secret file. */
export function verifyDesktopSecretHeader(req: Request, home = resolveDesktopBrowserHome()): boolean {
  const given = req.headers.get(DESKTOP_SECRET_HEADER);
  if (!given) return false;
  const givenBuf = Buffer.from(given);
  const dir = desktopBrowserDiscoveryDir(home);
  let files: string[];
  try { files = readdirSync(dir); } catch { return false; }
  for (const name of files) {
    if (!/^desktop-secret-\d+\.json$/.test(name)) continue;
    try {
      const parsed = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { token?: unknown; pid?: unknown };
      if (typeof parsed.token !== 'string' || typeof parsed.pid !== 'number') continue;
      if (!isDesktopBridgePidAlive(parsed.pid)) continue;
      const wantBuf = Buffer.from(parsed.token);
      if (givenBuf.length === wantBuf.length && timingSafeEqual(givenBuf, wantBuf)) return true;
    } catch { continue; }
  }
  return false;
}

/** True only for loopback /v1/acp upgrades targeting the active daemon origin. */
export function shouldAttachDesktopSecret(requestUrl: string, activeBaseUrl: string | null): boolean {
  if (!activeBaseUrl) return false;
  try {
    const req = new URL(requestUrl);
    const base = new URL(activeBaseUrl);
    const host = req.hostname.toLowerCase();
    const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
    return isLoopback && req.host === base.host && req.pathname === '/v1/acp';
  } catch {
    return false;
  }
}
