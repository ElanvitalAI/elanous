import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import raw from '../../../../graphs/policies/compute-grant.yaml';
import { GrantFiles } from '../../../kit/compute-grant/files.js';
import { holdMicros, parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { higgsfieldAdapter } from '../../../kit/compute-grant/providers.js';
import { makeGrantRelay, type GrantAuditRow } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadHiggsfieldPolicy } from '../../../kit/higgsfield/auth.js';
import type { SimWorldScenario } from '../types.js';

const core = 'ATELIER-GRANT-HIGGSFIELD-VIDEO';
const job = 'image-to-video-higgsfield';
const origin = 'https://relay.test';
const key = 'synthetic-video-instructor-credential';
const movie = 'https://media.test/tour.mp4';
const api = loadHiggsfieldPolicy();
const policy = parseGrantPolicy(raw);
const price = holdMicros(policy.jobs[job]!);
const input = {
  image_b64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  prompt: 'Move slowly to the front.', seconds: api.seatVideo.defaultSeconds,
};

// Give concurrency and budget room for two runs so only the job cap can refuse the second.
export function secondAdmission(id: string, settleFirst: boolean) {
  const store = new GrantStore(':memory:');
  try {
    const spec = policy.jobs[id]!;
    const hold = holdMicros(spec);
    const grant = store.createGrant({
      label: 'NURION', provider: spec.provider, secretRef: 'fixture', allow: [id],
      budgetMicros: hold * 2, perSeatMicros: hold * 2, expiresAt: '2099-01-01T00:00:00Z',
      runsPerHour: policy.defaults.runsPerSeatPerHour, concurrent: 2,
    });
    const seat = store.redeem(store.share(grant.id, 1, null).code, 'fixture-install-video', 'NURION');
    if (!seat.ok) throw new Error(seat.refusal);
    const admit = () => store.admitRun(seat.token, {
      id, runnable: true, holdMicros: hold, maxRunsPerSeat: spec.maxRunsPerSeat,
    });
    const first = admit();
    if (!first.ok) throw new Error(first.refusal);
    if (settleFirst) store.settle(grant.id, first.jobRef, hold, 0);
    const second = admit();
    return second.ok ? 'admitted' : second.refusal;
  } finally {
    store.close();
  }
}

type VideoSeatOptions = { concurrent?: boolean; root?: string };
type VideoResponse = {
  output?: { videoUrl?: string; format?: string };
  error?: { code: string; message?: string };
};

export async function runVideoSeat(refused: boolean, seconds = input.seconds, options: VideoSeatOptions = {}) {
  const parent = options.root ?? tmpdir();
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, 'video-seat-'));
  const store = new GrantStore(join(root, 'store.db'));
  try {
    const grant = store.createGrant({
      label: 'NURION', provider: 'higgsfield', secretRef: 'fixture', allow: [job],
      budgetMicros: price * 2, perSeatMicros: price * 2, expiresAt: '2099-01-01T00:00:00Z',
      runsPerHour: policy.defaults.runsPerSeatPerHour, concurrent: options.concurrent ? 2 : policy.defaults.concurrentPerSeat,
    });
    const audit: GrantAuditRow[] = [];
    const calls: string[] = [];
    const providerCallsBySeat = new Map<string, number>();
    let seatId = '';
    let releaseProvider = () => {};
    let providerEnteredResolve = () => {};
    const providerBarrier = new Promise<void>(resolve => { releaseProvider = resolve; });
    const providerEntered = new Promise<void>(resolve => { providerEnteredResolve = resolve; });
    const submissions: unknown[] = [];
    let refuseNext = refused;
    let held = 0;
    let copies = 0;
    const statusPath = api.statusPrefix + 'tour' + api.statusSuffix;
    const adapter = higgsfieldAdapter({ fetch: async (url, init) => {
      const path = new URL(url).pathname;
      calls.push(init.method + ' ' + path);
      if (path === api.uploadPath) {
        held = store.committed(grant.id);
        return Response.json({ upload_url: 'https://media.test/upload', public_url: 'https://media.test/photo' });
      }
      if (path === '/upload') return new Response(null);
      if (path === api.seatVideo.path) {
        submissions.push({ authorization: new Headers(init.headers).get('authorization') === 'Key ' + key, body: JSON.parse(String(init.body)) });
        providerCallsBySeat.set(seatId, (providerCallsBySeat.get(seatId) ?? 0) + 1);
        if (options.concurrent && providerCallsBySeat.get(seatId) === 1) {
          providerEnteredResolve();
          await providerBarrier;
        }
        return refuseNext ? Response.json({ message: key }, { status: 422 })
          : Response.json({ status: 'queued', request_id: 'tour', status_url: new URL(statusPath, api.apiBase).href });
      }
      if (path === statusPath) return Response.json({ status: 'completed', video: { url: movie }, debug: key });
      throw new Error('unexpected request');
    } });
    const files = new GrantFiles(store.db, root, () => policy.files, { fetch: async url => {
      copies++;
      return url === movie ? new Response('fixture movie') : new Response(null, { status: 404 });
    } });
    const relay = makeGrantRelay({
      store, files, policy: () => policy, adapters: { higgsfield: adapter }, peer: () => 'fixture',
      keyFor: async () => key, record: row => audit.push(row),
    });
    const { code } = store.share(grant.id, 2, null);
    const redeem = await relay.handle(new Request(origin + '/v1/grant/redeem', {
      method: 'POST', body: JSON.stringify({ code, install: 'fixture-install-video', name: 'NURION' }),
    }));
    if (!redeem.ok) throw new Error('fixture seat refused');
    const redeemed = await redeem.json() as { token: string; seat: string };
    const { token } = redeemed;
    seatId = redeemed.seat;
    const headers = { authorization: 'Bearer ' + token };
    const run = async (requestKey: string): Promise<VideoResponse> => {
      const response = await relay.handle(new Request(origin + '/v1/grant/run', {
        method: 'POST', headers: { ...headers, 'idempotency-key': requestKey },
        body: JSON.stringify({ job, input: { ...input, seconds } }),
      }));
      return await response.json() as VideoResponse;
    };
    let concurrentSecond: VideoResponse | undefined;
    const first = options.concurrent
      ? await (async () => {
        const firstRun = run('same-moment-video-key');
        await providerEntered;
        try {
          concurrentSecond = await run('other-moment-video-key');
        } finally {
          releaseProvider();
        }
        return await firstRun;
      })()
      : await run('first-video-key');
    const url = first.output?.videoUrl;
    const downloaded = url?.startsWith(origin + '/v1/grant/files/') &&
      await (await relay.handle(new Request(url, { headers }))).text() === 'fixture movie';
    const firstCalls = calls.length;
    const firstProviderCalls = providerCallsBySeat.get(seatId) ?? 0;
    const ledger = store.db.query<{ kind: string; delta_micros: number }, []>(
      'SELECT kind, delta_micros FROM compute_grant_ledger ORDER BY rowid',
    ).all();
    const committed = store.committed(grant.id);
    const firstCopies = copies;
    refuseNext = false;
    const second = refused || !first.error ? await run('second-video-key') : undefined;
    const secondCalls = calls.length - firstCalls;
    const secondProviderCalls = (providerCallsBySeat.get(seatId) ?? 0) - firstProviderCalls;
    const sameKey = first.output?.videoUrl ? await run('first-video-key') : undefined;
    const sameKeyProviderCalls = providerCallsBySeat.get(seatId) ?? 0;
    const holds = store.db.query<{ n: number }, []>(
      "SELECT COUNT(*) n FROM compute_grant_ledger WHERE kind='hold'",
    ).get()!.n;
    store.revokeGrant(grant.id);
    const revoked = await run('revoked-video-key');
    const secretFree = !JSON.stringify([first, second, sameKey, concurrentSecond, revoked, audit, ledger]).includes(key);
    return {
      held, committed, ledger, secretFree, calls, submissions: submissions.slice(0, firstCalls ? 1 : 0), copies: firstCopies,
      firstProviderCalls, afterSecondProviderCalls: firstProviderCalls + secondProviderCalls, sameKeyProviderCalls,
      secondCalls, holds, retried: !!second?.output?.videoUrl, detail: first.error?.message,
      video: !!downloaded && first.output?.format === 'mp4', failure: first.error?.code,
      second: second?.error?.code, revoked: revoked.error?.code,
    };
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

type Observation = Awaited<ReturnType<typeof runVideoSeat>>;

type Part = { part: string; event: Observation; expect: string; observed: (r: Observation) => unknown; wanted: unknown };
function checkParts(parts: Part[]): string | undefined {
  const failed: string[] = [];
  for (const { part, event, expect, observed, wanted } of parts) {
    let value: unknown;
    try { value = observed(event); } catch (error) { value = String(error); }
    if (JSON.stringify(value) !== JSON.stringify(wanted)) {
      failed.push(`${part} ${expect}: expected ${JSON.stringify(wanted)}, observed ${JSON.stringify(value)}`);
    }
  }
  return failed.length ? failed.join('\u2028') : undefined;
}
const settled = (r: Observation) => r.ledger.filter(x => x.kind === 'settle').map(x => -x.delta_micros);
const heldRows = (r: Observation) => r.ledger.filter(x => x.kind === 'hold').map(x => -x.delta_micros);
const videoResult = (r: Observation) => [r.video, r.copies, r.calls.filter(x => x === 'POST ' + api.seatVideo.path).length, r.submissions];
const expectedVideo = [true, 1, 1, [{ authorization: true, body: { image_url: 'https://media.test/photo', prompt: input.prompt, duration: input.seconds, resolution: api.seatVideo.resolution } }]];
const admission = (r: Observation) => [r.video, r.second, r.secondCalls];
const settlement = (r: Observation) => [heldRows(r), settled(r)];

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: core, title: 'One paid seat run retains one tour video',
    async run(ctx) {
      const r = await runVideoSeat(false, input.seconds, { root: ctx.universeRoot });
      const concurrent = await runVideoSeat(false, input.seconds, { concurrent: true, root: ctx.universeRoot });
      ctx.recorder.event('grant.video.settlement', { ...r, concurrent });
      const checks: Array<[string, number, number]> = [
        ['first run provider calls', 1, r.firstProviderCalls],
        ['second run provider calls', 1, r.afterSecondProviderCalls],
        ['same request key provider calls', 1, r.sameKeyProviderCalls],
        ['concurrent provider calls', 1, concurrent.firstProviderCalls],
        ['concurrent holds', 1, concurrent.holds],
        ['concurrent held amount', 400000, concurrent.held],
        ['concurrent committed amount', 400000, concurrent.committed],
      ];
      const failures = checks.filter(([, expected, observed]) => expected !== observed)
        .map(([name, expected, observed]) => `${name}: expected ${expected}, observed ${observed}`);
      if (failures.length) return { ok: false, reason: 'video-provider-calls', diff: failures.join('; ') };
      const parts: Part[] = [
        { part: 'C1.1', event: r, expect: 'one seat render becomes one video', observed: videoResult, wanted: expectedVideo },
        { part: 'C1.2', event: r, expect: 'first run admitted and second capped without provider call', observed: admission, wanted: [true, 'seat-cap-reached', 0] },
        { part: 'C1.3', event: r, expect: 'fixed price in micro-dollars', observed: settled, wanted: [400000] },
        { part: 'C1.4', event: r, expect: 'one hold equals one settlement', observed: settlement, wanted: [[400000], [400000]] },
        { part: 'U1.1', event: r, expect: 'fake Higgsfield receives one render and returns one video', observed: videoResult, wanted: expectedVideo },
        { part: 'U1.2', event: r, expect: 'first fake-provider run admitted and second capped', observed: admission, wanted: [true, 'seat-cap-reached', 0] },
        { part: 'U1.3', event: r, expect: 'fake-provider run fixed price in micro-dollars', observed: settled, wanted: [400000] },
        { part: 'U1.4', event: r, expect: 'fake-provider hold equals settlement', observed: settlement, wanted: [[400000], [400000]] },
      ];
      const failure = checkParts(parts);
      if (failure) return { ok: false, reason: failure, diff: failure };
      const finalChecks: Array<[string, unknown, unknown]> = [
        ['video', true, r.video], ['copies', 1, r.copies], ['secret free', true, r.secretFree],
        ['held', 400000, r.held], ['committed', 400000, r.committed],
        ['settlement exists', true, r.ledger.some(row => row.kind === 'settle' && row.delta_micros === -400000)],
        ['second refusal', 'seat-cap-reached', r.second],
      ];
      const finalFailures = finalChecks.filter(([, expected, observed]) => expected !== observed)
        .map(([name, expected, observed]) => `${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      return finalFailures.length ? { ok: false, reason: 'video-settlement', diff: finalFailures.join('; ') } : { ok: true };
    },
  },
  {
    id: core + '-EDGES', title: 'Cap, revoke and release on provider refusal',
    async run(ctx) {
      const paid = await runVideoSeat(false);
      const denied = await runVideoSeat(true);
      const invalid = await Promise.all([12, 15].map(seconds => runVideoSeat(false, seconds)));
      const uncapped = ['image-to-3d-meshy', 'gpu-probe'].map(id => secondAdmission(id, true));
      ctx.recorder.event('grant.video.edges', { paid, denied, invalid, uncapped });
      const parts: Part[] = [
        { part: 'E1.1', event: paid, expect: 'first run admitted and second seat capped', observed: admission, wanted: [true, 'seat-cap-reached', 0] },
        { part: 'E1.2', event: paid, expect: 'active grant admitted and revoked grant refused', observed: r => [r.video, r.revoked], wanted: [true, 'grant-revoked'] },
        { part: 'E1.3', event: denied, expect: 'provider refusal releases the held amount', observed: r => [r.failure, r.held, r.committed, r.ledger.filter(x => x.kind === 'release').map(x => x.delta_micros)], wanted: ['run-failed', 400000, 0, [400000]] },
        { part: 'E1.4', event: paid, expect: 'no raw key exposed', observed: r => r.secretFree, wanted: true },
        { part: 'E1.4', event: denied, expect: 'no raw key exposed on provider failure', observed: r => r.secretFree, wanted: true },
      ];
      const failure = checkParts(parts);
      if (failure) return { ok: false, reason: failure, diff: failure };
      return uncapped.every(result => result === 'admitted') &&
        paid.video && paid.secondCalls === 0 && paid.holds === 1 && paid.second === 'seat-cap-reached' && paid.revoked === 'grant-revoked' && paid.secretFree &&
        denied.retried && denied.failure === 'run-failed' && denied.held === price && denied.committed === 0 && denied.copies === 0 &&
        denied.secretFree && denied.ledger.some(row => row.kind === 'release' && row.delta_micros === price) &&
        invalid.every(r => r.failure === 'run-failed' && r.detail === 'unsupported-input' && !r.calls.length &&
          r.committed === 0 && r.secretFree && r.ledger.some(row => row.kind === 'settle' && row.delta_micros === 0) &&
          r.ledger.some(row => row.kind === 'release' && row.delta_micros === price))
        ? { ok: true } : { ok: false, reason: 'video-edges', diff: 'Check seat refusals and released hold' };
    },
  },
];
