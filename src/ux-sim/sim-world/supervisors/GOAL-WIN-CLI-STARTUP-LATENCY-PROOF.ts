import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const entry = pathToFileURL(resolve(import.meta.dir, '../../../../bin/elanous.mjs')).href;

// Synthetic device costs in ms. The child clock advances only on device events.
// Each parent/Defender pair starts with an empty cache in a separate profile.
const cases = [
  ['7', 'enabled', 1500, 1250],
  ['7', 'excluded', 1200, 950],
  ['5.1', 'enabled', 1480, 1230],
  ['5.1', 'excluded', 1180, 930],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WIN-CLI-STARTUP-LATENCY-PROOF',
  title: 'Windows CLI startup records five stages and enforces the inclusive 1.5 second budget',
  async run(ctx) {
    for (const args of [['--version'], ['doctor', '--help']]) {
      for (const [parent, defender, cold, warm] of cases) {
        const home = join(ctx.universeRoot, args[0]!, parent, defender, '사용자');
        mkdirSync(home, { recursive: true });
        const entrypoint = join(home, 'startup.mjs');
        writeFileSync(entrypoint, `
          import { existsSync, writeFileSync } from 'node:fs';
          import { join } from 'node:path';
          process.platform = 'win32';
          const cache = join(process.env.USERPROFILE, 'bun.cache');
          let elapsed = 0;
          function tick(stage, duration) {
            performance.measure('eln.startup.' + stage, { start: elapsed, duration });
            elapsed += duration;
          }
          tick('bun', ${parent === '7' ? 120 : 100});
          tick('modules', 700);
          if (existsSync(join(process.env.USERPROFILE, 'slow'))) tick('modules', 251);
          tick('defender', ${defender === 'enabled' ? 300 : 0});
          tick('bunCache', existsSync(cache) ? 50 : 300);
          tick('config', 80);
          writeFileSync(cache, 'warm');
          performance.now = () => elapsed;
          await import(${JSON.stringify(entry)});
        `);
        const probes: [string, number, boolean][] = [['cold', cold, true], ['warm', warm, true]];
        if (parent === '7' && defender === 'enabled') probes.push(['slow', 1501, false]);
        for (const [index, [cache, expected, pass]] of probes.entries()) {
          if (cache === 'slow') writeFileSync(join(home, 'slow'), 'extra module load');
          const result = await simCli(args, {
            mode: 'spawn', entrypoint, allowPaths: [[], ['doctor']], injectTestFlag: false, stateRoot: home,
            env: { HOME: home, USERPROFILE: home, NO_COLOR: '1' },
          });
          const output = args.length === 1 ? /^\d+\.\d+\.\d+/ : /Usage: elanous doctor/;
          if (result.exitCode || !output.test(result.stdout)) return simWorldFailure(result.stderr + result.stdout.slice(0, 160), 'CLI dispatch failed');
          const dir = join(home, 'cli-spawn');
          const rows = readdirSync(dir).sort().flatMap(name => readFileSync(join(dir, name), 'utf8').trim().split('\n'));
          const row = JSON.parse(rows.at(-1)!);
          ctx.recorder.event('windows.startup', { parent, defender, cache, ...row.startup, wallMs: row.wallMs });
          const stages = row.startup?.stagesMs;
          if (rows.length !== index + 1 || row.route !== 'light'
            || row.startup?.command !== args.join(' ') || row.wallMs !== expected || row.startup.budgetMs !== 1500 || row.startup.withinBudget !== pass
            || stages?.bun !== (parent === '7' ? 120 : 100) || stages.modules !== (cache === 'slow' ? 951 : 700)
            || stages.defender !== (defender === 'enabled' ? 300 : 0)
            || stages.bunCache !== (cache === 'cold' ? 300 : 50) || stages.config !== 80) {
            return simWorldFailure(JSON.stringify({ parent, defender, cache, expected, row }), 'Windows startup ledger mismatch');
          }
        }
      }
    }
    return { ok: true };
  },
}];
