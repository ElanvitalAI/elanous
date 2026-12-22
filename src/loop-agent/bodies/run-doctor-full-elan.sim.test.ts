// RUN-DOCTOR-FULL-ELAN sim world (시험 우주 · 합성 이벤트 · 대표 12-03 16:3x «오늘의 실제 사례 끝까지»). The real run-doctor body
// and agent.yaml through supervisorTick (the trigger's path), fake ports only at the edges (panes · mail · release · restart).
// Each scene asserts the ladder rung · the KPI movement (hand-stall-kpi.json rows) · no silence (the contract rows).
// Expected values are independent literals (rule 11): seats · mail ids · minutes · KPI numbers · keys written out.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readHandStallPolicy, type ApprovalRequest, type HandView } from '../../kit/hand-stall/index.js';
import { zombieSince } from '../../kit/stall-elan/zombie.js';
import { readScreenSignatures } from '../../kit/tab-health/index.js';
import { loadIncidentPolicy } from '../../kit/incident/index.js';
import type { ElanOrganDeps } from '../../kit/elan-resident/index.js';
import { loadCard } from '../card.js';
import { fileAgentMemory } from '../memory.js';
import { withPolicies } from '../policy-context.js';
import type { AgentPorts, VoiceLlm } from '../runtime.js';
import { supervisorTick } from '../v3/supervisor.js';
import { restartHold } from '../../kit/stall-elan/restart-hold.js';
import { createBody, type HandStallRow, type RunDoctorDeps } from './run-doctor.js';

const T0 = Date.parse('2026-12-03T07:00:00Z');
const at = (m: number): number => T0 + m * 60_000;
let phaseEnv: string | undefined;
beforeAll(() => { phaseEnv = process.env.ELANOUS_PHASE_OFF; process.env.ELANOUS_PHASE_OFF = '1'; });
afterAll(() => { if (phaseEnv === undefined) delete process.env.ELANOUS_PHASE_OFF; else process.env.ELANOUS_PHASE_OFF = phaseEnv; });

interface KpiRow { over10: number | null; handsStalledMin?: number | null; stallToResolveP50?: number | null; handsIdleWithWork?: number | null; build?: string | null }
interface AccountRowT { kpi: string; verdict: string; why: string; refs: readonly string[] }

function world() {
  const w = {
    views: [] as HandView[], down: [] as Array<{ seat: string; host: string; heldCells?: readonly string[] }>,
    typed: [] as Array<{ address: string; text: string }>, receipts: [] as number[], cards: [] as Array<{ key: string; to: string; body: string }>,
    ledger: [] as HandStallRow[], restarts: [] as string[], releases: [] as string[], accounts: [] as AccountRowT[], kpis: [] as KpiRow[], recheckOk: true, releaseOk: true, quarantined: [] as string[],
  };
  const deps: RunDoctorDeps = {
    redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => ['msb1'], inflight: () => false,
    diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: 'none' }), recordRetry: () => {},
    continueHand: async (address, text) => { w.typed.push({ address, text }); return { ok: true, line: 'sent' }; },
    handStall: {
      policy: () => readHandStallPolicy(),
      views: async () => w.views,
      recheck: async () => ({ ok: w.recheckOk, why: '대기 중' }),
      approve: async (req) => { w.receipts.push(req.mailId); return { ok: true, line: `#${req.mailId} accepted` }; },
      post: (key, to, body) => { if (w.cards.some(c => c.key === key)) return null; w.cards.push({ key, to, body }); return 700 + w.cards.length; },
      record: row => { w.ledger.push(row); },
      recordKpi: row => { w.kpis.push(row as KpiRow); return { ok: true, line: 'kpi' }; },
    },
    elan: {
      unobserved: async () => w.down,
      signatures: () => readScreenSignatures(),
      restart: async (seat) => { w.restarts.push(seat); return { ok: true, line: 'migrate · seat-control migrate 수락(같은 세션)' }; },
      release: (seat, cell) => { if (!w.releaseOk) return { ok: false, line: 'Lease release failed' }; w.releases.push(`${seat}:${cell}`); return { ok: true, line: `${seat} ${cell} 반납 done` }; },
      quarantine: seat => { w.quarantined.push(seat); return true; },
      build: () => '5e1f0c2a9b7d4e6f',
      account: row => { w.accounts.push(row); },
    },
  };
  return { w, deps };
}

function harness(organs?: Partial<ElanOrganDeps>) {
  const { w, deps } = world();
  const root = mkdtempSync(join(tmpdir(), 'rd-elan-'));
  const card = loadCard('run-doctor');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, speak: () => {}, llm: null,
    ...(organs ? { elanOrgans: (existence: string): ElanOrganDeps => ({ agentId: 'run-doctor', existence, brain: () => null, ...organs }),
      incidents: { stateRoot: root, policy: loadIncidentPolicy().policy! } } : {}) };
  const body = createBody({ stateRoot: root, card }, deps);
  const tick = async (m: number) => (await supervisorTick(card, body, ports, new Date(at(m)))).report;
  const direct = async (m: number, action: string, target: string) =>
    withPolicies(card.policies, async () => body.actions[action]!.run(target, { now: new Date(at(m)), card, state: memory.readState(), recall: null, level: 'live', obs: {}, by: 'test' } as unknown as Parameters<(typeof body.actions)[string]['run']>[1]));
  return { w, card, memory, tick, deps, direct };
}

/** No silence: every breached KPI of the tick has a contract row (action or missing organ) — kpis = the breached names. */
const silent = (accounts: readonly AccountRowT[], breached: readonly string[]): string[] => breached.filter(k => !accounts.some(a => a.kpi === k));
const lastKpi = (w: ReturnType<typeof world>['w']): KpiRow => w.kpis[w.kpis.length - 1]!;

const results: Array<[string, string, boolean]> = [];
const scene = (id: string, name: string, fn: () => Promise<void>) => test(`${id} ${name}`, async () => {
  try { await fn(); results.push([id, name, true]); } catch (e) { results.push([id, name, false]); throw e; }
});
afterAll(() => { console.log(['| 장면 | 사례 | 결과 |', '|---|---|---|', ...results.map(([i, n, ok]) => `| ${i} | ${n} | ${ok ? 'PASS' : 'FAIL'} |`)].join('\n')); });

describe('RUN-DOCTOR-FULL-ELAN — 12-03 real cases end to end', () => {
  scene('S1', 'remote hand (aws1) on a TUI approval prompt · safe command → auto-approve', async () => {
    const h = harness();
    const req: ApprovalRequest = { mailId: 9361, seat: 'HAND-36', command: 'T=/tmp/h36-build && rm -rf "$T"', reason: 'destructive: recursive rm outside temp dirs ($T)', atMs: at(-3) };
    h.w.views = [{ seat: 'HAND-36', address: 'aws1:w2:p3', host: 'aws1', status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: at(-3) }, approval: req }];
    const r1 = await h.tick(0);
    expect(r1.acted).toEqual(['safe-approve:stall:HAND-36']);
    expect(h.w.receipts).toEqual([9361]);
    expect(h.w.typed).toEqual([]);   // the door is the receipt — no keys
    expect(lastKpi(h.w).handsStalledMin).toBe(3);
    // the prompt closes: the hand works again → resolved in 4 min · nothing stalled
    h.w.views = [{ seat: 'HAND-36', address: 'aws1:w2:p3', host: 'aws1', status: { state: 'WORKING', since: at(1) }, activity: 'working', lastOutputAtMs: at(1) }];
    await h.tick(1);
    expect([lastKpi(h.w).handsStalledMin, lastKpi(h.w).stallToResolveP50, lastKpi(h.w).over10]).toEqual([0, 4, 0]);
    expect(h.w.accounts).toEqual([]);   // no KPI breached → nothing to account
  });

  scene('S2', 'approval prompt · destructive command → deadline card to OP · escalate past the deadline', async () => {
    const h = harness();
    const req: ApprovalRequest = { mailId: 9362, seat: 'HAND-02', command: 'rm -rf /srv/data', reason: 'destructive: rm of a protected root /srv/data', atMs: at(-7) };
    h.w.views = [{ seat: 'HAND-02', address: 'mbp:w1:p2', host: 'mbp', status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: at(-7) }, approval: req }];
    const r1 = await h.tick(0);
    expect(r1.acted).toEqual(['deadline-card:stall:HAND-02']);
    expect(h.w.receipts).toEqual([]);
    expect(h.w.cards.map(c => c.to)).toEqual(['OP']);
    expect(h.w.cards[0]!.body).toContain('eln msg receipt 9362 accepted|rejected --to OP');
    expect(h.w.cards[0]!.body).toContain('기한 2026-12-03T07:30:00.000Z');
    // 5 min later: 12 min on the prompt · the card's deadline not reached → a breach with no rung left = a «missing organ» row, never silence
    const before = h.w.accounts.length;
    await h.tick(5);
    expect(lastKpi(h.w).over10).toBe(1);
    const rows = h.w.accounts.slice(before);
    expect(silent(rows, ['stalled_hands_over_10m'])).toEqual([]);
    expect(rows.find(r => r.kpi === 'stalled_hands_over_10m')).toMatchObject({ verdict: 'missing-organ' });
    expect(rows.find(r => r.kpi === 'stalled_hands_over_10m')!.why).toContain('규칙 사다리 소진(HAND-02)');
    const r3 = await h.tick(31);
    expect(r3.acted).toEqual(['escalate-stall:stall:HAND-02']);
    expect(h.w.cards.map(c => c.to)).toEqual(['OP', 'OP']);
    expect(h.w.typed).toEqual([]);
  });

  scene('S3', 'mail answer arrived but the prompt stays → no keys into the prompt · card to OP (the receipt door decides)', async () => {
    const h = harness();
    const req: ApprovalRequest = { mailId: 9363, seat: 'HAND-18', command: 'git push -f origin main', reason: 'destructive: force push', atMs: at(-6) };
    h.w.views = [
      { seat: 'HAND-18', address: 'gcp3:w4:p1', host: 'gcp3', status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: at(-6) }, approval: req,
        hand: { id: 8801, owner: 'TC', sinceMs: at(-6) }, ledger: { reply: { handId: 8801, answerId: 8802, by: 'TC', closedBy: 'replied', text: '진행하세요', atMs: at(-1) } } },
      // a hand NOT on a prompt with the same kind of answer → the ledger fact frees it with one line (contrast)
      { seat: 'HAND-19', address: 'gcp3:w4:p2', host: 'gcp3', activity: 'idle', hand: { id: 8803, owner: 'TC', sinceMs: at(-6) },
        ledger: { reply: { handId: 8803, answerId: 8804, by: 'TC', closedBy: 'replied', text: '진행하세요', atMs: at(-1) } } },
    ];
    const r1 = await h.tick(0);
    expect([...r1.acted].sort()).toEqual(['deadline-card:stall:HAND-18', 'retarget-hand:stall:HAND-19']);
    expect(h.w.typed.map(t => t.address)).toEqual(['gcp3:w4:p2']);
    expect(h.w.cards.map(c => `${c.to}:${c.key.split(':')[1]}`)).toEqual(['OP:HAND-18']);
    // HAND-19 took the line and works · HAND-18 is still on the prompt 6 min later: counted (the answer did not unblock it)
    h.w.views = [h.w.views[0]!, { seat: 'HAND-19', address: 'gcp3:w4:p2', host: 'gcp3', status: { state: 'WORKING', since: at(1) }, activity: 'working', lastOutputAtMs: at(5) }];
    await h.tick(6);
    expect(lastKpi(h.w).over10).toBe(1);
    expect(h.w.typed.filter(t => t.address === 'gcp3:w4:p1')).toEqual([]);
  });

  scene('S4', 'errored hand (STALLED 40 min) holding WIP-1 → release the lease · DSP card to retarget', async () => {
    const h = harness();
    h.w.views = [{ seat: 'HAND-21', address: 'aws2:w1:p4', host: 'aws2', status: { state: 'STALLED', since: at(-40) }, activity: 'working', lastOutputAtMs: at(-40), ledger: { heldCells: ['WIP-1'] } }];
    const r1 = await h.tick(0);
    expect(r1.acted).toEqual(['release-lease:stall:HAND-21']);
    expect(h.w.releases).toEqual(['HAND-21:WIP-1']);
    expect(h.w.cards.map(c => c.to)).toEqual(['DSP']);
    expect(h.w.cards[0]!.body).toContain('칸 WIP-1 을 반납했다');
    expect([lastKpi(h.w).over10, lastKpi(h.w).handsStalledMin]).toEqual([1, 40]);
    const acct = h.w.accounts.filter(a => a.kpi === 'stalled_hands_over_10m');
    expect(acct.map(a => [a.verdict, a.refs.join(',')])).toEqual([['action', 'release-lease:stall:HAND-21']]);
    // the lease is gone · the hand restarts work: resolved · KPI back to green
    h.w.views = [{ seat: 'HAND-21', address: 'aws2:w1:p4', host: 'aws2', status: { state: 'WORKING', since: at(3) }, activity: 'working', lastOutputAtMs: at(3) }];
    await h.tick(3);
    expect([lastKpi(h.w).over10, lastKpi(h.w).handsStalledMin, lastKpi(h.w).stallToResolveP50]).toEqual([0, 0, 43]);
  });

  scene('S5-HOLD', 'a direct call of restart-hand is held too: release hours · running turn · person unknown · person recent', async () => {
    const limits = { quietStartMin: 200, quietEndMin: 420, personQuietMin: 30 };
    const cases: Array<[string, string, number, number | null | undefined, string[]]> = [
      ['release-hours', 'idle', 13 * 60, null, []],            // 05:00 KST
      ['turn-running', 'working', 0, null, []],
      ['person-unknown', 'idle', 0, undefined, []],
      ['person-recent', 'idle', 0, at(-10), []],
      ['', 'idle', 0, at(-60), ['HAND-12']],
    ];
    for (const [why, activity, m, personAtMs, restarted] of cases) {
      const h = harness();
      h.deps.elan!.restartHold = facts => restartHold({ ...facts, ...(personAtMs === undefined ? {} : { personAtMs }) }, limits);
      h.w.views = [{ seat: 'HAND-12', address: 'minih:w3:p1', host: 'minih', status: { state: activity === 'working' ? 'WORKING' : 'IDLE', since: at(m - 5) },
        activity: activity as 'idle' | 'working', lastOutputAtMs: at(m - 1), screen: 'tests 412 pass\n⟳ 재기동 필요 (새 판 5e1f)\n' }];
      await h.tick(m);
      if (why) {
        const r = await h.direct(m, 'restart-hand', 'stall:HAND-12');
        expect([why, r.ok, r.line]).toEqual([why, false, `HAND-12 재기동 보류 — ${why}`]);
      }
      expect([why, h.w.restarts]).toEqual([why, restarted]);
    }
  });

  scene('S5', 'stale-build hand («⟳ 재기동 필요») → same-session restart (context kept)', async () => {
    const h = harness();
    const screen = 'tests 412 pass\n⟳ 재기동 필요 (새 판 5e1f)\n';
    h.w.views = [{ seat: 'HAND-12', address: 'minih:w3:p1', host: 'minih', status: { state: 'WORKING', since: at(-5) }, activity: 'working', lastOutputAtMs: at(-1), screen }];
    const r1 = await h.tick(0);
    expect(r1.acted).toEqual(['restart-hand:stall:HAND-12']);
    expect(h.w.restarts).toEqual(['HAND-12']);
    expect(h.w.ledger.map(l => `${l.action}:${l.seat}:${l.ok}`)).toEqual(['restart-hand:HAND-12:true']);
    h.w.views = [{ seat: 'HAND-12', address: 'minih:w3:p1', host: 'minih', status: { state: 'WORKING', since: at(2) }, activity: 'working', lastOutputAtMs: at(2), screen: 'tests 412 pass\n' }];
    await h.tick(2);
    expect([lastKpi(h.w).handsStalledMin, lastKpi(h.w).stallToResolveP50]).toEqual([0, 2]);
    expect(h.w.restarts).toEqual(['HAND-12']);   // once
  });

  scene('S6', 'agy hand repeats «Could not process the request» → resume line · then brain-switch proposal to GUARDIAN', async () => {
    const h = harness();
    const screen = '✗ Could not process the request\n';
    h.w.views = [{ seat: 'HAND-AGY-6', address: 'minih:w5:p2', host: 'minih', status: { state: 'WORKING', since: at(-2) }, activity: 'working', lastOutputAtMs: at(-2), screen }];
    const r1 = await h.tick(0);
    expect(r1.acted).toEqual(['provider-repair:stall:HAND-AGY-6']);
    expect(h.w.typed).toEqual([{ address: 'minih:w5:p2', text: readScreenSignatures().resumeText }]);
    const r2 = await h.tick(3);
    expect(r2.acted).toEqual(['provider-repair:stall:HAND-AGY-6']);
    expect(h.w.cards.map(c => `${c.to}:${c.key}`)).toEqual([`GUARDIAN:elan-provider-switch:HAND-AGY-6:${T0}`]);
    expect(h.w.cards[0]!.body).toContain('공급자 오류 2회 연속(llm-error-stopped)');
    expect(h.w.typed.length).toBe(1);   // the resume line once · the second look proposes, never types again
    // still broken 12 min after the first look: counted (demand 1) and accounted
    const before = h.w.accounts.length;
    await h.tick(12);
    expect([lastKpi(h.w).over10, lastKpi(h.w).handsStalledMin]).toEqual([1, 12]);
    expect(silent(h.w.accounts.slice(before), ['stalled_hands_over_10m'])).toEqual([]);
  });

  scene('S7', 'host goes down mid-stall (gcp3 lists no pane) → host-down row · card to GUARDIAN · lease released to DSP after 30 min', async () => {
    const h = harness();
    h.w.views = [{ seat: 'HAND-31', address: 'gcp3:w2:p2', host: 'gcp3', activity: 'idle', block: { cell: 'WIP-7', on: 'TC', kind: 'decision', sinceMs: at(-4) }, ledger: { heldCells: ['WIP-7'] } }];
    await h.tick(0);
    // the host vanishes: no pane listed for gcp3 · the registry still binds HAND-31 there
    h.w.views = []; h.w.down = [{ seat: 'HAND-31', host: 'gcp3' }];
    const r2 = await h.tick(1);
    expect(r2.acted).toEqual(['deadline-card:stall:HAND-31']);
    expect(h.w.cards.map(c => c.to)).toEqual(['GUARDIAN']);
    expect(h.w.typed).toEqual([]);   // nothing is typed into an unreachable pane
    const r3 = await h.tick(31);
    expect(r3.acted).toEqual(['release-lease:stall:HAND-31']);
    expect(h.w.releases).toEqual(['HAND-31:WIP-7']);
    expect(h.w.cards.map(c => c.to)).toEqual(['GUARDIAN', 'DSP']);
    expect([lastKpi(h.w).over10, lastKpi(h.w).handsStalledMin]).toEqual([1, 30]);
  });

  scene('S8', 'rules ran out but hands still stalled → self-check breach · the brain picks inside the fenced table', async () => {
    const calls: string[] = [];
    const brain: VoiceLlm = { async complete(_s, user) { calls.push(user); return { text: '{"picks":[{"action":"escalate-stall","target":"stall:HAND-02","why":"사람"},{"action":"safe-approve","target":"stall:HAND-02","why":"밖"}]}', model: 'brain-high' }; } };
    const h = harness({ brain: () => brain });
    const req: ApprovalRequest = { mailId: 9368, seat: 'HAND-02', command: 'rm -rf /srv/data', reason: 'destructive: rm of a protected root /srv/data', atMs: at(-7) };
    h.w.views = [{ seat: 'HAND-02', address: 'mbp:w1:p2', host: 'mbp', status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: at(-7) }, approval: req }];
    await h.tick(0);    // card to OP
    await h.tick(5);    // 12 min · no rung left · the self-check clock starts
    const r = await h.tick(21);   // 28 min · 16 min of «rules met, demand 1» > self_check 15 → breach · one brain turn
    expect(calls.length).toBe(1);
    expect(r.acted).toEqual(['escalate-stall:stall:HAND-02']);   // safe-approve was not in the table (destructive) → dropped
    expect(h.w.receipts).toEqual([]);
    // the judge saw the contradiction, and the closed table (the destructive prompt offers no safe-approve)
    expect(calls[0]).toContain('kpi-met-but-demand: KPI stalled_hands_over_10m 0 충족인데 수요 1');
    expect(calls[0]).toContain('escalate-stall stall:HAND-02');
    expect(calls[0]).not.toContain('safe-approve stall:HAND-02');
  });

  scene('S-tabs', 'a surplus hand tab breaches the doctor contract', async () => {
    const h = harness();
    h.w.views = [{ seat: 'HAND-01', address: 'w/t/p', duplicateTabs: 1 }];
    await h.tick(0);
    expect(h.w.accounts.some(a => a.kpi === 'duplicate_hand_tabs' && a.verdict === 'missing-organ')).toBe(true);
  });

  scene('S9', 'hand views unreadable → no «?» KPI silently: one unknown-source row per hand KPI', async () => {
    const h = harness();
    h.w.views = null as unknown as HandView[];
    await h.tick(0);
    expect(h.w.accounts.map(a => `${a.kpi}:${a.verdict}`).sort()).toEqual([
      'duplicate_hand_tabs:unknown-source',
      'hands_idle_with_work:unknown-source', 'hands_stalled_min:unknown-source', 're_success_ratio:unknown-source', 'stall_to_resolve_p50:unknown-source', 'stalled_hands_over_10m:unknown-source',
    ]);
  });

  scene('S11', 'accountability counts the executed deadline card, not a failed planned repair', async () => {
    const h = harness();
    h.w.recheckOk = false;
    const safe: ApprovalRequest = { mailId: 9501, seat: 'HAND-01', command: 'T=/tmp/h36-build && rm -rf "$T"', reason: 'destructive: recursive rm outside temp dirs ($T)', atMs: at(-15) };
    const unsafe: ApprovalRequest = { mailId: 9502, seat: 'HAND-02', command: 'rm -rf /srv/data', reason: 'destructive: rm of a protected root /srv/data', atMs: at(-12) };
    h.w.views = [
      { seat: 'HAND-01', address: 'aws1:w1:p1', host: 'aws1', status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: at(-15) }, approval: safe },
      { seat: 'HAND-02', address: 'mbp:w1:p2', host: 'mbp', status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: at(-12) }, approval: unsafe },
    ];
    const report = await h.tick(0);
    expect(report.failed).toEqual(['safe-approve:stall:HAND-01']);
    expect(report.acted).toEqual(['deadline-card:stall:HAND-02']);
    expect(h.w.accounts.find(r => r.kpi === 'stalled_hands_over_10m')).toMatchObject({ verdict: 'action', refs: ['deadline-card:stall:HAND-02'] });
  });

  scene('S12', 'a failed repair alone does not become an action record', async () => {
    const h = harness();
    h.w.recheckOk = false;
    const req: ApprovalRequest = { mailId: 9503, seat: 'HAND-03', command: 'T=/tmp/h36-build && rm -rf "$T"', reason: 'destructive: recursive rm outside temp dirs ($T)', atMs: at(-15) };
    h.w.views = [{ seat: 'HAND-03', address: 'aws1:w1:p3', host: 'aws1', status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: at(-15) }, approval: req }];
    const report = await h.tick(0);
    expect(report.acted).toEqual([]);
    expect(report.failed).toEqual(['safe-approve:stall:HAND-03']);
    expect(h.w.accounts.find(r => r.kpi === 'stalled_hands_over_10m')).toMatchObject({ verdict: 'missing-organ', refs: [], why: 'no successful action serves stalled_hands_over_10m this tick' });
  });

  scene('S10', 'activation proof — every tick carries the build sha (fact line ⊕ KPI file row)', async () => {
    const h = harness();
    await h.tick(0);
    expect(lastKpi(h.w).build).toBe('5e1f0c2a9b7d4e6f');
    const { deps } = world();
    const body = createBody({ stateRoot: mkdtempSync(join(tmpdir(), 'rd-elan-act-')), card: h.card }, deps);
    const m = fileAgentMemory(mkdtempSync(join(tmpdir(), 'rd-elan-act2-')), h.card.id, h.card.supervisor);
    const obs = await withPolicies(h.card.policies, async () => body.observe({ now: new Date(T0), card: h.card, state: m.readState(), recall: null, level: 'live' }));
    expect(obs.facts).toContain('엘란 활성 — run-doctor 상주 엘란 build 5e1f0c2a9b7d');
    expect(obs.facts).toContain('엘란 계약 — KPI 위반 0');
  });
});

describe('STALL-ZOMBIE-WORKING-HAND', () => {
  function remote(now: number, lastProgress = 0): HandView {
    const policy = readHandStallPolicy().zombie;
    const zombie = zombieSince({ now: at(now), workingSince: T0, unackedSince: T0, lastProgress: at(lastProgress),
      claimed: true, unackedMin: policy.unackedMin, withoutCellMin: 15 });
    return { seat: 'HAND-36', address: 'minih:w1:p4', host: 'minih', status: { state: 'WORKING', since: T0 },
      lastOutputAtMs: at(lastProgress), ...(zombie === undefined ? {} : { zombieSince: zombie }),
      ledger: { heldCells: ['P0-RECOVERY', 'P1-REPORT'] } };
  }

  scene('Z1', 'remote zombie walks the ladder, returns P0 first within 15 minutes and is quarantined', async () => {
    const h = harness();
    for (const now of [5, 10, 15, 20]) {
      h.w.views = [remote(now), { ...remote(now, now - 1), seat: 'HAND-37', address: 'minih:w1:p5' }];
      await h.tick(now);
    }
    expect(h.w.ledger.map(r => [r.seat, r.kind, r.action, r.ok])).toEqual([
      ['HAND-36', 'zombie-working', 'probe-zombie', true],
      ['HAND-36', 'zombie-working', 'restart-hand', true],
      ['HAND-36', 'zombie-working', 'release-lease', true],
      ['HAND-36', 'zombie-working', 'quarantine-zombie', true],
    ]);
    expect(h.w.ledger[2]?.at).toBe(new Date(at(15)).toISOString());
    expect(h.w.releases).toEqual(['HAND-36:P0-RECOVERY', 'HAND-36:P1-REPORT']);
    expect(h.w.cards.map(c => c.to)).toEqual(['DSP']);
    expect(h.w.quarantined).toEqual(['HAND-36']);
    expect(lastKpi(h.w).stallToResolveP50).toBe(15);
  });

  scene('Z2', 'remote host disappears after a probe and the lease goes straight to DSP', async () => {
    const h = harness();
    h.w.views = [remote(5)];
    await h.tick(5);
    h.w.views = [];
    h.w.down = [{ seat: 'HAND-36', host: 'minih', heldCells: ['P0-RECOVERY'] }];
    await h.tick(10);
    expect(h.w.restarts).toEqual([]);
    expect(h.w.releases).toEqual(['HAND-36:P0-RECOVERY']);
    expect(h.w.cards.map(c => c.to)).toEqual(['DSP']);
  });

  scene('Z4', 'a failed zombie lease release keeps the stall open', async () => {
    const h = harness();
    h.w.releaseOk = false;
    for (const now of [5, 10, 15]) {
      h.w.views = [remote(now)];
      await h.tick(now);
    }
    expect(h.w.ledger.at(-1)).toMatchObject({ action: 'release-lease', ok: false });

    h.w.views = [remote(20)];
    await h.tick(20);
    const resolve = JSON.parse(h.memory.readState().marks!['elan:resolve']!);
    expect(resolve).toEqual({ open: { [`HAND-36:zombie-working:${T0}`]: T0 }, resolved: [] });
  });

  scene('Z3', 'a pool report with zero stall KPIs opens a self-check incident', async () => {
    const h = harness({});
    h.w.views = [{ ...remote(5, 4), poolZombie: true }];
    await h.tick(5);
    expect(lastKpi(h.w).handsStalledMin).toBe(0);
    expect(h.memory.cases().find(c => c.subject === 'elan-contradiction:run-doctor:working-without-cell')?.why)
      .toContain('working-without-cell: GUARDIAN reports');
  });
});
