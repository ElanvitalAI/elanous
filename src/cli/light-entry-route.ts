import { decisionListSince } from './decision-list-since.js';

export type LightCliRoute = 'msg' | 'decisions' | 'release' | 'release-set' | 'release-landed' | 'tasks' | 'tasks-read' | 'tasks-advance' | 'pr-land' | 'pty' | 'logs' | 'config' | 'q' | 'side' | 'work' | 'gateway' | 'loop-dump' | 'loop-agent' | 'hq-fence' | 'fed' | 'usage';

const VALUE_FLAGS = new Set(['--config-dir', '--test-state-dir']);
const HOT_ROOTS = new Set(['msg', 'decisions', 'pty', 'logs', 'tasks']);
const ROOT_GLOBAL_FLAGS = new Set(['--test', '--config-dir', '--test-state-dir', '--state-dir', '--remote', '-r', '--name', '--help-all', '--version', '-V']);
const LOG_SUBCOMMANDS = new Set([
  'instances', 'level', 'timeline', 'durations', 'model-input', 'degenerate', 'fields', 'unclosed', 'abandoned-draft-prs',
]);
const LOG_VALUE_FLAGS = new Set([
  '--level', '--surface', '--space', '--category', '--exact-category', '--axis', '--event', '--grep',
  '--rework-recurrence-disagreement', '--since', '--until', '--before', '--session', '--limit', '--threshold', '--instance',
]);
const LOG_BOOLEAN_FLAGS = new Set([
  '-h', '--help', '-f', '--follow', '--list-categories', '--list-events', '--explain', '--top-failures', '--json', '--json-data', '--test', '--all', '--include-test',
]);

function isRootGlobalFlag(arg: string): boolean {
  return [...ROOT_GLOBAL_FLAGS].some(flag => arg === flag || arg.startsWith(`${flag}=`))
    || (arg.startsWith('-') && !arg.startsWith('--') && (arg.startsWith('-r') && arg.length > 2 || arg.slice(1).includes('V')));
}

function isSupportedLogsShape(args: readonly string[]): boolean {
  for (let index = 1; index < args.length; index += 1) {
    const token = args[index]!;
    if (token.startsWith('-')) {
      const equals = token.indexOf('=');
      const flag = equals < 0 ? token : token.slice(0, equals);
      if (LOG_BOOLEAN_FLAGS.has(flag)) continue;
      if (!LOG_VALUE_FLAGS.has(flag)) return false;
      if (equals < 0) index += 1;
      continue;
    }
    return LOG_SUBCOMMANDS.has(token);
  }
  return true;
}

function hasValidDecisionsSince(args: readonly string[]): boolean {
  for (let index = 2; index < args.length; index += 1) {
    const token = args[index]!;
    if (token === '--since') {
      const value = args[index + 1];
      if (value === undefined || value.startsWith('-')) return false;
      try { decisionListSince(value); return true; } catch { return false; }
    }
    if (token.startsWith('--since=')) {
      try { decisionListSince(token.slice('--since='.length)); return true; } catch { return false; }
    }
  }
  return true;
}

/** Select lightweight operational paths whose CLI modules can stand alone. */
export function selectLightCliRoute(args: readonly string[]): LightCliRoute | undefined {
  const command: string[] = [];
  let index = 0;
  while (index < args.length && args[index]!.startsWith('-')) {
    const flag = args[index]!;
    index += 1;
    if ([...VALUE_FLAGS].some(value => flag.startsWith(`${value}=`))) continue;
    if (VALUE_FLAGS.has(flag)) {
      if (index >= args.length || args[index]!.startsWith('-')) return undefined;
      index += 1;
      continue;
    }
    // Only flags removed by the pre-import isolation helpers can safely
    // precede a light route. Other root flags keep their original parser.
    if (flag !== '--test' && !flag.startsWith('--test=')) return undefined;
  }
  for (const token of args.slice(index)) {
    if (token.startsWith('-')) break;
    command.push(token);
  }

  if ((command[0] === 'q' || command[0] === 'shell-init')
    && args.slice(index + 1).every(token => !token.startsWith('-') || ['--', '--raw', '-h', '--help'].includes(token))) return 'q';

  // These operational roots are the hot router. Keep all root flags and
  // every leading-option form on the full entry so its isolation/bootstrap
  // parser remains the sole owner of those semantics.
  if (HOT_ROOTS.has(command[0] ?? '') && (args[0] !== command[0] || args.some(isRootGlobalFlag))) return undefined;

  if (command[0] === 'msg' && ['list', 'post', 'ack', 'watch'].includes(command[1] ?? '')) return 'msg';
  if (command[0] === 'decisions' && command[1] === 'list') return hasValidDecisionsSince(args) ? 'decisions' : undefined;
  // --reveal has an audit-log contract owned by the full CLI.
  if (command[0] === 'config' && command[1] === 'get' && !args.some(arg => arg === '--reveal' || arg.startsWith('--reveal='))) return 'config';
  if (command[0] === 'release' && command[1] === 'checklist' && command[2] === 'set') return 'release-set';
  if (command[0] === 'release' && command[1] === 'checklist' && command[2] === 'landed-but-yellow') return 'release-landed';
  if (command[0] === 'release' && command[1] === 'checklist'
    && (command[2] === 'status' || command[2] === 'list' || command[2] === 'load')) return 'release';
  // CLI-ENTRY-LAZY — list·show 는 그 둘만 등록한다(tasks-read-cli.ts · board·shadow·mission 클러스터 0).
  if (command[0] === 'tasks' && command[1] === 'advance') return 'tasks-advance';
  if (command[0] === 'tasks' && (command[1] === 'list' || command[1] === 'show')) return 'tasks-read';
  // 하위 목록 도움말은 전체 등록부가 그린다 — 무거운 모듈은 그 등록부 안에서 실행 때만 싣는다.
  if (command[0] === 'tasks' && ((command[1] === 'hand' && args.includes('--help'))
    || (command.length === 1 && args.length === 2 && (args[1] === '--help' || args[1] === '-h')))) return 'tasks';
  if (command[0] === 'pr' && command[1] === 'land') return 'pr-land';
  if (command[0] === 'pty' && ['list', 'snapshot', 'text', 'state'].includes(command[1] ?? '')) return 'pty';
  if (command[0] === 'side' && ['serve', 'ls', 'new', 'read', 'send', 'where', 'side'].includes(command[1] ?? '')) return 'side';
  if (command[0] === 'logs' && isSupportedLogsShape(args)) return 'logs';
  // CLI-LAZY-IMPORT — every `work …` subcommand is a dynamic-import action on its own registrar (src/cli/work-cli.ts).
  // Bare `work` / `work --help` too: its help lists only the work group. Positional options: a flag after `work`
  // (`--version <v>` · `--json`) belongs to the work subcommand, so only the argv[0] form routes here.
  if (command[0] === 'work' && args[0] === 'work' && !args.some(arg => arg === '--help-all')) return 'work';
  // COORD-PROBE-30M — `loop dump` / `loop probe` read ledgers only (the 30-min homeostasis probe runs on this lane) · argv[0] form only.
  if (command[0] === 'loop' && (command[1] === 'dump' || command[1] === 'probe') && args[0] === 'loop' && !args.some(arg => arg === '--help-all')) return 'loop-dump';
  // CLI-SPAWN-LIGHT — the HQ spawn mix (12-05 gcp1 sample): loop agent/body ticks fired by graph code nodes, the fenced crontab
  // wrapper, fed-state reads/writes and the dashboard's usage probes each paid the full tree (~3,960 modules · ~2.5 CPU-s).
  // argv[0] form only (a leading root flag keeps the full parser) · `--help-all` keeps the full tree.
  if (args[0] === command[0] && !args.some(arg => arg === '--help-all')) {
    if (command[0] === 'loop' && (command[1] === 'agent' || command[1] === 'body')) return 'loop-agent';
    if (command[0] === 'hq' && command[1] === 'fence') return 'hq-fence';
    if (command[0] === 'fed' && ['record', 'kpi', 'show', 'backfill'].includes(command[1] ?? '')) return 'fed';
    if (command[0] === 'usage') return 'usage';
  }
  // `git …` / `gh …` gateway: passthrough args (leading options belong to git/gh, not to the root) — only argv[0] form.
  if ((command[0] === 'git' || command[0] === 'gh') && args[0] === command[0]) return 'gateway';
  return undefined;
}
