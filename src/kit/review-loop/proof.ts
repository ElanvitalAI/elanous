// One proof contract for the review door, ledger and both landing readers.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { CollectorDeps } from '../../judge-butler/collector.js';
import type { PrFacts } from '../../judge-butler/done-when.js';
import { assessSimEvidence, gitSceneSourceAt, loadSimEvidencePolicy, readSimSummaries, scenesNamed, simSceneIndex, type SceneSourceAt } from '../requirement-judge/sim-evidence.js';

/** Join only measured, landed suppliers in this view; never mutate or persist an input row. */
export function joinSceneCovers(out: Map<number, PrFacts>, d: CollectorDeps,
  run: (fn: () => void) => void = fn => fn(), check: () => void = () => {}): Map<number, PrFacts> {
  const supplies = new Map<number, SceneCover[]>();
  for (const [pr, row] of out) {
    if (!row.merged || !d.merged.has(pr) || !row.landedHead || row.carried || row.diffReadFailed || !row.body || !row.diffScenes) continue;
    for (const cover of sceneCovers(pr, row.landedHead, row.body, row.diffScenes)) {
      const group = supplies.get(cover.target) ?? [];
      group.push(cover); supplies.set(cover.target, group);
    }
  }
  for (const [target, group] of supplies) {
    const prior = out.get(target);
    if (!prior?.landedHead || prior.carried || prior.reviewCoreClear || !d.contractReview) continue;
    run(() => {
      check();
      const review = d.contractReview!(target, prior.landedHead!, group);
      check();
      if (review.reviewCoreClear) {
        const { reviewSceneAbsent: _absent, ...facts } = prior;
        out.set(target, { ...facts, ...review });
      }
    });
  }
  return out;
}

export interface ReviewFinding {
  readonly text: string;
  readonly class: 'core' | 'edge';
  readonly scene?: string;
  readonly fixed?: true;
}

export interface EdgeRecipe {
  readonly finding: string;
  readonly scene: string;
  readonly owner: string;
}
export interface ReviewProof {
  readonly coreProofs?: readonly { id: string; proof: import('../goal-contract/index.js').GoalProof; passed: boolean }[];
  readonly findings?: readonly ReviewFinding[];
  readonly invalidFindings?: true;
  readonly coreClear?: true;
  readonly securityClear?: true;
  readonly edgeRecipes?: readonly EdgeRecipe[];
}

export function readReviewProof(row: Record<string, unknown>): ReviewProof {
  const classified = Array.isArray(row.findings) && (row.findings.length === 0 ||
    row.findings.some(f => f && typeof f === 'object' && 'class' in f));
  if (!classified && !('coreClear' in row || 'securityClear' in row)) return {};
  const valid = row.invalidFindings !== true && Array.isArray(row.findings) && row.findings.every(f => f && typeof f.text === 'string'
    && (f.class === 'core' || f.class === 'edge'));
  return {
    ...(Array.isArray(row.coreProofs) ? { coreProofs: row.coreProofs } : {}),
    findings: valid ? row.findings as ReviewFinding[] : [],
    ...(!valid ? { invalidFindings: true } : {}),
    ...(valid && row.coreClear === true ? { coreClear: true } : {}),
    ...(valid && row.securityClear === true ? { securityClear: true } : {}),
    ...(Array.isArray(row.edgeRecipes) ? {
      edgeRecipes: row.edgeRecipes.filter((r): r is EdgeRecipe => r && typeof r.finding === 'string'
        && typeof r.scene === 'string' && typeof r.owner === 'string'),
    } : {}),
  };
}

/** REVIEW-BLOCKS-ONLY-REAL-HARM: a non-blocking finding that says the new work is not done (acceptance unmet · not wired). It lands, but the
 *  cell it belongs to is not signed while such a finding is open. */
export const UNFINISHED_MARK = '새 기능 미완:';
/** REVIEW-WEAK-PROOF-HOLDS-CELL (DIRECTOR 12-23 14:3x): the proof of a claim proves nothing (it goes around the real path or writes its own
 *  expected value). That stops no landing, but a cell signed on it would be a false green. */
export const WEAK_PROOF_MARK = '증명 부족:';
export const cellHoldMark = (text: string): string | undefined => [UNFINISHED_MARK, WEAK_PROOF_MARK].find(mark => text.trimStart().startsWith(mark));
/** Lands, but holds the signature of its cell: either mark. */
export const isUnfinished = (f: Pick<ReviewFinding, 'text' | 'fixed'>): boolean => f.fixed !== true && cellHoldMark(f.text) !== undefined;

export const openCore = (proof: ReviewProof): readonly ReviewFinding[] =>
  (proof.findings ?? []).filter(f => f.class === 'core' && f.fixed !== true);

export type ScenePass = (scene: string) => boolean;

/** `sourceAt` = JUDGE-RULE-NO-INJECTED-RESULT: the scene source at the reviewed head (default: the HQ repo blob). */
export function reviewScenePass(pr: number, head: string, summaries?: ReturnType<typeof readSimSummaries>, index?: ReadonlyMap<string, string>,
  sourceAt?: SceneSourceAt, requireWorld = false): ScenePass {
  return ref => {
    const slash = ref.indexOf('/');
    const scene = ref.slice(slash + 1);
    summaries ??= readSimSummaries();
    // The review supervisor can be on main while the reviewed head introduces the scene.
    // The sim runner writes its registered scene and source checkout into the summary.
    const observed = summaries.find(s => s.summary.sourceHead === head
      && s.summary.scenarios.some(r => r.scenario === scene));
    const registered = index ??= simSceneIndex();
    const world = registered.get(scene) ?? observed?.summary.scenarios.find(r => r.scenario === scene)?.world;
    if (!world || (slash >= 0 && ref.slice(0, slash) !== world)) return false;
    const requiredScenes = slash >= 0 ? [ref] : requireWorld ? [`${world}/${scene}`] : undefined;
    const result = assessSimEvidence({ cellId: '', criterion: '', e4Line: null, prs: [{ pr, head, scenes: [scene] }],
      ...(requiredScenes ? { requiredScenes } : {}) },
      { summaries: summaries.filter(s => !s.summary.sourceHead || s.summary.sourceHead === head), index: new Map([[scene, world]]),
        // deferred: the HQ repo path lives with the release loop (a static import would load the land graph here)
        sourceAt: sourceAt ??= gitSceneSourceAt((require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js')).HQ_REPO_DIR) });
    return result.need === 'met' && result.rows.some(r => r.id === `SIM-${scene}`);
  };
}

export function coreProofSettled(proof: ReviewProof, security: readonly unknown[], passes?: ScenePass): boolean {
  return (!proof.coreProofs || (proof.coreProofs.length > 0 && proof.coreProofs.every(p => p?.passed === true)))
    && proof.coreClear === true && proof.securityClear === true && security.length === 0
    && (proof.findings ?? []).every(f => f.class !== 'core' || (f.fixed === true && !!f.scene && passes?.(f.scene) === true));
}

/** Keep an edge-only scene addition in the original core round. */
export function addsRecipeScene(proof: ReviewProof, paths: readonly string[], delta: string): boolean {
  if (!proof.edgeRecipes?.length || !paths.length) return false;
  const policy = loadSimEvidencePolicy();
  if (paths.some(path => !policy.scenePaths.some(prefix => path.startsWith(prefix)))) return false;
  const scenes = new Map(proof.edgeRecipes.map(recipe => [recipe.scene, '']));
  const added = delta.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++')).join('\n');
  return scenesNamed(added, scenes).length > 0;
}

export function edgeRecipes(findings: readonly ReviewFinding[], owner: string): EdgeRecipe[] {
  const policy = parse(readFileSync(new URL('../../../graphs/policies/review-core-edge.yaml', import.meta.url), 'utf8')) as {
    edge_recipe: { fallback_scene: string };
  };
  return findings.filter(f => f.class === 'edge' && !f.fixed).map(f => ({
    finding: f.text,
    scene: f.scene ?? policy.edge_recipe.fallback_scene.replace('{finding}', createHash('sha256').update(f.text).digest('hex')),
    owner,
  }));
}

export const SECURITY4 = ['secret', 'auth', 'injection', 'sandbox'];

/** TRAIN-REVIEW-HOLD-LEGACY-SECURITY (12-06 P0): the security-4 findings of one legacy review projection file
 *  (`review-results/pr-N-<head12>.json`) — the ONE reader of that file's security axis (the land graph's Terra port and the review
 *  admission's index both read it here). The writer (pr-reviewer) omits an empty `securityFindings`, so an absent key on a
 *  completed review = 0 findings — the land graph read it so; the admission index read «unknown» and a non-security FAIL held. */
export function legacyReviewSecurity(j: Record<string, unknown>): string[] {
  const sec: string[] = [];
  if (typeof j.securityClass === 'string' && j.securityClass) sec.push(`class:${j.securityClass}`);
  for (const x of Array.isArray(j.securityFindings) ? j.securityFindings : []) {
    const o = x && typeof x === 'object' ? x as Record<string, unknown> : {};
    sec.push(`${String(o.securityClass ?? o.kind ?? 'security')}:${String(o.text ?? x).slice(0, 60)}`);
  }
  for (const x of Array.isArray(j.findings) ? j.findings as Array<Record<string, unknown>> : []) {
    if (x && SECURITY4.includes(String(x.category ?? '').toLowerCase()) && !x.disposition) sec.push(`${String(x.category)}:${String(x.title ?? '').slice(0, 60)}`);
  }
  return sec;
}

/** SEC4-REVIEW-PATH-ONLY (#43886 r3): the COUNTED security-4 findings of a legacy review file, or undefined when the count is unknown.
 *  An absent `securityFindings` is the writer's empty list (0 — see above); a present but non-array value (null · string · object)
 *  is a malformed file whose count nobody measured — unknown, never 0. Both the land reader and the admission index read it here. */
export function legacyReviewSecurityCount(j: Record<string, unknown>): number | undefined {
  if (j.securityFindings !== undefined && !Array.isArray(j.securityFindings)) return undefined;
  return legacyReviewSecurity(j).length;
}

export interface SceneCover {
  readonly pr: number;
  readonly head: string;
  readonly target: number;
  readonly marker: string;
  readonly scene: string;
}

/** A bare declaration is unambiguous only with one measured scene in the supplier's diff. */
export function sceneCovers(pr: number, head: string, body: string, own: readonly string[]): SceneCover[] {
  const result: SceneCover[] = [];
  for (const line of body.split(/\r?\n/)) {
    const match = line.trim().match(/^(?:- )?covers #([1-9]\d*) (r[1-9]\d* core (?:[①-⑳]|[1-9]\d*))(?: scene=([\w.-]+))?$/u);
    if (!match) continue;
    const target = Number(match[1]);
    const scene = match[3] ?? (own.length === 1 ? own[0] : undefined);
    if (target !== pr && scene && own.includes(scene)) result.push({ pr, head, target, marker: match[2]!, scene });
  }
  return result;
}

export interface CoverEvidence {
  readonly supplies: readonly SceneCover[];
  readonly passes: (cover: SceneCover) => boolean;
  readonly deltaClear: (cover: SceneCover, finding: ReviewFinding) => boolean;
}

export function coveredCore(entry: ReviewProof & { pr: number; head: string }, finding: ReviewFinding, evidence?: CoverEvidence): boolean {
  if (!evidence) return false;
  const markerOf = (f: ReviewFinding) => f.text.match(/\br\d+ core (?:[①-⑳]|\d+)(?![\p{L}\p{N}_-])/u)?.[0];
  const marker = markerOf(finding);
  if (!marker || entry.findings?.filter(f => f.class === 'core' && markerOf(f) === marker).length !== 1) return false;
  return evidence.supplies.some(c => {
    if (c.target !== entry.pr || c.pr === entry.pr || c.head === entry.head || !/^[a-f0-9]{40}$/.test(c.head)
      || c.marker !== marker || !c.scene) return false;
    try {
      const bound = finding.scene && finding.scene !== '(none)' ? finding.scene === c.scene : evidence.deltaClear(c, finding) === true;
      return bound && evidence.passes(c) === true;
    } catch { return false; }
  });
}
