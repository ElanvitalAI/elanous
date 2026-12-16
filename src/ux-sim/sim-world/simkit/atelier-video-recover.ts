import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import raw from '../../../../graphs/policies/compute-grant.yaml';
import { videoJob } from '../../../kit/compute-grant/client.js';
import { GrantFiles } from '../../../kit/compute-grant/files.js';
import { holdMicros, parseGrantPolicy, usd } from '../../../kit/compute-grant/policy.js';
import { higgsfieldAdapter } from '../../../kit/compute-grant/providers.js';
import { makeGrantRelay, type GrantAuditRow } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadHiggsfieldPolicy } from '../../../kit/higgsfield/auth.js';
import { video } from '../../../kit/studio-mcp/commands/video.js';
import { createSeatVideoRunner } from '../../../kit/studio-mcp/runner-video.js';
import type { SimWorldScenario } from '../types.js';
import { runVideoSeat } from './atelier-grant-higgsfield-video.js';

const api = loadHiggsfieldPolicy();
const key = 'synthetic-recovery-credential';
const origin = 'https://relay.test';
const FIXED_EPOCH_MS = Date.parse('2026-12-16T00:00:00Z');
const job = videoJob;
const spec = parseGrantPolicy(raw).jobs[job]!;
const price = holdMicros(spec);
const input = { image_b64: 'iVBORw0KGgo=', prompt: 'Slow pan', seconds: api.video.defaultSeconds };

// Shared with the adapter's 429 tests. No real transport, including the signed PUT.
export function throttledVideo(mode: string, secret: string, deadline: number) {
  const calls = { submits: 0, polls: 0, waits: [] as number[], status: '', uploads: 0, statusError: undefined as number | Error | undefined };
  let clock = 0;
  const status = api.statusPrefix + 'req' + api.statusSuffix;
  const adapter = higgsfieldAdapter({
    now: () => clock,
    sleep: async ms => { calls.waits.push(ms); if (mode === 'deadline') clock = deadline; },
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      if (path === api.uploadPath) {
        calls.uploads++;
        return Response.json({ upload_url: api.apiBase + '/put', public_url: api.apiBase + '/photo' });
      }
      if (init.method === 'PUT') return new Response(null);
      if (path === api.video.path) {
        calls.submits++;
        if (mode !== 'submit') return Response.json({ request_id: 'req', status_url: api.apiBase + status });
      } else if (path === status && init.method === 'GET') {
        calls.polls++;
        if (calls.statusError !== undefined) {
          if (calls.statusError instanceof Error) throw calls.statusError;
          return Response.json({ message: secret }, { status: calls.statusError });
        }
        if (calls.status || (mode === 'once' && calls.polls > 1)) {
          return Response.json({ status: calls.status || 'completed', video: { url: api.apiBase + '/movie' }, debug: secret });
        }
      } else throw new Error(secret);
      return Response.json({ message: secret }, { status: 429 });
    },
  });
  return { calls, adapter };
}

export function recoveryFixture(mode = 'cap', opts: { root?: string; nowMs?: number } = {}) {
  const ownedRoot = !opts.root;
  const root = opts.root ?? mkdtempSync(join(tmpdir(), 'recover-'));
  mkdirSync(root, { recursive: true });
  const policy = parseGrantPolicy(raw);
  let time = opts.nowMs ?? FIXED_EPOCH_MS;
  const store = new GrantStore(join(root, 'fixture.sqlite'), () => new Date(time));
  const grant = store.createGrant({
    label: 'NURION', provider: spec.provider, secretRef: 'fixture', allow: [job],
    budgetMicros: price, perSeatMicros: price, expiresAt: '2099-01-01T00:00:00Z',
    runsPerHour: policy.defaults.runsPerSeatPerHour, concurrent: policy.defaults.concurrentPerSeat,
  });
  const { code } = store.share(grant.id, 2, null);
  const redeem = (install: string) => {
    const seat = store.redeem(code, install, 'NURION');
    if (!seat.ok) throw new Error(seat.refusal);
    return { grant: grant.id, relay: origin, token: seat.token, seat: seat.seat.id, jobs: [job] };
  };
  const owner = redeem('fixture-owner');
  const other = redeem('fixture-other');
  const audit: GrantAuditRow[] = [];
  const { calls, adapter } = throttledVideo(mode, key, spec.maxSeconds * 1000);
  let copies = 0;
  const files = new GrantFiles(store.db, root, () => policy.files, { fetch: async url => {
    copies++;
    return url === api.apiBase + '/movie' ? new Response('fixture movie') : new Response(null, { status: 404 });
  } });
  const relay = makeGrantRelay({
    store, files, policy: () => policy, adapters: { [spec.provider]: adapter }, peer: () => 'fixture',
    now: () => time, keyFor: async () => key, record: row => audit.push(row),
  });
  const fetch = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
  const post = async (path: string, body: object, seat = owner) => {
    const response = await fetch(origin + '/v1/grant/' + path, {
      method: 'POST', headers: { authorization: 'Bearer ' + seat.token }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as {
      status?: string; request_id?: string; cost?: string; error?: { code: string; message?: string }; output?: { videoUrl?: string; format?: string };
    } };
  };
  return {
    root, store, policy, calls, adapter, files, owner, other, fetch, input, copies: () => copies,
    advance: (ms: number) => { time += ms; },
    run: () => post('run', { job, input }),
    recover: (seat = owner, request_id = 'req') => post('recover', { request_id }, seat),
    ledger: () => store.db.query('SELECT entry_id,kind,delta_micros FROM compute_grant_ledger ORDER BY rowid').all(),
    cost: () => store.committed(grant.id),
    secretFree: (...responses: unknown[]) => !JSON.stringify([audit, responses]).includes(key),
    close: () => { store.close(); if (ownedRoot) rmSync(root, { recursive: true, force: true }); },
  };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'ATELIER-VIDEO-RECOVER', title: 'Recover one billed movie on its original seat',
  async run(ctx) {
    const baseline = await runVideoSeat(false);
    const f = recoveryFixture('cap', { root: join(ctx.universeRoot, 'recover') });
    try {
      const run = await f.run();
      const before = f.ledger();
      const denied = await f.recover(f.other);
      f.calls.status = 'completed';
      const recovered = await f.recover(f.owner, run.body.request_id);
      const seatsPath = join(f.root, 'seats.json');
      writeFileSync(seatsPath, JSON.stringify({ seats: [f.owner] }));
      const mcp = await video.run({ cwd: f.root, runner: { run: async () => ({ refused: 'no-credit' }) },
        videoRunner: createSeatVideoRunner({ seatsPath, fetch: f.fetch }) }, { request_id: run.body.request_id, out_dir: 'movies' });
      const outDir = resolve(realpathSync(f.root), 'movies');
      const mcpRel = typeof mcp.mp4_path === 'string' ? relative(outDir, resolve(mcp.mp4_path)) : '';
      const mcpInOutDir = !!mcpRel && !isAbsolute(mcpRel) && mcpRel !== '..' && !mcpRel.startsWith('..' + sep);
      const mcpSaved = mcpInOutDir && typeof mcp.mp4_path === 'string' && readFileSync(mcp.mp4_path, 'utf8') === 'fixture movie';
      const replay = await f.recover();
      const url = recovered.body.output?.videoUrl;
      const downloaded = url && await (await f.fetch(url, { headers: { authorization: 'Bearer ' + f.owner.token } })).text();
      const unchanged = JSON.stringify(before) === JSON.stringify(f.ledger());
      ctx.recorder.event('grant.video.recovery', { mcpSaved, mcpInOutDir, unchanged, cost: f.cost(), polls: f.calls.polls,
        submits: f.calls.submits, copies: f.copies(), denied: denied.status, recovered: recovered.status });
      return mcpSaved && baseline.video && baseline.committed === price && run.status === 502 && run.body.error?.message === 'poll-timeout' &&
        run.body.request_id === 'req' && denied.status === 404 && recovered.status === 200 && recovered.body.cost === usd(0) &&
        recovered.body.output?.format === 'mp4' &&
        downloaded === 'fixture movie' && replay.body.output?.videoUrl === url && f.copies() === baseline.copies &&
        f.calls.submits === 1 && f.calls.uploads === 1 && f.calls.polls === api.maxPolls + 1 && unchanged &&
        f.cost() === baseline.committed && f.secretFree(run, denied, recovered, mcp, replay)
        ? { ok: true } : { ok: false, reason: 'video-recovery', diff: 'Check seat binding, retained movie and one settlement' };
    } finally { f.close(); }
  },
}];
