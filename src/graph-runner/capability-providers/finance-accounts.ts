import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../capabilities.js';
import {
  createReadOnlyFinanceConnection,
  getFinanceAccountsStatus,
  type BrokerId,
  type FinanceAccountsDeps,
} from '../../domains/finance-accounts-read-only.js';
import { effectiveStateRoot } from '../../instance/resolve.js';

const FORBIDDEN_INPUT_SECRET_KEYS = new Set([
  'appKey',
  'appSecret',
  'app_key',
  'app_secret',
  'clientId',
  'clientSecret',
  'client_id',
  'client_secret',
  'credentials',
  'accessToken',
  'access_token',
]);

const ORDER_ACTIONS = new Set([
  'order',
  'place-order',
  'submit-order',
  'execute-order',
  'cancel-order',
  'modify-order',
  'buy',
  'sell',
]);

export function createFinanceAccountsRegistry(_root = effectiveStateRoot(), deps: FinanceAccountsDeps = {}) {
  let registry = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
    id: 'finance.accounts-read-only@1',
    input: {
      type: 'object',
      properties: {
        action: { type: 'string' },
        brokers: { type: 'array', items: { type: 'string' } },
        tradeDays: { type: 'number' },
        order: { type: 'object' },
      },
    },
    output: { type: 'object' },
  });

  const connection = createReadOnlyFinanceConnection(deps);

  registry = registerGraphCapabilityProviderDeclaration(registry, {
    id: 'finance-accounts-read-only',
    provides: ['finance.accounts-read-only@1'],
    tier: 'free',
    async invoke({ nodeInput }) {
      const input = (nodeInput && typeof nodeInput === 'object' && !Array.isArray(nodeInput)
        ? nodeInput
        : {}) as Record<string, unknown>;

      for (const key of Object.keys(input)) {
        if (FORBIDDEN_INPUT_SECRET_KEYS.has(key)) {
          return {
            ok: false,
            outcome: 'failed',
            error: 'Raw credentials must stay in the local vault and cannot enter graph input.',
          };
        }
      }

      const action = typeof input.action === 'string' ? input.action.trim().toLowerCase() : 'read';
      if (ORDER_ACTIONS.has(action) || input.order !== undefined) {
        const refusal = await connection.placeOrder(input.order ?? input);
        return {
          ok: false,
          outcome: 'failed',
          error: refusal.reason,
          result: refusal,
        };
      }

      if (action === 'status') {
        try {
          const accounts = await getFinanceAccountsStatus(deps);
          return {
            ok: true,
            outcome: 'done',
            result: { readOnly: true, accounts },
          };
        } catch (error) {
          return {
            ok: false,
            outcome: 'failed',
            error: error instanceof Error ? error.message : 'Unable to inspect account status',
          };
        }
      }

      if (action === 'read') {
        try {
          const brokers = Array.isArray(input.brokers)
            ? input.brokers.filter((b): b is BrokerId => b === 'kis' || b === 'toss')
            : undefined;
          if (Array.isArray(input.brokers) && brokers && brokers.length !== input.brokers.length) {
            return {
              ok: false,
              outcome: 'failed',
              error: 'Unsupported broker id; only kis and toss are supported.',
            };
          }
          const tradeDays = typeof input.tradeDays === 'number' ? input.tradeDays : undefined;
          const view = await connection.readHoldingsAndTrades({ brokers, tradeDays });
          return {
            ok: true,
            outcome: 'done',
            result: view,
          };
        } catch (error) {
          return {
            ok: false,
            outcome: 'failed',
            error: error instanceof Error ? error.message : 'Failed to read accounts',
          };
        }
      }

      return {
        ok: false,
        outcome: 'failed',
        error: `Unsupported action for read-only accounts: ${action}`,
      };
    },
  });

  return registry;
}
