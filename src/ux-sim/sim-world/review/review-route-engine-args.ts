// REVIEW-ROUTE-ENGINE-ARGS (0.4.18 P0 · 12-17 · #47130 r1 measured: the agy-claude-acp route ran `self review --model …`, codex terra
// answered (respondedModel gpt-6.1-terra) and the verdict was saved as agy-claude-acp).
// S: `eln review <PR>` picks a route by the review mix, then turns the route into `self review` flags.
// C: the flags came from two hard-coded engines (claude-acp · gemini-acp) — every other ACP-only reviewer silently ran on `--model`.
// Q: does each routed review run on the engine its reviewer row names · is a verdict from another engine ever recorded?
// A: real code over the live policies (graphs/policies/llm/review.yaml reviewers · resource-facts routes): agy-claude-acp → agy ACP
//    with its catalog model · gemini-neon-acp → agy ACP · terra/grok stay native `--model` · a verdict whose responder is another
//    family (or unreported) is refused (assessReviewEngineValidity · fail-closed).
import { isPlacedFallback, REVIEWER_ROWS_UNREADABLE, routedReviewInvalid, runRoutedReview, selfReviewArgsFor, type ReviewerChannelRow } from '../../../llm-route/route-cli.js';
import type { RouterPorts, RouterState } from '../../../llm-route/router.js';
import { DEFAULT_ROUTE_POLICY } from '../../../llm-route/route-store.js';
import { mkdtempSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrainDoor } from '../../../kit/brain-door/live.js';
import { loadReviewMixPolicy, parseReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { llmPackView } from '../../../kit/resource-facts/llm-pack.js';
import type { SimWorldScenario } from '../types.js';

/** REVIEW-AGY-CLAUDE-CATALOG-ROUTE: the placement door's per-host choice for the agy-claude reviewer (live catalog ⊕ review.yaml) on
 *  hosts with an agy sign-in (the same call review-placement's brainChoices makes) · before the catalog route = 0 hosts. */
export function agyClaudeHostsScene(root: string = tmpdir()): { eligible: string[]; refused: string[]; neon: string[] } {
  const dir = mkdtempSync(join(root, 'agy-claude-'));
  try {
    const path = join(dir, 'events.jsonl');
    const now = Date.parse('2026-12-17T00:00:00Z');
    const door = new BrainDoor({ ledgerPath: path, now: () => now, gradeSteps: () => [],
      append: fact => appendFileSync(path, JSON.stringify(fact) + '\n'),
      buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 100 /* 출처: sim quota ceiling for an unmetered account */, pace: {}, routerUses: {}, routerRoutes: {} }) });
    for (const host of ['worker-a', 'worker-b']) door.signin(host, 'agy', true, 'scene');
    door.signin('worker-c', 'agy', false, 'scene');
    const mix = loadReviewMixPolicy();
    const rows = door.status();
    const pick = (reviewer: 'agy-claude' | 'gemini-acp') => ['worker-a', 'worker-b', 'worker-c'].filter(h => door.forHostRoute(h, mix.reviewers[reviewer].engine, rows).ok);
    const eligible = pick('agy-claude');
    return { eligible, refused: ['worker-a', 'worker-b', 'worker-c'].filter(h => !eligible.includes(h)), neon: pick('gemini-acp') };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function engineArgsScene(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of ['agy-claude-acp', 'gemini-neon-acp', 'claude-acp', 'gemini-acp', 'terra-third', 'grok']) {
    const def = DEFAULT_ROUTE_POLICY.routes[id];
    if (def) out[id] = selfReviewArgsFor(def).join(' ');
  }
  return out;
}

export function engineMismatchScene(): { mismatch: string | null; unreported: string | null; same: string | null } {
  const def = DEFAULT_ROUTE_POLICY.routes['agy-claude-acp']!;
  return {
    mismatch: routedReviewInvalid(def, { verdict: 'pass', respondedModel: DEFAULT_ROUTE_POLICY.routes['terra-third']!.model }),
    unreported: routedReviewInvalid(def, { verdict: 'pass' }),
    same: routedReviewInvalid(def, { verdict: 'pass', respondedModel: def.model }),
  };
}

/** The real `eln review <PR>` loop (runRoutedReview) with only the outside world faked — gh head · usage · the `self review` child.
 *  The mix asks agy-claude first, then gemini-acp. `answer` = what the agy-claude child answers; every other child answers with the
 *  model it was asked for (a valid verdict of its own route).
 *  gemini-approved = the placement approved gemini-acp (fallback mark) and gemini answered · grok-approved-other = the placement
 *  approved grok but another engine answered · gemini = another engine answered with no placement approval · unreported. */
export function routedReviewScene(answer: 'gemini-approved' | 'grok-approved-other' | 'gemini' | 'unreported',
  /** failure paths: the reviewer rows the loop gets (null = review.yaml gave none) · absent = the live policy rows */
  rows?: Readonly<Record<string, ReviewerChannelRow>> | null): {
  code: number; routes: string[]; persisted: string[]; ok: string[]; out: Record<string, unknown> | null; refused: string[]; errs: string[] } {
  const HEAD = 'a'.repeat(40);
  const now = Date.parse('2026-12-17T00:00:00Z');
  let state: RouterState = { health: {}, alarms: {} };
  const usage = ['codex:default', 'codex:team', 'codex:third', 'claude:default', 'agy:default', 'grok:default']
    .map(k => { const [provider, account] = k.split(':'); return { provider: provider!, account: account!, usedPercent: 10, status: 'ok' as const }; });
  const ports: RouterPorts = { policy: DEFAULT_ROUTE_POLICY, now: () => now, readUsage: () => ({ ts: now, accounts: usage }), refreshUsage: () => ({ ts: now, accounts: usage }),
    readState: () => state, writeState: (x) => { state = x; }, post: () => {}, refreshCredential: () => false };
  const reviewers = loadReviewMixPolicy().reviewers;
  const ac = DEFAULT_ROUTE_POLICY.routes['agy-claude-acp']!;
  const modelOf = (reviewer: string) => DEFAULT_ROUTE_POLICY.routes[reviewers[reviewer as keyof typeof reviewers]!.engine]!.model;
  const routes: string[] = []; const persisted: string[] = []; const ok: string[] = []; const refused: string[] = []; const errs: string[] = [];
  let out: Record<string, unknown> | null = null;
  const verdict = (o: Record<string, unknown>) => JSON.stringify({ reviewed: true, verdict: 'pass', headCommit: HEAD, ...o });
  const asked = (args: readonly string[]) => { const i = args.indexOf('--acp-model'); return i >= 0 ? args[i + 1]! : args[args.indexOf('--model') + 1]!; };
  const code = runRoutedReview('47135', [], {
    prHead: () => HEAD, ports, engines: rows === undefined ? reviewers : rows,
    mix: { reviewer: 'agy-claude', order: ['agy-claude', 'gemini-acp'], fallback: ['grok'], blocked: {}, line: 'sim mix' },
    spawn: (args) => {
      const model = asked(args);
      routes.push(model);
      if (model !== ac.model) return { stdout: verdict({ respondedModel: model }), stderr: '', status: 0 };
      if (answer === 'gemini-approved') return { stdout: verdict({ reviewer: 'gemini-acp', respondedModel: modelOf('gemini-acp'), fallback: 'agy-claude placement: no eligible host' }), stderr: '', status: 0 };
      if (answer === 'grok-approved-other') return { stdout: verdict({ reviewer: 'grok', respondedModel: modelOf('gemini-acp'), fallback: 'agy-claude placement: no eligible host' }), stderr: '', status: 0 };
      if (answer === 'gemini') return { stdout: verdict({ reviewer: 'agy-claude', respondedModel: modelOf('gemini-acp') }), stderr: '', status: 0 };
      return { stdout: verdict({ reviewer: 'agy-claude' }), stderr: '', status: 0 };
    },
    persist: (route) => { persisted.push(route); },
    report: (_p, route, r) => { if (r.ok) ok.push(route); return { class: 'ok', unhealthy: false } as never; },
    out: (text) => { try { out = JSON.parse(text.trim().split('\n').at(-1) ?? 'null'); } catch { out = null; } },
    err: (line) => { errs.push(line); if (line.includes('verdict refused')) refused.push(line); },
  });
  return { code, routes, persisted, ok, out, refused, errs };
}

/** The reviewer rows `eln review` gets when review.yaml fails: unreadable (a path that is not there) · a reviewer row with no engine
 *  (the live pack with reviewers.agy-claude = {}) — the same loader / parser the CLI uses; a refused table = null. */
export function failedReviewerRows(root: string): { unreadable: Readonly<Record<string, ReviewerChannelRow>> | null; emptyRow: Readonly<Record<string, ReviewerChannelRow>> | null } {
  const rows = (f: () => { reviewers: Readonly<Record<string, ReviewerChannelRow>> }) => { try { return f().reviewers; } catch { return null; } };
  const doc = JSON.parse(JSON.stringify(llmPackView('review-mix'))) as { reviewers: Record<string, unknown> };
  doc.reviewers['agy-claude'] = {};
  return { unreadable: rows(() => loadReviewMixPolicy(join(root, 'no-such-review.yaml'))), emptyRow: rows(() => parseReviewMixPolicy(doc)) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-ROUTE-ENGINE-ARGS',
  title: 'A routed review runs on its reviewer engine and a verdict from another engine is refused',
  async run(ctx) {
    const args = engineArgsScene();
    ctx.recorder.event('review.route.args', args);
    const model = DEFAULT_ROUTE_POLICY.routes['agy-claude-acp']!.model;
    if (args['agy-claude-acp'] !== `--acp --acp-backend agy --acp-model ${model}`) return { ok: false, reason: 'agy-claude runs on agy ACP', diff: JSON.stringify(args) };
    if (!args['gemini-neon-acp']?.startsWith('--acp --acp-backend agy ')) return { ok: false, reason: 'gemini neon runs on agy ACP', diff: JSON.stringify(args) };
    if (!args['terra-third']?.startsWith('--model ') || !args.grok?.startsWith('--model ')) return { ok: false, reason: 'native reviewers keep --model', diff: JSON.stringify(args) };
    const m = engineMismatchScene();
    ctx.recorder.event('review.route.validity', m);
    if (!m.mismatch?.startsWith('responded-model-mismatch') || !m.unreported?.startsWith('responded-model-unknown') || m.same !== null) {
      return { ok: false, reason: 'engine mismatch → no verdict', diff: JSON.stringify(m) };
    }
    const hostsSeen = agyClaudeHostsScene(ctx.universeRoot);
    ctx.recorder.event('review.route.agy-claude-hosts', hostsSeen);
    if (hostsSeen.eligible.join() !== 'worker-a,worker-b') return { ok: false, reason: 'agy-claude has candidate hosts (signed-in agy)', diff: JSON.stringify(hostsSeen) };
    // the real review loop (대표 07:5x «테라가 정본일 이유가 없습니다»): (a) the placement approved gemini-acp and gemini answered = gemini's
    // verdict (printed · reviewer gemini-acp + fallback mark) with no agy-claude copy and no agy-claude ok · (b) the placement approved
    // grok but another engine answered → no verdict, next route · (c) another engine with no approval · (d) unreported → the same
    const ac = DEFAULT_ROUTE_POLICY.routes['agy-claude-acp']!.model;
    const a = routedReviewScene('gemini-approved');
    ctx.recorder.event('review.route.loop', { answer: 'gemini-approved', ...a });
    const ao = a.out as Record<string, unknown> | null;
    if (a.code !== 0 || a.routes.join() !== ac || a.persisted.length || a.ok.length || ao?.reviewer !== 'gemini-acp' || typeof ao?.fallback !== 'string') {
      return { ok: false, reason: '(a) placement-approved gemini = gemini verdict · no route copy · no route ok', diff: JSON.stringify(a) };
    }
    for (const answer of ['grok-approved-other', 'gemini', 'unreported'] as const) {
      const b = routedReviewScene(answer);
      ctx.recorder.event('review.route.loop', { answer, ...b });
      if (b.code !== 0 || b.routes[0] !== ac || b.routes.length < 2 || b.refused.length !== 1 || b.persisted.includes('agy-claude-acp') || b.ok.includes('agy-claude-acp')) {
        return { ok: false, reason: `${answer}: no verdict · next route`, diff: JSON.stringify(b) };
      }
    }
    const fb = isPlacedFallback(DEFAULT_ROUTE_POLICY.routes['agy-claude-acp']!, { reviewer: 'gemini-acp', fallback: 'agy-claude placement: no eligible host' });
    ctx.recorder.event('review.route.placed-fallback', { agyClaude: fb });
    if (!fb) return { ok: false, reason: 'an agy-claude placement fallback to another reviewer is never saved as agy-claude', diff: JSON.stringify({ fb }) };
    // failure paths: review.yaml unreadable · an empty reviewer row → no reviewer rows → no route (nothing spawned · no verdict ·
    // waiver path 3), never a `--model` run of an ACP-only reviewer
    const failed = failedReviewerRows(ctx.universeRoot);
    for (const [path, rows] of [['review.yaml unreadable', failed.unreadable], ['empty reviewer row', failed.emptyRow]] as const) {
      const f = routedReviewScene('gemini', rows);
      ctx.recorder.event('review.route.failure-path', { path, rows: rows === null ? null : Object.keys(rows), code: f.code, routes: f.routes, persisted: f.persisted, refusal: f.errs.find(l => l.startsWith(REVIEWER_ROWS_UNREADABLE)) ?? null });
      if (rows !== null || f.code !== 3 || f.routes.length || f.persisted.length || f.ok.length || !f.errs.some(l => l.startsWith(REVIEWER_ROWS_UNREADABLE))) {
        return { ok: false, reason: `${path}: no reviewer rows → no route (waiver path) · nothing spawned`, diff: JSON.stringify({ rows: rows && Object.keys(rows), ...f }) };
      }
    }
    return { ok: true };
  },
}];
