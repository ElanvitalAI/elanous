// OWNER-BODY-RESOLVE (0.4.20 P0 · OP 12-18 22:5x) — synthetic events on the ONE owner-body resolver and its first assignment door
// (the prescription Rx · kit/elan-ledger/owner-liveness → coordinator-observe). Expected values are literals.
//   ① a live acting body keeps its assignment (via self)
//   ② a silent body → its deputy · an observe-only body (it ticks, never acts — 12-18 TC) → the next acting address breadth-first
//   ③ nobody acts on the whole map → the stand-in body: one «대행 요청» ledger row ⊕ one OP card (a second run writes neither)
//   ④ the Rx door: the MK organ breaches with DSP ticking fresh but its body observe-only → the Rx goes to BRD in the same tick
//      (before OWNER-BODY-RESOLVE it stayed on DSP: tick-only liveness) · the row names resolved_body BRD
//   ⑤ r1: the Rx walk is the canonical breadth-first one — A → deputy B (silent) hides no more A → up C (live)
//   ⑥ r1: the Rx door with the whole chain dead → the row's resolved_body = the stand-in ⊕ one «대행 요청» row ⊕ one OP card
//   ⑦ r1: the card failed (port throws) → row 1 · card 0 · the next call sends it → card 1 · a third call sends nothing
//   ⑧ r1c: the REAL Rx entries — triage (elan-ledger) and coordinator-observe — walk breadth-first: deputy B silent hides no more up C
//      (coordinator: DSP → deputy BRD silent (BRD → up Z live) · DSP → up GUARDIAN live ⇒ GUARDIAN · first-unseen gave Z)
//   ⑨ r1c: triage with the whole chain dead → escalated · resolved_body = stand-in · its card failed → the NEXT triage (another row ·
//      another day) sends it (retryProxyCards) · a sweep hand-off names the new body · the closing row keeps it
//   ⑩ r5: coordinator-observe with no liveness gate (liveness false) → the stored Rx says unverified (no resolved_body · never «self»)
//      and carries the deputy → up order still to try (DSP → BRD … · fail-closed)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { liveOwnerLiveness, resolveLiveOwner, type OwnerLiveness } from '../../../kit/elan-ledger/owner-liveness.js';
import { closeRx, loadElanLedgerPolicy, rxPath, sweepRxFile, triage } from '../../../kit/elan-ledger/index.js';
import { observeCoordinatorOrgan, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { liveOwnerBodyFacts, loadOwnerBodyPolicy, proxyRequestRow, recordProxyRequest, resolveOwnerBody, type OwnerBodyFacts } from '../../../kit/owner-body/index.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-18T14:00:00.000Z');

/** A synthetic map: A (deputy B · up C) · B (up D) · C · D. `act` / `tick` per address. */
function world(act: Record<string, 'act' | 'observe-only' | 'not-a-loop'>, tick: Record<string, boolean>): OwnerBodyFacts {
  const deputy: Record<string, string> = { A: 'B' }; const upOf: Record<string, string> = { A: 'C', B: 'D' };
  return { act: a => act[a] ?? 'act', ticking: a => tick[a] ?? false, deputy: a => deputy[a] ?? null, up: a => upOf[a] ?? null };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OWNER-BODY-RESOLVE',
  title: 'An assignment goes to a body that acts: itself · its deputy / up breadth-first · or one stand-in row ⊕ OP card',
  async run(ctx) {
    const root = ctx.universeRoot;
    const policy = loadOwnerBodyPolicy();
    // ①②③ the resolver
    const live = resolveOwnerBody('A', world({}, { A: true }), policy);
    const dead = resolveOwnerBody('A', world({}, { B: true }), policy);
    const observe = resolveOwnerBody('A', world({ A: 'observe-only', B: 'observe-only' }, { A: true, B: true, C: true }), policy);
    const none = resolveOwnerBody('A', world({ A: 'observe-only' }, {}), policy);
    const cards: string[] = [];
    const port = { card: (_to: string, _from: string, body: string) => { cards.push(body); return true; } };
    const row = proxyRequestRow({ key: 'scene:A', door: 'rx', ask: 'A 의 처방을 대행', resolved: none, now: NOW }, policy);
    const first = recordProxyRequest(root, row, policy, port);
    const again = recordProxyRequest(root, row, policy, port);
    const ledgerRows = readFileSync(join(root, policy.proxy.ledger), 'utf8').trim().split('\n').length;
    // ④ the Rx door (the real MK organ · the real liaison map · DSP's body declared observe-only by the injected card facts)
    mkdirSync(join(root, 'release'), { recursive: true });
    const db = new Database(join(root, 'release', 'features.sqlite'));
    db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
      CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));
      CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);`);
    db.run(`INSERT INTO release_schedules VALUES ('0.4.20', '2026-12-19T19:00:00.000Z', '2026-12-10T00:00:00.000Z', 'sim')`);
    for (let i = 0; i < 11; i++) {
      db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [`MK-${i}`, `MK-${i}`, 'MK', '2026-12-17T00:00:00.000Z']);
      db.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, NULL)', [`MK-${i}`, '0.4.20', 'yellow', `2026-12-17T0${i % 10}:00:00.000Z`, 'sim']);
    }
    db.close();
    for (const id of ['dsp', 'brd']) {
      mkdirSync(join(root, 'loop-agents', id), { recursive: true });
      writeFileSync(join(root, 'loop-agents', id, 'last-tick.json'), JSON.stringify({ at: new Date(NOW.getTime() - 2 * 60_000).toISOString() }));
    }
    const ids: Record<string, string> = { DSP: 'dsp', BRD: 'brd', MK: 'mk-super-agent' };
    const actFacts = { agentOf: (a: string) => ids[a.toUpperCase()] ?? null, entryKind: (id: string) => (id === 'dsp' || id === 'mk-super-agent' ? 'elan-organ.observe' : 'rights-turn.observe'), registered: () => true };
    const organs = loadOrgans().flatMap(x => (x.spec ? [x.spec] : []));
    const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: NOW, organs,
      liveness: liveOwnerLiveness(root, NOW, liveOwnerBodyFacts(root, NOW, policy, { actFacts })) });
    const rxRows = (organ: string) => readFileSync(prescriptionsPath(root, organ), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { actor?: string; resolved_body?: string });
    const rxBody = rxRows('mk').at(-1)?.resolved_body ?? null;
    // ⑤ breadth-first on the Rx walk (the shared reader shape)
    const bfs = resolveLiveOwner('A', { live: a => (a === 'C' ? true : a === 'B' || a === 'A' ? false : 'not-a-loop'), deputy: a => (a === 'A' ? 'B' : null), up: a => (a === 'A' ? 'C' : a === 'B' ? 'D' : null) });
    // ⑥ the Rx door, whole chain dead (a second universe dir for the organ ledger)
    const root2 = join(root, 'dead'); mkdirSync(join(root2, 'release'), { recursive: true });
    writeFileSync(join(root2, 'release', 'features.sqlite'), readFileSync(join(root, 'release', 'features.sqlite')));
    const rxCards: string[] = [];
    const deadO = await observeCoordinatorOrgan({ stateRoot: root2, agentId: 'mk-super-agent', now: NOW, organs,
      mail: { unread: () => [], reply: () => {}, ack: () => {}, cosCard: () => true },
      liveness: { live: a => (a === 'DSP' || a === 'BRD' ? false : a === 'MK' ? true : false), deputy: a => (a === 'DSP' ? 'BRD' : a === 'BRD' ? 'DSP' : null), up: () => null },
      proxyCard: { card: (_t, _f, b) => { rxCards.push(b); return true; } } });
    const deadRx = readFileSync(prescriptionsPath(root2, 'mk'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { resolved_body?: string }).at(-1)?.resolved_body ?? null;
    const proxy2 = readFileSync(join(root2, policy.proxy.ledger), 'utf8').trim().split('\n').length;
    // ⑦ card retry after a failed send
    const r7 = proxyRequestRow({ key: 'scene:retry', door: 'rx', ask: 'retry', resolved: none, now: NOW }, policy);
    const sent: string[] = [];
    const f1 = recordProxyRequest(root, r7, policy, { card: () => { throw new Error('store down'); } });
    const f2 = recordProxyRequest(root, r7, policy, { card: (_t, _f, b) => { sent.push(b); return true; } });
    const f3 = recordProxyRequest(root, r7, policy, { card: (_t, _f, b) => { sent.push(b); return true; } });
    const retryRows = readFileSync(join(root, policy.proxy.ledger), 'utf8').trim().split('\n').filter(l => l.includes('scene:retry')).length;
    // ⑧ the real Rx entries, breadth-first
    const fake = (live: Record<string, boolean>, map: Record<string, { deputy?: string; up?: string }>): OwnerLiveness =>
      ({ live: a => (a in live ? live[a]! : 'not-a-loop'), deputy: a => map[a]?.deputy ?? null, up: a => map[a]?.up ?? null });
    const ep = loadElanLedgerPolicy();
    const rx = (id: string, actor: string) => ({ id, elan: 'SCENE', kpi: 'lands_per_hour', symptom: 'scene red', actor, door: 'scene.door', due: new Date(NOW.getTime() + 600_000).toISOString(), verify: 'lands_per_hour >= 22', treg: 'none' as const });
    const r8 = triage(root, 'default', { elan: 'scene' }, rx('rx-bfs', 'QA'), NOW, ep, { liveness: fake({ QA: false, QB: false, QC: false, QD: true }, { QA: { deputy: 'QB', up: 'QC' }, QB: { up: 'QD' } }), proxyCard: { card: () => true } });
    const root3 = join(root, 'bfs'); mkdirSync(join(root3, 'release'), { recursive: true });
    writeFileSync(join(root3, 'release', 'features.sqlite'), readFileSync(join(root, 'release', 'features.sqlite')));
    const bfsO = await observeCoordinatorOrgan({ stateRoot: root3, agentId: 'mk-super-agent', now: NOW, organs,
      mail: { unread: () => [], reply: () => {}, ack: () => {}, cosCard: () => true },
      liveness: fake({ DSP: false, BRD: false, GUARDIAN: true, Z: true, MK: true }, { DSP: { deputy: 'BRD', up: 'GUARDIAN' }, BRD: { up: 'Z' } }) });
    const bfsRx = readFileSync(prescriptionsPath(root3, 'mk'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { actor?: string; resolved_body?: string }).at(-1);
    // ⑨ triage dead chain · card fails · the next triage (another row, the next day) sends it · sweep hand-off · close
    const t9cards: string[] = [];
    const t9 = triage(root, 'default', { elan: 'scene' }, rx('rx-dead', 'QA'), NOW, ep, { liveness: fake({ QA: false, QB: false, OP: false, DIRECTOR: false }, { QA: { deputy: 'QB' } }), proxyCard: { card: () => { throw new Error('store down'); } } });
    const nextDay = new Date(NOW.getTime() + 86_400_000);
    triage(root, 'default', { elan: 'scene' }, rx('rx-live', 'QA'), nextDay, ep, { liveness: fake({ QA: true }, { QA: { deputy: 'QB' } }), proxyCard: { card: (_t, _f, b) => { t9cards.push(b); return true; } } });
    const path9 = rxPath(root, 'default', { elan: 'scene' }, ep);
    const stored = () => readFileSync(path9, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { id: string; status: string; actor: string; resolved_body?: string });
    const deadRow = stored().find(r => r.id === 'rx-dead');
    sweepRxFile(path9, new Date(nextDay.getTime() + 3_600_000), () => null, ep);
    const handed = stored().filter(r => r.id === 'rx-live').at(-1)!;
    closeRx(root, 'default', { elan: 'scene' }, { rx: 'rx-live', by: handed.actor, outcome: 'done' }, new Date(nextDay.getTime() + 3_700_000), ep);
    const closed = stored().filter(r => r.id === 'rx-live').at(-1)!;
    // ⑩ no liveness gate
    const root4 = join(root, 'nogate'); mkdirSync(join(root4, 'release'), { recursive: true });
    writeFileSync(join(root4, 'release', 'features.sqlite'), readFileSync(join(root, 'release', 'features.sqlite')));
    await observeCoordinatorOrgan({ stateRoot: root4, agentId: 'mk-super-agent', now: NOW, organs, liveness: false,
      mail: { unread: () => [], reply: () => {}, ack: () => {}, cosCard: () => true } });
    const noGate = readFileSync(prescriptionsPath(root4, 'mk'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { actor?: string; resolved_body?: string; resolved_via?: string; resolved_path?: string[] }).at(-1);
    const got = {
      live: [live.resolved_body, live.via], deadRes: [dead.resolved_body, dead.via], observe: [observe.resolved_body, observe.via, observe.path.join('>')],
      none: [none.resolved_body, none.via, none.proxy ?? false], proxy: [first.written, first.carded, again.written, again.carded, ledgerRows, cards.length],
      rx: [o.prescription?.actor ?? null, o.prescription?.symptom.split('[책임 승계] ')[1] ?? null, rxBody],
      bfs: [bfs.owner, bfs.dead ?? false],
      dead: [deadO.prescription?.actor ?? null, deadRx, proxy2, rxCards.length],
      retry: [f1.written, f1.carded, f2.written, f2.carded, f3.carded, retryRows, sent.length],
      entries: [r8.actor, bfsRx?.actor ?? null, bfsRx?.resolved_body ?? null],
      noGate: [noGate?.actor ?? null, noGate?.resolved_body ?? null, noGate?.resolved_via ?? null, noGate?.resolved_path?.slice(0, 2) ?? null],
      triageDead: [t9.status, deadRow?.resolved_body ?? null, t9cards.length, handed.status, handed.actor, handed.resolved_body ?? null, closed.status, closed.resolved_body ?? null],
    };
    const want = {
      live: ['A', 'self'], deadRes: ['B', 'deputy'], observe: ['C', 'up', 'A>B>C'],
      none: ['CLAUDE-OP-PROXY', 'proxy', true], proxy: [true, true, false, false, 1, 1],
      rx: ['BRD', 'owner DSP silent → BRD', 'BRD'],
      bfs: ['C', false],
      dead: ['DSP', 'CLAUDE-OP-PROXY', 1, 1],
      retry: [true, false, false, true, false, 1, 1],
      entries: ['QD', 'GUARDIAN', 'GUARDIAN'],
      noGate: ['DSP', null, 'unverified', ['DSP', 'BRD']],
      triageDead: ['escalated', 'CLAUDE-OP-PROXY', 1, 'handoff', 'QB', 'QB', 'done', 'QB'],
    };
    ctx.recorder.event('owner-body-resolve', got);
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `want ${JSON.stringify(want)} · got ${JSON.stringify(got)}` };
  },
}];
