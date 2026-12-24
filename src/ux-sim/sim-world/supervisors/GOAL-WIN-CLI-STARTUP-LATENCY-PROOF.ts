import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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
    const covered: string[] = [];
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
          if (result.exitCode || !output.test(result.stdout)) return simWorldFailure(`CLI dispatch failed for ${args.join(' ')}: expected exit 0 and output matching ${output}, observed exit ${result.exitCode} and ${JSON.stringify(result.stdout.slice(0, 160))}.\n${result.stderr}`);
          const dir = join(home, 'cli-spawn');
          if (!existsSync(dir)) return simWorldFailure(`No CLI startup ledger for ${args.join(' ')} ${parent}/${defender}/${cache}: expected one new row, observed no directory.`);
          const rows = readdirSync(dir).sort().flatMap(name => readFileSync(join(dir, name), 'utf8').trim().split('\n'));
          if (rows.length !== index + 1 || !rows.at(-1)) return simWorldFailure(`Wrong CLI startup row count for ${args.join(' ')} ${parent}/${defender}/${cache}: expected ${index + 1}, observed ${rows.length}.`);
          const row = JSON.parse(rows.at(-1)!);
          // C1: verify the product verdict here independently of the case-coverage book-keeping below.
          const verdict = { wallMs: row.wallMs, budgetMs: row.startup?.budgetMs, withinBudget: row.startup?.withinBudget };
          if (cache !== 'slow' && (verdict.wallMs !== expected || verdict.budgetMs !== 1500 || verdict.withinBudget !== pass)) {
            return simWorldFailure(`Startup proof has the wrong verdict for ${args.join(' ')} ${parent}/${defender}/${cache}: expected ${JSON.stringify({ wallMs: expected, budgetMs: 1500, withinBudget: pass })}, observed ${JSON.stringify(verdict)}.`);
          }
          // U1: the real CLI ledger must identify the positional route as well as consume every event.
          const expectedArgv = args[0] === 'doctor' ? ['doctor'] : [];
          const injected = { bun: parent === '7' ? 120 : 100, modules: cache === 'slow' ? 951 : 700,
            defender: defender === 'enabled' ? 300 : 0, bunCache: cache === 'cold' ? 300 : 50, config: 80 };
          const observed = row.startup?.stagesMs;
          if (JSON.stringify(row.argv) !== JSON.stringify(expectedArgv) || row.route !== 'light'
            || row.startup?.command !== args.join(' ') || !observed
            || Object.keys(observed).length !== Object.keys(injected).length
            || Object.entries(injected).some(([key, value]) => observed[key] !== value)) {
            return simWorldFailure(`The real CLI did not receive all startup events for ${args.join(' ')} ${parent}/${defender}/${cache}: expected ${JSON.stringify({ argv: expectedArgv, route: 'light', command: args.join(' '), stages: injected })}, observed ${JSON.stringify({ argv: row.argv, route: row.route, command: row.startup?.command, stages: observed })}.`);
          }
          // U1: only the real CLI's exit ledger can report consumption of these timing events.
          const delivered = { bun: parent === '7' ? 120 : 100, modules: cache === 'slow' ? 951 : 700,
            defender: defender === 'enabled' ? 300 : 0, bunCache: cache === 'cold' ? 300 : 50, config: 80 };
          const actualStages = row.startup?.stagesMs;
          if (row.route !== 'light' || row.startup?.command !== args.join(' ') || Object.keys(delivered).some(key => actualStages?.[key] !== delivered[key as keyof typeof delivered])) {
            return simWorldFailure(`CLI did not consume the injected events for ${args.join(' ')} ${parent}/${defender}/${cache}: expected light route and ${JSON.stringify(delivered)}, observed ${JSON.stringify({ route: row.route, command: row.startup?.command, stages: actualStages })}.`);
          }
          // E1: the closest over-budget input must be rejected, not merely have timing stages.
          if (cache === 'slow' && (row.wallMs !== 1501 || row.startup?.withinBudget !== false)) {
            return simWorldFailure(`The 1501ms startup was not rejected for ${args.join(' ')} ${parent}/${defender}: expected 1501ms and false, observed ${JSON.stringify({ wallMs: row.wallMs, withinBudget: row.startup?.withinBudget })}.`);
          }
          // C1: verify each verdict independently of the stage comparison and retain its case identity.
          if (row.wallMs !== expected || row.startup?.budgetMs !== 1500 || row.startup?.withinBudget !== pass) {
            return simWorldFailure(`Wrong startup budget verdict for ${args.join(' ')} ${parent}/${defender}/${cache}: expected ${JSON.stringify({ wallMs: expected, budgetMs: 1500, withinBudget: pass })}, observed ${JSON.stringify({ wallMs: row.wallMs, budgetMs: row.startup?.budgetMs, withinBudget: row.startup?.withinBudget })}.`);
          }
          covered.push(`${args.join(' ')}|${parent}|${defender}|${cache}`);
          ctx.recorder.event('windows.startup', { parent, defender, cache, ...row.startup, wallMs: row.wallMs });
          const stages = row.startup?.stagesMs;
          if (rows.length !== index + 1 || row.route !== 'light'
            || row.startup?.command !== args.join(' ') || row.wallMs !== expected || row.startup.budgetMs !== 1500 || row.startup.withinBudget !== pass
            || stages?.bun !== (parent === '7' ? 120 : 100) || stages.modules !== (cache === 'slow' ? 951 : 700)
            || stages.defender !== (defender === 'enabled' ? 300 : 0)
            || stages.bunCache !== (cache === 'cold' ? 300 : 50) || stages.config !== 80) {
            return simWorldFailure(`Windows startup ledger mismatch for ${args.join(' ')} ${parent}/${defender}/${cache}: expected wall ${expected}ms, budget 1500ms and verdict ${pass}, observed ${JSON.stringify(row)}.`);
          }
        }
      }
    }
    const expectedCoverage = [
      '--version|7|enabled|cold', '--version|7|enabled|warm', '--version|7|enabled|slow',
      '--version|7|excluded|cold', '--version|7|excluded|warm',
      '--version|5.1|enabled|cold', '--version|5.1|enabled|warm',
      '--version|5.1|excluded|cold', '--version|5.1|excluded|warm',
      'doctor --help|7|enabled|cold', 'doctor --help|7|enabled|warm', 'doctor --help|7|enabled|slow',
      'doctor --help|7|excluded|cold', 'doctor --help|7|excluded|warm',
      'doctor --help|5.1|enabled|cold', 'doctor --help|5.1|enabled|warm',
      'doctor --help|5.1|excluded|cold', 'doctor --help|5.1|excluded|warm',
    ];
    // C1: independently reconstruct coverage from the product's persisted rows, not the loop's covered array.
    const ledgerCoverage: string[] = [];
    for (const args of [['--version'], ['doctor', '--help']]) {
      for (const [parent, defender] of cases) {
        const dir = join(ctx.universeRoot, args[0]!, parent, defender, '사용자', 'cli-spawn');
        const rows = existsSync(dir) ? readdirSync(dir).sort().flatMap(name => readFileSync(join(dir, name), 'utf8').trim().split('\n').filter(Boolean)) : [];
        for (const [index, raw] of rows.entries()) {
          const row = JSON.parse(raw);
          ledgerCoverage.push(`${row.startup?.command}|${parent}|${defender}|${['cold', 'warm', 'slow'][index] ?? `extra-${index}`}`);
        }
      }
    }
    if (JSON.stringify(ledgerCoverage.sort()) !== JSON.stringify([...expectedCoverage].sort())) {
      return simWorldFailure(`Startup proof ledger coverage is incomplete: expected ${JSON.stringify(expectedCoverage)}, observed ${JSON.stringify(ledgerCoverage)}.`);
    }
    if (JSON.stringify(covered.sort()) !== JSON.stringify(expectedCoverage.sort())) {
      return simWorldFailure(`Startup proof case coverage is incomplete: expected ${JSON.stringify(expectedCoverage)}, observed ${JSON.stringify(covered)}.`);
    }
    return { ok: true };
  },
}];
