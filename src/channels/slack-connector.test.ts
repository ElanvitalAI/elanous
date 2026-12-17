import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchGraphContract } from '../graph-runner/capabilities.js';
import { slackNotifyRegistry } from '../slack/slack-notify.js';
import { slackJourney } from '../ux-sim/sim-world/ops/connector-slack.js';

for (const approve of [true, false]) {
  test(approve ? 'Slack retries produce one approved notification in one run' : 'owner denial prevents Slack delivery', async () => {
    const root = mkdtempSync(join(tmpdir(), 'slack-connector-'));
    try { await slackJourney(root, approve); }
    finally { rmSync(root, { recursive: true, force: true }); }
  }, 30_000);
}

test('overlapping sends share approval, failed posts can retry, and a fresh key delivers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'slack-retry-'));
  try {
    const posts: string[] = [];
    let asks = 0;
    const registry = slackNotifyRegistry(root, {
      teamId: 'T1', channel: 'C1', user: 'U2', ts: '1.0', text: 'hello', isDm: false, conversation: '1.0',
    }, {
      ownerId: 'U1',
      confirm: { channelFor: () => ({ name: 'slack', cancel() {}, async request() { asks++; return true; } }) },
      bot: {
        async openDm() { return 'D1'; },
        async postMessage(channel, text) {
          posts.push(text);
          return posts.length === 1 ? undefined : { channel, ts: '2.0' };
        },
      },
    });
    const send = (text: string) => dispatchGraphContract('notify.channel@1', {
      graphId: 'release', runId: 'one', nodeId: 'send', input: {}, outputs: {},
      nodeInput: { channel: 'slack', text, dedupKey: text },
    }, registry);
    expect((await Promise.all([send('A'), send('A')])).map(result => result.ok)).toEqual([false, false]);
    expect((await send('A')).ok).toBe(true);
    expect((await send('B')).ok).toBe(true);
    expect(asks).toBe(1);
    expect(posts).toEqual(['A', 'A', 'B']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
