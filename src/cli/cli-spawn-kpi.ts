import type { Command } from 'commander';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveStateRoot } from '../instance/resolve.js';
import { cliSpawnDay, type CliSpawn } from './cli-spawn-ledger.js';
import { cliLightPolicy } from './light-cli-policy.js';

// 출처: CLI-SPAWN-KPI reports hourly rates; conversions are standard time units.
const MINUTES_PER_HOUR = 60;
const MS_PER_MINUTE = 60_000;
const MS_PER_SECOND = 1_000;

function readWindow(directory: string, since: number, now: number): CliSpawn[] {
  const firstDay = cliSpawnDay(new Date(since).toISOString());
  const lastDay = cliSpawnDay(new Date(now).toISOString());
  let names: string[];
  try { names = readdirSync(directory); } catch { return []; }
  const samples: CliSpawn[] = [];
  for (const name of names) {
    if (!/^\d{8}\.jsonl$/.test(name) || name < firstDay + '.jsonl' || name > lastDay + '.jsonl') continue;
    let content: string;
    try { content = readFileSync(join(directory, name), 'utf8'); } catch { continue; }
    for (const line of content.split('\n')) {
      if (!line) continue;
      try {
        const row = JSON.parse(line) as CliSpawn;
        const timestamp = Date.parse(row.at);
        if (timestamp >= since && timestamp <= now && ['light', 'index-fast', 'full'].includes(row.route)
          && Array.isArray(row.argv) && row.argv.every(arg => typeof arg === 'string')
          && Number.isFinite(row.wallMs) && Number.isFinite(row.cpuMs)) samples.push(row);
      } catch { /* Ignore incomplete or corrupt lines. */ }
    }
  }
  return samples;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle]! : (values[middle - 1]! + values[middle]!) / 2;
}

export function registerCliSpawnKpiCommand(program: Command): void {
  program.command('cli').description('Inspect CLI spawn cost')
    .command('kpi').description('Summarize CLI spawn volume and resource use')
    .option('--window <min>', 'Lookback in minutes', String(MINUTES_PER_HOUR))
    .option('--json', 'Emit JSON')
    .action((opts: { window: string; json?: boolean }) => {
      const windowMinutes = Number(opts.window);
      const now = Date.now();
      const since = now - windowMinutes * MS_PER_MINUTE;
      if (!Number.isFinite(windowMinutes) || windowMinutes <= 0 || Number.isNaN(new Date(since).getTime())) {
        process.stderr.write('cli kpi: --window must be a positive number of minutes\n');
        process.exitCode = 1;
        return;
      }
      const rows = readWindow(join(effectiveStateRoot(), 'cli-spawn'), since, now);
      const rate = (count: number) => count * MINUTES_PER_HOUR / windowMinutes;
      const full = rows.filter(row => row.route === 'full');
      const light = rows.filter(row => row.route === 'light');
      const frequencies = new Map<string, number>();
      for (const row of full) {
        const command = row.argv.join(' ');
        if (command) frequencies.set(command, (frequencies.get(command) ?? 0) + 1);
      }
      const ranked = [...frequencies].sort(([a, ac], [b, bc]) => bc - ac || a.localeCompare(b))
        .map(([argv, count]) => ({ argv, perHour: rate(count) }));
      const policy = cliLightPolicy()?.kpi;
      const threshold = policy?.candidatePerHour ?? Infinity;
      const result = {
        windowMinutes,
        spawnsPerHour: rate(rows.length),
        fullPerHour: rate(full.length),
        lightPerHour: rate(light.length),
        indexFastPerHour: rate(rows.length - full.length - light.length),
        cpuSecondsPerHour: rate(rows.reduce((sum, row) => sum + row.cpuMs, 0) / MS_PER_SECOND),
        p50FullMs: median(full.map(row => row.wallMs)),
        p50LightMs: median(light.map(row => row.wallMs)),
        topFull: ranked.slice(0, policy?.topFullLimit ?? 0),
        routeCandidates: ranked.filter(row => row.perHour > threshold).map(row => row.argv),
      };
      if (opts.json) { console.log(JSON.stringify(result)); return; }
      const top = result.topFull.map(row => `${row.argv} ${Math.round(row.perHour)}/h`).join(', ');
      const ms = (value: number | null) => value === null ? '—' : `${Math.round(value)}ms`;
      console.log(`cli: ${Math.round(result.spawnsPerHour)}/h spawns · full ${Math.round(result.fullPerHour)}/h · light ${Math.round(result.lightPerHour)}/h · CPU ${result.cpuSecondsPerHour.toFixed(1)} s/h · p50 boot full ${ms(result.p50FullMs)} / light ${ms(result.p50LightMs)} · top full: ${top || '—'}`);
      for (const candidate of result.routeCandidates) console.log(`route candidate: ${candidate}`);
    });
}
