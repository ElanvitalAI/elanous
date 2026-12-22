import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ChannelBus } from '../../../terminal-matrix/channel-bus.js';
import { publishSelfReportFrame, channelForSurface } from '../../../capture/self-report-frame.js';
import { runRecordedRemoteHelp, type RemoteHelpHost } from '../../../remote-helper/session-record.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-REMOTE-HELP-SESSION-RECORD-PROOF',
  title: 'Consent precedes remote support recording and one durable receipt',
  async run(ctx) {
    const bus = new ChannelBus();
    const surfaceId = `support-${ctx.seed}`;
    const peer = `peer-${ctx.seed}`;
    const user = `user-${ctx.seed}`;
    const policy = { owner: user, allowedNodes: [peer], allowedTags: ['role:support'], consents: [] };
    const request = { peer, verb: 'remote-support', args: [] };
    const audit: string[] = [];
    let consent = false, supportCalls = 0, prompts = 0;
    const frame = (text: string, surface = surfaceId) => publishSelfReportFrame(bus, {
      surfaceId: surface, instance: `test-${ctx.seed}`, kind: 'headless', mode: 'forwarded',
      cols: 80, rows: 24, at: Date.now(), text,
    });
    const host: RemoteHelpHost = {
      bus, surfaceId, stateRoot: ctx.universeRoot,
      whois: async () => ({ node: peer, user, tags: ['role:support'] }),
      audit: result => { audit.push(result); },
      async consent(prompt) {
        prompts++;
        assert.equal(prompt.surfaceId, surfaceId);
        assert.equal(prompt.peer, peer);
        assert(prompt.sessionId);
        frame('before-consent-secret');
        return consent;
      },
      async support() {
        supportCalls++;
        frame('another-surface-secret', `${surfaceId}-other`);
        frame('Support connected');
        frame('Support finished');
      },
    };
    assert.deepEqual(await runRecordedRemoteHelp(request, { ...policy, allowedNodes: [] }, host), { status: 'denied' });
    assert.equal(prompts, 0);
    assert.deepEqual(await runRecordedRemoteHelp(request, policy, host), { status: 'denied' });
    assert.equal(supportCalls, 0);
    assert.equal(existsSync(join(ctx.universeRoot, 'remote-help')), false);
    consent = true;
    const result = await runRecordedRemoteHelp(request, policy, host);
    assert.equal(result.status, 'finished');
    if (result.status !== 'finished') throw Error('Missing receipt');
    assert.equal(supportCalls, 1);
    assert.deepEqual(audit, ['deny', 'allow', 'allow']);
    assert.equal(readdirSync(join(ctx.universeRoot, 'remote-help')).length, 1);
    assert.deepEqual(readdirSync(result.directory).sort(), ['receipt.json', 'session.cast']);
    const cast = readFileSync(join(result.directory, 'session.cast'), 'utf8');
    const lines = cast.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(lines[0].version, 2);
    assert.equal(lines.length, 3);
    assert(lines[1][2].includes('Support connected'));
    assert(lines[2][2].includes('Support finished'));
    assert(!cast.includes('secret'));
    assert.deepEqual(JSON.parse(readFileSync(join(result.directory, 'receipt.json'), 'utf8')), result.receipt);
    assert.equal(result.receipt.status, 'complete');
    assert.equal(result.receipt.recording.frames, 2);
    assert.equal(result.receipt.recording.sha256, createHash('sha256').update(cast).digest('hex'));
    assert(result.receipt.endedAt >= result.receipt.consentedAt);
    assert.equal(statSync(join(result.directory, 'session.cast')).mode & 0o777, 0o600);
    assert.equal(bus.statsFor(channelForSurface(surfaceId)).subscriberCount, 0);
    frame('after-stop-secret');
    assert.equal(readFileSync(join(result.directory, 'session.cast'), 'utf8'), cast);
    for (const fail of [false, true]) {
      const edge = await runRecordedRemoteHelp(request, policy, { ...host,
        async support() { if (fail) { frame('Partial support'); throw Error('private detail'); } },
      });
      assert.equal(edge.status, 'finished');
      if (edge.status !== 'finished') throw Error('Missing failure receipt');
      assert.equal(edge.receipt.status, fail ? 'support-failed' : 'no-frames');
      assert(!JSON.stringify(edge.receipt).includes('private'));
    }
    assert.equal(bus.statsFor(channelForSurface(surfaceId)).subscriberCount, 0);
    // An unwritable store must refuse before invoking support.
    const blockedRoot = join(ctx.universeRoot, 'blocked-store');
    writeFileSync(blockedRoot, 'not a directory');
    const before = supportCalls;
    await assert.rejects(() => runRecordedRemoteHelp(request, policy, { ...host, stateRoot: blockedRoot }));
    assert.equal(supportCalls, before);
    // Losing receipt storage cannot become a success response or leak a subscription.
    const { mkdirSync } = await import('node:fs');
    const failureRoot = join(ctx.universeRoot, 'receipt-failure');
    await assert.rejects(() => runRecordedRemoteHelp(request, policy, { ...host, stateRoot: failureRoot,
      async support() {
        frame('Persist failure');
        const [id] = readdirSync(join(failureRoot, 'remote-help'));
        mkdirSync(join(failureRoot, 'remote-help', id!, 'receipt.json'));
      },
    }));
    assert.equal(bus.statsFor(channelForSurface(surfaceId)).subscriberCount, 0);
    ctx.recorder.event('remote-help.recorded', { sessions: 1, receipts: 1, frames: 2, edgeReceipts: 2 });
    // proc-lifecycle: setsid/double-fork/sync-busy/reaper/windows/inherited-fd are n/a:
    // this entry only subscribes to an in-process bus and writes files; no child process.
    return { ok: true };
  },
}];
