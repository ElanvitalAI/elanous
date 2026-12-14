// HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1: `kit:phase-guard` graph node handler (in-process · zero shell).
import { evaluatePhaseGuard, isWorldPhase, recordWorldPhaseFact } from '../../world-phase/index.js';
import type { InProcessHandlerResult } from '../in-process-registry.js';
import { asString, type KitNodeRequest } from './shared.js';

export function runPhaseGuardKitNode(req: KitNodeRequest): InProcessHandlerResult {
  const { inputs, root, normalizedAction: action } = req;
  const mode = action || 'guard';
  const stateRoot = asString(inputs.stateRoot, asString(inputs.root, root));
  const ledgerPath = asString(inputs.ledgerPath, asString(inputs.path));
  const policyPath = asString(inputs.policyPath);
  if (mode === 'write' || mode === 'publish') {
    const phase = asString(inputs.phase);
    if (!isWorldPhase(phase)) {
      return {
        ok: false,
        outcome: 'fail',
        error: `kit:phase-guard write requires valid world.phase (got '${phase}')`,
        evidence: { executor: 'kit', kit: 'phase-guard', mode },
      };
    }
    const written = recordWorldPhaseFact({
      phase,
      source: asString(inputs.source, 'release'),
      seat: asString(inputs.seat) || undefined,
      ref: asString(inputs.ref) || undefined,
      root: stateRoot || undefined,
      path: ledgerPath || undefined,
    });
    return {
      ok: written.ok,
      outcome: written.ok ? 'ok' : 'fail',
      result: { mode, ...written },
      ...(written.ok ? {} : { error: 'failed to write world.phase fact' }),
      evidence: { executor: 'kit', kit: 'phase-guard', mode, phase },
    };
  }
  const deny = Array.isArray(inputs.deny) ? inputs.deny.map(String) : [];
  const decision = evaluatePhaseGuard({
    deny,
    root: stateRoot || undefined,
    path: ledgerPath || undefined,
    policyPath: policyPath || undefined,
    graphId: asString(inputs.graphId, 'scheduled-graph'),
    runId: asString(inputs.runId, 'kit-phase-guard'),
    logToDb: inputs.logToDb !== false,
  });
  return {
    ok: true,
    outcome: decision.outcome,
    result: decision,
    evidence: {
      executor: 'kit',
      kit: 'phase-guard',
      mode: 'guard',
      phase: decision.phase,
      outcome: decision.outcome,
    },
  };
}
