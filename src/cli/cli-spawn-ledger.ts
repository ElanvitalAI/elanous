import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveStateRoot } from '../instance/resolve.js';

export type CliSpawnRoute = 'light' | 'index-fast' | 'full';
export interface CliSpawn {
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
      const sample: CliSpawn = {
        at, route, argv, wallMs: performance.now(),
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
