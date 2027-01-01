// SPOT-FAILED-HOLD-FOR-LOOK: exercise the real ops-value and spot onboarding/retirement doors.
import { join } from 'node:path';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { onboardHostAsync, preparationSteps } from '../../../res-graphs/onboard-door.js';
import { emptyFleet, loadFleet, loadSpotPolicy, nodeRetire, poolBodies, saveFleet, type SpotDeps, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-FAILED-HOLD-FOR-LOOK',
  title: 'An operator holds a failed spot without work, preserves its output and retires it at expiry',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'res');
    const stateRoot = join(ctx.universeRoot, 'hq');
    const now = new Date('2026-12-26T12:00:00Z');
    const host = 'spot-look-test';
    const output = `first line of diagnostic\n${'x'.repeat(2000)}\nlast line of diagnostic`;
    const incident = await onboardHostAsync(root, host, { requester: 'guardian-spot', reason: 'synthetic failed onboarding' }, {
      now, spot: true, registryHealth() {},
      actuate: async () => ({ status: 1, stdout: output, stderr: 'synthetic failure' }),
    });
    const policy = loadSpotPolicy();
    const offer = policy.offers.find(o => o.provider === 'aws' && o.market === 'spot');
    if (!offer || incident.outcome !== 'incident') return simWorldFailure('fixture did not produce a failed spot onboarding');
    const worker: SpotWorker = { host, offerId: offer.id, provider: 'aws', market: 'spot', region: offer.region, zone: offer.zone,
      type: offer.type, instanceId: 'i-testlook', publicIp: null, tailnetIp: null, hourlyUsd: offer.maxHourlyUsd,
      state: 'failed', launchedAt: now.toISOString(), stateAt: now.toISOString(), why: incident.reason };
    let terminations = 0;
    const act = (step: string) => {
      if (step === 'terminate') { terminations++; return { status: 0, stdout: '{}', stderr: '' }; }
      return { status: 1, stdout: '', stderr: 'synthetic unavailable' };
    };
    const deps: SpotDeps = { root, stateRoot, seatState: root, now, policy, leases: () => [],
      jev: async () => { throw new Error('unexpected decision'); }, incident: null, ratesTsv: () => '', rosterSampleMin: () => 0,
      facts: { register() {}, retire() {} }, meter() {}, spot: act, res: act, spotAsync: async step => act(step) };
    saveFleet(deps, { ...emptyFleet(), workers: [worker] });
    // Reject invalid or unbounded asks at the real write door before accepting the bounded hold.
    const key = 'guardian-spot-workers.yaml#failed_hold.host';
    for (const invalid of [
      { value: host }, { value: host, untilMs: +now + 61 * 60_000 },
      { value: '../other', untilMs: +now + 30 * 60_000 }, { value: host, untilMs: +now },
    ]) {
      const result = await setOpsValue({ key, by: 'GUARDIAN', why: 'invalid hold', ...invalid }, { stateRoot, now });
      if (result.ok) return simWorldFailure(`invalid hold accepted: ${JSON.stringify(invalid)}`);
    }
    const request = await setOpsValue({ key: 'guardian-spot-workers.yaml#failed_hold.host', value: host, by: 'GUARDIAN',
      why: 'Inspect failed onboarding', untilMs: +now + 30 * 60_000 }, { stateRoot, now });
    const held = await nodeRetire(deps, host);
    if (held.outcome !== 'fail' || !Array.isArray(held.held) || !held.held.includes(host)) return simWorldFailure(`retirement did not report the held host: ${JSON.stringify(held)}`);
    const after = loadFleet(root).workers.find(w => w.host === host);
    if (after?.state !== 'failed') return simWorldFailure(`held host did not remain failed: ${JSON.stringify(after)}`);
    const servable = poolBodies(loadFleet(root)).some(row => row.host === host);
    // Search only the isolated HQ/RES roots, not the incident's deliberately short receipt.
    const containsOutput = (dir: string): boolean => existsSync(dir) && readdirSync(dir, { withFileTypes: true }).some(entry => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return containsOutput(path);
      return entry.isFile() && readFileSync(path, 'utf8').includes(JSON.stringify(output).slice(1, -1));
    });
    const fullOutput = containsOutput(root) || containsOutput(stateRoot);
    ctx.recorder.event('spot.failed-hold', { doorAccepted: request.ok, incident: incident.outcome, state: after?.state, terminations, servable, fullOutput });
    if (!request.ok || Number(terminations) !== 0 || servable || !fullOutput) return simWorldFailure(
      `bounded hold unavailable: door=${JSON.stringify(request)} terminations=${terminations} servable=${servable} fullOutput=${fullOutput}`,
      'failed spot was not held with its full output');
    await nodeRetire({ ...deps, now: new Date(+now + 31 * 60_000) }, host);
    if (Number(terminations) !== 1) return simWorldFailure(`expected one termination after expiry, got ${terminations}`);
    return { ok: true };
  },
}, {
  id: 'SPOT-FAILED-OUTPUT-KEEPS-NO-KEY',
  title: 'A failed step that prints a key leaves its reason on disk but not the key; a failed auth step leaves only its exit code',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'res');
    const now = new Date('2026-12-26T12:00:00Z');
    // A made-up token in the shape the shared masking knows (github-token); it is no real key.
    const fake = `ghp_${'Z9'.repeat(18)}`;
    const reason = 'fatal: catalog unreachable at step detect';
    const files = (host: string) => { const f = join(root, 'onboard-output', `${host}.jsonl`); return existsSync(f) ? readFileSync(f, 'utf8') : ''; };
    // 1. an ordinary step fails and prints the key next to its reason
    await onboardHostAsync(root, 'spot-key-detect', { requester: 'guardian-spot', reason: 'synthetic failed detect' }, {
      now, spot: true, registryHealth() {},
      actuate: async () => ({ status: 3, stdout: `token ${fake}\n${reason}`, stderr: `using ${fake}` }),
    });
    const detect = files('spot-key-detect');
    // 2. the auth step fails and prints the key
    const steps = preparationSteps(root, 'spot-key-auth', { requester: 'guardian-spot', reason: 'synthetic failed auth' }, {
      now, spot: true, smokePr: '1', registryHealth() {},
      actuate: async (step: string) => step === 'auth' ? { status: 7, stdout: `lease ${fake}`, stderr: `login failed for ${fake}` } : { status: 0, stdout: '', stderr: '' },
    });
    await steps.logins();
    const auth = files('spot-key-auth');
    const seen = { detectSaved: detect.length > 0, detectHasKey: detect.includes(fake), detectHasReason: detect.includes(reason),
      authSaved: auth.length > 0, authHasKey: auth.includes(fake), authHasOutput: auth.includes('lease ') || auth.includes('login failed'), authSaysCode: auth.includes('auth step failed, exit code 7') };
    ctx.recorder.event('spot.failed-output-no-key', seen);
    if (!seen.detectSaved || seen.detectHasKey || !seen.detectHasReason) return simWorldFailure(`ordinary step output: ${JSON.stringify(seen)}`, 'a failed step kept a key or lost its reason');
    if (!seen.authSaved || seen.authHasKey || seen.authHasOutput || !seen.authSaysCode) return simWorldFailure(`auth step output: ${JSON.stringify(seen)}`, 'a failed auth step kept its output');
    return { ok: true };
  },
}];
