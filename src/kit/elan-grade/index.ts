// kit/elan-grade — SUPER-ELAN-GRADE-GATE (B1 · 내부 문서 `TC-SUPER-ELAN` §3 · crown 12-17 03:0x): `grade: super` is a gate, not a
// label. An agent.yaml that declares it must carry the ELAN-V2 contract that makes a super Elan act and be checked by machine:
//   G1 `v2:` block · G2 v2.kpi.target_ref (a KPI-tree node) · G3 v2.actors.doors ≥ 1 (a door the Elan runs itself) · G4 v2.succession ≥ 1
//   (who holds the duty when the body stops) · G5 v2.brain.tier · G6 v2.perception.required_inputs ≥ 1 with max_age_min (inputs read, aged)
//   · G7 every kpis[] row has a target (machine verify on the KPI, never prose).
// Missing any = the lint refuses the file (the agent does not start as a super Elan · the sim `refused` event) — an agent without
// `grade:` keeps the legacy `authority:` meaning and is graded «observer» for the B9 audit table (gradeOf).
//
// 세 얼굴: 관측 = lint errors «grade super refused: G… missing» ⊕ gradeOf for the audit table / 판단 근거 = this G1–G7 list (ELAN-V2
//   V1·V5·V7·V8 subset — the full kernel is ELAN-V2-LINT-KERNEL) / 수복과 인계 = the file's owner adds the missing block · the
//   refusal names each gap.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseCouncilPolicy } from '../pipeline-council/index.js';
import { foldBoard, type KpiNode } from '../../coordination/board.js';
import { computePressure } from '../../coordination/pressure.js';
import { factsFromDoctor, REPO } from '../../coordination/terrain-live.js';

/** Resolve the same declared stages and node IDs used by the live board, without requiring live measurements.
 * An unreadable or invalid policy is unknown, never evidence that a reference exists. */
export function kpiTreeNodeIds(policyPath = join(REPO, 'graphs/policies/pipeline-council.yaml')): Set<string> | null {
  try {
    const { policy } = parseCouncilPolicy(parse(readFileSync(policyPath, 'utf8')));
    if (!policy) return null;
    const pressure = computePressure({ target: { landsPerHour: 1, source: 'standing' }, order: policy.stages.map(s => s.id),
      facts: factsFromDoctor({}), owners: {}, dueMin: policy.meeting.due_min, now: new Date(0), supplier: 'GUARDIAN' });
    const board = foldBoard({ at: new Date(0).toISOString(), windowMin: 1, supplier: 'GUARDIAN', sources: [], terrain: null, pressure,
      stageSlots: null, desk: null, leases: null, spot: null, laneRooms: null, hostLedger: null, registry: null, rx: null, bodies: null, kpi: null });
    const ids = new Set<string>();
    const visit = (node: KpiNode) => { ids.add(node.id); node.children.forEach(visit); };
    visit(board.kpi);
    return ids;
  } catch { return null; }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v: unknown): boolean => typeof v === 'string' && v.trim().length > 0;
/** r1b m2: a number passing `pos`, or a `$policies.<name>` reference that resolves to one in this file's `policies:` — null · an
 *  unresolved reference · prose never count. (A `{ fact, default }` policy counts by its default.) */
const resolvedIn = (policies: unknown, pos: (n: unknown) => boolean) => (v: unknown): boolean => {
  if (pos(v)) return true;
  const m = typeof v === 'string' ? /^\$policies\.([A-Za-z_]\w*)$/u.exec(v.trim()) : null;
  if (!m || !isObj(policies)) return false;
  const p = policies[m[1]!];
  return pos(p) || (isObj(p) && pos(p.default));
};

export type ElanGrade = 'super' | 'observer';

/** The gaps a `grade: super` file has (empty = passes). Pure on the raw YAML object. */
export function superGradeGaps(j: Readonly<Record<string, unknown>>): string[] {
  const gaps: string[] = [];
  // an input age must be a positive window · a KPI target any finite number (at_most 0 is a real target)
  const numOrRef = resolvedIn(j.policies, n => typeof n === 'number' && Number.isFinite(n) && n > 0);
  const target = resolvedIn(j.policies, n => typeof n === 'number' && Number.isFinite(n));
  const v2 = j.v2;
  if (!isObj(v2)) return ['G1 v2: block'];
  const ref = isObj(v2.kpi) && typeof v2.kpi.target_ref === 'string' ? /^kpi-tree:(\S+)$/u.exec(v2.kpi.target_ref) : null;
  if (!ref || !kpiTreeNodeIds()?.has(ref[1]!)) gaps.push('G2 v2.kpi.target_ref');
  const doors = isObj(v2.actors) && Array.isArray(v2.actors.doors) ? v2.actors.doors.filter(d => isObj(d) && nonEmpty(d.id)) : [];
  if (!doors.length) gaps.push('G3 v2.actors.doors ≥ 1');
  if (!Array.isArray(v2.succession) || !v2.succession.some(nonEmpty)) gaps.push('G4 v2.succession ≥ 1');
  if (!isObj(v2.brain) || !nonEmpty(v2.brain.tier)) gaps.push('G5 v2.brain.tier');
  const inputs = isObj(v2.perception) && Array.isArray(v2.perception.required_inputs) ? v2.perception.required_inputs : [];
  if (!inputs.length || !inputs.every(i => isObj(i) && nonEmpty(i.id) && numOrRef(i.max_age_min))) gaps.push('G6 v2.perception.required_inputs (id · max_age_min)');
  const kpis = Array.isArray(j.kpis) ? j.kpis : [];
  if (!kpis.length || !kpis.every(k => isObj(k) && (target(k.at_most) || target(k.at_least)))) gaps.push('G7 kpis[] with a target each');
  return gaps;
}

/** r1 (OP 12-17): the super POWERS that need the declared grade — the `authority: super` label · a door the Elan runs itself
 *  (v2.actors.doors). Using one without `grade: super` = refused (no «super by leaving the grade out»). The apex brain of the core
 *  three (OP · COS · GUARDIAN · crown 12-03) is a brain tier, not a grade — gated separately (ELAN-V2-LINT-KERNEL). */
export function superPowersUsed(j: Readonly<Record<string, unknown>>): string[] {
  const used: string[] = [];
  if (j.authority === 'super') used.push('authority: super');
  const v2 = j.v2;
  if (isObj(v2) && isObj(v2.actors) && Array.isArray(v2.actors.doors) && v2.actors.doors.length) used.push('v2.actors.doors');
  return used;
}

/** The audit grade: super only when declared AND the gate passes · everything else observer. */
export function gradeOf(j: Readonly<Record<string, unknown>>): ElanGrade {
  return j.grade === 'super' && superGradeGaps(j).length === 0 ? 'super' : 'observer';
}
