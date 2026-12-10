import { afterEach, describe, expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLoadNeuronFire } from './load-neuron-fire.js';
import { fireReceiptsPath, fireStatePath, readFireState, type FireRow } from '../kit/fire/index.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function harness() {
  const root = mkdtempSync(join(tmpdir(), 'load-neuron-')); roots.push(root);
  const rows: Record<string, FireRow[]> = {};
  const acts: string[] = [];
  const posts: Array<{ key: string; to: string; body: string }> = [];
  const at = (m: number) => new Date(Date.UTC(2026, 0, 1, 0, m));
  const tick = (m: number) => runLoadNeuronFire({ stateRoot: root, agent: 'guardian', sub: 'neuron', now: at(m),
    rows: kind => rows[kind] ?? [], act: port => { acts.push(port); return { ok: true, line: 'ok' }; },
    post: (key, to, body) => { posts.push({ key, to, body }); return posts.length; } });
  const state = () => readFireState(fireStatePath(root, 'guardian', 'neuron'));
  const receipts = () => {
    const p = fireReceiptsPath(root, 'guardian');
    return existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>) : [];
  };
  return { root, rows, acts, posts, at, tick, state, receipts };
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

  test('refractory window blocks repeat firing until refractoryMin expires', () => {
    const h = harness();
    h.rows.host = [{ id: 'a', facts: { ratio: 2 } }];
    for (let m = 0; m <= 5; m++) h.tick(m);
    const first = h.state().fires;
    expect(first).toHaveLength(1);
    const firedAtMin = Date.parse(first[0]!.at) / 60_000 - Date.parse(h.at(0).toISOString()) / 60_000;
    expect(h.state().comps['host:a']!.refractoryUntil).toBe(h.at(firedAtMin + 30).toISOString());

    // Recover before refractory ends, then re-overload while still inside the 30-min refractory window.
    h.rows.host = [];
    h.tick(firedAtMin + 10);
    expect(h.state().fires[0]!.status).toBe('recovered');
    h.rows.host = [{ id: 'a', facts: { ratio: 2 } }];
    for (let m = firedAtMin + 11; m < firedAtMin + 30; m++) h.tick(m);
    expect(h.state().fires).toHaveLength(1);

    // Once past refractoryUntil, sustained overload fires a second time.
    for (let m = firedAtMin + 30; m <= firedAtMin + 36; m++) h.tick(m);
    expect(h.state().fires).toHaveLength(2);
  });

  test('recovered fire appends a recovery receipt without climbing or escalating to OP', () => {
    const h = harness();
    h.rows.host = [{ id: 'a', facts: { ratio: 2 } }];
    for (let m = 0; m <= 5; m++) h.tick(m);
    const fireId = h.state().fires[0]!.id;

    h.rows.host = [];
    h.tick(15);
    expect(h.state().fires[0]!.status).toBe('recovered');
    expect(h.acts).toEqual(['route-away']);
    expect(h.posts.filter(p => p.to === 'OP')).toHaveLength(0);

    const hostReceipts = h.receipts().filter(r => r.fire === fireId);
    expect(hostReceipts.some(r => r.action === 'route-away' && r.ok === true && typeof r.undo === 'string' && r.rung === 1)).toBe(true);
    expect(hostReceipts.find(r => r.outcome === 'recovered')).toMatchObject({
      fire: fireId, comp: 'host:a', outcome: 'recovered', after: ['route-away'],
    });
  });

  test('escalates to OP only after every earlier ladder rung remains unresolved', () => {
    const h = harness();
    h.rows.host = [{ id: 'a', facts: { ratio: 2 } }];
    for (let m = 0; m <= 35; m++) {
      h.tick(m);
      if (m < 34) expect(h.posts.filter(p => p.to === 'OP')).toHaveLength(0);
    }
    const firstFireId = h.state().fires[0]!.id;
    expect(h.acts).toEqual(['route-away', 'input-cut', 'vm-burst']);
    expect(h.posts.filter(p => p.to === 'OP')).toHaveLength(1);
    expect(h.state().fires[0]).toMatchObject({ carded: true, done: ['route-away', 'input-cut', 'vm-burst', 'fire-card'] });

    for (let m = 36; m <= 44; m++) h.tick(m);
    expect(h.state().fires.find(f => f.id === firstFireId)!.status).toBe('exhausted');
    expect(h.posts.filter(p => p.to === 'OP')).toHaveLength(1);
    expect(h.receipts().find(r => r.fire === firstFireId && r.outcome === 'exhausted')).toMatchObject({
      fire: firstFireId, comp: 'host:a', outcome: 'exhausted', after: ['route-away', 'input-cut', 'vm-burst', 'fire-card'],
    });
  });

  test('tracks autonomous closure rate across compartments and keeps bounded state ledger with full receipts', () => {
    const h = harness();
    h.rows.host = ['h1', 'h2', 'h3', 'h4'].map(id => ({ id, facts: { ratio: 2 } }));
    for (let m = 0; m <= 4; m++) h.tick(m);
    expect(h.state().fires).toHaveLength(4);

    // h1 and h2 clear after rung 1; h3 clears after rung 2; h4 remains overloaded through escalation.
    h.rows.host = ['h3', 'h4'].map(id => ({ id, facts: { ratio: 2 } }));
    for (let m = 5; m <= 14; m++) h.tick(m);
    h.rows.host = [{ id: 'h4', facts: { ratio: 2 } }];
    for (let m = 15; m <= 44; m++) h.tick(m);

    const fires = h.state().fires;
    const autonomousClosed = fires.filter(f => f.status === 'recovered' && !f.carded).length;
    expect(autonomousClosed / fires.length).toBe(0.75);
    expect(h.posts.filter(p => p.to === 'OP')).toHaveLength(1);

    // Ledger bounding: >50 closed fires retain the newest 50 in fire-state while fire-receipts.jsonl keeps every outcome.
    const h2 = harness();
    for (let i = 0; i < 55; i++) {
      const base = i * 40;
      h2.rows.host = [{ id: `b${i}`, facts: { ratio: 2 } }];
      for (let m = base; m <= base + 4; m++) h2.tick(m);
      h2.rows.host = [];
      h2.tick(base + 14);
    }
    expect(h2.state().fires).toHaveLength(50);
    expect(h2.receipts().filter(r => r.outcome === 'recovered')).toHaveLength(55);
  });
});
