import { proofRows, sceneRef } from '../kit/goal-contract/settled.js';
import { mainReceiptForLanded } from './receipt-rules.js';
import { security4Hits, type CellIn, type PrFacts } from '../judge-butler/done-when.js';
import { deviceAsks, loadLiveProofPolicy } from '../kit/requirement-judge/live-proof.js';

const liveProofPolicy = (() => { try { return loadLiveProofPolicy(); } catch { return null; } })();

/** Decide without git or I/O; the caller supplies one observation of the desk and main. */
export function mainReceiptAsk(input: {
  readonly fact: PrFacts; readonly cells: readonly CellIn[]; readonly main: string | null | undefined;
  readonly signingCells: { has(id: string): boolean };
  readonly sent: Readonly<Record<string, string>>; readonly nowMs: number; readonly retryMs: number; readonly max: number; readonly remeasureMax: number;
  readonly jobs: readonly { readonly status: string; readonly params: Readonly<Record<string, string>>; readonly submittedAt?: string }[];
}): { main: string; scenes: string[] } | null {
  const { fact: f, cells, main, sent } = input, receipt = f.receipt, head = f.landedHead;
  const policy = liveProofPolicy;
  if (!policy) return null;
  if (!head || !receipt || receipt.head !== head || !main || !/^[0-9a-f]{40}$/u.test(main) || !f.files || f.securityFindings.length) return null; // source: #55185
  // A main receipt must be judged, not replaced while its history is missing or its read is deferred.
  if (receipt.measuredOn !== undefined || f.mainReceiptCheck) return null;
  const focused = receipt.focused;
  // A red of another stage (types, ratchets) beside good tests is read by the judge as today: it needs no measurement on main.
  const failed = receipt.mergeMainError || !focused || ('fail' in focused ? focused.fail > 0 || focused.pass <= 0 : focused.exit !== 0);
  if (!failed) return null;
  for (const c of cells) {
    const rows = c.contract ? proofRows(c.contract) : [];
    const live = c.contract?.live_proof;
    const excluded = rows.some(row => row.proof.kind === 'device') ||
      (live !== undefined && live !== 'none' && live.some(p => !policy.kinds.includes(p.kind) || policy.deviceKinds.includes(p.kind))) ||
      deviceAsks(c, policy, false).length > 0 || !!c.contract?.core.some(row => row.security4 !== 'none');
    const context = [c.id, c.title ?? '', c.doneCriterion ?? '', ...(c.contract?.core.map(row => row.claim) ?? []),
      ...(c.contract?.edges.map(row => row.case) ?? []), ...(c.contract?.universe?.map(row => row.event) ?? []),
      ...(live && live !== 'none' ? live.map(p => p.what) : []), ...f.files].join(' ');
    const check = mainReceiptForLanded({ receipt: { pr: f.pr, head, measuredOn: main, servers: ['a', 'b'] }, pr: f.pr, head, cell: c.id,
      cellContext: context, excluded, securityPaths: security4Hits(f.files) });
    if (check.accepted || check.reason !== 'main-receipt-unmeasured') return null;
  }
  const signingCells = cells.filter(c => input.signingCells.has(c.id));
  if (!signingCells.length) return null;
  const scenes = [...new Set(signingCells.flatMap(c => c.contract ? proofRows(c.contract).flatMap(row => {
    const ref = sceneRef(row.proof);
    return ref && /^[\w-]+\/[A-Z][A-Z0-9-]*$/u.test(ref) ? [ref] : [];
  }) : []))].sort();
  const prHead = `${f.pr}:${head.slice(0, 12)}`; // source: #55185
  const legacyAsks = Object.keys(sent).filter(k => k.startsWith(`remeasure:${prHead}:`));
  if (!receipt.mergeMainError && legacyAsks.length < input.remeasureMax) return null;
  const prefix = `main-receipt:${f.pr}:${head}:`;
  const asked = Object.entries(sent).filter(([key]) => key.startsWith(prefix));
  const jobs = input.jobs.filter(j => j.params.pr === String(f.pr) && !!j.params.head && head.startsWith(j.params.head) && !!j.params.on_main);
  if (jobs.some(j => j.status === 'queued' || j.status === 'running')) return null;
  const pins = new Set([...asked.map(([key]) => key.slice(prefix.length)), ...jobs.map(job => job.params.on_main!)]);
  if (pins.size >= input.max || pins.has(main)) return null;
  const last = Math.max(0, ...asked.map(([, at]) => Date.parse(at) || 0), ...jobs.map(j => Date.parse(j.submittedAt ?? '') || 0));
  if (last && input.nowMs - last < input.retryMs) return null;
  return { main, scenes };
}
