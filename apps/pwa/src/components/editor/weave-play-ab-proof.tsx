// Synthetic clicks through the production toolbar and panel; the caller supplies the real Play engine.
import type { PlayAssumptionsDoc, PlayRequest, PlayResponse } from '../../../../../src/nexus/api/weave-play-wire';
import { fakePlayDoor } from './weave-play-fake';
import { byEl, click, ctx, mount, oneEl, text, unmount } from './weave-play-test-harness';

export async function provePlayAB(yaml: string, doc: PlayAssumptionsDoc,
  play: (request: PlayRequest) => Promise<PlayResponse>) {
  const door = fakePlayDoor(1);
  const requests: PlayRequest[] = [];
  door.client.getWeavePlayAssumptions = async () => doc;
  door.client.playWeave = async (_id, request) => { requests.push(request); return play(request); };
  const { tree, root } = await mount(door, ctx({ graphId: doc.graph, yaml }));
  try {
    await click(oneEl(root, 'weave.play.ab.run'));
    const cards = byEl(root, 'weave.play.ab.card');
    return { requests, cards: cards.length, rows: byEl(root, 'weave.play.ab.row').map(text), card: text(cards[0]) };
  } finally { unmount(tree); }
}
