import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { listGraphRuns } from '../../../graph-runner/runner.js';
import { openTriggerRegistry, registerTrigger, triggerDeclDefaults } from '../../../loops/trigger-registry.js';
import { dispatchSlackGraphEvent } from '../../../slack/slack-channel.js';
import type { SlackNotifyDevice } from '../../../slack/slack-notify.js';
import type { SimWorldScenario } from '../types.js';

export async function slackJourney(root: string, approve = true) {
  const file = join(root, 'slack.yaml');
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  const yaml = `
apiVersion: elanous.dev/graph/v2
graph: { id: slack-reply, version: 1.0.0, layer: flow, purpose: Confirm a release }
loop:
  root: workflow
  stage: live
  trigger: { events: [surface.slack.message] }
allow: { capabilities: [notify] }
entry: first
nodes:
  - id: first
    type: notify
    requires: notify.channel@1
    with: { channel: slack, text: Released, dedupKey: release-1 }
  - id: retry
    type: notify
    requires: notify.channel@1
    with: { channel: slack, text: Released, dedupKey: release-1 }
edges:
  - { from: first, on: outcome, map: { done: retry, failed: failed } }
  - { from: retry, on: outcome, map: { done: done, failed: failed } }
terminal: [done, failed]
`;
  writeFileSync(file, yaml);
  const db = openTriggerRegistry(root);
  try {
    registerTrigger(db, { ...triggerDeclDefaults(), graphId: parse(yaml).graph.id, file, owner: 'SIM', cron: '* * * * *',
      goal: { kind: 'ledger-line', path: '{stateRoot}/absent', contains: 'done' } });
  } finally { db.close(); }
  const events: string[] = [];
  const device: SlackNotifyDevice = {
    ownerId: 'U1',
    bot: {
      async openDm(user) { events.push(`dm ${user}`); return 'D1'; },
      async postMessage(channel, text, options) {
        events.push(`post ${channel} ${options?.threadTs} ${text}`);
        return { channel, ts: '2.0' };
      },
    },
    confirm: { channelFor: channel => ({
      name: 'slack', cancel() {},
      async request(req) { events.push(`ask ${channel} ${req.prompt}`); return approve; },
    }) },
  };
  const message = { teamId: 'T1', user: 'U2', channel: 'C1', ts: '1.0', text: 'release', isDm: false,
    conversation: '1.0', replyThreadTs: '1.0' };
  await dispatchSlackGraphEvent(message, root, device);
  await dispatchSlackGraphEvent(message, root, device);
  const runs = listGraphRuns(root).runs;
  assert.equal(runs.length, 1);
  assert.deepEqual(events, ['dm U1', 'ask D1 Allow workflow slack-reply to send notifications to Slack channel C1 now and in future?',
    ...(approve ? ['post C1 1.0 Released'] : [])]);
  assert.equal(runs[0]!.status, approve ? 'done' : 'failed');
  if (approve) assert.deepEqual(runs[0]!.path, ['first', 'retry', 'done']);
  return events;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONNECTOR-SLACK',
  title: 'Slack ingress runs once and sends approved notifications without duplicates',
  async run(ctx) {
    try {
      const events = await slackJourney(ctx.universeRoot);
      ctx.recorder.event('slack.delivery', { events });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
