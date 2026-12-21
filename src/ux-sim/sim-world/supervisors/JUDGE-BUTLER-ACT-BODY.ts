// JUDGE-BUTLER-ACT-BODY — 판정 집사 몸 (대표 12-17 15:5x «판정 부분은? 몸을 만들어주세요» · COORD-ACT-BODY-COMMON 위). No shadow mode:
// the shipped self-breach door (selfBreachTick · shipped self-breach-levers.yaml ⊕ coordinator-authority.yaml) pulls the shipped
// JUDGE-BUTLER levers on a temp universe through their LIVE ports: the ONE review ledger (requestReview via judge · scope core) read
// back by the review loop's judgeRequestWaits · the gate desk store (sim-scene job by JUDGE-BUTLER) · the #47330 DSP mail lever · the
// tc organ Rx ledger. Fakes: the butler's last queue · the land ledger rows · the flow read · the clock · the mail port.
// Literal expectations (OPS-RULES 11).
//   REPLAY   12-17 15시 KST: greens 2/h (≥10) · queue = review_core missing on #46403 (3 cells) · #46410 (2 cells) · #46499 (no landed
//            row) · scene missing (APP-BUILD-DECLINE-NO-BYPASS-DEPLOY on #41818 head 3dfe10b3c6aa) · «no proof row names a scene» ·
//            synthetic ×2 →
//            t0  landed-review-core-request: core requests for #46403 · #46410 (full landed sha · via judge) → REVIEW-LOOP serves them
//                (judgeRequestWaits scope core) · #46499 left (no landed head)
//            t5  core settling → judge-scene-request: one sim-scene desk job gate-host/APP-BUILD-DECLINE-NO-BYPASS-DEPLOY #41818@full sha
//            t10 → judge-evidence-rerequest: one mail to DSP (the supply owner, not COS)
//            t15 → judge-defect-bundle: ONE Rx row to TC for review-core (7 cells)
//            t20 all settling → no lever → escalated TC → COS → OP
//            t35 greens 5 → the core request verified
//   EDGES    (r1 m1·m2·m4 · fail closed) a scene absent at its head · a reason with no head · a PR not landed · a ledger head that is
//            not a full sha → never requested · every pull's undo file records what it asked (r1 m3)
//   REGISTRY (r1c) a scene exists only when the sim registry AT the head (pack scenarios[].id) registers it — an id only in a comment →
//            not requested · a registry that cannot be read (S3 desktop) → not requested (fail closed) · (r1d) the id registered for
//            ANOTHER module than the reason names (S7) → not requested (the registry's module decides, never the reason's)
//   ELEVEN   (r1b m3) ten heads already in the review ledger and an 11th new → the 11th is asked AND is in the undo file
//   DEDUP    the same heads again in a fresh hour → already in the review ledger → the core lever fails → the scene lever is pulled
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import { liveLevers } from '../../../kit/elan-organ/rx-levers-live.js';
import { fromRxLever, liveSelfLevers, selfBreachTick, type FlowRead } from '../../../kit/elan-organ/self-breach-act.js';
import { judgeSceneRequestLever, landedReviewCoreLever, liveJudgePorts, packScenarios } from '../../../kit/elan-organ/self-levers-judge.js';
import { judgeRequestWaits } from '../../../kit/review-loop/index.js';
import { fileReviewLedgerStore, projectReviewLedger } from '../../../kit/stage-ledger/review.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = new Date('2026-12-17T06:00:00.000Z'); // 15:00 KST
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const greens = (v: number): FlowRead => ({ kpi: 'greens_per_hour', dir: 'at_least', value: v, target: 10 });
const H46403 = '1e720dc944fe0000000000000000000000046403';
const H46410 = 'aa10aa10aa100000000000000000000000046410';
const H41818 = '3dfe10b3c6aa0000000000000000000000041818';
const ev = (cell: string, why: string, min: number) => ({ cell, lane: 'evidence', reason: 'sign-refused', why, since: at(min).toISOString() });
const QUEUE = [
  ev('CELL-A1', 'Complete review_core — missing r1 core review clear on #46403@1e720dc944fe', -300),
  ev('CELL-A2', 'Complete review_core — missing r1 core review clear on #46403@1e720dc944fe', -290),
  ev('CELL-A3', 'Complete review_core — missing r1 core review clear on #46403@1e720dc944fe', -280),
  ev('CELL-B1', 'Complete review_core — missing r1 core review clear on #46410@aa10aa10aa10', -200),
  ev('CELL-B2', 'Complete review_core — missing r1 core review clear on #46410@aa10aa10aa10', -190),
  ev('CELL-C1', 'Complete review_core — missing r1 core review clear on #46499@bb99bb99bb99', -100),
  ev('CELL-S1', '시뮬 영수 미충족 — Scene APP-BUILD-DECLINE-NO-BYPASS-DEPLOY: src/ux-sim/sim-world/gate-host/app-build-decline-no-bypass-deploy.ts at receipt head 3dfe10b3c6aa (PR #41818) is unreadable — fetch the PR head and judge again', -250),
  ev('CELL-S2', 'Complete sim — missing no proof row names a supervisors/ scene', -240),
  // #47387 r1 m1 · m2 · m4 edges (fail closed — none of these is requested)
  ev('CELL-S7', '시뮬 영수 미충족 — Scene OTHER-MODULE-SCENE: src/ux-sim/sim-world/gate-host/app-build-decline-no-bypass-deploy.ts at receipt head 3dfe10b3c6aa (PR #41818) is unreadable', -240), // id registered for ANOTHER module
  ev('CELL-S6', '시뮬 영수 미충족 — Scene WRONG-ID-SCENE: src/ux-sim/sim-world/gate-host/app-build-decline-no-bypass-deploy.ts at receipt head 3dfe10b3c6aa (PR #41818) is unreadable', -241), // module at head declares another id
  ev('CELL-S3', 'Complete sim — missing U1 sim desktop/WIN-SELF-UPDATE-PREV-CLEANUP scene receipt on PR #41818 head 3dfe10b3c6aa', -245),   // scene absent at the head
  ev('CELL-S4', 'Complete sim — missing U1 sim desktop/HEADLESS-SCENE scene receipt (PR #41818)', -244),                                  // no head named
  ev('CELL-S5', 'Complete sim — missing U1 sim desktop/OPEN-PR-SCENE scene receipt (PR #50001 head ab12ab12ab12)', -243),                 // PR not landed
  ev('CELL-C2', 'Complete review_core — missing r1 core review clear on #46420@cc20cc20cc20', -95),                                        // ledger head not a full sha
  ev('CELL-Y1', 'Complete core — missing C1 synthetic bun test src/kit/compute-grant/meshy-mcp.sim.test.ts', -230),
  ev('CELL-Y2', 'Complete core — missing C1 synthetic bun test apps/desktop/src/credit-redeem/provider-pick.test.ts', -220),
  { cell: 'CELL-OK', lane: 'butler', reason: 'signable', why: 'ready', since: at(-10).toISOString() },
];

function universe(ctx: SimWorldScenarioContext, name: string) {
  const root = join(ctx.universeRoot, name);
  mkdirSync(join(root, 'loop-agents', 'judge-butler'), { recursive: true }); mkdirSync(join(root, 'land-graph'), { recursive: true });
  // runTick keeps the full refusal but clips the queue summary before the actionable suffix.
  const signRefused = QUEUE.filter(r => r.lane === 'evidence').map(({ cell, why }) => ({
    cell, why: 'Pending evidence. '.repeat(15) + why,
  }));
  const queue = QUEUE.map(row => {
    const refusal = signRefused.find(r => r.cell === row.cell);
    return refusal ? { ...row, why: refusal.why.slice(0, 240) } : row;
  });
  writeFileSync(join(root, 'loop-agents', 'judge-butler', 'last-tick.json'), JSON.stringify({ queue, signRefused }));
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), [
    { at: at(-400).toISOString(), mode: 'live', pr: 46403, head: H46403, event: 'landed' },
    { at: at(-350).toISOString(), mode: 'live', pr: 46410, head: H46410, event: 'landed' },
    { at: at(-900).toISOString(), mode: 'live', pr: 41818, head: H41818, event: 'landed' },
    { at: at(-300).toISOString(), mode: 'live', pr: 46420, head: 'cc20cc20cc20', event: 'landed' },
  ].map(r => JSON.stringify(r)).join('\n') + '\n');
  const mails: Array<{ to: string; body: string }> = [];
  const rerequest = liveLevers('JUDGE-BUTLER', root, (_k, to, body) => { mails.push({ to, body }); })['judge-evidence-rerequest'];
  // the live ports on this universe · the sim registry read AT the head (registryAt) is the boundary fake: #41818's gate-host pack
  // registers only APP-BUILD-DECLINE-NO-BYPASS-DEPLOY (WRONG-ID-SCENE appears only in a comment · its module still names it in a
  // comment) · the desktop registry at that head is unreadable → fail closed
  const present: string[] = [];
  const GATE_PACK = "schema: 1\nworld: gate-host\nscenarios:\n  # id: WRONG-ID-SCENE (planned · not registered)\n  - id: APP-BUILD-DECLINE-NO-BYPASS-DEPLOY\n    module: src/ux-sim/sim-world/gate-host/app-build-decline-no-bypass-deploy.ts\n  - id: OTHER-MODULE-SCENE\n    module: src/ux-sim/sim-world/gate-host/other-module.ts\n";
  const ports = { ...liveJudgePorts(root), registryAt: (head: string, world: string) => {
    present.push(`${world}@${head.slice(0, 12)}`);
    if (head === H41818 && world === 'gate-host') return packScenarios([GATE_PACK]);
    return null;
  } };
  const levers = liveSelfLevers('JUDGE-BUTLER', root);
  levers['judge-scene-request'] = judgeSceneRequestLever(ports);
  if (rerequest) levers['judge-evidence-rerequest'] = fromRxLever(rerequest);
  const tick = (min: number, v: number) => selfBreachTick({ stateRoot: root, actor: 'JUDGE-BUTLER', now: at(min), flow: greens(v), levers });
  const reviews = () => { const r = fileReviewLedgerStore(root).read(); return r.ok ? projectReviewLedger(r.rows) : null; };
  return { root, tick, mails, reviews, present, levers };
}

function replay(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const u = universe(ctx, 'replay');
  const healthy = u.tick(-5, 10);
  if (healthy.pulled.length || u.mails.length || u.present.length || judgeRequestWaits(u.reviews()!).length)
    return fail('At target the supply doors must stay idle', healthy);
  const t0 = u.tick(0, 2);
  if (t0.pulled[0]?.lever !== 'landed-review-core-request') return fail('t0: the core re-review lever first', t0);
  const proj = u.reviews();
  const waits = proj ? judgeRequestWaits(proj).map(w => `${w.pr}@${w.head}:${w.scope}:${w.cell}`).sort() : [];
  if (waits.join(' | ') !== `46403@${H46403}:core:CELL-A1 | 46410@${H46410}:core:CELL-B1`) return fail('t0: two core requests (full landed sha) the review loop serves · #46499 (not landed) and #46420 (short ledger sha) left', waits);
  const undo0 = JSON.parse(readFileSync(t0.pulled[0]!.undo!, 'utf8')) as { snapshot?: { coreReviewAsks?: Array<{ pr: number; head: string }> } };
  if ((undo0.snapshot?.coreReviewAsks ?? []).map(x => `${x.pr}@${x.head}`).join(',') !== `46403@${H46403},46410@${H46410}`) return fail('t0: the undo file records the heads asked', undo0);
  const t5 = u.tick(5, 2);
  if (t5.pulled[0]?.lever !== 'judge-scene-request' || !/absent 2 · unreadable 1/.test(t5.pulled[0]!.why)) return fail('t5: core settling → scene job (the scene absent at its head counted, not requested)', t5);
  if (u.present.sort().join(',') !== 'desktop@3dfe10b3c6aa,gate-host@3dfe10b3c6aa,gate-host@3dfe10b3c6aa,gate-host@3dfe10b3c6aa')
    return fail('t5: only named PR⊕head scenes reach the registry read (no head · not landed left)', u.present);
  const undo5 = JSON.parse(readFileSync(t5.pulled[0]!.undo!, 'utf8')) as { snapshot?: { sceneAsks?: Array<{ cell: string }> } };
  if ((undo5.snapshot?.sceneAsks ?? []).map(x => x.cell).join(',') !== 'CELL-S1,CELL-S3,CELL-S6,CELL-S7') return fail('t5: the undo file records every scene candidate', undo5);
  const jobs = fileDeskStore(deskRoot(u.root)).list().filter(j => j.kind === 'sim-scene').map(j => `${j.by}:${j.params.world}/${j.params.scene}#${j.params.pr}@${j.params.head}:${j.params.cell}`);
  if (jobs.join('|') !== `JUDGE-BUTLER:gate-host/APP-BUILD-DECLINE-NO-BYPASS-DEPLOY#41818@${H41818}:CELL-S1`) return fail('t5: one sim-scene desk job on the PR head by JUDGE-BUTLER', jobs);
  const t10 = u.tick(10, 2);
  if (t10.pulled[0]?.lever !== 'judge-evidence-rerequest' || u.mails.length !== 1 || u.mails[0]!.to !== 'DSP') return fail('t10: one receipt re-request mail to DSP (the supply owner)', { t10, mails: u.mails.map(m => m.to) });
  const t15 = u.tick(15, 2);
  const rows = readRx(rxPath(u.root, 'organ', { organ: 'tc' }, loadElanLedgerPolicy()));
  const bundle = rows.find(r => r.id === 'tc:judge-defect:review-core@2026-12-17');
  if (t15.pulled[0]?.lever !== 'judge-defect-bundle' || !bundle || bundle.actor !== 'TC' || !bundle.symptom.startsWith('7 cells blocked by review-core') || bundle.verify !== 'greens_per_hour >= 10')
    return fail('t15: ONE defect row to TC for review-core (7 cells)', { t15, rows });
  const undo15 = JSON.parse(readFileSync(t15.pulled[0]!.undo!, 'utf8')) as { snapshot?: { defectRow?: { cause: string; cells: string[] } } };
  if (undo15.snapshot?.defectRow?.cause !== 'review-core' || undo15.snapshot.defectRow.cells.length !== 7) return fail('t15: the undo file records the TC row', undo15);
  const t20 = u.tick(20, 2);
  if (t20.pulled.length || t20.escalated?.to !== 'TC') return fail('t20: every lever settling → escalated to TC', t20);
  const t35 = u.tick(35, 5);
  if (!t35.verified.some(v => v.lever === 'landed-review-core-request' && v.ok)) return fail('t35: greens 2 → 5 = the core request verified', t35);
  return null;
}

function dedup(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const u = universe(ctx, 'dedup');
  u.tick(0, 2);
  const t = u.tick(70, 2); // a fresh hour · the core lever out of its settle window
  if (!t.failed.some(f => f.lever === 'landed-review-core-request' && /all already in the review ledger \(2\)/.test(f.why)) || t.pulled[0]?.lever !== 'judge-scene-request')
    return fail('DEDUP: the same heads are not asked twice → the scene lever', t);
  return null;
}

function eleven(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const root = join(ctx.universeRoot, 'eleven'); mkdirSync(root, { recursive: true });
  const sha = (n: number) => `${n}`.padStart(12, '0') + 'f'.repeat(28);
  const prs = Array.from({ length: 11 }, (_, i) => 70001 + i);
  const asked: number[] = [];
  const ambiguous = ev('CELL-AMB', 'missing core review clear on #70012@abcdefabcdef', -200);
  const ports = {
    queue: () => [ambiguous, ...prs.map((pr, i) => ev(`CELL-E${i + 1}`, `Complete review_core — missing r1 core review clear on #${pr}@${sha(pr).slice(0, 12)}`, -100 + i))],
    landed: () => [
      ...prs.map(pr => ({ pr, head: sha(pr), event: 'landed' })),
      ...['a', 'b'].map(c => ({ pr: 70012, head: 'abcdefabcdef' + c.repeat(28), event: 'landed' })),
    ],
    requestCoreReview: ({ pr }: { pr: number }) => { if (pr <= 70010) return 'deduped' as const; asked.push(pr); return 'new' as const; },
    registryAt: () => null, submitScene: () => 'failed' as const, bundleRow: () => false,
  };
  // The hourly guard and the injected review port observe the same eleven cells.
  const home = join(root, 'loop-agents', 'judge-butler');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ queue: ports.queue() }));
  const t = selfBreachTick({ stateRoot: root, actor: 'JUDGE-BUTLER', now: at(0), flow: greens(2), levers: { 'landed-review-core-request': landedReviewCoreLever(ports) } });
  if (t.pulled[0]?.lever !== 'landed-review-core-request' || asked.join(',') !== '70011') return fail('ELEVEN: the 11th head asked (10 already in the ledger)', { t, asked });
  const undo = JSON.parse(readFileSync(t.pulled[0]!.undo!, 'utf8')) as { snapshot?: { coreReviewAsks?: Array<{ pr: number }> } };
  if (!(undo.snapshot?.coreReviewAsks ?? []).some(x => x.pr === 70011)) return fail('ELEVEN: what was asked is in the undo file', undo);
  return null;
}

function capped(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const u = universe(ctx, 'hourly');
  const tick = selfBreachTick({
    stateRoot: u.root, actor: 'JUDGE-BUTLER', now: at(0), flow: greens(2), levers: u.levers,
    otherPulls: () => ({ count: 100, lastAt: at(-59).toISOString() }),
  });
  if (!tick.skipped.some(s => s.lever === 'landed-review-core-request' && /cap [1-9]\d*\/h reached/.test(s.why)) ||
      tick.pulled.length || u.mails.length || u.present.length || judgeRequestWaits(u.reviews()!).length)
    return fail('Shared hourly cap must prevent fresh requests', tick);
  return null;
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const s of [replay, eleven, dedup, capped]) { const r = s(ctx); if (r) return r; }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'JUDGE-BUTLER-ACT-BODY', title: '판정 집사 몸 — 초록/h 위반 → 착지 head 코어 재리뷰(REVIEW-LOOP) → 장면 잡(접수처) → 영수 재요청(DSP) → 같은 사유 결함 1행(TC) · 12-17 실측 재생', run: scene },
];
