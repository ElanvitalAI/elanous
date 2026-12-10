// SIM-WORLD supervisors · VAULT-DESKTOP-PANEL (0.4.11 P0 · 12-10 FREE-SIGNUP):
// Verifies the desktop Vault pure viewmodel:
//   1) vaultRows projects inventory + catalog + health into rows with status, statusText, last4, usedBy,
//      and emits `missing` rows for unstored catalog presets;
//   2) guessPreset infers presets from key prefixes using catalog row data;
//   3) addKeyFlow walks pick-preset -> paste -> validating -> valid|invalid -> saved, passing the
//      pasted secret only to verify(value) and save(value) without storing it in state;
//   4) canary secret never appears in viewmodel JSON, error messages, or sim records.
import {
  createAddKeyFlow,
  guessPreset,
  vaultRows,
  type VaultHealthInput,
  type VaultInventoryItem,
} from '../../../../apps/desktop/src/vault-panel-model.js';
import { SERVICE_KEY_CATALOG } from '../../../setup/service-key-catalog.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'VAULT-DESKTOP-PANEL',
    title: 'VAULT-DESKTOP-PANEL: pure viewmodel rows, status/last4, Add key flow, and canary redaction',
    async run(ctx) {
      const canaryKey = `sk-ant-canary-vault-seed${ctx.seed}-9f8e7d6c-4a1b`;
      const canaryLast4 = '4a1b';

      // 1. vaultRows: inventory + catalog + health projection
      const inventory: VaultInventoryItem[] = [
        { name: 'OPENAI_API_KEY', last4: '12ab', expiresAt: null },
        { name: 'EXA_API_KEY', last4: '34cd', expiresAt: '2027-01-15T00:00:00Z' },
        { name: 'FIRECRAWL_API_KEY', last4: '56ef', expiresAt: '2026-01-01T00:00:00Z' },
        { name: 'CUSTOM_TOKEN', last4: '78gh', usedBy: ['Custom tool'] },
      ];
      const health: VaultHealthInput = {
        OPENAI_API_KEY: { status: 'valid' },
        EXA_API_KEY: { status: 'expiring', expiresAt: '2027-01-15T00:00:00Z' },
        FIRECRAWL_API_KEY: { status: 'expired' },
      };

      const rows = vaultRows(inventory, SERVICE_KEY_CATALOG, health);

      const openaiRow = rows.find((r) => r.name === 'OPENAI_API_KEY');
      if (
        !openaiRow ||
        openaiRow.presetId !== 'openai-api' ||
        openaiRow.status !== 'valid' ||
        openaiRow.statusText !== 'Valid' ||
        openaiRow.last4 !== '12ab'
      ) {
        return fail('openai-row-mismatch', `seed ${ctx.seed}: ${JSON.stringify(openaiRow)}`);
      }

      const exaRow = rows.find((r) => r.name === 'EXA_API_KEY');
      if (!exaRow || exaRow.status !== 'expiring' || exaRow.statusText !== 'Expiring soon' || exaRow.last4 !== '34cd') {
        return fail('exa-row-mismatch', `seed ${ctx.seed}: ${JSON.stringify(exaRow)}`);
      }

      const firecrawlRow = rows.find((r) => r.name === 'FIRECRAWL_API_KEY');
      if (!firecrawlRow || firecrawlRow.status !== 'expired' || firecrawlRow.statusText !== 'Expired') {
        return fail('firecrawl-row-mismatch', `seed ${ctx.seed}: ${JSON.stringify(firecrawlRow)}`);
      }

      const customRow = rows.find((r) => r.name === 'CUSTOM_TOKEN');
      if (
        !customRow ||
        customRow.status !== 'unmeasured' ||
        customRow.statusText !== 'Unmeasured' ||
        customRow.last4 !== '78gh' ||
        customRow.usedBy[0] !== 'Custom tool'
      ) {
        return fail('custom-row-mismatch', `seed ${ctx.seed}: ${JSON.stringify(customRow)}`);
      }

      const missingAnthropic = rows.find((r) => r.presetId === 'anthropic-api');
      if (!missingAnthropic || missingAnthropic.status !== 'missing' || missingAnthropic.statusText !== 'Missing' || missingAnthropic.last4 !== null) {
        return fail('missing-preset-row', `seed ${ctx.seed}: ${JSON.stringify(missingAnthropic)}`);
      }

      // 2. guessPreset from prefix
      const guessedAnt = guessPreset(canaryKey, SERVICE_KEY_CATALOG);
      if (guessedAnt !== 'anthropic-api') {
        return fail('guess-preset-anthropic', `expected anthropic-api, got ${String(guessedAnt)}`);
      }
      const guessedFc = guessPreset('fc-demo', SERVICE_KEY_CATALOG);
      if (guessedFc !== 'firecrawl') {
        return fail('guess-preset-firecrawl', `expected firecrawl, got ${String(guessedFc)}`);
      }
      const guessedUnknown = guessPreset('zzz-unknown', SERVICE_KEY_CATALOG);
      if (guessedUnknown !== null) {
        return fail('guess-preset-unknown', `expected null, got ${String(guessedUnknown)}`);
      }

      // 3. addKeyFlow state machine: invalid path redacts canary, valid path saves without storing canary
      const flow = createAddKeyFlow();
      if (flow.state.step !== 'pick-preset') {
        return fail('flow-initial-step', `expected pick-preset, got ${flow.state.step}`);
      }
      const pasteState = flow.pickPreset(guessedAnt);
      if (pasteState.step !== 'paste' || pasteState.presetId !== 'anthropic-api') {
        return fail('flow-paste-step', `expected paste/anthropic-api, got ${JSON.stringify(pasteState)}`);
      }

      let verifiedValue = '';
      let savedValue = '';

      const invalidState = await flow.submit(canaryKey, {
        verify: (v) => {
          verifiedValue = v;
          return { ok: false, error: `Rejected key ${v}` };
        },
        save: () => {
          throw new Error('save must not be called when verify fails');
        },
      });
      if (invalidState.step !== 'invalid' || invalidState.last4 !== canaryLast4) {
        return fail('flow-invalid-state', `expected invalid/${canaryLast4}, got ${JSON.stringify(invalidState)}`);
      }
      if (invalidState.error?.includes(canaryKey)) {
        return fail('canary-leaked-in-error', 'canary appeared in invalid error string');
      }

      const savedState = await flow.submit(canaryKey, {
        verify: (v) => {
          verifiedValue = v;
          return { ok: true };
        },
        save: (v) => {
          savedValue = v;
        },
      });
      if (savedState.step !== 'saved' || savedState.last4 !== canaryLast4 || verifiedValue !== canaryKey || savedValue !== canaryKey) {
        return fail('flow-saved-state', `expected saved/${canaryLast4}, got ${JSON.stringify(savedState)}`);
      }

      const expectedHistory = ['pick-preset', 'paste', 'validating', 'invalid', 'validating', 'valid', 'saved'];
      if (JSON.stringify(flow.history) !== JSON.stringify(expectedHistory)) {
        return fail('flow-history', `expected ${JSON.stringify(expectedHistory)}, got ${JSON.stringify(flow.history)}`);
      }

      // 4. Canary must never appear in serialized viewmodel or recorded sim event
      const serializedViewmodel = JSON.stringify({ rows, state: flow.state, history: flow.history, invalidError: invalidState.error });
      if (serializedViewmodel.includes(canaryKey)) {
        return fail('canary-leaked-in-viewmodel', 'canary appeared in serialized viewmodel');
      }

      const recordPayload = {
        seed: ctx.seed,
        rowCount: rows.length,
        savedLast4: savedState.last4,
        flowHistory: flow.history,
        canaryLeaked: false,
      };
      if (JSON.stringify(recordPayload).includes(canaryKey)) {
        return fail('canary-leaked-in-record', 'canary appeared in record payload');
      }
      ctx.recorder.event('sup:vault-desktop-panel', recordPayload);

      return { ok: true };
    },
  },
];
