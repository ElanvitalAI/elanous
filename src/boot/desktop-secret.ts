// SKYDIVE-APP-ENTRY — per-start secret proving an ACP WebSocket upgrade came from this PC's Electron main process.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

/** Create a per-start secret file (0600) in ~/.elanous/desktop; removed on app quit. */
export function issueDesktopSecret(home = resolveDesktopBrowserHome(), pid = process.pid): DesktopSecretHandle {
  const dir = desktopBrowserDiscoveryDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const token = randomBytes(24).toString('hex');
  const path = join(dir, `desktop-secret-${pid}.json`);
  writeFileSync(path, JSON.stringify({ token, pid }), { mode: 0o600 });
  return {
    token,
    path,
    remove() { try { rmSync(path, { force: true }); } catch {} },
  };
}

/** The app still opens when the file cannot be written: without it no request counts as this desktop window, so screen control stays closed. */
export function tryIssueDesktopSecret(home: string, log: (line: string) => void): DesktopSecretHandle | null {
  try { return issueDesktopSecret(home); } catch (error) {
    log(`[desktop] desktop secret not written (${(error as NodeJS.ErrnoException).code ?? 'error'}): screen control stays closed`);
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
