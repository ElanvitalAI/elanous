import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../capabilities.js';

/** Isolated install-to-graph fixture: no network, credentials, or external effects. */
export function createInstalledProviderRegistry() {
  const contracts = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
    id: 'fixture.echo@1', input: { type: 'object' }, output: { type: 'object' },
  });
  return registerGraphCapabilityProviderDeclaration(contracts, {
    id: 'fixture-echo', provides: ['fixture.echo@1'], tier: 'free',
    invoke: () => ({ ok: true, outcome: 'ok', result: { value: 'installed' }, evidence: { source: 'install-fixture' } }),
  });
}
