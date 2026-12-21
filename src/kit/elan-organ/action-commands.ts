// The installed CLI inventories its own Commander tree, including hidden commands.
// Only a successful snapshot of the current install can authorize an action.
import { realpathSync, statSync } from 'node:fs';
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

// SSH and checkout commands may target a different revision. Ask that exact CLI,
// using the same approved transport and cwd, without caching a local install identity.
export function targetCommands(ports: ProfilePorts, prefix: readonly string[], timeoutMs: number, cwd?: string): CommandTable {
  try {
    const r = ports.exec([...prefix, 'self', 'entrances', '--json'], timeoutMs, cwd);
    const table = r.rc === 0 ? JSON.parse(r.out).entrances : [];
    return validTable(table) ? table : [];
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
