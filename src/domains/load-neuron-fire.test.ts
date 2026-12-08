import { afterEach, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLoadNeuronFire } from './load-neuron-fire.js';
import { readFireState, fireStatePath, type FireRow } from '../kit/fire/index.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function harness() {
  const root = mkdtempSync(join(tmpdir(), 'load-neuron-')); roots.push(root);
  const rows: Record<string, FireRow[]> = {};
  const acts: string[] = [];
  const at = (m: number) => new Date(Date.UTC(2026, 0, 1, 0, m));
  const tick = (m: number) => runLoadNeuronFire({ stateRoot: root, agent: 'guardian', sub: 'neuron', now: at(m),
    rows: kind => rows[kind] ?? [], act: port => { acts.push(port); return { ok: true, line: 'ok' }; }, post: () => 1 });
  const state = () => readFireState(fireStatePath(root, 'guardian', 'neuron'));
  return { root, rows, acts, at, tick, state };
}

describe('guardian YAML load neuron', () => {
  test('weighted host signals decay by configured half-life and stay separate by host', () => {
    const h = harness(); h.rows.host = [{ id: 'a', facts: { ratio: 2 } }, { id: 'b', facts: { ratio: 0.2 } }];
    h.tick(0); h.rows.host = []; h.tick(10);
    expect(h.state().comps['host:a']!.v).toBeCloseTo(0.5, 5);
    expect(h.state().comps['host:b']).toBeUndefined();
    h.rows.host = [{ id: 'a', facts: { ratio: 2 } }];
    for (let m = 11; m <= 15; m++) h.tick(m);
    expect(h.state().fires.map(f => f.comp)).toEqual(['host:a']);
    expect(h.acts[0]).toBe('route-away');
  });
  test('gate queue events and supply rows fire their configured domains', () => {
    const h = harness(); mkdirSync(join(h.root, 'gate-desk'), { recursive: true });
    h.rows.supply = [{ id: 'land', facts: { readyPerIdle: 0 } }];
    h.rows.hand = [{ id: 'hand', facts: { idleMin: 100 } }];
    for (let m = 0; m < 8; m++) {
      for (let n = 0; n < 3; n++) appendFileSync(join(h.root, 'gate-desk/events.jsonl'), JSON.stringify({ at: new Date(h.at(m).getTime() - n).toISOString(), ev: 'busy' }) + '\n');
      h.tick(m);
    }
    const fires = h.state().fires;
    expect(fires.some(f => f.comp === 'gate:all' && f.cause === 'input-flood' && f.done[0] === 'input-cut')).toBe(true);
    expect(fires.some(f => f.comp === 'supply:land' && f.cause === 'under-supply' && f.done[0] === 'supply-proposal')).toBe(true);
  });
  test('failed recovery check advances configured host ladder, not a new fire', () => {
    const h = harness(); h.rows.host = [{ id: 'a', facts: { ratio: 2 } }];
    for (let m = 0; m <= 15; m++) h.tick(m);
    const fires = h.state().fires.filter(f => f.comp === 'host:a');
    expect(fires).toHaveLength(1);
    expect(fires[0]!.done.slice(0, 2)).toEqual(['route-away', 'input-cut']);
    expect(h.acts.slice(0, 2)).toEqual(['route-away', 'input-cut']);
  });
});
