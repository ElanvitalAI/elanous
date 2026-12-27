import { registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration, type GraphCapabilityRegistry } from '../capabilities.js';
import { runGenJob, type GenPorts } from '../gen-job.js';
import { designGenProvider, type DesignGenPorts } from '../genjob-design-provider.js';

/** Register the design job on the existing graph capability dispatch path. The host owns both ports. */
export function registerDesignGenJob(registry: GraphCapabilityRegistry, device: DesignGenPorts, ports: GenPorts,
  timing: { pollMs: number; timeoutMs: number }): GraphCapabilityRegistry {
  const contract = 'generation.design@1' as const;
  const withContract = registerGraphCapabilityContract(registry, {
    id: contract,
    input: { type: 'object', required: ['kind', 'ask'], properties: { kind: { type: 'string' }, ask: { type: 'string' }, systemId: { type: 'string' } } },
    output: { type: 'object' },
  });
  const withGenJob = registerGraphCapabilityContract(withContract, {
    id: 'gen-job.generate@1',
    input: { type: 'object', required: ['provider', 'options', 'result'], properties: { provider: { type: 'string' }, options: { type: 'object' }, result: { type: 'string' } } },
    output: { type: 'object' },
  });
  const withDesign = registerGraphCapabilityProviderDeclaration(withGenJob, {
    id: 'design', provides: [contract], tier: 'byok', preserveFailureCodes: ['DESIGN_NEEDS_SUBSCRIPTION'],
    invoke: async context => {
      const value = context.nodeInput ?? context.input;
      if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, outcome: 'failed', error: 'Design request required' };
      const input = value as Record<string, unknown>;
      const result = await runGenJob({ key: JSON.stringify([context.graphId, context.runId, context.nodeId]), input, options: {},
        providers: [designGenProvider(device)], ...timing }, ports);
      if (result.exit !== 'done') return { ok: false, outcome: 'failed', error: result.why, result };
      return { ok: true, outcome: 'done', result: { ...result, defaultTheme: input.systemId === undefined } };
    },
  });
  return registerGraphCapabilityProviderDeclaration(withDesign, {
    id: 'design-gen-job', provides: ['gen-job.generate@1'], tier: 'byok', preserveFailureCodes: ['DESIGN_NEEDS_SUBSCRIPTION'],
    invoke: async context => {
      const config = context.nodeInput as Record<string, unknown>;
      if (config.provider !== 'design' || config.result !== 'mediaRef' || !config.options || typeof config.options !== 'object' || Array.isArray(config.options)) {
        return { ok: false, outcome: 'failed', error: 'Invalid design generation configuration' };
      }
      const graphInput = context.graphInput as Record<string, unknown> | undefined;
      const input: Record<string, unknown> = { kind: 'screen', ask: graphInput?.ask, ...config.options as Record<string, unknown> };
      const result = await runGenJob({ key: JSON.stringify([context.graphId, context.runId, context.nodeId]), input, options: {},
        providers: [designGenProvider(device)], ...timing }, ports);
      if (result.exit !== 'done') return { ok: false, outcome: 'failed', error: result.why, result };
      return { ok: true, outcome: 'done', result: { ...result, defaultTheme: input.systemId === undefined } };
    },
  });
}
