// Exercise the registered desktop proof in this isolated SimKit universe, and require its independent checks.
import { simWorldScenarios as desktop } from '../desktop/browser-agent-playtest-proof.js';
import type { SimWorldScenario } from '../types.js';

const required = [
  'the playtest bounds come from the policy',
  'exploring the real pane shows both planted bugs',
  'the pane ran real open, click, type and snapshot actions',
  'two planted bugs are filed open, the invented claim is unreproducible',
  'two recipes load back intact',
  'after the fix both recipes re-check as fixed',
  'a redirect off the allowed origins is refused at that step, unread, nothing after it',
  'a click that lands off-site stops the run; no read and no step until a fresh session',
  'opening a site outside the allowed origins is refused before the pane',
  'a click that may pay or submit is held by the pane and refused, never pressed',
  'a secret value or a credential field is refused before the pane',
  "the run sends exactly the policy's actions, then refuses",
  'a card past the action bound is marked «상한 도달», its steps refused, the pane untouched',
  'a card past the time bound is marked «상한 도달», the pane untouched',
  'a recipe over the step bound is filed and re-checked «상한 도달 · step k/n», the driver never called',
  'no secret value in the cards or the log',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-AGENT-PLAYTEST-P2',
  title: 'Agent-drive playtest and ledger policy proof',
  async run(ctx) {
    const checks = new Map<string, boolean>();
    const recorder = { ...ctx.recorder, event(kind: string, data: Readonly<Record<string, unknown>> = {}) {
      ctx.recorder.event(kind, data);
      if (kind === 'desktop.check' && typeof data.name === 'string') checks.set(data.name, data.pass === true);
    } };
    const result = await desktop[0]!.run({ ...ctx, recorder });
    if (!result.ok) return result;
    const missing = required.filter(name => checks.get(name) !== true);
    return missing.length ? { ok: false, reason: 'desktop proof checks missing or failed', diff: missing.join('\n') } : { ok: true };
  },
}];
