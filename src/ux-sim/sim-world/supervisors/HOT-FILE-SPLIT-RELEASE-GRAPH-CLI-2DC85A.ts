import { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import * as cli from '../../../cli/release-graph-cli.js';
import { defaultExecDeps } from '../../../cli/release-graph-cli-runtime.js';
import { scheduleGraphTick } from '../../../cli/release-graph-cli-tick.js';
import { listRuns } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

const id = 'HOT-FILE-SPLIT-RELEASE-GRAPH-CLI-2DC85A';
const { fixture } = parse(readFileSync(new URL(`../../worlds/packs/supervisors/${id}.yaml`, import.meta.url), 'utf8')) as {
  fixture: { version: string; alert: string };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Release graph tick keeps the live missing-schedule alert after the CLI split',
  async run(ctx) {
    if (cli.defaultExecDeps !== defaultExecDeps || cli.scheduleGraphTick !== scheduleGraphTick) {
      return { ok: false, diff: 'Public CLI exports diverged from the runtime or scheduler' };
    }
    const alerts: string[] = [];
    const beats: string[] = [];
    const program = new Command().exitOverride();
    cli.registerReleaseGraphCommands(program.command('release'), {
      stateRoot: ctx.universeRoot,
      graphConfig: () => ({ mode: 'live', version: fixture.version }),
      schedule: () => null,
      heartbeat: event => beats.push(event.err ?? event.name),
      exec: () => ({
        mode: () => 'live',
        post: (to, kind, body) => { alerts.push(`${to}/${kind}/${body}`); return 'synthetic'; },
        start: () => { throw new Error('unexpected release execution'); },
      }),
    });
    await program.parseAsync(['release', 'graph', 'tick', '--json'], { from: 'user' });
    const runs = listRuns(ctx.universeRoot);
    ctx.recorder.event('release-graph-tick', { alerts, beats, runs });
    if (alerts.length !== 1 || alerts[0] !== `OP/alert/${fixture.alert}` ||
        beats.length !== 1 || beats[0] !== 'release-graph-tick' || runs.length) {
      return { ok: false, diff: JSON.stringify({ alerts, beats, runs }) };
    }
    return { ok: true };
  },
}];
