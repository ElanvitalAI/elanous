// OP-ORDER-HAND-TUI-FALSE-STALE (12-11 #361631 #361704 #362198 #362278 #362421 …): the OP CEO tick ordered «손 TUI N코어 — 멈춘·중복
// 손 세션 정리» every 30 min while the four HQ hand TUIs (HAND-02/04/05/06) were alive and working — the old hand-tuis regex summed the CPU
// of every `bin/elanous.mjs` process, and the real HQ load was the remote hands' ssh door (sshd-session → bun, ~95 starts/min ·
// HQ-REMOTE-HANDS-403-SSH-FALLBACK). Proof: ① a hand TUI is a cause only with stall evidence · ② a cause whose cell is open, declined
// with a reason, or sent to the same owner inside the cooldown is held · ③ the ssh door is its own cause and names the real culprit.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ceoTick, groupLoadCauses, loadMandate, tuiEvidence, type CeoFacts, type CeoTickRow, type HqProc, type HqTui } from './index.js';
import { runCeoTick, tuisFromPanes } from './live.js';

const SSH_CELL = 'HQ-REMOTE-HANDS-403-SSH-FALLBACK';
const healthy: CeoFacts = {
  guardianDiagnosisAgeMin: 5, opThinkAgeMin: 3,
  guardian: { brainExhausted: false, turns: null, acts: null, harmful: null, ledgerSplit: null },
  hq: { loadPerCpu: 0.5, rebooting: false }, elans: [], kpis: [{ name: 'lands_per_hour', stage: 'land', value: 50, target: 50 }], patterns: [], budgetOverrun: null,
};

/** the 12-11 23:5x HQ: four working hand TUIs (high CPU, recent output) ⊕ 95 ssh-door bun calls ⊕ HQ's own one-shot CLI calls */
function world12_11(): { procs: HqProc[]; tuis: HqTui[] } {
  const tuiCmd = '/Users/x/.bun/bin/bun /Users/x/.local/share/elanous/current/node_modules/elanous/bin/elanous.mjs --provider openai-codex --model gpt-6-luna --resume abc';
  const tuis: HqTui[] = [
    { seat: 'HAND-02', pid: 15255, kind: 'eln', stalled: false, working: false, idleMin: 1 },
    { seat: 'HAND-04', pid: 9577, kind: 'eln', stalled: false, working: true, idleMin: 0.2 },
    { seat: 'HAND-05', pid: 54616, kind: 'eln', stalled: false, working: false, idleMin: 3 },
    { seat: 'HAND-06', pid: 7572, kind: 'eln', stalled: false, working: false, idleMin: 2 },
  ];
  const procs: HqProc[] = [
    { pid: 1, ppid: 0, pcpu: 0, cmd: '/sbin/launchd' },
    ...tuis.map((t, n) => ({ pid: t.pid, ppid: t.pid - 2, pcpu: [34, 54, 56, 30][n]!, cmd: tuiCmd })),
    { pid: 11995, ppid: 66546, pcpu: 44, cmd: '/Users/x/.bun/bin/bun /Users/x/.local/share/elanous/current/node_modules/elanous/bin/elanous.mjs side status-board --json' },
  ];
  for (let n = 0; n < 95; n++) { // sshd-session [postauth] → sshd-session: joosung@notty → bun …/elanous.mjs work hq-tool seat-mail-rest
    const base = 20_000 + n * 3;
    procs.push({ pid: base, ppid: 1, pcpu: 0, cmd: 'sshd-session: joosung [postauth]' },
      { pid: base + 1, ppid: base, pcpu: 0, cmd: 'sshd-session: joosung@notty' },
      { pid: base + 2, ppid: base + 1, pcpu: 1.8, cmd: '/Users/x/.bun/bin/bun /Users/x/.local/share/elanous/current/node_modules/elanous/bin/elanous.mjs work hq-tool seat-mail-rest --args-b64 e30= --surface tui' });
  }
  return { procs, tuis };
}

test('① working hand TUIs are never a cause (whatever their CPU) · the ssh door is its own cause and names the culprit', () => {
  const m = loadMandate();
  const w = world12_11();
  const samples = groupLoadCauses(m.hq_overload, w.procs, [], w.tuis);
  expect(samples.find(s => s.cause === 'hand-tuis')).toEqual({ cause: 'hand-tuis', value: 0, count: 0 });
  const ssh = samples.find(s => s.cause === 'ssh-fallback')!;
  expect([ssh.value, ssh.count]).toEqual([1.7, 95]);
  const r = ceoTick({ facts: { ...healthy, hq: { loadPerCpu: 2.4, rebooting: false, causes: samples } }, mandate: m, prev: [], nowMs: 0, version: '0.4.12' });
  expect(r.deviations.find(d => d.symptom === 'hq-overload')?.key).toBe('hq-overload:ssh-fallback');
  expect(r.heal?.orders?.map(o => `${o.cause}:${o.owner}`)).toEqual(['ssh-fallback:TC']);
  expect(r.heal?.orders?.[0]?.order).toContain(`원격 손 ssh 문 우회 1.7코어(bun 95개`);
  expect(r.heal?.orders?.[0]?.order).toContain(SSH_CELL);
  expect(r.heal!.orders!.map(o => o.order).join(' ')).not.toContain('멈춘·중복');
});

test('① stall evidence only: stalled screen · turn over and silent ≥ stall_min · the extra session of one seat — and only their CPU', () => {
  const m = loadMandate();
  const c = m.hq_overload.causes['hand-tuis']!;
  const tuis: HqTui[] = [
    { seat: 'HAND-02', pid: 10, kind: 'eln', stalled: false, working: true, idleMin: 0 },
    { seat: 'HAND-04', pid: 11, kind: 'eln', stalled: true, working: false, idleMin: 6 },
    { seat: 'HAND-05', pid: 12, kind: 'codex', stalled: false, working: false, idleMin: (c.stall_min ?? 20) + 5 },
    { seat: 'HAND-06', pid: 13, kind: 'eln', stalled: false, working: true, idleMin: 0 },
    { seat: 'HAND-06', pid: 14, kind: 'eln', stalled: false, working: false, idleMin: 2 },
    { seat: 'OPS-VIEW', pid: 15, kind: 'other', stalled: true, working: false, idleMin: 90 },
  ];
  expect(tuiEvidence(tuis, c.kinds ?? [], c.stall_min ?? 0).map(e => `${e.tui.seat}:${e.tui.pid}:${e.why}`).sort())
    .toEqual(['HAND-04:11:stalled', 'HAND-05:12:silent', 'HAND-06:14:duplicate']);
  const procs: HqProc[] = tuis.map(t => ({ pid: t.pid, ppid: 1, pcpu: 80, cmd: '/usr/local/bin/eln --name x' }));
  const s = groupLoadCauses(m.hq_overload, procs, [], tuis).find(x => x.cause === 'hand-tuis')!;
  expect([s.value, s.count]).toEqual([2.4, 3]); // 3 × 0.8 · the working HAND-02 / HAND-06(13) and the non-hand pane never count
  expect(s.subject).toContain('HAND-04(11 stalled)');
});

test('② an open cell holds the cause: the 12-11 world sends 0 orders and the row says why', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-hand-tui-false-stale-'));
  try {
    const m = loadMandate();
    for (const f of [...(m.inputs.guardian_diagnosis!.files ?? []), ...Object.values(m.inputs.elan_reports!.elans ?? {}).map(x => `loop-agents/${x}`)]) {
      mkdirSync(join(root, f, '..'), { recursive: true }); writeFileSync(join(root, f), '{}');
    }
    const w = world12_11();
    const sent: string[] = [];
    const asked: string[][] = [];
    const row = await runCeoTick({ root, nowMs: Date.now(), version: '0.4.12', mandate: m,
      ports: { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }), loadPerCpu: () => 2.4,
        hqCauses: (mm) => groupLoadCauses(mm.hq_overload, w.procs, [], w.tuis),
        openCells: (ids) => { asked.push([...ids]); return ids.filter(id => id === SSH_CELL); } },
      door: (a) => { sent.push(a.join(' ')); return { rc: 0, out: '#1 ok' }; } });
    expect(asked).toEqual([[SSH_CELL]]);
    expect(sent).toEqual([]);
    expect(row.heal?.key).toBe('hq-overload:ssh-fallback');
    expect(row.heal?.orders?.map(o => `${o.cause}:${o.held}`)).toEqual([`ssh-fallback:open-cell:${SSH_CELL}`]);
    expect((row as { rc?: number | null }).rc).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('② same cause ⊕ same owner inside the cooldown is held · after it, sent again · a declined order holds the cause', async () => {
  const m = loadMandate();
  const cd = m.hq_overload.reissue!.cooldown_min;
  const tuis: HqTui[] = [{ seat: 'HAND-04', pid: 11, kind: 'eln', stalled: true, working: false, idleMin: 40 }];
  const causes = groupLoadCauses(m.hq_overload, [{ pid: 11, ppid: 1, pcpu: 250, cmd: 'eln' }], [], tuis);
  const facts: CeoFacts = { ...healthy, hq: { loadPerCpu: 2.2, rebooting: false, causes } };
  const now = Date.parse('2026-12-12T00:00:00Z');
  const first = ceoTick({ facts, mandate: m, prev: [], nowMs: now, version: '0.4.12' });
  expect(first.heal?.orders?.map(o => `${o.cause}:${o.owner}:${o.held ?? 'sent'}`)).toEqual(['hand-tuis:RUN-DOCTOR:sent']);
  const prevRow = (atMs: number): CeoTickRow => ({ ...first, at: new Date(atMs).toISOString(), heal: { ...first.heal!, key: 'other' } });
  const soon = ceoTick({ facts, mandate: m, prev: [prevRow(now - (cd - 10) * 60_000)], nowMs: now, version: '0.4.12' });
  expect(soon.heal?.orders?.map(o => o.held)).toEqual(['cooldown']);
  const later = ceoTick({ facts, mandate: m, prev: [prevRow(now - (cd + 10) * 60_000)], nowMs: now, version: '0.4.12' });
  expect(later.heal?.orders?.map(o => o.held ?? 'sent')).toEqual(['sent']);
  const declined = ceoTick({ facts: { ...facts, hq: { ...facts.hq, declines: [{ cause: 'hand-tuis', atMs: now - 60_000 }] } }, mandate: m, prev: [], nowMs: now, version: '0.4.12' });
  expect(declined.heal?.orders?.map(o => o.held)).toEqual(['declined']);
});

test('② live: the posted order id is recorded and a threaded «정리 안 함 · 근거» reply holds the cause on the next tick', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-hand-tui-decline-'));
  try {
    const m = loadMandate();
    for (const f of [...(m.inputs.guardian_diagnosis!.files ?? []), ...Object.values(m.inputs.elan_reports!.elans ?? {}).map(x => `loop-agents/${x}`)]) {
      mkdirSync(join(root, f, '..'), { recursive: true }); writeFileSync(join(root, f), '{}');
    }
    const tuis: HqTui[] = [{ seat: 'HAND-04', pid: 11, kind: 'eln', stalled: true, working: false, idleMin: 40 }];
    const sent: string[] = [];
    const ports = { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }), loadPerCpu: () => 2.2,
      hqCauses: (mm: ReturnType<typeof loadMandate>) => groupLoadCauses(mm.hq_overload, [{ pid: 11, ppid: 1, pcpu: 250, cmd: 'eln' }], [], tuis),
      replies: (id: number) => (id === 362421 ? [{ body: '정리 안 함 — HAND-04 는 살아서 일하는 중(근거: 출력 0.2분 전)', atMs: Date.now() }] : []) };
    const door = (a: readonly string[]) => { sent.push(a.join(' ')); return { rc: 0, out: '#362421 2026-12-11T15:01:22Z OP → RUN-DOCTOR [request]' }; };
    const t0 = Date.now();
    const r1 = await runCeoTick({ root, nowMs: t0, version: '0.4.12', mandate: m, ports, door });
    expect(r1.heal?.orders?.[0]?.msgId).toBe(362421);
    expect(sent.length).toBe(1);
    // the next tick: the decline is read back from the order's thread (checked before the cooldown — it holds past it)
    const r2 = await runCeoTick({ root, nowMs: t0 + 60_000, version: '0.4.12', mandate: m, ports, door });
    expect(r2.heal?.orders?.map(o => `${o.owner}:${o.held ?? 'sent'}`)).toEqual(['RUN-DOCTOR:declined']);
    expect(sent.length).toBe(1);
    expect(r2.heal?.orders?.map(o => o.held)).toEqual(['declined']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('live pane reader: side ls --local panes → hand TUI sessions (remote panes without a pid are not this host)', () => {
  const now = 1_797_001_300_000;
  expect(tuisFromPanes([
    { title: 'HAND-06', kind: 'eln', pid: 7572, stalled: false, status: { state: 'IDLE' }, lastEventAtMs: now - 120_000 },
    { title: 'HAND-04', seat: 'HAND-04', kind: 'eln', pid: 9577, stalled: false, status: { state: 'WORKING' }, lastEventAtMs: now },
    { title: 'HAND-01', kind: 'eln', status: { state: 'WORKING' } },
  ], now)).toEqual([
    { seat: 'HAND-06', pid: 7572, kind: 'eln', stalled: false, working: false, idleMin: 2 },
    { seat: 'HAND-04', pid: 9577, kind: 'eln', stalled: false, working: true, idleMin: 0 },
  ]);
});

test('② a held tick is not a repeat: the ladder does not climb to a new owner past the cooldown (review r1)', () => {
  const m = loadMandate();
  const tuis: HqTui[] = [{ seat: 'HAND-04', pid: 11, kind: 'eln', stalled: true, working: false, idleMin: 40 }];
  const facts: CeoFacts = { ...healthy, hq: { loadPerCpu: 2.2, rebooting: false, causes: groupLoadCauses(m.hq_overload, [{ pid: 11, ppid: 1, pcpu: 250, cmd: 'eln' }], [], tuis) } };
  const t0 = Date.parse('2026-12-12T00:00:00Z');
  const prev: CeoTickRow[] = [];
  const sent: string[] = [];
  for (let n = 0; n < 8; n++) { // every 15 min for 2 h: one order to RUN-DOCTOR, then holds — never CLAUDE-OP
    const r = ceoTick({ facts, mandate: m, prev, nowMs: t0 + n * 15 * 60_000, version: '0.4.12' });
    for (const o of r.heal?.orders ?? []) if (!o.held) sent.push(o.owner);
    prev.push(r);
  }
  expect(sent).toEqual(['RUN-DOCTOR']);
});

test('② review r2: two working sessions of one seat are no duplicate · a failed post neither cools down nor blocks the retry · a late decline of an older order holds', async () => {
  const m = loadMandate();
  expect(tuiEvidence([
    { seat: 'HAND-06', pid: 1, kind: 'eln', stalled: false, working: true, idleMin: 0 },
    { seat: 'HAND-06', pid: 2, kind: 'eln', stalled: false, working: true, idleMin: 1 },
  ], ['eln'], 20)).toEqual([]);
  const root = mkdtempSync(join(tmpdir(), 'op-hand-tui-r2-'));
  try {
    for (const f of [...(m.inputs.guardian_diagnosis!.files ?? []), ...Object.values(m.inputs.elan_reports!.elans ?? {}).map(x => `loop-agents/${x}`)]) {
      mkdirSync(join(root, f, '..'), { recursive: true }); writeFileSync(join(root, f), '{}');
    }
    const tuis: HqTui[] = [{ seat: 'HAND-04', pid: 11, kind: 'eln', stalled: true, working: false, idleMin: 40 }];
    const sent: string[] = [];
    let rc = 1;
    let replies: { body: string; atMs: number }[] = [];
    const ports = { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }), loadPerCpu: () => 2.2,
      hqCauses: (mm: ReturnType<typeof loadMandate>) => groupLoadCauses(mm.hq_overload, [{ pid: 11, ppid: 1, pcpu: 250, cmd: 'eln' }], [], tuis),
      replies: (id: number) => (id === 900 ? replies : []) };
    const door = (a: readonly string[]) => { sent.push(a.join(' ')); return { rc, out: rc === 0 ? '#900 posted' : 'nexus down' }; };
    const t0 = Date.now();
    const r1 = await runCeoTick({ root, nowMs: t0, version: '0.4.12', mandate: m, ports, door });
    expect(r1.heal?.orders?.[0]?.failed).toBe('rc 1');
    rc = 0;
    const r2 = await runCeoTick({ root, nowMs: t0 + 60_000, version: '0.4.12', mandate: m, ports, door }); // the failed post is retried at once
    expect([sent.length, r2.heal?.orders?.[0]?.owner, r2.heal?.orders?.[0]?.msgId]).toEqual([2, 'RUN-DOCTOR', 900]);
    replies = [{ body: '재발행 안 함 — 근거: 손이 살아서 일하는 중', atMs: t0 + 2 * 60_000 }];
    const r3 = await runCeoTick({ root, nowMs: t0 + 3 * 60_000, version: '0.4.12', mandate: m, ports, door });
    expect([sent.length, r3.heal?.orders?.[0]?.held]).toEqual([2, 'declined']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('review r3: a stalled screen in a running turn is not this cause · a partly failed tick retries the failed cause with the same owner', () => {
  const m = loadMandate();
  expect(tuiEvidence([{ seat: 'HAND-04', pid: 1, kind: 'eln', stalled: true, working: true, idleMin: 9 }], ['eln'], 20)).toEqual([]);
  const tuis: HqTui[] = [{ seat: 'HAND-04', pid: 11, kind: 'eln', stalled: true, working: false, idleMin: 40 }];
  const facts: CeoFacts = { ...healthy, hq: { loadPerCpu: 2.2, rebooting: false, causes: groupLoadCauses(m.hq_overload, [{ pid: 11, ppid: 1, pcpu: 250, cmd: 'eln' }, { pid: 12, ppid: 1, pcpu: 300, cmd: 'bun test x' }], [], tuis) } };
  const t0 = Date.parse('2026-12-12T00:00:00Z');
  const first = ceoTick({ facts, mandate: m, prev: [], nowMs: t0, version: '0.4.12' });
  expect(first.heal?.orders?.map(o => `${o.cause}:${o.owner}`)).toEqual(['tests-gates:GATE-DESK', 'hand-tuis:RUN-DOCTOR']);
  first.heal!.orders![0]!.failed = 'rc 1'; // the ladder order failed · the second one went out
  const next = ceoTick({ facts, mandate: m, prev: [first], nowMs: t0 + 15 * 60_000, version: '0.4.12' });
  expect(next.cognize.l4).toBeNull();
  expect(next.heal?.orders?.map(o => `${o.cause}:${o.owner}:${o.held ?? 'sent'}`)).toEqual(['tests-gates:GATE-DESK:sent', 'hand-tuis:RUN-DOCTOR:cooldown']);
});
