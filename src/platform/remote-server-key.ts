// ADD-A-SERVER-OVER-SSH — a key for one server, made on this computer after the person pressed «no password from now on». ssh's own key program makes
// it and writes it for the owner only; this program never reads the private half, it only tells ssh where it lies. No ssh settings are touched.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../graphs/policies/desktop-remote-server.yaml';

const BLOB = /^ssh-ed25519 (AAAA[A-Za-z0-9+/]{60,80}={0,2})(?: |$)/u;

/** One file per server; the name of the server is not readable in it. */
export const serverKeyFile = (dir: string, server: string): string => join(dir, createHash('sha256').update(server).digest('hex').slice(0, 24));

/** The public half · null = no key for this server. */
export function serverKeyPublic(file: string): string | null {
  try { return existsSync(file) ? BLOB.exec(readFileSync(`${file}.pub`, 'utf8').trim())?.[1] ?? null : null; } catch { return null; }
}

/** The key program beside that ssh. */
export const keygenOf = (ssh: string): string => ssh.replace(/ssh(\.exe)?$/iu, (_all, exe: string | undefined) => `ssh-keygen${exe ?? ''}`);

/** The key that is there, or a new one. */
export async function makeServerKey(keygen: string, dir: string, server: string, label: string): Promise<string | null> {
  const file = serverKeyFile(dir, server), there = serverKeyPublic(file);
  if (there) return there;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    dropServerKey(file);
    await new Promise<void>((resolve, reject) => {
      execFile(keygen, ['-q', '-t', 'ed25519', '-N', '', '-C', label, '-f', file], { timeout: policy.timeouts.key_ms, windowsHide: true }, (error) => { if (error) reject(error); else resolve(); }).stdin?.end();
    });
    return serverKeyPublic(file);
  } catch { dropServerKey(file); return null; }
}

export function dropServerKey(file: string): void { for (const one of [file, `${file}.pub`]) rmSync(one, { force: true }); }

/** For ssh: this key, and otherwise only what the person's settings name. Written as a line of settings: `-i` looks for the bare path and reads it with
 *  ssh's own «%» words later, so a folder with a «%» in its name fits neither. */
export const serverKeyOptions = (file: string): readonly string[] => ['-o', `IdentityFile="${file.replaceAll('\\', '/').replaceAll('%', '%%')}"`, '-o', 'IdentitiesOnly=yes'];
