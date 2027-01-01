import { decisionListSince } from './decision-list-since.js';

import { cliLightPolicy, type LightCliRoute } from './light-cli-policy.js';

export type { LightCliRoute } from './light-cli-policy.js';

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

function lightCliRootIndex(args: readonly string[]): number | undefined {
  let index = 0;
  while (index < args.length && args[index]!.startsWith('-')) {
    const flag = args[index++]!;
    if ([...VALUE_FLAGS].some(value => flag.startsWith(`${value}=`))) continue;
    if (VALUE_FLAGS.has(flag)) { if (index >= args.length || args[index]!.startsWith('-')) return undefined; index++; continue; }
    // Only flags removed by the pre-import isolation helpers can precede a light route.
    if (flag !== '--test' && !flag.startsWith('--test=')) return undefined;
  }
  return index;
}

/** The root selected by the light parser, including isolation flags. */
export function lightCliRoot(args: readonly string[]): string | undefined {
  const index = lightCliRootIndex(args);
  return index === undefined ? undefined : args[index];
}

/** Select lightweight operational paths whose CLI modules can stand alone. */
export function selectLightCliRoute(args: readonly string[]): LightCliRoute | undefined {
  const command: string[] = [];
  const index = lightCliRootIndex(args);
  if (index === undefined) return undefined;
  for (const token of args.slice(index)) {
    if (token.startsWith('-')) break;
    command.push(token);
  }

  if (args.includes('--help-all')) return undefined;

  // Existing hot roots keep their original ownership of root flags.
  if (HOT_ROOTS.has(command[0] ?? '') && (args[0] !== command[0] || args.some(isRootGlobalFlag))) return undefined;

  const route = cliLightPolicy()?.routes.find(row =>
    row.argv.every((token, position) => token === command[position]
      || (position === 0 && row.aliases?.includes(command[position] ?? '')))
    && (!row.subs || row.subs.includes(command[row.argv.length] ?? '')));
  if (!route) return undefined;
  if (route.argv0 && args[0] !== command[0]) return undefined;
  switch (route.id) {
    case 'doctor': {
      // Keep diagnostics and their pre-action hooks on the full registry.
      const tail = args.slice(index + 1).filter(token => token !== '--json');
      if (tail[0] !== 'remedy' && !(tail.length === 1 && ['--help', '-h', '--version', '-V'].includes(tail[0]!))) return undefined;
      break;
    }
    case 'q':
      if (!args.slice(index + 1).every(token => !token.startsWith('-') || ['--', '--raw', '-h', '--help'].includes(token))) return undefined;
      break;
    case 'decisions':
      if (!hasValidDecisionsSince(args)) return undefined;
      break;
    case 'config':
      // --reveal has an audit-log contract owned by the full CLI.
      if (args.some(arg => arg === '--reveal' || arg.startsWith('--reveal='))) return undefined;
      break;
    case 'tasks':
      if (!((command[1] === 'hand' && args.includes('--help'))
        || (command.length === 1 && args.length === 2 && (args[1] === '--help' || args[1] === '-h')))) return undefined;
      break;
    case 'side-help':
      if (!(command.length === 1 && args.slice(index + 1).length === 1 && (args[index + 1] === '--help' || args[index + 1] === '-h'))) return undefined;
      break;
    case 'side-widget-ls':
      if (args.slice(index).length !== 3) return undefined;
      break;
    case 'logs':
      if (!isSupportedLogsShape(args)) return undefined;
      break;
    case 'loop-activity':
      if (args.slice(index).join('\0') !== 'loop\0activity\0--json'
        || args.slice(0, index).some(arg => arg !== '--test' && !arg.startsWith('--test='))) return undefined;
      break;
    case 'loop-trigger-tick':
    case 'loop-trigger-launch': // one positional: the run id
      if (command.length !== route.argv.length + (route.id === 'loop-trigger-launch' ? 1 : 0)
        || args.slice(index + route.argv.length).some(arg => isRootGlobalFlag(arg) && arg !== '--config-dir' && !arg.startsWith('--config-dir='))) return undefined;
      break;
    default:
      // New routes allow the isolation switch but leave other globals to index.
      if (route.isolated && args.some(arg => isRootGlobalFlag(arg)
        && arg !== '--test' && !arg.startsWith('--test='))) return undefined;
  }
  return route.id;
}
