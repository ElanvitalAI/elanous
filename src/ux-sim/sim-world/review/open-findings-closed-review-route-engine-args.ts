// OPEN-FINDINGS-CLOSED-REVIEW-ROUTE-ENGINE-ARGS: proves that #51900's review finding on REVIEW-ROUTE-ENGINE-ARGS
// (C1: ACP args derived from review.yaml; C2: engine mismatch & unreported model refused without persisting, advancing
// to the next route; 47135#1 placement-approved fallback recorded without route copy/ok; E1: fail-closed on damaged
// review.yaml or missing PR head) is already repaired on main via runRoutedReview in src/llm-route/route-cli.ts.
import { join } from 'node:path';
import {
  REVIEWER_ROWS_UNREADABLE,
  runRoutedReview,
  selfReviewArgsFor,
  type ReviewerChannelRow,
} from '../../../llm-route/route-cli.js';
import type { RouterPorts, RouterState } from '../../../llm-route/router.js';
import { DEFAULT_ROUTE_POLICY } from '../../../llm-route/route-store.js';
import { loadReviewMixPolicy, parseReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { llmPackView } from '../../../kit/resource-facts/llm-pack.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type ChildAnswer =
  | 'mismatch'
  | 'unreported'
  | 'gemini-approved'
  | 'grok-approved-other'
  | 'grok-approved-same-family'
  | 'claude-out-of-mix'
  | 'same';

type DriveResult = {
  commands: string[][];
  code: number;
  routes: string[];
  persisted: string[];
  ok: string[];
  out: Record<string, unknown> | null;
  refused: string[];
  errs: string[];
}

function driveRoutedReview(
  seed: number,
  answer: ChildAnswer,
  opts: {
    engines?: Readonly<Record<string, ReviewerChannelRow>> | null;
    prHead?: string | null;
    extra?: readonly string[];
  } = {},
): DriveResult {
  const pr = String(47135 + (seed % 10));
  const head = ((seed % 16).toString(16)).repeat(40);
  const now = Date.parse('2026-12-27T00:00:00Z') + seed * 1000;
  let state: RouterState = { health: {}, alarms: {} };
  const usage = ['codex:default', 'codex:team', 'codex:third', 'claude:default', 'agy:default', 'grok:default']
    .map((k) => {
      const [provider, account] = k.split(':');
      return { provider: provider!, account: account!, usedPercent: 10, status: 'ok' as const };
    });
  const ports: RouterPorts = {
    policy: DEFAULT_ROUTE_POLICY,
    now: () => now,
    readUsage: () => ({ ts: now, accounts: usage }),
    refreshUsage: () => ({ ts: now, accounts: usage }),
    readState: () => state,
    writeState: (x) => { state = x; },
    post: () => {},
    refreshCredential: () => false,
  };
  const reviewers = loadReviewMixPolicy().reviewers;
  const ac = DEFAULT_ROUTE_POLICY.routes['agy-claude-acp']!;
  const geminiModel = DEFAULT_ROUTE_POLICY.routes[reviewers['gemini-acp']!.engine]!.model;
  const claudeAcpModel = DEFAULT_ROUTE_POLICY.routes[reviewers['claude-acp']!.engine]!.model;
  const terraModel = DEFAULT_ROUTE_POLICY.routes['terra-third']!.model;
  const commands: string[][] = [];
  const routes: string[] = [];
  const persisted: string[] = [];
  const ok: string[] = [];
  const refused: string[] = [];
  const errs: string[] = [];
  let out: Record<string, unknown> | null = null;

  const askedModel = (args: readonly string[]) => {
    const idx = args.indexOf('--acp-model');
    return idx >= 0 ? args[idx + 1]! : args[args.indexOf('--model') + 1]!;
  };
  const verdict = (fields: Record<string, unknown>) => JSON.stringify({
    reviewed: true,
    verdict: 'pass',
    headCommit: head,
    ...fields,
  });

  const code = runRoutedReview(pr, opts.extra ?? [], {
    prHead: () => (opts.prHead === undefined ? head : opts.prHead),
    ports,
    engines: opts.engines === undefined ? reviewers : opts.engines,
    mix: {
      reviewer: 'agy-claude',
      order: ['agy-claude', 'gemini-acp'],
      fallback: ['grok'],
      blocked: {},
      line: 'sim mix',
    },
    spawn: (args) => {
      commands.push([...args]);
      const model = askedModel(args);
      routes.push(model);
      if (answer === 'same' || model !== ac.model) {
        return { stdout: verdict({ respondedModel: model }), stderr: '', status: 0 };
      }
      if (answer === 'mismatch') {
        return { stdout: verdict({ respondedModel: terraModel }), stderr: '', status: 0 };
      }
      if (answer === 'gemini-approved') {
        return {
          stdout: verdict({
            reviewer: 'gemini-acp',
            respondedModel: geminiModel,
            fallback: 'agy-claude placement: no eligible host',
          }),
          stderr: '',
          status: 0,
        };
      }
      if (answer === 'grok-approved-other') {
        return {
          stdout: verdict({
            reviewer: 'grok',
            respondedModel: geminiModel,
            fallback: 'agy-claude placement: no eligible host',
          }),
          stderr: '',
          status: 0,
        };
      }
      if (answer === 'grok-approved-same-family') {
        return {
          stdout: verdict({
            reviewer: 'grok',
            respondedModel: ac.model,
            fallback: 'agy-claude placement: no eligible host',
          }),
          stderr: '',
          status: 0,
        };
      }
      if (answer === 'claude-out-of-mix') {
        return {
          stdout: verdict({
            reviewer: 'claude-acp',
            respondedModel: claudeAcpModel,
            fallback: 'agy-claude placement: no eligible host',
          }),
          stderr: '',
          status: 0,
        };
      }
      // unreported
      return { stdout: verdict({ reviewer: 'agy-claude' }), stderr: '', status: 0 };
    },
    persist: (route) => { persisted.push(route); },
    report: (_p, route, r) => { if (r.ok) ok.push(route); return { class: 'ok', unhealthy: false } as never; },
    out: (text) => {
      try { out = JSON.parse(text.trim().split('\n').at(-1) ?? 'null'); } catch { out = null; }
    },
    err: (line) => {
      errs.push(line);
      if (line.includes('verdict refused')) refused.push(line);
    },
  });

  return { commands, code, routes, persisted, ok, out, refused, errs };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-FINDINGS-CLOSED-REVIEW-ROUTE-ENGINE-ARGS',
  title: 'Open findings on REVIEW-ROUTE-ENGINE-ARGS (#51900) are closed on main across C1, C2, and E1',
  async run(ctx) {
    const reviewers = loadReviewMixPolicy().reviewers;
    const acRoute = DEFAULT_ROUTE_POLICY.routes['agy-claude-acp']!;
    const geminiRoute = DEFAULT_ROUTE_POLICY.routes[reviewers['gemini-acp']!.engine]!;
    const terraModel = DEFAULT_ROUTE_POLICY.routes['terra-third']!.model;

    // C1: selfReviewArgsFor derives ACP flags from review.yaml / review-reviewers.yaml, and
    // runRoutedReview strips conflicting caller engine/save flags via routedReviewExtras.
    const acFlags = selfReviewArgsFor(acRoute, reviewers);
    ctx.recorder.event('c1.args', { acFlags });
    if (acFlags.join(' ') !== `--acp --acp-backend ${reviewers['agy-claude'].acpBackend} --acp-model ${acRoute.model}`) {
      return simWorldFailure(JSON.stringify(acFlags), 'C1: agy-claude-acp must derive ACP flags from review.yaml');
    }

    // C2 (mismatch): responder reports terra model when agy-claude-acp was asked -> refused,
    // not persisted or marked ok for agy-claude-acp, advances to gemini-neon-acp and persists there.
    const mismatch = driveRoutedReview(ctx.seed, 'mismatch', {
      extra: ['--model', terraModel, '--acp-backend', 'codex', '--acp-model', terraModel, '--save', '/tmp/bad.json', '--full'],
    });
    ctx.recorder.event('c2.mismatch', mismatch);
    const pr = String(47135 + (ctx.seed % 10));
    const expectedFirstCmd = [
      'self', 'review', pr,
      '--acp', '--acp-backend', reviewers['agy-claude'].acpBackend!, '--acp-model', acRoute.model,
      '--json', '--full',
    ];
    if (
      mismatch.code !== 0
      || JSON.stringify(mismatch.commands[0]) !== JSON.stringify(expectedFirstCmd)
      || mismatch.commands.length !== 2
      || mismatch.refused.length !== 1
      || !mismatch.refused[0]?.includes('responded-model-mismatch')
      || mismatch.persisted.join(',') !== geminiRoute.engine
      || mismatch.ok.join(',') !== geminiRoute.engine
      || mismatch.out?.respondedModel !== geminiRoute.model
    ) {
      return simWorldFailure(JSON.stringify({ expectedFirstCmd, mismatch }), 'C2: mismatch must refuse without saving and advance to next route');
    }

    // C2 (unreported): responder omits respondedModel -> refused, not persisted, advances to next route.
    const unreported = driveRoutedReview(ctx.seed, 'unreported');
    ctx.recorder.event('c2.unreported', unreported);
    if (
      unreported.code !== 0
      || unreported.commands.length !== 2
      || unreported.refused.length !== 1
      || !unreported.refused[0]?.includes('responded-model-unknown')
      || unreported.persisted.includes('agy-claude-acp')
      || unreported.ok.includes('agy-claude-acp')
      || unreported.persisted.join(',') !== geminiRoute.engine
    ) {
      return simWorldFailure(JSON.stringify(unreported), 'C2: unreported model must refuse without saving and advance to next route');
    }

    // C2 + 47135#1: placement-approved fallback (gemini-acp in mix, gemini model answered)
    // records as fallback without saving an agy-claude-acp route copy or marking agy-claude-acp ok;
    // placement-approved grok with gemini model answering is refused and advances.
    const approved = driveRoutedReview(ctx.seed, 'gemini-approved');
    ctx.recorder.event('c2.placement-approved', approved);
    if (
      approved.code !== 0
      || approved.commands.length !== 1
      || approved.persisted.length !== 0
      || approved.ok.length !== 0
      || approved.out?.reviewer !== 'gemini-acp'
      || typeof approved.out?.fallback !== 'string'
    ) {
      return simWorldFailure(JSON.stringify(approved), 'C2/47135#1: placement-approved fallback must not write route copy or mark requested route ok');
    }

    const grokOther = driveRoutedReview(ctx.seed, 'grok-approved-other');
    ctx.recorder.event('c2.placement-mismatch', grokOther);
    if (
      grokOther.code !== 0
      || grokOther.commands.length < 2
      || grokOther.refused.length !== 1
      || grokOther.persisted.includes('agy-claude-acp')
      || grokOther.ok.includes('agy-claude-acp')
    ) {
      return simWorldFailure(JSON.stringify(grokOther), 'C2/47135#1: mismatched fallback responder must be refused and advance to next route');
    }

    for (const answer of ['grok-approved-same-family', 'claude-out-of-mix'] as const) {
      const sameFamilyFallback = driveRoutedReview(ctx.seed, answer);
      ctx.recorder.event('c2.placement-same-family-unauthorized', { answer, ...sameFamilyFallback });
      if (
        sameFamilyFallback.code !== 0
        || sameFamilyFallback.commands.length !== 2
        || sameFamilyFallback.refused.length !== 1
        || !sameFamilyFallback.refused[0]?.includes('responded-model-mismatch')
        || sameFamilyFallback.persisted.includes('agy-claude-acp')
        || sameFamilyFallback.ok.includes('agy-claude-acp')
        || sameFamilyFallback.persisted.join(',') !== geminiRoute.engine
      ) {
        return simWorldFailure(
          JSON.stringify({ answer, sameFamilyFallback }),
          `C2/47135#1: unauthorized same-family placement fallback (${answer}) must be refused and advance to next route`,
        );
      }
    }

    // E1: missing or damaged inputs (unreadable review.yaml, empty reviewer row, missing PR head)
    // fail closed with exit code 3, spawning nothing and persisting nothing.
    const parseOrNull = (fn: () => { reviewers: Readonly<Record<string, ReviewerChannelRow>> }) => {
      try { return fn().reviewers; } catch { return null; }
    };
    const unreadable = parseOrNull(() => loadReviewMixPolicy(join(ctx.universeRoot, 'missing-review.yaml')));
    const badDoc = structuredClone(llmPackView('review-mix')) as { reviewers: Record<string, unknown> };
    badDoc.reviewers['agy-claude'] = {};
    const emptyRow = parseOrNull(() => parseReviewMixPolicy(badDoc));

    for (const [label, engines] of [['unreadable-review-yaml', unreadable], ['empty-reviewer-row', emptyRow], ['no-reviewers', {}]] as const) {
      const fail = driveRoutedReview(ctx.seed, 'same', { engines });
      ctx.recorder.event('e1.damaged-policy', { label, code: fail.code, commands: fail.commands.length });
      if (
        (engines !== null && Object.keys(engines).length !== 0)
        || fail.code !== 3
        || fail.commands.length !== 0
        || fail.persisted.length !== 0
        || !fail.errs.some((l) => l.startsWith(REVIEWER_ROWS_UNREADABLE))
      ) {
        return simWorldFailure(JSON.stringify({ label, fail }), `E1: ${label} must fail closed without spawning`);
      }
    }

    const noHead = driveRoutedReview(ctx.seed, 'same', { prHead: null });
    ctx.recorder.event('e1.missing-head', { code: noHead.code, commands: noHead.commands.length });
    if (
      noHead.code !== 3
      || noHead.commands.length !== 0
      || noHead.persisted.length !== 0
      || !noHead.errs.some((l) => l.includes('could not read the head'))
    ) {
      return simWorldFailure(JSON.stringify(noHead), 'E1: missing PR head must fail closed without spawning');
    }

    return { ok: true };
  },
}];
