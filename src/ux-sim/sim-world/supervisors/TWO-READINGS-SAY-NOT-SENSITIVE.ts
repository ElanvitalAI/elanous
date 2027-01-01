import { withSceneProofs } from '../judge/GREEN-BY-SCENE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TWO-READINGS-SAY-NOT-SENSITIVE',
  title: 'Two independent readings distinguish a sensitive-sounding promise',
  run: withSceneProofs(async ({ example, want }) => {
    const claim = 'The customer screen keeps the evidence';
    const yes = await example('reading-ordinary', { claim, sensitivity: 'yes' });
    const doubt = await example('reading-doubt', { claim, sensitivity: 'doubt' });
    const same = await example('reading-same', { claim, sensitivity: 'same' });
    const unread = await example('reading-unread', { claim, sensitivity: 'unread' });
    const unreadFiles = await example('reading-unread-files', { claim, sensitivity: 'yes', unreadFiles: true });
    const newLanding = await example('reading-new-landing', { claim, sensitivity: 'yes', second: true });
    const payment = await example('reading-payment', { claim, sensitivity: 'yes', payment: true, second: true });
    const changed = await example('reading-changed', { claim, sensitivity: 'yes', laterClaim: 'The customer screen keeps different evidence' });
    want('two independent readings allow the ordinary path', yes.status === 'green' && !!yes.evidence?.includes('reader-a') && !!yes.evidence?.includes('talk-b'), yes);
    for (const [name, seen] of [['doubt', doubt], ['same conversation', same], ['unreadable', unread], ['unreadable files', unreadFiles], ['new landing', newLanding], ['payment', payment], ['changed promise', changed]] as const)
      want(`${name} remains sensitive`, seen.status === 'yellow', seen);
  }),
}];
