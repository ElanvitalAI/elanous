// SPOT-RECLAIM-DURING-ONBOARD — AWS spot reclaimed during join/onboard is recorded as preemption, not failure.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  emptyFleet,
  loadFleet,
  loadSpotPolicy,
  runSpotNode,
  saveFleet,
  type SpotDeps,
  type SpotWorker,
} from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

function readEvents(root: string): Array<Record<string, unknown>> {
  const file = join(root, 'spot-workers', 'events.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as Record<string, unknown>);
}

function makeWorker(host: string, state: SpotWorker['state'], nowIso: string, extra: Partial<SpotWorker> = {}): SpotWorker {
  const offer = loadSpotPolicy().offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
  return {
    host,
    offerId: offer.id,
    provider: 'aws',
    market: 'spot',
    region: offer.region,
    zone: offer.zone,
    type: offer.type,
    instanceId: `i-${host.replace(/[^a-z0-9]/g, '').slice(0, 8)}`,
    publicIp: null,
    tailnetIp: state === 'onboarding' ? '100.64.0.10' : null,
    hourlyUsd: offer.maxHourlyUsd,
    state,
    launchedAt: nowIso,
    stateAt: nowIso,
    ...extra,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-RECLAIM-DURING-ONBOARD',
  title: 'AWS spot reclaimed during join/onboard is recorded as preemption without incrementing prepare failure',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'res');
    mkdirSync(root, { recursive: true });
    const policy = loadSpotPolicy();
    const now = new Date('2026-12-22T17:06:00.000Z');
    const nowIso = now.toISOString();

    const cloudResponses: Record<string, { status: number; stdout: string; stderr: string }> = {
      'spot-onboard-reclaimed': {
        status: 0,
        stdout: JSON.stringify({ state: 'terminated', reason: 'instance-terminated-no-capacity', transitionTime: nowIso }),
        stderr: '',
      },
      'spot-join-reclaimed': {
        status: 0,
        stdout: JSON.stringify({ state: 'terminated', reason: 'instance-terminated-no-capacity', transitionTime: nowIso }),
        stderr: '',
      },
      'spot-retire-reclaimed': {
        status: 0,
        stdout: JSON.stringify({ state: 'terminated', reason: 'instance-terminated-no-capacity', transitionTime: nowIso }),
        stderr: '',
      },
      'spot-real-fail': {
        status: 0,
        stdout: JSON.stringify({ state: 'running', reason: '' }),
        stderr: '',
      },
      'spot-probe-error': {
        status: 1,
        stdout: '',
        stderr: 'aws describe failed',
      },
    };

    const deps: SpotDeps = {
      root,
      now,
      seatState: root,
      leases: () => [],
      jev: async () => { throw new Error('unexpected decision'); },
      incident: null,
      ratesTsv: () => '',
      rosterSampleMin: () => 0,
      policy,
      facts: { register() {}, retire() {} },
      meter() {},
      res() { return { status: 255, stdout: '', stderr: 'ssh: connect to host: Connection closed' }; },
      spot(step, host) {
        if (step === 'cloud') return cloudResponses[host] ?? { status: 2, stdout: '', stderr: 'unexpected' };
        if (step === 'terminate') return { status: 0, stdout: JSON.stringify({ terminated: host }), stderr: '' };
        return { status: 255, stdout: '', stderr: 'ssh: connect to host: Connection closed' };
      },
      async spotAsync(step, host) {
        if (step === 'cloud') return cloudResponses[host] ?? { status: 2, stdout: '', stderr: 'unexpected' };
        if (step === 'terminate') return { status: 0, stdout: JSON.stringify({ terminated: host }), stderr: '' };
        return { status: 255, stdout: '', stderr: 'ssh: connect to host: Connection closed' };
      },
    };

    saveFleet(deps, {
      ...emptyFleet(),
      workers: [
        makeWorker('spot-onboard-reclaimed', 'onboarding', nowIso),
        makeWorker('spot-join-reclaimed', 'joining', nowIso),
        makeWorker('spot-retire-reclaimed', 'failed', nowIso, {
          why: 'onboard catchup exit 255: Connection closed',
          failureAt: nowIso,
        }),
        makeWorker('spot-real-fail', 'onboarding', nowIso),
        makeWorker('spot-probe-error', 'onboarding', nowIso),
      ],
    });

    await runSpotNode('join', deps);
    await runSpotNode('onboard', deps);
    await runSpotNode('retire', deps);

    const fleet = loadFleet(root);
    const events = readEvents(root);
    const byHost = new Map(fleet.workers.map(w => [w.host, w]));

    const onboardReclaimed = byHost.get('spot-onboard-reclaimed');
    const joinReclaimed = byHost.get('spot-join-reclaimed');
    const retireReclaimed = byHost.get('spot-retire-reclaimed');
    const realFail = byHost.get('spot-real-fail');
    const probeErr = byHost.get('spot-probe-error');

    const preemptedHosts = new Set(fleet.preemptions.map(p => p.host));
    const onboardFailHosts = events.filter(e => e.kind === 'onboard-fail').map(e => String(e.host));
    const joinFailHosts = events.filter(e => e.kind === 'join-fail').map(e => String(e.host));
    const probeFailHosts = events.filter(e => e.kind === 'cloud-reclaim-probe-failed').map(e => String(e.host));

    const checks: Array<[string, boolean]> = [
      ['onboard reclaimed state=gone', onboardReclaimed?.state === 'gone'],
      ['onboard reclaimed no failureAt', onboardReclaimed?.failureAt === undefined],
      ['onboard reclaimed terminationCode', onboardReclaimed?.terminationCode === 'instance-terminated-no-capacity'],
      ['onboard reclaimed in preemptions', preemptedHosts.has('spot-onboard-reclaimed')],
      // main 761ca4b62d records the failed onboarding attempt with a reclaimed marker.
      ['onboard reclaimed event identifies reclaim', events.some(e => e.kind === 'onboard-fail' && e.host === 'spot-onboard-reclaimed' && e.reclaimed === true)],

      ['join reclaimed state=gone', joinReclaimed?.state === 'gone'],
      ['join reclaimed no failureAt', joinReclaimed?.failureAt === undefined],
      ['join reclaimed terminationCode', joinReclaimed?.terminationCode === 'instance-terminated-no-capacity'],
      ['join reclaimed in preemptions', preemptedHosts.has('spot-join-reclaimed')],
      ['join reclaimed no join-fail event', !joinFailHosts.includes('spot-join-reclaimed')],

      ['retire reclaimed state=gone', retireReclaimed?.state === 'gone'],
      ['retire reclaimed cleared failureAt', retireReclaimed?.failureAt === undefined],
      ['retire reclaimed terminationCode', retireReclaimed?.terminationCode === 'instance-terminated-no-capacity'],
      ['retire reclaimed in preemptions', preemptedHosts.has('spot-retire-reclaimed')],

      ['real fail stays failed', realFail?.state === 'failed'],
      ['real fail keeps failureAt', typeof realFail?.failureAt === 'string'],
      ['real fail not in preemptions', !preemptedHosts.has('spot-real-fail')],
      ['real fail emits onboard-fail', onboardFailHosts.includes('spot-real-fail')],

      ['probe error stays failed', probeErr?.state === 'failed'],
      ['probe error keeps failureAt', typeof probeErr?.failureAt === 'string'],
      ['probe error not in preemptions', !preemptedHosts.has('spot-probe-error')],
      ['probe error emits cloud-reclaim-probe-failed', probeFailHosts.includes('spot-probe-error')],
    ];

    const failedChecks = checks.filter(([, ok]) => !ok).map(([name]) => name);
    ctx.recorder.event('spot.reclaim-during-onboard', {
      preemptions: fleet.preemptions.length,
      onboardFailHosts,
      joinFailHosts,
      probeFailHosts,
      failedChecks,
    });
    return failedChecks.length === 0
      ? { ok: true }
      : { ok: false, diff: `failed checks: ${failedChecks.join(', ')}` };
  },
}];
