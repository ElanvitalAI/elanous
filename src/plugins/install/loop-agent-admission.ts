/**
 * LOOP-AGENT-ADMISSION-GATE — YAML-governed admission gate invoked by `plugin add` (plugin-install.ts)
 * before registering any loop-agent plugin.
 *
 * Five criteria (all numbers live in graphs/policies/loop-agent-admission.yaml):
 *   1. KPI changes behavior (kpis declared + bound to actions/body routing/breach handling).
 *   2. Selectable actions >= min_actions (2).
 *   3. Lessons feed into the next action (learn-knowhow / reflect + plan / fallback / knowhow memory).
 *   4. Four-index overlap (RDB · BM25 · hashed-ngram cosine · ontology) === 0 against other existing units.
 *   5. Evidence that a plain kit/graph cannot perform the job (supervises graph family or supervisor authority / beyond_kit_graph proof).
 *
 * Fail-closed on unreadable policy, empty/invalid policy, criteria miss, or durable audit write failure.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadOntology, metaStrip, type Ontology } from '../../kit/supervisor-index/index.js';
import { bundledAgentDir, manifestLoopAgents } from './loop-agents.js';

export interface AdmissionPolicy {
  readonly schema: 1;
  readonly criteria: {
    readonly requireKpiDrivesAction: boolean;
    readonly minActions: number;
    readonly requireLessonInNextAction: boolean;
    readonly maxFourIndexOverlaps: number;
    readonly requireBeyondKitGraphEvidence: boolean;
  };
  readonly overlapThresholds: {
    readonly rdb: number;
    readonly bm25: number;
    readonly cos: number;
    readonly onto: number;
  };
  readonly onReject: {
    readonly recommendation: string;
    readonly message: string;
  };
  readonly historicalCohort: {
    readonly retainedExpected: readonly string[];
    readonly demoteExpected: readonly string[];
  };
  readonly policySha256: string;
}

export const admissionPolicyPath = (repoRoot = resolve(import.meta.dir, '../../..')): string =>
  join(repoRoot, 'graphs', 'policies', 'loop-agent-admission.yaml');

export const admissionAuditPath = (stateRoot: string): string =>
  join(stateRoot, 'plugins', 'loop-agent-admission.jsonl');

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

type Dict = Record<string, unknown>;
const isObj = (v: unknown): v is Dict => !!v && typeof v === 'object' && !Array.isArray(v);
const strs = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim()) : [];

/** Strict parser: empty or malformed policy throws (fail closed). */
export function parseAdmissionPolicy(text: string): AdmissionPolicy {
  if (!text || !text.trim()) throw new Error('loop-agent admission policy: empty policy input');
  const raw = parseYaml(text) as unknown;
  if (!isObj(raw) || raw.schema !== 1) throw new Error('loop-agent admission policy: invalid schema (must be 1)');
  const c = isObj(raw.criteria) ? raw.criteria : null;
  if (!c) throw new Error('loop-agent admission policy: missing criteria');
  const bool = (obj: Dict, k: string, sec: string): boolean => {
    if (typeof obj[k] !== 'boolean') throw new Error(`loop-agent admission policy: invalid ${sec}.${k}`);
    return obj[k] as boolean;
  };
  const num = (obj: Dict, k: string, sec: string, min: number, max = Infinity): number => {
    const v = obj[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
      throw new Error(`loop-agent admission policy: invalid ${sec}.${k}`);
    }
    return v;
  };
  const ot = isObj(raw.overlap_thresholds) ? raw.overlap_thresholds : null;
  if (!ot) throw new Error('loop-agent admission policy: missing overlap_thresholds');
  const onRej = isObj(raw.on_reject) ? raw.on_reject : null;
  if (!onRej || typeof onRej.recommendation !== 'string' || !onRej.recommendation.trim() || typeof onRej.message !== 'string' || !onRej.message.trim()) {
    throw new Error('loop-agent admission policy: invalid on_reject');
  }
  const hist = isObj(raw.historical_cohort) ? raw.historical_cohort : {};
  return {
    schema: 1,
    criteria: {
      requireKpiDrivesAction: bool(c, 'require_kpi_drives_action', 'criteria'),
      minActions: Math.floor(num(c, 'min_actions', 'criteria', 1)),
      requireLessonInNextAction: bool(c, 'require_lesson_in_next_action', 'criteria'),
      maxFourIndexOverlaps: Math.floor(num(c, 'max_four_index_overlaps', 'criteria', 0)),
      requireBeyondKitGraphEvidence: bool(c, 'require_beyond_kit_graph_evidence', 'criteria'),
    },
    overlapThresholds: {
      rdb: num(ot, 'rdb', 'overlap_thresholds', 0, 1),
      bm25: num(ot, 'bm25', 'overlap_thresholds', 0, 1),
      cos: num(ot, 'cos', 'overlap_thresholds', 0, 1),
      onto: num(ot, 'onto', 'overlap_thresholds', 0, 1),
    },
    onReject: {
      recommendation: onRej.recommendation.trim(),
      message: onRej.message.trim(),
    },
    historicalCohort: {
      retainedExpected: strs(hist.retained_expected),
      demoteExpected: strs(hist.demote_expected),
    },
    policySha256: sha256(text),
  };
}

export function loadAdmissionPolicy(path = admissionPolicyPath()): AdmissionPolicy {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (e) {
    throw new Error(`loop-agent admission policy unreadable (${path}): ${e instanceof Error ? e.message : String(e)}`);
  }
  return parseAdmissionPolicy(text);
}

export interface AdmissionIndexUnit {
  readonly id: string;
  readonly targets: readonly string[];
  readonly actions: readonly string[];
  readonly kpis: readonly string[];
  readonly text: string;
}

export interface CriterionCheck {
  readonly pass: boolean;
  readonly detail: string;
}

export interface FourIndexOverlap {
  readonly unitId: string;
  readonly rdb: number;
  readonly bm25: number;
  readonly cos: number;
  readonly onto: number;
}

export interface AdmissionVerdict {
  readonly agentId: string;
  readonly allowed: boolean;
  readonly recommendation: 'admit' | 'demote-to-graph-or-kit';
  readonly failedCriteria: readonly string[];
  readonly criteria: {
    readonly kpiDrivesAction: CriterionCheck;
    readonly minActions: CriterionCheck;
    readonly lessonUsedInNextAction: CriterionCheck;
    readonly fourIndexOverlapZero: CriterionCheck;
    readonly beyondKitGraphEvidence: CriterionCheck;
  };
  readonly overlaps: readonly FourIndexOverlap[];
  readonly policySha256: string;
  readonly candidateSha256: string;
}

// ── Four-index similarity (RDB · BM25-like token overlap · hashed-ngram cosine · ontology) ───────────────────────────

function tokensOf(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9가-힣_-]+/gu, ' ').split(/\s+/).filter(t => t.length >= 2);
}

function jaccard(a: readonly string[], b: readonly string[]): number {
  const sa = new Set(a.map(s => s.toLowerCase()));
  const sb = new Set(b.map(s => s.toLowerCase()));
  if (!sa.size || !sb.size) return 0;
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  return inter / (sa.size + sb.size - inter);
}

function hashEmbed(text: string): Float64Array {
  const dim = 16384; // not-policy: fixed vector hash dimension for cosine similarity
  const v = new Float64Array(dim);
  const s = text.toLowerCase();
  for (let i = 0; i + 2 < s.length; i++) {
    let h = 2166136261;
    h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    h = Math.imul(h ^ s.charCodeAt(i + 1), 16777619);
    h = Math.imul(h ^ s.charCodeAt(i + 2), 16777619);
    v[(h >>> 0) % dim]! += 1;
  }
  let norm = 0;
  for (let i = 0; i < dim; i++) norm += v[i]! * v[i]!;
  if (norm > 0) {
    const inv = 1 / Math.sqrt(norm);
    for (let i = 0; i < dim; i++) v[i]! *= inv;
  }
  return v;
}

function cosine(a: string, b: string): number {
  const va = hashEmbed(a);
  const vb = hashEmbed(b);
  let dot = 0;
  for (let i = 0; i < va.length; i++) dot += va[i]! * vb[i]!;
  return Math.round(dot * 1000) / 1000;
}

function bm25Score(a: string, b: string): number {
  const ta = new Set(tokensOf(a));
  const tb = new Set(tokensOf(b));
  if (!ta.size || !tb.size) return 0;
  let hit = 0;
  for (const t of ta) if (tb.has(t)) hit++;
  return Math.round(((2 * hit) / (ta.size + tb.size)) * 1000) / 1000;
}

function ontoTags(text: string, map: Record<string, string[]>): string[] {
  const lower = text.toLowerCase();
  const out: string[] = [];
  for (const [concept, words] of Object.entries(map)) {
    if (words.some(w => lower.includes(w.toLowerCase()))) out.push(concept);
  }
  return out;
}

function computeFourIndexOverlap(cand: AdmissionIndexUnit, other: AdmissionIndexUnit, onto: Ontology): FourIndexOverlap {
  const rdbTarget = jaccard(cand.targets, other.targets);
  const rdbAct = jaccard(cand.actions, other.actions);
  const rdbKpi = jaccard(cand.kpis, other.kpis);
  const rdb = Math.round(((rdbTarget * 0.45) + (rdbAct * 0.35) + (rdbKpi * 0.2)) * 1000) / 1000;

  const strippedA = metaStrip(cand.text, onto, cand.id);
  const strippedB = metaStrip(other.text, onto, other.id);
  const bm25 = bm25Score(strippedA, strippedB);
  const cos = cosine(strippedA, strippedB);

  const ontoTargetA = ontoTags(cand.text, onto.targets);
  const ontoTargetB = ontoTags(other.text, onto.targets);
  const ontoActA = ontoTags(cand.text, onto.actions);
  const ontoActB = ontoTags(other.text, onto.actions);
  const ontoScore = Math.round(((jaccard(ontoTargetA, ontoTargetB) * 0.5) + (jaccard(ontoActA, ontoActB) * 0.5)) * 1000) / 1000;

  return { unitId: other.id, rdb, bm25, cos, onto: ontoScore };
}

/** Extract an index unit summary from an agent.yaml parsed object. */
export function indexUnitFromAgentDoc(agentId: string, doc: Dict): AdmissionIndexUnit {
  const card = isObj(doc.card) ? doc.card : {};
  const manifest = isObj(doc.manifest) ? doc.manifest : {};
  const provides = isObj(manifest.provides) ? manifest.provides : {};
  const subject = typeof card.subject === 'string' ? card.subject : '';
  const targets = [
    ...subject.split(/\s+·\s+/u).map(s => s.trim()).filter(Boolean),
    ...strs(card.wake_events),
  ];
  const cardActions = strs(card.actions);
  const topActions = Array.isArray(doc.actions)
    ? doc.actions.map(a => (typeof a === 'string' ? a : isObj(a) && typeof a.id === 'string' ? a.id : '')).filter(Boolean)
    : [];
  const actions = [...new Set([...cardActions, ...topActions])];
  const kpis = [
    ...strs(provides.kpis),
    ...(Array.isArray(doc.kpis) ? doc.kpis.map(k => (typeof k === 'string' ? k : isObj(k) && typeof k.name === 'string' ? k.name : '')).filter(Boolean) : []),
  ];
  const uniqueKpis = [...new Set(kpis)];
  const text = [
    typeof manifest.description === 'string' ? manifest.description : '',
    typeof doc.goal === 'string' ? doc.goal : '',
    subject,
    targets.join(' '),
    actions.join(' '),
    uniqueKpis.join(' '),
  ].filter(Boolean).join('\n');
  return { id: agentId, targets, actions, kpis: uniqueKpis, text };
}

/** Collect existing loop-agents from `graphs/loop-agents` as a 4-index reference snapshot. */
export function collectRepoAdmissionIndex(repoRoot: string): AdmissionIndexUnit[] {
  const dir = join(repoRoot, 'graphs', 'loop-agents');
  if (!existsSync(dir)) return [];
  const units: AdmissionIndexUnit[] = [];
  for (const id of readdirSync(dir).sort()) {
    const file = join(dir, id, 'agent.yaml');
    if (!existsSync(file)) continue;
    try {
      const parsed = parseYaml(readFileSync(file, 'utf8'));
      if (isObj(parsed)) units.push(indexUnitFromAgentDoc(id, parsed));
    } catch { /* skip unreadable */ }
  }
  return units;
}

/** Evaluate a single candidate `agent.yaml` text against all 5 admission criteria + 4-index overlap. */
export function evaluateLoopAgentAdmission(
  agentId: string,
  agentYamlText: string,
  policy: AdmissionPolicy,
  existingUnits: readonly AdmissionIndexUnit[],
  onto: Ontology = loadOntology(),
): AdmissionVerdict {
  const candidateSha256 = sha256(agentYamlText);
  let doc: Dict = {};
  let parseErr: string | null = null;
  try {
    const parsed = parseYaml(agentYamlText);
    if (!isObj(parsed)) parseErr = 'agent.yaml is not a mapping';
    else doc = parsed;
  } catch (e) {
    parseErr = e instanceof Error ? e.message : String(e);
  }

  if (parseErr) {
    const failCheck: CriterionCheck = { pass: false, detail: `agent.yaml parse error: ${parseErr}` };
    return {
      agentId, allowed: false, recommendation: 'demote-to-graph-or-kit',
      failedCriteria: ['agent-yaml-invalid'],
      criteria: {
        kpiDrivesAction: failCheck, minActions: failCheck, lessonUsedInNextAction: failCheck,
        fourIndexOverlapZero: failCheck, beyondKitGraphEvidence: failCheck,
      },
      overlaps: [], policySha256: policy.policySha256, candidateSha256,
    };
  }

  const unit = indexUnitFromAgentDoc(agentId, doc);
  const body = isObj(doc.body) ? doc.body : {};
  const bodyNodes = Array.isArray(body.nodes) ? body.nodes.filter(isObj) : [];
  const nodeKinds = bodyNodes.map(n => (typeof n.kind === 'string' ? n.kind : '')).filter(Boolean);
  const bodyEdges = Array.isArray(body.edges) ? body.edges.filter(isObj) : [];
  const topActions = Array.isArray(doc.actions) ? doc.actions.filter(isObj) : [];
  const voice = isObj(doc.voice) ? doc.voice : {};
  const speakOn = strs(voice.speak_on);
  const memory = isObj(doc.memory) ? doc.memory : {};
  const policies = isObj(doc.policies) ? doc.policies : {};
  const admission = isObj(doc.admission) ? doc.admission : {};
  const supervises = Array.isArray(doc.supervises) ? doc.supervises.filter(Boolean) : [];
  const authority = strs(admission.supervisor_authority ?? doc.authority);

  // Criterion 1: KPI drives action (KPI declared AND linked to action serves[] or breach/routing edges or kpi-breach trigger).
  const actionServesKpi = topActions.some(a => strs(a.serves).some(k => unit.kpis.includes(k)));
  const edgeUsesOutcome = bodyEdges.some(e => {
    const m = isObj(e.map) ? e.map : {};
    return 'breach' in m || 'ok' in m || Object.keys(m).length >= 2;
  });
  const speaksOnKpi = speakOn.some(s => s.includes('kpi'));
  const explicitKpiLink = admission.kpi_drives_action === true;
  const kpiPass = !policy.criteria.requireKpiDrivesAction
    || (unit.kpis.length > 0 && (actionServesKpi || edgeUsesOutcome || speaksOnKpi || explicitKpiLink));
  const kpiDrivesAction: CriterionCheck = {
    pass: kpiPass,
    detail: kpiPass
      ? `kpis=[${unit.kpis.join(',')}] bound (${[actionServesKpi && 'actions.serves', edgeUsesOutcome && 'body.edges', speaksOnKpi && 'voice.speak_on', explicitKpiLink && 'admission'].filter(Boolean).join('+')})`
      : `kpis=${unit.kpis.length} without action/branch coupling`,
  };

  // Criterion 2: selectable actions >= min_actions (2).
  const actionsPass = unit.actions.length >= policy.criteria.minActions;
  const minActions: CriterionCheck = {
    pass: actionsPass,
    detail: `actions=${unit.actions.length} (min ${policy.criteria.minActions}) [${unit.actions.slice(0, 5).join(',')}]`,
  };

  // Criterion 3: lesson feeds back into next action.
  const hasLearnNode = nodeKinds.some(k => ['learn-knowhow', 'loop-agent.learn', 'reflect'].includes(k));
  const hasPlanOrFallback = nodeKinds.includes('plan') || topActions.some(a => typeof a.fallback === 'string' && !!a.fallback.trim());
  const hasKnowhowMemory = typeof memory.knowhow === 'string' && !!memory.knowhow.trim();
  const hasLessonPolicy = typeof policies.knowhow_promote_min === 'number' || typeof policies.lesson_repeat_min === 'number';
  const explicitLesson = admission.lesson_used_in_next_action === true;
  const lessonPass = !policy.criteria.requireLessonInNextAction
    || explicitLesson
    || ((hasLearnNode || hasKnowhowMemory) && (hasPlanOrFallback || hasLessonPolicy));
  const lessonUsedInNextAction: CriterionCheck = {
    pass: lessonPass,
    detail: lessonPass
      ? `lesson feedback wired (${[hasLearnNode && 'learn-node', hasPlanOrFallback && 'plan/fallback', hasKnowhowMemory && 'memory.knowhow', hasLessonPolicy && 'lesson-policy', explicitLesson && 'admission'].filter(Boolean).join('+')})`
      : 'missing learn→plan/fallback feedback loop',
  };

  // Criterion 4: 4-index overlap === 0 against OTHER existing units.
  const th = policy.overlapThresholds;
  const overlaps: FourIndexOverlap[] = [];
  for (const other of existingUnits) {
    if (other.id === agentId) continue;
    const score = computeFourIndexOverlap(unit, other, onto);
    const sameJob = (score.onto >= th.onto && (score.cos >= th.cos || score.bm25 >= th.bm25))
      || (score.rdb >= th.rdb && (score.cos >= th.cos || score.bm25 >= th.bm25));
    if (sameJob) overlaps.push(score);
  }
  const overlapPass = overlaps.length <= policy.criteria.maxFourIndexOverlaps;
  const fourIndexOverlapZero: CriterionCheck = {
    pass: overlapPass,
    detail: overlapPass
      ? `overlaps=0 across ${existingUnits.filter(u => u.id !== agentId).length} indexed units`
      : `overlaps=${overlaps.length}: ${overlaps.map(o => `${o.unitId}(rdb=${o.rdb},bm25=${o.bm25},cos=${o.cos},onto=${o.onto})`).join(', ')}`,
  };

  // Criterion 5: evidence that a plain kit/graph cannot perform the job (supervises graph family or explicit supervisor authority / beyond_kit_graph proof).
  const beyondEvidence = typeof admission.beyond_kit_graph === 'string' ? admission.beyond_kit_graph.trim() : '';
  const hasSupervises = supervises.length > 0;
  const hasAuthority = authority.length > 0;
  const beyondPass = !policy.criteria.requireBeyondKitGraphEvidence
    || hasSupervises
    || hasAuthority
    || beyondEvidence.length >= 12;
  const beyondKitGraphEvidence: CriterionCheck = {
    pass: beyondPass,
    detail: beyondPass
      ? `evidence (${[hasSupervises && `supervises:${supervises.length}`, hasAuthority && `authority:${authority.join(',')}`, beyondEvidence && 'beyond_kit_graph'].filter(Boolean).join('+')})`
      : 'no supervises graph family, supervisor authority, or beyond_kit_graph evidence',
  };

  const failedCriteria: string[] = [];
  if (!kpiDrivesAction.pass) failedCriteria.push('kpi_drives_action');
  if (!minActions.pass) failedCriteria.push('min_actions');
  if (!lessonUsedInNextAction.pass) failedCriteria.push('lesson_used_in_next_action');
  if (!fourIndexOverlapZero.pass) failedCriteria.push('four_index_overlap');
  if (!beyondKitGraphEvidence.pass) failedCriteria.push('beyond_kit_graph_evidence');

  const allowed = failedCriteria.length === 0;
  return {
    agentId,
    allowed,
    recommendation: allowed ? 'admit' : 'demote-to-graph-or-kit',
    failedCriteria,
    criteria: {
      kpiDrivesAction,
      minActions,
      lessonUsedInNextAction,
      fourIndexOverlapZero,
      beyondKitGraphEvidence,
    },
    overlaps,
    policySha256: policy.policySha256,
    candidateSha256,
  };
}

export interface HistoricalCandidateInput {
  readonly id: string;
  readonly agentYaml: string;
}

export interface HistoricalReevaluation {
  readonly total: number;
  readonly admitted: readonly string[];
  readonly demoted: readonly string[];
  readonly verdicts: readonly AdmissionVerdict[];
  readonly matchesExpectedCohort: boolean;
}

/** Re-evaluate a cohort (e.g., the historical 14 agents: 6 retained + 8 demote-recommended) through the admission gate. */
export function reevaluateHistoricalCohort(
  candidates: readonly HistoricalCandidateInput[],
  policy: AdmissionPolicy,
  existingUnits: readonly AdmissionIndexUnit[] = [],
  onto: Ontology = loadOntology(),
): HistoricalReevaluation {
  const verdicts = candidates.map(c => evaluateLoopAgentAdmission(c.id, c.agentYaml, policy, existingUnits, onto));
  const admitted = verdicts.filter(v => v.allowed).map(v => v.agentId).sort();
  const demoted = verdicts.filter(v => !v.allowed).map(v => v.agentId).sort();
  const expRetained = [...policy.historicalCohort.retainedExpected].sort();
  const expDemote = [...policy.historicalCohort.demoteExpected].sort();
  const matchesExpectedCohort = JSON.stringify(admitted) === JSON.stringify(expRetained)
    && JSON.stringify(demoted) === JSON.stringify(expDemote);
  return { total: verdicts.length, admitted, demoted, verdicts, matchesExpectedCohort };
}

export interface EnforceAdmissionOptions {
  readonly policyPath?: string;
  readonly existingUnits?: readonly AdmissionIndexUnit[];
  readonly writeAudit?: (path: string, line: string) => void;
}

/**
 * Production admission hook called by `installPlugin` (plugin-install.ts) for any plugin declaring `loopAgents`.
 * Throws on policy read failure, empty/invalid policy, any unmet admission criterion, or durable audit write failure.
 */
export function enforcePluginLoopAgentAdmission(
  packageRoot: string,
  stateRoot: string,
  opts: EnforceAdmissionOptions = {},
): readonly AdmissionVerdict[] {
  const agents = manifestLoopAgents(packageRoot);
  if (!agents.length) return [];

  const writeAudit = opts.writeAudit ?? ((p: string, line: string) => {
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, line);
  });
  const auditFile = admissionAuditPath(stateRoot);

  let policy: AdmissionPolicy;
  try {
    policy = loadAdmissionPolicy(opts.policyPath ?? admissionPolicyPath());
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    try { writeAudit(auditFile, `${JSON.stringify({ at: new Date().toISOString(), outcome: 'policy-error', error: msg })}\n`); } catch { /* best-effort */ }
    throw new Error(`loop-agent admission gate blocked install: ${msg}`);
  }

  const indexUnits = opts.existingUnits ?? collectRepoAdmissionIndex(resolve(import.meta.dir, '../../..'));
  const verdicts: AdmissionVerdict[] = [];

  for (const a of agents) {
    const agentFile = join(bundledAgentDir(packageRoot, a), 'agent.yaml');
    if (!existsSync(agentFile)) {
      throw new Error(`loop-agent admission gate blocked ${a.id}: bundled agent.yaml missing`);
    }
    const text = readFileSync(agentFile, 'utf8');
    const verdict = evaluateLoopAgentAdmission(a.id, text, policy, indexUnits);
    verdicts.push(verdict);

    const record = `${JSON.stringify({
      at: new Date().toISOString(),
      agentId: verdict.agentId,
      allowed: verdict.allowed,
      recommendation: verdict.recommendation,
      failedCriteria: verdict.failedCriteria,
      policySha256: verdict.policySha256,
      candidateSha256: verdict.candidateSha256,
    })}\n`;

    try {
      writeAudit(auditFile, record);
    } catch (e) {
      throw new Error(`loop-agent admission audit write failed for ${a.id}: ${e instanceof Error ? e.message : String(e)}`);
    }

    if (!verdict.allowed) {
      throw new Error(
        `${policy.onReject.message} (${a.id}: failed [${verdict.failedCriteria.join(', ')}] · recommendation=${verdict.recommendation})`,
      );
    }
  }

  return verdicts;
}
