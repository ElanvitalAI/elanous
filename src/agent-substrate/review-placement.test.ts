// REVIEW-REMOTE-PLACEMENT: `self review` picks where its body runs — mshq (review_cap 0) → remote · remote down → wait (run 0).
import { describe, expect, test } from 'bun:test';
import { opAllowsReviewOverCap } from './self-review-cli.js';
import { decideReviewPlacement, EX_TEMPFAIL, filesBackCommand, mergeOutboxRows, seedOutboxTar, loadReviewPlacementPolicy, placeSelfReview, prNumbersOf, remoteReviewCommand, selfReviewArgvOf, type PlacementHost, type PlacementRunDeps } from './review-placement.js';

const HOSTS: PlacementHost[] = [
  { host: 'msb1', cap: 16, load1: 20, ncpu: 24 },   // 출처: #43111 test fixture — 0.83 load per cpu (busier remote)
  { host: 'minim5', cap: 8, load1: 2, ncpu: 10 },   // 출처: #43111 test fixture — 0.2 load per cpu (idlest remote)
  { host: 'gcp1', cap: 0, load1: 0, ncpu: 8 },      // 출처: #43111 test fixture — review_cap 0 is never picked
  { host: 'mshq', cap: 0, load1: 140, ncpu: 18 },   // 출처: #43111 test fixture — 12-06 18:5x mshq (review_cap 0 · load 140)
];
const policy = loadReviewPlacementPolicy();

function sim(o: { localCap: number | null; refuse?: Set<string>; hosts?: PlacementHost[]; allow?: number[] }) {
  const rows: Array<{ event: string; data: Record<string, unknown> }> = [];
  const calls: Array<{ host: string; command: string }> = [];
  let t = 0;
  const d: PlacementRunDeps = {
    ssh: (host, command) => { calls.push({ host, command }); return { rc: o.refuse?.has(host) ? 255 : 0, stdout: Buffer.alloc(0) }; },
    localFiles: () => null, takeFiles: () => {}, overCapAllow: () => o.allow ?? null,
    seedOutbox: () => null, mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => 'c1',
    hosts: () => ({ localCap: o.localCap, hosts: o.hosts ?? HOSTS }),
    sleep: (ms) => { t += ms; }, now: () => t,
    log: (event, data) => { rows.push({ event, data }); },
  };
  return { d, rows, calls };
}
const run = async (d: PlacementRunDeps, env: NodeJS.ProcessEnv = {}) =>
  placeSelfReview({ localHost: 'mshq', reviewArgv: ['43107', '--json', '--save', 'land'], prArgs: ['43107'], env, policy }, d);

describe('REVIEW-REMOTE-PLACEMENT', () => {
  test('decide: cap 0 here → remote hosts with cap > 0, idlest first · cap > 0 or no row → local · placed env → local', () => {
    expect(decideReviewPlacement({ localHost: 'mshq', localCap: 0, hosts: HOSTS, env: {}, hostsTriedMax: 3 })).toMatchObject({ kind: 'remote', hosts: ['minim5', 'msb1'] });
    expect(decideReviewPlacement({ localHost: 'msb1', localCap: 16, hosts: HOSTS, env: {}, hostsTriedMax: 3 }).kind).toBe('local');
    expect(decideReviewPlacement({ localHost: 'dev', localCap: null, hosts: HOSTS, env: {}, hostsTriedMax: 3 }).kind).toBe('local');
    expect(decideReviewPlacement({ localHost: 'mshq', localCap: 0, hosts: HOSTS, env: { ELANOUS_REVIEW_PLACED: '1' }, hostsTriedMax: 3 }).kind).toBe('local');
    expect(decideReviewPlacement({ localHost: 'mshq', localCap: 0, hosts: [HOSTS[2]!, HOSTS[3]!], env: {}, hostsTriedMax: 3 }).kind).toBe('wait');
  });

  test('scene: a call on mshq runs on the idlest remote host — a remote-run row, nothing reviewed here', async () => {
    const { d, rows, calls } = sim({ localCap: 0 });
    expect(await run(d)).toBe(0);
    const review = calls.find(c => c.command.includes(' self review '));
    expect(review?.host).toBe('minim5');
    expect(review?.command).toContain("ELANOUS_REVIEW_PLACED=1");
    expect(review?.command).toContain("self review '43107' '--json' '--save' 'land'");
    expect(rows.map(r => r.event)).toEqual(['decision', 'done']);
    expect(rows[1]!.data).toMatchObject({ host: 'minim5', rc: 0 });
  });

  test('scene: the idlest host is down → the next host takes it', async () => {
    const { d, rows, calls } = sim({ localCap: 0, refuse: new Set(['minim5']) });
    expect(await run(d)).toBe(0);
    expect(calls.filter(c => c.command.includes(' self review ')).map(c => c.host)).toEqual(['minim5', 'msb1']);
    expect(rows.map(r => r.event)).toEqual(['decision', 'host-refused', 'done']);
  });

  test('scene: every remote host down → wait rows here (no review body runs) → EX_TEMPFAIL past wait_max_min', async () => {
    const { d, rows } = sim({ localCap: 0, refuse: new Set(['minim5', 'msb1']) });
    expect(await run(d)).toBe(EX_TEMPFAIL);
    expect(rows.filter(r => r.event === 'wait').length).toBeGreaterThan(0); // 출처: #43111 — at least one wait row before the expiry
    expect(rows.at(-1)!.event).toBe('wait-expired');
  });

  test('a review result failure is the review answer, not a host refusal (no second host)', async () => {
    const calls: string[] = [];
    const { d } = sim({ localCap: 0 });
    const d2: PlacementRunDeps = { ...d, ssh: (host, command) => { if (command.includes(' self review ')) calls.push(host); return { rc: command.includes(' self review ') ? 1 : 0 }; } };
    expect(await run(d2)).toBe(1);
    expect(calls).toEqual(['minim5']);
  });

  test('argv helpers', () => {
    expect(selfReviewArgvOf(['bun', 'elanous.mjs', '--config-dir', '/x', 'self', 'review', '42', '--full'])).toEqual(['42', '--full']);
    expect(prNumbersOf(['42', '#43', 'https://github.com/o/r/pull/44', '45,46'])).toEqual([42, 43, 44, 45, 46]);
    expect(remoteReviewCommand(policy, ["it's"])).toContain(`'it'\\''s'`);
  });

  test('REVIEW-REMOTE-HQ-VERDICTS: the HQ allowlist travels with the call — allowed on HQ → allowed on the remote · not on HQ → refused', async () => {
    const allowed = sim({ localCap: 0, allow: [43105, 43107] });
    await run(allowed.d);
    const cmd = allowed.calls.find(c => c.command.includes(' self review '))!.command;
    expect(cmd).toContain("ELANOUS_REVIEW_OVERCAP_ALLOW='43107'"); // only this call's PRs
    const remoteEnv = (c: string): NodeJS.ProcessEnv => ({ ELANOUS_REVIEW_PLACED: '1', ELANOUS_REVIEW_OVERCAP_ALLOW: /ELANOUS_REVIEW_OVERCAP_ALLOW='([^']*)'/.exec(c)![1]!,
      ELANOUS_TRAFFIC_SIGNAL: '/nonexistent/remote-seat-state/traffic.json' });
    expect(opAllowsReviewOverCap('43107', remoteEnv(cmd))).toBe(true);
    const none = sim({ localCap: 0, allow: [43105] });
    await run(none.d);
    const cmd2 = none.calls.find(c => c.command.includes(' self review '))!.command;
    expect(cmd2).toContain("ELANOUS_REVIEW_OVERCAP_ALLOW=''");
    expect(opAllowsReviewOverCap('43107', remoteEnv(cmd2))).toBe(false);
  });

  test('a placed body never reads the review host traffic.json (its own list would grant)', () => {
    const { mkdtempSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
    const dir = mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'rp-'));
    const traffic = require('node:path').join(dir, 'traffic.json');
    writeFileSync(traffic, JSON.stringify({ reviewOverCapAllow: [43107] }));
    expect(opAllowsReviewOverCap('43107', { ELANOUS_TRAFFIC_SIGNAL: traffic })).toBe(true);   // caller host: reads its own
    expect(opAllowsReviewOverCap('43107', { ELANOUS_TRAFFIC_SIGNAL: traffic, ELANOUS_REVIEW_PLACED: '1' })).toBe(false); // placed: HQ grant only
  });

  test('REVIEW-REMOTE-OUTBOX scene: one remote review → the HQ ledger holds its request·result rows and the review KPI reads them · a retried merge adds 0 · the review host ledger stays empty', () => {
    const { mkdtempSync, existsSync } = require('node:fs') as typeof import('node:fs');
    const { join } = require('node:path') as typeof import('node:path');
    const os = require('node:os') as typeof import('node:os');
    const { liveReviewIo, readLandReviewLive } = require('../kit/stage-ledger/review-live.js') as typeof import('../kit/stage-ledger/review-live.js');
    const { requestReview, assignReview, startReviewRun, recordReviewResult } = require('../kit/stage-ledger/review.js') as typeof import('../kit/stage-ledger/review.js');
    const { reviewLedgerRoot } = require('./self-review-cli.js') as typeof import('./self-review-cli.js');
    const hq = mkdtempSync(join(os.tmpdir(), 'hq-root-'));
    const remoteRoot = mkdtempSync(join(os.tmpdir(), 'remote-root-'));
    const outbox = join(remoteRoot, 'review-outbox', 'c1');
    const head = 'a'.repeat(40);
    // the placed body: its ledger root is the outbox, never the review host's instance root
    const env = { ELANOUS_REVIEW_PLACED: '1', ELANOUS_REVIEW_OUTBOX: outbox };
    expect(reviewLedgerRoot(env)).toBe(outbox);
    const io = liveReviewIo(reviewLedgerRoot(env))!;
    const now = new Date('2026-12-06T11:00:00Z');
    requestReview(io, { pr: 43107, head, actor: 'OP', via: 'self-review', reason: 'direct self review' }, now);
    assignReview(io, { pr: 43107, head, actor: 'OP', via: 'self-review', reviewer: 'gpt-6.1-terra', engine: 'gpt-6.1-terra', slotToken: null }, now);
    startReviewRun(io, { pr: 43107, head, actor: 'OP', via: 'self-review', reviewer: 'gpt-6.1-terra', engine: 'gpt-6.1-terra', slotToken: null, pid: 1 }, now);
    recordReviewResult(io, { pr: 43107, head, actor: 'OP', via: 'self-review', reviewer: 'gpt-6.1-terra', model: 'gpt-6.1-terra', reviewed: true, verdict: 'pass', securityFindings: [], must: [], edge: [] }, now);
    expect(existsSync(join(remoteRoot, 'stage-ledger'))).toBe(false); // review host ledger: 0 writes
    // the caller merges what came back
    const first = mergeOutboxRows(outbox, hq);
    expect(first['stage-ledger/review.jsonl']).toBeGreaterThan(3); // 출처: #43111 — request · assign · start · result rows
    expect(readLandReviewLive(hq, 43107, head)?.verdict).toBe('pass');
    expect(mergeOutboxRows(outbox, hq)['stage-ledger/review.jsonl']).toBe(0); // retry-safe
    // a second call seeds from the HQ rows of that PR — seeded rows are not appended again
    expect(seedOutboxTar(hq, [43107])).not.toBeNull();
    expect(seedOutboxTar(hq, [99999])).toBeNull();
  });
});

// REVIEW-PLACED-FILES-BACK (12-06 P0) — literal scene: minim5 held pr-43112-55a8b930a041.json (Terra · 19:59 KST) and no
// `*-43112.json`; the old `ls *-43112-*.json *-43112.json` died on zsh NOMATCH → an empty tar → the HQ never saw the review.
describe('placed review files come back under every login shell', () => {
  const { mkdtempSync, writeFileSync, rmSync, existsSync } = require('node:fs') as typeof import('node:fs');
  const { join } = require('node:path') as typeof import('node:path');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
  const names = (tar: Buffer) => spawnSync('tar', ['-tf', '-'], { input: tar }).stdout.toString().split('\n').filter(Boolean).sort();
  for (const shell of ['/bin/zsh', '/bin/bash', '/bin/sh'].filter(sh => existsSync(sh))) {
    test(`${shell}: one pattern matching nothing still brings the others back`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'rp-back-'));
      try {
        writeFileSync(join(dir, 'pr-43112-55a8b930a041.json'), '{}');
        writeFileSync(join(dir, 'pr-43112-b7b6afc21b98.json'), '{}');
        writeFileSync(join(dir, 'pr-431120-aaaaaaaaaaaa.json'), '{}');   // another PR number with the same prefix
        writeFileSync(join(dir, 'review-loop-breaker-43105.json'), '{}');
        const one = spawnSync(shell, ['-c', filesBackCommand(dir, [43112])]);
        expect(names(one.stdout as Buffer)).toEqual(['pr-43112-55a8b930a041.json', 'pr-43112-b7b6afc21b98.json']);
        const two = spawnSync(shell, ['-c', filesBackCommand(dir, [43112, 43105])]);
        expect(names(two.stdout as Buffer)).toEqual(['pr-43112-55a8b930a041.json', 'pr-43112-b7b6afc21b98.json', 'review-loop-breaker-43105.json']);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });
  }
  test('the placed run asks for its files back with that command', async () => {
    const { d, calls } = sim({ localCap: 0 });
    await run(d);
    expect(calls.some(c => c.command === filesBackCommand(policy.remoteConfigDir + '/review-results', [43107]))).toBe(true);
  });
});

describe('a placement failure is one visible line, never a silent «no verdict»', () => {
  test('nothing came back from the host → «no review file came back from minim5 (remote rc 1)»', async () => {
    const { d } = sim({ localCap: 0 });
    const fails: string[] = [];
    const d2: PlacementRunDeps = { ...d, ssh: (host, command) => ({ rc: command.includes(' self review ') ? 1 : 0, stdout: Buffer.alloc(0) }), fail: (w) => fails.push(w) };
    await run(d2);
    expect(fails).toEqual(['no review file came back from minim5 (remote rc 1)']);
  });
  test('every remote host busy past the wait → «no remote review host free …»', async () => {
    const fails: string[] = [];
    const { d } = sim({ localCap: 0, hosts: [{ host: 'msb1', cap: 0, load1: 0, ncpu: 8 }] });
    expect(await run({ ...d, fail: (w) => fails.push(w) })).toBe(EX_TEMPFAIL);
    expect(fails[0]).toStartWith('no remote review host free for');
  });
});
