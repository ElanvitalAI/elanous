// kit/compute-grant — files that hold a key are readable by their owner only, on every OS (COMPUTE-GRANT §9c · Terra #44400 ⓐ).
// POSIX: 0600. Windows: chmod only toggles the read-only bit, so the NTFS ACL is set instead — inheritance off, every inherited
// entry dropped, the person's SID full control (`icacls <path> /inheritance:r /grant:r *<SID>:F` · argv = path ⊕ SID, never the
// text). Proved live on the Windows test host 12-09: one entry left, `<host>\<user>:(F)`.
// Callers protect the still-empty temp file, then write, then rename in the same folder (NTFS keeps the temp file's ACL).
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, renameSync, rmSync, writeFileSync } from 'node:fs';

export type Protect = (path: string) => void;

/** Owner-only on Windows: inheritance off, every inherited entry dropped, the person's SID full control. */
export function windowsOwnerOnlyArgs(path: string, sid: string): string[] {
  return [path, '/inheritance:r', '/grant:r', `*${sid}:F`];
}

/** `whoami /user /fo csv /nh` → `"desktop\user","S-1-5-21-…"` (the name may be in the console code page — only the SID is read). */
export function parseWhoamiSid(out: string): string | null {
  return /"(S-1-[0-9-]+)"/.exec(out)?.[1] ?? null;
}

/** The default protect for this platform. Throws when the file could not be made owner-only. */
export function ownerOnly(platform: NodeJS.Platform): Protect {
  if (platform !== 'win32') return (path) => chmodSync(path, 0o600);
  let sid: string | null = null;
  return (path) => {
    sid ??= parseWhoamiSid(execFileSync('whoami', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 }));
    if (!sid) throw new Error('could not read this Windows account (whoami /user)');
    execFileSync('icacls', windowsOwnerOnlyArgs(path, sid), { stdio: 'ignore', windowsHide: true, timeout: 10_000 });
  };
}

/** The same for a caller whose thread draws a window. A synchronous child there froze the whole app: no redraw, and its own time limit
 *  never fired (12-22, Windows on ARM: three minutes at «Disconnecting»). This one waits off the thread and fails after `limitMs`. */
export function ownerOnlyAsync(platform: NodeJS.Platform, limitMs = 10_000, run: typeof execFile = execFile): (path: string) => Promise<void> {
  if (platform !== 'win32') return async (path) => chmodSync(path, 0o600);
  const call = (file: string, args: string[], until: number) => new Promise<string>((resolve, reject) => {
    const late = setTimeout(() => { child?.kill(); reject(new Error(`${file} did not answer in ${limitMs / 1000} s`)); }, Math.max(0, until - performance.now()));
    const child = run(file, args, { encoding: 'utf8', windowsHide: true }, (error, stdout) => {
      clearTimeout(late);
      if (error) reject(error); else resolve(String(stdout));
    });
  });
  let sid: string | null = null;
  return async (path) => {
    const until = performance.now() + limitMs; // one limit for both tools together
    sid ??= parseWhoamiSid(await call('whoami', ['/user', '/fo', 'csv', '/nh'], until));
    if (!sid) throw new Error('could not read this Windows account (whoami /user)');
    await call('icacls', windowsOwnerOnlyArgs(path, sid), until);
  };
}

/** A new file with secret text: created empty → owner-only → written → renamed into place (never readable by others, even briefly). */
export function writeOwnerOnlyFile(path: string, text: string, protect: Protect = ownerOnly(process.platform)): void {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, '', { mode: 0o600, flag: 'wx' });
  try {
    protect(tmp);
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (e) { rmSync(tmp, { force: true }); throw e; }
}
