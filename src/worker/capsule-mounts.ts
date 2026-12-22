import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** Mount listing for capsule workspace removal: /proc/self/mountinfo on Linux, /sbin/mount on macOS. */

export interface MountPorts {
  platform?: string;
  readFile?: (path: string) => string;
  run?: (command: string, args: readonly string[]) => string;
}

// mountinfo escapes spaces, tabs and newlines as \040 \011 \012.
export function parseMountinfo(text: string): string[] {
  return text.split('\n').map(l => l.split(' ')[4]?.replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))).filter(m => m);
}

// /sbin/mount output: /dev/disk3s1 on /System/Volumes/Data (apfs, local, journaled).
// The mount point can contain spaces, ' on ' and parentheses, so take the text between
// the first ' on ' and the last ' ('.
export function parseBsdMount(text: string): string[] {
  const points: string[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const on = trimmed.indexOf(' on ');
    if (on < 0) continue;
    const open = trimmed.lastIndexOf(' (');
    if (open <= on + 4) continue;
    const point = trimmed.slice(on + 4, open);
    if (point) points.push(point);
  }
  return points;
}

// Any read or command failure must propagate: the caller retains the folder instead of
// removing it with an unknown mount list.
export function mountPoints(ports: MountPorts = {}): string[] {
  const platform = ports.platform ?? process.platform;
  const readFile = ports.readFile ?? ((path: string) => readFileSync(path, 'utf8'));
  const run = ports.run ?? ((command: string, args: readonly string[]) => execFileSync(command, [...args], { encoding: 'utf8' }));
  if (platform === 'linux') return parseMountinfo(readFile('/proc/self/mountinfo'));
  if (platform === 'darwin') return parseBsdMount(run('/sbin/mount', []));
  throw Error(`Mount listing unsupported on platform: ${platform}`);
}

// A mount point equals the path or lies inside it. '/a/b' is not inside '/a/bc'.
// The caller passes a realpath, so no /private/var aliasing is handled here.
export function mountedUnder(path: string, points: readonly string[]): boolean {
  const prefix = path.endsWith('/') ? path : path + '/';
  return points.some(m => m === path || m.startsWith(prefix));
}
