// GUARDIAN-PAID-VM-CARD-GATE scenes — idle hands = DSP signal (no VM card) · VM card only after 30 min of idle 0 ∧ ready > 200 · ≤ 1 per KST day.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, runGuardian, type GuardianView } from './body.js';
import { fileMemory } from '../judge-butler/memory.js';
import { loadPaidVmCardGate, PAID_VM_CARD_FALLBACK } from '../kit/paid-vm-card-gate/index.js';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger } from '../loops/trigger-registry.js';

const gate = loadPaidVmCardGate({ overlay: d => d }); // the shipped YAML, no ledger

function world() {
  const root = mkdtempSync(join(tmpdir(), 'guardian-vmgate-'));
  const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  memory.setLevel('live', GUARDIAN_SUPERVISOR, 'scene fixture', new Date('2026-12-19T00:00:00Z'));
  const posts: Array<{ key: string; to: string; body: string }> = [];
  const tick = (now: Date, idle: number, ready: number, opts: { room?: boolean; unknown?: boolean; g?: typeof gate } = {}) => {
    const probes: GuardianView['probes'] = opts.unknown ? [] : [{ host: 'local-a', reachable: true, load1: opts.room ? 1 : 30, ncpu: 8 }];
    const view: GuardianView = {
      now, ready: { total: ready, p0: 0 }, probes, procs: new Map(), registry: new Map(), paidVmGate: opts.g ?? gate, handScaleHosts: () => new Set(['local-a']),
      hands: Array.from({ length: Math.max(idle, 1) }, (_, i) => ({ seat: `hand-${i}`, host: null, state: i < idle ? 'idle' as const : 'working' as const, idleMs: 0 })),
    };
    return runGuardian(view, { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, audit: () => {},
      post: (key, to, body) => { posts.push({ key, to, body }); return posts.length; } }, new Set(['scale']));
  };
  const vmCards = () => posts.filter(p => p.to === 'OP' && p.key.startsWith('paid-vm')).length;
  const dsp = () => posts.filter(p => p.to === 'DSP').length;
  return { root, tick, vmCards, dsp, posts, done: () => rmSync(root, { recursive: true, force: true }) };
}
const at = (min: number) => new Date(Date.parse('2026-12-19T03:00:00Z') + min * 60_000);

test('the shipped YAML carries the OPS-RULES numbers', () => {
  expect(gate).toEqual(PAID_VM_CARD_FALLBACK);
});

test('idle 4 · ready 245 → VM card 0 · DSP signal 1 (hourly)', () => {
  const w = world();
  try {
    for (const m of [0, 15, 30, 45]) w.tick(at(m), 4, 245);
    expect(w.vmCards()).toBe(0);
    expect(w.dsp()).toBe(1);
    expect(w.posts.find(p => p.to === 'DSP')!.body).toContain('유휴 손 4 · 준비 칸 245 — 배정 문제');
    w.tick(at(61), 4, 245);
    expect(w.dsp()).toBe(2);
  } finally { w.done(); }
});

test('idle 0 · ready 245: 20 min → 0 · 35 min → 1 · same KST day recurrence → 0', () => {
  const w = world();
  try {
    w.tick(at(0), 0, 245); w.tick(at(20), 0, 245);
    expect(w.vmCards()).toBe(0);
    w.tick(at(35), 0, 245);
    expect(w.vmCards()).toBe(1);
    // condition clears, returns and holds again later the same KST day → no second card
    w.tick(at(60), 0, 10);
    for (const m of [120, 160, 200]) w.tick(at(m), 0, 245);
    expect(w.vmCards()).toBe(1);
    expect(w.dsp()).toBe(0);
  } finally { w.done(); }
});

test('ready ≤ 200 with idle 0 never cards, however long', () => {
  const w = world();
  try {
    for (const m of [0, 30, 60, 90]) w.tick(at(m), 0, 150);
    expect(w.vmCards()).toBe(0);
  } finally { w.done(); }
});

test('a new KST day may card again after the sustain window', () => {
  const w = world();
  try {
    w.tick(at(0), 0, 245); w.tick(at(35), 0, 245);
    expect(w.vmCards()).toBe(1);
    const nextDay = 24 * 60; // 03:00Z = 12:00 KST → next KST day
    w.tick(at(nextDay), 0, 245);
    expect(w.vmCards()).toBe(2); // condition held continuously → sustained
  } finally { w.done(); }
});

test('idle hands → DSP signal even with local room or ready below the scale ratio · never a VM card', () => {
  const w = world();
  try {
    w.tick(at(0), 4, 245, { room: true });
    w.tick(at(70), 4, 3);
    expect(w.dsp()).toBe(2);
    expect(w.vmCards()).toBe(0);
  } finally { w.done(); }
});

test('assign_signal_every_min override (5) re-signals inside the same hour', () => {
  const w = world();
  try {
    const g = { ...gate, assignSignalEveryMin: 5 };
    for (const m of [0, 3, 6, 12]) w.tick(at(m), 2, 245, { g });
    expect(w.dsp()).toBe(3);
  } finally { w.done(); }
});

test('missing spot trigger does not silently suppress the OP card', () => {
  const w = world();
  try {
    new DecisionLedger({ stateDir: w.root, now: () => at(0), resolveVersion: () => ({ released: null, dev: null, codename: null }) })
      .recordSeatDecision({ seat: 'OP', title: 'paid_vm_standing', delegation: 'VM capacity', decision: JSON.stringify({ decision: 'no', prefer: 'spot', until: '2026-12-20T00:00:00Z' }) });
    w.tick(at(0), 0, 245);
    w.tick(at(35), 0, 245);
    w.tick(at(36), 0, 245);
    expect(w.vmCards()).toBe(1);
  } finally { w.done(); }
});

test('unknown local load cannot authorize a standing spot decision', () => {
  const w = world();
  try {
    new DecisionLedger({ stateDir: w.root, now: () => at(0), resolveVersion: () => ({ released: null, dev: null, codename: null }) })
      .recordSeatDecision({ seat: 'OP', title: 'paid_vm_standing', delegation: 'VM capacity', decision: JSON.stringify({ decision: 'no', prefer: 'spot', until: '2026-12-20T00:00:00Z' }) });
    const db = openTriggerRegistry(w.root);
    try {
      const repo = resolve(import.meta.dir, '../..');
      registerTrigger(db, readTriggerDecl(join(repo, 'graphs', 'triggers', 'guardian-spot-workers.yaml'), repo), { now: at(0), packageRoot: repo });
    } finally { db.close(); }
    w.tick(at(0), 0, 245, { unknown: true });
    w.tick(at(35), 0, 245, { unknown: true });
    expect(w.vmCards()).toBe(1);
  } finally { w.done(); }
});

test('retired spot trigger falls back to one OP card', () => {
  const w = world();
  try {
    new DecisionLedger({ stateDir: w.root, now: () => at(0), resolveVersion: () => ({ released: null, dev: null, codename: null }) })
      .recordSeatDecision({ seat: 'OP', title: 'paid_vm_standing', delegation: 'VM capacity', decision: JSON.stringify({ decision: 'no', prefer: 'spot', until: '2026-12-20T00:00:00Z' }) });
    const db = openTriggerRegistry(w.root);
    try {
      const repo = resolve(import.meta.dir, '../..');
      registerTrigger(db, readTriggerDecl(join(repo, 'graphs', 'triggers', 'guardian-spot-workers.yaml'), repo), { now: at(0), packageRoot: repo });
      db.run("UPDATE graph_trigger_registry SET stage = 'retired' WHERE graph_id = ?", ['guardian-spot-workers']);
    } finally { db.close(); }
    w.tick(at(0), 0, 245);
    w.tick(at(35), 0, 245);
    w.tick(at(36), 0, 245);
    expect(w.vmCards()).toBe(1);
  } finally { w.done(); }
});

test('standing-no → spot ladder keeps its old trigger: idle 0 · ready 245 · 5 min → spot request, no OP card', () => {
  const w = world();
  try {
    const repo = join(import.meta.dir, '../..');
    new DecisionLedger({ stateDir: w.root, now: () => at(0), resolveVersion: () => ({ released: null, dev: null, codename: null }) })
      .recordSeatDecision({ seat: 'OP', title: 'paid_vm_standing', delegation: 'VM capacity', decision: JSON.stringify({ decision: 'no', prefer: 'spot', until: '2026-12-20T00:00:00Z' }) });
    const db = openTriggerRegistry(w.root);
    try {
      registerTrigger(db, readTriggerDecl(join(repo, 'graphs', 'triggers', 'guardian-spot-workers.yaml'), repo), { now: at(0), packageRoot: repo });
      w.tick(at(5), 0, 245); // first sight — the card's sustain window has not started, the spot ladder does not wait
      expect(listFires(db, 'guardian-spot-workers').filter(f => f.status === 'retry-wait').length).toBe(1);
      expect(w.vmCards()).toBe(0);
    } finally { db.close(); }
  } finally { w.done(); }
});
