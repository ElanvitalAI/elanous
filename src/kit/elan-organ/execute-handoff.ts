// Observation: execute.handoff/receipt/verify/repair rows. Decision: fleet placement + checked handoff.
// Recovery: one repair on the assigned L3 body; uncertain execution failures are never replayed.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { loadHeteroBodyContract, verifyHandoffManifest, type HandoffReference } from '../hetero-body/contract.js';
import type { BodyFact, BodyKind } from '../../worker/fleet-pool.js';
import type { LiveElanEnd, LiveElanHandle, LiveElanRequest, LiveOrganDeps } from './live.js';

const policy = parse(readFileSync(new URL('../../../graphs/policies/execute-handoff.yaml', import.meta.url), 'utf8')) as {
  bodies: BodyKind[]; repair_limit: number;
};
export const executeBodies = policy.bodies.filter(kind => ['child-harness', 'pod', 'hand-tab'].includes(kind));
const repairLimit = Number.isFinite(policy.repair_limit) ? Math.max(0, Math.min(1, Math.trunc(policy.repair_limit))) : 0;
export const isExecuteMember = (req: LiveElanRequest) => req.units.some(unit => unit.verb === 'execute');

/** The transport publishes plan/result handoff@1 trees before returning their references.
 * Verification receives only a checked, in-memory L1 snapshot: no cwd, write tool or shell capability.
 * Bind this port to the capsule verifier; no transport binding means no execute side effects. */
export interface ExecuteHandoffPorts {
  plan(req: LiveElanRequest): Promise<HandoffReference>;
  verify(snapshot: { level: 'L1'; files: readonly string[]; read(path: string): string | undefined },
    signal: AbortSignal): Promise<{ ok: boolean; reason: string }>;
}
export interface ExecuteHandoffInput { plan: HandoffReference; attempt: number; repair?: string; prior?: HandoffReference }
export type ExecuteMemberOpen = (req: LiveElanRequest & { executeHandoff?: ExecuteHandoffInput }, body: BodyFact,
  signal: AbortSignal) => Promise<(Omit<LiveElanHandle, 'done'> & {
    done: Promise<LiveElanEnd & { handoff?: HandoffReference }>;
  }) | { refused: string; permanent?: boolean; busy?: boolean }>;

export async function openExecuteMember(req: LiveElanRequest, body: BodyFact, signal: AbortSignal,
  open: ExecuteMemberOpen,
  ports: ExecuteHandoffPorts | undefined, record: (row: Record<string, unknown>) => void,
): ReturnType<LiveOrganDeps['start']> {
  if (!ports) return { refused: 'Execute handoff transport/verifier port unavailable', permanent: true };
  if (!executeBodies.includes(body.kind)) return { refused: 'Execute requires an L3 body', permanent: true };
  const contract = loadHeteroBodyContract();
  const plan = await ports.plan(req);
  const checked = verifyHandoffManifest(contract, plan.artifactsDir, plan.manifestPath, plan.manifestSha256);
  if (!checked.ok || checked.outcome !== 'ready') return { refused: 'Execute plan handoff is not ready', permanent: true };
  let attempt = 0;
  const emit = (kind: string, data: Record<string, unknown>) => record({ kind: `execute.${kind}`, organ: req.organ,
    slot: req.lease, attempt, body: body.kind, ...data });
  const launch = async (repair?: string, prior?: HandoffReference) => {
    if (signal.aborted) return { refused: 'Execute cancelled', permanent: true };
    emit('handoff', { level: 'L3', plan, ...(repair !== undefined ? { repair } : {}) });
    return open({ ...req, executeHandoff: { plan, attempt, ...(repair !== undefined ? { repair, prior } : {}) } }, body, signal);
  };
  let current = await launch();
  if ('refused' in current) return current;
  const first = current;
  const failed = (reason: string): LiveElanEnd => ({ verdict: 'failed', reason, artifacts: [] });
  const done = (async (): Promise<LiveElanEnd> => {
    while (!('refused' in current)) {
      const end = await current.done;
      emit('receipt', { level: 'L3', verdict: end.verdict, handoff: end.handoff ?? null });
      if (signal.aborted) return failed('Execute cancelled');
      if (end.verdict !== 'done') return end; // An uncertain effect needs inspection, not replay.
      const ref = end.handoff;
      const result = ref && verifyHandoffManifest(contract, ref.artifactsDir, ref.manifestPath, ref.manifestSha256);
      const verdict = result?.ok && result.outcome === 'ready'
        ? await ports.verify({ level: 'L1', files: Object.freeze(result.manifest.files.map(f => f.path)),
          read: path => result.readFile(path)?.toString('utf8') }, signal)
        : { ok: false, reason: 'L3 result handoff is missing, partial or invalid' };
      emit('verify', { level: 'L1', ...verdict });
      if (signal.aborted) return failed('Execute cancelled');
      if (verdict.ok) return end;
      if (!result?.ok || result.outcome !== 'ready') return failed(`L1 verification failed: ${verdict.reason}`);
      if (attempt >= repairLimit) return failed(`L1 verification failed: ${verdict.reason}`);
      attempt++;
      emit('repair', { reason: verdict.reason });
      current = await launch(verdict.reason, ref);
    }
    return failed(current.refused);
  })();
  return { ...first, done, stop: reason => { if (!('refused' in current)) current.stop?.(reason); } };
}
