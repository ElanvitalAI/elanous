// SSH-TERMINAL-ONE-PRESS — the computers this one can open a terminal on: names from ~/.ssh/config (and the files it
// includes) and from the tailnet. Names only: no address, user or key file is read out. Nothing is connected to.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import { debug } from '../../debug/log.js';
import { mergeSshHosts, sshConfigHosts, tailnetHosts, type SshHost } from '../../maturity/ssh-launchers.js';

/** ssh itself stops at 16 levels; a person's config rarely has two. */
const INCLUDE_DEPTH = 4; // not-policy: a guard against files that include each other
const TAILSCALE_MS = 2_000; // not-policy: the picker is waiting; without an answer the config's computers still show

const included = (pattern: string, home: string): string[] => {
  const path = pattern.startsWith('~/') ? join(home, pattern.slice(2)) : isAbsolute(pattern) ? pattern : join(home, '.ssh', pattern);
  const name = basename(path);
  if (!/[*?]/.test(name)) return [path];
  const match = new RegExp(`^${name.replace(/[.+^$(){}|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
  try { return readdirSync(dirname(path)).filter((entry) => match.test(entry)).sort().map((entry) => join(dirname(path), entry)); } catch { return []; }
};

export function readSshConfigHosts(home = homedir()): string[] {
  const seen = new Set<string>(), hosts: string[] = [];
  const read = (path: string, depth: number): void => {
    if (seen.has(path) || depth > INCLUDE_DEPTH) return;
    seen.add(path);
    let text: string;
    try { text = readFileSync(path, 'utf8'); } catch { return; }
    const found = sshConfigHosts(text);
    hosts.push(...found.hosts);
    for (const pattern of found.includes) for (const file of included(pattern, home)) read(file, depth + 1);
  };
  read(join(home, '.ssh', 'config'), 0);
  return [...new Set(hosts)];
}

const TAILSCALE_PLACES = ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale', '/usr/bin/tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe'];

const onPath = (name: string): string | undefined => (process.env.PATH ?? '').split(delimiter).filter(isAbsolute).map((dir) => join(dir, process.platform === 'win32' ? `${name}.exe` : name)).find((path) => existsSync(path));

export function readTailscaleStatus(places: readonly string[] = TAILSCALE_PLACES): Promise<unknown> {
  const program = places.find((path) => existsSync(path)) ?? onPath('tailscale');
  if (!program) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(program, ['status', '--json'], { timeout: TAILSCALE_MS, maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: { ...process.env, TAILSCALE_BE_CLI: '1' } }, (error, stdout) => {
      if (error) { debug.log('desktop.ssh-hosts', 'tailscale-unread', { reason: error.message.slice(0, 200) }); resolve(null); return; }
      try { resolve(JSON.parse(stdout)); } catch { resolve(null); }
    });
  });
}

export async function readSshHosts(home = homedir(), tailscale: () => Promise<unknown> = readTailscaleStatus): Promise<SshHost[]> {
  return mergeSshHosts(readSshConfigHosts(home), tailnetHosts(await tailscale()));
}
