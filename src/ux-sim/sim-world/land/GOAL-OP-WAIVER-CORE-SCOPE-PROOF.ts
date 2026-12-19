// OP-WAIVER-CORE-SCOPE (P0 · CEO 12-19 15:4x · 15:5x · 16:0x «사후로만 커버 · 슈퍼 웨이버») — an OP stamp that disposes every must of a FAIL
// head admits it, core and security alike; the cover is post-land (audit row · security FU row). 12-19 #48214 carried a CEO-approved
// OP waiver and still read «review fail by terra on this head». Each row drives the real code: the live review hold
// (createLiveReviewHold on the shipped policy), the single-lane land tick (tickLand), the audit list and the security FU ledger.
//   C1: core FAIL (2 musts) + stamp (carried-over · op-decision-split) → admitted · lands · one audit row
//   C2: security must + security-post-fu (FU cell) → admitted · one post-land security FU row · audit list puts it first
//   E1: security-post-fu with no FU cell → refused · E2: a disposition with no evidence token → refused
//   E3: issuer not OP → refused · E4: the land train's plain gate stamp still never admits
//   U1: the judge switched off (opCoreWaiverMutation.off) → the C1 head is refused again (the pre-fix door · RED)
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { landGateWaiverFile } from '../../../kit/review-loop/land-gate-waiver.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { judgeOpCoreWaiver, opCoreWaiverAuditList, opCoreWaiverFile, opCoreWaiverMutation, postOpCoreWaiverAuditDigest, recordOpCoreWaiverAudit } from '../../../land-graph/op-core-waiver.js';
import { readSecurityFuQueue } from '../../../land-graph/post-land-security-fu.js';
import { createLiveReviewHold, loadReviewHoldPolicy, type ReviewAdmission } from '../../../land-graph/review-hold.js';
import type { IdentityMatch } from '../../../kit/receipt-identity/index.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-19T07:00:00Z');
const FAIL_AT = '2026-12-19T06:10:00.000Z';
const STAMP_AT = '2026-12-19T06:30:00.000Z';
const GRANT = 'OP(CEO 12-19 standing grant)';
const sha = (tag: string, n: number): string => `${tag}${n.toString(16)}`.padEnd(40, '0');
const CORES = [
  'src/land-graph/train/live.ts drops the parked car on restart (named on the previous head)',
  'src/land-graph/review-hold.ts edge: the cap counter is not reset (OP split into its own cell)',
];
const SEC = 'auth: src/relay/member-token-provider.ts reads a token file with no owner check';

type Row = { readonly id: string; readonly got: string; readonly want: string; readonly ok: boolean };
type Disp = { finding: number; disposition: string; evidence: string; must?: string };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-OP-WAIVER-CORE-SCOPE-PROOF',
  title: 'An OP stamp disposing every must admits a FAIL head (core and security) · post-land cover = audit row ⊕ security FU · no token / not OP / plain stamp → refused',
  async run(ctx) {
    const rows: Row[] = [];
    let n = 48214 + ctx.seed * 100;
    let w = 0;
    const check = (id: string, got: string, want: string, ok: boolean) => {
      rows.push({ id, got, want, ok });
      ctx.recorder.event('land.op-core-waiver', { case: id, got, want, ok });
    };
    const policy = loadReviewHoldPolicy();
    const world = () => {
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`, `w${++w}`);
      const configRoot = join(root, 'cfg'); const stateRoot = join(root, 'state');
      const dir = join(configRoot, 'review-results');
      mkdirSync(dir, { recursive: true }); mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
      const pr: PrInfo = { number: ++n, head: sha('d', n), base: 'main', draft: false, state: 'OPEN', title: `[OP] p0 OP-WAIVER-CORE-SCOPE sim ${n}`,
        author: 'HAND-11', files: ['src/land-graph/train/live.ts'], headRef: `OP/sim-${n}` };
      const fail = (musts: readonly string[], security: readonly string[] = []) => writeFileSync(join(dir, `pr-${pr.number}-${pr.head.slice(0, 12)}.json`), `${JSON.stringify({
        pr: String(pr.number), headCommit: pr.head, currentHeadCommit: pr.head, stale: false, reviewed: true, model: 'sim-review-model', reviewer: 'sim-reviewer',
        securityFindings: security, at: FAIL_AT, verdict: 'fail', modelVerdict: 'fail', mustFix: musts, shouldFix: [], findings: musts.map(text => ({ text, class: 'core' })) })}\n`);
      const stamp = (dispositions: Disp[], over: { by?: string; scope?: string; mode?: string; file?: string } = {}) => writeFileSync(join(dir, over.file ?? opCoreWaiverFile(pr.number, pr.head)), `${JSON.stringify({
        pr: pr.number, headCommit: pr.head, reviewed: true, verdict: 'pass', mustFix: [], reviewer: 'OP-waiver',
        waiver: { by: over.by ?? 'OP', approvedBy: GRANT, range: 'exact head', mode: over.mode ?? 'same-head-core', scope: over.scope ?? 'core-must', at: STAMP_AT,
          reason: 'sim: OP adjudication of the open musts', dispositions, adjudicates: `pr-${pr.number}-${pr.head.slice(0, 12)}.json` } })}\n`);
      const hold = createLiveReviewHold({ stateRoot, configRoot, accept: () => true, postLand: () => true, nowIso: () => NOW.toISOString(),
        carries: (): IdentityMatch => ({ same: false, unmeasured: false, reason: 'sim: each head is its own PR-own diff' }), repairPushMark: () => false });
      const admission = (): ReviewAdmission => hold.admission({ number: pr.number, head: pr.head, title: pr.title, labels: [], files: pr.files }, null, null);
      const landCalls: number[] = [];
      /** `cached` = the incremental decide cache on (receipts constant → only the review-hold fingerprint can re-decide the PR). */
      const single = async (cached = false) => {
        const deps: LandDeps = { stateRoot, now: () => NOW, mode: 'live', slots: 4,
          ...(cached ? { incremental: { mainSha: () => 'm'.repeat(40), mainChangedFiles: () => new Set<string>(), receiptFingerprint: () => 'same' },
            reviewHoldFp: (p: PrInfo) => hold.fp({ number: p.number, head: p.head, title: p.title, labels: [], files: p.files }) } : {}),
          listPrs: async () => [pr], prNow: async k => (k === pr.number ? pr : null),
          receipt: (k, h) => ({ dir: `/r/${k}-${h.slice(0, 12)}-host-a`, head: h, host: 'host-a', focused: ['focused.test.ts'], rawDir: '/sim', focusedExit: 0 }),
          olderReceiptHead: () => null, focused: () => ({ pass: 12, fail: 0 }), security: () => [],
          land: async k => { landCalls.push(k.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
          reviewHold: p => hold.admission({ number: p.number, head: p.head, title: p.title, labels: [], files: p.files }, null, null) };
        const out = await tickLand(deps);
        return out.decisions.find(x => x.pr === pr.number) ?? { action: 'skip', why: 'no decision row' };
      };
      /** The land train's plain gate stamp exactly as op-waiver.sh plain mode writes it (its own file name). */
      const trainStamp = () => writeFileSync(join(dir, landGateWaiverFile(pr.number, pr.head)), `${JSON.stringify({ pr: pr.number, headCommit: pr.head, reviewed: true, verdict: 'pass', mustFix: [],
        reviewer: 'OP-waiver', waiver: { by: 'OP', approvedBy: 'OP(crown-1215-1150-absence absence delegation)', range: 'exact head', mode: 'plain', adjudicates: 'none', reason: 'land-train bundled landing — preflight passed' } })}\n`);
      const fp = () => hold.fp({ number: pr.number, head: pr.head, title: pr.title, labels: [], files: pr.files });
      return { pr, stateRoot, fail, stamp, trainStamp, admission, fp, single, landCalls };
    };
    const v = (a: ReviewAdmission) => (a.admit ? `admit ${a.via}` : a.cls);
    const coreDisp = (prior: string): Disp[] => [
      { finding: 1, disposition: 'carried-over', evidence: `named on ${prior.slice(0, 12)} — src/land-graph/train/live.ts is not in this diff`, must: CORES[0] },
      { finding: 2, disposition: 'op-decision-split', evidence: 'OP split the edge into REVIEW-CAP-RESET-SPLIT', must: CORES[1] },
    ];
    const audit = (x: { stateRoot: string }) => opCoreWaiverAuditList(x.stateRoot, policy.opCoreScope!, NOW, 24);

    // C1: core FAIL (2 musts) → held · stamp → admitted, lands, one audit row
    {
      const x = world();
      x.fail(CORES);
      const before = x.admission();
      x.stamp(coreDisp(sha('c', x.pr.number)));
      const after = x.admission();
      const d = await x.single();
      check('C1 core FAIL 2 musts + OP stamp (carried-over · op-decision-split) → admitted · lands · audit 1',
        `before ${v(before)} · after ${v(after)} · single ${d.action} (${x.landCalls.length}) · audit ${audit(x).length}`,
        'before review-fail · after admit waiver · single land (1) · audit 1',
        !before.admit && before.cls === 'review-fail' && after.admit && after.via === 'waiver' && d.action === 'land' && x.landCalls.length === 1 && audit(x).length === 1);
    }
    // C2: security must + security-post-fu (FU cell) → admitted · one security FU row · audit list puts the security waiver first
    {
      const x = world();
      x.fail([CORES[0]!, SEC], [SEC]);
      const before = x.admission();
      x.stamp([{ finding: 1, disposition: 'post-fix-likely', evidence: 'fix forward in LIVE-PARK-RESTART-FU', must: CORES[0] },
        { finding: 2, disposition: 'security-post-fu', evidence: 'post-land security FU SECURITY-FU-OPW-SIM', must: SEC }]);
      const after = x.admission();
      const fu = readSecurityFuQueue(x.stateRoot).filter(r => r.pr === x.pr.number);
      // a plain core waiver admitted later in the same window, then the list
      // #48239 r1: a plain core waiver row in the SAME ledger, admitted earlier — the list (unsorted here) still puts security first
      const y = world(); y.fail(CORES); y.stamp(coreDisp(sha('c', y.pr.number)));
      const ya = y.admission();
      if (ya.admit && ya.opCoreWaiver) recordOpCoreWaiverAudit(x.stateRoot, policy.opCoreScope!, ya.opCoreWaiver, new Date(NOW.getTime() - 60_000));
      const list = audit(x);
      const ownList = list.filter(r => r.pr === x.pr.number);
      check('C2 security must + security-post-fu with FU cell → admitted · security FU 1 · audit security first',
        `before ${v(before)} · after ${v(after)} · security FU ${fu.length} · audit security ${ownList[0]?.security === true} · first ${list[0]?.pr === x.pr.number}`,
        'before review-fail · after admit waiver · security FU 1 · audit security true · first true',
        !before.admit && after.admit && after.via === 'waiver' && fu.length === 1 && ownList[0]?.security === true && list.length === 2 && list[0]?.pr === x.pr.number);
    }
    // C3 (#48239 r1): two FAILs with different musts (1 each · e.g. one carried from an equal-identity head) → the judge asks one
    // disposition per distinct must — one is refused, two admit · the same must on both FAILs (a re-saved copy) is one
    {
      const head = sha('d', 1);
      const stampOf = (ds: Disp[]) => ({ pr: 1, headCommit: head, waiver: { by: 'OP', approvedBy: GRANT, scope: 'core-must', at: STAMP_AT, dispositions: ds } });
      const f = (musts: string[]) => ({ security: 0, count: musts.length, unknown: false, at: FAIL_AT, head, musts });
      const ds = coreDisp(sha('c', 1));
      const one = judgeOpCoreWaiver(stampOf([ds[0]!]), { pr: 1, head, policy: policy.opCoreScope!, fails: [f([CORES[0]!]), f([CORES[1]!])] });
      const two = judgeOpCoreWaiver(stampOf(ds), { pr: 1, head, policy: policy.opCoreScope!, fails: [f([CORES[0]!]), f([CORES[1]!])] });
      const same = judgeOpCoreWaiver(stampOf([ds[0]!]), { pr: 1, head, policy: policy.opCoreScope!, fails: [f([CORES[0]!]), f([CORES[0]!])] });
      // #48239 r4: a classified FAIL beside an unclassified one (count 1, no text) — the classified must must still be named
      const fu = (count: number) => ({ security: 0, count, unknown: false, at: FAIL_AT, head });
      const mixedBad = judgeOpCoreWaiver(stampOf([{ ...ds[0]!, must: undefined }, { ...ds[1]!, must: undefined }]), { pr: 1, head, policy: policy.opCoreScope!, fails: [f([CORES[0]!]), fu(1)] });
      const mixedOk = judgeOpCoreWaiver(stampOf([ds[0]!, { ...ds[1]!, must: undefined }]), { pr: 1, head, policy: policy.opCoreScope!, fails: [f([CORES[0]!]), fu(1)] });
      // two different FAILs · 3 distinct musts · 3 dispositions each matched by text → admitted; one must left out → refused
      const d3 = [ds[0]!, ds[1]!, { finding: 3, disposition: 'post-fix-likely', evidence: 'fix forward in SEC-OWNER-CHECK-FU', must: SEC }];
      const three = judgeOpCoreWaiver(stampOf(d3), { pr: 1, head, policy: policy.opCoreScope!, fails: [f([CORES[0]!, CORES[1]!]), f([SEC])] });
      const threeMiss = judgeOpCoreWaiver(stampOf([d3[0]!, { ...d3[1]!, must: CORES[0] }, d3[2]!]), { pr: 1, head, policy: policy.opCoreScope!, fails: [f([CORES[0]!, CORES[1]!]), f([SEC])] });
      const twice = judgeOpCoreWaiver(stampOf([ds[0]!, { ...ds[1]!, must: CORES[0] }]), { pr: 1, head, policy: policy.opCoreScope!, fails: [f([CORES[0]!]), f([CORES[1]!])] });
      check('C3 two FAILs, different musts → 1 disposition refused · 2 admitted · same must twice = 1',
        `one ${one.ok ? 'ok' : one.why} · two ${two.ok ? 'ok' : two.why} · same ${same.ok ? 'ok' : same.why} · twice ${twice.ok ? 'ok' : twice.why} · mixed unnamed ${mixedBad.ok ? 'ok' : mixedBad.why} · mixed named ${mixedOk.ok ? 'ok' : mixedOk.why} · 2 FAILs/3 musts ${three.ok ? 'ok' : three.why} · 1 left out ${threeMiss.ok ? 'ok' : threeMiss.why}`,
        'one dispositions 1 ≠ open musts 2 · two ok · same ok · twice musts disposed 1 of 2 · mixed unnamed refused · mixed named refused (unclassified FAIL) · 2 FAILs/3 musts ok · 1 left out musts disposed 2 of 3',
        !one.ok && one.why.includes('dispositions 1 ≠ open musts 2') && two.ok && same.ok && !twice.ok && twice.why.includes('musts disposed 1 of 2')
          && !mixedBad.ok && !mixedOk.ok && mixedOk.why.includes('unclassified FAIL') && three.ok && !threeMiss.ok && threeMiss.why.includes('musts disposed 2 of 3'));
    }
    // E5 (#48239 r5): an unclassified FAIL (must count, no must texts) → the OP stamp is refused, naming why (the judge the admission asks ·
    // live, such a FAIL reaches it only when it blocks — an unclassified 0-security FAIL already clears as non-blocking)
    {
      const head = sha('d', 2);
      const ds = coreDisp(sha('c', 2)).map(d => ({ ...d, must: undefined }));
      const j = judgeOpCoreWaiver({ pr: 2, headCommit: head, waiver: { by: 'OP', approvedBy: GRANT, scope: 'core-must', at: STAMP_AT, dispositions: ds } },
        { pr: 2, head, policy: policy.opCoreScope!, fails: [{ security: 1, count: 2, unknown: false, at: FAIL_AT, head }] });
      check('E5 unclassified FAIL (no must texts) + OP stamp → refused', j.ok ? 'ok' : j.why, 'an unclassified FAIL … not waivable', !j.ok && j.why.includes('unclassified FAIL'));
    }
    // C4 (#48239 r1): the post-land cover cannot be written → no admission this tick
    {
      const x = world();
      x.fail(CORES);
      x.stamp(coreDisp(sha('c', x.pr.number)));
      mkdirSync(join(x.stateRoot, policy.opCoreScope!.auditLedger), { recursive: true }); // the ledger path is a directory → the append fails
      const a = x.admission();
      check('C4 audit write fails → refused (no admission without its cover)', v(a), 'review-fail', !a.admit && a.cls === 'review-fail' && a.why.includes('post-land cover'));
    }
    // C4b (#48239 r2): the security FU row cannot be written → no admission this tick · once writable → admitted (retry)
    {
      const x = world();
      x.fail([CORES[0]!, SEC], [SEC]);
      x.stamp([{ finding: 1, disposition: 'post-fix-likely', evidence: 'fix forward in LIVE-PARK-RESTART-FU', must: CORES[0] },
        { finding: 2, disposition: 'security-post-fu', evidence: 'post-land security FU SECURITY-FU-OPW-SIM', must: SEC }]);
      const fuPath = join(x.stateRoot, 'land-graph', 'security-fu.jsonl');
      mkdirSync(fuPath, { recursive: true }); // the FU ledger path is a directory → the append fails
      const a = x.admission();
      rmSync(fuPath, { recursive: true, force: true });
      const b = x.admission();
      check('C4b security FU write fails → refused · writable again → admitted with FU 1', `${v(a)} · retry ${v(b)} · FU ${readSecurityFuQueue(x.stateRoot).length}`, 'review-fail · retry admit waiver · FU 1',
        !a.admit && a.why.includes('post-land cover') && b.admit && readSecurityFuQueue(x.stateRoot).length === 1);
    }
    // C7 (#48239 r2·r3): on the cached decide path (incremental cache on, receipts unchanged) a core stamp issued on the same head flips
    // the decision — tick 1 holds the FAIL head, the stamp lands, tick 2 re-decides it and lands (no stale cached refusal)
    {
      const x = world();
      x.fail(CORES);
      const before = x.fp();
      const t1 = await x.single(true);
      const t1b = await x.single(true);
      x.stamp(coreDisp(sha('c', x.pr.number)));
      const after = x.fp();
      const t2 = await x.single(true);
      check('C7 cached decide path: hold → (stamp) → land · fingerprint changed', `t1 ${t1.action} · t1 again ${t1b.action} · fp changed ${before !== after} · t2 ${t2.action} (${x.landCalls.length})`,
        't1 not land · t1 again not land · fp changed true · t2 land (1)', t1.action !== 'land' && t1b.action !== 'land' && before !== after && t2.action === 'land' && x.landCalls.length === 1);
    }
    // E1: security-post-fu with no FU cell → refused
    {
      const x = world();
      x.fail([CORES[0]!, SEC], [SEC]);
      x.stamp([{ finding: 1, disposition: 'carried-over', evidence: `named on ${sha('c', x.pr.number).slice(0, 12)}`, must: CORES[0] },
        { finding: 2, disposition: 'security-post-fu', evidence: 'will be looked at later', must: SEC }]);
      const a = x.admission();
      check('E1 security-post-fu without an FU cell → refused, naming why', `${v(a)} · ${a.admit ? '' : (a.why.match(/op core waiver refused: [^·]*/)?.[0] ?? (a as { opCoreRefused?: string }).opCoreRefused ?? '')}`,
        'review-fail · op core waiver refused: finding 2: security-post-fu needs the FU cell ID…',
        !a.admit && a.cls === 'review-fail' && a.why.includes('security-post-fu needs the FU cell ID') && readSecurityFuQueue(x.stateRoot).length === 0);
    }
    // E2: a disposition with no evidence token → refused
    {
      const x = world();
      x.fail(CORES);
      x.stamp([coreDisp(sha('c', x.pr.number))[0]!, { finding: 2, disposition: 'op-decision-split', evidence: 'split it already', must: CORES[1] }]);
      const a = x.admission();
      check('E2 op-decision-split without a cell ID / #PR → refused', v(a), 'review-fail', !a.admit && a.cls === 'review-fail' && a.why.includes('op-decision-split needs a cell ID'));
    }
    // E3: issuer not OP → refused
    {
      const x = world();
      x.fail(CORES);
      x.stamp(coreDisp(sha('c', x.pr.number)), { by: 'TC' });
      const a = x.admission();
      check('E3 issuer TC (not OP) → refused', v(a), 'review-fail', !a.admit && a.cls === 'review-fail' && a.why.includes('issuer TC is not OP'));
    }
    // E4: the land train's plain gate stamp (no scope · no dispositions) still never admits
    {
      const x = world();
      x.fail(CORES);
      x.trainStamp();
      const a = x.admission();
      check('E4 plain land-train gate stamp → refused', v(a), 'review-fail', !a.admit && a.cls === 'review-fail');
    }
    // C5 (#48239 r2): the train's plain stamp written after the core stamp (a landing attempt that did not merge) leaves the core stamp
    // whole — the head is still admitted
    {
      const x = world();
      x.fail(CORES);
      x.stamp(coreDisp(sha('c', x.pr.number)));
      x.trainStamp();
      const a = x.admission();
      check('C5 train plain stamp after the core stamp → core stamp kept · still admitted', v(a), 'admit waiver', a.admit && a.via === 'waiver');
    }
    // C6 (#48239 r2): the daily COS digest — one mail per KST day, security first · a second run that day posts nothing
    {
      const x = world();
      x.fail([CORES[0]!, SEC], [SEC]);
      x.stamp([{ finding: 1, disposition: 'post-fix-likely', evidence: 'fix forward in LIVE-PARK-RESTART-FU', must: CORES[0] },
        { finding: 2, disposition: 'security-post-fu', evidence: 'post-land security FU SECURITY-FU-OPW-SIM', must: SEC }]);
      const y = world(); y.fail(CORES); y.stamp(coreDisp(sha('c', y.pr.number)));
      const ya = y.admission(); x.admission();
      if (ya.admit && ya.opCoreWaiver) recordOpCoreWaiverAudit(x.stateRoot, policy.opCoreScope!, ya.opCoreWaiver, new Date(NOW.getTime() - 60_000));
      const mails: string[] = [];
      const first = postOpCoreWaiverAuditDigest(x.stateRoot, policy.opCoreScope!, b => mails.push(b), NOW);
      const again = postOpCoreWaiverAuditDigest(x.stateRoot, policy.opCoreScope!, b => mails.push(b), new Date(NOW.getTime() + 3_600_000));
      const lines = (mails[0] ?? '').split('\n');
      check('C6 daily COS digest: 1 mail · 2 rows · security first · same day again → none',
        `mails ${mails.length} · rows ${first.rows} · line1 security ${lines[1]?.startsWith('[보안]') === true} · again ${again.skipped ?? 'posted'}`,
        'mails 1 · rows 2 · line1 security true · again already-today',
        mails.length === 1 && first.rows === 2 && lines[1]?.startsWith('[보안]') === true && again.skipped === 'already-today');
    }
    // U1: the judge off (pre-fix door) → the C1 head is refused again
    {
      const x = world();
      x.fail(CORES);
      x.stamp(coreDisp(sha('c', x.pr.number)));
      opCoreWaiverMutation.off = true;
      let a: ReviewAdmission;
      try { a = x.admission(); } finally { opCoreWaiverMutation.off = false; }
      const d = await x.single();
      check('U1 repair off → the waiver no longer admits (RED) · back on → admitted', `off ${v(a)} · on single ${d.action}`, 'off review-fail · on single land',
        !a.admit && a.cls === 'review-fail' && d.action === 'land');
    }

    const bad = rows.filter(r => !r.ok);
    return bad.length
      ? { ok: false, reason: 'an OP stamp disposing every must did not admit, or a stamp lacking a token / FU cell / OP issuer admitted', diff: bad.map(r => `${r.id}: got ${r.got} · want ${r.want}`).join('\n') }
      : { ok: true };
  },
}];
