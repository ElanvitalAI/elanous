// DESKTOP-APPS-FIND-RUN PR3 — «Open Photo Booth» in a chat: the model calls this tool (no regex on the person's words) and
// the answer carries one app card the chat renders with [Run] (apps/pwa/src/components/chat/blocks/AppCardWidget.tsx).
// The card comes from the same catalogue as the Apps screen (app-catalog.ts) · running stays the person's click.
import type { LLMToolSpec } from '../../llm/tool-spec.js';
import { pickAppForName } from '../../maturity/desktop-apps.js';
import { createAppCatalogStore } from './app-catalog.js';
import { debug } from '../../debug/log.js';

export const appCardTool: LLMToolSpec = {
  name: 'app_card',
  description: 'Show an app the person can run (their own apps, apps shared with them, the marketplace) as a card with a Run button in this chat. Use it when they ask to open, start or find an app by name. It does not run the app — the person clicks Run.',
  parameters: {
    type: 'object',
    properties: { name: { type: 'string', description: 'The app name or a few words of it, e.g. «Photo Booth»' } },
    required: ['name'],
    additionalProperties: false,
  },
};

export function dispatchAppCard(args: Record<string, unknown>, instanceRoot: string): { output: string; appCard?: unknown } {
  const name = typeof args.name === 'string' ? args.name.trim().slice(0, 100) : '';
  if (!name) return { output: 'Say which app to open.' };
  let card;
  try {
    const store = createAppCatalogStore(instanceRoot);
    card = pickAppForName(store.rows(''), name);
  } catch (error) {
    debug.log('nexus.app-catalog', 'card-tool-error', { reason: String(error) });
    return { output: 'The apps list is not available right now.' };
  }
  debug.log('nexus.app-catalog', 'card-tool', { name, found: card?.id ?? null });
  if (!card) return { output: `No app called «${name}» was found in your apps, apps shared with you, or the marketplace.` };
  return { appCard: card, output: `Here is ${card.name}. Click Run to open it.` };
}
