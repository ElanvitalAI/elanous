// OP-ELAN-LANDING-AUDITOR-2 — C1 (top reasons carry PR lists with build-red joined to train.jsonl build/check cars,
// culprit or unattributed; COS/OP receivers observed from own ledgers; verify compares this hour's #1 count with the
// previous row; non-consuming owner escalates to RUN-DOCTOR with COS notice), E1 (red multi-car train with no shard
// detail naming a car), U1 (fixture train/cos/op ledgers and previous audit row fed to the auditor).
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadAuditPolicy, type AuditRow } from '../../../kit/landing-audit/index.js';
import { auditPath, readAudits, runAudit, verifyAudit } from '../../../kit/landing-audit/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

const eqJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const writeJsonl = (filePath: string, rows: readonly unknown[]): void => {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${rows.map(r => JSON.stringify(r)).join('\n')}\n`, 'utf8');
};

const writeTick = (filePath: string, mtimeMs: number, payload: Record<string, unknown>): void => {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(payload)}\n`, 'utf8');
  const at = new Date(mtimeMs);
  utimesSync(filePath, at, at);
};

export async function runLandingAuditorProof(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadAuditPolicy();
  const stateRoot = join(ctx.universeRoot, `landing-auditor-${ctx.engine}-s${ctx.seed}`);
  const nowMs = Date.UTC(2026, 11, 9, 3, 30, 0) + ctx.seed * 60_000;
  const minMs = 60_000;
  const minAgo = (m: number): number => nowMs - m * minMs;
  const isoAgo = (m: number): string => new Date(minAgo(m)).toISOString();

  const c1 = 'c1'.padEnd(40, '1');
  const c2 = 'c2'.padEnd(40, '2');
  const c4 = 'c4'.padEnd(40, '4');
  const c6 = 'c6c6c6c6c6c6'.padEnd(40, '6');
  const prevHead = 'a'.repeat(40);
  const currHead = 'b'.repeat(40);

  // U1: fixture COS intake ledger & OP ceo-ticks ledger + loop-agent ticks
  writeJsonl(join(stateRoot, 'cos', 'intake.jsonl'), [
    { id: `intake-${ctx.seed}`, at: minAgo(5), decidedAt: minAgo(5), decision: 'direct', owner: 'TRAIN-MANAGER' },
  ]);
  const opTicksFile = join(stateRoot, 'elan', 'organs', 'op', 'ceo-ticks.jsonl');
  writeJsonl(opTicksFile, [{ at: isoAgo(4), tick: ctx.seed, ok: true }]);
  utimesSync(opTicksFile, new Date(minAgo(4)), new Date(minAgo(4)));

  for (const receiver of Object.values(policy.receivers)) {
    writeTick(join(stateRoot, 'loop-agents', receiver.agent, receiver.tick_file), minAgo(5), {
      at: isoAgo(5),
      agent: receiver.agent,
    });
  }

  // U1: fixture previous audit row where TRAIN-MANAGER was prescribed PR #10 (delivered rc: 0)
  const prevAudit: AuditRow = {
    at: isoAgo(60),
    window_min: 60,
    total: 4,
    top: [{ id: 'ratchet-violation', count: 4, prs: [10] }],
    first: { class: 'ratchet-violation', count: 4, owner: 'TRAIN-MANAGER', step: 0 },
    verify: { prev: null, now: { class: 'ratchet-violation', count: 4 }, reduced: null, prevClass: null, prevCount: null, nowCount: null, cleared: null },
    receivers: { 'TRAIN-MANAGER': 'up', GUARDIAN: 'up', 'REVIEW-LOOP': 'up', 'RUN-DOCTOR': 'up', 'FED-AUDITOR': 'no-consume', COS: 'up', OP: 'up' },
    acts: [
      {
        class: 'ratchet-violation',
        act: 'repair-one',
        pr: 10,
        head: prevHead,
        host: null,
        owner: 'TRAIN-MANAGER',
        argv: ['land', 'repair', 'one', '10', '--head', prevHead, '--branch', 'fix-10'],
        rc: 0,
      },
    ],
    succession: [],
    escalate: null,
  };
  writeJsonl(auditPath(stateRoot), [prevAudit]);

  // U1 + E1: fixture train.jsonl & ledger.jsonl
  // - c1: single-car train [44531] -> culprit 44531 ('single-car')
  // - c2: multi-car [101, 102, 103] + train.classify culprit 102 -> culprit 102 ('classify')
  // - c4: E1 red multi-car train [301, 302] with no shard detail naming a car -> culprit 'unattributed' (by null)
  // - c6: train.check cars [401, 402] joined by head=c6c6c6c6c6c6 with no shard detail naming a car -> culprit 'unattributed' (by null)
  // - ledger.jsonl: 2 ratchet-preflight refusals for #11, #12 and unrelated land event #99 (NO row acting on #10)
  writeJsonl(join(stateRoot, 'land-graph', 'train.jsonl'), [
    { at: isoAgo(90), event: 'train.build', commit: c1, cars: [44531] },
    { at: isoAgo(50), event: 'train.build', commit: c2, cars: [101, 102, 103] },
    { at: isoAgo(40), event: 'train.classify', pr: 102, choice: 'culprit' },
    { at: isoAgo(50), event: 'train.build', commit: c4, cars: [301, 302] },
    { at: isoAgo(45), event: 'train.check', verdict: 'red', cars: [401, 402], detail: 'ratchet@h1=red · RATCHET_PREFLIGHT head=c6c6c6c6c6c6 integ=x' },
    { at: isoAgo(20), event: 'train.shard', shard: 'ratchet', host: 'h1', verdict: 'red', commit: c1, detail: '' },
    { at: isoAgo(18), event: 'train.shard', shard: 'ratchet', host: 'h1', verdict: 'red', commit: c2, detail: '' },
    { at: isoAgo(16), event: 'train.shard', shard: 'ratchet', host: 'h1', verdict: 'red', commit: c4, detail: 'RATCHET_TEST error: script exited with code 1' },
    { at: isoAgo(14), event: 'train.shard', shard: 'ratchet', host: 'h1', verdict: 'red', commit: c6, detail: '' },
  ]);
  writeJsonl(join(stateRoot, 'land-graph', 'ledger.jsonl'), [
    { at: isoAgo(12), event: 'decision', action: 'refuse', cls: 'ratchet-preflight', pr: 11, head: currHead, why: 'ratchet=1' },
    { at: isoAgo(10), event: 'decision', action: 'refuse', cls: 'ratchet-preflight', pr: 12, head: currHead, why: 'ratchet=1' },
    { at: isoAgo(8), event: 'land', pr: 99, head: currHead },
  ]);

  ctx.recorder.step('runAudit:live');
  const dispatched: Array<{ argv: readonly string[]; timeoutMs: number }> = [];
  const audit = runAudit({
    stateRoot,
    nowMs,
    policy,
    branchOf: head => (head === currHead ? 'fix-curr' : null),
    run: (argv, timeoutMs) => {
      dispatched.push({ argv: [...argv], timeoutMs });
      ctx.recorder.seam('act.run', { argv }, { rc: 0 });
      return { rc: 0, out: 'ok' };
    },
  });

  if ('reason' in audit) {
    return fail('run-audit-returned-error', audit);
  }

  // C1: every top reason carries its PR list; build-red joined to train.jsonl build/check cars (culprit or unattributed)
  const expectedTop = [
    {
      id: 'build-red',
      count: 4,
      rows: 4,
      prs: [101, 102, 103, 301, 302, 401, 402, 44531],
      trains: [
        { commit: 'c11111111111', cars: [44531], culprit: 44531, by: 'single-car', reds: 1 },
        { commit: 'c22222222222', cars: [101, 102, 103], culprit: 102, by: 'classify', reds: 1 },
        { commit: 'c44444444444', cars: [301, 302], culprit: 'unattributed', by: null, reds: 1 },
        { commit: 'c6c6c6c6c6c6', cars: [401, 402], culprit: 'unattributed', by: null, reds: 1 },
      ],
    },
    {
      id: 'ratchet-violation',
      count: 2,
      rows: 2,
      prs: [11, 12],
    },
  ];
  if (!eqJson(audit.top, expectedTop) || audit.top.some(t => t.prs.length === 0)) {
    return fail('top-reasons-or-train-attribution-mismatch', { expected: expectedTop, observed: audit.top });
  }

  // C1: COS/OP receivers observed from their own ledgers
  const expectedObserved = {
    COS: { state: 'up', ledger: 'cos/intake.jsonl', ageMin: 5, prescription: true },
    OP: { state: 'up', ledger: 'elan/organs/op/ceo-ticks.jsonl', ageMin: 4 },
  };
  if (!eqJson(audit.observed, expectedObserved) || audit.receivers.COS !== 'up' || audit.receivers.OP !== 'up') {
    return fail('cos-op-receiver-observation-mismatch', {
      expectedObserved,
      observed: audit.observed,
      receivers: audit.receivers,
    });
  }

  // C1: verify compares this hour's #1 count with the previous row
  const expectedVerify = {
    prev: { class: 'ratchet-violation', count: 4 },
    now: { class: 'build-red', count: 4 },
    reduced: false,
    prevClass: 'ratchet-violation',
    prevCount: 4,
    nowCount: 2,
    cleared: true,
  };
  if (!eqJson(audit.verify, expectedVerify)) {
    return fail('verify-mismatch', { expected: expectedVerify, observed: audit.verify });
  }

  // C1: non-consuming owner escalates to RUN-DOCTOR with a COS notice
  if (
    audit.consumed?.owner !== 'TRAIN-MANAGER'
    || audit.consumed.class !== 'ratchet-violation'
    || audit.consumed.consumed !== false
    || audit.receivers['TRAIN-MANAGER'] !== 'no-consume'
  ) {
    return fail('non-consuming-owner-not-detected', { consumed: audit.consumed, receivers: audit.receivers });
  }

  const handoff = audit.succession.find(s => s.class === 'ratchet-violation' && s.from === 'TRAIN-MANAGER' && s.to === 'RUN-DOCTOR');
  if (!handoff || handoff.rc !== 0 || handoff.argv[0] !== 'msg' || handoff.argv[4] !== '--to' || handoff.argv[5] !== 'RUN-DOCTOR') {
    return fail('run-doctor-escalation-mismatch', { succession: audit.succession });
  }

  if (
    !audit.notices
    || audit.notices.length !== 1
    || audit.notices[0]!.to !== 'COS'
    || !audit.notices[0]!.why.includes('did not consume')
    || !audit.notices[0]!.why.includes('→ RUN-DOCTOR')
  ) {
    return fail('cos-notice-mismatch', { notices: audit.notices });
  }

  const expectedActs = [
    {
      class: 'ratchet-violation',
      act: 'repair-one',
      pr: 11,
      head: currHead,
      host: null,
      owner: 'RUN-DOCTOR',
      argv: ['land', 'repair', 'one', '11', '--head', currHead, '--branch', 'fix-curr'],
      rc: 0,
      out: 'ok',
    },
    {
      class: 'ratchet-violation',
      act: 'repair-one',
      pr: 12,
      head: currHead,
      host: null,
      owner: 'RUN-DOCTOR',
      argv: ['land', 'repair', 'one', '12', '--head', currHead, '--branch', 'fix-curr'],
      rc: 0,
      out: 'ok',
    },
  ];
  if (!eqJson(audit.acts, expectedActs) || dispatched.length !== 3) {
    return fail('handoff-acts-mismatch', { expectedActs, observed: audit.acts, dispatched });
  }

  const audits = readAudits(stateRoot);
  const verified = verifyAudit(stateRoot, nowMs, policy.window_min);
  if (audits.length !== 2 || verified.outcome !== 'ok') {
    return fail('audit-ledger-append-or-verify-failed', { auditCount: audits.length, verified });
  }

  // Second check: absent COS/OP ledgers report 'not-landed' (never 'unobserved')
  ctx.recorder.step('runAudit:not-landed');
  const bareRoot = join(ctx.universeRoot, `landing-auditor-bare-${ctx.engine}-s${ctx.seed}`);
  writeJsonl(join(bareRoot, 'land-graph', 'train.jsonl'), [
    { at: isoAgo(50), event: 'train.build', commit: c4, cars: [301, 302] },
    { at: isoAgo(15), event: 'train.shard', shard: 'ratchet', host: 'h1', verdict: 'red', commit: c4, detail: '' },
  ]);
  const bareAudit = runAudit({ stateRoot: bareRoot, nowMs, policy, run: null });
  if ('reason' in bareAudit) {
    return fail('bare-run-audit-error', bareAudit);
  }
  if (
    bareAudit.observed?.COS?.state !== 'not-landed'
    || bareAudit.observed?.OP?.state !== 'not-landed'
    || bareAudit.receivers.COS !== 'not-landed'
    || bareAudit.receivers.OP !== 'not-landed'
  ) {
    return fail('not-landed-receiver-state-mismatch', { observed: bareAudit.observed, receivers: bareAudit.receivers });
  }

  // Only OP has landed here. A shared receiver signal would incorrectly bring COS up too.
  const opOnly = join(bareRoot, 'elan', 'organs', 'op', 'ceo-ticks.jsonl');
  writeTick(opOnly, minAgo(7), { at: isoAgo(7), ok: true });
  const mixed = runAudit({ stateRoot: bareRoot, nowMs, policy, run: null });
  if ('reason' in mixed || mixed.receivers.COS !== 'not-landed' || mixed.receivers.OP !== 'up'
    || mixed.observed?.OP?.ageMin !== 7) {
    return fail('independent-receiver-state-mismatch', mixed);
  }

  ctx.recorder.event('landing_audit.verified', {
    topCount: audit.top.length,
    buildRedPrs: audit.top[0]!.prs,
    handoffTo: handoff.to,
    cosNotice: audit.notices[0]!.to,
  });
  ctx.recorder.event('simkit.metric', { name: 'top_reason_pr_count', value: audit.top[0]!.prs.length, unit: 'count' });
  ctx.recorder.event('simkit.metric', { name: 'unattributed_multi_car_trains', value: 2, unit: 'count' });

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-OP-ELAN-LANDING-AUDITOR-2-PROOF',
    title: 'Landing-audit top reasons carry PR lists, COS/OP ledgers observed, verify compares #1 count, non-consuming owner escalates to RUN-DOCTOR with COS notice, and multi-car red train stays unattributed',
    run: runLandingAuditorProof,
  },
];
