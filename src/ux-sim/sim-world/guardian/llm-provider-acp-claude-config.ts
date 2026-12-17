// LLM-PROVIDER-ACP-CLAUDE-CONFIG — llm.provider acp:claude routes to ACP Claude and the decision card renders.
// Drives the real config loader and provider resolver against a config file in ctx.universeRoot (never the host
// config). Expected values below are literals, not values read back out of the product.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderCard } from '../../../decisions/decision-cards.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { decideProviderForConfig, getProviderForConfig } from '../../../llm.js';
import { buildUserConfig, CONFIG_LLM_PROVIDER_NAMES, resetUserConfig } from '../../../user-config.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SCENE = 'LLM-PROVIDER-ACP-CLAUDE-CONFIG';
const PROVIDER = 'acp:claude';
const CLAUDE_MODEL = 'claude:sonnet';
const VERSION = { released: '0.4.10', dev: '0.4.10' };

function writeConfig(path: string, provider: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify({ llm: { provider } }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: SCENE,
    title: 'llm.provider acp:claude routes to ACP Claude and the decision card renders',
    async run(ctx) {
      const saved: Record<string, string | undefined> = {};
      for (const key of ['ELANOUS_LLM_PROVIDER', 'ELANOUS_ESCALATE_PROVIDER', 'ELANOUS_LLM_MODEL', 'XAI_API_KEY', 'GROK_API_KEY']) {
        saved[key] = process.env[key];
        delete process.env[key];
      }
      try {
        // 1. The allow-list keeps the literal `acp:claude` (it used to be dropped).
        if (!CONFIG_LLM_PROVIDER_NAMES.includes(PROVIDER)) {
          return simWorldFailure(`${PROVIDER} is not an allowed llm.provider value`, 'allow-list');
        }

        // 2. A saved `acp:claude` loads as itself — not auto, not grok.
        const keptPath = join(ctx.universeRoot, 'config', 'kept.json');
        writeConfig(keptPath, PROVIDER);
        resetUserConfig();
        const kept = buildUserConfig(keptPath);
        ctx.recorder.event('config.loaded', { provider: kept.llm.provider, model: kept.llm.model ?? null });
        if (kept.llm.provider !== PROVIDER) {
          return simWorldFailure(`loaded provider ${kept.llm.provider}, expected ${PROVIDER}`, 'kept');
        }
        if (kept.llm.model !== CLAUDE_MODEL) {
          return simWorldFailure(`loaded model ${String(kept.llm.model)}, expected ${CLAUDE_MODEL}`, 'model');
        }

        // 3. The decision names ACP Claude and never falls through to auto or grok.
        const decision = decideProviderForConfig(kept);
        ctx.recorder.event('provider.decided', { provider: decision.provider, model: decision.model });
        if (decision.provider !== PROVIDER || decision.model !== CLAUDE_MODEL) {
          return simWorldFailure(`decision ${decision.provider} / ${decision.model}`, 'decision');
        }
        const routed = getProviderForConfig(kept);
        ctx.recorder.event('provider.routed', { name: routed.name, defaultModel: routed.defaultModel });
        if (routed.name !== PROVIDER || routed.defaultModel !== CLAUDE_MODEL) {
          return simWorldFailure(`routed ${routed.name} / ${routed.defaultModel}, expected ${PROVIDER} / ${CLAUDE_MODEL}`, 'route');
        }

        // 4. A value that is not allowed is still refused: it becomes auto and changes nothing else.
        const refusedPath = join(ctx.universeRoot, 'config', 'refused.json');
        writeConfig(refusedPath, 'not-a-provider');
        resetUserConfig();
        const refused = buildUserConfig(refusedPath);
        ctx.recorder.event('config.refused', { provider: refused.llm.provider });
        if (refused.llm.provider !== 'auto') {
          return simWorldFailure(`unknown provider loaded as ${refused.llm.provider}, expected auto`, 'refused');
        }

        // 5. The decision card that the December 8 demo could not render, rendered for this provider.
        const ledger = new DecisionLedger({
          stateDir: join(ctx.universeRoot, 'state'),
          now: () => new Date('2026-12-08T03:00:00Z'),
          resolveVersion: () => VERSION as never,
        });
        const entry = ledger.raise({
          title: 'December 8 demo decision',
          category: 'scope',
          scqa: { s: 'The demo needs a decision.', c: 'The card did not render.', q: 'Which provider answers?', a: 'ACP Claude.' },
          options: [
            { key: 'a', label: 'Use ACP Claude', consequence: 'The turn stays on the subscription' },
            { key: 'b', label: 'Leave on auto', consequence: 'Auto may pick Grok' },
          ],
          recommendation: { option: 'a', why: 'The configured provider is acp:claude' },
          raisedBy: { agent: 'guardian', track: 'O' },
          refs: [`llm.provider=${PROVIDER}`],
        });
        const card = renderCard(ledger.show(entry.id));
        ctx.recorder.event('decision.card', { id: entry.id, lines: card.text.split('\n').length, buttons: card.buttons.length });
        if (!card.text.includes('December 8 demo decision') || !card.text.includes('Use ACP Claude') || card.buttons.length < 2) {
          return simWorldFailure('decision card did not render', 'card');
        }
        ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5, hints: 0, calls: 0, costUsd: 0, timeMs: 0 });
        return { ok: true };
      } finally {
        resetUserConfig();
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    },
  },
];
