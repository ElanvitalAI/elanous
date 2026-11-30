// SIM-WORLD supervisors · NO-AUTO-PAPER-CELLS (대표 11-29 17:0x «엣지 FU 는 만들지 않는다 · 과한 리뷰 지적 리젝 후 머지 · 보안4 실결함만»
// ⊕ 11-22 «같은 head 영수 + focused exit 0 충분»). 11-30 05:2x: 140 of the 216 cells of 0.4.1 were made by code — the judge
// butler's «<cell>-E4» after every green sign (93) · the review's edge FU per parent (41 · 139 closed before) · 근거 보충 4 ·
// E4-of-E4 2 — while 193 of their 196 parents were already green. This pack replaces DEV-REVIEW-FU-ONE («one FU per parent»).
// Per seed (ctx.seed … ctx.seed+4), on the REAL code with only the outside faked (the judge LLM · gh · the evidence run · mail):
//   NAPC-GREEN-SIGN        the REAL butler wake (wakeButler · both engines) signs a cell with k unmet edges and no E4 line →
//                          board cells unchanged (0 new) · ONE «E4 대기» line · k edge lines on the sign line · an hour later
//                          the butler runs the evidence command itself and the E4 line lands on that same green cell (0 new)
//   NAPC-REVIEW-EDGES      the REAL review handlers (shipped dev-review.yaml) on 5 unmet edges: pre-impl → core, 0 cells ·
//                          post-impl → rejected, ONE PR comment «리젝 사유: 엣지 5», 0 cells, 0 cell lines
//   NAPC-REVIEW-SECURITY   a cited must gap on a security-4 / data-loss / money path → fix: ONE comment «같은 PR 안 수리 요청
//                          (<class> 실결함)» ⊕ ONE cell line, 0 cells · the same gap on an ordinary path → rejected, comment only
//   NAPC-JUDGE-REJECTED    (OP 11-30 06:2x ①) the REAL butler wake on a cited must gap: an ordinary PR → green with «리젝된 지적 1» on
//                          the sign line · a data-loss / money PR → not green, one JUD mail · 0 cells — the review's own rule
//   NAPC-GEN-CAPS          (②) the REAL land-steward sweep on 16 cellless merges: 12 auto-cells (generator-caps.yaml per_day) · 3 over
//                          the cap → the OP «no cell» line · 1 same-shape merge cited on the open auto-cell · the REAL nightly edge
//                          creator with 5 failure clusters → 3 cells (max_new_cells_per_run) · 2 unrecorded (next night) · a second
//                          failure of the same invariant ⊕ code path joins its cluster (no extra cell)
// Engines: legacy = the v2 wake / the handlers composed in TS · graph = the v3 wake (agent.yaml) / runGraph on the unit YAML.
// Expectations are independent literals (rule 11).
import { wakeButler } from '../../../judge-butler/agent.js';
import type { ButlerPorts, ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { loadButlerSmart, type ButlerSmartInput } from '../../../judge-butler/smart.js';
import { createDevReviewHandlers, loadDevReviewPolicy, postImplCheck, preImplSplit, type DevReviewLedgerRow, type DevReviewPolicy, type DevReviewPorts } from '../../../kit/dev-review/index.js';
import { runReviewUnit } from '../../../kit/dev-review/live.js';
import { DEFAULT_SIGN_POLICY } from '../../../kit/requirement-judge/sign-decision.js';
import type { BoardRequirement, CriterionDecomposition, SplitJudgment } from '../../../kit/requirement-judge/index.js';
import { sweepMainCellLinks, type MergedPr } from '../../../land-graph/main-cell-link.js';
import { loadAutoCellPolicy } from '../../../land-graph/auto-cell.js';
import { runEdgeCreatorNightly } from '../../../ux-sim/edge-creator-nightly.js';
import type { ChecklistAddInput, ChecklistItem } from '../../../release-loop/checklist.js';
import type { SimWorldEngine, SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const seeds = (s: number): number[] => [s, s + 1, s + 2, s + 3, s + 4];
const T0 = Date.parse('2026-11-30T05:30:00.000Z');
const WORDS = ['hold ledger', 'land receipt', 'seat mail', 'pool lease', 'rail watch'] as const;
const own = (id: string) => ({ declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] });

// ── the judge LLM (outside): a must and k edges; the must met by the PR row or contradicted with a verbatim clause ─────────
const split = (must: string, edges: readonly string[]): BoardRequirement[] =>
  [{ id: 'R1', text: must, classification: 'must' }, ...edges.map((t, i) => ({ id: `E${i + 1}`, text: t, classification: 'edge' as const }))];
const decomposeTo = (reqs: BoardRequirement[]) => async (): Promise<CriterionDecomposition> => ({ trusted: true, requirements: reqs } as CriterionDecomposition);
const judgeAs = (mode: 'met' | 'contradicted', clause: string) => async (input: { requirements: readonly BoardRequirement[]; evidence: ReadonlyArray<{ id: string }> }): Promise<SplitJudgment> => ({
  trusted: true, policyVersion: 'sim',
  requirements: input.requirements.map(r => r.classification === 'must'
    ? mode === 'met'
      ? { id: r.id, classification: 'must', fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'shown', gap: 'none', clause: '' }
      : { id: r.id, classification: 'must', fulfilled: false, evidenceIds: [input.evidence[0]!.id], reason: 'the PR files never touch it', gap: 'contradicted', clause }
    : { id: r.id, classification: 'edge', fulfilled: false, evidenceIds: [], reason: 'not shown', gap: 'not-shown', clause: '' }),
} as SplitJudgment);

async function perSeed(ctx: SimWorldScenarioContext, tag: string, body: (seed: number, engine: SimWorldEngine) => Promise<SimWorldScenarioOutcome | Record<string, unknown>>): Promise<SimWorldScenarioOutcome> {
  const rows: Array<Record<string, unknown>> = [];
  for (const seed of seeds(ctx.seed)) {
    const out = await body(seed >>> 0, ctx.engine);
    if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
    rows.push({ seed, ...out });
  }
  ctx.recorder.event(`no-auto-paper-cells:${tag}`, { engine: ctx.engine, rows });
  return { ok: true };
}

// ── NAPC-GREEN-SIGN ─────────────────────────────────────────────────────────────────────────────────────────────────────
async function greenSign(ctx: SimWorldScenarioContext, seed: number, engine: SimWorldEngine): Promise<SimWorldScenarioOutcome | Record<string, unknown>> {
  const words = WORDS[seed % WORDS.length]!;
  const id = `NAPC-G${seed}`; const pr = 41_100 + seed; const h = (seed + 1).toString(16).repeat(40).slice(0, 40);
  const k = 1 + (seed % 3);
  const edges = Array.from({ length: k }, (_, i) => `${words} edge ${i + 1}`);
  const must = `${words} writes one ledger row`;
  const cells = new Map<string, CellIn & { status: string; evidence: string }>([[id, {
    id, title: `${id} — ${words}\n- 완료 경계 증거 명령: bun test src/napc-${seed}.test.ts`, status: 'yellow', owner: 'TC-H-1', evidence: `#${pr} merged`,
    doneCriterion: `필수: ${must} · 엣지: ${edges.join(' · ')}`, updatedAt: new Date(T0 - 3_600_000).toISOString(), updatedBy: 'TC' }]]);
  const facts = new Map<number, PrFacts>([[pr, { pr, merged: true, landedHead: h, receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 6, fail: 0 } },
    files: [`src/napc-${seed}.ts`], securityFindings: [], binding: own(id) }]]);
  const memory = fileMemory(`${ctx.universeRoot}/napc-green-${engine}-${seed}`);
  const runs: string[] = []; let e4Ok = false;
  const e4line = `E4 test 층 — runId napc-${seed} · event: checklist.evidence.run · 2026-11-30T06:31:00Z · host simhost · 칸 ${id} · 명령: bun test src/napc-${seed}.test.ts · rc 0 (evidence run · synthetic/test)`;
  const ports: ButlerPorts = {
    memory, merged: new Set([pr]),
    sign(cell, evidence, expected, a) { const c = cells.get(cell)!; if (c.status !== expected.status || c.evidence !== expected.evidence) throw new Error('snapshot moved'); Object.assign(c, { status: 'green', evidence, updatedBy: a.decidedBy }); },
    readCell: cell => cells.get(cell) ?? null, freshFacts: () => facts,
    decomposeCriterion: decomposeTo(split(must, edges)), judgeCriterion: judgeAs('met', ''),
    // the evidence run (outside): rc 1 on the first try, rc 0 later — rc 0 writes its E4 line onto THIS cell (the CLI's shape)
    runEvidence: (cell) => { runs.push(cell); if (!e4Ok) return { rc: 1, out: 'focused 1 fail' }; const c = cells.get(cell)!; c.evidence = `${c.evidence}\n${e4line}`; return { rc: 0, out: 'rc 0' }; },
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
  };
  let smart: ButlerSmartInput | null = null;
  if (engine === 'graph') { const s = loadButlerSmart(); if (!s.cfg) return fail('agent-yaml', s.errors.join(' · ')); smart = { cfg: s.cfg, l0: 'JUD' }; }
  const view = (ms: number): ButlerView => ({ now: new Date(ms), version: '0.4.1', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] });
  const r1 = await wakeButler({ view: view(T0), ports, smart });
  const c = cells.get(id)!;
  if (c.status !== 'green' || !r1.tick.signed.includes(id)) return fail('not-signed', `seed ${seed} ${engine}: ${c.status} · refused ${JSON.stringify(r1.tick.signRefused)}`);
  if (cells.size !== 1) return fail('cell-created', `seed ${seed} ${engine}: board ${JSON.stringify([...cells.keys()])} (want [${id}])`);
  const waits = c.evidence.split('\n').filter(l => l.startsWith('E4 대기 — '));
  if (JSON.stringify(waits) !== JSON.stringify(['E4 대기 — E4 실행 실패 · 판정 집사가 E4 를 스스로 돌려 이 칸에 붙인다(새 칸 없음)'])) return fail('e4-wait-line', `seed ${seed} ${engine}: ${JSON.stringify(waits)}`);
  const edgeLines = edges.filter(e => c.evidence.includes(`엣지 미확인(칸 없음): ${e}`));
  if (edgeLines.length !== k) return fail('edge-lines', `seed ${seed} ${engine}: ${edgeLines.length} of ${k} edges on the sign line · ${c.evidence}`);
  if (JSON.stringify(runs) !== JSON.stringify([id])) return fail('e4-run-before-sign', `seed ${seed} ${engine}: runs ${JSON.stringify(runs)}`);
  // 61 min later: the green cell carries «E4 대기» → the butler runs it itself · the E4 line lands on the same cell
  e4Ok = true; runs.length = 0;
  const r2 = await wakeButler({ view: view(T0 + 61 * 60_000), ports, smart });
  if (JSON.stringify(runs) !== JSON.stringify([id]) || r2.tick.e4.ok !== 1) return fail('e4-attach', `seed ${seed} ${engine}: runs ${JSON.stringify(runs)} · e4 ${JSON.stringify(r2.tick.e4)}`);
  if (!cells.get(id)!.evidence.endsWith(e4line) || cells.get(id)!.status !== 'green' || cells.size !== 1) return fail('e4-same-cell', `seed ${seed} ${engine}: ${cells.get(id)!.status} · ${cells.size} cells`);
  // once the E4 line is there nothing runs again
  runs.length = 0;
  await wakeButler({ view: view(T0 + 130 * 60_000), ports, smart });
  if (runs.length) return fail('e4-rerun', `seed ${seed} ${engine}: ${JSON.stringify(runs)}`);
  return { cells: cells.size, newCells: 0, e4Wait: waits.length, edgeLines: edgeLines.length };
}

// ── the review board (outside): one cell · comments · lines · the ledger — no door to add a cell ────────────────────────────
interface ReviewBoard { cells: Set<string>; comments: Array<{ pr: number; body: string }>; lines: Array<{ cell: string; line: string }>; ledger: DevReviewLedgerRow[] }
const reviewPorts = (b: ReviewBoard): DevReviewPorts => ({
  write: true, now: () => new Date(T0),
  writeCriterion: () => false,
  commentPr: (pr, body) => { b.comments.push({ pr, body }); return true; },
  appendEvidence: (cell, line) => { if (!b.cells.has(cell)) return false; b.lines.push({ cell, line }); return true; },
  record: (row) => { b.ledger.push(row); },
});
async function postImpl(ctx: SimWorldScenarioContext, engine: SimWorldEngine, b: ReviewBoard, policy: DevReviewPolicy, input: { cell: string; criterion: string; pr: number; head: string; facts: Record<string, unknown> },
  deps: { decompose: ReturnType<typeof decomposeTo>; judge: ReturnType<typeof judgeAs> }, tag: string): Promise<string> {
  const ports = reviewPorts(b);
  if (engine === 'legacy') {
    const r = await postImplCheck(input, { ...deps, signPolicy: DEFAULT_SIGN_POLICY, policy });
    return String((await createDevReviewHandlers({ ports, policy })['dev-review-record-post']!({ input: {}, outputs: { check: { result: r } } } as never)).outcome);
  }
  const saved = process.env.ELANOUS_STATE_DIR; process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
  try { return String((await runReviewUnit('post-impl', input, { ports, policy, root: ctx.universeRoot, runId: tag, ...deps, signPolicy: DEFAULT_SIGN_POLICY })).exit); }
  finally { if (saved === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved; }
}

// ── NAPC-REVIEW-EDGES ───────────────────────────────────────────────────────────────────────────────────────────────────
async function reviewEdges(ctx: SimWorldScenarioContext, seed: number, engine: SimWorldEngine, policy: DevReviewPolicy): Promise<SimWorldScenarioOutcome | Record<string, unknown>> {
  const words = WORDS[seed % WORDS.length]!;
  const cell = `NAPC-E${seed}`; const pr = 41_200 + seed; const head = (seed + 2).toString(16).repeat(40).slice(0, 40);
  const must = `${words} writes one ledger row`;
  const edges = [1, 2, 3, 4, 5].map(i => `${words} edge ${i}`);
  const b: ReviewBoard = { cells: new Set([cell]), comments: [], lines: [], ledger: [] };
  // pre-impl: the split is recorded — nothing is written to the board
  const pre = preImplSplit({ cell, requirements: split(must, edges) });
  const preOut = await createDevReviewHandlers({ ports: reviewPorts(b), policy })['dev-review-record-split']!({ input: {}, outputs: { 'core-edge': { result: pre } } } as never);
  if (preOut.outcome !== 'core' || b.ledger.at(-1)?.edges !== 5) return fail('pre-impl', `seed ${seed} ${engine}: ${preOut.outcome} · ${JSON.stringify(b.ledger.at(-1))}`);
  const exit = await postImpl(ctx, engine, b, policy, { cell, criterion: `필수: ${must} · 엣지: ${edges.join(' · ')}`, pr, head, facts: { merged: false, head, files: [`src/napc-${seed}.ts`], body: `칸: ${cell}` } },
    { decompose: decomposeTo(split(must, edges)), judge: judgeAs('met', '') }, `napc-edges-${seed}`);
  const want = `[post-impl@1 · PR ${pr}@${head.slice(0, 12)}] 리젝 사유: 엣지 5 (${edges.join(' / ')}) — 보안 4종·데이터 손실·돈 실결함이 아니다 · 같은 head 영수 + focused exit 0 로 충분 · 칸 만들지 않음 (판정 기준 11-22 · 11-29)`;
  if (exit !== 'rejected') return fail('post-impl-exit', `seed ${seed} ${engine}: ${exit} (want rejected)`);
  if (JSON.stringify(b.comments) !== JSON.stringify([{ pr, body: want }])) return fail('comment', `seed ${seed} ${engine}: ${JSON.stringify(b.comments)} (want one: ${want})`);
  if (b.lines.length || b.cells.size !== 1) return fail('paper', `seed ${seed} ${engine}: lines ${JSON.stringify(b.lines)} · cells ${b.cells.size}`);
  return { exit, comments: b.comments.length, lines: b.lines.length, newCells: b.cells.size - 1 };
}

// ── NAPC-REVIEW-SECURITY ────────────────────────────────────────────────────────────────────────────────────────────────
/** Per seed: a path and the class literal it must land in (security-4 · data-loss · money). */
const SEVERE: ReadonlyArray<readonly [string, string]> = [
  ['src/auth/session-refresh.ts', 'security-4'], ['src/secret/vault-read.ts', 'security-4'], ['src/release-loop/checklist-merge.ts', 'data-loss'],
  ['src/billing/topup.ts', 'money'], ['src/ssh/remote-run.ts', 'security-4'],
];
async function reviewSecurity(ctx: SimWorldScenarioContext, seed: number, engine: SimWorldEngine, policy: DevReviewPolicy): Promise<SimWorldScenarioOutcome | Record<string, unknown>> {
  const words = WORDS[seed % WORDS.length]!;
  const [path, cls] = SEVERE[seed % SEVERE.length]!;
  const must = `${words} refuses an expired token`; const clause = 'refuses an expired token';
  const out: Record<string, unknown> = {};
  for (const [kind, files] of [['severe', [path]], ['ordinary', [`src/napc-view-${seed}.ts`]]] as const) {
    const cell = `NAPC-S${seed}-${kind === 'severe' ? 'X' : 'O'}`; const pr = 41_300 + seed * 2 + (kind === 'severe' ? 0 : 1); const head = (seed + 3).toString(16).repeat(40).slice(0, 40);
    const b: ReviewBoard = { cells: new Set([cell]), comments: [], lines: [], ledger: [] };
    const exit = await postImpl(ctx, engine, b, policy, { cell, criterion: `필수: ${must}`, pr, head, facts: { merged: false, head, files: [...files], body: `칸: ${cell}` } },
      { decompose: decomposeTo(split(must, [])), judge: judgeAs('contradicted', clause) }, `napc-sec-${kind}-${seed}`);
    const tag = `[post-impl@1 · PR ${pr}@${head.slice(0, 12)}]`;
    const why = `필수 미충족 — «${clause}» · 반대 근거 PR-${pr}: the PR files never touch it`;
    if (kind === 'severe') {
      const comment = `${tag} 같은 PR 안 수리 요청 (${cls} 실결함): ${why}`;
      const line = `${tag} 판정 예측 = 거절 (${cls}) — ${why} · 같은 PR 에서 필수를 채운다`;
      if (exit !== 'fix') return fail('severe-exit', `seed ${seed} ${engine} ${path}: ${exit} (want fix)`);
      if (JSON.stringify(b.comments) !== JSON.stringify([{ pr, body: comment }])) return fail('severe-comment', `seed ${seed} ${engine}: ${JSON.stringify(b.comments)} (want ${comment})`);
      if (JSON.stringify(b.lines) !== JSON.stringify([{ cell, line }])) return fail('severe-line', `seed ${seed} ${engine}: ${JSON.stringify(b.lines)} (want ${line})`);
    } else {
      if (exit !== 'rejected') return fail('ordinary-exit', `seed ${seed} ${engine}: ${exit} (want rejected)`);
      if (b.comments.length !== 1 || !b.comments[0]!.body.startsWith(`${tag} 리젝 사유: 필수 미충족 지적 1 («${clause}» — the PR files never touch it (보안 4종·데이터 손실·돈 실결함 아님))`)) return fail('ordinary-comment', `seed ${seed} ${engine}: ${JSON.stringify(b.comments)}`);
      if (b.lines.length) return fail('ordinary-line', `seed ${seed} ${engine}: ${JSON.stringify(b.lines)} (want none)`);
    }
    if (b.cells.size !== 1) return fail('cell-created', `seed ${seed} ${engine}: ${b.cells.size}`);
    out[kind] = exit;
  }
  return { ...out, cls, newCells: 0 };
}

// ── NAPC-JUDGE-REJECTED ─────────────────────────────────────────────────────────────────────────────────────────────────
async function judgeRejected(ctx: SimWorldScenarioContext, seed: number, engine: SimWorldEngine): Promise<SimWorldScenarioOutcome | Record<string, unknown>> {
  const words = WORDS[seed % WORDS.length]!;
  const severePath = seed % 2 ? `src/release-loop/checklist-napc-${seed}.ts` : `src/billing/napc-${seed}.ts`;
  const severeCls = seed % 2 ? 'data-loss' : 'money';
  const must = `${words} refuses a stale lease`; const clause = 'refuses a stale lease';
  const out: Record<string, unknown> = { severeCls };
  for (const [kind, file] of [['ordinary', `src/napc-${seed}.ts`], ['severe', severePath]] as const) {
    const id = `NAPC-J${seed}-${kind === 'severe' ? 'X' : 'O'}`; const pr = 41_400 + seed * 2 + (kind === 'severe' ? 1 : 0); const h = (seed + 4).toString(16).repeat(40).slice(0, 40);
    const cells = new Map<string, CellIn & { status: string; evidence: string }>([[id, { id, title: id, status: 'yellow', owner: 'TC-H-2', evidence: `#${pr} merged`,
      doneCriterion: `필수: ${must}`, updatedAt: new Date(T0 - 3_600_000).toISOString(), updatedBy: 'TC' }]]);
    const facts = new Map<number, PrFacts>([[pr, { pr, merged: true, landedHead: h, receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 4, fail: 0 } },
      files: [file], securityFindings: [], binding: own(id) }]]);
    const mail: Array<{ to: string; body: string }> = [];
    const ports: ButlerPorts = {
      memory: fileMemory(`${ctx.universeRoot}/napc-judge-${engine}-${seed}-${kind}`), merged: new Set([pr]),
      sign(cell, evidence, expected, a) { const c = cells.get(cell)!; if (c.status !== expected.status || c.evidence !== expected.evidence) throw new Error('snapshot moved'); Object.assign(c, { status: 'green', evidence, updatedBy: a.decidedBy }); },
      readCell: cell => cells.get(cell) ?? null, freshFacts: () => facts,
      decomposeCriterion: decomposeTo(split(must, [])), judgeCriterion: judgeAs('contradicted', clause),
      expireHolds: () => [], post: (_k, to, body) => { mail.push({ to, body }); return mail.length; }, answerHand: () => null, escalateHand: () => null,
    };
    let smart: ButlerSmartInput | null = null;
    if (engine === 'graph') { const sm = loadButlerSmart(); if (!sm.cfg) return fail('agent-yaml', sm.errors.join(' · ')); smart = { cfg: sm.cfg, l0: 'JUD' }; }
    await wakeButler({ view: { now: new Date(T0), version: '0.4.1', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] }, ports, smart });
    const c = cells.get(id)!;
    const why = `필수 미충족 — «${clause}» · 반대 근거 PR-${pr}: the PR files never touch it`;
    if (cells.size !== 1) return fail('cell-created', `seed ${seed} ${engine} ${kind}: ${[...cells.keys()].join(',')}`);
    if (kind === 'ordinary') {
      if (c.status !== 'green') return fail('rejected-not-signed', `seed ${seed} ${engine}: ${c.status} · mail ${JSON.stringify(mail)}`);
      if (!c.evidence.includes(`리젝된 지적: «${clause}» — the PR files never touch it (보안 4종·데이터 손실·돈 실결함 아님)`) || !c.evidence.includes('리젝된 지적 1')) return fail('rejected-line', `seed ${seed} ${engine}: ${c.evidence}`);
      if (mail.some(m => m.body.includes('서명하지 않음'))) return fail('rejected-mailed', `seed ${seed} ${engine}: ${JSON.stringify(mail)}`);
    } else {
      if (c.status !== 'yellow') return fail('severe-signed', `seed ${seed} ${engine}: ${c.status}`);
      // JUD-LOOP-STANDARDS must_unmet: the must goes back to the cell owner (not a judge tab)
      const want = `[판정 집사 · 필수 반송] ${id}: 필수 1 반송: ${why}. 서명하지 않음 — 채우면 다음 틱에 다시 판정.`;
      if (mail.filter(m => m.to === 'TC-H-2').map(m => m.body).join('\n') !== want) return fail('severe-mail', `seed ${seed} ${engine}: ${JSON.stringify(mail)} (want ${want})`);
    }
    out[kind] = c.status;
  }
  return { ...out, newCells: 0 };
}

// ── NAPC-GEN-CAPS ───────────────────────────────────────────────────────────────────────────────────────────────────────
async function genCaps(ctx: SimWorldScenarioContext, seed: number, engine: SimWorldEngine): Promise<SimWorldScenarioOutcome | Record<string, unknown>> {
  const at = (m: number) => new Date(T0 - (200 - m) * 60_000).toISOString();
  const merged: MergedPr[] = Array.from({ length: 15 }, (_, i) => ({ number: 42_000 + seed * 100 + i, head: `${i}`.padEnd(40, 'b'), base: 'main', draft: false, state: 'MERGED' as const,
    title: `fix(x): napc piece ${i}`, author: 'x', files: [`src/napc-cap-${i}.ts`], body: '', headRef: `tc/napc-cap-piece-${seed}-${i}`, mergedAt: at(i) }));
  // the 16th: the same head branch slug as the first one → the same shape
  merged.push({ ...merged[0]!, number: 42_000 + seed * 100 + 50, head: 'c'.padEnd(40, 'c'), title: 'fix(x): napc piece 0 again', mergedAt: at(20) });
  let items: ChecklistItem[] = [{ id: 'BASE-GREEN-CELL', title: 'base', status: 'green', evidence: '', updatedAt: at(0), updatedBy: 'OP' } as ChecklistItem];
  const registered: ChecklistAddInput[] = []; const posts: string[] = []; const attached: string[] = [];
  const r = await sweepMainCellLinks({
    now: () => new Date(T0), stateRoot: `${ctx.universeRoot}/napc-caps-${engine}-${seed}`, lookbackMin: 300,
    listMerged: since => merged.filter(p => p.mergedAt >= since),
    checklist: () => ({ version: '0.4.1', items }),
    attach: (_v, id, n) => { attached.push(`${id} #${n}`); },
    post: (to, b) => { posts.push(`${to} ${b}`); },
    register: (_v, input) => { registered.push(input); items = [...items, { ...input, status: 'yellow', updatedAt: at(0), updatedBy: 'land-graph' } as ChecklistItem]; },
    autoCellPolicy: () => loadAutoCellPolicy(),
  });
  const sameId = registered[0]?.id ?? '?';
  const capLines = posts.filter(p => p.startsWith('OP [land-graph · no cell]')).length;
  if (registered.length !== 12) return fail('auto-cell-cap', `seed ${seed} ${engine}: ${registered.length} registered (want 12 = per_day) · ${JSON.stringify(r.counts)}`);
  if (capLines !== 3) return fail('over-cap-line', `seed ${seed} ${engine}: ${capLines} OP no-cell lines (want 3) · ${JSON.stringify(r.counts)}`);
  if (!attached.includes(`${sameId} #${42_000 + seed * 100 + 50}`)) return fail('same-shape', `seed ${seed} ${engine}: ${JSON.stringify(attached.slice(-3))} (want ${sameId} #${42_000 + seed * 100 + 50})`);
  // the nightly edge creator: 5 unlocated failures (5 clusters) ⊕ one more of the first invariant at the same code path
  const created: string[] = [];
  const evidence: Record<string, { seedInvariant: string; passed: boolean; codePath?: string }> = {};
  for (const [i, inc] of ['E1', 'E2', 'E3', 'E4', 'E6'].entries()) evidence[inc] = { seedInvariant: `napc-invariant-${seed}-${i}`, passed: false };
  evidence.E7 = { seedInvariant: `napc-invariant-${seed}-0`, passed: false, codePath: 'src/x.ts' };
  evidence.E1!.codePath = 'src/x.ts';
  const night = await runEdgeCreatorNightly({
    version: () => '0.4.1-dev.0', availableChecklistVersions: () => ['0.4.1'],
    runM2: async () => ({ runId: `napc-m2-${seed}`, status: 'failed', executedIncidentIds: Object.keys(evidence), invariantEvidence: evidence }),
    runE5: async () => ({ runId: `napc-e5-${seed}`, verdict: 'green', invariantViolations: [], interruptedStatus: 'done', resumedStatus: 'done', baselineTerminal: 'done', resumedTerminal: 'done',
      baselineStatus: 'done', baselineAppendCount: 1, baselineRepairCalls: 1, appendCount: 1, sourceReceiptPreserved: true, sourceReceiptBefore: {}, sourceReceiptAfter: {},
      repairCallsByIdempotencyKey: {}, effectsByIdempotencyKey: {}, runNodeExecutionCount: 1, declaredRunNodeExecutionLimit: 1, perRunTimeoutMs: 10 }),
    classifySeverity: () => 'S1', ensureCell: (cell) => { created.push(cell.id); return true; },
  });
  if (night.failures.length !== 6) return fail('nightly-failures', `seed ${seed} ${engine}: ${night.failures.length} (want 6)`);
  if (created.length !== 3 || night.unrecordedFailures.length !== 2) return fail('nightly-cap', `seed ${seed} ${engine}: ${created.length} cells · ${night.unrecordedFailures.length} unrecorded (want 3 · 2 — E1+E7 one cluster)`);
  return { autoCells: registered.length, overCap: capLines, sameShape: 1, nightlyCells: created.length, nightlyUnrecorded: night.unrecordedFailures.length, newCellsOverCaps: 0, newCells: 0 };
}

const withPolicy = (run: (ctx: SimWorldScenarioContext, seed: number, engine: SimWorldEngine, policy: DevReviewPolicy) => Promise<SimWorldScenarioOutcome | Record<string, unknown>>, tag: string) =>
  async (ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> => {
    const loaded = loadDevReviewPolicy();
    if (loaded.source !== 'yaml') return fail('policy-unreadable', loaded.error ?? 'dev-review.yaml not read');
    return perSeed(ctx, tag, (seed, engine) => run(ctx, seed, engine, loaded.policy));
  };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'NAPC-GREEN-SIGN', title: 'judge butler green sign with unmet edges and no E4 → 0 new cells · ONE «E4 대기» line · edges as lines · an hour later the butler attaches E4 to the same cell itself',
    run: (ctx) => perSeed(ctx, 'green-sign', (seed, engine) => greenSign(ctx, seed, engine)) },
  { id: 'NAPC-REVIEW-EDGES', title: 'review with 5 unmet edges → pre-impl core (0 cells) · post-impl rejected: ONE PR comment «리젝 사유: 엣지 5», 0 cells, 0 lines', run: withPolicy(reviewEdges, 'review-edges') },
  { id: 'NAPC-JUDGE-REJECTED', title: 'judge butler on a cited must gap: ordinary PR → green with «리젝된 지적 1» · data-loss / money PR → not green, one JUD mail · 0 cells',
    run: (ctx) => perSeed(ctx, 'judge-rejected', (seed, engine) => judgeRejected(ctx, seed, engine)) },
  { id: 'NAPC-GEN-CAPS', title: 'generator caps: 16 cellless merges → 12 auto-cells (per_day) · 3 OP lines · 1 same-shape cite · nightly 6 failures / 5 clusters → 3 cells · 2 unrecorded',
    run: (ctx) => perSeed(ctx, 'gen-caps', (seed, engine) => genCaps(ctx, seed, engine)) },
  { id: 'NAPC-REVIEW-SECURITY', title: 'cited must gap on a security-4 / data-loss / money path → fix in the same PR (one comment ⊕ one line) · on an ordinary path → rejected (comment only) · 0 cells', run: withPolicy(reviewSecurity, 'review-security') },
];
