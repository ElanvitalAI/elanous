import { reviewWorld } from './review-placement.fixture.js';
// REVIEW-REMOTE-PLACEMENT: `self review` picks where its body runs — mshq (review_cap 0) → remote · remote down → wait (run 0).
import { afterAll, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseClaudeReviewUpgrade } from '../ux-sim/sim-world/judge/review-acp-bin-missing.js';
import { BrainDoor } from '../kit/brain-door/live.js';
import { decideReviewer, loadReviewMixPolicy, reviewerModel } from '../kit/review-mix/index.js';
import { liveStickyReassignmentState, liveStickyReview, reconcileStickyReassignment, recordStickyReassignment } from '../kit/review-mix/live.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult } from '../kit/stage-ledger/review.js';
import { explicitReviewerOf, placedReviewArgv, reviewBrainRequest, type PlacedReviewBrain } from './review-brain-placement.js';
import { opAllowsReviewOverCap } from './self-review-cli.js';
import { runReviewBody } from './review-body.js';
import { failures } from '../kit/failure-inbox/index.js';
import { decideReviewPlacement, EX_TEMPFAIL, OUTBOX_LEDGERS, OUTBOX_SEED_LINES, filesBackCommand, mergeOutboxRows, seedOutboxTar, loadReviewPlacementPolicy, placeSelfReview, prNumbersOf, remoteReviewCommand, selfReviewArgvOf, type PlacementHost, type PlacementRunDeps } from './review-placement.js';
import { pinFixedReviewColumn } from '../kit/review-mix/fixed-column.fixture.js';
// REVIEW-SUPPLY-ADAPTIVE: these scenes test the decision logic over the fixed 12-13 column (kit/review-mix/fixed-column.fixture).
const restoreFixedReviewColumn = pinFixedReviewColumn();
afterAll(restoreFixedReviewColumn);

const HOSTS: PlacementHost[] = [
  { host: 'msb1', cap: 16, load1: 20, ncpu: 24 },   // 출처: #43111 test fixture — 0.83 load per cpu (busier remote)
  { host: 'minim5', cap: 8, load1: 2, ncpu: 10 },   // 출처: #43111 test fixture — 0.2 load per cpu (idlest remote)
  { host: 'gcp1', cap: 0, load1: 0, ncpu: 8 },      // 출처: #43111 test fixture — review_cap 0 is never picked
  { host: 'mshq', cap: 0, load1: 140, ncpu: 18 },   // 출처: #43111 test fixture — 12-06 18:5x mshq (review_cap 0 · load 140)
];
afterAll(reviewWorld([...HOSTS, { host: 'host-b' }]));
const policy = loadReviewPlacementPolicy();

function sim(o: { localCap: number | null; refuse?: Set<string>; hosts?: PlacementHost[]; allow?: number[] }) {
  const rows: Array<{ event: string; data: Record<string, unknown> }> = [];
  const calls: Array<{ host: string; command: string }> = [];
  let t = 0;
  const d: PlacementRunDeps = {
    ssh: (host, command) => { calls.push({ host, command }); return { rc: o.refuse?.has(host) ? 255 : 0, stdout: Buffer.from(command.includes('review-outbox') && command.includes('tar -cf -') ? 'outbox' : '') }; },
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

  test('unmanaged local hosts still run locally when signed in and use remote placement otherwise', () => {
    const input = { localHost: 'dev', localCap: null, hosts: HOSTS, env: {}, hostsTriedMax: policy.hostsTriedMax };
    expect(decideReviewPlacement({ ...input, ineligibleWhy: host => host === 'dev' ? undefined : 'no account' }).kind).toBe('local');
    expect(decideReviewPlacement({ ...input, ineligibleWhy: host => host === 'msb1' ? undefined : 'no account' })).toMatchObject({ kind: 'remote', hosts: ['msb1'] });
  });

  test('scene: a call on mshq runs on the idlest remote host — a remote-run row, nothing reviewed here', async () => {
    const { d, rows, calls } = sim({ localCap: 0 });
    expect(await run(d)).toBe(0);
    const review = calls.find(c => c.command.includes(' self review '));
    expect(review?.host).toBe('minim5');
    expect(review?.command).toContain("ELANOUS_REVIEW_PLACED=1");
    expect(review?.command).toContain("self review '43107' '--json' '--save' 'land'");
    // EVERY-REVIEW-NAMES-ITS-SERVER: the body writes this name on its result
    expect(review?.command).toContain("ELANOUS_REVIEW_HOST='minim5'");
    expect(rows.map(r => r.event)).toEqual(['decision', 'outbox-merged', 'done']);
    expect(rows.at(-1)!.data).toMatchObject({ host: 'minim5', rc: 0 });
  });

  test('scene: the idlest host is down → the next host takes it', async () => {
    const { d, rows, calls } = sim({ localCap: 0, refuse: new Set(['minim5']) });
    expect(await run(d)).toBe(0);
    expect(calls.filter(c => c.command.includes(' self review ')).map(c => c.host)).toEqual(['minim5', 'msb1']);
    expect(calls.filter(c => c.command.includes(' self review ')).at(-1)!.command).toContain("ELANOUS_REVIEW_HOST='msb1'");
    expect(rows.map(r => r.event)).toEqual(['decision', 'host-refused', 'outbox-merged', 'done']);
  });

  test('review host attempts are recorded in order and an unwritable ledger stops dispatch', async () => {
    const { d, calls } = sim({ localCap: 0, refuse: new Set(['minim5']) });
    const recorded: string[] = [];
    expect(await run({ ...d, recordSelection: host => { recorded.push(host); return true; } })).toBe(0);
    expect(recorded).toEqual(['minim5', 'msb1']);
    const before = calls.length;
    expect(await run({ ...d, recordSelection: () => false })).toBe(EX_TEMPFAIL);
    expect(calls.length).toBe(before);
  });

  test('scene: every remote host down → wait rows here (no review body runs) → EX_TEMPFAIL past wait_max_min', async () => {
    const { d, rows } = sim({ localCap: 0, refuse: new Set(['minim5', 'msb1']) });
    expect(await run(d)).toBe(EX_TEMPFAIL);
    expect(rows.filter(r => r.event === 'wait').length).toBeGreaterThan(0); // 출처: #43111 — at least one wait row before the expiry
    expect(rows.at(-1)!.event).toBe('wait-expired');
  });

  test('scene: the host trial limit distinguishes an untried remote from an SSH refusal', async () => {
    const { d, calls, rows } = sim({ localCap: 0, refuse: new Set(['minim5']) });
    const code = await placeSelfReview({
      localHost: 'mshq', reviewArgv: ['43107'], prArgs: ['43107'], env: {},
      policy: { ...policy, hostsTriedMax: 1 },
    }, d);
    expect(code).toBe(EX_TEMPFAIL);
    expect([...new Set(calls.map(c => c.host))]).toEqual(['minim5']);
    expect(rows.find(r => r.event === 'wait')?.data.why).toContain('msb1: not tried (hostsTriedMax 1)');
    expect(rows.at(-1)?.data.why).toContain('minim5: ssh 255');
    expect(rows.at(-1)?.data.why).toContain('msb1: not tried (hostsTriedMax 1)');
  });

  test('a review result failure is the review answer, not a host refusal (no second host)', async () => {
    const calls: string[] = [];
    const { d } = sim({ localCap: 0 });
    const d2: PlacementRunDeps = { ...d, ssh: (host, command) => { if (command.includes(' self review ')) calls.push(host); return { rc: command.includes(' self review ') ? 1 : 0, stdout: Buffer.from(command.includes('review-outbox') && command.includes('tar -cf -') ? 'outbox' : '') }; } };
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
    const d2: PlacementRunDeps = { ...d, ssh: (host, command) => ({ rc: command.includes(' self review ') ? 1 : 0, stdout: Buffer.from(command.includes('review-outbox') && command.includes('tar -cf -') ? 'outbox' : '') }), fail: (w) => fails.push(w) };
    await run(d2);
    expect(fails).toEqual(['no review file came back from minim5 (remote rc 1)']);
  });
  test('a fetched outbox is merged before the remote copy is deleted', async () => {
    const { d, rows, calls } = sim({ localCap: 0 });
    const merged: Buffer[] = [];
    const d2: PlacementRunDeps = {
      ...d,
      mergeOutbox: async (tar) => { merged.push(tar); return { appended: {}, jud: [] }; },
    };
    expect(await run(d2)).toBe(0);
    expect(merged.map(b => b.toString())).toEqual(['outbox']);
    expect(rows.map(r => r.event)).toEqual(['decision', 'outbox-merged', 'done']);
    const fetchAt = calls.findIndex(c => c.command.includes('review-outbox') && c.command.includes('tar -cf -'));
    const deleteAt = calls.findIndex(c => c.command.startsWith('rm -rf '));
    expect(fetchAt).toBeGreaterThanOrEqual(0);
    expect(deleteAt).toBeGreaterThan(fetchAt);
  });

  test('an empty outbox fetch is not a success and the outbox is not deleted', async () => {
    const { d, rows, calls } = sim({ localCap: 0 });
    const d2: PlacementRunDeps = {
      ...d,
      ssh: (host, command) => {
        calls.push({ host, command });
        return { rc: command.includes('review-outbox') && command.includes('tar -cf -') ? 0 : 0, stdout: Buffer.alloc(0) };
      },
    };
    expect(await run(d2)).toBe(EX_TEMPFAIL);
    expect(rows.map(r => r.event)).toContain('outbox-retained');
    expect(calls.some(c => c.command.startsWith('rm -rf '))).toBe(false);
  });

  test('a failed outbox fetch is not a success and the outbox is not deleted', async () => {
    const { d, rows, calls } = sim({ localCap: 0 });
    const d2: PlacementRunDeps = {
      ...d,
      ssh: (host, command) => {
        calls.push({ host, command });
        const fetch = command.includes('review-outbox') && command.includes('tar -cf -');
        return { rc: fetch ? 1 : 0, stdout: Buffer.alloc(0) };
      },
    };
    expect(await run(d2)).toBe(EX_TEMPFAIL);
    expect(rows.map(r => r.event)).toContain('outbox-retained');
    expect(calls.some(c => c.command.startsWith('rm -rf '))).toBe(false);
  });

  test('every remote host busy past the wait → «no remote review host free …»', async () => {
    const fails: string[] = [];
    const { d } = sim({ localCap: 0, hosts: [{ host: 'msb1', cap: 0, load1: 0, ncpu: 8 }] });
    expect(await run({ ...d, fail: (w) => fails.push(w) })).toBe(EX_TEMPFAIL);
    expect(fails[0]).toStartWith('no remote review host free for');
  });
});

describe('REVIEW-PLACE-PIN-FALLBACK', () => {
  const pr = '43740'; // Source: OP incident, a Terra review with zero model calls.
  const mix = { ...loadReviewMixPolicy(), mix: { terra: 1, 'claude-acp': 1, 'gemini-acp': 0 } };
  const model = reviewerModel('terra', mix);
  const env = { ELANOUS_CODEX_ACCOUNT: 'third' };
  const options = ['--model', model, '--json'];

  function ledger(root: string, grokUsed = 10) {
    const ledgerPath = join(root, 'events.jsonl');
    return new BrainDoor({
      ledgerPath, now: Date.now, gradeSteps: () => [],
      append: row => appendFileSync(ledgerPath, JSON.stringify(row) + '\n'),
      buildFacts: () => ({ usage: [{ provider: 'grok', account: 'default', usedPercent: grokUsed, status: 'ok' }],
        caps: { 'grok:default': 80 }, defaultCapPct: 100, pace: {}, routerUses: {}, routerRoutes: {} }),
    });
  }

  function brainChoices(door: BrainDoor): NonNullable<PlacementRunDeps['brainChoices']> {
    return () => {
      const rows = door.status();
      return (host, reviewer) => door.forHostRoute(host, mix.reviewers[reviewer].engine, rows, reviewer === 'grok');
    };
  }

  test('synthetic universe: caller pin third is ignored and the brain door supplies the execution account', async () => {
    const root = mkdtempSync(join(tmpdir(), 'review-pin-universe-'));
    try {
      const door = ledger(root);
      door.signin('msb1', 'codex', true, 'scene');
      door.signin('minim5', 'codex', true, 'scene');
      const { d, rows, calls } = sim({ localCap: 0 });
      const { brain } = reviewBrainRequest(Number(pr), { model }, env);
      expect(brain).toMatchObject({ reviewer: 'terra' });
      // REVIEW-MIX-GROK-WHEN-BOTH-BLOCKED: grok is weighted now — it is in the order, not a fallback
      expect([...(brain?.decision.order ?? []), ...(brain?.decision.fallback ?? [])]).toContain('grok');
      const input = { localHost: 'mshq', reviewArgv: [pr, ...options], prArgs: [pr], env, policy, brain,
        remoteArgv: (placed: PlacedReviewBrain) => placedReviewArgv(pr, options, ['--json'], placed, false) };
      const deps = { ...d, brainChoices: brainChoices(door), sleep: () => { throw new Error('unexpected wait'); } };
      expect(await placeSelfReview(input, deps)).toBe(0);
      const dispatch = calls.filter(c => c.command.includes(' self review '));
      expect(dispatch.map(c => c.host)).toEqual(['minim5']);
      expect(dispatch[0]?.command).toContain('ELANOUS_REVIEW_PLACED=1');
      expect(dispatch[0]?.command).toContain("ELANOUS_CODEX_ACCOUNT='default'");
      expect(dispatch[0]?.command).toContain(` self review '${pr}' '--model' '${model}' '--json'`);
      expect(rows.filter(r => r.event === 'caller-pin-ignored')).toMatchObject([{ data: { why: 'caller-pin-ignored: third' } }]);
      expect(rows.some(r => r.event === 'fallback')).toBe(false);
      console.log(`[synthetic] ssh ${dispatch[0]!.host} … ELANOUS_REVIEW_PLACED=1 ELANOUS_CODEX_ACCOUNT=default · caller-pin-ignored: third`);

      calls.length = 0;
      rows.length = 0;
      door.report({ host: 'minim5', candidate: { id: 'terra-third', provider: 'codex', account: 'third' },
        consumer: 'review placement scene', result: { ok: true } });
      expect(await placeSelfReview(input, deps)).toBe(0);
      expect(calls.find(c => c.command.includes(' self review '))?.command).toContain("ELANOUS_CODEX_ACCOUNT='default'");
      expect(rows.filter(r => r.event === 'caller-pin-ignored')).toHaveLength(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test.each(['claude-acp', 'grok', 'grok capped', 'all out'] as const)('placement mix scene: %s', async (outcome) => {
    const root = mkdtempSync(join(tmpdir(), 'review-mix-scene-'));
    try {
      const door = ledger(root, outcome === 'grok capped' ? 80 : 10);
      // REVIEW-BUSY-NOT-LIMITED: a signed-in claude whose HQ slots are busy waits for its slot; grok runs only when claude is OUT.
      door.signin('mshq', 'claude', outcome === 'claude-acp', 'scene');
      door.signin('msb1', 'claude', false, 'scene');
      door.signin('msb1', 'grok', true, 'scene');
      door.signin('minim5', 'grok', true, 'scene');
      const decision = decideReviewer({ pr: Number(pr), policy: mix, signals: {
        codexLevel: 'L0', claude: { account: 'default', home: null, unmeasured: false, looked: [] },
        geminiBlocked: null, grokUsable: true, weeklyUsableAt: () => true,
      } });
      expect(decision.order).toEqual(['terra', 'claude-acp']);
      expect(decision.fallback).toEqual(['grok']);
      const hosts = HOSTS.map(h => h.host === 'minim5' ? { ...h, inflight: h.cap! } : h);
      const { d, rows, calls } = sim({ localCap: 0, hosts, refuse: new Set(outcome === 'all out' ? ['msb1'] : []) });
      const local: PlacedReviewBrain[] = [];
      const failures: string[] = [];
      const code = await placeSelfReview({
        localHost: 'mshq', reviewArgv: [pr, '--json'], prArgs: [pr], env, policy,
        brain: { reviewer: decision.reviewer!, decision },
        runLocal: async brain => { local.push(brain); return 0; },
      }, {
        ...d, isHq: () => true, brainChoices: brainChoices(door),
        claimLocalAcp: () => outcome === 'claude-acp' ? () => {} : null,
        sleep: () => { throw new Error('mixed placement should resolve in one pass'); },
        fail: why => failures.push(why),
      });
      expect(rows.filter(r => r.event === 'fallback')[0]).toMatchObject({
        data: { prs: [Number(pr)], reviewer: 'claude-acp', fallback: 'terra placement: no eligible host' },
      });
      const commands = calls.filter(c => c.command.includes(' self review ')).map(c => c.command);
      if (outcome === 'claude-acp') {
        expect(local).toMatchObject([{ reviewer: 'claude-acp', fallback: 'terra placement: no eligible host' }]);
        expect(commands).toEqual([]);
        expect(code).toBe(0);
      } else if (outcome === 'grok capped') {
        expect(local).toEqual([]);
        expect(commands).toEqual([]);
        expect(code).toBe(EX_TEMPFAIL);
        expect(failures[0]).toContain('80% used ≥ cap 80%');
      } else {
        expect(local).toEqual([]);
        expect(commands).toHaveLength(1);
        expect(commands[0]).toContain('"reviewer":"grok"');
        expect(commands[0]).not.toMatch(/glm/iu);
        expect(code).toBe(outcome === 'grok' ? 0 : EX_TEMPFAIL);
      }
      if (outcome === 'all out') {
        expect(failures).toHaveLength(1);
        for (const reason of ['msb1: no terra account', 'minim5: cap full 8/8', 'msb1: ssh 255']) {
          expect(failures[0]).toContain(reason);
        }
        const grokFailure = failures[0]?.split(' | ').find(reason => reason.startsWith('grok: '));
        expect(grokFailure).toContain('msb1: ssh 255');
        expect(grokFailure).toContain('mshq: review cap 0');
        console.log(`[synthetic] EX_TEMPFAIL ${failures[0]}`);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

// REVIEW-CAP-ZERO-1209 (12-09 20:4x P0): review-loop assigned gemini-acp (terra streak · claude-acp no account) and spawned
// `self review <pr> --acp --acp-backend agy --acp-model <gemini model>`; placement re-decided terra by PR number → «terra: mshq: review
// cap 0» on every run · 0 reviews. The flags the caller gives name the reviewer placement runs first.
describe('REVIEW-CAP-ZERO-1209 explicit reviewer', () => {
  const mix = loadReviewMixPolicy();
  const modelOf = (r: Parameters<typeof reviewerModel>[0]) => { try { return reviewerModel(r, mix); } catch { return null; } };
  test('acp backend agy names gemini-acp · claude names claude-acp · --model of terra names terra · nothing = null', () => {
    expect(explicitReviewerOf({ acp: true, acpBackend: 'agy', acpModel: modelOf('gemini-acp') ?? undefined }, mix, modelOf)).toBe('gemini-acp');
    expect(explicitReviewerOf({ acp: true, acpBackend: 'claude' }, mix, modelOf)).toBe('claude-acp');
    expect(explicitReviewerOf({ model: modelOf('terra') ?? 'x' }, mix, modelOf)).toBe('terra');
    expect(explicitReviewerOf({}, mix, modelOf)).toBeNull();
    expect(explicitReviewerOf({ acp: true, acpBackend: 'nope' }, mix, modelOf)).toBeNull();
  });
  test('reviewBrainRequest keeps the caller-named gemini-acp even when the mix picks another reviewer', () => {
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', ELANOUS_PR_REVIEW_MODEL: undefined };
    const defaultReviewers: Array<Parameters<typeof reviewerModel>[0]> = [];
    for (const pr of [44540, 44541]) {
      const plain = reviewBrainRequest(pr, {}, env).brain;
      if (!plain) throw new Error(`Missing default review brain for #${pr}`);
      expect(plain.reviewer).toBe(plain.decision.primary);
      defaultReviewers.push(plain.reviewer);
      const { brain } = reviewBrainRequest(pr, { acp: true, acpBackend: 'agy', acpModel: modelOf('gemini-acp') ?? undefined }, env);
      expect(brain).toMatchObject({ reviewer: 'gemini-acp', decision: { primary: plain.decision.primary } });
    }
    // At least one fixture must exercise an override, even if the mix also schedules Gemini.
    expect(defaultReviewers.some(reviewer => reviewer !== 'gemini-acp')).toBe(true);
  });
});

test('Claude ACP review follows the stable launcher after the previous Claude version is removed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-acp-upgrade-'));
  try {
    const result = await exerciseClaudeReviewUpgrade(root);
    expect(result.before).toBe('current adapter / 2.1.325');
    expect(result.after).toBe('current adapter / 2.1.341');
    expect(result.missing).toStartWith('reviewer-bin-missing:');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

describe('sticky reassignment tracks remote starts', () => {
  const pr = 45885;
  const head = 'a'.repeat(40);
  const now = new Date('2026-12-14T00:00:00Z');
  const mix = loadReviewMixPolicy();

  test.each(['remote outbox', 'local write failure', 'remote write failure', 'concurrent pin change', 'confirmation write failure', 'crash without result', 'crash with result', 'crash with outbox result', 'crash with failed outbox result', 'started without result', 'SSH fallback', 'SSH exhausted'] as const)('%s', async mode => {
    const root = mkdtempSync(join(tmpdir(), 'review-sticky-placement-'));
    try {
      const store = fileReviewLedgerStore(root);
      const io = { store, policy: loadReviewStagePolicy().policy! };
      const recordResult = (reviewer: string, target = store, runId?: string, failureReason?: string) => recordReviewResult({ ...io, store: target }, {
        pr, head, actor: 'SELF-REVIEW', via: 'self-review', reviewer, reviewed: !failureReason, verdict: failureReason ? null : 'pass', runId, failureReason,
      }, now);
      const failedOutbox = mode === 'crash with failed outbox result';
      const hasOutboxResult = failedOutbox || mode === 'crash with outbox result';
      const recoverOutbox = hasOutboxResult || mode === 'crash without result';
      if (recoverOutbox) expect(recordResult('gemini-acp').ok).toBe(true);
      expect(recordResult('claude-acp').ok).toBe(true);
      const local = mode === 'local write failure';
      const { d, rows } = sim({ localCap: local ? null : 0, hosts: [{ host: 'host-b', cap: 1, load1: 0, ncpu: 1 }] });
      const sshFailure = mode === 'SSH fallback' || mode === 'SSH exhausted';
      const runs: string[] = [];
      const failures: string[] = [];
      const brain = reviewBrainRequest(pr, {}, process.env).brain!;
      let clock = now.getTime();
      let crash = mode.startsWith('crash');
      const recoveryReads: string[] = [];
      const results: Record<string, unknown>[] = [];
      const run = (attemptId = 'slot-fixture') => placeSelfReview({
        localHost: 'host-a', reviewArgv: [String(pr)], prArgs: [String(pr)],
        env: { ...process.env, ELANOUS_REVIEW_PLACED: undefined, ELANOUS_REVIEW_SLOT_TOKEN: attemptId }, policy, brain,
        runLocal: async placed => { runs.push(placed.reviewer); return 0; },
        takeResults: rows => results.push(...rows),
      }, {
        ...d, now: () => clock, fail: why => failures.push(why),
        brainChoices: () => (host, reviewer) => ({
          ok: true, host, role: 'review', account: 'default', id: mix.reviewers[reviewer].engine,
          provider: 'openai-codex', model: '', billing: 'subscription', why: 'fixture', skipped: [], failoverLeft: 0,
        }),
        sticky: {
          policy: () => mix, read: (id, p, at) => liveStickyReview(root, id, p, at), authors: () => [],
          attemptState: (...args) => reconcileStickyReassignment(root, ...args),
          record: (id, p, from, to, why, at, attemptId, state, remote) => {
            if (mode === 'local write failure' || mode === 'remote write failure') return false;
            if (mode === 'confirmation write failure' && state === 'started') return false;
            if (mode === 'concurrent pin change') {
              expect(recordStickyReassignment(root, pr, mix, 'claude-acp', 'terra', 'weight 0', now, 'competing-slot', 'pending')).toBe(true);
              expect(recordStickyReassignment(root, pr, mix, 'claude-acp', 'terra', 'weight 0', now, 'competing-slot', 'started')).toBe(true);
            }
            return recordStickyReassignment(root, id, p, from, to, why, at, attemptId, state, remote);
          },
        },
        reviewerBlocked: reviewer => sshFailure && reviewer === 'grok' ? 'fixture blocked' : null,
        ssh: (host, command) => {
          if (recoverOutbox && crash && command.includes('/review-outbox/') && command.includes('mkdir -p')) {
            expect(command).toContain(OUTBOX_SEED_LINES);
            const outbox = join(root, 'outbox');
            const rows = store.read().rows;
            mkdirSync(join(outbox, 'stage-ledger'), { recursive: true });
            writeFileSync(join(outbox, OUTBOX_LEDGERS[0]), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
            writeFileSync(join(outbox, OUTBOX_SEED_LINES), String(rows.length));
          }
          if (command.includes(' self review ')) {
            expect(liveStickyReassignmentState(root, pr, clock === now.getTime() ? 'slot-fixture' : 'retry-slot')).toBe('pending');
            expect(liveStickyReview(root, pr, mix)?.reviewer).toBe('claude-acp');
            if (sshFailure) {
              const placed = /ELANOUS_REVIEW_BRAIN='([^']+)'/u.exec(command)?.[1];
              if (!placed) throw new Error('missing placed reviewer');
              const { reviewer } = JSON.parse(placed) as PlacedReviewBrain;
              runs.push(reviewer);
              if (reviewer === 'gemini-acp' || mode === 'SSH exhausted') return { rc: 255 };
            } else {
              runs.push('remote');
              if (crash) {
                if (hasOutboxResult) {
                  expect(recordResult('gemini-acp', fileReviewLedgerStore(join(root, 'outbox')), undefined,
                    failedOutbox ? 'reviewer failed remotely' : undefined).ok).toBe(true);
                }
                throw new Error('fixture process died');
              }
            }
          }
          if (clock > now.getTime() && command.includes('/review-outbox/') && command.includes('tar -cf -')) {
            recoveryReads.push(host);
            expect(command).toContain('/review-outbox/c1');
          }
          return { rc: 0, stdout: Buffer.from('fixture') };
        },
        mergeOutbox: async (_tar, context) => {
          const outbox = join(root, 'outbox');
          if (mode !== 'started without result' && (!recoverOutbox || runs.length > 1)) {
            expect(recordResult(sshFailure ? 'terra' : 'gemini-acp', fileReviewLedgerStore(outbox), context?.runId).ok).toBe(true);
          }
          return { appended: mergeOutboxRows(outbox, root, context), jud: [] };
        },
      });
      if (crash) {
        await expect(run()).rejects.toThrow('fixture process died');
        crash = false;
        clock += mix.stickyReassign!.pendingExpiryMin * 60_000 - 1;
        expect(await run('retry-slot')).toBe(EX_TEMPFAIL);
        expect(recoveryReads).toEqual([]);
        expect(runs).toEqual(['remote']);
        if (mode === 'crash with result') {
          expect(recordResult('gemini-acp', store, 'slot-fixture#gemini-acp').ok).toBe(true);
        }
        clock += 1;
        if (mode !== 'crash without result') {
          expect(await run(mode === 'crash with result' ? 'slot-fixture' : 'retry-slot')).toBe(failedOutbox ? 1 : 0);
          expect(results).toEqual([expect.objectContaining({
            pr, headCommit: head, reviewer: 'gemini-acp', reviewed: !failedOutbox, verdict: failedOutbox ? null : 'pass',
            ...(failedOutbox ? { failureReason: 'reviewer failed remotely' } : {}),
          })]);
          expect(recoveryReads).toEqual(mode === 'crash with result' ? [] : ['host-b']);
          expect(liveStickyReassignmentState(root, pr, 'slot-fixture')).toBe('started');
          expect(runs).toEqual(['remote']);
          expect(liveStickyReview(root, pr, mix)?.reviewer).toBe('gemini-acp');
        } else {
          expect(await run('retry-slot')).toBe(0);
          expect(await run()).toBe(EX_TEMPFAIL);
          expect(runs).toEqual(['remote', 'remote']);
          expect(store.read().rows.some(row => row.meta?.attemptId === 'slot-fixture' && row.meta?.state === 'abandoned')).toBe(true);
        }
        return;
      }
      const rc = await run();
      if (mode === 'remote outbox') expect(await run()).toBe(0);
      if (mode === 'started without result') {
        expect(rc).toBe(0);
        expect(await run()).toBe(EX_TEMPFAIL);
        expect(failures.at(-1)).toContain('in progress');
        expect(runs).toEqual(['remote']);
        expect(results).toEqual([]);
        return;
      }
      if (mode === 'confirmation write failure') {
        expect(await run()).toBe(EX_TEMPFAIL);
        expect(await run('retry-slot')).toBe(EX_TEMPFAIL);
      }
      const events = store.read().rows.filter(row => row.meta?.kind === 'reviewer-reassigned').map(row => row.reason);
      if (sshFailure) {
        expect({ rc, runs, events, pin: liveStickyReview(root, pr, mix)?.reviewer }).toEqual({
          rc: mode === 'SSH fallback' ? 0 : EX_TEMPFAIL,
          runs: ['gemini-acp', 'terra'],
          events: mode === 'SSH fallback'
            ? ['reviewer-reassigned: claude-acp→terra · weight 0 · gemini-acp dispatch refused on host-b: ssh 255']
            : [],
          pin: mode === 'SSH fallback' ? 'terra' : 'claude-acp',
        });
        expect(rows.filter(row => row.event === 'host-refused').map(row => row.data.reviewer))
          .toEqual(mode === 'SSH fallback' ? ['gemini-acp'] : ['gemini-acp', 'terra']);
        expect(rows.find(row => row.event === 'fallback')?.data).toMatchObject({
          from: 'gemini-acp', reviewer: 'terra', fallback: expect.stringContaining('ssh 255'),
        });
      } else if (mode === 'remote outbox') {
        expect({ rc, runs, events }).toEqual({
          rc: 0, runs: ['remote'], events: ['reviewer-reassigned: claude-acp→gemini-acp · weight 0'],
        });
      } else {
        expect({ rc, runs, events }).toEqual({ rc: EX_TEMPFAIL, runs: mode === 'confirmation write failure' ? ['remote'] : [],
          events: mode === 'concurrent pin change' ? ['reviewer-reassigned: claude-acp→terra · weight 0'] : [] });
        expect(failures[0]).toContain('reassignment');
        expect(liveStickyReview(root, pr, mix)?.reviewer).toBe(mode === 'concurrent pin change' ? 'terra' : 'claude-acp');
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('REVIEW-BODY fleet shortage evidence', () => {
  test('fleet-pinned wait-expired preserves host, wait outcome, and underlying placement reason in recoverFleet evidence while keeping EX_TEMPFAIL and redacting secrets', async () => {
    const root = mkdtempSync(join(tmpdir(), 'review-body-shortage-'));
    try {
      let nowMs = Date.parse('2026-12-28T00:00:00Z');
      let stdout = '';
      const code = await runReviewBody(['self', 'review', '49715', '--json'], {
        ...process.env,
        ELANOUS_REVIEW_FLEET_HOST: 'fixture-fleet',
      }, root, {
        policy: { ...policy, waitMaxMin: 0, waitPollSec: 0 },
        local: async () => { throw new Error('Unexpected local review'); },
        ports: {
          localHost: 'mshq',
          hosts: () => ({ localCap: 0, hosts: [] }),
          ssh: () => ({ rc: 255 }),
          localFiles: () => null,
          takeFiles: () => {},
          overCapAllow: () => [],
          seedOutbox: () => null,
          mergeOutbox: async () => ({ appended: {}, jud: [] }),
          callId: () => 'c1',
          sleep: async () => { nowMs += 1000; return true; },
          now: () => nowMs,
          log: () => {},
          fail: () => {},
          reviewerBlocked: reviewer => reviewer !== 'gemini-acp' ? 'provider auth failed: Bearer sk-secret-provider-token-1234567890' : null,
          out: buf => { stdout += buf.toString(); },
        },
      });
      expect(code).toBe(EX_TEMPFAIL);
      const parsed = JSON.parse(stdout.trim());
      expect(parsed).toMatchObject({ pr: 49715, reviewed: false, refusal: 'review-placement-unavailable' });
      const rows = failures(root).filter(row => row.line === 'REVIEW fleet unavailable for review');
      expect(rows).toHaveLength(1);
      const evidence = rows[0]!.evidence ?? '';
      expect(evidence).toContain('fixture-fleet');
      expect(evidence).toContain('=wait');
      expect(evidence).toContain('wait-expired');
      expect(evidence).toContain('absent from placement candidates');
      expect(evidence).toContain('review cap 0');
      expect(evidence).toContain('provider auth failed: Bearer ***');
      expect(evidence).not.toContain('sk-secret-provider-token-1234567890');
      expect(parsed.failureReason).toContain('review cap 0');
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 20_000);
});

test('loop overload exclusion crosses the sticky placement door and names the reassignment', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-overload-pin-'));
  try {
    const pr = 45885, head = 'a'.repeat(40), now = new Date('2026-12-14T00:00:00Z');
    const originalMix = loadReviewMixPolicy();
    const mix = { ...originalMix, mix: { ...originalMix.mix, 'claude-acp': 50, terra: 50 } };
    const io = { store: fileReviewLedgerStore(root), policy: loadReviewStagePolicy().policy! };
    expect(recordReviewResult(io, { pr, head, actor: 'SELF-REVIEW', via: 'self-review', reviewer: 'claude-acp', reviewed: true, verdict: 'pass' }, now).ok).toBe(true);
    const { d, rows } = sim({ localCap: 0, hosts: [{ host: 'host-b', cap: 1, load1: 0, ncpu: 1 }] });
    const request = reviewBrainRequest(pr, {}, process.env).brain!;
    const brain = { ...request, decision: decideReviewer({ pr, policy: mix, signals: null }) };
    const dispatched: string[] = [], failures: string[] = [];
    const run = (excluded: string[], token: string, block = false) => placeSelfReview({
      localHost: 'host-a', reviewArgv: [String(pr)], prArgs: [String(pr)], policy, brain,
      env: { ELANOUS_REVIEW_SLOT_TOKEN: token, ELANOUS_REVIEW_LOOP_MIX: '1', ELANOUS_REVIEW_LOOP_HEAD: head, ELANOUS_REVIEW_OVERLOAD_EXCLUDED: JSON.stringify(excluded) },
      loopBody: async (_host, command) => {
        const value = /ELANOUS_REVIEW_BRAIN='([^']+)'/u.exec(command)?.[1];
        if (!value) throw new Error('missing placed brain');
        dispatched.push(JSON.parse(value).reviewer);
        return { rc: 0 };
      },
    }, { ...d, now: () => now.getTime(), fail: why => failures.push(why),
      brainChoices: () => (host, reviewer) => ({ ok: true, host, role: 'review', account: 'default', id: mix.reviewers[reviewer].engine, provider: 'openai-codex', model: '', billing: 'subscription', why: 'fixture', skipped: [], failoverLeft: 0 }),
      reviewerBlocked: reviewer => reviewer !== 'claude-acp' && (block || reviewer !== 'terra') ? 'fixture blocked' : null,
      sticky: { policy: () => mix, read: (id, p, at) => liveStickyReview(root, id, p, at), authors: () => [],
        attemptState: (...args) => reconcileStickyReassignment(root, ...args),
        record: (id, p, from, to, why, at, attemptId, state, remote) => recordStickyReassignment(root, id, p, from, to, why, at, attemptId, state, remote) },
    });
    expect(await run([], 'healthy')).toBe(0);
    expect(dispatched).toEqual(['claude-acp']);
    expect(await run(['claude-acp'], 'blocked', true)).toBe(EX_TEMPFAIL);
    expect(dispatched).toEqual(['claude-acp']);
    expect(failures.join(' ')).toContain('overloaded at this PR head');
    expect(await run(['claude-acp'], 'overloaded')).toBe(0);
    expect(dispatched).toEqual(['claude-acp', 'terra']);
    expect(rows.find(r => r.event === 'reviewer-reassigned')?.data).toMatchObject({ from: 'claude-acp', reviewer: 'terra', why: 'overloaded at this PR head' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
