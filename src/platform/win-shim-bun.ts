// WIN-KOREAN-USER-FIRST-SETUP — the bun.exe named in the installer's elanous.cmd / eln.cmd. install.ps1 (Get-ShimBunPath) writes
// it from the shim's own folder or from %USERPROFILE% when the account folder is not plain ASCII; cmd expands both itself.

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';

/** The real path, or null when the shim names a variable this process does not have. */
export function expandShimBun(named: string, shimPath: string, env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  if (/^%~dp0/i.test(named)) return win32.join(win32.dirname(shimPath), named.slice(5));
  const home = env.USERPROFILE?.trim();
  if (/^%USERPROFILE%\\/i.test(named)) return home ? win32.join(home, named.slice(13)) : null;
  // 0.4.24 and older wrote the shim as ASCII, so a Korean account folder became «C:\\Users\\???»: a machine it left stuck must start
  // after the update without a reinstall. «?» is never part of a Windows name.
  if (named.includes('?')) {
    const written = home?.replace(/[^\x00-\x7f]/g, '?');
    return written && named.toLowerCase().startsWith(`${written.toLowerCase()}\\`) ? win32.join(home!, named.slice(written.length)) : null;
  }
  return named;
}

/** Byte for byte what the 0.4.24 install.ps1 wrote around the bun path: other lines, another program or another script is the person's file. */
const ENTRY = '%~dp0..\\current\\node_modules\\elanous\\bin\\elanous.mjs';
const shimText = (bun: string) => `@echo off\r\nrem elanous-wrapper\r\n"${bun}" "${ENTRY}" %*\r\n`;
/** The one place that installer put its own bun, under the account folder. */
const RUNTIME = /^\\AppData\\Local\\Elanous\\runtime\\bun\\\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\\bun\.exe$/;

/**
 * WIN-ELN-CMD-HEAL — elanous.cmd / eln.cmd that 0.4.24 wrote under a Korean account name a folder «???», so typing `eln` fails
 * («The system cannot find the path specified»). Rewrites only exactly such a file, only when the bun it meant is there; returns the
 * names. A broken file that differs in any byte is not ours to change: it stays as it is and `left` is told its name.
 */
export function healShims(binDirectory: string, env: Readonly<Record<string, string | undefined>> = process.env,
  exists: (path: string) => boolean = existsSync, left: (name: string) => void = () => {}): string[] {
  const healed: string[] = [];
  for (const name of ['elanous.cmd', 'eln.cmd']) {
    const file = join(binDirectory, name), staged = `${file}.heal-${process.pid}`;
    try {
      const text = readFileSync(file, 'utf8');
      const named = /^"([^"\r\n]*\?[^"\r\n]*)"/m.exec(text)?.[1];
      if (!named) continue;
      const home = env.USERPROFILE?.trim();
      const bun = expandShimBun(named, win32.join(binDirectory, name), env);
      if (text !== shimText(named) || !home || !bun || !RUNTIME.test(bun.slice(home.length))) { left(name); continue; }
      if (!exists(bun)) continue;
      const near = win32.relative(binDirectory, bun), under = win32.relative(home, bun);
      const plain = [`%~dp0${near}`, `%USERPROFILE%\\${under}`].find((path, i) => /^[\x20-\x7e]+$/.test(path) && !win32.isAbsolute(i ? under : near));
      if (!plain) continue;
      // ps1-encoding: not-ps1 staged file is a Windows cmd shim
      writeFileSync(staged, shimText(plain));
      renameSync(staged, file);
      healed.push(name);
    } catch { rmSync(staged, { force: true }); /* absent or in use: the app still finds bun, and the next start tries again */ }
  }
  return healed;
}
