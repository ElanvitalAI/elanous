// REVIEW-CAP-POLICY-ALIGN-1-8 — review-host-caps.yaml and GUARDIAN align to official review gate 1-8 range; 18c/128GiB -> 8.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from '../../../guardian-agent/body.js';
import { runResidentPulse, type PulseDeps } from '../../../guardian-agent/pulse.js';
import type { HostProbe } from '../../../guardian-agent/hosts.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { loadOfficialReviewCapRange, loadReviewHostCapsPolicy, planReviewHostCaps, reviewHostBound } from '../../../kit/review-host-caps/index.js';
import { liveSetReviewHostCap } from '../../../kit/review-host-caps/live.js';
import { liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';
import type { SimWorldScenario } from '../types.js';

const T0 = new Date('2026-12-06T00:00:00.000Z');
const atHour = (h: number) => new Date(T0.getTime() + h * 3_600_000);

interface FakePregateRecord {
  readonly at: string;
  readonly host: string;
  readonly cap: number;
  readonly status: 'PASS' | 'RED';
  readonly reason: string;
}

function runFakePregateDevice(
  host: string,
  capFile: string,
  logFile: string,
  at: Date,
  gateRange: { readonly min: number; readonly max: number },
): FakePregateRecord {
  const cap = Number.parseInt(readFileSync(capFile, 'utf8').trim(), 10);
  const valid = Number.isInteger(cap) && cap >= gateRange.min && cap <= gateRange.max;
  const record: FakePregateRecord = valid
    ? { at: at.toISOString(), host, cap, status: 'PASS', reason: 'ok' }
    : { at: at.toISOString(), host, cap, status: 'RED', reason: 'OFFICIAL_REVIEW_CAP_NOT_1_TO_8' };
  mkdirSync(dirname(logFile), { recursive: true });
  appendFileSync(logFile, `${JSON.stringify(record)}\n`);
  return record;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-CAP-POLICY-ALIGN-1-8',
    title: 'Align review-host-caps.yaml and GUARDIAN 18-core/128GiB cap handling to official review gate 1-8 range',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'review-cap-policy-align-1-8');
      const stateRoot = join(root, 'state');
      const poolCapsFile = join(root, 'RES-INFRA', 'POOL-CAPS.json');
      const hostCapFile = join(root, 'K-EAST', 'tools', 'heavy-slot-review-cap.txt');
      const probeCapFile = join(root, 'K-EAST', 'tools', 'probe-invalid-cap.txt');
      const pregateLogFile = join(root, 'pregate-records.jsonl');
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(dirname(poolCapsFile), { recursive: true });
      mkdirSync(dirname(hostCapFile), { recursive: true });

      const hostName = resourceFacts().hosts.find(h => (h.ncpu ?? 0) === 18)?.host ?? 'sim-18c-host';
      const policy = loadReviewHostCapsPolicy();
      const gateRange = loadOfficialReviewCapRange();
      const stagePolicy = liveStageSlotsPolicy();
      const gateCeiling = stagePolicy.stages.review?.ceiling ?? -1;
      const hostBound = reviewHostBound({ ncpu: 18, ramGiB: 128 }, policy);

      // Start the 18c/128GiB host at cap 7, let GUARDIAN raise it once to 8, then verify 24h stability at 8 under wait breach.
      writeFileSync(poolCapsFile, JSON.stringify({ review_cap: { [hostName]: 7 } }, null, 2));
      writeFileSync(hostCapFile, '7\n');
      const fakePolicy = { ...policy, poolCapsFile };
      const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
      const probes: HostProbe[] = [{ host: hostName, reachable: true, load1: 1.8, ncpu: 18 }];
      const raises: string[] = [];

      const syncCap = (host: string) => {
        const doc = JSON.parse(readFileSync(poolCapsFile, 'utf8')) as { review_cap: Record<string, number> };
        const val = doc.review_cap[host];
        writeFileSync(hostCapFile, `${val}\n`);
        return { rc: 0, line: `${host} cap=${val}` };
      };

      const deps = (now: Date): PulseDeps => {
        const view: GuardianView = { now, probes, procs: new Map([[hostName, []]]), registry: new Map(), ready: null, hands: null };
        const ports: GuardianPorts = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post: () => 1, audit: () => {} };
        const currentCap = (JSON.parse(readFileSync(poolCapsFile, 'utf8')) as { review_cap: Record<string, number> }).review_cap[hostName] ?? null;
        return {
          stateRoot, now, memory,
          probes: () => probes, fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [], refreshFuel: () => {},
          supervisors: () => [], post: () => 1, heavy: () => ({ view, ports, close: () => {} }), beat: () => {},
          reviewHostCaps: () => ({ policy: fakePolicy, waitP50: 18, hosts: [{ host: hostName, ncpu: 18, ramGiB: 128, load1: 1.8, cap: currentCap }] }),
          setReviewHostCap: (host, from, to) => {
            const res = liveSetReviewHostCap(host, from, to, fakePolicy, { sync: syncCap });
            if (res.ok) raises.push(`${host} ${from}->${to}`);
            return res;
          },
          busStatus: () => 1,
        };
      };

      // Boot pulse (-2h): GUARDIAN raises 18c/128GiB host from 7 -> 8 and stops at bound 8.
      runResidentPulse(deps(atHour(-2)));
      const capAfterBoot = Number.parseInt(readFileSync(hostCapFile, 'utf8').trim(), 10);

      // 24h retention pulses (hours 0..24): heavy-slot-review-cap.txt stays 8 across all 24h despite continuous wait breach.
      const capHistory24h: number[] = [];
      for (const hour of [0, 4, 8, 12, 16, 20, 24]) {
        runResidentPulse(deps(atHour(hour)));
        capHistory24h.push(Number.parseInt(readFileSync(hostCapFile, 'utf8').trim(), 10));
      }

      const hostPlanAt8 = planReviewHostCaps({
        waitP50: 18,
        target: 2,
        hosts: [{ host: hostName, ncpu: 18, ramGiB: 128, load1: 1.8, cap: 8 }],
        policy,
      });
      const refusedAbove8 = liveSetReviewHostCap(hostName, 8, 9, fakePolicy, { sync: syncCap });

      // Fake pregate device: verify cap 9 produces RED (OFFICIAL_REVIEW_CAP_NOT_1_TO_8) and real host cap 8 records PASS.
      writeFileSync(probeCapFile, '9\n');
      const invalidProbe = runFakePregateDevice(hostName, probeCapFile, join(root, 'probe-pregate.jsonl'), atHour(0), gateRange);
      const pregatePass = runFakePregateDevice(hostName, hostCapFile, pregateLogFile, atHour(24), gateRange);
      const recordedPasses = readFileSync(pregateLogFile, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as FakePregateRecord)
        .filter(r => r.host === hostName && r.status === 'PASS' && r.cap === 8);

      ctx.recorder.event('review-cap-policy-align:observed', {
        hostName,
        policyMaxCap: policy.maxCap,
        gateRange,
        gateCeiling,
        hostBound,
        raises,
        capAfterBoot,
        capHistory24h,
        refusedAbove8Ok: refusedAbove8.ok,
        invalidProbe,
        pregatePass,
        recordedPassCount: recordedPasses.length,
      });

      const problems = [
        !(policy.maxCap <= 8) ? `review-host-caps maxCap ${policy.maxCap} > 8` : '',
        gateRange.min !== 1 || gateRange.max !== 8 ? `official gate range ${gateRange.min}..${gateRange.max} !== 1..8` : '',
        gateCeiling < 1 || !(policy.maxCap <= gateCeiling) ? `review-host-caps maxCap ${policy.maxCap} > gate ceiling ${gateCeiling}` : '',
        hostBound !== 8 ? `18c/128GiB host bound ${hostBound} !== 8` : '',
        capAfterBoot !== 8 ? `cap after boot raise ${capAfterBoot} !== 8` : '',
        raises.length !== 1 || raises[0] !== `${hostName} 7->8` ? `unexpected GUARDIAN raises: ${raises.join(',')}` : '',
        hostPlanAt8.rows[0]?.status !== 'at-bound' ? `${hostName} at 8 status ${hostPlanAt8.rows[0]?.status} !== at-bound` : '',
        refusedAbove8.ok ? 'liveSetReviewHostCap allowed cap 9' : '',
        capHistory24h.length !== 7 || capHistory24h.some(c => c !== 8) ? `heavy-slot-review-cap.txt drifted over 24h: ${capHistory24h.join(',')}` : '',
        invalidProbe.status !== 'RED' || invalidProbe.reason !== 'OFFICIAL_REVIEW_CAP_NOT_1_TO_8' ? `fake pregate failed to reject cap 9: ${JSON.stringify(invalidProbe)}` : '',
        recordedPasses.length < 1 || pregatePass.status !== 'PASS' ? `${hostName} pregate PASS missing: ${JSON.stringify(pregatePass)}` : '',
      ].filter(Boolean);

      if (problems.length) return { ok: false, diff: problems.join(' · '), reason: problems[0]! };
      return { ok: true };
    },
  },
];
