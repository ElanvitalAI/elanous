import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../capabilities.js';
import { recordPaperRule } from '../../domains/finance-paper-ledger.js';
import { effectiveStateRoot } from '../../instance/resolve.js';

export function createFinancePaperRegistry(root = effectiveStateRoot()) {
  let registry = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
    id: 'finance.paper-rule@1',
    input: { type: 'object', required: ['rule', 'event'], properties: { rule: { type: 'object' }, event: { type: 'object' } } },
    output: { type: 'object' },
  });
  registry = registerGraphCapabilityProviderDeclaration(registry, {
    id: 'finance-paper-rule', provides: ['finance.paper-rule@1'], tier: 'free',
    async invoke({ nodeInput }) {
      try {
        const input = nodeInput as { rule: unknown; event: unknown };
        return { ok: true, outcome: 'done', result: recordPaperRule(root, input.rule, input.event) };
      } catch (error) {
        return { ok: false, outcome: 'failed', error: error instanceof Error ? error.message : 'Invalid paper rule' };
      }
    },
  });
  return registry;
}
