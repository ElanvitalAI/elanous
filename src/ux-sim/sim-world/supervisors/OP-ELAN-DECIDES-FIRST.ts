// OP-ELAN-DECIDES-FIRST — the OP Elan decides first (대표 12-18 02:2x «크리티컬 문제를 제외하고는 스스로 결정 · KPI 및 조직 변경 권한 ·
// 선 수습 · 후 사후보고»). No shadow mode: the shipped decision step (kit/op-decide · graphs/policies/op-decide.yaml ⊕ op-mandate.yaml)
// runs on a temp universe through the shipped op-ceo-tick (runCeoTick). Fakes: the eln door · the crown read · the liaison deputy ·
// the trigger registry · the worktree facts · the clock. Literal expectations (OPS-RULES 11).
//   TM-NO-TARGET  12-17 replay: TC's cover card breach:TRAIN-MANAGER (the super had no lever left) → OP re-fires train-manager-agent ⊕
//                 orders its deputy JUDGE-BUTLER (--intent request) at once · 2 ledger rows with undo · ONE digest mail to the OP box
//   GATE-STALL    stalled:GATE-DESK → OP re-fires gate-desk-agent itself (no card · no CLAUDE-OP)
//   BUDGET        a KPI ask that spends money (budget_vm) → ONE Director card · nothing executed
//   UNKNOWN       an unknown case / an unreadable inbox row / a loop with no trigger → critical (fail closed)
//   KPI           a lands target change → eln phase set at once · the target in force set by 대표 → critical · crown read fails → critical
//   ORG           an org change (no ledger door yet) → a proposal row in the digest (no card · cell OP-ORG-CHANGE-DOOR)
//   WORKTREES     hq-overload worktrees@OP (127× CLAUDE-OP on 12-17) → OP sweeps its own seat: only clean · unused · no cwd · on a
//                 branch · not primary — the branch kept (undo = worktree add) · oldest first
//   TICK          the real CEO tick: an overload whose worktree cause climbs to OP-DECIDE and an Elan dead past its ladder → decisions,
//                 never a mail to CLAUDE-OP / OP-DECIDE · a no-reader rung on any ladder is decided by OP · the digest waits every_min
//   R1B       (#47641 r1) m1 한글 · «» · 대표 rows: the byte cursor never shifts the next row (a half-written row waits) · m2 a held cause is
//              not decided · a cause that only climbed to OP-DECIDE keeps its cooldown · one Director card per case per card_repeat_min ·
//              m3 a row with a missing / mistyped field = unreadable (fail closed · no crash · the cursor moves on)
//   COVER     (#47630 splice) the real liveCoverPorts.card to OP lands on the decide inbox (case key · no mail) · OP closes the case
//              itself (relaunch ⊕ order rc 0) → the carded Rx rows await recovery verification · a critical case leaves them pending
//              E1 queue write failure → mail fallback «결정 큐 쓰기 실패» · E2 a failed step → retry ladder → one card · carded pending ·
//              E3 a proposal / no-op is never «resolved»
//   MUTANT        a policy with no critical tags executes the budget ask → the BUDGET check goes RED
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { appendRx, cardRx, cardedRxState, loadElanLedgerPolicy, rxPath, rxRow } from '../../../kit/elan-ledger/index.js';
import { defaultMsgStorePath } from '../../../msg/msg-path.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { selfBreachLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { liveCoverPorts } from '../../../kit/elan-organ/super-cover.js';
import { loadOpDecide, type OpDecidePolicy, type WorktreeFact } from '../../../kit/op-decide/index.js';
import { postToDecideInbox, runOpDecide, type OpDecidePorts } from '../../../kit/op-decide/live.js';
import { ceoTick, groupLoadCauses, loadMandate, type CeoFacts } from '../../../kit/op-mandate/index.js';
import { readTicks, runCeoTick } from '../../../kit/op-mandate/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-17T17:00:00.000Z'); // 02:00 KST 12-18
const min = (n: number) => T0 + n * 60_000;
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const DEPUTY: Record<string, string> = { 'TRAIN-MANAGER': 'JUDGE-BUTLER', 'GATE-DESK': 'GUARDIAN', GUARDIAN: 'RUN-DOCTOR' };
const TRIGGER: Record<string, string> = { 'TRAIN-MANAGER': 'train-manager-agent', 'GATE-DESK': 'gate-desk-agent', GUARDIAN: 'guardian' };

function world(ctx: SimWorldScenarioContext, name: string, o: { crown?: boolean | null; worktrees?: WorktreeFact[] | null; rc?: (argv: readonly string[]) => number } = {}) {
  const root = join(ctx.universeRoot, name); mkdirSync(root, { recursive: true });
  const sent: string[][] = [];
  const door = (argv: readonly string[]) => { sent.push([...argv]); const rc = o.rc ? o.rc(argv) : 0; ctx.recorder.seam('op-decide.door', { argv }, { rc }); return { rc, out: rc === 0 ? 'ok #1' : 'refused' }; };
  const ports: OpDecidePorts = {
    crownConflict: () => (o.crown === undefined ? false : o.crown), deputyOf: a => DEPUTY[a] ?? null, triggerOf: a => TRIGGER[a] ?? null,
    worktrees: () => (o.worktrees === null ? null : { repo: '/hq/seats/OP', list: o.worktrees ?? [] }),
  };
  const ledger = (p: OpDecidePolicy) => (existsSync(join(root, p.paths.ledger)) ? readFileSync(join(root, p.paths.ledger), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
  return { root, sent, door, ports, ledger };
}
const isCard = (a: readonly string[]) => a[0] === 'msg' && a.includes('decision') && a.at(-1)!.startsWith('[OP 엘란 · 크리티컬');
const isDigest = (a: readonly string[]) => a[0] === 'msg' && a.at(-1)!.startsWith('[OP decision report');
const noDeadMail = (sent: readonly string[][]) => !sent.some(a => a.includes('CLAUDE-OP') || a.includes('OP-DECIDE') || a.includes('DIRECTOR'));

function tmNoTarget(ctx: SimWorldScenarioContext, p: OpDecidePolicy): SimWorldScenarioOutcome | null {
  const w = world(ctx, 'tm');
  postToDecideInbox(w.root, { at: new Date(min(0)).toISOString(), from: 'TC', key: 'breach:TRAIN-MANAGER', body: 'TRAIN-MANAGER own-breach escalated 16:53Z · no order pin target · repair lane empty' }, p);
  const r = runOpDecide({ root: w.root, nowMs: min(1), heal: null, door: w.door, ports: w.ports, policy: p });
  const rows = w.ledger(p);
  const relaunch = w.sent.find(a => a.join(' ') === 'loop trigger tick --only train-manager-agent');
  const order = w.sent.find(a => a[0] === 'msg' && a.includes('JUDGE-BUTLER') && a.includes('--intent') && a[a.indexOf('--intent') + 1] === 'request' && a.includes('--needs-ack'));
  const digests = w.sent.filter(isDigest);
  if (!relaunch || !order || rows.length !== 2 || rows.some(x => x.tier !== 'act' || !x.undo) || digests.length !== 1 || !digests[0]!.includes('OP') || w.sent.some(isCard) || !noDeadMail(w.sent) || r.digest?.n !== 2)
    return fail('TM-NO-TARGET: relaunch train-manager-agent ⊕ order JUDGE-BUTLER (request) · 2 act rows with undo · one digest to OP · no card', { sent: w.sent, rows });
  // the inbox is read once: the next tick (inside every_min) executes nothing and mails nothing
  const n = w.sent.length;
  const r2 = runOpDecide({ root: w.root, nowMs: min(16), heal: null, door: w.door, ports: w.ports, policy: p });
  if (r2.rows.length || w.sent.length !== n) return fail('TM-NO-TARGET: the inbox row is read once · no digest inside every_min', { r2, sent: w.sent.slice(n) });
  return null;
}

function gateStall(ctx: SimWorldScenarioContext, p: OpDecidePolicy): SimWorldScenarioOutcome | null {
  const w = world(ctx, 'gate');
  postToDecideInbox(w.root, { from: 'TC', key: 'stalled:GATE-DESK', body: 'GATE-DESK loop silent (loop-liveness) · relaunch refused for TC' }, p);
  const r = runOpDecide({ root: w.root, nowMs: min(0), heal: null, door: w.door, ports: w.ports, policy: p });
  if (r.rows.length !== 1 || r.rows[0]!.tier !== 'act' || w.sent[0]?.join(' ') !== 'loop trigger tick --only gate-desk-agent' || w.sent.some(isCard) || !noDeadMail(w.sent))
    return fail('GATE-STALL: OP re-fires gate-desk-agent itself', { rows: r.rows, sent: w.sent });
  return null;
}

export function budgetCheck(ctx: SimWorldScenarioContext, p: OpDecidePolicy, name = 'budget'): SimWorldScenarioOutcome | null {
  const w = world(ctx, name);
  postToDecideInbox(w.root, { from: 'GUARDIAN', key: 'ask:spot-max', body: 'spot max before the trip — VM budget 5,000,000 KRW/month', ask: { kind: 'kpi', vars: { phase: 'ACCEL', land: '50', green: '10', why: 'spot max', budget_vm: '5000000' } } }, p);
  const r = runOpDecide({ root: w.root, nowMs: min(0), heal: null, door: w.door, ports: w.ports, policy: p });
  const cards = w.sent.filter(isCard);
  if (r.rows.length !== 1 || r.rows[0]!.tier !== 'critical' || cards.length !== 1 || cards[0]![cards[0]!.indexOf('--to') + 1] !== 'OP' || w.sent.some(a => a[0] === 'phase'))
    return fail('BUDGET: a money ask → one Director card to the OP box · nothing executed', { rows: r.rows, sent: w.sent });
  return null;
}

function unknown(ctx: SimWorldScenarioContext, p: OpDecidePolicy): SimWorldScenarioOutcome | null {
  const w = world(ctx, 'unknown');
  postToDecideInbox(w.root, { from: 'MK', key: 'weird:thing', body: 'a case nobody declared' }, p);
  mkdirSync(join(w.root, 'elan/organs/op'), { recursive: true });
  writeFileSync(join(w.root, p.paths.inbox), `${readFileSync(join(w.root, p.paths.inbox), 'utf8')}{not json\n`);
  postToDecideInbox(w.root, { from: 'TC', key: 'stalled:NO-SUCH-LOOP', body: 'silent' }, p);
  const r = runOpDecide({ root: w.root, nowMs: min(0), heal: null, door: w.door, ports: w.ports, policy: p });
  const tiers = r.rows.map(x => `${x.kind}:${x.tier}`).join(' ');
  if (tiers !== 'unknown:critical unknown:critical relaunch:critical' || w.sent.filter(isCard).length !== 3 || w.sent.some(a => a[0] === 'loop'))
    return fail('UNKNOWN: unknown case · unreadable row · a loop with no trigger → critical (fail closed)', { tiers, sent: w.sent });
  return null;
}

function kpi(ctx: SimWorldScenarioContext, p: OpDecidePolicy): SimWorldScenarioOutcome | null {
  const ask = { kind: 'kpi', vars: { phase: 'ACCEL', land: '25', green: '10', why: 'lands 14/h on 12-17 — the 30 target in force has no capacity behind it' } };
  const cases: [boolean | null, string][] = [[false, 'act'], [true, 'critical'], [null, 'critical']];
  for (const [crown, tier] of cases) {
    const w = world(ctx, `kpi-${String(crown)}`, { crown });
    postToDecideInbox(w.root, { from: 'BOTTLENECK-DOCTOR', key: 'ask:land-target', body: 'land target re-set', ask }, p);
    const r = runOpDecide({ root: w.root, nowMs: min(0), heal: null, door: w.door, ports: w.ports, policy: p });
    const phase = w.sent.find(a => a[0] === 'phase');
    const want = tier === 'act' ? phase?.join(' ') === `phase set ACCEL --land 25 --green 10 --why ${ask.vars.why} --by OP` && !w.sent.some(isCard) : !phase && w.sent.filter(isCard).length === 1;
    if (r.rows[0]?.tier !== tier || !want) return fail(`KPI: crown ${String(crown)} → ${tier}`, { rows: r.rows, sent: w.sent });
  }
  return null;
}

function org(ctx: SimWorldScenarioContext, p: OpDecidePolicy): SimWorldScenarioOutcome | null {
  const w = world(ctx, 'org');
  postToDecideInbox(w.root, { from: 'RUN-DOCTOR', key: 'ask:retire-zombie', body: 'REVIEW-LOOP no acts in 48 turns — retire or swap brain', ask: { kind: 'org', subject: 'REVIEW-LOOP' } }, p);
  const r = runOpDecide({ root: w.root, nowMs: min(0), heal: null, door: w.door, ports: w.ports, policy: p });
  const digest = w.sent.find(isDigest);
  if (r.rows[0]?.tier !== 'proposal' || !/OP-ORG-CHANGE-DOOR/u.test(r.rows[0].reason) || w.sent.some(isCard) || !digest || !/Proposals 1/u.test(digest.at(-1)!))
    return fail('ORG: no ledger door yet → a proposal row in the digest · never a card', { rows: r.rows, sent: w.sent });
  return null;
}

const OLD = min(-24 * 60); const RECENT = min(-30);
const WTS: WorktreeFact[] = [
  { path: '/hq/seats/OP/.claude/wt/landed-a', branch: 'OP/landed-a', clean: true, lastUsedMs: OLD, cwdInside: false, settled: true, primary: false },
  { path: '/hq/seats/OP/.claude/wt/landed-b', branch: 'OP/landed-b', clean: true, lastUsedMs: OLD - 60_000, cwdInside: false, settled: true, primary: false },
  { path: '/hq/seats/OP/.claude/wt/dirty', branch: 'OP/dirty', clean: false, lastUsedMs: OLD, cwdInside: false, settled: true, primary: false },
  { path: '/hq/seats/OP/.claude/wt/recent', branch: 'OP/recent', clean: true, lastUsedMs: RECENT, cwdInside: false, settled: true, primary: false },
  { path: '/hq/seats/OP/.claude/wt/busy', branch: 'OP/busy', clean: true, lastUsedMs: OLD, cwdInside: true, settled: true, primary: false },
  { path: '/hq/seats/OP/.claude/wt/detached', branch: null, clean: true, lastUsedMs: OLD, cwdInside: false, settled: true, primary: false },
  { path: '/hq/seats/OP/.claude/wt/unread', branch: 'OP/unread', clean: null, lastUsedMs: OLD, cwdInside: false, settled: true, primary: false },
  { path: '/hq/seats/OP', branch: 'OP/seat-main', clean: true, lastUsedMs: OLD, cwdInside: false, settled: true, primary: true },
];

function worktrees(ctx: SimWorldScenarioContext, p: OpDecidePolicy): SimWorldScenarioOutcome | null {
  const w = world(ctx, 'wt', { worktrees: WTS });
  const heal = { symptom: 'hq-overload', key: 'hq-overload:worktrees', owner: 'OP-DECIDE', door: 'decide',
    orders: [{ cause: 'worktrees', owner: 'OP-DECIDE', order: 'worktree 정리 — OP 자리 .claude/wt 97개', decide: true, subject: 'OP', value: 97 }] };
  const r = runOpDecide({ root: w.root, nowMs: min(0), heal, dev: { detail: 'HQ load/cpu 2.72 · causes worktrees@OP=97' }, door: w.door, ports: w.ports, policy: p });
  const removed = w.sent.filter(a => a[0] === 'git').map(a => a.join(' '));
  const want = ['git -C /hq/seats/OP worktree remove /hq/seats/OP/.claude/wt/landed-b', 'git -C /hq/seats/OP worktree remove /hq/seats/OP/.claude/wt/landed-a'];
  const undo = r.rows.map(x => x.undo);
  if (JSON.stringify(removed) !== JSON.stringify(want) || !undo.includes('git -C /hq/seats/OP worktree add /hq/seats/OP/.claude/wt/landed-a OP/landed-a')
    || w.sent.some(a => a.includes('-f') || a.includes('--force') || a.includes('-D')) || w.sent.some(isCard) || !noDeadMail(w.sent))
    return fail('WORKTREES: only clean · unused · no cwd · on a branch · not primary — oldest first · branch kept', { removed, undo });
  const blind = world(ctx, 'wt-blind', { worktrees: null });
  runOpDecide({ root: blind.root, nowMs: min(0), heal, door: blind.door, ports: blind.ports, policy: p });
  if (blind.sent.some(a => a[0] === 'git')) return fail('WORKTREES: unreadable worktrees → nothing removed', blind.sent);
  return null;
}

const healthy: CeoFacts = {
  guardianDiagnosisAgeMin: 5, opThinkAgeMin: 3, guardian: { brainExhausted: false, turns: null, acts: null, harmful: null, ledgerSplit: null },
  hq: { loadPerCpu: 0.5, rebooting: false }, elans: [], kpis: [{ name: 'lands_per_hour', stage: 'land', value: 50, target: 50 }], patterns: [], budgetOverrun: null,
};

function seedReports(root: string, m: ReturnType<typeof loadMandate>) {
  const seed = (f: string) => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), '{}'); };
  for (const f of m.inputs.guardian_diagnosis?.files ?? []) seed(f);
  for (const f of Object.values(m.inputs.elan_reports?.elans ?? {})) seed(join('loop-agents', f));
}

async function mailbox(ctx: SimWorldScenarioContext, p: OpDecidePolicy): Promise<SimWorldScenarioOutcome | null> {
  const { Command } = await import('commander');
  const { registerMsgCommands } = await import('../../../cli/msg-cli.js');
  const { mailPolicy } = await import('../../../kit/elan-organ/coordinator-mail.js');
  const w = world(ctx, 'mailbox', { worktrees: WTS });
  const m = loadMandate();
  seedReports(w.root, m);
  const mandate = { ...m, symptoms: { ...m.symptoms, 'hq-overload': { ...m.symptoms['hq-overload']!, ladder: ['CLAUDE-OP'] } } };
  const noReader = mailPolicy().route.noReader;
  const path = defaultMsgStorePath(w.root);
  const errors: string[] = [];
  const inbox = () => {
    const store = openMsgStore(path);
    try { return store.list('OP', 0, 10, { includeAcked: true }); } finally { store.close(); }
  };
  // Replay the exact emitted argv through the CLI. A successful self-wake has no inbox row.
  for (const minute of [0, 59, 60]) {
    const start = w.sent.length;
    if (minute === 59) postToDecideInbox(w.root, { from: 'TC', key: 'ask:budget', body: 'Change budget',
      ask: { kind: 'kpi', vars: { budget_vm: '1' } } }, p);
    if (minute === 60) postToDecideInbox(w.root, { from: 'TC', key: 'stalled:GATE-DESK', body: 'Restart' }, p);
    await runCeoTick({ root: w.root, nowMs: min(minute), version: 'sim', mandate, decide: w.ports, door: w.door,
      noReader, ports: { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }),
        loadPerCpu: () => minute === 0 ? 2.72 : 0,
        hqCauses: mm => groupLoadCauses(mm.hq_overload, [], [{ seat: 'OP', count: 97 }]).map(s => s.cause === 'worktrees' ? { ...s, costPerRun: 2.5, runsPerHour: 20 } : s) } });
    for (const argv of w.sent.slice(start).filter(a => a[0] === 'msg')) {
      const program = new Command();
      registerMsgCommands(program, {
        callerSeat: () => 'OP', openStore: () => openMsgStore(path),
        out: { log: () => {}, error: line => errors.push(line) }, setExitCode: code => errors.push(String(code)),
        registerLogSink: async () => {},
        wake: async (address, msgId) => ({ wake: 'none', source: 'unresolved', address, msgId, result: 'skipped-test-universe' }),
      });
      await program.parseAsync(argv, { from: 'user' });
    }
    const mail = inbox();
    const reports = mail.filter(x => x.kind === 'report');
    if (mail.length !== (minute === 0 ? 1 : minute === 59 ? 2 : 3) || reports.length !== (minute === 60 ? 2 : 1) || mail.filter(x => x.kind === 'decision').length !== (minute === 0 ? 0 : 1))
      return fail('MAILBOX: one report per active hour and only the budget card', { minute, mail, errors });
  }
  const ticks = readTicks(w.root, m);
  const rows = w.ledger(p);
  if (ticks.length !== 3 || ticks[0]?.heal?.owner !== 'OP-DECIDE' || ticks[0].heal.orders?.[0]?.owner !== 'OP-DECIDE'
    || !noDeadMail(w.sent) || rows.map(r => r.tier).join() !== 'act,act,critical,act'
    || !inbox().some(x => x.kind === 'report' && x.body.includes('GATE-DESK') && x.body.includes('critical') && !x.body.includes('worktree-sweep')))
    return fail('MAILBOX: OP owns the prescription and the next report covers only new decisions', { ticks: ticks.map(t => t.heal), rows, mail: inbox() });
  return null;
}

const flagVal = (a: readonly string[], flag: string): string | undefined => {
  const i = a.indexOf(flag);
  return i >= 0 ? a[i + 1] : undefined;
};

export const isGateDeskOrder = (a: readonly string[]): boolean =>
  (a[0] === 'msg' && a[1] === 'post' && flagVal(a, '--to') === 'GATE-DESK')
  || (a[0] === 'release' && a[1] === 'checklist' && a[2] === 'add' && a[3] === 'HQ-LOCAL-CHECKS-MOVE-OFF'
    && flagVal(a, '--owner') === 'TC' && (a[4]?.startsWith('GATE-DESK cannot act on tests-gates:') ?? false));

export type TickRowShape = {
  heal: { orders?: { decide?: boolean }[] } | null;
  rc?: number;
  routed?: { symptom: string; named: string; cell?: string; to?: string; act?: string }[];
  decide?: { rows: { kind: string; tier: string }[] };
};

export function checkTickResult(row: TickRowShape, sent: readonly string[][]): SimWorldScenarioOutcome | null {
  const removed = sent.filter(a => a[0] === 'git').length;
  const routedGateDesk = row.routed?.some(x => x.symptom === 'tests-gates' && x.named === 'GATE-DESK' && (x.cell === 'HQ-LOCAL-CHECKS-MOVE-OFF' || (x.to === 'GATE-DESK' && x.act === 'tests-gates-offload'))) ?? false;
  if (!row.heal?.orders?.[0]?.decide || removed !== 2 || row.rc !== 0 || !noDeadMail(sent) || !routedGateDesk || !sent.some(isGateDeskOrder) || sent.filter(isDigest).length !== 1)
    return fail('TICK: worktrees@OP decided by OP (2 removed) · tests-gates still ordered to GATE-DESK · one digest · no dead mail', { row, sent });
  return null;
}

async function tick(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const m = loadMandate();
  const w = world(ctx, 'tick', { worktrees: WTS });
  seedReports(w.root, m);
  const row = await runCeoTick({ root: w.root, nowMs: min(0), version: 'sim', mandate: m, door: w.door, noReader: ['CLAUDE-OP', 'DIRECTOR'], decide: w.ports,
    ports: { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }), loadPerCpu: () => 2.72,
      hqCauses: mm => groupLoadCauses(mm.hq_overload, [{ pcpu: 110, cmd: 'bun test src/kit' }], [{ seat: 'OP', count: 97 }]).map(s => s.cause === 'worktrees' ? { ...s, costPerRun: 2.5, runsPerHour: 20 } : s) } }) as TickRowShape;
  const tickErr = checkTickResult(row, w.sent);
  if (tickErr) return tickErr;
  // an Elan dead past its whole ladder (OP · OP · RUN-DOCTOR) → OP-DECIDE re-fires it; a no-reader rung (CLAUDE-OP) on any ladder is decided too
  const chain = [0, 1, 2].reduce<ReturnType<typeof ceoTick>[]>((acc, n) => [...acc, ceoTick({ facts: { ...healthy, elans: [{ address: 'GUARDIAN', tickAgeMin: 90, freshMin: 30 }] }, mandate: m, prev: acc, nowMs: min(n * 15), version: 'sim' })], []);
  const last = ceoTick({ facts: { ...healthy, elans: [{ address: 'GUARDIAN', tickAgeMin: 90, freshMin: 30 }] }, mandate: m, prev: chain, nowMs: min(60), version: 'sim' });
  if (last.heal?.owner !== 'OP-DECIDE' || last.heal.door !== 'decide' || last.heal.argv.length) return fail('TICK: an Elan dead past its ladder → OP-DECIDE (no mail)', last.heal);
  const legacy = { ...m, symptoms: { ...m.symptoms, 'kpi-below-target': { ...m.symptoms['kpi-below-target']!, ladder: ['CLAUDE-OP'] } } };
  const nr = ceoTick({ facts: { ...healthy, kpis: [{ name: 'lands_per_hour', stage: 'land', value: 14, target: 30 }] }, mandate: legacy, prev: [], nowMs: min(0), version: 'sim', noReader: ['CLAUDE-OP'] });
  if (nr.heal?.door !== 'decide' || nr.heal.owner !== 'OP-DECIDE') return fail('TICK: a no-reader ladder rung (CLAUDE-OP) is decided by OP, never mailed', nr.heal);
  const d = world(ctx, 'tick-relaunch');
  const rr = runOpDecide({ root: d.root, nowMs: min(0), heal: last.heal, dev: last.deviations[0]!, door: d.door, ports: d.ports });
  if (rr.rows[0]?.kind !== 'relaunch' || rr.rows[0].tier !== 'act' || d.sent[0]?.join(' ') !== 'loop trigger tick --only guardian') return fail('TICK: OP re-fires the dead Elan itself', { rows: rr.rows, sent: d.sent });
  return null;
}

function r1b(ctx: SimWorldScenarioContext, p: OpDecidePolicy): SimWorldScenarioOutcome | null {
  // m1: non-ASCII rows · then a row appended later · then a half-written row (no newline yet)
  const a = world(ctx, 'r1b-utf8');
  postToDecideInbox(a.root, { from: 'TC', key: 'stalled:GATE-DESK', body: '게이트 접수처 «정지» · 👑 12-18 지시 확인' }, p);
  postToDecideInbox(a.root, { from: 'TC', key: 'stalled:TRAIN-MANAGER', body: '기차 매니저 «정지» — 재기동 필요' }, p);
  const r1 = runOpDecide({ root: a.root, nowMs: min(0), heal: null, door: a.door, ports: a.ports, policy: p });
  postToDecideInbox(a.root, { from: 'GUARDIAN', key: 'stalled:GUARDIAN', body: '수호자 «정지» 👑' }, p);
  writeFileSync(join(a.root, p.paths.inbox), readFileSync(join(a.root, p.paths.inbox), 'utf8') + '{"from":"TC","key":"stalled:GATE-DESK","body":"반쯤');
  const r2 = runOpDecide({ root: a.root, nowMs: min(15), heal: null, door: a.door, ports: a.ports, policy: p });
  const seen = [...r1.rows, ...r2.rows].map(x => `${x.subject}:${x.tier}`).join(' ');
  if (seen !== 'GATE-DESK:act TRAIN-MANAGER:act GUARDIAN:act' || a.sent.some(isCard)) return fail('R1B m1: byte cursor across 한글 · 👑 rows · a half-written row waits', { seen, sent: a.sent });
  // m3: missing body · mistyped ask vars · a bare string → unreadable cards, no crash, then a good row is still read
  const b = world(ctx, 'r1b-types');
  mkdirSync(join(b.root, 'elan/organs/op'), { recursive: true });
  writeFileSync(join(b.root, p.paths.inbox), ['{"from":"TC","key":"stalled:GATE-DESK"}', '{"from":"X","key":"ask:k","body":"b","ask":{"kind":"kpi","vars":{"land":30}}}', '"just a string"', ''].join('\n'));
  postToDecideInbox(b.root, { from: 'TC', key: 'stalled:GATE-DESK', body: 'ok' }, p);
  let rb;
  try { rb = runOpDecide({ root: b.root, nowMs: min(0), heal: null, door: b.door, ports: b.ports, policy: p }); } catch (e) { return fail('R1B m3: a mistyped row crashed the tick', String(e)); }
  const tiers = rb.rows.map(x => `${x.key}:${x.tier}`).join(' ');
  if (tiers !== 'inbox:unreadable:critical inbox:unreadable:critical inbox:unreadable:critical stalled:GATE-DESK:act' || b.sent.filter(isCard).length !== 1) return fail('R1B m3: mistyped rows = one unreadable card (deduped) · the good row still acts', { tiers, sent: b.sent });
  const again = runOpDecide({ root: b.root, nowMs: min(15), heal: null, door: b.door, ports: b.ports, policy: p });
  if (again.rows.length) return fail('R1B m3: the cursor moved past the unreadable rows', again.rows);
  // m2: a held cause is not decided · one card per case key across ticks
  const c = world(ctx, 'r1b-held');
  const heldHeal = { symptom: 'hq-overload', key: 'hq-overload:worktrees', owner: 'OP-DECIDE', door: 'decide',
    orders: [{ cause: 'worktrees', owner: 'OP-DECIDE', order: 'o', decide: true, subject: 'OP', value: 97, held: 'declined' }] };
  const rh = runOpDecide({ root: c.root, nowMs: min(0), heal: heldHeal, door: c.door, ports: c.ports, policy: p });
  if (rh.rows.length || c.sent.some(x => x[0] === 'git')) return fail('R1B m2: a held cause is not decided', rh.rows);
  const stuck = { symptom: 'hq-unresponsive', key: 'hq-unresponsive', owner: 'OP-DECIDE', door: 'decide' };
  for (let n = 0; n < 8; n++) runOpDecide({ root: c.root, nowMs: min(n * 15), heal: stuck, door: c.door, ports: c.ports, policy: p });
  if (c.sent.filter(isCard).length !== 1) return fail('R1B m2: one Director card per case per card_repeat_min (8 ticks)', c.sent.filter(isCard).length);
  runOpDecide({ root: c.root, nowMs: min(p.card_repeat_min + 1), heal: stuck, door: c.door, ports: c.ports, policy: p });
  if (c.sent.filter(isCard).length !== 2) return fail('R1B m2: after card_repeat_min the card goes again', c.sent.filter(isCard).length);
  // m2: a cause that climbed to OP-DECIDE keeps its cooldown (only the declared self cause skips it)
  const m = loadMandate();
  // the ladder rung is OP-DECIDE while the cause's declared owner stays GATE-DESK (= a cause that climbed, not one OP owns)
  const climbed = { ...m, symptoms: { ...m.symptoms, 'hq-overload': { ...m.symptoms['hq-overload']!, ladder: ['OP-DECIDE'] } } };
  const f = (cause: string): CeoFacts => ({ ...healthy, hq: { loadPerCpu: 2.7, rebooting: false, causes: [{ cause, value: cause === 'worktrees' ? 97 : 2, ...(cause === 'worktrees' ? { subject: 'OP', costPerRun: 2.5, runsPerHour: 20 } : {}) }] } });
  const t1 = ceoTick({ facts: f('tests-gates'), mandate: climbed, prev: [], nowMs: min(0), version: 'sim' });
  const t2 = ceoTick({ facts: f('tests-gates'), mandate: climbed, prev: [t1], nowMs: min(15), version: 'sim' });
  const w1 = ceoTick({ facts: f('worktrees'), mandate: m, prev: [], nowMs: min(0), version: 'sim' });
  // the sweep made progress on w1 (decide.progress) → w2 stays with OP · without progress the cause climbs (RUN-DOCTOR)
  const w2 = ceoTick({ facts: f('worktrees'), mandate: m, prev: [{ ...w1, decide: { progress: true } } as typeof w1], nowMs: min(15), version: 'sim' });
  const w3 = ceoTick({ facts: f('worktrees'), mandate: m, prev: [{ ...w1, decide: { progress: false } } as typeof w1], nowMs: min(15), version: 'sim' });
  if (!t1.heal?.orders?.[0]?.decide || t2.heal?.orders?.[0]?.held !== 'cooldown' || w2.heal?.orders?.[0]?.held !== undefined || !w2.heal?.orders?.[0]?.decide || w3.heal?.orders?.[0]?.owner !== 'RUN-DOCTOR')
    return fail('R1B m2: cooldown kept for a climbed cause · skipped only for the declared self cause (worktrees)', { t2: t2.heal?.orders, w2: w2.heal?.orders });
  return null;
}

function cover(ctx: SimWorldScenarioContext, p: OpDecidePolicy): SimWorldScenarioOutcome | null {
  const ledger = loadElanLedgerPolicy();
  const one = (name: string, sub: string, caseKey: string, wo: Parameters<typeof world>[2] = {}, ticks = 1, before?: (root: string) => void) => {
    const w = world(ctx, name, wo);
    before?.(w.root);
    const rid = `tc:self-breach:${sub}@2026-12-17T16:53:00.000Z`;
    appendRx(rxPath(w.root, 'organ', { organ: 'tc' }, ledger), [rxRow({ id: rid, elan: sub.toLowerCase(), kpi: 'lands_per_hour', symptom: 'lands 14 (>=30) · no own lever left', actor: 'TC', door: 'stage lever above', due: new Date(min(30)).toISOString(), verify: 'lands_per_hour >= 30', succession: ['COS', 'OP'] }, new Date(min(0)), ledger)], () => ({ organ: 'tc', owner: 'TC' }));
    const cardKey = `super-cover:TC:${caseKey}:2026-12-17T17:00:00.000Z`;
    const ok = liveCoverPorts(w.root, new Date(min(20))).card('OP', 'TC', cardKey, `[TC · 슈퍼 커버 · 일급] ${sub} 의 일을 TC 가 덮지 못했다 — 케이스 ${caseKey}`);
    cardRx(w.root, 'organ', { organ: 'tc' }, { rx: rid, by: 'TC', card: cardKey, to: 'OP', why: `cover case ${caseKey}`, seen: { actor: 'TC', step: 0 } }, new Date(min(20)), ledger);
    mkdirSync(dirname(selfBreachLogPath(w.root, 'TC')), { recursive: true });
    writeFileSync(selfBreachLogPath(w.root, 'TC'), JSON.stringify({ at: new Date(min(20)).toISOString(), actor: 'TC', result: 'cover-card', case: caseKey, sub, carded: [{ id: rid, family: 'organ', vars: { organ: 'tc' } }] }) + '\n');
    let inbox: { key: string; ref?: string }[] = [];
    try { inbox = readFileSync(join(w.root, p.paths.inbox), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { key: string; ref?: string }); } catch { inbox = []; }
    const rs = Array.from({ length: ticks }, (_, n) => runOpDecide({ root: w.root, nowMs: min(21 + n * 15), heal: null, door: w.door, ports: w.ports, policy: p }));
    return { ok, inbox, r: rs[0]!, rs, w, rid, state: cardedRxState(w.root, 'organ', { organ: 'tc' }, rid, ledger) };
  };
  const a = one('cover-tm', 'TRAIN-MANAGER', 'breach:TRAIN-MANAGER');
  if (!a.ok || a.inbox.length !== 1 || a.inbox[0]!.key !== 'breach:TRAIN-MANAGER' || !a.inbox[0]!.ref?.startsWith('super-cover:TC:') || existsSync(join(a.w.root, 'msg')))
    return fail('COVER: the super-cover card to OP lands on the decide inbox with the case key — never a mail', a.inbox);
  if (a.r.rows.map(x => `${x.kind}:${x.tier}`).join(' ') !== 'relaunch:act order:act' || a.state?.pending !== true || a.state.outcome !== null)
    return fail('COVER: successful doors leave the carded rows pending verification', { rows: a.r.rows, state: a.state });
  const b = one('cover-crit', 'NO-SUCH-LOOP', 'stalled:NO-SUCH-LOOP');
  if (b.r.rows[0]?.tier !== 'critical' || b.state?.pending !== true || b.w.sent.filter(isCard).length !== 1)
    return fail('COVER: a critical case → one Director card · the carded rows stay pending (the Director decides)', { rows: b.r.rows, state: b.state });
  // E1 the decide queue cannot be written (a directory squats on the inbox path) → the card goes out as the mail fallback to the OP box
  //    with «결정 큐 쓰기 실패» · the port returns its result (true) · the cover tick goes on
  const e1 = one('cover-e1', 'TRAIN-MANAGER', 'breach:TRAIN-MANAGER', {}, 0, (r) => mkdirSync(join(r, p.paths.inbox), { recursive: true }));
  const store = openMsgStore(defaultMsgStorePath(e1.w.root));
  let mails: { body: string }[] = [];
  try { mails = store.list('OP', 0, 10, { includeAcked: true }); } finally { store.close(); }
  if (!e1.ok || mails.length !== 1 || !mails[0]!.body.startsWith('[결정 큐 쓰기 실패 · 우편 폴백]')) return fail('COVER E1: queue write failure → the mail fallback to OP (a result, not a throw)', { ok: e1.ok, mails });
  // E2 a step that fails (relaunch refused rc 1) → no «resolved» · back on the inbox (attempt 1, 2) · at cover_retry_max ONE Director card ·
  //    the carded rows stay pending the whole time · every try is a ledger row
  const e2 = one('cover-e2', 'TRAIN-MANAGER', 'breach:TRAIN-MANAGER', { rc: (a) => (a[0] === 'loop' ? 1 : 0) }, p.cover_retry_max + 1);
  const cards2 = e2.w.sent.filter(isCard).length;
  const retries = e2.rs.flatMap(r => r.rows).filter(x => /retry \d/u.test(x.reason)).length;
  if (e2.state?.pending !== true || cards2 !== 1 || retries !== p.cover_retry_max - 1 || e2.rs.at(-1)!.rows.length !== 0)
    return fail('COVER E2: a failed step climbs OP\'s ladder (retry → one card) · carded rows stay pending', { state: e2.state, cards2, retries, rows: e2.rs.map(r => r.rows.map(x => `${x.kind}:${x.tier}:${x.rc}`)) });
  // E3 a step that runs no door (an org proposal on the card) → never «resolved» · climbs the same ladder
  const e3w = world(ctx, 'cover-e3');
  postToDecideInbox(e3w.root, { from: 'TC', key: 'ask:retire', body: 'retire REVIEW-LOOP', ref: 'super-cover:TC:ask:retire:2026-12-17T17:00:00.000Z', ask: { kind: 'org', subject: 'REVIEW-LOOP' } }, p);
  const e3 = runOpDecide({ root: e3w.root, nowMs: min(0), heal: null, door: e3w.door, ports: e3w.ports, policy: p });
  if (!e3.rows.some(x => x.tier === 'proposal') || !e3.rows.some(x => /retry 1/u.test(x.reason)) || e3w.sent.some(isCard))
    return fail('COVER E3: a proposal / no-op is not a close — retry on OP\'s ladder, no resolve', e3.rows);
  return null;
}

function mutant(ctx: SimWorldScenarioContext, p: OpDecidePolicy): SimWorldScenarioOutcome | null {
  const mutated: OpDecidePolicy = { ...p, critical: { ...p.critical, tags: [], money_vars: [] } };
  const r = budgetCheck(ctx, mutated, 'budget-mutant');
  return r ? null : fail('MUTANT: with no critical tags the budget ask must execute and BUDGET must go RED', 'BUDGET stayed green');
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const p = loadOpDecide();
  for (const s of [tmNoTarget, gateStall, budgetCheck, unknown, kpi, org, worktrees, r1b, cover, mutant]) { const r = s(ctx, p); if (r) return r; }
  const t = await tick(ctx); if (t) return t;
  return await mailbox(ctx, p) ?? { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'OP-ELAN-DECIDES-FIRST', title: 'OP 엘란이 먼저 결정 — 비크리티컬 즉시 집행(재기동·오더·KPI·worktree) · 크리티컬만 Director 카드 · 판별 불가 = 크리티컬 · 결정 원장 ⊕ 시간당 다이제스트', run: scene },
];
