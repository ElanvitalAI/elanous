// CHAT-OPENS-EVERY-SCREEN — the chat's hand on the desktop window: open, close, bring forward and report every screen, terminal,
// panel and studio of the Elanous app. The list comes live from the running app (its register ⊕ the menu tree), so this file names
// no feature. No Skydive and no screen permission: it is the app's own command, over the same loopback bridge as the browser tools.
import { EVERYTHING, type FeatureResult, type FeatureRow } from '../../maturity/desktop-features.js';
import { debug } from '../../debug/log.js';
import type { DaemonToolSurface } from './types.js';

export const FEATURE_CONTROL_TOOL = 'feature_control';

type Send = (request: Record<string, unknown>) => Promise<Record<string, unknown>>;

export interface FeatureControlDeps {
  readonly present: () => boolean;
  readonly send: Send;
}

const desktopDeps = (): FeatureControlDeps => {
  const desktop = require('../../tool-runtime/desktop-browser-runtimes.js') as typeof import('../../tool-runtime/desktop-browser-runtimes.js');
  return { present: desktop.desktopBrowserBridgePresent, send: (request) => desktop.callDesktopBrowser('desktop_feature', request) };
};

function describe(rows: readonly FeatureRow[]): string {
  const line = (row: FeatureRow) => `- ${row.id} (${row.label}): ${row.verbs.join(', ')}${row.note ? ` · ${row.note}` : ''}${
    row.acts ? ` · act names: ${Object.entries(row.acts).map(([name, what]) => `${name} = ${what}`).join('; ')}` : ''}`;
  return ['Open, close or bring forward a part of the Elanous desktop app the person is using, or ask what is open now. Use this whenever the person asks to open, show, close or hide one of these. '
    + 'It is the app\'s own command: do not use screen control, a shell command or another program for it.',
  'verb: open | close | focus | state (state without a feature = everything that is open) | act | stop. args: what the feature lists below; for act, args.name is the act.',
  'The answer says in «happened» what was done and lists what is open after the step. Say what happened from the answer only. If code is «which», ask the person which one.',
  'Features:', ...rows.map(line)].join('\n');
}

/** CHAT-SAYS-WHAT-THE-TOOL-SAID — one sentence of what happened, first in the answer. The facts alone (closed: 1 and a list of what is
 *  open) were right and the chat still said «it stays open» after a close (12-24, Windows). */
export function sayWhatHappened(verb: unknown, result: FeatureResult): FeatureResult {
  if (!result.ok || !result.label || (verb !== 'close' && verb !== 'open' && verb !== 'focus')) return result;
  const left = (result.open ?? []).filter((item) => item.feature === result.feature).length;
  const kept = Array.isArray(result.kept) && result.kept.length > 0;
  const said = verb === 'open' ? `«${result.label}» is open now.`
    : verb === 'focus' ? `«${result.label}» is in front now.`
      : kept ? (result.closed === 0 ? 'Nothing was closed: «message» names what was left open.' : 'Closed, except what «message» names.')
        : result.closed === 0 ? `Nothing was open to close («${result.label}»).`
          : left > 0 ? `«${result.label}»: ${typeof result.closed === 'number' ? result.closed : 1} closed now, ${left} still open.`
            : `«${result.label}» is closed now. It is not open any more.`;
  return { happened: `${said} Tell the person this, in their language.`, ...result };
}

/** Add the tool for this turn when a desktop app of this person is running and knows the command. */
export async function withFeatureControl(
  surface: DaemonToolSurface,
  approve: (args: { feature: string; verb: 'close'; label?: unknown; loss?: unknown; reason: string }) => Promise<boolean>,
  deps: FeatureControlDeps = desktopDeps(),
): Promise<DaemonToolSurface> {
  if (!deps.present()) return surface;
  const listed = await deps.send({ verb: 'list' }).catch(() => null) as { ok?: unknown; code?: unknown; features?: unknown } | null;
  // An older desktop app does not know the action: the chat keeps the tools it had. Say why the tool is missing this turn.
  if (listed?.ok !== true || !Array.isArray(listed.features) || listed.features.length === 0) {
    debug.log('desktop.features', 'tool-missing', { code: typeof listed?.code === 'string' ? listed.code : 'no-answer' }, { level: 'warn' });
    return surface;
  }
  const rows = listed.features as FeatureRow[];
  // This surface lives for one turn. After a no (or no answer) the same close is not asked again in it, however often the brain tries.
  const refused = new Set<string>();
  return {
    ...surface,
    specs: [...surface.specs, {
      name: FEATURE_CONTROL_TOOL,
      alwaysLoad: true,
      description: describe(rows),
      parameters: {
        type: 'object',
        properties: {
          verb: { type: 'string', enum: ['open', 'close', 'focus', 'state', 'act', 'stop'] },
          feature: { type: 'string', enum: rows.map((row) => row.id) },
          args: { type: 'object', additionalProperties: true },
        },
        required: ['verb'],
      },
    }],
    async dispatch(name, args, ctx) {
      if (name !== FEATURE_CONTROL_TOOL) return surface.dispatch(name, args, ctx);
      const given = args.args && typeof args.args === 'object' && !Array.isArray(args.args) ? args.args as Record<string, unknown> : {};
      // Only the person's answer below confirms a loss, never the brain.
      const { confirm: _confirm, ...rest } = given;
      const request = { verb: args.verb, feature: args.feature, args: rest };
      const startedAt = Date.now();
      const first = await deps.send(request) as unknown as FeatureResult;
      debug.log('desktop.features', 'tool', { feature: args.feature, verb: args.verb, result: first.ok ? 'ok' : first.code, ms: Date.now() - startedAt });
      if (first.ok || first.code !== 'needs-confirm') return sayWhatHappened(args.verb, first);
      const stays = { ok: false, code: 'not-approved', message: 'The person did not agree. It stays open. Do not try again in this answer; say that it is still open.' };
      const feature = String(args.feature);
      if (refused.has(feature) || refused.has(EVERYTHING.id)) return stays;
      const approved = await approve({ feature, verb: 'close', label: first.label, loss: first.loss, reason: first.message });
      if (!approved) refused.add(feature);
      if (!approved || ctx.signal.aborted) return stays;
      return sayWhatHappened(args.verb, await deps.send({ ...request, args: { ...rest, confirm: true } }) as unknown as FeatureResult);
    },
  };
}
