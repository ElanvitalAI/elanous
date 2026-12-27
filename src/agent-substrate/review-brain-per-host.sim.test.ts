import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrainDoor } from '../kit/brain-door/live.js';
import { decideReviewer, loadReviewMixPolicy } from '../kit/review-mix/index.js';
import { placedReviewArgv, placedReviewBrain, REVIEW_BRAIN_ENV, type PlacedReviewBrain } from './review-brain-placement.js';
import { runSelfReviewCliCommand } from './self-review-cli.js';
import { HEAD_NORMAL, OPTS, harness, isolateReviewState } from './self-review-cli-test-fixture.js';
import { claimLocalReviewAcpSlot, loadReviewPlacementPolicy, placeSelfReview, type PlacementHost, type PlacementRunDeps } from './review-placement.js';

// 출처: #43687 · 12-07 11:1x KST. HQ switched Claude accounts; the hand hosts still had expired sessions.
const reviewState = isolateReviewState();
const now = Date.parse('2026-12-07T11:15:00+09:00');
const claudePRs = [43687, 43689, 43691]; // 출처: #43687 · the affected sticky Claude PR and two more Claude mix slots.
const terraPR = 43688; // 출처: #43687 · adjacent Terra mix slot.
const hosts: PlacementHost[] = [
  { host: 'mshq', cap: 0, load1: 140, ncpu: 18 }, // 출처: #43687 HQ excluded from heavy slots; load and cores from #43111.
  { host: 'minim5', cap: 8, load1: 2, ncpu: 10 }, // 출처: #43218 load-based spreading fixture.
  { host: 'msb1', cap: 8, load1: 3, ncpu: 10 }, // 출처: #43218 fixture with a small load difference so inflight breaks a burst.
  { host: 'minih', cap: 8, load1: 5, ncpu: 10 }, // 출처: #43687 remote host fixture with a higher load.
  { host: 'mbp', cap: 8, load1: 6, ncpu: 10 }, // 출처: #43687 remote host fixture with a higher load.
];

// source: the 12-09 incident — two terra slots on the HQ lane (review-host-caps.yaml placement.acp_local_slots.terra at the time)
const TERRA_SLOTS_1209 = 2;

test('12-07 11:1x: Claude stays on signed-in HQ, then the same PR falls back to load-spread Terra', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-brain-sim-'));
  const path = join(dir, 'events.jsonl');
  // 12-07 policy: the HQ lane was Claude's only (terra got its HQ lane 12-09 · REVIEW-TERRA-LOCAL-SLOT scene below).
  const placement = { ...loadReviewPlacementPolicy(), localSlots: { 'claude-acp': 2 } };
  const policy = {
    ...loadReviewMixPolicy(),
    mix: { terra: 1, 'claude-acp': 1, 'gemini-acp': 0 }, // 출처: #43687 · production's two equal halves at 12-07 11:1x.
  };
  const door = new BrainDoor({
    ledgerPath: path, now: () => now, gradeSteps: () => [],
    append: fact => appendFileSync(path, JSON.stringify(fact) + '\n'),
    buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 100 /* 출처: #43687 sim quota ceiling for an unmetered account */, pace: {}, routerUses: {}, routerRoutes: {} }),
  });
  const remote: Array<{ host: string; pr: string; brain: PlacedReviewBrain }> = [];
  const local: PlacedReviewBrain[] = [];
  const inflight = new Map<string, number>();
  let refuseClaude = false;
  let finish!: () => void;
  const held = new Promise<void>(resolve => { finish = resolve; });
  const deps: PlacementRunDeps = {
    hosts: () => ({ localCap: hosts[0]!.cap, hosts: hosts.map(h => ({ ...h, inflight: inflight.get(h.host) ?? 0 })) }),
    place: ({ candidates }) => candidates.map(c => c.host),
    isHq: () => true,
    brainChoices: () => {
      const rows = door.status();
      return (host, reviewer) => door.forHostRoute(host, policy.reviewers[reviewer].engine, rows);
    },
    claimLocalAcp: (slots, reviewer) => claimLocalReviewAcpSlot(dir, slots, reviewer),
    ssh: (host, command) => {
      if (!command.includes(' self review ')) return { rc: 0, stdout: Buffer.from(command.includes('review-outbox') && command.includes('tar -cf -') ? 'outbox' : '') };
      const raw = /ELANOUS_REVIEW_BRAIN='([^']+)'/u.exec(command)?.[1];
      const brain = placedReviewBrain({ [REVIEW_BRAIN_ENV]: raw })!;
      const pr = / self review '(\d+)'/u.exec(command)![1]!;
      if (brain.reviewer === 'claude-acp' && refuseClaude) return { rc: 255 }; // 출처: #43690 · SSH connection refusal.
      expect(command).toContain(" '--model' ");
      expect(command).not.toContain(" '--acp-backend' 'claude'");
      remote.push({ host, pr, brain });
      inflight.set(host, (inflight.get(host) ?? 0) + 1);
      return { rc: 0, stdout: Buffer.from(command.includes('review-outbox') && command.includes('tar -cf -') ? 'outbox' : '') };
    },
    localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null, seedOutbox: () => null,
    mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => 'scene',
    sleep: () => { throw new Error('the scene has an immediately available eligible reviewer'); },
    log: () => {}, now: () => now,
  };
  const run = (pr: number) => {
    const decision = decideReviewer({ pr, policy, signals: {
      codexLevel: 'L0', claude: { account: 'default', home: null, unmeasured: false, looked: [] }, geminiBlocked: null, grokUsable: false, weeklyUsableAt: () => false,
    } });
    const arg = String(pr);
    return placeSelfReview({ localHost: 'mshq', reviewArgv: [arg, '--json'], prArgs: [arg], env: {}, policy: placement,
      brain: { reviewer: decision.reviewer!, decision },
      remoteArgv: brain => placedReviewArgv(arg, ['--json'], ['--json'], brain, false),
      runLocal: async brain => { local.push(brain); await held; return 0; },
    }, deps);
  };
  const active: Promise<number | null>[] = [];
  try {
    for (const { host } of hosts) {
      door.signin(host, 'codex', true, '12-07 scene');
      door.signin(host, 'claude', host === 'mshq', '12-07 scene');
    }
    active.push(run(claudePRs[0]!), run(claudePRs[1]!));
    expect(local.map(b => b.reviewer)).toEqual(['claude-acp', 'claude-acp']); // 출처: #43687 · two local ACP slots.
    expect(await run(terraPR)).toBe(0);
    const third = run(claudePRs[2]!); // 출처: #43687 · the third Claude call must fall back while both slots are held.
    active.push(third);
    expect(local.map(b => b.reviewer)).toEqual(['claude-acp', 'claude-acp']);
    expect(await third).toBe(0);
    expect(remote).toMatchObject([
      { host: 'minim5', pr: String(terraPR), brain: { reviewer: 'terra' } },
      { host: 'msb1', pr: String(claudePRs[2]), brain: { reviewer: 'terra', fallback: 'no claude-acp slot on mshq' } },
    ]);
    finish();
    await Promise.all(active);
    expect(await run(claudePRs[0]!)).toBe(0);
    expect(local.at(-1)?.reviewer).toBe('claude-acp');
    door.signin('mshq', 'claude', false, '12-07 scene');
    expect(await run(claudePRs[0]!)).toBe(0);
    expect(remote.at(-1)?.brain.fallback).toBe('claude-acp not signed-in on mshq');
    expect(remote.every(r => r.brain.reviewer === 'terra')).toBe(true);

    door.signin('minim5', 'claude', true, 'remote Claude can think');
    door.signin('msb1', 'claude', true, 'remote Claude can think');
    refuseClaude = true;
    expect(await run(claudePRs[0]!)).toBe(0);
    const { pr, brain } = remote.at(-1)!;
    const reason = brain.fallback!;
    expect(reason).toStartWith('claude-acp remote dispatch refused: ');
    expect(reason).toContain('minim5: ssh 255');
    expect(reason).toContain('msb1: ssh 255');
    const review = harness();
    const outcome = await runSelfReviewCliCommand([pr], {
      ...OPTS, reviewerMix: undefined, json: true, acp: true, acpBackend: 'claude', placedBrain: brain,
    }, review.deps);
    expect(outcome.failed).toBe(0);
    expect(review.acpLlmOpts.filter(o => o.backend === 'claude')).toEqual([]);
    expect(outcome.results[0]).toMatchObject({ reviewer: 'terra', fallback: reason });
    const result = readFileSync(join(reviewState.root, 'review-results', `pr-${pr}-${HEAD_NORMAL.slice(0, 12)}.json`), 'utf8'); // 출처: #43687 · canonical receipt uses the first 12 head digits.
    expect(JSON.parse(result)).toMatchObject({ reviewer: 'terra', fallback: reason });
    const rows = readFileSync(join(reviewState.root, 'stage-ledger', 'review.jsonl'), 'utf8');
    expect(rows).toContain(`fallback: ${reason}`);
  } finally {
    finish();
    await Promise.allSettled(active);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed placed review re-places the next eligible lane on the same head', async () => {
  const pr = String(claudePRs.at(-1));
  const review = harness({ reviewErrorByAcpBackend: { claude: new Error('Claude handshake failed') } });
  const policy = { ...loadReviewMixPolicy(), mix: { terra: 1, 'claude-acp': 1, 'gemini-acp': 1 } }; // 출처: #43690 · three candidates exercise a blocked intermediate lane.
  const decision = {
    ...decideReviewer({ pr: Number(pr), policy, signals: {
      codexLevel: 'L0', claude: { account: 'default', home: null, unmeasured: false, looked: [] }, geminiBlocked: null, grokUsable: false, weeklyUsableAt: () => false,
    } }),
    primary: 'claude-acp', reviewer: 'claude-acp', order: ['claude-acp', 'gemini-acp', 'terra'],
  } as const;
  const home = mkdtempSync(join(tmpdir(), 'review-brain-retry-'));
  try {
    const ledgerPath = join(home, 'events.jsonl');
    const door = new BrainDoor({ ledgerPath, now: () => now, gradeSteps: () => [],
      append: fact => appendFileSync(ledgerPath, JSON.stringify(fact) + '\n'),
      buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 100 /* 출처: #43690 · unmetered test login */, pace: {}, routerUses: {}, routerRoutes: {} }) });
    door.signin('dev', 'claude', true, 'test');
    door.signin('dev', 'codex', true, 'test');
    door.signin('dev', 'agy', true, 'test');
    const attempts: PlacedReviewBrain[] = [];
    const results: Record<string, unknown>[] = [];
    const failures: unknown[][] = [];
    const code = await placeSelfReview({
      localHost: 'dev', reviewArgv: [pr], prArgs: [pr], env: {}, policy: loadReviewPlacementPolicy(),
      brain: { reviewer: 'claude-acp', decision },
      runLocal: async brain => {
        attempts.push(brain);
        return runSelfReviewCliCommand([pr], { ...OPTS, reviewerMix: undefined, json: true, placedBrain: brain }, review.deps);
      },
      takeResults: rows => results.push(...rows),
    }, {
      hosts: () => ({ localCap: null, hosts: [] }),
      brainChoices: () => {
        const rows = door.status();
        return (host, reviewer) => door.forHostRoute(host, policy.reviewers[reviewer].engine, rows);
      },
      reviewerBlocked: reviewer => reviewer === 'gemini-acp',
      recordRetryFailure: (...failure) => failures.push(failure),
      ssh: () => { throw new Error('signed-in unmanaged host must run locally'); },
      localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null, seedOutbox: () => null,
      mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => 'review-retry',
      sleep: () => { throw new Error('eligible fallback is available'); }, log: () => {}, now: () => now,
    });
    expect(code).toBe(0);
    expect(attempts).toMatchObject([{ reviewer: 'claude-acp' }, { reviewer: 'terra', expectedHead: HEAD_NORMAL }]);
    expect(results).toMatchObject([{ reviewer: 'terra', reviewed: true, fallback: expect.stringContaining('Claude handshake failed') }]);
    // REVIEW-DELTA-FAIL-BLAMES-REVIEWER ①: the row carries the run's id (this call ⊕ the reviewer)
    expect(failures).toEqual([[Number(pr), HEAD_NORMAL, 'claude-acp', expect.stringContaining('Claude handshake failed'), 'review-retry#claude-acp']]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('SIGTERM wakes a live placement wait and exits 75 within one second', async () => {
  const placementModule = JSON.stringify(import.meta.resolve('./review-placement.js'));
  const shutdownModule = JSON.stringify(import.meta.resolve('../cli/cli-shutdown.js'));
  const root = mkdtempSync(join(tmpdir(), 'review-term-scene-'));
  const child = Bun.spawn([process.execPath, '-e', `
    import { livePlacementDeps, loadReviewPlacementPolicy, placeSelfReview } from ${placementModule};
    import { installCliShutdown } from ${shutdownModule};
    installCliShutdown(['self', 'review', '43740']);
    const ports = livePlacementDeps(${JSON.stringify(root)});
    process.exitCode = await placeSelfReview({
      localHost: ports.localHost, reviewArgv: ['43740'], prArgs: ['43740'], env: {}, policy: loadReviewPlacementPolicy(),
    }, {
      ...ports, hosts: () => ({ localCap: 0, hosts: [] }),
      log: event => {
        if (event === 'wait') {
          console.log('WAIT_READY');
          setTimeout(() => process.kill(process.pid, 'SIGTERM'), 0);
        }
      },
    });
  `], { stdout: 'pipe', stderr: 'pipe' });
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const safety = setTimeout(() => child.kill('SIGKILL'), 10_000);
  try {
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (!buf.includes('WAIT_READY')) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
    }
    reader.releaseLock();
    deadline = setTimeout(() => child.kill('SIGKILL'), 1000); // Source: OP's TERM scene requires exit within one second.
    expect(await child.exited).toBe(75);
    expect(await new Response(child.stderr).text()).toContain('interrupted by SIGTERM');
    console.log('[synthetic] SIGTERM during live wait → exit 75 within 1 s');
  } finally {
    if (deadline) clearTimeout(deadline);
    clearTimeout(safety);
    rmSync(root, { recursive: true, force: true });
  }
});

// REVIEW-TERRA-LOCAL-SLOT · 12-09 00:1x KST (대표 «리뷰 문제 0순위»): codex default (spent 100 % until 12-10 07:37Z) is the only codex
// account on every review host; team (68 %) and third (19 %) were re-logged on the HQ only (review_cap 0). Claude ACP on quota.
// Before: terra «no eligible host» → grok (no sign-in on aws2) → «Authentication required» for every PR.
test('12-09 00:1x: terra reviews on the HQ lane with the account that has room — never the spent default · bounded by its slots', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-terra-local-'));
  const path = join(dir, 'events.jsonl');
  const at = Date.parse('2026-12-09T00:15:00+09:00');
  const reset = Date.parse('2026-12-10T07:37:26Z');
  const placement = loadReviewPlacementPolicy();
  const terraSlots = placement.localSlots?.terra ?? 0;
  expect(terraSlots).toBeGreaterThan(0); // the YAML lane (review-host-caps.yaml placement.acp_local_slots.terra)
  const policy = { ...loadReviewMixPolicy(), mix: { terra: 1, 'claude-acp': 1, 'gemini-acp': 0 }, whenBlocked: ['grok'] as const };
  const usage = [
    { provider: 'codex', account: 'default', status: 'ok', usedPercent: 100, resetsAt: reset },
    { provider: 'codex', account: 'team', status: 'ok', usedPercent: 68, resetsAt: reset },
    { provider: 'codex', account: 'third', status: 'ok', usedPercent: 19, resetsAt: reset },
  ];
  const door = new BrainDoor({ ledgerPath: path, now: () => at, gradeSteps: () => [],
    append: fact => appendFileSync(path, JSON.stringify(fact) + '\n'),
    buildFacts: () => ({ usage, caps: { 'codex:default': 100, 'codex:team': 100, 'codex:third': 100 }, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) as never });
  for (const { host } of hosts) {
    door.signin(host, 'codex', true, '12-09 scene');
    door.signin(host, 'codex', true, '12-09 scene', 'default');
  }
  for (const account of ['team', 'third']) door.signin('mshq', 'codex', true, '12-09 scene (per-account probe)', account);
  const remote: string[] = [];
  const local: PlacedReviewBrain[] = [];
  let finish!: () => void;
  const held = new Promise<void>(resolve => { finish = resolve; });
  const deps: PlacementRunDeps = {
    hosts: () => ({ localCap: 0, hosts: hosts.slice(1) }),
    place: ({ candidates }) => candidates.map(c => c.host),
    isHq: () => true,
    brainChoices: () => { const rows = door.status(); return (host, reviewer) => door.forHostRoute(host, policy.reviewers[reviewer].engine, rows); },
    claimLocalAcp: (slots, reviewer) => claimLocalReviewAcpSlot(dir, slots, reviewer),
    ssh: (host, command) => { if (command.includes(' self review ')) remote.push(host); return { rc: 0, stdout: Buffer.from(command.includes('review-outbox') && command.includes('tar -cf -') ? 'outbox' : '') }; },
    localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null, seedOutbox: () => null,
    mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => 'scene-1209',
    sleep: async () => false, fail: () => {}, log: () => {}, now: () => at,
  };
  const run = (pr: number) => {
    const decision = decideReviewer({ pr, policy, signals: null });
    return placeSelfReview({ localHost: 'mshq', reviewArgv: [String(pr), '--json'], prArgs: [String(pr)], env: {}, policy: placement,
      brain: { reviewer: 'terra', decision: { ...decision, order: ['terra'], fallback: [] } },
      runLocal: async brain => { local.push(brain); await held; return 0; },
    }, deps);
  };
  const active: Promise<number | null>[] = [];
  try {
    for (let k = 0; k < terraSlots; k++) active.push(run(44156 + k));
    expect(local.map(b => [b.reviewer, b.account])).toEqual(
      Array.from({ length: terraSlots }, () => ['terra', expect.stringMatching(/^(team|third)$/u)]),
    );
    expect(remote).toEqual([]); // no review host has an account with room
    // the next terra call while all HQ slots are held: no local slot · no remote account → no review body anywhere (waits/fails)
    expect(await run(44387)).toBe(75);
    expect(local).toHaveLength(terraSlots);
    expect(remote).toEqual([]);
  } finally {
    finish();
    await Promise.allSettled(active);
    rmSync(dir, { recursive: true, force: true });
  }
});

// REVIEW-BUSY-NOT-LIMITED · 12-09 06:2x KST (실측): the review loop dispatched 8 terra PRs in one tick (21:22:59Z); the HQ terra lane
// holds 2. The other six found «no local terra slot» → «terra placement: no eligible host» → claude-acp (on quota hold, «not signed-in
// on mshq») → grok — #44408 · #44478 reviewed by grok while terra (team 73 % · third 21 %) had room. A busy lane is not a limited one:
// the call waits for the HQ terra slot (bounded by wait_max_min) and only a lane with no account falls to the next reviewer.
test('12-09 06:2x: a third terra call while both HQ terra slots are busy waits for a slot — never falls to grok', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-terra-busy-'));
  const path = join(dir, 'events.jsonl');
  const at = Date.parse('2026-12-09T06:22:59+09:00');
  const reset = Date.parse('2026-12-10T07:37:26Z');
  const placement = loadReviewPlacementPolicy();
  const terraSlots = placement.localSlots?.terra ?? 0;
  expect(terraSlots).toBeGreaterThan(0);
  const policy = { ...loadReviewMixPolicy(), mix: { terra: 1, 'claude-acp': 1, 'gemini-acp': 0 }, whenBlocked: ['grok'] as const };
  const usage = [
    { provider: 'codex', account: 'default', status: 'ok', usedPercent: 100, resetsAt: reset },
    { provider: 'codex', account: 'team', status: 'ok', usedPercent: 73, resetsAt: reset },
    { provider: 'codex', account: 'third', status: 'ok', usedPercent: 21, resetsAt: reset },
  ];
  const door = new BrainDoor({ ledgerPath: path, now: () => at, gradeSteps: () => [],
    append: fact => appendFileSync(path, JSON.stringify(fact) + '\n'),
    buildFacts: () => ({ usage, caps: { 'codex:default': 100, 'codex:team': 100, 'codex:third': 100 }, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) as never });
  for (const { host } of hosts) door.signin(host, 'codex', true, '12-09 scene', 'default');
  for (const account of ['team', 'third']) door.signin('mshq', 'codex', true, '12-09 scene (per-account probe)', account);
  door.signin('mshq', 'claude', false, '12-09 scene (quota hold)');
  door.signin('msb1', 'grok', true, '12-09 scene');
  const remote: string[] = [];
  const local: PlacedReviewBrain[] = [];
  const rows: { event: string; data: Record<string, unknown> }[] = [];
  const finishers: (() => void)[] = [];
  let slept = 0;
  const deps: PlacementRunDeps = {
    hosts: () => ({ localCap: 0, hosts: hosts.slice(1) }),
    place: ({ candidates }) => candidates.map(c => c.host),
    isHq: () => true,
    brainChoices: () => { const rows2 = door.status(); return (host, reviewer) => door.forHostRoute(host, policy.reviewers[reviewer].engine, rows2, reviewer === 'grok'); },
    claimLocalAcp: (slots, reviewer) => claimLocalReviewAcpSlot(dir, slots, reviewer),
    ssh: (host, command) => { if (command.includes(' self review ')) remote.push(`${host} ${command.includes('"reviewer":"grok"') ? 'grok' : 'other'}`); return { rc: 0, stdout: Buffer.from(command.includes('review-outbox') && command.includes('tar -cf -') ? 'outbox' : '') }; },
    localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null, seedOutbox: () => null,
    mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => 'scene-1209-busy',
    // one poll later the first review is done and its slot is free
    sleep: async () => { slept += 1; finishers.shift()?.(); await new Promise(r => setTimeout(r, 10)); return true; },
    fail: () => {}, log: (event, data) => rows.push({ event, data: data as Record<string, unknown> }), now: () => at,
  };
  const run = (pr: number) => {
    const decision = decideReviewer({ pr, policy, signals: null });
    return placeSelfReview({ localHost: 'mshq', reviewArgv: [String(pr), '--json'], prArgs: [String(pr)], env: {}, policy: placement,
      brain: { reviewer: 'terra', decision: { ...decision, primary: 'terra', reviewer: 'terra', order: ['terra', 'claude-acp'], fallback: ['grok'] } },
      runLocal: async brain => { local.push(brain); await new Promise<void>(resolve => finishers.push(resolve)); return 0; },
    }, deps);
  };
  const active: Promise<number | null>[] = [];
  try {
    for (let k = 0; k < terraSlots; k++) active.push(run(44310 + k));
    expect(local.map(b => b.reviewer)).toEqual(Array.from({ length: terraSlots }, () => 'terra'));
    const third = run(44478);
    active.push(third);
    await new Promise(r => setTimeout(r, 50));
    finishers.splice(0).forEach(f => f());
    expect(await third).toBe(0);
    expect(remote).toEqual([]); // no grok body anywhere
    // the other half is tried (claude-acp · not signed-in on the HQ) — the last resort grok never is
    expect(rows.filter(r => r.event === 'fallback').map(r => r.data.reviewer)).toEqual(['claude-acp']);
    expect(slept).toBeGreaterThan(0);
    expect(local.map(b => b.reviewer)).toEqual(Array.from({ length: terraSlots + 1 }, () => 'terra'));
    expect(rows.find(r => r.event === 'wait')?.data.why).toContain('local terra slots busy — busy is not limited · waits for the slot before grok');
    console.log(`[synthetic] #44478 ${rows.find(r => r.event === 'wait')?.data.why} → terra on mshq`);
  } finally {
    finishers.splice(0).forEach(f => f());
    await Promise.allSettled(active);
    rmSync(dir, { recursive: true, force: true });
  }
});
