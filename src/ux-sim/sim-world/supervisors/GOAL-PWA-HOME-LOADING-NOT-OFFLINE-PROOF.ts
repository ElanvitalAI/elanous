import { healthStrip, type HomeBody } from '../../../../apps/pwa/src/lib/desktop-home';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LOADING = 'Looking at what is going on…';
const RED = "Can't reach Elanous";

const answered: HomeBody = {
  ok: true,
  at: '2026-12-22T14:26:00.000Z',
  needsYou: { source: 'decisions', ok: true, items: [], total: 0 },
  working: {
    workers: { source: 'worker-registry', ok: true, items: [], total: 0 },
    elans: { source: 'elan-ledger', ok: true, items: [], total: 0 },
  },
  noticed: { source: null, ok: true, items: [], total: 0 },
};

/** What the home health strip says while the first read is still open, then after it lands or is refused. */
function strip(phase: 'loading' | 'answered' | 'refused'): string {
  const body = phase === 'answered' ? answered : null;
  return healthStrip(body, null, 15, phase).map((item) => item.label).join(' | ');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PWA-HOME-LOADING-NOT-OFFLINE-PROOF',
  title: 'Home stays on a loading line for 15 s, and only a refused connection is the red line',
  async run(ctx) {
    const waiting = strip('loading');
    const landed = strip('answered');
    const refused = strip('refused');
    ctx.recorder.event('home-reach', { waiting, landed, refused });
    if (waiting !== LOADING || waiting.includes(RED))
      return simWorldFailure(waiting, 'the first 15 s showed the red line instead of loading');
    if (landed !== 'Elanous is running' || landed.includes(RED))
      return simWorldFailure(landed, 'the first answer did not clear the loading line');
    if (refused !== RED)
      return simWorldFailure(refused, 'a refused connection did not show the red line');
    return { ok: true };
  },
}];
