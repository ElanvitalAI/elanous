import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { cliLightPolicy } from './light-cli-policy.js';
import { effectiveStateRoot } from '../instance/resolve.js';

export type CliSpawnRoute = 'light' | 'index-fast' | 'full';

const stages = ['bun', 'modules', 'defender', 'bunCache', 'config'] as const;

function windowsStartup(args: readonly string[], wallMs: number) {
  if (process.platform !== 'win32') return;
  const command = args.length === 1 && args[0] === '--version' ? '--version'
    : args.length === 2 && args[0] === 'doctor' && args[1] === '--help' ? 'doctor --help' : undefined;
  if (!command) return;
  // Native profilers can supply User Timing spans. Never attribute unobserved time
  // to Defender or cache, or sum potentially overlapping spans for the verdict.
  const stagesMs: Partial<Record<typeof stages[number], number>> = {};
  for (const stage of stages) {
    const spans = performance.getEntriesByName(`eln.startup.${stage}`, 'measure');
    if (spans.length) stagesMs[stage] = spans.reduce((sum, span) => sum + span.duration, 0);
  }
  const budgetMs = cliLightPolicy()?.kpi?.windowsStartupBudgetMs;
  return { command, stagesMs, budgetMs, withinBudget: typeof budgetMs === 'number' ? wallMs <= budgetMs : null };
}

export interface CliSpawn {
  startup?: ReturnType<typeof windowsStartup>;
  at: string;
  route: CliSpawnRoute;
  argv: string[];
  wallMs: number;
  cpuMs: number;
  rssMb: number;
}

// 출처: CLI-SPAWN-KPI records the first two positional tokens; skip values of bootstrap flags.
const ARGV_LIMIT = 2; // not-policy: fixed argv prefix width in the CLI-SPAWN-KPI row format
const ROOT_VALUE_FLAGS = new Set(['--config-dir', '--test-state-dir', '--state-dir', '--remote', '-r', '--name', '--tui', '--llm-mode']);

export function cliSpawnDay(at: string): string {
  return at.split('T')[0]!.replaceAll('-', '');
}

export function installCliSpawnLedger(args: readonly string[]): (route: CliSpawnRoute) => void {
  const argv: string[] = [];
  for (let i = 0; i < args.length && argv.length < ARGV_LIMIT; i++) {
    const arg = args[i]!;
    if (ROOT_VALUE_FLAGS.has(arg)) i++;
    else if (!arg.startsWith('-')) argv.push(arg);
  }
  let route: CliSpawnRoute = 'light';
  process.once('exit', () => {
    try {
      const at = new Date().toISOString();
      const { user, system } = process.cpuUsage();
      const wallMs = performance.now();
      const sample: CliSpawn = {
        at, route, argv, wallMs, startup: windowsStartup(args, wallMs),
        cpuMs: (user + system) / 1_000, // 출처: Node cpuUsage microseconds per millisecond
        rssMb: process.resourceUsage().maxRSS / 1_024, // 출처: Node maxRSS KiB per MiB
      };
      const directory = join(effectiveStateRoot(), 'cli-spawn');
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      appendFileSync(join(directory, `${cliSpawnDay(at)}.jsonl`), JSON.stringify(sample) + '\n', { mode: 0o600 });
    } catch { /* Observation must never change the command outcome. */ }
  });
  return selected => { route = selected; };
}
