import { mkdtempSync, rmSync } from 'node:fs';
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
  prompt: 'Move slowly to the front.', seconds: api.video.defaultSeconds,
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

export async function runVideoSeat(refused: boolean, seconds = input.seconds) {
  const root = mkdtempSync(join(tmpdir(), 'video-seat-'));
  const store = new GrantStore(join(root, 'store.db'));
  try {
    const grant = store.createGrant({
      label: 'NURION', provider: 'higgsfield', secretRef: 'fixture', allow: [job],
      budgetMicros: price * 2, perSeatMicros: price * 2, expiresAt: '2099-01-01T00:00:00Z',
      runsPerHour: policy.defaults.runsPerSeatPerHour, concurrent: policy.defaults.concurrentPerSeat,
    });
    const audit: GrantAuditRow[] = [];
    const calls: string[] = [];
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
      if (path === api.video.path) return refuseNext ? Response.json({ message: key }, { status: 422 })
        : Response.json({ status: 'queued', request_id: 'tour', status_url: new URL(statusPath, api.apiBase).href });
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
    const { token } = await redeem.json() as { token: string };
    const headers = { authorization: 'Bearer ' + token };
    const run = async () => {
      const response = await relay.handle(new Request(origin + '/v1/grant/run', {
        method: 'POST', headers, body: JSON.stringify({ job, input: { ...input, seconds } }),
      }));
      return await response.json() as { output?: { videoUrl?: string; format?: string }; error?: { code: string; message?: string } };
    };
    const first = await run();
    const url = first.output?.videoUrl;
    const downloaded = url?.startsWith(origin + '/v1/grant/files/') &&
      await (await relay.handle(new Request(url, { headers }))).text() === 'fixture movie';
    const firstCalls = calls.length;
    const ledger = store.db.query<{ kind: string; delta_micros: number }, []>(
      'SELECT kind, delta_micros FROM compute_grant_ledger ORDER BY rowid',
    ).all();
    const committed = store.committed(grant.id);
    const firstCopies = copies;
    refuseNext = false;
    const second = refused || !first.error ? await run() : undefined;
    const secondCalls = calls.length - firstCalls;
    const holds = store.db.query<{ n: number }, []>(
      "SELECT COUNT(*) n FROM compute_grant_ledger WHERE kind='hold'",
    ).get()!.n;
    store.revokeGrant(grant.id);
    const revoked = await run();
    const secretFree = !JSON.stringify([first, second, revoked, audit, ledger]).includes(key);
    return {
      held, committed, ledger, secretFree, calls, copies: firstCopies,
      secondCalls, holds, retried: !!second?.output?.videoUrl, detail: first.error?.message,
      video: !!downloaded && first.output?.format === 'mp4', failure: first.error?.code,
      second: second?.error?.code, revoked: revoked.error?.code,
    };
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: core, title: 'One paid seat run retains one tour video',
    async run(ctx) {
      const r = await runVideoSeat(false);
      ctx.recorder.event('grant.video.settlement', r);
      return r.video && r.copies === 1 && r.secretFree && r.held === price && r.committed === price &&
        r.ledger.some(row => row.kind === 'settle' && row.delta_micros === -price) && r.second === 'seat-cap-reached'
        ? { ok: true } : { ok: false, reason: 'video-settlement', diff: 'Check retained video and seat ledger' };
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
