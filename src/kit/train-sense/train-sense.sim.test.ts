// TWO-TIER-CLOCK-REFLEX-THINK slice 2 (대표 12-09 19:5x · seat-state/OP/TWO-TIER-CLOCK-1209.md): the train manager senses (no git)
// before it thinks (the feature overlap map · git per PR — the step that ran the 12-09 tick past its 30-min timeout).
// Scenes (own literals · injected deps · the shipped agent.yaml numbers through tickAgent):
//   · first tick thinks · the same cars 5 min later → the overlap map is NOT read (the observation carries one «think skipped» fact)
//   · a new head · a new GREEN receipt · a new land decision → think · the heartbeat → think · a failed map → think again next tick
//   · carry: more items than max_per_tick → the next tick thinks even with 0 changed cars
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { LedgerRow, PrInfo } from '../../land-graph/land-graph.js';
import { loadCard } from '../../loop-agent/card.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../loop-agent/runtime.js';
import { createBody, type TrainManagerDeps } from '../../loop-agent/bodies/train-manager.js';
import { buildOverlapMap, loadOverlapPolicy } from '../feature-overlap/index.js';
import { loadLivenessPolicy } from '../pin-liveness/index.js';
import { carFingerprints, readSenseState, senseCars, writeSenseState, type SenseState } from './index.js';

const MIN = 60_000; // 출처: #44733 TWO-TIER-CLOCK-REFLEX-THINK — one minute in ms (the scenario clock unit, not a bound)
const T0 = Date.parse('2026-12-09T11:00:00Z'); // virtual clock origin (20:00 KST)
const pr = (n: number, head = `h${n}aaaaaaaaaaaa`): PrInfo => ({ number: n, head, base: 'main', draft: false, state: 'OPEN', title: `t${n}`, author: 'x', files: [`src/f${n}.ts`] });

function world() {
  const root = mkdtempSync(join(tmpdir(), 'tsense-'));
  let prs = [pr(44801), pr(44802), pr(44803)];
  let greens: string[] = [];
  const rows: LedgerRow[] = [];
  let state: SenseState | null = null;
  let overlapReads = 0; let overlapFails = false;
  const policy = loadOverlapPolicy(); const liveness = loadLivenessPolicy();
  const deps: TrainManagerDeps = {
    readLedger: () => rows,
    listPrs: async () => prs,
    policy: () => null,
    post: () => null,
    sense: { read: () => state, write: s => { state = s; }, greens: () => greens },
    overlap: nowMs => {
      overlapReads++;
      if (overlapFails) throw new Error('git timeout');
      return { map: buildOverlapMap([], policy, liveness, nowMs), policy, unmeasured: [],
        ports: { cases: () => [], raise: () => 'x', openCase: () => false, resolveCase: () => false, releaseCell: () => ({ ok: true }) } };
    },
  };
  // the v3 runtime ticks with agent.yaml `policies:` (goal.yaml is only the generated fallback) — read the shipped numbers from there
  const shipped = (parseYaml(readFileSync(resolve(import.meta.dir, '../../../graphs/loop-agents/train-manager/agent.yaml'), 'utf8')) as { policies: Record<string, unknown> }).policies;
  const base = loadCard('train-manager');
  const card = { ...base, policies: { ...base.policies, think_heartbeat_min: shipped.think_heartbeat_min as number } };
  const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {}, speak: () => {}, llm: null };
  const body = createBody({ stateRoot: root, card }, deps);
  return {
    tick: async (atMs: number) => tickAgent(card, body, ports, new Date(atMs)),
    reads: () => overlapReads,
    setPrs: (p: PrInfo[]) => { prs = p; }, setGreens: (g: string[]) => { greens = g; }, addRow: (r: LedgerRow) => rows.push(r),
    failMap: (v: boolean) => { overlapFails = v; }, state: () => state,
    done: () => rmSync(root, { recursive: true, force: true }),
  };
}

describe('train sense → think only on change (TWO-TIER-CLOCK slice 2)', () => {
  test('same cars → the overlap map is not read; a new head / receipt / decision → it is', async () => {
    const w = world();
    try {
      await w.tick(T0);
      expect(w.reads()).toBe(1); // no sense state → think
      expect(w.state()?.thoughtAt).toBe(new Date(T0).toISOString());
      const quiet = await w.tick(T0 + 5 * MIN);
      expect(w.reads()).toBe(1); // nothing changed → no git per PR this tick
      expect(quiet.failed).toEqual([]); // a skipped think is a normal tick, not a failure
      w.setPrs([pr(44801), pr(44802, 'h44802bbbbbbbbbbbb'), pr(44803)]); // a pushed head
      await w.tick(T0 + 6 * MIN);
      expect(w.reads()).toBe(2);
      await w.tick(T0 + 7 * MIN);
      expect(w.reads()).toBe(2);
      w.setGreens(['44803-h44803aaaaaa-msb1']); // a new GREEN receipt for the current head
      await w.tick(T0 + 8 * MIN);
      expect(w.reads()).toBe(3);
      w.addRow({ at: new Date(T0 + 8 * MIN).toISOString(), pr: 44801, head: 'h44801aaaaaaaaaaaa', mode: 'live', event: 'decision', action: 'land' } as LedgerRow);
      await w.tick(T0 + 9 * MIN);
      expect(w.reads()).toBe(4);
    } finally { w.done(); }
  });

  test('heartbeat (agent.yaml think_heartbeat_min) → think with 0 changed cars · a failed map keeps the cars changed', async () => {
    const w = world();
    try {
      await w.tick(T0);
      await w.tick(T0 + 29 * MIN);
      expect(w.reads()).toBe(1);
      await w.tick(T0 + 31 * MIN);
      expect(w.reads()).toBe(2); // the beat re-reads conflicts against a moved main
      w.setPrs([pr(44801), pr(44802), pr(44803), pr(44804)]);
      w.failMap(true);
      await w.tick(T0 + 32 * MIN);
      expect(w.reads()).toBe(3);
      expect(w.state()?.fp['44804']).toBeUndefined(); // not committed — the next tick tries again
      w.failMap(false);
      await w.tick(T0 + 33 * MIN);
      expect(w.reads()).toBe(4);
      expect(w.state()?.fp['44804']).toBeDefined();
    } finally { w.done(); }
  });

  test('pure: carry-over thinks again · gone cars are reported · non-open cars are not sensed', () => {
    const fp = carFingerprints([{ number: 1, head: 'a'.repeat(40), draft: false }, { number: 2, head: 'b'.repeat(40), draft: true, state: 'CLOSED' }], [], new Map());
    expect(Object.keys(fp)).toEqual(['1']);
    const prev: SenseState = { fp: { ...fp, 9: 'x' }, thoughtAt: new Date(T0).toISOString(), carry: 2 };
    const v = senseCars(prev, fp, T0 + MIN, 30);
    expect(v.think).toBe(true);
    expect(v.why).toContain('carry 2');
    expect(v.gone).toEqual([9]);
    expect(senseCars({ ...prev, carry: 0 }, fp, T0 + MIN, 30).think).toBe(false);
  });

  test('state file round-trips · unreadable = null (the tick thinks)', () => {
    const d = mkdtempSync(join(tmpdir(), 'tsense-f-'));
    try {
      const p = join(d, 'a', 'train-sense.json');
      expect(readSenseState(p)).toBeNull();
      writeSenseState(p, { fp: { 1: 'x' }, thoughtAt: 'z', carry: 1 });
      expect(readSenseState(p)).toEqual({ fp: { 1: 'x' }, thoughtAt: 'z', carry: 1 });
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
