// CHECKLIST-CONTRACT-AMEND (0.4.19 P1 · 대표 12-18 08:2x «등록된 칸을 바꿀 방법») — the amend options of `release checklist set`
// (--contract · --proof-universe · --proof-command · --reason) shared by BOTH entrances: the light leaf the installed `eln`
// routes `release checklist set` to (graphs/policies/cli-lazy-import.yaml route release-set) and the full release CLI.
// 12-18 root cause: CHECKLIST-PROOF-AMEND (#46837) added these options to the full CLI only — the real entry answered
// «unknown option '--contract'», so hands re-made cells with rm → add (evidence · history · lease · land link cut).
// One module = one parse, one guard and one report line for both (no drift).
import { readFileSync } from 'node:fs';
import { CliUserError } from './cli-user-error.js';
import { dropUnprovenRed, redBeforeNote } from '../kit/goal-contract/red-before.js';
import { CONTRACT_REV_FIELD, listChecklist, requireChecklistContract, type Checklist, type ChecklistStatus, type setItem } from '../release-loop/checklist.js';

type AmendPatch = Pick<Parameters<typeof setItem>[2], 'contract' | 'doneProof' | 'reason' | 'origin'>;

export interface ChecklistAmendOpts { contract?: string; proofUniverse?: string; proofCommand?: string; reason?: string }

export const CONTRACT_OPTION_HELP = '계약 개정(goal-contract@1 YAML · - = stdin) — 칸 id·근거·이력·주인·임대를 그대로 두고 계약만 바꾼다(rm → add 로 다시 만들지 말 것) · add 와 같은 principles-lint · 등록된 계약이면 --reason 필수 · 서명된(green/done) 칸은 yellow 로 되돌아간다';
export const PROOF_UNIVERSE_OPTION_HELP = '완료 증명 우주(합성 E4) — test|ops-synthetic|sim · live 는 principles-lint 예외 줄이 있어야 한다';
export const PROOF_COMMAND_OPTION_HELP = '완료 증명 명령 — 그 우주에서 완료를 재는 한 줄';
export const REASON_OPTION_HELP = '변경 사유 — 변경 이력 행에 남는다 (등록된 계약 개정엔 필수)';

/** `--contract <file>` → the parsed goal-contract@1 (the same parser `add` uses). */
export function checklistContractOpt(opts: { contract?: string }): { contract?: ReturnType<typeof requireChecklistContract> } {
  if (opts.contract === undefined) return {};
  let text: string;
  try { text = readFileSync(opts.contract === '-' ? 0 : opts.contract, 'utf8'); }
  catch (error) { throw new CliUserError(`Cannot read contract file ${opts.contract}: ${String(error)}`); }
  return { contract: requireChecklistContract(text) };
}

/** PRINCIPLES-LINT — `--proof-universe` ⊕ `--proof-command` → the cell's structured E4 proof (the cell door judges it). */
export function doneProofOpt(opts: { proofUniverse?: string; proofCommand?: string }): { universe: string; command: string } | undefined {
  if (opts.proofUniverse === undefined && opts.proofCommand === undefined) return undefined;
  const universe = opts.proofUniverse?.trim();
  if (!universe) throw new CliUserError('--proof-command 에는 --proof-universe 가 필요하다', '--proof-universe test|ops-synthetic|sim');
  return { universe, command: opts.proofCommand ?? '' };
}

export interface ChecklistAmendPlan {
  /** the setItems patch part: contract · doneProof · reason · origin (only when an amend option is present) */
  readonly patch: AmendPatch;
  readonly statusBefore?: ReadonlyMap<string, ChecklistStatus | undefined>;
}

/** Read and guard the amend options before the write: a registered contract is replaced only with a reason. */
export function prepareChecklistAmend(version: string, ids: string[], opts: ChecklistAmendOpts): ChecklistAmendPlan {
  if (opts.reason !== undefined && !opts.reason.trim()) throw new CliUserError('--reason must not be blank');
  const amends = opts.contract !== undefined || opts.proofUniverse !== undefined || opts.proofCommand !== undefined;
  if (!amends) return { patch: opts.reason?.trim() ? { reason: opts.reason.trim() } : {} };
  const rows = listChecklist(version).items;
  if (opts.contract !== undefined && !opts.reason?.trim() && ids.some((id) => rows.find((row) => row.id === id)?.contract))
    throw new CliUserError('계약 개정은 사유가 필요하다 — 등록된 계약을 바꾼다', `release checklist set ${ids.join(' ')} --contract <file> --reason "<왜 바꾸나>"`);
  if ((opts.proofUniverse !== undefined || opts.proofCommand !== undefined) && (!opts.proofUniverse?.trim() || !opts.proofCommand?.trim()))
    throw new CliUserError('Provide both --proof-universe and --proof-command.', '--proof-universe test --proof-command "bun test src/example.test.ts"');
  const given = checklistContractOpt(opts);
  // A row that asks for a red before the change needs the red that happened; the half sentence is left out, the write goes on.
  const { contract: kept, cuts } = given.contract && ids.length === 1 ? dropUnprovenRed(ids[0]!, given.contract, rows) : { contract: given.contract, cuts: [] };
  if (cuts.length) console.error(`ℹ ${redBeforeNote(ids[0]!, cuts)}`);
  const contract = kept ? { contract: kept } : given;
  // The cell's own edge and event change through one door only, which asks for a checker of another company (AMEND-ROWS-ONE-DOOR).
  const rejected = new Map<string, CliUserError>();
  if (contract.contract) for (const id of ids) {
    const old = rows.find((row) => row.id === id)?.contract;
    const moved = [old?.edges[0] && old.edges[0].case !== contract.contract.edges[0]?.case && 'first edge', old?.universe?.[0] && old.universe[0].event !== contract.contract.universe?.[0]?.event && 'first event',
      (old?.fault_without_edge ?? '') !== (contract.contract.fault_without_edge ?? '') && 'reason for having no edge'].filter(Boolean);
    if (moved.length) rejected.set(id, new CliUserError(`${id}: --contract cannot change the ${moved.join(' and the ')} of a registered cell`, `Keep both as they are here. To change them: eln release checklist rows ${id} --file <rows.json>`));
  }
  const proof = doneProofOpt(opts);
  if (rejected.size === ids.length && rejected.size) throw rejected.values().next().value!;
  if (rejected.size) {
    for (const error of rejected.values()) console.error(`❌ ${error.message}\n  ↳ ${error.hint}`);
    ids.splice(0, ids.length, ...ids.filter((id) => !rejected.has(id)));
    process.exitCode = 1;
  }
  return {
    patch: { origin: { by: 'hand', via: 'cli' } as const, ...contract, ...(proof ? { doneProof: proof } : {}), ...(opts.reason?.trim() ? { reason: opts.reason.trim() } : {}) },
    ...(opts.contract !== undefined ? { statusBefore: new Map(ids.map((id) => [id, rows.find((row) => row.id === id)?.status])) } : {}),
  };
}

/** One stderr line per amended cell: the «계약 개정 rev N · …» history row, and the reopen notice for a signed cell. */
export function reportChecklistAmend(data: Checklist, ids: readonly string[], plan: ChecklistAmendPlan, log: (line: string) => void = console.error): void {
  if (!plan.statusBefore) return;
  for (const id of ids) {
    const item = data.items.find((row) => row.id === id);
    const rev = data.history.filter((row) => row.id === id && row.field === CONTRACT_REV_FIELD).at(-1);
    if (rev?.reason && rev.at === item?.updatedAt) log(`· ${id} ${rev.reason}`);
    const before = plan.statusBefore.get(id);
    const after = item?.status;
    if ((before === 'green' || before === 'done') && after === 'yellow') log(`⚠ ${id}: 서명된 칸의 계약이 바뀌어 yellow 로 되돌렸다 — 판정국 재서명 필요`);
  }
}
