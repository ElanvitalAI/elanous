// POLICY-UNREAD-NUMBERS — Policy unread numbers are consumed or removed and guarded by ratchet
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { classifyHqUnhealthyEvent, loadHqMaintEventPolicy, parseHqMaintEventPolicy } from '../../../hq/maint-event-trigger.js';
import { runPolicyUnreadNumbersGate } from '../../../../scripts/ratchets/policy-unread-numbers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'POLICY-UNREAD-NUMBERS',
    title: 'Policy unread numbers are consumed or removed and guarded by ratchet',
    async run(ctx) {
      // 1. guardian-daily-golden.yaml: disk_idle_days and remnant_snapshot_days are absent; golden_keep_last_n is 3
      const goldenRaw = parse(readFileSync(join(REPO_ROOT, 'graphs/policies/guardian-daily-golden.yaml'), 'utf8')) as {
        retention?: Record<string, unknown>;
      };
      if (!goldenRaw.retention || goldenRaw.retention.disk_idle_days !== undefined || goldenRaw.retention.remnant_snapshot_days !== undefined) {
        return simWorldFailure('golden-unread-keys-present', `retention=${JSON.stringify(goldenRaw.retention)}`);
      }
      if (goldenRaw.retention.golden_keep_last_n !== 3) {
        return simWorldFailure('golden-keep-last-n-mismatch', `got=${String(goldenRaw.retention.golden_keep_last_n)}`);
      }

      // 2. hq-maint-event.yaml: emergency.max_blip_consecutive is read (2) and enforced in classifyHqUnhealthyEvent
      const policy = loadHqMaintEventPolicy();
      if (policy.maxBlipConsecutive !== 2) {
        return simWorldFailure('max-blip-consecutive-mismatch', `got=${policy.maxBlipConsecutive}, want=2`);
      }
      const blipRoute = classifyHqUnhealthyEvent(
        { topic: 'hq.unhealthy', host: 'hq-primary', primaryProbeFailed: true, peerDetected: true, arbiterConfirmedCount: 2 },
        policy,
      );
      if (blipRoute.route !== 'ignore') {
        return simWorldFailure('blip-not-ignored', `route=${blipRoute.route}`);
      }
      const emergencyRoute = classifyHqUnhealthyEvent(
        { topic: 'hq.unhealthy', host: 'hq-primary', primaryProbeFailed: true, peerDetected: true, arbiterConfirmedCount: 3 },
        policy,
      );
      if (emergencyRoute.route !== 'emergency-transfer') {
        return simWorldFailure('emergency-not-routed', `route=${emergencyRoute.route}`);
      }

      // Edge: changing max_blip_consecutive in a synthetic policy in ctx.universeRoot changes classification
      const synthPolicyPath = join(ctx.universeRoot, 'hq-maint-event.yaml');
      const synthText = readFileSync(join(REPO_ROOT, 'graphs/policies/hq-maint-event.yaml'), 'utf8')
        .replace('arbiter_confirm_count: 3', 'arbiter_confirm_count: 2')
        .replace('max_blip_consecutive: 2', 'max_blip_consecutive: 1');
      writeFileSync(synthPolicyPath, synthText);
      const synthPolicy = parseHqMaintEventPolicy(readFileSync(synthPolicyPath, 'utf8')).policy;
      if (!synthPolicy || classifyHqUnhealthyEvent(
        { topic: 'hq.unhealthy', host: 'hq-primary', primaryProbeFailed: true, peerDetected: true, arbiterConfirmedCount: 2 },
        synthPolicy,
      ).route !== 'emergency-transfer') {
        return simWorldFailure('synthetic-policy-not-respected', 'max_blip_consecutive=1 did not allow count=2');
      }

      // 3. Unread numeric values ratchet is GREEN on repo, RED on synthetic unread key, GREEN when fixed
      const repoGateLogs: string[] = [];
      const repoGateRc = runPolicyUnreadNumbersGate({ cwd: REPO_ROOT, log: (m) => repoGateLogs.push(m), error: (m) => repoGateLogs.push(m) });
      if (repoGateRc !== 0) {
        return simWorldFailure('ratchet-not-green-on-repo', repoGateLogs.join(' | '));
      }

      const fakeRepo = join(ctx.universeRoot, 'fake-repo');
      mkdirSync(join(fakeRepo, 'graphs', 'policies'), { recursive: true });
      mkdirSync(join(fakeRepo, 'scripts', 'ratchets'), { recursive: true });
      mkdirSync(join(fakeRepo, 'src'), { recursive: true });
      writeFileSync(join(fakeRepo, 'scripts', 'ratchets', 'policy-unread-numbers.baseline.json'), '{}\n');
      writeFileSync(join(fakeRepo, 'graphs', 'policies', 'test.yaml'), 'schema: 1\nlimits:\n  unread_knob: 5\n');
      writeFileSync(join(fakeRepo, 'src', 'app.ts'), 'export const x = 1;\n');
      if (runPolicyUnreadNumbersGate({ cwd: fakeRepo, log: () => {}, error: () => {} }) !== 1) {
        return simWorldFailure('ratchet-missed-unread-key', 'expected exit 1 on unread_knob');
      }
      writeFileSync(join(fakeRepo, 'src', 'app.ts'), 'export const readKnob = (p: { unread_knob: number }) => p.unread_knob;\n');
      if (runPolicyUnreadNumbersGate({ cwd: fakeRepo, log: () => {}, error: () => {} }) !== 0) {
        return simWorldFailure('ratchet-failed-after-read', 'expected exit 0 after reading unread_knob');
      }

      if (!existsSync(join(REPO_ROOT, 'scripts/ratchets/policy-unread-numbers.baseline.json'))) {
        return simWorldFailure('missing-baseline', 'policy-unread-numbers.baseline.json missing');
      }

      ctx.recorder.event('ops:policy-unread-numbers', {
        seed: ctx.seed,
        maxBlipConsecutive: policy.maxBlipConsecutive,
        repoGateRc,
      });
      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3 });
      return { ok: true };
    },
  },
];
