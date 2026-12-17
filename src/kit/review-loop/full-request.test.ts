// SMART-RECEIPT-GAPS-REVIEW (0.4.18 P0 · 대표 12-17 «스마트 영수증 보강») — who added `--full`, and why, reaches the `self review` child.
// Scene on the real review route loop (runRoutedReview · only gh / usage / the child faked): a delta over budget makes the router
// retry `--full` — that child carries `review-route:retry-full|<why>`; a caller's own `--full` is never re-labelled by the router.
import { describe, expect, test } from 'bun:test';
import { runRoutedReview } from '../../llm-route/route-cli.js';
import type { RouterPorts, RouterState } from '../../llm-route/router.js';
import { DEFAULT_ROUTE_POLICY } from '../../llm-route/route-store.js';
import { loadReviewMixPolicy } from '../review-mix/index.js';
import { REVIEW_FULL_BY_ENV, fullByValue, fullRequestOf } from './full-request.js';

describe('full-request — the adder of --full is recorded', () => {
  test('value round-trips · absent env = direct cli · newlines and pipes cannot forge a second field', () => {
    expect(fullRequestOf({ [REVIEW_FULL_BY_ENV]: fullByValue('review-loop:fullNext', 'refused delta-base-invalid') }))
      .toEqual({ by: 'review-loop:fullNext', why: 'refused delta-base-invalid' });
    expect(fullRequestOf({})).toEqual({ by: 'cli', why: 'direct --full (no adder recorded)' });
    expect(fullRequestOf({ [REVIEW_FULL_BY_ENV]: fullByValue('a|b\nc', 'x|y') })).toEqual({ by: 'a b c', why: 'x y' });
  });

  function route(extra: string[]) {
    const HEAD = 'a'.repeat(40); const now = Date.parse('2026-12-17T00:00:00Z');
    let state: RouterState = { health: {}, alarms: {} };
    const usage = ['codex:default', 'codex:team', 'codex:third', 'claude:default', 'agy:default', 'grok:default']
      .map(k => { const [provider, account] = k.split(':'); return { provider: provider!, account: account!, usedPercent: 10, status: 'ok' as const }; });
    const ports: RouterPorts = { policy: DEFAULT_ROUTE_POLICY, now: () => now, readUsage: () => ({ ts: now, accounts: usage }), refreshUsage: () => ({ ts: now, accounts: usage }),
      readState: () => state, writeState: (x) => { state = x; }, post: () => {}, refreshCredential: () => false };
    const reviewers = loadReviewMixPolicy().reviewers;
    const calls: Array<{ full: boolean; by: string | undefined }> = [];
    const code = runRoutedReview('47334', extra, {
      prHead: () => HEAD, ports, engines: reviewers,
      mix: { reviewer: 'terra', order: ['terra'], blocked: {}, line: 'sim mix' },
      spawn: (args, env) => {
        calls.push({ full: args.includes('--full'), by: env[REVIEW_FULL_BY_ENV] });
        const i = args.indexOf('--acp-model'); const model = i >= 0 ? args[i + 1] : args[args.indexOf('--model') + 1];
        if (calls.length === 1 && !args.includes('--full')) {
          return { stdout: JSON.stringify({ reviewed: false, refusal: 'delta-base-invalid', deltaRefusal: 'delta-diff-over-20562-chars', headCommit: HEAD }), stderr: '', status: 3 };
        }
        return { stdout: JSON.stringify({ reviewed: true, verdict: 'pass', headCommit: HEAD, respondedModel: model }), stderr: '', status: 0 };
      },
      persist: () => {}, report: () => ({ class: 'ok', unhealthy: false }) as never, out: () => {}, err: () => {},
    });
    return { code, calls };
  }

  test('the router retries a delta over budget with --full and names itself (review-route:retry-full · the why)', () => {
    const { calls } = route([]);
    expect(calls[0]).toEqual({ full: false, by: undefined });
    expect(calls[1]!.full).toBe(true);
    expect(fullRequestOf({ [REVIEW_FULL_BY_ENV]: calls[1]!.by })).toMatchObject({ by: 'review-route:retry-full', why: expect.stringContaining('delta over budget') });
  });

  test("a caller's own --full is not re-labelled by the router (the caller's env names it)", () => {
    const { calls } = route(['--full']);
    expect(calls.every(c => c.full && c.by === undefined)).toBe(true);
  });
});
