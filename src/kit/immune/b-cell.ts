import { createHash } from 'node:crypto';
import { antibodyLineage, antibodyRepairCell, ensureAntibodyRepairCell, maturationHistory, type AntibodyRepairCellBoard, type AntibodyRepairCellPolicy, type MaturationStep } from './memory-ledger.js';
import { signatureKey, type AntigenSignature, type MemoryRow } from './types.js';
import type { ChecklistAddInput } from '../../release-loop/checklist.js';

export interface AntibodyPolicy {
  apiVersion: 'elanous/immune@1';
  antibody: {
    treatments_min: number;
    window_days: number;
    maturity_max: number;
    owner: string;
    cell: string;
    files: string[];
    repair_cell?: AntibodyRepairCellPolicy;
  };
}
export interface TreatmentCase { eventId: string; signature: AntigenSignature; at: string; evidence: string }
export interface FleetGoal { id: string; goal: string; files: string[]; cell: string }
export interface AntibodyEvent { domain: string; id: string; subject: string; owner: string; slaMin: number; by: string; why: string; meta: { memory: MemoryRow } }
export interface AntibodyInput { signature: AntigenSignature; why: string; cases7d: readonly TreatmentCase[]; bMemory: readonly MemoryRow[]; now: string; policy: AntibodyPolicy }
export interface AntibodyRecipe { contract: string; files: string[]; cell: string }
/** Owner handoff when an antibody at maturity_max still recurs. */
export interface HitlBundle { status: 'hitl'; reason: 'antibody-maturity-exhausted'; key: string; previousGoalId: string; recipe: AntibodyRecipe | null; failureEvidence: TreatmentCase[]; history: MaturationStep[]; nextAction: string }
export interface AntibodyDecision { goals: FleetGoal[]; events: AntibodyEvent[]; hitlCandidate: boolean; hitl?: HitlBundle; repairCell?: ChecklistAddInput }

const CONTRACT = 'Implement and verify an effective repair, policy, or treatment recipe with focused tests and documented evidence. Preserve Treg checks.';

export function designAntibody({ signature, why, cases7d, bMemory, now, policy }: AntibodyInput): AntibodyDecision {
  const p = policy?.antibody;
  if (policy?.apiVersion !== 'elanous/immune@1' || !p || !Number.isSafeInteger(p.treatments_min) || p.treatments_min < 1 || !Number.isFinite(p.window_days) || p.window_days <= 0 || !Number.isSafeInteger(p.maturity_max) || p.maturity_max < 1 || !p.owner?.trim() || !p.cell?.trim() || !Array.isArray(p.files) || !p.files.length || p.files.some(f => typeof f !== 'string' || !f.trim())) throw new Error('Invalid antibody policy');
  const time = Date.parse(now);
  if (!Number.isFinite(time)) throw new Error('Invalid observation time');
  const key = signatureKey(signature);
  const none = (): AntibodyDecision => ({ goals: [], events: [], hitlCandidate: false });
  const { current, variantOf } = antibodyLineage(signature, bMemory);
  if (current.some(m => m.body.status === 'open')) return none();
  const latest = current.filter(m => m.body.status === 'landed').sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  const seen = new Set<string>();
  const cases = cases7d.filter(c => {
    const at = Date.parse(c.at);
    if (!c.eventId || seen.has(c.eventId) || signatureKey(c.signature) !== key || !Number.isFinite(at) || at > time || at < time - p.window_days * 86400000 || !c.evidence?.trim()) return false;
    seen.add(c.eventId); return true;
  }).sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.eventId.localeCompare(b.eventId));
  const recurrence = latest ? cases.filter(c => Date.parse(c.at) > Date.parse(latest.at)) : [];
  if (latest ? recurrence.length === 0 : cases.length < p.treatments_min) return none();
  const previousStage = latest ? Number(latest.body.stage) : -1;
  if (latest && (!Number.isSafeInteger(previousStage) || previousStage < 0)) throw new Error('Invalid antibody maturity');
  if (latest && previousStage >= p.maturity_max) {
    const hitl: HitlBundle = { status: 'hitl', reason: 'antibody-maturity-exhausted', key, previousGoalId: String(latest.body.goalId), recipe: (latest.body.recipe as AntibodyRecipe | undefined) ?? null,
      failureEvidence: recurrence, history: maturationHistory(latest), nextAction: 'Owner review: climb the lesson-to-check ladder (structure, ratchet, test) for this antigen or retire the antibody' };
    return { ...none(), hitlCandidate: true, hitl };
  }
  const stage = previousStage + 1;
  const evidence = latest ? recurrence : cases;
  const hash = createHash('sha256').update(`${key}\n${stage}`).digest('hex').slice(0, 16);
  const id = `immune-antibody-${hash}`;
  const previous = latest ? String(latest.body.goalId ?? '') : '';
  if (latest && !previous) throw new Error('Landed antibody lacks goal ID');
  const goal = `S: Repeated treatments indicate a recurring antigen: ${key}.\nC: ${why}\nQ: How can recurrence be prevented rather than repeatedly treated?\nA: Produce and verify a structural antibody.${latest ? ` Mature previous antibody ${previous}; recurrence evidence: ${JSON.stringify(evidence)}. Previous antibody recipe: ${JSON.stringify(latest.body.recipe ?? null)}.${variantOf ? ` Mutated antigen of ${variantOf}.` : ''}` : ` Treatment evidence: ${JSON.stringify(evidence)}.`}\n\nCONTRACT: ${CONTRACT}\nNo shadow mode`;
  const recipe: AntibodyRecipe = { contract: CONTRACT, files: [...p.files], cell: p.cell };
  const history: MaturationStep[] = latest ? [...maturationHistory(latest), { stage, goalId: id, previousGoalId: previous, at: now, failureEvidence: recurrence }] : [];
  const fleetGoal: FleetGoal = { id, goal, files: [...p.files], cell: p.cell };
  const memory: MemoryRow = { kind: 'b-memory', key, at: now, body: { status: 'open', stage, goalId: id, signature, recipe, history, ...(latest ? { previousGoalId: previous, recurrence } : {}), ...(variantOf ? { variantOf } : {}), evidence } };
  const repairPolicy: AntibodyRepairCellPolicy = p.repair_cell ?? { title: '항체 = 구조 수리 칸 자동', liaison_map_organ: 'GUARDIAN' };
  const repairCell = antibodyRepairCell(signature, repairPolicy);
  return { goals: [fleetGoal], events: [{ domain: `immune-${signature.zone}`, id, subject: `Antibody ${key}`, owner: p.owner, slaMin: 60, by: p.owner, why, meta: { memory } }], hitlCandidate: false, repairCell };
}

/** I/O is supplied by the caller; producing a command does not launch a fleet. */
export function writeAntibodyGoals(goals: readonly FleetGoal[], path: string, write: (path: string, data: string) => void, repairCell?: ChecklistAddInput, board?: AntibodyRepairCellBoard): string {
  if (!path.trim() || path.includes('\0')) throw new Error('Invalid goals path');
  if (repairCell && board) ensureAntibodyRepairCell(repairCell, board);
  write(path, `${JSON.stringify(goals, null, 2)}\n`);
  return `eln fleet batch --goals-file '${path.replace(/'/g, "'\\''")}'`;
}
