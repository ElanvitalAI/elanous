import { WorldBridge } from '../../../browser-world/bridge.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export function krSiteBridge(root: string) {
  const unexpected = async (): Promise<never> => { throw Error('Manual handoff must not execute a tool'); };
  return new WorldBridge({
    policy: parseWorldPolicy(), configDir: root, home: root, surface: 'companion', log: () => {},
    ports: { listTools: async () => [], callTool: unexpected, runCli: unexpected, runLocal: unexpected },
  });
}
// Synthetic page fact, never a live site/account.
export const page = { url: 'https://site.example/application?token=private#secret', title: 'private title', page: 'private page', selection: 'private selection' };
const forms = ['certificate', 'secure-keypad', 'security-module'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-BROWSER-LOCALE-KR-SITES-PROOF',
    title: 'Three reported Korean site obstacles persist coded friction rows and manual cards',
    async run(ctx) {
      const bridge = krSiteBridge(ctx.universeRoot);
      for (const input of forms) {
        const out = await bridge.run({ verb: 'kr-site-handoff', ctx: { ...page, input } });
        if (out.status !== 'waiting' || out.receipt.code !== `kr-site-${input}`
          || out.card.browserTarget !== 'person-browser' || !out.card.manualBrowserAction
          || out.card.url !== 'https://site.example/application'
          || bridge.ledger.get(out.receipt.id)?.card !== out.card.id) return simWorldFailure('missing-friction-handoff');
        ctx.recorder.event('kr-site.handoff', { form: input });
      }
      const rows = bridge.ledger.list();
      const cards = bridge.ledger.cards();
      const passed = rows.length === 3 && cards.length === 3
        && !JSON.stringify({ rows, cards }).includes('private');
      return passed ? { ok: true } : simWorldFailure('missing-or-sensitive-ledger');
    },
  },
  {
    id: 'BROWSER-LOCALE-KR-SITES-EMPTY',
    title: 'Empty report is refused with actionable guidance and no handoff card',
    async run(ctx) {
      const bridge = krSiteBridge(ctx.universeRoot);
      const out = await bridge.run({ verb: 'kr-site-handoff', ctx: { ...page, input: '' } });
      ctx.recorder.event('kr-site.empty', {});
      return out.status === 'refused' && out.receipt.code === 'kr-site-unknown-form'
        && out.text.includes('secure-keypad') && bridge.ledger.cards().length === 0
        ? { ok: true } : simWorldFailure('empty-report-not-refused');
    },
  },
  {
    id: 'BROWSER-LOCALE-KR-SITES-UNSAFE-URL',
    title: 'Credential-bearing page never becomes a manual navigation card',
    async run(ctx) {
      const bridge = krSiteBridge(ctx.universeRoot);
      const out = await bridge.run({ verb: 'kr-site-handoff', ctx: {
        ...page, url: 'https://private:secret@site.example/', input: 'certificate',
      } });
      ctx.recorder.event('kr-site.invalid-location', {});
      return out.status === 'refused' && out.receipt.code === 'kr-site-invalid-location'
        && bridge.ledger.cards().length === 0 && !JSON.stringify(bridge.ledger.list()).includes('private')
        ? { ok: true } : simWorldFailure('unsafe-location-not-refused');
    },
  },
];
