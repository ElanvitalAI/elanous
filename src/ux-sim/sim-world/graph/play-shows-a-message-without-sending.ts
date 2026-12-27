import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { playWeave } from '../../../graph-v2/play/play.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const yaml = `apiVersion: elanous.dev/graph/v2
graph: { id: message-preview, version: 1.0.0, layer: flow, purpose: Preview a message }
loop: { root: workflow, stage: live, trigger: { events: [message.requested] } }
entry: send
nodes:
  - { id: send, type: notify, requires: notify.channel@1, with: { channel: team, text: "Hello from the draft" } }
edges:
  - { from: send, on: outcome, map: { ok: done, fail: failed } }
terminal: [done, failed]
`;
const guarded = yaml.replace('entry: send', 'entry: ask').replace('nodes:\n', 'nodes:\n  - { id: ask, type: hitl, hitl: { options: [{ key: y, exit: approved }, { key: N, exit: rejected, default: true }] } }\n').replace('edges:\n', 'edges:\n  - { from: ask, on: outcome, map: { approved: send, rejected: failed } }\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAY-SHOWS-A-MESSAGE-WITHOUT-SENDING', title: 'Play previews an unapproved message; real starts refuse',
  async run(ctx) {
    const root = ctx.universeRoot;
    const file = join(root, 'draft.yaml');
    writeFileSync(file, yaml);
    const play = await playWeave({ yaml, root, setOverride: { name: 'event', trigger: { text: 'synthetic event' } } });
    if (!play.ok) return simWorldFailure(play.error, 'Play refused');
    const messages = play.play.outputs.filter(o => o.kind === 'message');
    if (play.play.status !== 'done' || messages.length !== 1 || !messages[0]!.body.includes('Hello from the draft') || !play.play.advice?.includes('send') || play.play.llmCalls.live !== 0 || play.detail.calls.some(c => c.answer !== 'stub' && c.answer !== 'echo'))
      return simWorldFailure(JSON.stringify(play), 'Play did not preview safely');
    for (const options of [{}, { madeByOwner: true, dryRun: true, play: true, deps: { root: join(root, 'other'), beforeNode: () => { throw new Error('first step ran'); } } }] as const) {
      try { await runGraph(file, options); return simWorldFailure('Expected the real start to refuse an unapproved message. Expected approval refusal; real start accepted', 'Real start accepted'); }
      catch (e) { if (!String(e).includes("This step needs a person's approval on every path: send")) return simWorldFailure(String(e), 'Wrong refusal'); }
    }
    const approved = await playWeave({ yaml: guarded, root });
    if (!approved.ok || approved.play.status !== 'needs-human' || approved.play.advice !== undefined)
      return simWorldFailure(JSON.stringify(approved), 'Guarded draft changed');
    ctx.recorder.event('play.preview', { outputs: play.play.outputs, calls: play.detail.calls.length });
    return { ok: true };
  },
}];
