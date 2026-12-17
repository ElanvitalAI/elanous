// SIM-WORLD supervisors · GOAL-CONTRACT-AT-REGISTRATION (0.4.18 P0 · 대표 12-17 06:4x · 06:5x).
// Done-when: a contractless code cell at the registration door gets a draft goal-contract@1 (from its own fields · a scene to WRITE)
// or stays out with «needs-contract: <reason>»; security4 is never inferred — the writer's declaration or `unknown`; the board's
// legacy contractless cells are drafted by `contract-intake` (undo row first · reversible) and the fleet conductor names the cells
// it skips as needs-contract; once a drafted cell's PR lands, `unknown` is one input of the existing post-land security scorer.
//
// S: 12-17 06:3x — fleet conductor pickable 1 / impl 1037 · «Skipped (missing contract)» 10 · eligible 0 · 0.4.18 38 · 0.4.19 18
//    contractless yellows; BRD's cell-add row could never add a code cell (the door refused every contractless add).
// Drives the REAL store door (checklist addItem → draftContractAtDoor → cellDoor → principles-lint), the REAL intake run
// (kit/contract-intake runContractIntake ⊕ setItems), the REAL conductor admit, the REAL land decide and the REAL post-land scorer
// (land-graph scorePostLandReview ⊕ security-review.yaml weights ⊕ threshold) in an isolated config dir.
//   C1  a code cell with done-when ⊕ target path ⊕ declared security4 none → stored WITH a complete drafted contract · sim E4 · mark
//   C2  a risky cell with no security word and NO declaration → stored · security4 unknown (never `none` by guess) · pickable
//   C3  no done-when → refused core-edge-proof · the refusal names «needs-contract: no done-when» · nothing stored
//   E1  legacy contractless cells → conductor needs-contract · intake --apply --max 1: one applied (undo row first, before keeps
//       doneProof absent) · one capped · --undo restores the cell exactly · re-apply → eligible
//   E2  a drafted cell whose PR landed WITHOUT its scene stays unsettled (core ⊕ sim missing) · settled only with the scene receipt
//   U1  land: the unknown cell's PR lands carrying `unknown:contract-security4` ⊕ the receipt line · scorer: harmless diff → below the
//       policy threshold (0 FU · score kept) · a security-4 diff → at/above → 1 FU
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadCellDoorPolicy } from '../../../kit/cell-door/index.js';
import { runContractIntake } from '../../../kit/contract-intake/draft.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { admitBoardCells, cellContractOf } from '../../../kit/fleet-conductor/index.js';
import { proofKey, proofRows, settledFromContract } from '../../../kit/goal-contract/settled.js';
import { PrinciplesRefusedError } from '../../../kit/principles-lint/live.js';
import { CONTRACT_UNKNOWN_HIT, decide, planPostLandReviews, security4Hits, type Facts } from '../../../land-graph/land-graph.js';
import { checkHitsFromWhy, loadSecurityFuPolicy, scorePostLandReview } from '../../../land-graph/post-land-security-fu.js';
import * as store from '../../../release-loop/feature-store.js';
import { addItem, listChecklist, setItems } from '../../../release-loop/checklist.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const V = '9.18.0';
const hand = { by: 'hand' as const, via: 'cli' };
const NOW = Date.parse('2026-12-17T06:00:00Z');
const RECEIPT_LINE = 'security-review post-land';

export interface RegistrationResult {
  readonly drafted: string;
  readonly draftComplete: boolean;
  readonly draftProof: string;
  readonly draftMarked: boolean;
  readonly risky: string;
  readonly riskySecurity4: string;
  readonly riskyPickable: boolean;
  readonly noDone: string;
  readonly legacyBefore: string[];
  readonly applyMax1: string;
  readonly undoBefore: string;
  readonly undone: string;
  readonly reapplied: string[];
  readonly legacyAfterEligible: string[];
  readonly undoGuard: string;
  readonly landedNoScene: string;
  readonly landedWithScene: string;
  readonly landWhyCarriesHit: boolean;
  readonly queued: number;
  readonly harmless: string;
  readonly risky4: string;
  readonly stored: string[];
}

const outcome = (fn: () => unknown): string => {
  try { fn(); return 'stored'; } catch (e) {
    if (!(e instanceof PrinciplesRefusedError)) return `error ${String(e).slice(0, 200)}`;
    const m = /needs-contract: ([^(«\n]+)/u.exec(e.message);
    return `refused ${e.findings.map(f => f.rule).join(',')}${m ? ` · needs-contract: ${m[1]!.trim()}` : ''}`;
  }
};

export function runRegistrationScene(root: string): RegistrationResult {
  const old = getElanousConfigDirOverride();
  const home = join(root, 'goal-contract-at-registration');
  setElanousConfigDir(home, 'programmatic');
  try {
    const drafted = outcome(() => addItem(V, { id: 'GCR-DRAFT', title: '공급 줄 고치기 — 대상 경로: src/kit/supply-watermark/index.ts', doneCriterion: '공급 줄이 집을 수 있는 칸만 센다', priority: 'P0', origin: hand, security4: 'none' }));
    const risky = outcome(() => addItem(V, { id: 'GCR-RISKY', title: '옛 작업 폴더 비우기 — 대상 경로: src/kit/y/index.ts', doneCriterion: '정리 뒤 작업 폴더가 비어 있다', priority: 'P0', origin: hand }));
    const noDone = outcome(() => addItem(V, { id: 'GCR-NODONE', title: '완료조건 없는 칸 — 대상 경로: src/kit/x/index.ts', priority: 'P0', origin: hand }));
    // legacy cells written before the door: stored straight through the store (how the 0.4.18 38 sit on the board)
    store.mutate(V, store.releasedVersion(), V + '-dev.0', (data) => {
      for (const id of ['GCR-LEGACY', 'GCR-LEGACY2']) data.items.push({ id, title: `이월 칸 ${id} — 대상 경로: src/kit/fleet-conductor/index.ts`, status: 'yellow', priority: 'P0', doneCriterion: '지휘자가 사유를 남긴다', updatedAt: new Date(NOW).toISOString(), updatedBy: 'sim' } as never);
      return true;
    });
    const policy = loadFleetConductorPolicy();
    const board = () => listChecklist(V).items;
    const one = (id: string) => board().filter(x => x.id === id);
    const riskyCell = one('GCR-RISKY')[0];
    const legacyBefore = admitBoardCells(board().filter(x => x.id.startsWith('GCR-LEGACY')), new Set(), policy, NOW).needsContract;
    const run = (o: { cells?: string[]; apply?: boolean; undo?: boolean; max?: number }) => runContractIntake({
      version: V, items: board(), policy: loadCellDoorPolicy(), stateRoot: home, actor: 'BRD', now: new Date(NOW),
      ...(o.cells ? { cells: o.cells } : {}), apply: !!o.apply, undo: !!o.undo, max: o.max ?? 30, read: id => one(id)[0],
      set: (id, patch) => { setItems(V, [id], { ...(o.undo ? {} : { origin: { by: 'hand' as const, via: 'contract-intake' } }), ...patch, reason: 'sim' } as Parameters<typeof setItems>[2], 'BRD'); },
    });
    const a = run({ cells: ['GCR-LEGACY', 'GCR-LEGACY2'], apply: true, max: 1 });
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    const undoRows = readFileSync(join(home, 'loop-agents', 'brd', 'contract-intake.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const u = run({ cells: ['GCR-LEGACY'], undo: true });
    const afterUndo = one('GCR-LEGACY')[0];
    const re = run({ cells: ['GCR-LEGACY'], apply: true });
    // E1b: a later hand edit of a field the write touched is never clobbered (changed) · the undo of another board's row is refused
    run({ cells: ['GCR-LEGACY2'], apply: true });
    setItems(V, ['GCR-LEGACY2'], { doneCriterion: '사람이 고친 완료조건', reason: 'sim hand edit' } as Parameters<typeof setItems>[2], 'OP');
    const edited = run({ cells: ['GCR-LEGACY2'], undo: true });
    const otherBoard = runContractIntake({ version: '9.19.0', items: board(), policy: loadCellDoorPolicy(), stateRoot: home, actor: 'BRD', now: new Date(NOW), cells: ['GCR-LEGACY'], apply: false, undo: true, max: 30, read: id => one(id)[0], set: () => { throw new Error('must not write'); } });
    const legacyAfterEligible = admitBoardCells(one('GCR-LEGACY'), new Set(), policy, NOW).eligible.map(x => x.id);
    const cell = one('GCR-DRAFT')[0];
    // E2: settlement without / with the scene receipt
    const c = cell?.contract as Parameters<typeof settledFromContract>[0] | undefined;
    const clear = { reviewCoreClear: true, securityClear: true };
    const noScene = c ? settledFromContract(c, { passedProofs: new Set(), ...clear }) : null;
    const withScene = c ? settledFromContract(c, { passedProofs: new Set(proofRows(c).map(r => proofKey(r.proof))), passedUniverseRows: new Set((c.universe ?? []).map(r => r.id)), ...clear }) : null;
    // U1: the land decide (real) for the unknown cell's PR · then the post-land scorer (real · policy values)
    const scoring = loadSecurityFuPolicy();
    const facts = (files: string[]): Facts => ({
      pr: { number: 9001, head: 'c'.repeat(40), title: '[OP] GCR-RISKY — 정리', base: 'main', state: 'OPEN', draft: false, author: 'sim', files, body: '칸: GCR-RISKY' },
      receipt: { dir: root, rawDir: root, head: 'c'.repeat(40), host: 'sim', focused: ['src/kit/y/index.test.ts'] } as Facts['receipt'],
      olderReceiptHead: null, focused: { pass: 3, fail: 0 }, hold: null, security: [], landedBefore: false,
      securityReview: { advisory: true, why: 'post-land', receiptLine: RECEIPT_LINE } as Facts['securityReview'], contractUnknown: ['GCR-RISKY'],
    });
    const fu = (files: string[]): { why: string; line: string } => {
      const d = decide(facts(files));
      const hits = [...new Set([...checkHitsFromWhy(d.why), ...security4Hits(files)])];
      const score = scorePostLandReview({ securityFindings: hits }, scoring.weights);
      return { why: d.why ?? '', line: `${d.action} · score ${score} · ${score >= scoring.threshold ? 'FU 1' : 'FU 0'}` };
    };
    const harmless = fu(['src/kit/y/index.ts']);
    const risky4 = fu(['src/auth/session.ts']);
    const plan = planPostLandReviews([{ pr: 9001, head: 'c'.repeat(40), event: 'landed', mode: 'live', why: harmless.why, at: new Date(NOW).toISOString() } as never], { receiptLine: RECEIPT_LINE, nowMs: NOW, readbackMaxH: null });
    return {
      drafted, draftComplete: !!cell && !!cellContractOf(cell), draftProof: cell?.doneProof?.command ?? '-',
      draftMarked: !!cell?.source?.includes('contract-draft@1 · 만들어야 할 장면 supervisors/GCR-DRAFT(status new'),
      risky, riskySecurity4: String((riskyCell?.contract as { core?: { security4: string }[] } | undefined)?.core?.[0]?.security4 ?? '-'),
      riskyPickable: admitBoardCells(one('GCR-RISKY'), new Set(), policy, NOW).eligible.length === 1,
      noDone, legacyBefore,
      applyMax1: `applied ${a.applied.join(',')} · capped ${a.capped} · exit ${a.exitCode}`,
      undoBefore: `${undoRows.map(r => `${r.cell} ${r.phase}`).join(' → ')} · before contract ${undoRows[0]?.before?.contract} · doneProof ${undoRows[0]?.before?.doneProof} · after ${undoRows[1]?.after?.contract ? 'contract' : '-'} · after doneProof ${undoRows[1]?.after?.doneProof ? 'set' : '-'}`,
      undone: `${u.undo?.reverted.join(',')} · contract ${afterUndo?.contract === undefined ? 'absent' : 'present'} · doneProof ${afterUndo?.doneProof === undefined ? 'absent' : 'present'} · source ${afterUndo?.source === undefined ? 'absent' : 'present'}`,
      reapplied: re.applied, legacyAfterEligible,
      undoGuard: `edited ${edited.undo?.changed.join(',')} · exit ${edited.exitCode} · other board ${otherBoard.undo?.missing.join(',')} · done kept ${one('GCR-LEGACY2')[0]?.doneCriterion === '사람이 고친 완료조건'}`,
      landedNoScene: noScene ? `settled ${noScene.settled} · missing ${noScene.missing.join(',')}` : '-',
      landedWithScene: withScene ? `settled ${withScene.settled}` : '-',
      landWhyCarriesHit: harmless.why.includes(`security-4 ${CONTRACT_UNKNOWN_HIT}`) && harmless.why.includes(RECEIPT_LINE),
      queued: plan.queue.length,
      harmless: harmless.line, risky4: risky4.line,
      stored: board().map(x => x.id).sort(),
    };
  } finally {
    resetElanousConfigDir();
    if (old) setElanousConfigDir(old, 'programmatic');
  }
}

// U1 numbers follow graphs/policies/security-review.yaml (unknown 0.5 · auth 1.0 · threshold 0.6 at this PR) — the scene reads the
// policy for the verdict; these literals pin what the shipped values give.
const EXPECTED: RegistrationResult = {
  drafted: 'stored',
  draftComplete: true,
  draftProof: 'eln sim run supervisors/GCR-DRAFT --cell GCR-DRAFT',
  draftMarked: true,
  risky: 'stored',
  riskySecurity4: 'unknown',
  riskyPickable: true,
  noDone: 'refused core-edge-proof,done-proof-required · needs-contract: no done-when — the core claim is not written',
  legacyBefore: ['GCR-LEGACY', 'GCR-LEGACY2'],
  applyMax1: 'applied GCR-LEGACY · capped 1 · exit 0',
  undoBefore: 'GCR-LEGACY before → GCR-LEGACY after · before contract null · doneProof null · after contract · after doneProof set',
  undone: 'GCR-LEGACY · contract absent · doneProof absent · source absent',
  reapplied: ['GCR-LEGACY'],
  legacyAfterEligible: ['GCR-LEGACY'],
  undoGuard: 'edited GCR-LEGACY2 · exit 1 · other board GCR-LEGACY · done kept true',
  landedNoScene: 'settled false · missing core,sim,edges,universe',
  landedWithScene: 'settled true',
  landWhyCarriesHit: true,
  queued: 1,
  harmless: 'land · score 0.5 · FU 0',
  risky4: 'land · score 1 · FU 1',
  stored: ['GCR-DRAFT', 'GCR-LEGACY', 'GCR-LEGACY2', 'GCR-RISKY'],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CONTRACT-AT-REGISTRATION',
  title: 'A contractless code cell is drafted at the registration door (security4 declared or unknown · never guessed) · legacy cells drafted by a reversible intake · unknown feeds the post-land scorer',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const got = runRegistrationScene(ctx.universeRoot);
    ctx.recorder.event('goal-contract-at-registration', { ...got });
    return JSON.stringify(got) === JSON.stringify(EXPECTED)
      ? { ok: true }
      : { ok: false, reason: 'goal contract at registration', diff: `expected ${JSON.stringify(EXPECTED)} got ${JSON.stringify(got)}` };
  },
}];
