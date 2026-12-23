// The installed CLI inventories its own Commander tree, including hidden commands.
// Only a successful snapshot of the current install can authorize an action.
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ProfilePorts } from '../agent-rights/profile.js';
import { liveInstallProbe } from '../serve-upgrade-watch/index.js';
import type { collectCommandEntrances } from '../../self-dev/entrance-inventory.js';

type Entrance = Pick<ReturnType<typeof collectCommandEntrances>[number], 'path' | 'aliases' | 'options'>;
export type CommandTable = readonly Entrance[];
export type CommandSource = (binary: string, timeoutMs: number) => CommandTable;

function validTable(table: CommandTable): boolean {
  if (!Array.isArray(table) || table.length === 0) return false;
  const validEntries = table.every((e: Entrance) =>
    Array.isArray(e.path) && e.path.length > 0 && e.path.every(word => typeof word === 'string' && word.length > 0)
    && Array.isArray(e.aliases) && e.aliases.every(alias => typeof alias === 'string')
    && Array.isArray(e.options) && e.options.every(option => typeof option.flags === 'string'));
  if (!validEntries) return false;
  const paths = new Set(table.map(e => e.path.join('\0')));
  // A truncated inventory must not turn a known group into a permissive leaf.
  for (const group of ['msg', 'work']) {
    if (paths.has(group) && !table.some(e => e.path.length === 2 && e.path[0] === group)) return false;
  }
  return table.every(e => e.path.length === 1 || paths.has(e.path.slice(0, -1).join('\0')));
}

export function commandSource(identity: (binary: string) => string | undefined, read: CommandSource): CommandSource {
  const cache = new Map<string, { revision: string; table: CommandTable }>();
  return (binary, timeoutMs) => {
    const revision = identity(binary);
    const hit = cache.get(binary);
    if (revision && hit?.revision === revision) return hit.table;
    cache.delete(binary);
    try {
      const table = read(binary, timeoutMs);
      if (!validTable(table) || revision !== identity(binary)) return [];
      if (revision) cache.set(binary, { revision, table });
      return table;
    } catch { return []; }
  };
}

const probe = liveInstallProbe();
function targetIdentity(binary: string): string | undefined {
  const resolved = Bun.which(binary, process.env.PATH ? { PATH: process.env.PATH } : undefined);
  const seen = installSeenFrom(binary, process.cwd());
  if (seen) return seen;
  const installId = probe?.installed()?.id;
  if (!resolved) return installId;
  let real = resolved;
  try { real = realpathSync(resolved); } catch { /* keep resolved */ }
  let stamp = '';
  try {
    const st = statSync(real);
    stamp = `${st.ino}:${st.mtimeMs}`;
  } catch { /* unreadable */ }
  return `${installId ?? ''}|${real}|${stamp}`;
}

export const installedCommands = commandSource(targetIdentity, (binary, timeout) => {
  const r = Bun.spawnSync([binary, 'self', 'entrances', '--json'], { timeout, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  return r.exitCode === 0 ? JSON.parse(r.stdout.toString()).entrances : [];
});

/** Which build `binary` runs when it is started in `cwd`: the launcher file and the `current` link of its own install. The launcher is the
 *  same file across installs, so without that link nothing says what it runs · null = unknown, ask every time. */
export function installSeenFrom(binary: string, cwd: string): string | null {
  try {
    const found = Bun.which(binary, { cwd, PATH: process.env.PATH ?? '' });
    if (!found) return null;
    const real = realpathSync(found), file = statSync(real), link = join(dirname(real), '..', 'current');
    return [real, file.ino, file.mtimeMs, realpathSync(link), lstatSync(link).mtimeMs].join('|');
  } catch { return null; }
}

// VOCABULARY-ASKED-ONCE (12-23: a guardian round spent 114 of its 569 s asking the same installed CLI for its command list again before
// every command its brain picked). One list per caller, command and install. A new install, or an install nobody can name, is asked.
const asked = new WeakMap<ProfilePorts, Map<string, { install: string; table: CommandTable }>>();

// SSH and checkout commands may target a different revision. Ask that exact CLI, using the same approved transport and cwd. `installed` =
// the local command whose install can be named; the others are asked every time.
export function targetCommands(ports: ProfilePorts, prefix: readonly string[], timeoutMs: number, cwd?: string, installed?: string): CommandTable {
  const install = () => (installed ? ports.installOf?.(installed, cwd) ?? null : null);
  try {
    const key = JSON.stringify([prefix, cwd ?? '']);
    const known = asked.get(ports) ?? new Map<string, { install: string; table: CommandTable }>();
    // An install switched while the list was read: that list may be the old build's. Read once more, and refuse if it moves again
    // or can no longer be named.
    let named = false;
    for (const _ of ['first', 'again']) {
      const before = install(), hit = known.get(key);
      if (named && !before) return [];
      named = before !== null;
      if (before && hit?.install === before) return hit.table;
      const r = ports.exec([...prefix, 'self', 'entrances', '--json'], timeoutMs, cwd);
      if (before !== install()) continue;
      const table = r.rc === 0 ? JSON.parse(r.out).entrances : [];
      if (!validTable(table)) return [];
      if (before) asked.set(ports, known.set(key, { install: before, table }));
      return table;
    }
    return [];
  } catch { return []; }
}

const children = (table: CommandTable, path: readonly string[]) =>
  table.filter(e => e.path.length === path.length + 1 && path.every((word, i) => word === e.path[i]));

export function actionPrompt(table: CommandTable): string {
  if (!validTable(table)) return 'vocabulary gap — 설치본 명령표 조회 실패 · eln 실행 보류';
  const names = (group: string) => children(table, [group]).map(e => e.path.at(-1)!);
  const msg = names('msg');
  const work = names('work');
  return [
    msg.includes('thread') && '우편 한 건: eln msg thread <id>',
    work.includes('who') && '칸 한 건(담당·근거): eln work who <cell>',
    msg.length && `eln msg {${msg.join('|')}}`,
    work.length && `eln work {${work.join('|')}}`,
    `eln {${children(table, []).map(e => e.path[0]).join('|')}} · 하위 명령은 --help로 확인`,
  ].filter(Boolean).join(' · ');
}

// Resolve command words only. Once a leaf is reached the remaining words are its arguments.
export function vocabularyGap(table: CommandTable, args: readonly string[]): string | null {
  if (!validTable(table)) return 'vocabulary gap — 설치본 명령표 조회 실패';
  let path: readonly string[] = [];
  let options: Entrance['options'] = [];
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!;
    const choices = children(table, path);
    if (!choices.length) return null;
    if (word.startsWith('-')) {
      const flag = word.split('=')[0]!;
      const option = options.find(o => o.flags.split(/[ ,|]+/u).includes(flag));
      if (!word.includes('=') && (option?.flags.includes('<') || flag === '--config-dir')) i++;
      continue;
    }
    const next = choices.find(e => e.path.at(-1) === word || e.aliases.includes(word));
    if (!next) return `vocabulary gap — ${[...path, word].join(' ')} · eln ${path.length ? path.join(' ') + ' ' : ''}--help`;
    path = next.path;
    options = next.options;
  }
  return null;
}
