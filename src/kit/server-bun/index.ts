// SERVER-BUN-PIN: the Bun our own machines run (graphs/policies/server-bun.yaml). Customers follow `.bun-version`.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { withOpsValues } from '../ops-values/reader.js';

export interface ServerBunPolicy { version: string; check: string | null; repairFailuresBeforeReplace: number; sums: (version: string, platform?: string) => string | undefined }

export function serverBunPolicy(root = resolve(import.meta.dir, '../../..'), stateRoot?: string): ServerBunPolicy {
  const text = readFileSync(join(root, 'graphs/policies/server-bun.yaml'), 'utf8');
  const doc = withOpsValues('server-bun.yaml', parse(text), { stateRoot }) as { version?: unknown; check?: unknown; repair_failures_before_replace?: unknown; sha256?: Record<string, Record<string, string>> };
  const version = String(doc.version), check = String(doc.check);
  if (!/^\d+\.\d+\.\d+$/u.test(version)) throw new Error('server-bun.yaml: version must be exact');
  if (check !== 'none' && !/^\d+\.\d+\.\d+$/u.test(check)) throw new Error('server-bun.yaml: check must be exact or none');
  const repairFailuresBeforeReplace = doc.repair_failures_before_replace ?? 2;
  if (!Number.isSafeInteger(repairFailuresBeforeReplace) || (repairFailuresBeforeReplace as number) < 1) throw new Error('server-bun.yaml: repair_failures_before_replace must be positive');
  return { version, check: check === 'none' ? null : check, repairFailuresBeforeReplace: repairFailuresBeforeReplace as number, sums: (v, platform = `${process.platform}-${process.arch}`) => doc.sha256?.[v]?.[platform] };
}

const sumOf = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
export const keptBun = (home: string, version: string) => join(home, `.bun-${version}`, 'bun');
export const liveBun = (home: string) => join(home, '.bun/bin/bun');
/** The folder of a kept Bun as a word of a shell script for another host; `version` may be a shell expression. */
export const keptBunShellDir = (version: string) => '"$HOME"/' + `.bun-${version}`;

/** The file of one version, only when it is the official one. */
export function officialBun(version: string, policy: ServerBunPolicy, home = homedir()): { file: string } | { why: string } {
  const file = keptBun(home, version), want = policy.sums(version);
  if (!want) return { why: `no sum for ${version} on ${process.platform}-${process.arch}` };
  if (!existsSync(file)) return { why: `${file} is not there` };
  return sumOf(file) === want ? { file } : { why: `${file} is not the official file` };
}

const FETCH = `set -e; case "$(uname -sm)" in "Linux x86_64") n=bun-linux-x64;; "Linux aarch64") n=bun-linux-aarch64;; "Darwin arm64") n=bun-darwin-aarch64;; *) exit 1;; esac
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
curl -fsSL --max-time 150 -o "$t/b.zip" "https://github.com/oven-sh/bun/releases/download/bun-v$1/$n.zip"
unzip -oq "$t/b.zip" -d "$t" || python3 -m zipfile -e "$t/b.zip" "$t"
mkdir -p "$2"; chmod 755 "$t/$n/bun"; cp "$t/$n/bun" "$2/.bun-$$"; mv "$2/.bun-$$" "$2/bun"`;

/** The same move as one command for another host: it needs nothing there but curl. NEW-SPOT-HAS-OUR-BUN (12-29): the command before it ran this file
 *  out of the host's checkout and only when that was equal to HQ's own. A new spot starts from an image of 12-23 and an older one has an older
 *  checkout, so it never moved anything there: Bun 1.4.2 stayed, the catch-up broke on it, and two failed repairs would have replaced the server.
 *  Exit 0 only when the live file is the pinned version. The live file changes by one rename, after the sum and a real start of the version there. */
export function serverBunShell(policy: ServerBunPolicy): string {
  const sums = ([['Linux x86_64', 'linux-x64'], ['Linux aarch64', 'linux-arm64'], ['Darwin arm64', 'darwin-arm64']] as const)
    .map(([os, name]) => `"${os}") want=${policy.sums(policy.version, name) ?? ''};;`).join(' ');
  return `v=${policy.version}; live="$HOME/.bun/bin/bun"; kept=${keptBunShellDir('$v')}; want=
[ -x "$live" ] || exit 1
was=$("$live" --version 2>/dev/null)
if [ "$was" != "$v" ]; then
  case "$(uname -sm)" in ${sums} esac
  [ -n "$want" ] || { echo "server bun: no sum for this machine"; exit 1; }
  is() { [ "$({ sha256sum "$1" 2>/dev/null || shasum -a 256 "$1" 2>/dev/null; } | cut -d ' ' -f1)" = "$want" ]; }
  is "$kept/bun" || bash -c '${FETCH.replaceAll("'", `'"'"'`)}' server-bun "$v" "$kept" || { echo "server bun: the download failed"; exit 1; }
  is "$kept/bun" || { echo "server bun: not the official file"; exit 1; }
  [ "$("$kept/bun" --version 2>/dev/null)" = "$v" ] || { echo "server bun: $v does not start"; exit 1; }
  eln="$HOME/.local/share/elanous/current/node_modules/elanous/bin/elanous.mjs"
  [ ! -f "$eln" ] || "$kept/bun" "$eln" --version >/dev/null 2>&1 || { echo "server bun: elanous does not start with $v"; exit 1; }
  # The version in use stays beside the others, so going back needs no download.
  case "$was" in ''|*[!0-9.]*) ;; *) old=${keptBunShellDir('$was')}; [ -e "$old/bun" ] || { mkdir -p "$old" && cp "$live" "$old/bun.$$" && mv "$old/bun.$$" "$old/bun"; } || exit 1;; esac
  cp "$kept/bun" "$live.next-$$" && chmod 755 "$live.next-$$" && mv -f "$live.next-$$" "$live" || { rm -f "$live.next-$$"; exit 1; }
  echo "server bun: \${was:-unknown} -> $v"
fi
[ "$("$live" --version 2>/dev/null)" = "$v" ]`;
}

export interface ServerBunMove { outcome: 'kept' | 'moved'; said: string; undo: () => boolean }
export interface ServerBunPorts { home?: string; stateRoot?: string; run?: (file: string, args: string[]) => { status: number | null; stdout: string } }

/** Put the pinned Bun at ~/.bun/bin/bun. The live file is replaced by one rename, so running processes keep theirs. Anything unexpected keeps it. */
export function moveServerBun(root: string, ports: ServerBunPorts = {}): ServerBunMove {
  const home = ports.home ?? homedir(), live = liveBun(home);
  const run = ports.run ?? ((file, args) => { const r = spawnSync(file, args, { encoding: 'utf8', timeout: 180_000 }); return { status: r.status, stdout: r.stdout ?? '' }; });
  const keep = (why: string): ServerBunMove => ({ outcome: 'kept', said: `server bun: ${why}`, undo: () => true });
  let next = '';
  try {
    if (!existsSync(live)) return keep(`${live} is not there`);
    const policy = serverBunPolicy(root, ports.stateRoot), before = run(live, ['--version']).stdout.trim();
    if (before === policy.version) return keep(`${before} already`);
    if (!/^\d+\.\d+\.\d+$/u.test(before)) return keep('the version in use cannot be read');
    // A machine made after the last roll-out has no such file yet: take the official zip. The sum below decides, not where it came from.
    if (!existsSync(keptBun(home, policy.version)) && policy.sums(policy.version)) run('bash', ['-c', FETCH, 'server-bun', policy.version, dirname(keptBun(home, policy.version))]);
    const want = officialBun(policy.version, policy, home);
    if ('why' in want) return keep(`stays on ${before}: ${want.why}`);
    const put = (from: string) => { next = `${live}.next-${process.pid}`; copyFileSync(from, next); chmodSync(next, 0o755); renameSync(next, live); };
    // The version in use stays beside the others, so going back needs no download.
    const old = keptBun(home, before);
    if (!existsSync(old)) { mkdirSync(dirname(old), { recursive: true }); copyFileSync(live, `${old}.${process.pid}`); chmodSync(`${old}.${process.pid}`, 0o755); renameSync(`${old}.${process.pid}`, old); }
    // A real start of this build, not only the runtime's own version.
    if (run(want.file, ['--version']).stdout.trim() !== policy.version) return keep(`stays on ${before}: ${policy.version} does not start`);
    if (run(want.file, [join(root, 'bin/elanous.mjs'), '--version']).status !== 0) return keep(`stays on ${before}: elanous does not start with ${policy.version}`);
    put(want.file);
    return { outcome: 'moved', said: `server bun: ${before} → ${policy.version}`, undo: () => { try { put(old); return true; } catch { return false; } } };
  } catch (error) {
    if (next) rmSync(next, { force: true });
    return keep(`unchanged: ${error instanceof Error ? error.message : String(error)}`);
  }
}

if (import.meta.main) console.log(moveServerBun(resolve(import.meta.dir, '../../..')).said);
