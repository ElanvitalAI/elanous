import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { triggerFiresFromLogs } from '../../../../scripts/release-loop/baseline-from-logs.js';
import { evaluatePredicate, type ConditionProbes } from '../../../loops/trigger-conditions.js';
import { releaseFacts } from '../../../loops/trigger-facts.js';
import { readTriggerDecl } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const clock = { cutAt: '2026-12-05T19:00:00.000Z', publishAt: '2026-12-05T21:00:00.000Z' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-RUN-ABSENT-SELFCHECK-1',
  title: 'The 0.4.6 cut completed before the absence check',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'release-graph', '0.4.6');
    mkdirSync(dir, { recursive: true });
    const note = readFileSync(join(repo, 'docs/conductor/release-run-absent-0-4-6-root-cause.md'), 'utf8');
    // Two release events from the HQ tick, independent of the note.
    const tick = readFileSync(join(repo, 'scenarios/ux-sim/fixtures/release-046-trigger-tick.json'), 'utf8');
    const fires = [...triggerFiresFromLogs([tick], new Date(clock.cutAt), new Date(clock.publishAt))];
    if (fires.length !== 2 || fires.map(f => f.graphId).join() !== 'release-rocket,release-rocket-agent'
      || fires.some(f => !note.includes(f.line)) || !note.replace(/\s+/g, ' ').includes('**zero** for `outcome-cut-run-absent`')) {
      return simWorldFailure(JSON.stringify(fires), 'Missing 0.4.6 fire evidence');
    }

    const { condition } = readTriggerDecl('graphs/triggers/outcome-cut-run-absent.yaml', repo);
    if (!condition) return simWorldFailure('missing predicate');
    const now = new Date('2026-12-05T19:10:00Z');
    const stop = { step: 'prepare', at: '2026-12-05T19:04:44.193Z' };
    for (const [steps, hardStop, state, expected] of [
      [{ cut: { status: 'done' }, prepare: { status: 'failed' } }, stop, 'aborted', false],
      [{ cut: { status: 'done' } }, undefined, 'cut', false],
      [{ cut: { status: 'pending' } }, undefined, 'rehearsal-none', true],
    ] as const) {
      writeFileSync(join(dir, 'state.json'), JSON.stringify({ clock, steps, hardStop }));
      const facts = releaseFacts(ctx.universeRoot, now);
      const { met } = await evaluatePredicate(condition.predicate, { now: () => now } as ConditionProbes,
        { expand: s => s, sinceIso: '', facts });
      ctx.recorder.event('cut-check', { facts, met });
      if (facts['release.graph.state'] !== state || met !== expected) {
        return simWorldFailure(JSON.stringify({ facts, met, state, expected }));
      }
    }
    for (const literal of ['2026-12-05T19:02:36.391Z","kind":"step-done","step":"cut"', '2026-12-05T19:04:44.193Z","kind":"hard-stop","step":"prepare"', 'prepare exited 1', '`aborted`', '`rehearsal-*`']) {
      if (!note.includes(literal)) return simWorldFailure('Missing cause in note: ' + literal);
    }
    return { ok: true };
  },
}];
