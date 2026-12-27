import type { Command } from 'commander';
import { program } from '../index.js';
import { CLI_ROOT_GRADES } from './cli-root-grades.js';
import type { Maturity, Role } from './feature-maturity.js';
import { FEATURE_ACCESS_RESTRICTED } from '../members/feature-access-index.js';
import type { FeatureViewer } from '../members/feature-access.js';

/** Commander owns aliases; the table contains canonical command names only. */
export function cliRootMaturity(name: string, commands: readonly Command[] = program.commands): Maturity | undefined {
  const command = commands.find((entry) => entry.name() === name || entry.aliases().includes(name));
  const canonical = command?.name() ?? name;
  return Object.prototype.hasOwnProperty.call(CLI_ROOT_GRADES, canonical)
    ? CLI_ROOT_GRADES[canonical as keyof typeof CLI_ROOT_GRADES]
    : undefined;
}

export function cliRootVisibleFor(name: string, role: Role, { showAll }: { showAll: boolean }, commands: readonly Command[] = program.commands): boolean {
  const grade = cliRootMaturity(name, commands);
  if (!grade || grade === 'system') return false;
  if (showAll || role === 'owner') return true;
  return grade === 'stable' || (role === 'contributor' && (grade === 'beta' || grade === 'tool'));
}

/** Root --help first screen (SETUP-HELP-SLIM): the three stable onboarding commands. */
export const FIRST_SCREEN_COMMANDS: readonly string[] = ['start', 'setup', 'ask'];
const originalDescriptions = new WeakMap<Command, string>();

/**
 * Only help is filtered: Commander still dispatches explicitly typed commands.
 * firstScreen narrows the visible set to FIRST_SCREEN_COMMANDS and showAll wins over it;
 * the caller opts in per role — the wired default (deferred slice) enables it for the
 * general role only, so owner/contributor keep today's list.
 */
export function filterCliRootHelp(commands: readonly Command[], role: Role, showAll: boolean, firstScreen: boolean = false, viewer?: FeatureViewer): { shown: number; hidden: number } {
  const firstScreenActive = firstScreen && !showAll;
  let shown = 0;
  let hidden = 0;
  for (const command of commands) {
    const grade = cliRootMaturity(command.name(), commands);
    if (!grade) throw new Error(`cliRoot 에 등급 없는 명령: ${command.name()}`);
    const decision = FEATURE_ACCESS_RESTRICTED.includes(command.name())
      ? (require('../members/feature-access.js') as typeof import('../members/feature-access.js')).mayUseFeature(command.name(), viewer)
      : { allowed: true, state: 'open' as const };
    const description = originalDescriptions.get(command) ?? command.description();
    originalDescriptions.set(command, description);
    command.description(`${description}${decision.state === 'preview' ? ' · 미리 보기 / Preview' : decision.state === 'hidden' ? ' · 공개 전 / Not yet public' : ''}`);
    const visible = decision.allowed && cliRootVisibleFor(command.name(), role, { showAll }, commands)
      && (!firstScreenActive || FIRST_SCREEN_COMMANDS.includes(command.name()));
    (command as Command & { _hidden: boolean })._hidden = !visible;
    if (visible) shown++;
    else hidden++;
  }
  return { shown, hidden };
}
