// GRANT-BADGE-JOB-LIMITS — the seat badge carries, per job the grant allows, the hold one run reserves and its time cap, so an app
// (Atelier gen3d: src/kit/atelier-gen3d/runpod.ts reads badge.holds[job] · max_seconds) refuses «left < one hold» before asking and
// sizes its own wait to the relay's cap. 🔗 내부 문서 `COMPUTE-GRANT` §9j · No shadow mode: these scenes, then the class relay.
import { describe, expect, test } from 'bun:test';
import { holdMicros, parseGrantPolicy } from './policy.js';
import type { GrantProviderAdapter } from './providers.js';
import { makeGrantRelay } from './relay.js';
import { GrantStore } from './store.js';

const RELAY = 'http://relay.test';
// 출처: 내부 문서 `COMPUTE-GRANT` §9j sim fixture — a per-run priced Meshy pair, a per-hour GPU job, and one declared but not runnable
const policy = parseGrantPolicy({
  relay: { redeem_per_peer_per_min: 50 },
  jobs: {
    // 출처: 내부 문서 `COMPUTE-GRANT` §9j sim fixture
    'image-to-3d-meshy': { provider: 'meshy', meshy_task: 'image-to-3d', image: 'meshy-7.5', max_seconds: 600, usd_per_run: 0.6, output_fields: ['taskId'] },
    // 출처: 내부 문서 `COMPUTE-GRANT` §9j sim fixture
    'text-to-3d': { provider: 'meshy', image: 'meshy-7.5', max_seconds: 300, usd_per_run: 0.4, output_fields: ['taskId'] },
    // 출처: 내부 문서 `COMPUTE-GRANT` §9j sim fixture
    'gpu-probe': { provider: 'runpod', image: 'img', max_seconds: 60, max_usd_per_hour: 0.6, output_fields: ['gpu'] },
    // 출처: 내부 문서 `COMPUTE-GRANT` §9j sim fixture
    'future-job': { provider: 'meshy', image: null, max_seconds: 60, usd_per_run: 0.1, output_fields: [] },
  },
});
const ok = (id: string): GrantProviderAdapter => ({ id, run: async () => ({ ok: true, output: { taskId: 't', gpu: 'G' }, seconds: 1, costMicros: 1000 }) });

function world() {
  const store = new GrantStore(':memory:', () => new Date('2027-01-04T01:00:00Z'));
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: { meshy: ok('meshy'), runpod: ok('runpod') }, keyFor: async () => 'k', peer: () => 'p', record() {}, now: () => Date.parse('2027-01-04T01:00:00Z') });
  const call = async (path: string, token: string, body?: unknown) => {
    const r = await relay.handle(new Request(`${RELAY}${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}) }));
    return (await r.json()) as Record<string, any>;
  };
  // 출처: 내부 문서 `COMPUTE-GRANT` §9j sim fixture — one seat per grant, a share large enough for several runs
  const seatOn = (provider: string, allow: string[]) => {
    const g = store.createGrant({ label: 'Class', provider, secretRef: 's', budgetMicros: 5_000_000, perSeatMicros: 5_000_000, expiresAt: '2027-01-04T14:59:59.000Z', allow, runsPerHour: 20, concurrent: 1 });
    const r = store.redeem(store.share(g.id, 1, null).code, `install-${provider}-0000`, 'a');
    if (!r.ok) throw new Error(r.refusal);
    return r.token;
  };
  return { store, call, seatOn };
}

describe('GRANT-BADGE-JOB-LIMITS — per-job hold and time cap on the seat badge', () => {
  test('/v1/grant/me: holds and jobLimits for each allowed runnable job, the same hold the relay admits a run with · an unknown or not-runnable job is left out', async () => {
    const w = world();
    const token = w.seatOn('meshy', ['image-to-3d-meshy', 'text-to-3d', 'future-job', 'no-such-job']);
    const { badge } = await w.call('/v1/grant/me', token);
    expect(badge.holds).toEqual({ 'image-to-3d-meshy': holdMicros(policy.jobs['image-to-3d-meshy']!), 'text-to-3d': holdMicros(policy.jobs['text-to-3d']!) });
    expect(badge.holds['image-to-3d-meshy']).toBe(600_000);
    expect(badge.jobLimits).toEqual({ 'image-to-3d-meshy': { maxSeconds: 600 }, 'text-to-3d': { maxSeconds: 300 } });
    expect(badge.max_seconds).toBeUndefined(); // two jobs: no single number to guess
  });

  test('a one-job grant: badge.max_seconds · a run answers max_seconds and the badge again — the shape Atelier gen3d reads (holds[job] positive integer, leftMicros, max_seconds)', async () => {
    const w = world();
    const token = w.seatOn('runpod', ['gpu-probe']);
    const me = (await w.call('/v1/grant/me', token)).badge;
    expect(me).toMatchObject({ holds: { 'gpu-probe': holdMicros(policy.jobs['gpu-probe']!) }, jobLimits: { 'gpu-probe': { maxSeconds: 60 } }, max_seconds: 60 });
    const run = await w.call('/v1/grant/run', token, { job: 'gpu-probe' });
    expect(run).toMatchObject({ ok: true, max_seconds: 60, badge: { max_seconds: 60 } });
    // Atelier's own reading of a run receipt (runpod.ts · SeatRunLimits)
    const hold = run.badge.holds['gpu-probe'];
    expect(Number.isSafeInteger(hold) && hold > 0).toBe(true);
    expect(Number.isSafeInteger(run.badge.leftMicros) && run.badge.leftMicros >= hold).toBe(true);
  });

  test('a key grant (no relay job) carries no holds — nothing is made up', async () => {
    const w = world();
    const token = w.seatOn('runpod', ['llm-key']);
    const { badge } = await w.call('/v1/grant/me', token);
    expect(badge.holds).toBeUndefined();
    expect(badge.jobLimits).toBeUndefined();
  });
});
