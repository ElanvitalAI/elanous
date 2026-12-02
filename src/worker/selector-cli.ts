/**
 * CLI handler for `eln work select <cell>` — evaluates a cell's structured nature fields under
 * `graphs/policies/worker-selector.yaml` and optionally records the selection outcome and reason
 * in the cell's evidence (`선택 결과·사유를 칸 근거에`).
 */
import { writeStdoutJson } from '../cli/stdout-json.js';
import { listChecklist } from '../release-loop/checklist.js';
import { liveWorkingVersion } from '../release-loop/working-version.js';
import { WORKER_KINDS, type WorkerKind } from './contract.js';
import {
  createChecklistEvidencePort,
  loadWorkerSelectorPolicy,
  recordWorkerSelectionEvidence,
  selectionCellFromChecklistItem,
  selectWorkerForCell,
  type CellEvidencePort,
} from './selector.js';

export interface RunWorkSelectCliOpts {
  readonly version?: string;
  readonly kind?: string;
  readonly record?: boolean;
  readonly by?: string;
  readonly json?: boolean;
  readonly policyPath?: string;
  readonly evidencePort?: CellEvidencePort;
}

export async function runWorkSelectCli(cellId: string, opts: RunWorkSelectCliOpts = {}): Promise<number> {
  const loaded = loadWorkerSelectorPolicy(opts.policyPath);
  if (!loaded.policy) {
    console.error(`work select: policy invalid: ${loaded.errors.join('; ')}`);
    return 2;
  }
  const requestedKind = (opts.kind?.trim() || loaded.policy.defaults.requestedKind) as WorkerKind;
  if (!WORKER_KINDS.includes(requestedKind)) {
    console.error(`work select: invalid --kind "${requestedKind}" (${WORKER_KINDS.join('|')})`);
    return 2;
  }

  const version = opts.version?.trim() || liveWorkingVersion().version;
  const port = opts.evidencePort ?? createChecklistEvidencePort();
  const item = port.getCell(version, cellId) ?? (opts.evidencePort ? undefined : listChecklist(version).items.find((x) => x.id === cellId));
  if (!item) {
    console.error(`work select: cell "${cellId}" not found on version ${version}`);
    return 2;
  }

  const decision = selectWorkerForCell(selectionCellFromChecklistItem(item), loaded.policy, { requestedKind });
  let recorded = false;
  if (opts.record) {
    const by = opts.by?.trim() || process.env.ELANOUS_TRACK || 'work-select';
    const res = recordWorkerSelectionEvidence(port, version, cellId, decision, by, loaded.policy);
    recorded = res.updated;
  }

  if (opts.json) {
    await writeStdoutJson(`${JSON.stringify({
      version,
      cellId,
      selected: decision.selected,
      mode: decision.mode,
      requestedKind: decision.requestedKind,
      contractKind: decision.contractKind,
      sourceKind: decision.sourceKind,
      dispatchKind: decision.target.dispatchKind,
      scores: decision.scores,
      matchedTraits: decision.matchedTraits,
      hardRoutedBy: decision.hardRoutedBy,
      tieBroken: decision.tieBroken,
      reason: decision.reason,
      evidenceLine: decision.evidenceLine,
      evidenceRecorded: recorded,
    }, null, 2)}\n`);
  } else {
    console.log(`${cellId} (${version}) → ${decision.selected} [${decision.contractKind} / ${decision.sourceKind}]`);
    console.log(`  score: ta=${decision.scores.ta} hand=${decision.scores.hand}`);
    console.log(`  reason: ${decision.reason}`);
    if (opts.record) console.log(`  evidence: ${recorded ? 'recorded' : 'unchanged'} (${decision.evidenceLine})`);
  }
  return 0;
}
