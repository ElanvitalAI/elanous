// SMART-RECEIPT-GAPS-REVIEW (0.4.18 P0 · 대표 12-17 «스마트 영수증 보강») — who added `--full`, and why, reaches the `self review` child.
// Scene on the real review route loop (runRoutedReview · only gh / usage / the child faked): a delta over budget makes the router
// retry `--full` — that child carries `review-route:retry-full|<why>`; a caller's own `--full` is never re-labelled by the router.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { runRoutedReview } from '../../llm-route/route-cli.js';
import type { RouterPorts, RouterState } from '../../llm-route/router.js';
import { DEFAULT_ROUTE_POLICY } from '../../llm-route/route-store.js';
import { loadCard } from '../../loop-agent/card.js';
import { withPolicies } from '../../loop-agent/policy-context.js';
import type { BodyCtx } from '../../loop-agent/runtime.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../loop-agent/v3/review-loop-kind.js';
import { loadReviewMixPolicy, reviewersOf } from '../review-mix/index.js';
import { REVIEW_FULL_BY_ENV, fullByValue, fullRequestOf } from './full-request.js';

import { proactiveGreenWaits } from './index.js';
import { livePullPolicy } from '../work-pull/index.js';

describe('full-request — the adder of --full is recorded', () => {
  test('value round-trips · absent env = direct cli · newlines and pipes cannot forge a second field', () => {
    expect(fullRequestOf({ [REVIEW_FULL_BY_ENV]: fullByValue('review-loop:fullNext', 'refused delta-base-invalid') }))
      .toEqual({ by: 'review-loop:fullNext', why: 'refused delta-base-invalid' });
    expect(fullRequestOf({})).toEqual({ by: 'cli', why: 'direct --full (no adder recorded)' });
    expect(fullRequestOf({ [REVIEW_FULL_BY_ENV]: fullByValue('a|b\nc', 'x|y') })).toEqual({ by: 'a b c', why: 'x y' });
  });

  function route(extra: string[], o: { deltaRefusal?: string; always?: boolean } = {}) {
    const HEAD = 'a'.repeat(40); const now = Date.parse('2026-12-17T00:00:00Z');
    let state: RouterState = { health: {}, alarms: {} };
    const usage = ['codex:default', 'codex:team', 'codex:third', 'claude:default', 'agy:default', 'grok:default']
      .map(k => { const [provider, account] = k.split(':'); return { provider: provider!, account: account!, usedPercent: 10, status: 'ok' as const }; });
    const ports: RouterPorts = { policy: DEFAULT_ROUTE_POLICY, now: () => now, readUsage: () => ({ ts: now, accounts: usage }), refreshUsage: () => ({ ts: now, accounts: usage }),
      readState: () => state, writeState: (x) => { state = x; }, post: () => {}, refreshCredential: () => false };
    const reviewers = loadReviewMixPolicy().reviewers;
    const calls: Array<{ full: boolean; by: string | undefined }> = []; const faults: string[] = [];
    const code = runRoutedReview('47334', extra, {
      prHead: () => HEAD, ports, engines: reviewers,
      mix: { reviewer: 'terra', order: ['terra'], blocked: {}, line: 'sim mix' },
      spawn: (args, env) => {
        calls.push({ full: args.includes('--full'), by: env[REVIEW_FULL_BY_ENV] });
        const i = args.indexOf('--acp-model'); const model = i >= 0 ? args[i + 1] : args[args.indexOf('--model') + 1];
        if (o.always || calls.length === 1 && !args.includes('--full')) {
          return { stdout: JSON.stringify({ reviewed: false, refusal: 'delta-base-invalid', deltaRefusal: o.deltaRefusal ?? 'delta-diff-over-20562-chars', headCommit: HEAD }), stderr: '', status: 3 };
        }
        return { stdout: JSON.stringify({ reviewed: true, verdict: 'pass', headCommit: HEAD, respondedModel: model }), stderr: '', status: 0 };
      },
      persist: () => {}, report: (_ports, id, r) => { if (!r.ok) faults.push(id); return { class: 'ok', unhealthy: false } as never; }, out: () => {}, err: () => {},
    });
    return { code, calls, faults };
  }

  test('the router retries a delta over budget with --full and names itself (review-route:retry-full · the why)', () => {
    const { calls } = route([]);
    expect(calls[0]).toEqual({ full: false, by: undefined });
    expect(calls[1]!.full).toBe(true);
    expect(fullRequestOf({ [REVIEW_FULL_BY_ENV]: calls[1]!.by })).toMatchObject({ by: 'review-route:retry-full', why: expect.stringContaining('delta over budget') });
  });

  // 12-31: 5 of 9 reviews asked for by `eln review` ended here without a verdict, while the review loop went on with one full review.
  test('any invalid delta base gets one full review, as in the review loop', () => {
    const { code, calls, faults } = route([], { deltaRefusal: 'main-merge-review-head-not-first-parent' });
    expect(calls.map(c => c.full)).toEqual([false, true]);
    expect([code, faults]).toEqual([0, []]);
    expect(fullRequestOf({ [REVIEW_FULL_BY_ENV]: calls[1]!.by }).why).toContain('main-merge-review-head-not-first-parent');
  });

  test('a full review that is refused too is the end: two runs, no verdict, and the route is not blamed', () => {
    const { code, calls, faults } = route([], { deltaRefusal: 'main-merge-review-head-not-first-parent', always: true });
    expect(calls.map(c => c.full)).toEqual([false, true]);
    expect([code, faults]).toEqual([3, []]);
    expect(route(['--full'], { always: true }).calls).toHaveLength(1);
  });

  test("a caller's own --full is not re-labelled by the router (the caller's env names it)", () => {
    const { calls } = route(['--full']);
    expect(calls.every(c => c.full && c.by === undefined)).toBe(true);
  });
});

test('proactive GREEN requests use roster, board priority and receipt age, excluding closed or unknown draft state', () => {
  const prs = [1, 2, 3, 4, 5, 6].map(number => ({
    number, headRefOid: String(number).repeat(40), files: [], state: number === 5 ? 'CLOSED' : 'OPEN',
    ...(number === 6 ? {} : { isDraft: false }), body: `칸: CELL-${number}`,
  }));
  const cells = prs.map(({ number }) => ({ id: `CELL-${number}`, priority: number === 2 ? 'P0' : 'P1' }));
  const waits = proactiveGreenWaits([...prs, ...prs], cells, livePullPolicy().policy, new Map([['CELL-4', 0]]), pr => 10 - pr);
  expect(waits.map(w => w.pr)).toEqual([4, 2, 3, 1]);
});

test('proactive GREEN candidate without an eligible reviewer creates neither waiver-card steps nor organChoices', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'proactive-no-waiver-'));
  try {
    const now = new Date('2026-12-18T12:00:00Z');
    const card = loadCard('review-loop');
    const reviewer = reviewersOf(loadReviewMixPolicy())[0]!;
    const proactiveHead = 'a'.repeat(40);
    const explicitHead = 'b'.repeat(40);
    const deps: ReviewLoopDeps = {
      landRows: () => [],
      trainRequests: () => [{ pr: 202, head: explicitHead, since: now.toISOString(), trainAskedAt: now.toISOString() }],
      proactiveGreenWaits: () => [{ pr: 101, head: proactiveHead, since: now.toISOString(), proactive: true }],
      decide: pr => ({
        pr, primary: reviewer, reviewer: null, order: [], fallback: [],
        blocked: { [reviewer]: 'pace' }, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'no reviewer',
      }),
      freeSlots: () => 1,
      result: () => null,
      alive: () => true,
      logTail: () => '',
      start: () => ({ ok: false, why: 'unexpected start' }),
      release() {},
      heartbeat() {},
      stop: () => true,
      writeTriage: () => false,
      post: () => null,
    };
    const body = createReviewLoopBody({ stateRoot, card }, deps);
    const ctx = { now, card } as BodyCtx;
    const obs = await withPolicies(card.policies, () => Promise.resolve(body.observe(ctx)));
    const planned = body.plan(obs, ctx);
    const organChoices = (obs as { elan?: { organChoices?: Array<{ action: string; target?: string }> } }).elan?.organChoices ?? [];
    expect(planned.some(a => a.action === 'waiver-card' && a.target?.startsWith('101@'))).toBe(false);
    expect(organChoices.some(c => c.action === 'waiver-card' && c.target?.startsWith('101@'))).toBe(false);
    expect(planned.some(a => a.action === 'waiver-card' && a.target?.startsWith('202@'))).toBe(false);
    expect(organChoices.some(c => c.action === 'waiver-card' && c.target?.startsWith('202@'))).toBe(false);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
