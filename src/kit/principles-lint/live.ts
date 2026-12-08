// kit/principles-lint · live host — the policy file in force, the owner verdict from the mail-door address book (no copy of
// the table), the refusal error the stores throw, and the KPI count `live_wait_cells` (judge-butler · goal 0).
import { CliUserError } from '../../cli/cli-user-error.js';
import { debug } from '../../debug/log.js';
import { readMailAddressBook } from '../mail-door/addresses.js';
import {
  hasSyntheticProof, isLiveWaitCell, lintStage, loadPrinciplesPolicy, principleFindingLine,
  type CellSubject, type OwnerAnswer, type PrincipleFinding, type PrincipleStage, type PrincipleSubject, type PrinciplesPolicy,
} from './index.js';

/** The mail-door verdict on a seat (the same rows the msg store refuses posts with). Never throws. */
export const mailDoorOwnerAnswer: OwnerAnswer = (seat) => {
  try {
    // none = nobody answers · forward = an old address (its answering party is the owner to write)
    const row = readMailAddressBook().rows.get(seat.trim().toUpperCase());
    if (!row) return null;
    return row.answer === 'forward' && row.forward ? { guide: row.guide, forward: row.forward } : { guide: row.guide };
  } catch { return null; }
};

/** A write refused at a principles door. The message is the finding line(s); the hint is the first fix line. */
export class PrinciplesRefusedError extends CliUserError {
  readonly findings: readonly PrincipleFinding[];
  constructor(findings: readonly PrincipleFinding[]) {
    super(findings.map(principleFindingLine).join('\n'), findings[0]?.fix);
    this.name = 'PrinciplesRefusedError';
    this.findings = findings;
  }
}

export interface PrincipleDoorDeps { readonly policy?: PrinciplesPolicy; readonly now?: Date; readonly ownerAnswer?: OwnerAnswer; readonly warn?: (line: string) => void }

/** Run the bundle at `stage`; refuse findings throw PrinciplesRefusedError, warn findings are printed. Returns every finding. */
export function principlesDoor(stage: PrincipleStage | readonly PrincipleStage[], subject: PrincipleSubject, deps: PrincipleDoorDeps = {}): PrincipleFinding[] {
  const policy = deps.policy ?? loadPrinciplesPolicy();
  const ctx = { now: deps.now ?? new Date(), ownerAnswer: deps.ownerAnswer ?? mailDoorOwnerAnswer };
  const stages: readonly PrincipleStage[] = typeof stage === 'string' ? [stage] : stage;
  const runs = stages.map((st) => lintStage(st, subject, policy, ctx));
  const findings = runs.flatMap((r) => r.findings);
  const policyProblems = runs[0]?.policyProblems ?? [];
  const warn = deps.warn ?? ((line: string) => console.error(`⚠ ${line}`));
  const problemLines = runs[0]?.lines.slice(0, policyProblems.length) ?? [];
  if (policyProblems.length && stages.some((st) => ['goal', 'launch', 'cell-door'].includes(st))) throw new CliUserError([...problemLines, ...findings.map(principleFindingLine)].join('\n'));
  for (const line of problemLines) warn(line);
  for (const f of findings) {
    try { debug.log('principles-lint', f.level === 'refuse' ? 'refused' : 'warned', { rule: f.rule, stage: f.stage, subject: f.subject, message: f.message }); } catch { /* observation */ }
  }
  const refused = findings.filter((f) => f.level === 'refuse');
  for (const f of findings) if (f.level === 'warn') warn(principleFindingLine(f));
  if (refused.length) throw new PrinciplesRefusedError(refused);
  return [...findings];
}

/**
 * KPI live_wait_cells (judge-butler · at most 0): open cells (yellow · red) in the live-wait class without a synthetic E4 proof
 * and without an unexpired exception row. The door refuses new ones, so a non-zero value = a bypass or a legacy cell to fix.
 */
export function liveWaitCellCount(cells: ReadonlyArray<Pick<CellSubject, 'id' | 'kind' | 'dispatchKind' | 'doneProof'> & { readonly status: string }>, policy: PrinciplesPolicy = loadPrinciplesPolicy(), now = new Date()): number {
  const rule = policy.rules.find((r) => r.check === 'live-wait-done');
  if (!rule) return 0;
  const today = now.toISOString().slice(0, 10);
  return cells.filter((c) => (c.status === 'yellow' || c.status === 'red') && isLiveWaitCell(c, rule) && !hasSyntheticProof(c, rule)
    && !policy.exceptions.some((e) => e.rule === rule.name && e.subject === c.id && e.expires >= today)).length;
}
