import type { Option } from 'commander';
import { extractRootTuiEntry } from './root-tui-entry.js';

// Only unambiguous root commands take the small registrar path. Root help,
// unknown commands and unrecognized global flags keep the complete tree.
const INDEX_FAST_ROOTS = new Set(['a2a', 'agent-env', 'away', 'bench', 'brief', 'card', 'connect', 'control', 'docs', 'doctor', 'fleet', 'flow', 'freeze', 'graph', 'guardian', 'immune', 'import', 'intake', 'know', 'labels', 'launch-head', 'leader', 'live', 'llm', 'loop', 'machine', 'make', 'memory', 'memory-backfill', 'msg', 'notify', 'ops', 'outputs', 'playbook', 'plugin', 'pod', 'provider', 'pty', 'publish', 'questions', 'relay', 'release', 'repo', 'research', 'res', 'resource', 'retro', 'role', 'rtcu', 'runs', 'schedule', 'seat', 'shadow', 'skills', 'start', 'statusline', 'storage', 'tasks', 'watch', 'where']);
export function selectedIndexFastRoot(args: readonly string[], audit: boolean): string | undefined {
  if (audit || process.env.ELANOUS_FAST_ROOT === '0') return undefined;
  let index = 0;
  while (index < args.length && args[index]?.startsWith('-')) {
    const flag = args[index]!;
    index++;
    if (flag === '--test' || flag.startsWith('--test=')) continue;
    if (flag === '--config-dir' || flag === '--test-state-dir') {
      if (!args[index] || args[index]!.startsWith('-')) return undefined;
      index++;
      continue;
    }
    if (flag.startsWith('--config-dir=') || flag.startsWith('--test-state-dir=')) continue;
    return undefined;
  }
  const root = args[index];
  // We cannot know every registrar's local options before it is loaded. Keep
  // only universally recognized help (and where's measured JSON action) on
  // the small path; all other options take the complete parser.
  const fastOptions = new Set(root === 'where' ? ['--help', '-h', '--json'] : ['--help', '-h']);
  const graphVariant = root === 'graph' && args[index + 1] === 'variant';
  const graphStatus = root === 'graph' && args[index + 1] === 'runs' && args[index + 2] === 'status';
  if (graphVariant) for (const option of ['--plan', '--run', '--dry-run', '--json']) fastOptions.add(option);
  if (graphStatus) fastOptions.add('--json');
  const watchAdd = root === 'watch' && args[index + 1] === 'add';
  if (watchAdd) {
    for (const option of ['--when', '--every', '--until']) fastOptions.add(option);
  }
  if (args.slice(index + 1).some(arg => arg.startsWith('-') && !fastOptions.has(watchAdd ? arg.split('=', 1)[0]! : arg))) return undefined;
  return root && (INDEX_FAST_ROOTS.has(root) || root === 'secret') ? root : undefined;
}
// An explicit `--tui next` launch does not dispatch a CLI subcommand. Keep command
// registrars out of the first-frame path while retaining the full tree for
// help, unknown commands and unrecognized global flags.
export function selectedIndexNextTuiRoot(args: readonly string[]): '__tui_next__' | undefined {
  if (process.env.ELANOUS_FAST_ROOT === '0') return undefined;
  const rootTui = extractRootTuiEntry(args);
  if (rootTui.error || rootTui.entry !== 'next') return undefined;
  const remaining = rootTui.args.filter((arg) => arg !== '--test' && !arg.startsWith('--test=') && arg !== '--');
  return remaining.length === 0 ? '__tui_next__' : undefined;
}

/** Root help and the first two command tokens, without emitting Commander events. */
export interface SelectedRootArgs {
  command: string | undefined;
  next: string | undefined;
  rootHelp: boolean;
}

export function selectedRootArgs(options: readonly Option[], argv: readonly string[], from?: string): SelectedRootArgs {
  const args = argv.slice(from === 'user' ? 0 : from === 'electron' ? 1 : 2);
  // parseOptions() emits Commander option events, so do not run it before the
  // real parse. Only inspect leading root options; a subcommand owns the rest.
  let position = 0;
  let rootHelp = args.length === 0;
  while (position < args.length) {
    const token = args[position];
    if (token === '--') { position++; break; }
    if (token === '--help' || token === '-h' || token === '--help-all') {
      rootHelp = true;
      position++;
      continue;
    }
    const option = options.find((item) => token === item.long || token === item.short
      || (item.long && token.startsWith(`${item.long}=`)));
    if (!option) {
      if (token.startsWith('-')) { position++; continue; }
      break;
    }
    position++;
    if (option.required && !token.includes('=')) position++;
    else if (option.optional && position < args.length && !args[position].startsWith('-')) position++;
  }
  return { command: args[position], next: args[position + 1], rootHelp };
}
