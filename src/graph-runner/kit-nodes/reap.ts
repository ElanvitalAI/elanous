// HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1: `kit:reap` graph node handler (in-process · zero shell).
import { planReap, readLocalRegistry, reaperAuditPath, reapWithReceipt, type Proc } from '../../kit/reap/index.js';
import type { InProcessHandlerResult } from '../in-process-registry.js';
import { asString, type KitNodeRequest } from './shared.js';

export function runReapKitNode(req: KitNodeRequest): InProcessHandlerResult {
  const { inputs, root } = req;
  const host = asString(inputs.host, 'sim-host');
  const stateRoot = asString(inputs.stateRoot, root);
  const procs = Array.isArray(inputs.procs) ? (inputs.procs as Proc[]) : [];
  const selfPid = typeof inputs.selfPid === 'number' ? inputs.selfPid : process.pid;
  const nowMs = typeof inputs.nowMs === 'number' ? inputs.nowMs : Date.now();
  const dryRun = inputs.dryRun !== false;
  const registry = readLocalRegistry(stateRoot);
  const self = new Set<number>([selfPid]);
  const candidates = planReap(procs, registry, nowMs, { self });
  if (dryRun) {
    return {
      ok: true,
      outcome: 'ok',
      result: { host, dryRun: true, candidateCount: candidates.length, candidates },
      evidence: { executor: 'kit', kit: 'reap', dryRun: true },
    };
  }
  const res = reapWithReceipt({
    host,
    stateRoot,
    by: asString(inputs.by, 'kit:reap'),
    procs,
    registry,
    nowMs,
    self,
  }, {
    kill: (_h, list) => ({ killed: list.map((c) => c.pid), skipped: [] }),
  });
  return {
    ok: true,
    outcome: 'ok',
    result: {
      host,
      dryRun: false,
      candidateCount: res.planned.length,
      killed: res.killed,
      skipped: res.skipped,
      alreadyReaped: res.alreadyReaped,
      auditPath: reaperAuditPath(stateRoot),
    },
    evidence: { executor: 'kit', kit: 'reap', dryRun: false },
  };
}
