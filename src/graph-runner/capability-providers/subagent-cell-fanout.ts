import { runSubagentCellFanout, type CellFanoutPorts } from '../../worker/subagent-cell-fanout.js';
import { registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityRegistry, type GraphCapabilityProvider } from '../capabilities.js';

/** One cell enters; only a verified, snapshot-bound patch leaves. Admission/share belongs to the fleet scheduler. */
export function createSubagentCellFanoutProvider(ports?: () => CellFanoutPorts): GraphCapabilityProvider {
  return async context => {
    const raw = (context.nodeInput ?? context.input ?? {}) as Record<string, unknown>;
    const strings = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(x => typeof x === 'string' && x.trim());
    if (typeof raw.goal !== 'string' || !raw.goal.trim() || !strings(raw.files))
      return { ok: false, outcome: 'blocked', error: 'cell fanout requires goal and files' };
    try {
      const input = { goal: raw.goal, files: raw.files };
      let result;
      if (ports) result = await runSubagentCellFanout(input, ports());
      else {
        if (typeof raw.workdir !== 'string' || !strings(raw.tests))
          return { ok: false, outcome: 'blocked', error: 'live cell fanout requires workdir and focused tests' };
        const { runLiveSubagentCellFanout } = await import('../../worker/subagent-cell-live.js');
        result = await runLiveSubagentCellFanout({ ...input, workdir: raw.workdir, tests: raw.tests }, { signal: context.signal });
      }
      return { ok: true, outcome: result.status, result,
        evidence: { handler: 'subagent-cell-fanout', events: result.events } };
    } catch (e) { return { ok: false, outcome: 'blocked', error: String(e) }; }
  };
}

export function registerSubagentCellFanout(registry: GraphCapabilityRegistry): GraphCapabilityRegistry {
  registry = registerGraphCapabilityContract(registry, {
    id: 'subagent.cell-fanout@1',
    input: { type: 'object', required: ['goal', 'files', 'workdir', 'tests'], properties: {
      goal: { type: 'string' }, files: { type: 'array' }, workdir: { type: 'string' }, tests: { type: 'array' },
    } },
    output: { type: 'object', required: ['status', 'events'], properties: { status: { type: 'string' }, events: { type: 'array' }, patch: { type: 'string' } } },
  });
  return registerGraphCapabilityProviderDeclaration(registry, {
    id: 'subagent-cell-fanout', provides: ['subagent.cell-fanout@1'], tier: 'free', invoke: createSubagentCellFanoutProvider(),
  });
}
