import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listGraphRuns } from '../../../graph-runner/runner.js';
import { openTriggerRegistry, registerTrigger, triggerDeclDefaults } from '../../../loops/trigger-registry.js';
import { dispatchSlackGraphEvent } from '../../../slack/slack-channel.js';
import type { SimWorldScenario } from '../types.js';

// A synthetic event reaches the shipped Slack ingress; the bot and confirmation
// transport are local devices, never Slack. This case exercises the runner's
// pre-run human-door refusal, rather than pretending the notify was approved.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SLACK-NOTIFY-WEAVE-STILL-ANSWERS',
  title: 'Slack explains a weave refused before its unapproved notification',
  async run(ctx) {
    try {
      const root = ctx.universeRoot;
      const file = join(root, 'refused.yaml');
      const graphDeclaration = `apiVersion: elanous.dev/graph/v2
graph: { id: refused, version: 1.0.0, layer: flow, purpose: Test }
loop: { root: workflow, stage: live, trigger: { events: [surface.slack.message] } }
allow: { capabilities: [notify] }
entry: send
nodes:
  - { id: send, type: notify, requires: notify.channel@1, with: { channel: slack, text: Hello } }
edges:
  - { from: send, to: done }
terminal: [done]
`;
      writeFileSync(file, graphDeclaration);
      const declaredGraphId = graphDeclaration.match(/^\s*graph:\s*\{\s*id:\s*([^,\s]+)/m)?.[1]
        ?? (() => { throw new Error('synthetic graph declaration has no id'); })();
      assert.equal(declaredGraphId, 'refused');
      const db = openTriggerRegistry(root);
      try {
        registerTrigger(db, { ...triggerDeclDefaults(), graphId: declaredGraphId, file, owner: 'SIM', cron: '* * * * *',
          goal: { kind: 'ledger-line', path: '{stateRoot}/absent', contains: 'done' } });
      } finally { db.close(); }
      const posts: string[] = [];
      let questions = 0;
      await dispatchSlackGraphEvent({ teamId: 'T1', user: 'U2', channel: 'C1', ts: '1.0', text: 'start',
        isDm: false, conversation: '1.0', replyThreadTs: '1.0' }, root, {
        ownerId: 'U1',
        bot: { async openDm() { return 'D1'; }, async postMessage(channel, text, options) {
          posts.push(`${channel} ${options?.threadTs} ${text}`); return { channel, ts: '2.0' };
        } },
        confirm: { channelFor: () => ({ name: 'slack', cancel() {}, async request() { questions++; return true; } }) },
      });
      assert.equal(listGraphRuns(root).runs.length, 0);
      assert.equal(questions, 0);
      assert.deepEqual(posts, ['C1 1.0 The weave could not start. Add a person approval step before every outside-sending step, then try again.']);
      ctx.recorder.event('slack.refusal', { posts });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
