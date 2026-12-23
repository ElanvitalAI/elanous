// #47130 r1: Terra answered an agy Claude review. Observe both the child command and the verdict ledger.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { runRoutedReview, selfReviewArgsFor } from '../../../llm-route/route-cli.js';
import { DEFAULT_ROUTE_POLICY } from '../../../llm-route/route-store.js';
import { reportResult, type RouterState } from '../../../llm-route/router.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-ROUTE-ENGINE-ARGS-JUDGE',
  title: 'Route reviews by reviewer row and reject mismatched or missing engines',
  async run(ctx) {
    const reviewers = loadReviewMixPolicy().reviewers;
    const policy = DEFAULT_ROUTE_POLICY;
    // Model ids come from the one catalog (LLM-CATALOG-LITERALS ratchet) — the route rows the reviewers run.
    const claude = catalogRouteModelId('agy-claude-acp');
    const neon = catalogRouteModelId('gemini-neon-acp');
    const hydrogen = catalogRouteModelId('gemini-acp');
    const terra = catalogRouteModelId('terra-third');
    const grok = catalogRouteModelId('grok');
    const expected: Record<string, string[]> = {
      'agy-claude-acp': ['--acp', '--acp-backend', 'agy', '--acp-model', claude],
      'gemini-neon-acp': ['--acp', '--acp-backend', 'agy', '--acp-model', neon],
      'claude-acp': ['--acp', '--acp-backend', 'claude', '--acp-model', catalogRouteModelId('claude-acp')],
      'gemini-acp': ['--acp', '--acp-backend', 'agy', '--acp-model', hydrogen],
      'terra-third': ['--model', terra],
      grok: ['--model', grok],
    };
    for (const [id, flags] of Object.entries(expected)) {
      const def = policy.routes[id]!;
      const actual = selfReviewArgsFor(def, reviewers);
      if (!isDeepStrictEqual(actual, flags)) return simWorldFailure(JSON.stringify({ id, actual, flags }));
      if (id === 'agy-claude-acp' || id === 'claude-acp') {
        const unnamed = selfReviewArgsFor({ ...def, engine: 'unlisted' }, reviewers);
        if (!isDeepStrictEqual(unnamed, flags)) return simWorldFailure(JSON.stringify({ id, unnamed, flags }));
      }
    }

    const head = 'a'.repeat(40);
    const ts = Date.parse('2026-12-17T00:00:00Z');
    const usage = () => ({ ts, accounts: [{ provider: 'agy', account: 'default', usedPercent: 10, status: 'ok' as const }] });
    const ledger = join(ctx.universeRoot, 'verdicts.jsonl');
    for (const first of [terra, undefined, claude]) {
      writeFileSync(ledger, '');
      let state: RouterState = { health: {}, alarms: {} };
      const calls: string[][] = [];
      const successes: string[] = [];
      const output: string[] = [];
      const code = runRoutedReview('47130', [], {
        engines: reviewers, prHead: () => head,
        mix: { reviewer: 'agy-claude', order: ['agy-claude', 'gemini-acp'], blocked: {}, line: 'sim mix' },
        ports: { policy, now: () => ts, readUsage: usage, refreshUsage: usage, readState: () => state,
          writeState: next => { state = next; }, post: () => {} },
        spawn(args) {
          calls.push([...args]);
          const respondedModel = calls.length === 1 ? first : neon;
          return { status: 0, stderr: '', stdout: JSON.stringify({ reviewed: true, verdict: 'pass', headCommit: head, respondedModel }) };
        },
        persist(route, _engine, _pr, _head, result) {
          appendFileSync(ledger, JSON.stringify([route, result.respondedModel]) + '\n');
        },
        report(ports, route, result) {
          if (result.ok) successes.push(route);
          return reportResult(ports, route, result);
        },
        out: line => output.push(JSON.parse(line).respondedModel),
        err: line => ctx.recorder.event('review.route', { line }),
      });
      const saved = readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
      const routes = first === claude ? ['agy-claude-acp'] : ['agy-claude-acp', 'gemini-neon-acp'];
      const winner = first === claude ? 'agy-claude-acp' : 'gemini-neon-acp';
      const model = first === claude ? claude : neon;
      const actual = { code, calls, saved, successes, output };
      const wanted = { code: 0, calls: routes.map(id => ['self', 'review', '47130', ...expected[id]!, '--json']),
        saved: [[winner, model]], successes: [winner], output: [model] };
      ctx.recorder.event('review.verdict', { first: first ?? 'unreported', ...actual });
      if (!isDeepStrictEqual(actual, wanted)) return simWorldFailure(JSON.stringify({ actual, wanted }));
    }
    return { ok: true };
  },
}];
