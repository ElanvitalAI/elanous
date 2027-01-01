import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerLandCommands } from '../../../cli/land-graph-cli.js';
import { readHolds, tickLand, type PrInfo } from '../../../land-graph/land-graph.js';
import { LandWorld, ORG_SPLIT } from '../../land-graph-world.js';
import { simWorldScenarios as existing } from './LAND-HOLD-NAMES-ITS-RELEASE.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-LAND-HOLD-NAMES-ITS-RELEASE',
  title: 'Conditional land holds release at their named condition',
  async run(ctx) {
    // Preserve every assertion in the original scene, including its safety guards.
    const previous = await existing[0]!.run(ctx);
    if (!previous.ok) return previous;
    const w = new LandWorld(ctx.seed);
    try {
      rmSync(w.stateRoot, { recursive: true, force: true });
      w.stateRoot = join(ctx.universeRoot, 'land-hold');
      mkdirSync(w.stateRoot, { recursive: true });
      w.orgPath = join(w.stateRoot, 'federation.yaml');
      w.setOrg(ORG_SPLIT);
      w.clock = Date.parse('2026-12-23T06:50:00Z');
      w.add({ number: 201 });
      const until = '2026-12-23T07:00:00.000Z';
      const cli = new Command();
      cli.exitOverride();
      registerLandCommands(cli, () => w.deps());
      await cli.parseAsync(['node', 'eln', 'land', 'hold', '201', '--reason', 'maintenance', '--by', 'OP', '--until', until]);
      w.clock = Date.parse('2026-12-23T06:59:59.999Z');
      await tickLand(w.deps());
      if (!readHolds(w.stateRoot)['201'] || w.merges.has(201)) return simWorldFailure('time hold ended before its deadline', 'expected held at 06:59:59.999Z');
      w.clock = Date.parse(until);
      await tickLand(w.deps());
      if (readHolds(w.stateRoot)['201'] || !w.merges.has(201)) return simWorldFailure('maintenance time hold did not end at its deadline', 'expected released at 07:00:00.000Z');

      w.add({ number: 203 });
      const dep = w.add({ number: 204 });
      await cli.parseAsync(['node', 'eln', 'land', 'hold', '203', '--reason', 'dependency', '--by', 'OP', '--after', '204']);
      // Hold the dependency outside the train until a later tick is actually reading it.
      dep.state = 'CLOSED';
      let entered!: () => void;
      const reading = new Promise<void>(resolve => { entered = resolve; });
      let resume!: () => void;
      const gate = new Promise<void>(resolve => { resume = resolve; });
      const d = w.deps();
      const original = d.prNow;
      d.prNow = async n => {
        if (n === 204) { entered(); await gate; return { ...dep, state: 'MERGED' } as PrInfo; }
        return original(n);
      };
      const running = tickLand(d);
      await reading;
      if (!readHolds(w.stateRoot)['203'] || w.merges.has(203)) { resume(); await running; return simWorldFailure('dependency hold ended before dependency landed', 'expected held while dependency read is pending'); }
      dep.state = 'MERGED';
      resume();
      await running;
      if (readHolds(w.stateRoot)['203'] || !w.merges.has(203)) return simWorldFailure('dependency hold did not end in the running tick', 'expected release after dependency landed');
      ctx.recorder.event('conditional-hold-edges', { deadline: until, dependent: 203 });
      return { ok: true };
    } finally { w.dispose(); }
  },
}];
