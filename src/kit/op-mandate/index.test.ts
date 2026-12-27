import { exerciseOrganFlap, exerciseStoppedOrgans } from '../../ux-sim/sim-world/supervisors/elans-down-unowned.js';
import { simWorldScenarios as hqLoadCauseScenarios } from '../../ux-sim/sim-world/supervisors/hq-load-cause-from-measured-cpu.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultMsgStorePath, MsgStore } from '../../msg/msg-store.js';
import { ceoTick, groupLoadCauses, loadMandate, type CeoFacts } from './index.js';
import { liveFacts, reviveMapAudit, runCeoTick, startWithReadback, verifyTick, type Started } from './live.js';

const healthy: CeoFacts = {
  guardianDiagnosisAgeMin: 5, opThinkAgeMin: 3,
  guardian: { brainExhausted: false, turns: null, acts: null, harmful: null, ledgerSplit: null },
  hq: { loadPerCpu: 0.5, rebooting: false }, elans: [], kpis: [{ name: 'lands_per_hour', stage: 'land', value: 50, target: 50 }], patterns: [], budgetOverrun: null,
};

test('a healthy federation: complete observation, no deviation, no act', () => {
  const r = ceoTick({ facts: healthy, mandate: loadMandate(), prev: [], nowMs: 0, version: '0.4.10' });
  expect(r.observe.complete).toBe(true);
  expect(r.heal).toBeNull();
});

test('the guardian diagnosis missing outranks a KPI shortfall and hands OP the stand-in duties', () => {
  const r = ceoTick({ facts: { ...healthy, guardianDiagnosisAgeMin: null, kpis: [{ name: 'lands_per_hour', stage: 'land', value: 10, target: 50 }] }, mandate: loadMandate(), prev: [], nowMs: 0, version: '0.4.10' });
  expect(r.observe.missing).toEqual(['guardian_diagnosis']);
  expect([r.heal?.symptom, r.heal?.owner, r.heal?.standIn]).toEqual(['guardian-diagnosis-missing', 'RUN-DOCTOR', ['host-quarantine', 'lease']]);
});

test('a CEO top-goal change re-plans through COS on the next tick; OP never edits the top goal itself', () => {
  const m = loadMandate();
  const t1 = ceoTick({ facts: { ...healthy, topGoals: 'lands_per_hour=50' }, mandate: m, prev: [], nowMs: 0, version: '0.4.10' });
  const t2 = ceoTick({ facts: { ...healthy, topGoals: 'lands_per_hour=60' }, mandate: m, prev: [t1], nowMs: 1, version: '0.4.10' });
  expect([t1.heal, t2.heal?.symptom, t2.heal?.owner]).toEqual([null, 'top-goal-changed', 'COS']);
  expect((m as unknown as { top_goals: { op_may_change: boolean } }).top_goals.op_may_change).toBe(false);
});

test('live: revive acts start detached (every dead Elan in roll-call order) — the next tick verifies, the door bound never kills them', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-ceo-detach-'));
  try {
    const waited: string[] = []; const started: string[] = [];
    const row = await runCeoTick({ root, nowMs: Date.parse('2026-12-09T04:39:00Z'), version: '0.4.10', ports: { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }) },
      door: (a) => { waited.push(a.join(' ')); return { rc: 143, out: '' }; },
      detach: (a) => { started.push(a.join(' ')); return { rc: 0, out: 'started' }; } });
    // no tick files under this root → every roll-call Elan is down → one revive per Elan, all detached
    expect(row.heal?.door).toBe('revive');
    // the waited door carries only the other deviations' mails and the cells their missing acts open, never a revive
    expect(waited.filter(a => !a.startsWith('msg post ') && !a.startsWith('release checklist add '))).toEqual([]);
    expect(started.slice(0, 3)).toEqual([
      'loop agent guardian tick', 'loop agent steward-mail tick', 'loop agent run-doctor tick',
    ]);
    expect(row.deviations).toContainEqual(expect.objectContaining({ key: 'elans-down:RUN-DOCTOR', severity: 1, owner: 'RUN-DOCTOR' }));
    expect(started.length).toBe(loadMandate().revival.roll_call.length);
    // every revive started, but the orders beside them were cut: the tick says so
    expect((row as { rc?: number | null }).rc).toBe(143);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('13:5x audit: the order door speaks the msg vocabulary · a stale Elan is a deviation, not a missing observation · revive climbs before any mail', () => {
  const m = loadMandate();
  expect(m.doors.order![m.doors.order!.indexOf('--kind') + 1]).toBe('request');
  const facts = { ...healthy, elans: [{ address: 'REVIEW-LOOP', tickAgeMin: 140, freshMin: 30 }, { address: 'COS', tickAgeMin: 3, freshMin: 30 }] };
  const t1 = ceoTick({ facts, mandate: m, prev: [], nowMs: 0, version: '0.4.10' });
  expect(t1.observe.missing).toEqual([]);
  expect([t1.heal?.door, t1.heal?.argv.join(' ')]).toEqual(['revive', 'loop agent review-loop tick']);
  const t2 = ceoTick({ facts, mandate: m, prev: [t1], nowMs: 1, version: '0.4.10' });
  expect([t2.heal?.door, t2.heal?.argv.join(' ')]).toEqual(['revive', 'loop trigger tick --only review-loop-agent']);
  const t3 = ceoTick({ facts, mandate: m, prev: [t1, t2], nowMs: 2, version: '0.4.10' });
  expect([t3.heal?.door, t3.heal?.owner]).toEqual(['order', 'RUN-DOCTOR']);
});

// OP-CEO-TICK-REVIVE-DETACHED (12-09 15:5x): rc 143 on the revive door ×3 — the act must return inside the readback window, read back
// what it can (early exit rc · alive · tick file beat), and never revive the wrong Elan through a wrong address map.
const fake = (o: { exitAfterMs?: number; code?: number; onStart?: () => void }): Started => {
  o.onStart?.();
  return { pid: 4242, exited: new Promise(r => { if (o.exitAfterMs !== undefined) setTimeout(() => r(o.code ?? 0), o.exitAfterMs); }), unref() {}, tail: () => 'loop agent: unknown agent' };
};

test('revive readback: a long agent tick returns in the window (alive · rc 0), a tick-file beat is read back, an early failure is the rc', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'op-ceo-readback-'));
  try {
    const tick = join(dir, 'last-tick.json'); writeFileSync(tick, '{}'); utimesSync(tick, new Date(0), new Date(0));
    const mtimeMs = (p: string) => statSync(p).mtimeMs;
    const t0 = Date.now();
    const slow = await startWithReadback(['loop', 'agent', 'steward-mail', 'tick'], tick, { readbackMs: 300, mtimeMs, start: () => fake({}) }); // never exits (a 5-min tick)
    expect(Date.now() - t0).toBeLessThan(5_000); // 출처: #44676 — the cell bound «revive returns < 5 s» (OP-CEO-TICK-REVIVE-DETACHED C1 · readback 3 s policy ⊕ load slack)
    expect([slow.rc, slow.out]).toEqual([0, 'loop agent steward-mail tick alive pid 4242 · tick pending (next CEO tick verifies)']);
    const beat = await startWithReadback(['loop', 'agent', 'guardian', 'tick'], tick, { readbackMs: 300, mtimeMs, start: () => fake({ onStart: () => writeFileSync(tick, '{"beat":1}') }) });
    expect(beat.out).toEndWith('· beat');
    const bad = await startWithReadback(['loop', 'agent', 'nobody', 'tick'], tick, { readbackMs: 2_000, mtimeMs, start: () => fake({ exitAfterMs: 20, code: 2 }) });
    expect([bad.rc, bad.out]).toEqual([2, 'loop agent nobody tick exited early rc 2 · loop agent: unknown agent']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('revive map: the live mandate maps every roll-call address to its own Elan (COS = steward-mail) · a wrong map is caught and refused, not spawned', async () => {
  const m = loadMandate();
  expect(reviveMapAudit(m)).toEqual({});
  expect(m.revival.agents.COS).toBe('steward-mail');
  const wrong = { ...m, revival: { ...m.revival, agents: { ...m.revival.agents, COS: 'review-loop' }, triggers: { ...m.revival.triggers, 'RUN-DOCTOR': 'run-doctor' } } } as typeof m;
  const faults = reviveMapAudit(wrong);
  expect(faults.COS).toContain('agent review-loop answers to REVIEW-LOOP');
  expect(faults['RUN-DOCTOR']).toContain('trigger run-doctor');
  // the live tick refuses the mismapped revive (rc 2) and still starts the rest — all in parallel, under the bound
  const root = mkdtempSync(join(tmpdir(), 'op-ceo-map-'));
  try {
    mkdirSync(join(root, 'loop-agents'), { recursive: true });
    const started: string[] = [];
    const t0 = Date.now();
    const row = await runCeoTick({ root, nowMs: Date.now(), version: '0.4.10', mandate: wrong, ports: { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }) },
      door: () => ({ rc: 143, out: '' }),
      detach: (a, ctx) => startWithReadback(a, ctx.tickFile, { readbackMs: 200, mtimeMs: () => null, start: () => { started.push(ctx.address); return fake({}); } }) });
    expect(Date.now() - t0).toBeLessThan(5_000); // 출처: #44676 — the cell bound «revive returns < 5 s» (OP-CEO-TICK-REVIVE-DETACHED C1 · readback 3 s policy ⊕ load slack)
    expect(started).not.toContain('COS');
    expect(started.length).toBe(m.revival.roll_call.length - 2);
    expect((row as { rc?: number | null }).rc).toBe(2);
    expect((row as { out?: string }).out).toContain('revive-map COS: agent review-loop answers to REVIEW-LOOP');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// OP-CEO-TICK-OVERLOAD-DOOR (12-09 16:18 · 16:46): load alone ordered «웜 스탠바이 승격» every tick. Proof for C1 · E1 · U1
// (scene supervisors/GOAL-OP-CEO-TICK-OVERLOAD-DOOR-PROOF): overload → the top causes' owner doors, never a promotion; unresponsive → promotion.
const PROMOTE = /스탠바이 승격/u;
test('E1: load 2.7×cores from a file-watch daemon ⊕ 160+ worktrees → cleanup order to the worktree seat (first) ⊕ file-watch owner · no promotion', () => {
  const m = loadMandate();
  const causes = groupLoadCauses(m.hq_overload, [
    { pcpu: 180, cmd: '/opt/homebrew/bin/fswatch -r /Users/x/elanous-hq' }, { pcpu: 40, cmd: 'node chokidar-cli src' },
    { pcpu: 30, cmd: 'bun test src/kit' }, { pcpu: 20, cmd: '/usr/bin/codex -p seat' },
  ], [{ seat: 'OP', count: 164 }, { seat: 'TC', count: 12 }]);
  const r = ceoTick({ facts: { ...healthy, hq: { loadPerCpu: 2.7, rebooting: false, causes } }, mandate: m, prev: [], nowMs: 0, version: '0.4.10' });
  expect(r.heal?.symptom).toBe('hq-overload');
  // HQ-LOAD-CAUSE-FROM-MEASURED-CPU: unmeasured worktree folder counts are ignored; file-watch is the ranked cause
  expect(r.heal?.orders?.map(o => `${o.cause}:${o.owner}:${o.decide === true}:${o.subject ?? ''}`)).toEqual(['file-watch:RUN-DOCTOR:false:']); // tests 0.3 < 1 core · TUIs 0.2 < 2
  expect([r.heal?.door, r.heal?.orders?.[0]?.argv.includes('RUN-DOCTOR')]).toEqual(['order', true]);
  for (const o of r.heal!.orders!) expect(o.argv.join(' ')).not.toMatch(PROMOTE);
  expect(r.deviations.map(d => d.symptom)).not.toContain('hq-unresponsive');
});

test('C1: tests/gates dominate → GATE-DESK offload door · nothing over its min → a search for the cause, held on first sight · still no promotion', () => {
  const m = loadMandate();
  const gates = groupLoadCauses(m.hq_overload, [{ pcpu: 450, cmd: 'bun test --timeout 60000' }, { pcpu: 120, cmd: 'node_modules/.bin/tsc -p .' }], []);
  const r = ceoTick({ facts: { ...healthy, hq: { loadPerCpu: 2.1, rebooting: false, causes: gates } }, mandate: m, prev: [], nowMs: 0, version: '0.4.10' });
  expect(r.heal?.orders?.map(o => `${o.cause}:${o.owner}`)).toEqual(['tests-gates:GATE-DESK']);
  expect(r.heal?.orders?.[0]?.order).toContain('offload');
  const none = ceoTick({ facts: { ...healthy, hq: { loadPerCpu: 2.1, rebooting: false, causes: [] } }, mandate: m, prev: [], nowMs: 0, version: '0.4.10' });
  expect([none.heal?.symptom, none.heal?.search, none.heal?.held]).toEqual(['hq-overload', 'cause-search:hq-overload', 'first-sight']);
  expect(none.heal!.argv.join(' ')).not.toMatch(PROMOTE);
});

test('HQ-LOAD-WATCH-HEALS: the guardian measured where the load comes from → an order that names the largest origin, no search', () => {
  const r = ceoTick({ facts: { ...healthy, hq: { loadPerCpu: 3.9, rebooting: false, causes: [], origins: ['pool.py 23s cpu 42 starts', 'trigger green-command 22s cpu 7 starts'] } }, mandate: loadMandate(), prev: [], nowMs: 0, version: '0.4.10' });
  expect(r.heal?.search).toBeUndefined();
  expect(r.heal?.orders?.map(o => [o.cause, o.order.includes('pool.py 23s cpu 42 starts')])).toEqual([['measured-cpu', true]]);
  expect(r.heal!.argv.join(' ')).toContain('trigger green-command');
  // a ranked cause does not hide the measured origins
  const both = ceoTick({ facts: { ...healthy, hq: { loadPerCpu: 3.9, rebooting: false, causes: [{ cause: 'file-watch', value: 8 }], origins: ['pool.py 23s cpu 42 starts'] } }, mandate: loadMandate(), prev: [], nowMs: 0, version: '0.4.10' });
  expect([both.heal?.orders?.[0]?.cause, both.heal!.argv.join(' ').includes('pool.py 23s cpu 42 starts')]).toEqual(['file-watch', true]);
  expect(r.heal!.argv.join(' ')).not.toMatch(PROMOTE);
});

test('C1: only an unresponsive or rebooting HQ earns the standby promotion (load irrelevant)', () => {
  const m = loadMandate();
  for (const hq of [{ loadPerCpu: 0.3, rebooting: false, unresponsive: true }, { loadPerCpu: 3, rebooting: true }]) {
    const r = ceoTick({ facts: { ...healthy, hq }, mandate: m, prev: [], nowMs: 0, version: '0.4.10' });
    expect(r.heal?.symptom).toBe(hq.rebooting ? 'hq-reboot' : 'hq-unresponsive');
    expect([r.heal?.owner, r.heal?.argv.join(' ')].join(' ')).toMatch(PROMOTE);
    expect(r.heal?.orders).toBeUndefined();
  }
});

test('U1: synthetic overload sample in a test-universe root → the tick row records the cause-specific orders (all sent) and no promotion', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-ceo-overload-'));
  try {
    const sent: string[] = [];
    const m = loadMandate();
    // a healthy federation otherwise: the guardian's diagnosis ⊕ every Elan's tick file fresh (now)
    for (const f of [...(m.inputs.guardian_diagnosis!.files ?? []), ...Object.values(m.inputs.elan_reports!.elans ?? {}).map(x => `loop-agents/${x}`)]) {
      mkdirSync(join(root, f, '..'), { recursive: true }); writeFileSync(join(root, f), '{}');
    }
    const row = await runCeoTick({ root, nowMs: Date.now(), version: '0.4.10', mandate: m,
      ports: { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }), loadPerCpu: () => 2.7,
        // a stalled hand TUI (the screen stopped) is a cause · its CPU counts only because of that evidence
        hqCauses: (mm) => groupLoadCauses(mm.hq_overload, [{ pcpu: 300, cmd: 'bun run test:deterministic' }, { pid: 700, ppid: 1, pcpu: 220, cmd: '/usr/local/bin/eln --name tc' }], [{ seat: 'OP', count: 170 }],
          [{ seat: 'HAND-09', pid: 700, kind: 'eln', stalled: true, working: false, idleMin: 30 }]) },
      door: (a) => { sent.push(a.join(' ')); return { rc: 0, out: 'ok' }; } });
    expect(row.heal?.orders?.map(o => `${o.cause}:${o.owner}`)).toEqual(['tests-gates:GATE-DESK', 'hand-tuis:RUN-DOCTOR']);
    expect(sent.length).toBe(2);
    expect(sent.join('\n')).not.toMatch(PROMOTE);
    expect((row as { rc?: number | null }).rc).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a stopped R&R organ appears as an owned elans-down deviation', () => {
  const row = ceoTick({
    facts: { ...healthy, elans: [{ address: 'RUN-DOCTOR', tickAgeMin: 60, freshMin: 15 }] },
    mandate: loadMandate(), prev: [], nowMs: 0, version: '0.4.10',
  });
  expect(row.deviations.find(d => d.key === 'elans-down:RUN-DOCTOR')).toMatchObject({ severity: 1, owner: 'RUN-DOCTOR' });
});

for (const downAfterMin of [16, 30]) test(`RUN-DOCTOR down again ${downAfterMin} minutes after revival`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-ceo-flap-'));
  try {
    const { row, cards } = await exerciseOrganFlap(root, downAfterMin);
    expect(row).toMatchObject({ owner: 'RUN-DOCTOR', severity: 1 });
    if (downAfterMin === 16) {
      expect(row).toMatchObject({ flap: true, revived_at: '2026-12-14T04:35:00.000Z',
        down_again_at: '2026-12-14T04:51:00.000Z', cause: 'tick timeout 600000ms SIGTERM' });
      expect(cards).toHaveLength(1);
      expect(cards[0]?.slice(4, 6)).toEqual(['--to', 'RUN-DOCTOR']);
    } else {
      expect(row).not.toHaveProperty('flap');
      expect(cards).toHaveLength(0);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CEO tick reports the first observed stop cause for both R&R organs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-ceo-stopped-'));
  try {
    const rows = await exerciseStoppedOrgans(root);
    expect(rows.find(row => row.key === 'elans-down:RUN-DOCTOR')).toMatchObject({
      severity: 1, owner: 'RUN-DOCTOR', cause: 'tick timeout 600000ms SIGTERM',
    });
    expect(rows.find(row => row.key === 'elans-down:JUDGE-BUTLER')).toMatchObject({
      severity: 1, owner: 'REVIEW-LOOP', cause: 'worker exited with code 1',
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OP orders skip readerless rungs for each cause and keep readable owners and terminal decisions', () => {
  const m = loadMandate();
  const hq = m.hq_overload;
  const facts = { ...healthy, hq: { loadPerCpu: 3, rebooting: false,
    causes: [{ cause: 'file-watch', value: 8 }, { cause: 'tests-gates', value: 4 }] } };
  const tick = (first: string, ladder: string[]) => ceoTick({
    facts, prev: [], version: 'sim', nowMs: 0, noReader: ['CLAUDE-OP', 'DIRECTOR'],
    mandate: { ...m, symptoms: { ...m.symptoms, 'hq-overload': { ...m.symptoms['hq-overload']!, ladder } },
      hq_overload: { ...hq, causes: { ...hq.causes,
        'file-watch': { ...hq.causes['file-watch']!, owner: first },
        'tests-gates': { ...hq.causes['tests-gates']!, owner: 'CLAUDE-OP' } } } },
  }).heal!;
  const ladder = ['from-cause', 'DIRECTOR', 'RUN-DOCTOR', 'OP-DECIDE'];
  expect(tick('OP', ladder).orders?.map(o => o.owner)).toEqual(['OP', 'RUN-DOCTOR']);
  expect(tick('claude-op', ladder).owner).toBe('RUN-DOCTOR');
  expect(tick('RUN-DOCTOR', ladder).owner).toBe('RUN-DOCTOR');
  expect(tick('CLAUDE-OP', ['from-cause']).orders?.map(o => o.argv)).toEqual([[], []]);
});

test('recoverOrders delivers orders beyond the 50th when the first 50 copies remain unacknowledged', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-ceo-recovery-'));
  try {
    const m = loadMandate();
    for (const f of [...(m.inputs.guardian_diagnosis!.files ?? []), ...Object.values(m.inputs.elan_reports!.elans ?? {}).map(x => `loop-agents/${x}`)]) {
      mkdirSync(join(root, f, '..'), { recursive: true }); writeFileSync(join(root, f), '{}');
    }
    const storePath = defaultMsgStorePath(root);
    mkdirSync(join(storePath, '..'), { recursive: true });
    const old = new MsgStore(storePath, { readers: null });
    for (let i = 0; i < 55; i++) old.post({ from: 'OP', to: 'CLAUDE-OP', kind: 'request', body: `[OP · 오더 · 기한 30분 · 다음 틱 검증] legacy order ${i}` });
    old.close();
    const tick = (nowMs: number) => runCeoTick({ root, nowMs, version: 'sim', mandate: m, noReader: ['CLAUDE-OP'],
      ports: { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }) }, door: () => ({ rc: 0, out: 'ok' }) });
    const r1 = await tick(1_000);
    expect(r1.orderRecovery).toMatchObject({ to: 'COS', forwarded: 50, read: 0, pending: 0 });
    // Leave all 50 forwarded copies in COS unacknowledged, then run another tick.
    const r2 = await tick(2_000);
    expect(r2.orderRecovery).toMatchObject({ to: 'COS', forwarded: 5, read: 0, pending: 0, scanned: 5 });
    const store = new MsgStore(storePath);
    try {
      expect(store.unreadCount('COS')).toBe(55);
      const bodies = store.listByRecipient('COS', 0, 100).map(msg => msg.body);
      expect(bodies.some(b => b.endsWith('legacy order 50'))).toBe(true);
      expect(bodies.some(b => b.endsWith('legacy order 54'))).toBe(true);
      const [expired, seen] = store.listByRecipient('COS', 0, 2);
      store.recordReceipt({ messageId: expired!.id, recipient: 'COS', state: 'expired', source: 'cli' });
      store.recordReceipt({ messageId: seen!.id, recipient: 'COS', state: 'seen', source: 'cli' });
      const r3 = await tick(3_000);
      expect(r3.orderRecovery).toMatchObject({ forwarded: 0, read: 1, pending: 49, scanned: 50 });
      expect(store.listByRecipient('CLAUDE-OP', 0, 1)[0]?.body).toEndWith('legacy order 0');
    } finally { store.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a failed recovery fails verification and retries after the store is restored', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-retry-'));
  try {
    const m = loadMandate();
    const path = defaultMsgStorePath(root);
    mkdirSync(path, { recursive: true });
    const tick = (nowMs: number) => runCeoTick({ root, nowMs, version: 'sim', mandate: m, noReader: ['CLAUDE-OP'],
      ports: { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }) }, door: () => ({ rc: 0, out: 'ok' }) });
    await tick(1_000);
    expect(verifyTick(root, m, 1_000, 1)).toEqual({ outcome: 'fail', why: 'order recovery failed' });
    rmSync(path, { recursive: true });
    const store = new MsgStore(path, { readers: null });
    store.post({ from: 'OP', to: 'CLAUDE-OP', kind: 'request', body: '[OP · 오더 · retry]' });
    store.close();
    expect((await tick(2_000)).orderRecovery).toMatchObject({ forwarded: 1, scanned: 1 });
    expect(verifyTick(root, m, 2_000, 1).outcome).toBe('ok');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('op-mandate ledger_ranges excludes inputs.kpi_tree.fresh_min while allowing active fresh_min overrides', () => {
  const base = loadMandate();
  expect(base.ledger_ranges?.['inputs.kpi_tree.fresh_min']).toBeUndefined();
  expect(base.ledger_ranges?.['inputs.hq_health.fresh_min']).toEqual([5, 60]);
  const overridden = loadMandate(undefined, [
    {
      kind: 'knob', id: 'GUARDIAN:op-mandate.inputs.kpi_tree.fresh_min:2026-12-19T00:00:00Z',
      elan: 'GUARDIAN', knob: 'op-mandate.inputs.kpi_tree.fresh_min', from: 60, to: 15, clamp: [15, 120],
      at: '2026-12-19T00:00:00Z', reason: 'test', status: 'kept', verify_at: '2026-12-19T00:00:00Z',
      revert_if: '', why: 'test', clamped: false,
    },
    {
      kind: 'knob', id: 'GUARDIAN:op-mandate.inputs.hq_health.fresh_min:2026-12-19T00:00:00Z',
      elan: 'GUARDIAN', knob: 'op-mandate.inputs.hq_health.fresh_min', from: 15, to: 30, clamp: [5, 60],
      at: '2026-12-19T00:00:00Z', reason: 'test', status: 'kept', verify_at: '2026-12-19T00:00:00Z',
      revert_if: '', why: 'test', clamped: false,
    },
  ]);
  expect(overridden.inputs.kpi_tree?.fresh_min).toBe(base.inputs.kpi_tree?.fresh_min);
  expect(overridden.inputs.hq_health?.fresh_min).toBe(30);
});

test('KPI-ORDER-DEDUP-OPEN: open KPI order is updated in-thread instead of creating a new order, and reopens after reply', () => {
  const m = loadMandate();
  const t0 = Date.parse('2026-12-22T00:00:00.000Z');
  const breached: CeoFacts = { ...healthy, kpis: [{ name: 'greens_per_hour', stage: 'judge', value: 0, target: 10 }] };
  const r1 = ceoTick({ facts: breached, mandate: m, prev: [], nowMs: t0, version: '0.4.24' });
  expect(r1.heal?.door).toBe('order');
  expect(r1.heal?.owner).toBe('COS');
  const sent1 = { ...r1, heal: { ...r1.heal!, msgId: 454484 } };

  const r2 = ceoTick({ facts: breached, mandate: m, prev: [sent1], nowMs: t0 + 30 * 60_000, version: '0.4.24' });
  expect(r2.heal?.door).toBe('order-update');
  expect(r2.heal?.msgId).toBe(454484);
  expect(r2.heal?.argv).toEqual([
    'msg', 'post', '--from', 'OP', '--to', 'COS', '--kind', 'notice', '--reply-to', '454484',
    '--body', '[OP · 오더 갱신 #454484] greens_per_hour 0/10 (judge)',
  ]);

  const r3 = ceoTick({ facts: { ...breached, closedKpiOrders: [454484] }, mandate: m, prev: [sent1], nowMs: t0 + 60 * 60_000, version: '0.4.24' });
  expect(r3.heal?.door).toBe('order');
});

test('HQ-LOAD-CAUSE-FROM-MEASURED-CPU sim scene passes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-mandate-hq-load-cause-'));
  try {
    const result = await hqLoadCauseScenarios[0]!.run({
      universeRoot: root,
      recorder: { step: () => {}, event: () => {} },
    } as never);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('KPI order stays open when a thread row has no known sender', () => {
  const m = loadMandate();
  const now = Date.parse('2026-12-22T00:00:00.000Z');
  const breached: CeoFacts = { ...healthy, kpis: [{ name: 'greens_per_hour', stage: 'judge', value: 0, target: 10 }] };
  const initial = ceoTick({ facts: breached, mandate: m, prev: [], nowMs: now, version: 'test' });
  const sent = { ...initial, heal: { ...initial.heal!, msgId: 454484 } };
  const root = mkdtempSync(join(tmpdir(), 'kpi-thread-'));
  try {
    const facts = liveFacts(root, m, now, { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 0 } }), replies: () => [{ body: 'unknown', atMs: now }] }, [sent]);
    expect(facts.closedKpiOrders ?? []).toEqual([]);
    const other = liveFacts(root, m, now, { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 0 } }), replies: () => [{ from: 'OP', body: 'update', atMs: now }, { from: 'OTHER', body: 'hello', atMs: now }] }, [sent]);
    expect(other.closedKpiOrders ?? []).toEqual([]);
    const closed = liveFacts(root, m, now, { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 0 } }), replies: () => [{ from: 'COS', body: 'working', atMs: now }] }, [sent]);
    expect(closed.closedKpiOrders).toEqual([454484]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
