// OWNER-LIVENESS-GATE (B4 · 내부 문서 `TC-SUPER-ELAN` §3 · crown 12-17 03:0x) — a prescription's accountable owner is a live Elan,
// judged by the ONE shared rule (kit/mail-door/loop-liveness · mail-readers.yaml deputy_liveness).
//   CHAIN     silent DSP → deputy BRD (live) · mutual deputy pair both silent → up OP (not a loop = kept)
//   KEEP      live owner kept · a person seat kept
//   DEAD      nobody live on the chain → original kept with dead:true · the organ raises one red line ⊕ one COS card
//   ORGAN     the shipped MK organ's front-red row to DSP goes to BRD when DSP is silent (live reader on temp state)
// Expected values are independent literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveOwnerLiveness, resolveLiveOwner, type OwnerLiveness } from './owner-liveness.js';
import { observeCoordinatorOrgan } from '../elan-organ/coordinator-observe.js';
import { loadOrgans } from '../elan-organ/spec.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const fake = (live: Record<string, boolean>, map: Record<string, { deputy?: string; up?: string }>): OwnerLiveness => ({
  live: a => (a in live ? live[a]! : 'not-a-loop'), deputy: a => map[a]?.deputy ?? null, up: a => map[a]?.up ?? null,
});
const MAP = { DSP: { deputy: 'BRD', up: 'OP' }, BRD: { deputy: 'DSP', up: 'OP' } };
const NOW = new Date('2026-12-17T04:00:00.000Z');

function mkLedger(root: string): void {
  mkdirSync(join(root, 'release'), { recursive: true });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
    CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));
    CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);`);
  db.run(`INSERT INTO release_schedules VALUES ('0.4.18', '2026-12-18T19:00:00.000Z', '2026-12-10T00:00:00.000Z', 'sim')`);
  db.exec('BEGIN');
  for (let i = 0; i < 11; i++) {
    db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [`MK-${i}`, `MK-${i}`, 'MK', '2026-12-16T00:00:00.000Z']);
    db.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, NULL)', [`MK-${i}`, '0.4.18', 'yellow', `2026-12-16T0${i % 10}:00:00.000Z`, 'sim']);
  }
  db.exec('COMMIT'); db.close();
}
const tick = (root: string, id: string, minAgo: number) => {
  mkdirSync(join(root, 'loop-agents', id), { recursive: true });
  writeFileSync(join(root, 'loop-agents', id, 'last-tick.json'), JSON.stringify({ at: new Date(NOW.getTime() - minAgo * 60_000).toISOString() }));
};

describe('OWNER-LIVENESS-GATE', () => {
  test('CHAIN: silent DSP → BRD · mutual pair both silent → OP', () => {
    expect(resolveLiveOwner('DSP', fake({ DSP: false, BRD: true }, MAP))).toEqual({ owner: 'BRD', why: 'owner DSP silent → BRD' });
    expect(resolveLiveOwner('DSP', fake({ DSP: false, BRD: false }, MAP))).toEqual({ owner: 'OP', why: 'owner DSP silent → BRD · owner BRD silent → OP' });
  });
  test('BFS (OWNER-BODY-RESOLVE r1): a dead deputy branch never hides an acting up', () => {
    // A → deputy B (silent · B → up D) · A → up C (live): C, found before D
    expect(resolveLiveOwner('A', fake({ A: false, B: false, C: true, D: true }, { A: { deputy: 'B', up: 'C' }, B: { up: 'D' } })))
      .toEqual({ owner: 'C', why: 'owner A silent → B · owner B silent → C' });
  });
  test('KEEP: live · not a loop', () => {
    expect(resolveLiveOwner('DSP', fake({ DSP: true }, MAP))).toEqual({ owner: 'DSP', why: null });
    expect(resolveLiveOwner('HAND-02', fake({}, MAP))).toEqual({ owner: 'HAND-02', why: null });
  });
  test('DEAD: nobody live → original kept · dead', () => {
    const r = resolveLiveOwner('DSP', fake({ DSP: false, BRD: false }, { DSP: { deputy: 'BRD' }, BRD: { deputy: 'DSP' } }));
    expect(r).toEqual({ owner: 'DSP', why: 'owner DSP silent → BRD · owner BRD silent → no candidate · no live owner on the chain — kept DSP', dead: true });
  });
  test('ORGAN: the MK front-red row to DSP goes to BRD when DSP is silent (shared loop-liveness reader)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'owner-live-')); roots.push(root);
    mkLedger(root);
    tick(root, 'dsp', 180); tick(root, 'brd', 3);
    const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: NOW, organs: loadOrgans().flatMap(x => (x.spec ? [x.spec] : [])),
      liveness: liveOwnerLiveness(root, NOW) });
    expect([o.outcome, o.prescription?.actor, o.prescription?.owner]).toEqual(['breach', 'BRD', 'BRD']);
    expect(o.prescription?.symptom.endsWith('[책임 승계] owner DSP silent → BRD')).toBe(true);
  });
  test('DEAD-ORGAN: every owner silent → the row stays on DSP · ownerless red line · one COS card', async () => {
    const root = mkdtempSync(join(tmpdir(), 'owner-dead-')); roots.push(root);
    mkLedger(root);
    const cards: string[] = [];
    const mail = { unread: () => [], reply: () => {}, ack: () => {}, cosCard: (_f: string, body: string) => { cards.push(body); return true; } };
    const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: NOW, organs: loadOrgans().flatMap(x => (x.spec ? [x.spec] : [])),
      mail, liveness: fake({ DSP: false, BRD: false }, { DSP: { deputy: 'BRD' }, BRD: { deputy: 'DSP' } }) });
    expect([o.prescription?.actor, o.ownerless?.length, cards.length, o.why.includes('🔴 owner chain dead: 1')]).toEqual(['DSP', 1, 1, true]);
    // the next tick the same day: red line again · no second card
    const o2 = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: new Date(NOW.getTime() + 600_000), organs: loadOrgans().flatMap(x => (x.spec ? [x.spec] : [])),
      mail, liveness: fake({ DSP: false, BRD: false }, { DSP: { deputy: 'BRD' }, BRD: { deputy: 'DSP' } }) });
    expect([o2.ownerless?.length ?? 0, cards.length]).toEqual([1, 1]);   // the red line repeats · the card stays one
  });

  test('SELF-GUARD (r1e): the walk passes THROUGH the excluded organ (reads its up) · never returns it', () => {
    // (a) UX silent → up TC (the organ · excluded, even though live) → up OP (not a loop) ⇒ OP · not dead
    const map = { UX: { up: 'TC' }, TC: { deputy: 'COS', up: 'OP' }, COS: { up: 'OP' } };
    expect(resolveLiveOwner('UX', fake({ UX: false, TC: true, COS: false }, map), { exclude: ['TC'] }))
      .toEqual({ owner: 'OP', why: 'owner UX silent → TC · owner TC excluded (the organ itself) → COS · owner COS silent → OP' });
    // (b) the owner itself is excluded (and live) ⇒ never returned — the walk goes on to its deputy
    expect(resolveLiveOwner('TC', fake({ TC: true, COS: true }, map), { exclude: ['TC'] }))
      .toEqual({ owner: 'COS', why: 'owner TC excluded (the organ itself) → COS' });
    // nothing live past it: DSP silent · deputy TC excluded with no deputy/up → dead
    const r = resolveLiveOwner('DSP', fake({ DSP: false, TC: true }, { DSP: { deputy: 'TC' } }), { exclude: ['TC'] });
    expect([r.owner, r.dead]).toEqual(['DSP', true]);
  });
  test('DEAD-VIA-ORGAN (r1e): observeCoordinatorOrgan — the chain runs into the organ itself with no OP behind → ownerless · red line · one COS card', async () => {
    const root = mkdtempSync(join(tmpdir(), 'owner-self-')); roots.push(root);
    mkLedger(root);
    const cards: string[] = [];
    const mail = { unread: () => [], reply: () => {}, ack: () => {}, cosCard: (_f: string, body: string) => { cards.push(body); return true; } };
    const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: NOW, organs: loadOrgans().flatMap(x => (x.spec ? [x.spec] : [])),
      mail, liveness: fake({ DSP: false, MK: true }, { DSP: { deputy: 'MK' } }) });
    expect([o.prescription?.actor, o.ownerless?.length, cards.length]).toEqual(['DSP', 1, 1]);
  });
});
