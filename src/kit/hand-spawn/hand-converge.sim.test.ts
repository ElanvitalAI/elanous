// HAND-SPAWN-CLI PR2 sim — GUARDIAN hand convergence over fake spawn / stop (independent literals).
import { describe, expect, test } from 'bun:test';
import { parseConvergePolicy, pickModel, planConverge, runConverge, managedFrom, type ConvergeDeps, type LiveHand } from './converge.js';
import { loadHandSpawnPolicy } from './index.js';
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const policy = parseConvergePolicy({ converge: { knob: 'hands_desired', desired_default: -1, step_max: 3, models_use: 'hand-medium', models: ['terra', 'luna', 'glm'], claim_wait_min: 0 } });

function world(o: { desired: number; live: LiveHand[] | null; managed?: string[]; openCells?: Record<string, string>; refuseHosts?: string[]; refuseStop?: string[]; weights?: Record<string, number> | null }) {
  const spawns: string[] = []; const stops: string[] = []; const rows: Array<{ event: string; seat: string; host?: string; model?: string }> = [];
  let n = 0;
  const deps: ConvergeDeps = {
    desired: () => o.desired,
    live: async () => o.live,
    managed: () => new Set(o.managed ?? []),
    openCell: (s) => o.openCells?.[s] ?? null,
    hosts: () => ['hostA', 'hostB', 'hostC'],
    weights: () => (o.weights === undefined ? { terra: 40, glm: 40, luna: 20 } : o.weights),
    spawn: async (host, model) => {
      spawns.push(`${host}:${model}`);
      if (o.refuseHosts?.includes(host)) return { outcome: 'refused', line: `refused HAND-X@${host} · host cap` };
      n += 1; return { outcome: 'spawned', seat: `HAND-NEW${n}`, line: `spawned HAND-NEW${n}@${host}` };
    },
    stop: async (seat) => { stops.push(seat); return o.refuseStop?.includes(seat) ? { outcome: 'refused', line: 'refused · mid-turn (WORKING)' } : { outcome: 'stopped', line: `stopped ${seat}` }; },
    record: (r) => { rows.push(r); },
    now: () => new Date('2026-12-02T09:00:00.000Z'),
  };
  return { deps, spawns, stops, rows };
}

const hand = (seat: string, host: string, working = false): LiveHand => ({ seat, host, working });

describe('HAND-SPAWN-CLI PR2 — GUARDIAN convergence', () => {
  test('COS decides +3 hands → three spawns, fewest-hands host first, three ledger rows', async () => {
    const live = [hand('HAND-01', 'hostA'), hand('HAND-02', 'hostA'), hand('HAND-03', 'hostB'), hand('HAND-04', 'hostC')];
    const w = world({ desired: 7, live });
    const s = await runConverge(policy, w.deps);
    expect(s.spawned.length).toBe(3);
    expect(w.spawns.map((x) => x.split(':')[0])).toEqual(['hostB', 'hostC', 'hostA']);
    expect(w.rows.map((r) => `${r.event} ${r.seat} ${r.host}`)).toEqual(['spawned HAND-NEW1 hostB', 'spawned HAND-NEW2 hostC', 'spawned HAND-NEW3 hostA']);
    expect(s.gap).toBe(0);
    expect(s.why).toBe('4 < 7 — spawn 3');
  });

  test('a refused host is skipped for the next one in the same move', async () => {
    const w = world({ desired: 1, live: [], refuseHosts: ['hostA'] });
    const s = await runConverge(policy, w.deps);
    expect(w.spawns.map((x) => x.split(':')[0])).toEqual(['hostA', 'hostB']);
    expect(s.spawned).toEqual([expect.stringContaining('HAND-NEW1@hostB')]);
    expect(s.refused[0]).toContain('hostA');
  });

  test('every host refuses → the tick stops trying (next tick again), gap stays', async () => {
    const w = world({ desired: 2, live: [], refuseHosts: ['hostA', 'hostB', 'hostC'] });
    const s = await runConverge(policy, w.deps);
    expect(w.spawns.length).toBe(3);
    expect(s.spawned).toEqual([]);
    expect(s.gap).toBe(2);
  });

  test('COS decides fewer → only idle hands this door spawned, holding no cell, are stopped', async () => {
    const live = [hand('HAND-10', 'hostA'), hand('HAND-11', 'hostA', true), hand('HAND-12', 'hostB'), hand('HAND-13', 'hostB'), hand('HAND-14', 'hostC')];
    const w = world({ desired: 2, live, managed: ['HAND-10', 'HAND-11', 'HAND-12', 'HAND-14'], openCells: { 'HAND-12': 'CELL-Q' } });
    const s = await runConverge(policy, w.deps);
    expect(w.stops).toEqual(['HAND-14', 'HAND-10']);
    expect(s.stopped).toEqual(['HAND-14', 'HAND-10']);
    expect(w.spawns).toEqual([]);
    expect(s.gap).toBe(1);
  });

  test('a stop refused at the turn boundary is not counted and waits for the next tick', async () => {
    const w = world({ desired: 0, live: [hand('HAND-20', 'hostA')], managed: ['HAND-20'], refuseStop: ['HAND-20'] });
    const s = await runConverge(policy, w.deps);
    expect(s.stopped).toEqual([]);
    expect(s.refused).toEqual(['stop HAND-20: refused · mid-turn (WORKING)']);
    expect(w.rows).toEqual([]);
  });

  test('no decision in force (-1) or els unknown → nothing moves', async () => {
    const none = world({ desired: -1, live: [hand('HAND-30', 'hostA')], managed: ['HAND-30'] });
    const a = await runConverge(policy, none.deps);
    expect(none.spawns.length + none.stops.length).toBe(0);
    expect(a.gap).toBe(0);
    expect(a.why).toContain('nothing moves');
    const blind = world({ desired: 5, live: null });
    const b = await runConverge(policy, blind.deps);
    expect(blind.spawns.length).toBe(0);
    expect(b.live).toBeNull();
  });

  test('plan, model draw and managed ledger are pure and deterministic', () => {
    expect(planConverge({ desired: 3, live: [], managed: new Set(), openCell: () => null, stepMax: 2 }).spawn).toBe(2);
    // LLM-CURVE-BYPASS-PATHS: every allowed word at weight 0 (the usage curve turned them off) → no model, not the first word
    expect(pickModel({ terra: 0, luna: 0, glm: 0, sol: 100 }, ['terra', 'luna', 'glm'], 'x')).toBeNull();
    expect(pickModel(null, ['luna', 'glm'], 'x')).toBe('luna');
    expect(pickModel({ glm: 1 }, ['terra', 'glm'], 'any-seed')).toBe('glm');
    expect([...managedFrom([{ event: 'spawned', seat: 'hand-40' }, { event: 'spawned', seat: 'HAND-41' }, { event: 'stopped', seat: 'HAND-41' }])]).toEqual(['HAND-40']);
  });

  test('the live policy file carries the converge block with no decided number (-1)', () => {
    const doc = parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/hand-spawn.yaml'), 'utf8'));
    const live = parseConvergePolicy(doc);
    expect(live.desiredDefault).toBe(-1);
    expect(live.knob).toBe('hands_desired');
    expect(loadHandSpawnPolicy().space).toBe('HND');
  });
});
