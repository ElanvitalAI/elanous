// Synthetic clicks through the production toolbar and panel; the caller supplies the real Play engine.
import { act } from 'react-test-renderer';
import type { PlayAbRequest, PlayAbResponse, PlayAssumptionsDoc, PlayRequest, PlayResponse } from '../../../../../src/nexus/api/weave-play-wire';
import { fakePlayDoor } from './weave-play-fake';
import { byEl, change, click, ctx, mount, oneEl, text, unmount } from './weave-play-test-harness';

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
    return { requests, cards: cards.length, rows: byEl(root, 'weave.play.ab.row').map(text), card: text(cards[0]),
      axes: byEl(root, 'weave.play.ab.axis-table').map(text) };
  } finally { unmount(tree); }
}

export async function proveReceiptCanvas(yaml: string, doc: PlayAssumptionsDoc, ports: {
  play: (request: PlayRequest) => Promise<PlayResponse>;
  compare: (request: PlayAbRequest) => Promise<PlayAbResponse>;
  save: (doc: PlayAssumptionsDoc) => Promise<{ ok: true }>;
}) {
  const door = fakePlayDoor(1);
  door.client.getWeavePlayAssumptions = async () => doc;
  door.client.playWeave = async (_id, request) => ports.play(request);
  door.client.compareWeavePlayAb = async (_id, request) => ports.compare(request);
  door.client.putWeavePlayAssumptions = async (_id, next) => ports.save(next);
  const { tree, root } = await mount(door, ctx({ graphId: doc.graph, yaml }));
  try {
    await change(root.findByProps({ 'aria-label': '엣지 시나리오 수' }), '1');
    await click(oneEl(root, 'weave.play.ab.run'));
    // Poll for the real asynchronous comparison receipt, allowing up to 6 seconds before the missing card fails the proof.
    for (let i = 0; i < 300 && !byEl(root, 'weave.play.ab.card').length; i++) await act(async () => { await Bun.sleep(20); });
    const button = oneEl(root, 'weave.play.ab.apply');
    const disabled = button.props.disabled as boolean;
    const reason = byEl(root, 'weave.play.ab.lock-reason').map(text).join('');
    const verdict = text(oneEl(root, 'weave.play.ab.verdict'));
    const axes = byEl(root, 'weave.play.ab.axis-table').map(text);
    if (!disabled) await click(button);
    return { disabled, reason, verdict, axes, failures: text(oneEl(root, 'weave.play.ab.new-failures')) };
  } finally { unmount(tree); }
}
