// Done when the one-machine 16 GB rehearsal includes an Agents card sourced from
// an Elan definition and updated by a recorded tick. The other pillars use the
// seminar's synthetic events and memory samples.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSeminarRehearsalWin16 } from '../../../../apps/desktop/src/seminar-rehearsal-win16.js';
import { handleDesktopElanCards } from '../../../nexus/api/desktop-elan-cards.js';
import { DESKTOP_ELAN_CARDS_PATH, ELS_AGENTS_PATH } from '../../../nexus/api/rest-route-paths.js';
import { SIM_STEPS } from '../supervisors/seminar-rehearsal-win16.js';
import type { SimWorldScenario } from '../types.js';
import { renderPwa, textOf } from './overview-render.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-ELAN-CARDS',
  title: 'Desktop Agents shows Elan supervision and recovery on one 16 GB machine',
  async run(ctx) {
    const agentsDir = join(ctx.universeRoot, 'definitions');
    const stateDir = join(ctx.universeRoot, 'loop-agents', 'checkout-watch');
    mkdirSync(join(agentsDir, 'checkout-watch'), { recursive: true });
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(agentsDir, 'checkout-watch', 'agent.yaml'), `
mode: resident
goal: Watch the checkout workflow
elan: {}
wake:
  trigger:
    condition:
      predicate: { kind: state-changed, parts: [{ file: checkout-state.json }] }
      max_wait_min: 5
      on_max_wait: fire
`);
    const page = await renderPwa('../../../../apps/pwa/src/components/agents/agents-list.tsx', 'AgentsList', async (path, method) => {
      if (path === ELS_AGENTS_PATH) return { hosts: [], agents: [], counts: { live: 0, asking: 0, unread: 0, stale: 0, down: 0 } };
      if (path !== DESKTOP_ELAN_CARDS_PATH) throw new Error(`Unexpected request: ${method} ${path}`);
      const response = handleDesktopElanCards(new Request(new URL(path, 'http://device'), { method }), {
        authorize: () => true, agentsDir, stateRoot: ctx.universeRoot,
      });
      if (!response.ok) throw new Error(`Elan cards returned HTTP ${response.status}`);
      return response.json();
    });
    const selector = '[data-elan-card="checkout-watch"]';
    try {
      const before = textOf(page.doc, selector);
      if (!before.includes('No action recorded')) return { ok: false, diff: before, reason: 'Missing initial Elan card' };

      const tickAt = '2026-12-04T01:01:00.000Z';
      writeFileSync(join(stateDir, 'last-tick.json'), JSON.stringify({ at: tickAt }));
      writeFileSync(join(stateDir, 'elan-contract.json'), JSON.stringify({
        records: [{ kind: 'action', organ: 'retry', target: 'checkout', via: 'graph' }],
      }));
      ctx.recorder.event('desktop.elan.tick', { tickAt, synthetic: true });
      const refresh = [...page.doc.querySelectorAll('button')].find(button => button.textContent === 'Refresh');
      if (!refresh) return { ok: false, diff: 'Agents is missing its Refresh button' };
      await page.act(() => { refresh.click(); });
      await page.settle();

      const card = textOf(page.doc, selector);
      ctx.recorder.event('desktop.elan.card', { before, card });
      const duty = 'Watch the checkout workflow';
      const next = 'On a matching event, with a 5-minute fallback';
      if (![duty, next, tickAt, 'act retry checkout (graph)'].every(text => card.includes(text))) {
        return { ok: false, diff: card, reason: 'Elan card did not show the observed recovery and next check' };
      }
      const ladder = createSeminarRehearsalWin16();
      const cardStep = { elanCardAlive: true, supervisingText: duty, nextActionText: next };
      for (const [index, step] of SIM_STEPS.entries()) {
        const event = ladder.state.stage === 'pillar-graph-runner' ? cardStep : step;
        const result = ladder.advance(event);
        ctx.recorder.event('desktop.elan.rehearsal', { index, event, result, synthetic: true });
        if (!result.ok) return { ok: false, diff: result.reason ?? 'Rehearsal event was rejected' };
      }
      const verdict = ladder.verdict();
      if (ladder.state.stage !== 'memory-16gb-scene' || verdict.ok) {
        return { ok: false, diff: JSON.stringify(verdict), reason: 'Expected a synthetic run through the 16 GB gate' };
      }
      return { ok: true };
    } finally {
      await page.close();
    }
  },
}];
