import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyFakeVmState, fakeVmCloud } from '../../../res-graphs/vm-lease-fake.js';
import { loadVmPolicy, requestVm, requestVmStop, tickVmLeases } from '../../../res-graphs/vm-lease.js';
import { assembleOnboarding, captureOnboarding, loadRecordingPolicy } from '../../../video-pipeline/onboarding-recording.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONBOARD-VIDEO-W11',
  title: 'Windows onboarding recording assembles captioned, masked evidence after Guardian releases the lease',
  async run(ctx) {
    const root = ctx.universeRoot;
    const policy = loadRecordingPolicy();
    const vmPolicy = loadVmPolicy();
    const cloudState = emptyFakeVmState();
    const cloud = fakeVmCloud(cloudState);
    const secrets = new Map<string, string>();
    let now = new Date('2026-12-12T00:00:00Z');
    const deps = {
      cloud, policy: vmPolicy, now: () => now,
      secrets: {
        set: (id: string, value: string) => { secrets.set(id, value); },
        get: (id: string) => secrets.get(id),
        delete: (id: string) => { secrets.delete(id); },
      },
    };
    const guardian = join(root, 'guardian');
    const cli = fileURLToPath(new URL('../../in-process-cli.ts', import.meta.url));
    // The assembler still queries the real Guardian list command, scoped to this scene's ledger.
    writeFileSync(guardian, `#!/usr/bin/env bun
import { simCli } from ${JSON.stringify(cli)};
const root = ${JSON.stringify(root)};
const result = await simCli([...process.argv.slice(2), '--root', root], {
  configRoot: root, stateRoot: root, allowPaths: [['res', 'lease', 'list']],
});
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exitCode = result.exitCode;
`, { mode: 0o700 });
    policy.tools.lease = guardian;

    const requested = requestVm(root, vmPolicy, {
      provider: 'azure', os: 'windows11', ttlMin: 60, reason: 'Onboarding simulation', requester: 'OP',
      subscription: cloud.subscription(), egressIp: cloud.egressIp(),
    }, now);
    assert(requested.ok, JSON.stringify(requested));
    const { id } = requested.lease;
    assert.equal(requested.lease.state, 'requested');
    ctx.recorder.event('desktop.onboarding-recording.lease-requested', { id, provider: 'azure', os: 'windows11' });
    assert.equal(tickVmLeases(root, deps)?.[0]?.to, 'active');

    now = new Date('2026-12-12T00:00:05Z');
    const raw = join(root, 'private.mp4');
    const desktop = {
      platform: 'win32' as const, session: 'RDP-Tcp#1', now: () => now,
      record(command: string, args: string[]) {
        assert.equal(command, 'ffmpeg');
        assert.deepEqual(args, ['-n', '-f', 'gdigrab', '-framerate', '30', '-video_size', '1920x1080',
          '-i', 'desktop', '-an', '-c:v', 'libx264', raw]);
        ctx.recorder.event('desktop.onboarding-recording.interactive-capture', { id, input: 'gdigrab' });
        // Substitute the Windows desktop input with a synthetic source, keeping the real encoder.
        execFileSync(command, ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=1920x1080:r=30:d=2',
          '-an', '-c:v', 'libx264', raw]);
      },
    };
    assert.throws(() => captureOnboarding(policy, raw, { ...desktop, session: 'Services' }), /interactive desktop/);
    const startedAt = captureOnboarding(policy, raw, desktop);
    assert.equal(startedAt, '2026-12-12T00:00:05.000Z');
    const observationFile = join(root, 'observation.json');
    const observation = {
      leaseId: id, startedAt, cleanMachine: true, testKeysOnly: true,
      masks: [{ x: 24, y: 80, width: 300, height: 40 }],
      steps: [
        { id: 'first-screen', atMs: 0, actions: 0 },
        { id: 'approval', atMs: 250, actions: 1 },
        { id: 'member', atMs: 500, actions: 1 },
        { id: 'vault', atMs: 750, actions: 1 },
        { id: 'ai-list', atMs: 1000, actions: 0 },
        { id: 'ready', atMs: 1250, actions: 0 },
        { id: 'first-task', atMs: 1500, actions: 1 },
      ],
    };
    const output = join(root, 'OP/evidence/20261212/onboarding-video');
    writeFileSync(observationFile, JSON.stringify(observation));
    assert.throws(() => assembleOnboarding(policy, raw, observationFile, root), /state stopped/);
    assert(!existsSync(output));

    now = new Date('2026-12-12T00:01:00Z');
    assert.equal(requestVmStop(root, id, now)?.stopRequestedAt, '2026-12-12T00:01:00.000Z');
    assert.equal(tickVmLeases(root, deps)?.[0]?.to, 'stopped');
    assert.deepEqual(Object.keys(cloudState.groups), []);
    assert.equal(secrets.size, 0);
    ctx.recorder.event('desktop.onboarding-recording.lease-released', { id, remainingGroups: 0 });

    writeFileSync(observationFile, JSON.stringify({ ...observation, masks: [] }));
    assert.throws(() => assembleOnboarding(policy, raw, observationFile, root), /opaque masks/);
    assert(!existsSync(output));
    writeFileSync(observationFile, JSON.stringify(observation));
    assert.equal(assembleOnboarding(policy, raw, observationFile, root), output);
    assert.deepEqual(readdirSync(output).sort(), ['events.jsonl', 'onboarding.mp4']);
    const events = readFileSync(join(output, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(events.length, 9);
    assert.deepEqual(events[0], {
      event: 'capture', leaseId: id, provider: 'azure', os: 'windows11', startedAt: '2026-12-12T00:00:05.000Z',
      width: 1920, height: 1080, cleanMachine: true, testKeysOnly: true,
      masks: [{ x: 24, y: 80, width: 300, height: 40 }],
    });
    assert.deepEqual(events.slice(1, -1).map(event =>
      [event.event, event.id, event.caption, event.atMs, event.actions, event.personActions]), [
      ['onboarding-step', 'first-screen', 'First screen', 0, 0, 0],
      ['onboarding-step', 'approval', 'Approve once', 250, 1, 1],
      ['onboarding-step', 'member', 'Member', 500, 1, 2],
      ['onboarding-step', 'vault', 'Vault', 750, 1, 3],
      ['onboarding-step', 'ai-list', 'AI list', 1000, 0, 3],
      ['onboarding-step', 'ready', 'Ready', 1250, 0, 3],
      ['onboarding-step', 'first-task', 'First task', 1500, 1, 4],
    ]);
    assert.deepEqual(events.at(-1), { event: 'lease-released', leaseId: id, stoppedAt: '2026-12-12T00:01:00.000Z' });

    const video = join(output, 'onboarding.mp4');
    const streams = JSON.parse(execFileSync('ffprobe', [
      '-v', 'error', '-show_entries', 'stream=codec_type,width,height', '-of', 'json', video,
    ], { encoding: 'utf8' })).streams;
    assert.deepEqual(streams, [{ codec_type: 'video', width: 1920, height: 1080 }]);
    const frames = execFileSync('ffmpeg', ['-v', 'error', '-i', video, '-vf', 'crop=100:20:100:90,format=gray',
      '-f', 'rawvideo', 'pipe:1']);
    assert.equal(frames.length, 120000);
    assert(frames.every(pixel => pixel < 8), 'The key mask must stay black for the entire clip.');
    const captionFrame = (at: string) => execFileSync('ffmpeg', [
      '-v', 'error', '-ss', at, '-i', video, '-frames:v', '1', '-vf', 'crop=1000:100:460:940,format=gray',
      '-f', 'rawvideo', 'pipe:1',
    ]);
    const firstCaption = captionFrame('0.1');
    const lastCaption = captionFrame('1.7');
    assert(firstCaption.some(pixel => pixel > 220) && lastCaption.some(pixel => pixel > 220), 'Caption text must render.');
    assert(!firstCaption.equals(lastCaption), 'The caption must change with the onboarding step.');
    ctx.recorder.event('desktop.onboarding-recording.verified', { id, steps: 7, personActions: 4, maskedFrames: 60 });
    return { ok: true };
  },
}];
