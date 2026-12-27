import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../capabilities.js';
import { recordPaperRule, reopenPaperRules } from '../../domains/finance-paper-ledger.js';
import { effectiveStateRoot } from '../../instance/resolve.js';

export function createFinancePaperRegistry(root = effectiveStateRoot()) {
  let registry = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
    id: 'finance.paper-rule@1',
    input: {
      type: 'object',
      properties: {
        rule: { type: 'object' },
        event: { type: 'object' },
        limits: { type: 'object' },
        action: { type: 'string' },
        reopen: { type: 'boolean' },
      },
    },
    output: { type: 'object' },
  });
  registry = registerGraphCapabilityProviderDeclaration(registry, {
    id: 'finance-paper-rule', provides: ['finance.paper-rule@1'], tier: 'free',
    async invoke({ nodeInput }) {
      try {
        const input = nodeInput as { rule?: unknown; event?: unknown; limits?: unknown; action?: unknown; reopen?: unknown };
        if (input.action === 'reopen' || input.reopen === true) {
          return { ok: true, outcome: 'done', result: reopenPaperRules(root) };
        }
        return { ok: true, outcome: 'done', result: recordPaperRule(root, input.rule, input.event, input.limits) };
      } catch (error) {
        return { ok: false, outcome: 'failed', error: error instanceof Error ? error.message : 'Invalid paper rule' };
      }
    },
  });
  return registry;
}
