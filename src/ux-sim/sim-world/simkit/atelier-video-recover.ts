import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import raw from '../../../../graphs/policies/compute-grant.yaml';
import { recoverVideoOnSeat, videoJob } from '../../../kit/compute-grant/client.js';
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
const input = { image_b64: 'iVBORw0KGgo=', prompt: 'Slow pan', seconds: api.seatVideo.defaultSeconds };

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
      if (path === api.seatVideo.path) {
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
  // Observe the real operations without replacing their decisions or writes.
  const operations = { admit: 0, settle: 0 };
  const admit = store.admitRun.bind(store);
  const settle = store.settle.bind(store);
  store.admitRun = (...args) => { operations.admit++; return admit(...args); };
  store.settle = (...args) => { operations.settle++; return settle(...args); };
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
    root, store, policy, calls, adapter, files, owner, other, fetch, input, operations, copies: () => copies,
    advance: (ms: number) => { time += ms; },
    run: () => post('run', { job, input }),
    recover: (seat = owner, request_id = 'req') => post('recover', { request_id }, seat),
    ledger: () => store.db.query('SELECT entry_id,kind,delta_micros FROM compute_grant_ledger ORDER BY rowid').all(),
    cost: () => store.committed(grant.id),
    secretFree: (...responses: unknown[]) => !JSON.stringify([audit, responses]).includes(key),
    close: () => { store.close(); if (ownedRoot) rmSync(root, { recursive: true, force: true }); },
  };
}

type Observation = { expected: unknown; observed: unknown };
type Case = { part: string; event: () => Promise<Observation>; expect: (x: Observation) => boolean };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const equals = (x: Observation) => same(x.expected, x.observed);
const observed = (expected: unknown, actual: unknown): Observation => ({ expected, observed: actual });

// Each case starts with a new real relay, database, and two seats. Only the remote API is fake.
async function withRecovery(event: (f: ReturnType<typeof recoveryFixture>, run: Awaited<ReturnType<ReturnType<typeof recoveryFixture>['run']>>) => Promise<Observation>, mode = 'cap') {
  const f = recoveryFixture(mode);
  try { return await event(f, await f.run()); } finally { f.close(); }
}

async function completion(f: ReturnType<typeof recoveryFixture>) {
  const before = f.ledger();
  const polls = f.calls.polls;
  f.calls.status = 'completed';
  const response = await f.recover();
  const url = response.body.output?.videoUrl;
  const content = url ? await (await f.fetch(url, { headers: { authorization: 'Bearer ' + f.owner.token } })).text() : null;
  return { response, content, before, polls };
}

async function checkParts(): Promise<string[]> {
  const cases: Case[] = [
    { part: 'C1.1', expect: equals, event: () => withRecovery(async (f, run) => {
      const c = await completion(f);
      return observed([502, 'poll-timeout', 'req', 200, 'mp4', 'fixture movie', 1, 1, 1, price, true, 1, 1],
        [run.status, run.body.error?.message, run.body.request_id, c.response.status, c.response.body.output?.format, c.content,
          f.calls.submits, f.calls.polls - c.polls, f.copies(), f.cost(), same(c.before, f.ledger()), f.operations.admit, f.operations.settle]);
    }) },
    { part: 'C1.2', expect: equals, event: () => withRecovery(async f => {
      const c = await completion(f); const polls = f.calls.polls; const copies = f.copies(); const replay = await f.recover();
      return observed([200, c.response.body.output?.videoUrl, 0, 0], [replay.status, replay.body.output?.videoUrl, f.calls.polls - polls, f.copies() - copies]);
    }) },
    { part: 'C2.1', expect: equals, event: () => withRecovery(async f => {
      const seatsPath = join(f.root, 'seats.json'); const outDir = join(f.root, 'out');
      writeFileSync(seatsPath, JSON.stringify({ seats: [f.owner] })); f.calls.status = 'completed';
      const result = await recoverVideoOnSeat({ seatsPath, requestId: 'req', outDir, fetch: f.fetch });
      const path = result.ok ? result.mp4Path : '';
      let bytes: string | null = null; try { bytes = readFileSync(path, 'utf8'); } catch {}
      return observed([true, true, 'fixture movie'], [result.ok, path.startsWith(outDir + sep) && path.endsWith('.mp4'), bytes]);
    }) },
    { part: 'C2.2', expect: equals, event: async () => {
      const f = recoveryFixture(); try {
        const seatsPath = join(f.root, 'seats.json'); const imagePath = join(f.root, 'image.png');
        writeFileSync(seatsPath, JSON.stringify({ seats: [f.owner] })); writeFileSync(imagePath, Buffer.from(f.input.image_b64, 'base64'));
        const result = await createSeatVideoRunner({ seatsPath, fetch: f.fetch }).run({ imagePath, outDir: f.root, seconds: f.input.seconds, prompt: f.input.prompt }, new AbortController().signal);
        return observed({ refused: 'engine-unavailable', request_id: 'req' }, result);
      } finally { f.close(); }
    } },
    { part: 'E1.1', expect: equals, event: () => withRecovery(async f => observed([404, 'not-found', true], await (async () => {
      const foreign = await f.recover(f.other); const unknown = await f.recover(f.owner, 'absent'); return [foreign.status, foreign.body.error?.code, same(foreign, unknown)];
    })())) },
    { part: 'E1.2', expect: equals, event: () => withRecovery(async f => observed([404, 'not-found', true], await (async () => {
      const unknown = await f.recover(f.owner, 'absent'); const foreign = await f.recover(f.other); return [unknown.status, unknown.body.error?.code, same(unknown, foreign)];
    })())) },
    { part: 'E1.3', expect: equals, event: () => withRecovery(async f => {
      f.advance(f.policy.recovery!.windowMs); const expired = await f.recover();
      const control = recoveryFixture();
      try { await control.run(); control.calls.status = 'completed'; const good = await control.recover();
        return observed([410, 'recover-expired', 200], [expired.status, expired.body.error?.code, good.status]);
      } finally { control.close(); }
    }) },
    { part: 'E1.4', expect: equals, event: () => withRecovery(async f => {
      f.calls.status = 'in_progress'; const limit = f.policy.recovery!.maxAttempts;
      const statuses = []; for (let i = 0; i < limit; i++) statuses.push((await f.recover()).status);
      const exhausted = await f.recover(); const control = recoveryFixture();
      try { await control.run(); control.calls.status = 'completed'; const good = await control.recover();
        return observed([Array(limit).fill(202), 429, 'recover-exhausted', 200], [statuses, exhausted.status, exhausted.body.error?.code, good.status]);
      } finally { control.close(); }
    }) },
    { part: 'E1.5', expect: equals, event: () => withRecovery(async f => {
      f.calls.status = 'in_progress'; const result = await f.recover(); return observed({ status: 202, body: { status: 'pending', request_id: 'req' } }, result);
    }) },
    { part: 'E1.6', expect: equals, event: () => withRecovery(async f => {
      f.calls.status = 'completed'; const polls = f.calls.polls; const pair = await Promise.all([f.recover(), f.recover()]);
      return observed([[200, 202], 1], [pair.map(x => x.status).sort(), f.calls.polls - polls]);
    }) },
    { part: 'E1.7', expect: equals, event: () => withRecovery(async f => {
      const before = f.ledger(); f.calls.status = 'failed'; const result = await f.recover();
      return observed([502, 'run-failed', true], [result.status, result.body.error?.code, same(before, f.ledger())]);
    }) },
    { part: 'E1.8', expect: equals, event: () => withRecovery(async f => {
      const claim = f.store.claimRecovery; f.store.claimRecovery = () => { throw new Error('store error'); };
      const refused = await f.recover(); f.store.claimRecovery = claim; f.calls.status = 'completed'; const good = await f.recover();
      return observed([503, 'unavailable', 200], [refused.status, refused.body.error?.code, good.status]);
    }) },
    { part: 'E1.9', expect: equals, event: () => withRecovery(async (f, run) => {
      const rows = f.store.db.query('SELECT request_id FROM compute_grant_ledger WHERE recover_state IS NOT NULL').all();
      const recovery = await f.recover(); return observed([429, 'rate-limited', usd(0), [], 404], [run.status, run.body.error?.code, run.body.cost, rows, recovery.status]);
    }, 'submit') },
    { part: 'E1.10', expect: equals, event: () => withRecovery(async f => {
      delete f.adapter.resume; const result = await f.recover(); return observed([409, 'recover-unsupported', 1], [result.status, result.body.error?.code, f.calls.submits]);
    }) },
    { part: 'E1.11', expect: equals, event: () => withRecovery(async (f, run) => {
      f.calls.status = 'completed'; const response = await f.recover(); return observed(true, f.secretFree(run, response));
    }) },
    { part: 'U1.1', expect: equals, event: () => withRecovery(async (f, run) => observed([502, 'poll-timeout', 'req', api.maxPolls, 1, price],
      [run.status, run.body.error?.message, run.body.request_id, f.calls.polls, f.calls.submits, f.cost()])) },
    { part: 'U1.2', expect: equals, event: () => withRecovery(async f => {
      const c = await completion(f); const replay = await f.recover();
      return observed([200, 'mp4', 'fixture movie', 200, c.response.body.output?.videoUrl, 1, 1, 1, price, true, 1, 1],
        [c.response.status, c.response.body.output?.format, c.content, replay.status, replay.body.output?.videoUrl,
          f.calls.polls - c.polls, f.calls.submits, f.copies(), f.cost(), same(c.before, f.ledger()), f.operations.admit, f.operations.settle]);
    }) },
    { part: 'U1.3', expect: equals, event: () => withRecovery(async f => {
      const result = await f.recover(f.other); return observed([404, 'not-found'], [result.status, result.body.error?.code]);
    }) },
  ];
  const failures: string[] = [];
  const descriptions: Record<string, string> = {
    'C1.1': 'The paid timeout did not recover correctly', 'C1.2': 'The retained video was not replayed correctly',
    'C2.1': 'The seat did not save the recovered mp4', 'C2.2': 'The runner did not return the timeout request id',
    'E1.1': 'The foreign seat was not refused identically', 'E1.2': 'The unknown id was not refused identically',
    'E1.3': 'The recovery window was not enforced', 'E1.4': 'The recovery attempt cap was not enforced',
    'E1.5': 'The running provider job was not pending', 'E1.6': 'Concurrent recovery did not make exactly one status call',
    'E1.7': 'The provider failure or ledger was incorrect', 'E1.8': 'The store error did not fail closed',
    'E1.9': 'The unbilled throttled job left a recovery row', 'E1.10': 'The provider without resume was not refused',
    'E1.11': 'The provider key appeared in a response or audit', 'U1.1': 'The rate-limited timeout did not bill or return its id correctly',
    'U1.2': 'The rate-limited job was not recovered and retained correctly', 'U1.3': 'The second seat was not refused',
  };
  for (const item of cases) {
    try {
      const value = await item.event();
      if (!item.expect(value)) failures.push(`${item.part} ${descriptions[item.part]}: expected ${JSON.stringify(value.expected)}, observed ${JSON.stringify(value.observed)}`);
    } catch (error) {
      failures.push(`${item.part} ${descriptions[item.part]}: expected completed check, observed ${String(error)}`);
    }
  }
  return failures;
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'ATELIER-VIDEO-RECOVER', title: 'Recover one billed movie on its original seat',
  async run(ctx) {
    const failures = await checkParts();
    if (failures.length) throw new Error(failures.join('\u2028'));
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
