import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { stageMeterCases } from './stage-meter-cases.js';

const triggers = join(import.meta.dir, '../../../../graphs/triggers');
const steps = ['host-room', 'guardian-host-sanity', 'host-room-list', 'disk-grow'] as const;
/** Which command fails or hangs, how the run ends, and which server step is not a failure of the run. */
const cases = { ok: 'done', 'sanity-fails': 'failed', 'list-timeout': 'done', 'list-fails': 'done', 'room-fails': 'failed', 'restore-fails': 'failed' } as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-SERIAL-WITHOUT-NEED',
  title: 'Heal restores first, then all its server steps run together, each with its own limit',
  async run(ctx) {
    try {
      const shipped = parse(readFileSync(join(triggers, 'recipes.yaml'), 'utf8')) as Record<string, { command: string; timeout_ms: number }>;
      // The shipped graph and the shipped command that starts the steps; only the steps themselves are played.
      const command = shipped['heal-servers']!.command.replace('$ELANOUS_GRAPH_DIR/../..', join(triggers, '../..'));
      if (command.includes('$') || !steps.every(name => command.includes(name))) return simWorldFailure(`the shipped command starts other steps: ${command}`);
      const evidence: unknown[] = [];
      for (const [scenario, status] of Object.entries(cases)) {
        const dir = join(ctx.universeRoot, scenario), log = join(dir, 'times'); mkdirSync(dir, { recursive: true });
        const recipes: Record<string, unknown> = {};
        for (const name of ['heal-tick', ...steps]) {
          const fail = scenario === { 'heal-tick': 'restore-fails', 'host-room': 'room-fails', 'guardian-host-sanity': 'sanity-fails', 'host-room-list': 'list-fails', 'disk-grow': '' }[name];
          const late = scenario === 'list-timeout' && name === 'host-room-list', file = join(dir, `${name}.ts`);
          // Each step says when it began and ended, and every server step waits for the others to begin: one after another it would never end well.
          writeFileSync(file, `import { appendFileSync, readFileSync } from 'node:fs';
const said = (w: string) => appendFileSync(${JSON.stringify(log)}, '${name} ' + w + ' ' + Date.now() + '\\n');
said('start');
const others = () => ${JSON.stringify(steps)}.every(n => readFileSync(${JSON.stringify(log)}, 'utf8').includes(n + ' start'));
if (${name !== 'heal-tick'}) for (let i = 0; i < 400 && !others(); i++) await Bun.sleep(25);
const together = ${name === 'heal-tick'} || others();
if (${late}) await Bun.sleep(120_000);
said('end');
console.log(JSON.stringify({ outcome: ${!fail} && together ? 'ok' : 'fail', ...(together ? {} : { why: 'alone' }) }));
`);
          recipes[name] = { command: `bun '${file}'`, timeout_ms: late ? 6_000 : 60_000 };
        }
        recipes['heal-servers'] = { command, timeout_ms: 90_000 };
        writeFileSync(join(dir, 'graph.yaml'), stringify(readGraphFile(join(triggers, 'heal-agent.yaml'))));
        writeFileSync(join(dir, 'recipes.yaml'), JSON.stringify(recipes));
        const run = await runGraph(join(dir, 'graph.yaml'), { deps: { root: join(dir, 'state') }, quiet: true });
        const times: Record<string, Record<string, number>> = {};
        for (const [name, phase, at] of readFileSync(log, 'utf8').trim().split('\n').map(x => x.split(' '))) (times[name!] ??= {})[phase!] = Number(at);
        evidence.push({ scenario, status: run.status, times });
        if (run.status !== status) return simWorldFailure(`${scenario} ended ${run.status}: ${JSON.stringify(run.nodes)}`);
        const began = steps.filter(name => times[name]?.start);
        if (scenario === 'restore-fails') { if (began.length) return simWorldFailure(`began without the restore: ${began.join(', ')}`); continue; }
        // All began after the restore ended and before any of them ended; a step that fails or hangs takes nothing from the others.
        const ends = steps.filter(name => times[name]?.end);
        if (began.length !== steps.length || began.some(name => times[name]!.start! < times['heal-tick']!.end!) || Math.max(...began.map(n => times[n]!.start!)) > Math.min(...ends.map(n => times[n]!.end!)))
          return simWorldFailure(`${scenario}: not together after the restore: ${JSON.stringify(times)}`);
        if (JSON.stringify(ends) !== JSON.stringify(steps.filter(name => scenario !== 'list-timeout' || name !== 'host-room-list'))) return simWorldFailure(`${scenario}: ended: ${ends.join(', ')}`);
      }
      ctx.recorder.event('heal.parallel', { evidence });
      await stageMeterCases(ctx);
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
  },
}];
