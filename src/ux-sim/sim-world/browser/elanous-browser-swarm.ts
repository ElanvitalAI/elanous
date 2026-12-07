// Done when: Three members read five vendors in separate browser spaces, leaving the person's tab untouched.
// Done when: A failed member goes through autopsy and one retry, and verified prices and sources appear on one card.
// Done when: A conflicting price or source prevents a decision card.
// Done when: A captain omission of a named vendor or requested link prevents a decision card.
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
const personUrl = 'https://person.example/notes';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-BROWSER-SWARM',
  title: 'A captain compares five vendor prices in three isolated browser spaces',
  async run(ctx) {
    const run = (variant: 'recovery' | 'price-conflict' | 'source-conflict' | 'missing-vendor' | 'missing-link') => {
      const omitted = variant === 'missing-vendor' ? vendorUrl('elm') :
        variant === 'missing-link' ? vendorUrl('aster') : undefined;
      const tabs = new Map([['person', personUrl]]);
      const owners = new Map<string, number>();
      const steps: string[] = [];
      let failed = false;
      let active = 0;
      let peak = 0;
      const ports = desktopBrowserSwarmPorts(ask, async (system, input) => {
        if (input === ask) {
          if (!system.includes('3 nonempty arrays')) throw Error('Unexpected captain plan request');
          return JSON.stringify(assignments.map(group => group.filter(url => url !== omitted)));
        }
        if (system.startsWith('Verify coverage')) {
          const coverage = JSON.parse(input) as { goal: string; rows: { vendor: string }[] };
          if (coverage.goal !== ask) throw Error('Coverage check did not receive the original goal');
          return JSON.stringify(coverage.rows.some(row => row.vendor === vendorUrl('elm')) ? [] : ['Elm']);
        }
        const { snapshot } = JSON.parse(input) as { snapshot: string };
        return JSON.stringify({ price: Number(snapshot.split(' ').at(-1)), currency: 'USD', quote: snapshot });
      }, undefined, async (command, args) => {
        const space = String(args.spaceMember ?? 'person');
        const handoff = { space: `member:${space}`, mode: 'agent' };
        if (command === 'desktop_browser_state') {
          const member = Number(space.split('/').at(-1));
          if (!assignments[member] || tabs.has(space)) throw Error(`Unexpected space opening: ${space}`);
          owners.set(space, member);
          tabs.set(space, 'about:blank');
          ctx.recorder.event('browser.space.open', { member });
          return { ok: true, handoff };
        }
        const member = owners.get(space);
        const url = command === 'desktop_browser_open' ? String(args.url) : tabs.get(space);
        if (member === undefined || !url || !assignments[member]?.includes(url)) throw Error(`Out-of-scope inbox command: ${space}/${url}`);
        if (command === 'desktop_browser_open') {
          active++;
          peak = Math.max(peak, active);
          await Promise.resolve();
          active--;
          if (variant === 'recovery' && !failed && member === 1) {
            failed = true;
            steps.push('browser.space.failed');
            ctx.recorder.event('browser.space.failed', { member, url });
            return { ok: false, error: 'Synthetic page load interrupted' };
          }
          tabs.set(space, url);
        }
        const disagrees = member === 1 && url === vendorUrl('aster');
        const source = variant === 'source-conflict' && disagrees ? new URL('/catalog', url).href : url;
        const receipt = { ok: true, handoff, url: source, loading: false };
        if (command === 'desktop_browser_open') return receipt;
        if (command !== 'desktop_browser_snapshot') throw Error(`Unexpected inbox command: ${command}`);
        const price = pages.get(url);
        if (price === undefined) throw Error(`Unknown vendor page: ${url}`);
        const snapshot = `Standard plan USD ${variant === 'price-conflict' && disagrees ? price + 1 : price}`;
        ctx.recorder.event('browser.space.snapshot', { member, url: source, snapshot });
        return { ...receipt, snapshot };
      });
      const result = runBrowserSwarm({
        ask,
        ...ports,
        root: join(ctx.universeRoot, variant),
        onStep(step) {
          steps.push(step);
          ctx.recorder.step(step);
        },
      });
      return { result, tabs, steps, get peak() { return peak; } };
    };
    const success = run('recovery');
    const card = await success.result;
    ctx.recorder.event('browser.swarm.card', { ...card });
    const checkpoints = success.steps.filter(step => ['browser.space.failed', 'autopsy', 'retry', 'verify', 'decision'].includes(step));
    if (checkpoints.join(',') !== 'browser.space.failed,autopsy,retry,verify,decision') {
      return { ok: false, diff: `Unexpected recovery path: ${success.steps.join(', ')}` };
    }
    if (success.tabs.size !== 4 || success.tabs.get('person') !== personUrl || success.peak < 3) {
      return { ok: false, diff: 'Three browser members did not work concurrently in separate spaces while the person’s tab stayed untouched' };
    }
    if (new Set(card.rows.map(row => row.vendor)).size !== pages.size || card.rows.length !== pages.size ||
        card.rows.some(row => row.price !== pages.get(row.vendor) || row.currency !== 'USD' ||
          !card.markdown.includes(`| USD ${row.price} | ${row.vendor} |`) ||
          row.sources.length !== 1 || row.sources[0] !== row.vendor)) {
      return { ok: false, diff: `Decision card lacked verified rows or sources: ${card.markdown}` };
    }
    const failures = {
      'price-conflict': 'cross-check',
      'source-conflict': 'cross-check',
      'missing-vendor': 'Requested vendors missing from verified rows: Elm',
      'missing-link': `Requested link missing from verified rows: ${vendorUrl('aster')}`,
    } as const;
    for (const variant of Object.keys(failures) as (keyof typeof failures)[]) {
      const conflict = run(variant);
      try {
        await conflict.result;
        return { ok: false, diff: `${variant} produced a card` };
      } catch (error) {
        ctx.recorder.event('browser.swarm.verification-failed', { variant, error: String(error) });
        if (!conflict.steps.includes('verify') || conflict.steps.includes('decision') || !String(error).includes(failures[variant])) {
          return { ok: false, diff: `${variant} did not fail at verification: ${String(error)}` };
        }
      }
    }
    return { ok: true };
  },
}];
