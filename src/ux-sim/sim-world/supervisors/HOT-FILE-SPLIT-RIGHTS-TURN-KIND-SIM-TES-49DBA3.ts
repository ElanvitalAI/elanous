import { readFileSync } from 'node:fs';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { world } from '../../../loop-agent/v3/rights-turn-kind.fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cell = 'HOT-FILE-SPLIT-RIGHTS-TURN-KIND-SIM-TES-49DBA3';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Independent BRD suites and a failed board read during a real rights turn',
  async run({ universeRoot, recorder }) {
    // Within the split, every edge must point to an earlier layer. Peers cannot import each other.
    const suites = new Map([
      ['rights-turn-kind.sim.test', 'BRD-LOOP-AGENT'],
      ['rights-turn-kind.pull.sim.test', 'BRD-SUPPLY-PULL-HONEST-KPI'],
      ['rights-turn-kind.flow.sim.test', 'BRD-RATE-VS-STOCK-CONFUSION'],
    ]);
    const layers = [
      ['rights-turn-kind.pull-state'],
      ['rights-turn-kind'],
      ['rights-turn-kind.fixture'],
      [...suites.keys()],
    ];
    const scanner = new Bun.Transpiler({ loader: 'ts' });
    const earlier = new Set<string>();
    for (const layer of layers) {
      for (const name of layer) {
        const source = readFileSync(new URL(`../../../loop-agent/v3/${name}.ts`, import.meta.url), 'utf8');
        const refs = scanner.scanImports(source).map(i => i.path)
          .filter(path => path.startsWith('./rights-turn-kind')).map(path => path.slice(2).replace(/\.[jt]s$/, ''));
        recorder.event('rights-turn.module', { name, lines: source.trimEnd().split('\n').length, refs });
        if (refs.some(ref => !earlier.has(ref))) return simWorldFailure(`Unexpected dependency from ${name}: ${refs}`);
        const suite = suites.get(name);
        if (suite && (!refs.includes('rights-turn-kind.fixture') || !source.includes(`describe('${suite}`) || !source.includes('test('))) {
          return simWorldFailure(`Missing independent suite in ${name}`);
        }
      }
      for (const name of layer) earlier.add(name);
    }

    const w = world({ root: universeRoot, ready: 0, claims: 0, pull: true, boardsNull: true, noLlm: true });
    const result = await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-10T02:00:00Z'));
    recorder.event('rights-turn.board-unreadable', { failed: result.failed, acted: result.acted, calls: w.calls });
    return result.kpiOk === false && !result.acted.length && result.failed.join() === 'rights-turn:kpi:ready_to_claim_per_hour'
      && !w.calls.some(call => call.includes('supply-pull') || call.startsWith('eln '))
      ? { ok: true }
      : simWorldFailure('Unreadable boards must fail the tick without moving cells or recording completion');
  },
}];
