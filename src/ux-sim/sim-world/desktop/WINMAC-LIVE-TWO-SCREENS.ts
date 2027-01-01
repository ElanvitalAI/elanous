// WINMAC-LIVE-TWO-SCREENS — synthetic contract proof for the shipped relay and card.
import { createRequire } from 'node:module';
import { LivePictures } from '../../../rtcu/multi-os/live-pictures.js';
import { ScreenStartCard } from '../../../../apps/pwa/src/components/chat/ScreenStartCard.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const React = pwa('react');
const { act, create } = pwa('react-test-renderer');
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-LIVE-TWO-SCREENS',
  title: 'Two computers show their latest pictures and stop together',
  async run(ctx) {
    const store = new LivePictures();
    const now = 100_000;
    store.begin('run-1', 'person-a');
    for (let i = 0; i < 5; i++) {
      store.publish({ runId: 'run-1', ownerId: 'person-a', computer: 'windows', picture: png, step: `Windows step ${i + 1}`, capturedAt: now + i * 1_000 });
      store.publish({ runId: 'run-1', ownerId: 'person-a', computer: 'mac', picture: png, step: `Mac step ${i + 1}`, capturedAt: now + i * 1_000 });
    }
    const fresh = store.read('run-1', 'person-a', now + 5_000);
    if (!fresh?.computers.windows?.live || fresh.computers.windows.step !== 'Windows step 5' || !fresh.computers.mac?.live || fresh.computers.mac.step !== 'Mac step 5')
      return simWorldFailure(`Expected both latest pictures to be live with step 5; observed ${JSON.stringify(fresh)}`);
    const old = store.read('run-1', 'person-a', now + 16_001);
    if (!old?.computers.windows?.old || old.computers.windows.live || old.computers.windows.picture !== png)
      return simWorldFailure(`Expected the sleeping Windows picture to be marked old and retained; observed ${JSON.stringify(old?.computers.windows)}`);
    if (store.read('run-1', 'person-b', now) !== null || store.read('other-run', 'person-a', now) !== null)
      return simWorldFailure(`Expected another person and another run to see no picture; observed unauthorized reads were not null`);
    if (!store.stop('run-1', 'person-a')) return simWorldFailure('Expected the owner stop to succeed; observed false');
    store.publish({ runId: 'run-1', ownerId: 'person-a', computer: 'windows', picture: png, step: 'must not replace', capturedAt: now + 17_000 });
    if (store.read('run-1', 'person-a', now + 17_000)?.computers.windows?.step === 'must not replace') return simWorldFailure('Expected stopped run to reject new pictures; observed a replacement');

    const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const oldAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    let tree: ReturnType<typeof create> | undefined;
    try {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'en-US' } });
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      await act(async () => { tree = create(React.createElement(ScreenStartCard, { prompt: null, running: true, liveRunId: 'run-1', onApprove() {}, onDecline() {}, onStop() {} })); });
      const rendered = JSON.stringify(tree!.toJSON());
      if (!rendered.includes('See both computers')) return simWorldFailure(`Expected the start card to link to both computers; observed ${rendered}`);
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator); else Reflect.deleteProperty(globalThis, 'navigator');
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = oldAct;
    }
    ctx.recorder.event('winmac-live-two-screens', { picturesPerComputer: 5, staleAfterMs: 10_000, stop: 'both' });
    return { ok: true };
  },
}];
