// Done when: A failed member result is rejected for retry before the graph emits its single decision card.
import { join } from 'node:path';
import { runBrowserSwarm } from '../../../kit/elan-organ/browser-swarm.js';
import { desktopBrowserSwarmPorts } from '../../../kit/elan-organ/browser-swarm-desktop.js';
import type { SimWorldScenario } from '../types.js';

const vendorUrl = (vendor: string) => `https://${vendor}.example/pricing`;
const ask = `Compare five vendors' prices, including Elm and [Aster](${vendorUrl('aster')}).`;
const assignments = [['aster', 'birch', 'cedar', 'dune'], ['aster', 'birch', 'elm'], ['cedar', 'dune', 'elm']]
  .map(group => group.map(vendorUrl));
const pages = new Map([['aster', 29], ['birch', 24], ['cedar', 31], ['dune', 22], ['elm', 30]]
  .map(([vendor, price]) => [vendorUrl(String(vendor)), Number(price)]));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-BROWSER-SWARM-VERIFY',
  title: 'A failed member result is retried before one decision card',
  async run(ctx) {
    const steps: string[] = [];
    const tabs = new Map<string, string>();
    let failed = false;
    const ports = desktopBrowserSwarmPorts(ask, async (system, input) => {
      if (input === ask) {
        if (!system.includes('3 nonempty arrays')) throw Error('Unexpected captain plan request');
        return JSON.stringify(assignments);
      }
      if (system.startsWith('Verify coverage')) return JSON.stringify([]);
      const { snapshot } = JSON.parse(input) as { snapshot: string };
      return JSON.stringify({ price: Number(snapshot.split(' ').at(-1)), currency: 'USD', quote: snapshot });
    }, undefined, async (command, args) => {
      const space = String(args.spaceMember ?? 'person');
      const handoff = { space: `member:${space}`, mode: 'agent' };
      const member = Number(space.split('/').at(-1));
      if (command === 'desktop_browser_state') {
        if (!assignments[member] || tabs.has(space)) throw Error(`Unexpected space opening: ${space}`);
        tabs.set(space, 'about:blank');
        return { ok: true, handoff };
      }
      const url = command === 'desktop_browser_open' ? String(args.url) : tabs.get(space);
      if (!assignments[member]?.includes(String(url))) throw Error(`Out-of-scope inbox command: ${space}/${url}`);
      if (command === 'desktop_browser_open') {
        if (!failed && member === 1) {
          failed = true;
          steps.push('member.failed');
          ctx.recorder.event('browser.member.failed', { member, url });
          return { ok: false, error: 'Synthetic member result failed' };
        }
        tabs.set(space, String(url));
        return { ok: true, handoff, url, loading: false };
      }
      if (command !== 'desktop_browser_snapshot') throw Error(`Unexpected inbox command: ${command}`);
      const price = pages.get(String(url));
      if (price === undefined) throw Error(`Unknown vendor page: ${url}`);
      return { ok: true, handoff, url, loading: false, snapshot: `Standard plan USD ${price}` };
    });
    const result = runBrowserSwarm({
      ask,
      ...ports,
      root: join(ctx.universeRoot, 'verify'),
      onStep(step) {
        steps.push(step);
        ctx.recorder.step(step);
      },
    });
    const card = await result;
    const failedAt = steps.indexOf('member.failed');
    const retryAt = steps.indexOf('retry');
    const verifyAt = steps.indexOf('verify');
    const decisionAt = steps.indexOf('decision');
    if (failedAt < 0 || retryAt < failedAt || verifyAt < retryAt || decisionAt < verifyAt || steps.filter(step => step === 'decision').length !== 1) {
      return { ok: false, diff: `Failed member was not retried before the single decision: ${steps.join(',')}` };
    }
    if (card.rows.length !== pages.size) {
      return { ok: false, diff: `Decision card was emitted from an incomplete member result: ${card.markdown}` };
    }
    return { ok: true };
  },
}];
