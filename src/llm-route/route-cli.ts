// `eln usage route ledger|pick|mark|policy` ⊕ `eln review <PR>` — LLM-ROUTE-BY-GUARDIAN entry points.
// Every refusal/skip prints its reason (stderr), so a blocked review says which value blocked it.
import { REVIEW_FULL_BY_ENV, fullByValue } from '../kit/review-loop/full-request.js';
import { spawnSync } from 'node:child_process';
import type { Command } from 'commander';
import { assessReviewEngineValidity, reviewEngineFamily } from '../agent-substrate/review-engine-validity.js';
import { judgeReviewEnd } from './review-start.js';
import { buildLedger, decideRoute, reportResult, type RouteDef, type RouterPorts } from './router.js';
import { liveRouterPorts, routeLlm } from './route-store.js';

const stateRoot = () => (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();

export function registerRouteCommands(usage: Command): void {
  const route = usage.command('route').description('LLM router (guardian 연료관): one provider ledger · policy table (data) · route health — which account/model each use gets and why');
  route.command('ledger').description('Per route: remaining % · health (last ok/fail · class) · cost class').option('--json')
    .action((o: { json?: boolean }) => {
      const p = liveRouterPorts(stateRoot()); const u = p.readUsage(); const s = p.readState();
      const rows = buildLedger(p.policy, u?.accounts ?? [], s.health, p.now(), u?.ts);
      if (o.json) { console.log(JSON.stringify({ usageTs: u?.ts ?? null, rows })); return; }
      console.log(`usage snapshot ${u ? new Date(u.ts).toISOString() : 'none'}${p.overrideError ? ` · policy warning: ${p.overrideError}` : ''}`);
      for (const r of rows) console.log(`${r.route.padEnd(15)} ${`${r.provider}/${r.model}`.padEnd(26)} ${r.cost.padEnd(12)} left ${r.remainingPct === null ? '?' : `${Math.round(r.remainingPct)}%`}`.padEnd(70) + ` ${r.healthy ? 'healthy' : 'DOWN'} · ${r.health}`);
    });
  route.command('pick <use>').description('Pick the route for a use (review · compaction · capsule · hand-hard|medium|easy · voice · ta)')
    .option('--ref <ref>', 'job ref (PR@head) — scopes failure-count rules').option('--exclude <csv>', 'routes already tried').option('--json')
    .action((use: string, o: { ref?: string; exclude?: string; json?: boolean }) => {
      const d = decideRoute(liveRouterPorts(stateRoot()), use, { ...(o.ref ? { ref: o.ref } : {}), ...(o.exclude ? { exclude: o.exclude.split(',').map(x => x.trim()).filter(Boolean) } : {}) });
      if (o.json) console.log(JSON.stringify(d));
      else {
        for (const s of d.skipped) console.error(`skip ${s.route}: ${s.reason}`);
        if (d.alarm) console.error(d.alarm);
        console.log(d.route ? `${d.route} ${d.def!.provider}/${d.def!.model} (${d.via})` : `none (${d.via})`);
      }
      if (!d.route) process.exitCode = 3;
    });
  route.command('mark <route>').description('Record a call result: --ok, or --error <text> (classified; bounded repair; card when spent)')
    .option('--ok').option('--error <text>').option('--ref <ref>').option('--json')
    .action((id: string, o: { ok?: boolean; error?: string; ref?: string; json?: boolean }) => {
      if (!o.ok && !o.error) { console.error('mark needs --ok or --error <text>'); process.exitCode = 2; return; }
      const r = reportResult(liveRouterPorts(stateRoot()), id, o.ok ? { ok: true } : { ok: false, error: o.error!, ...(o.ref ? { ref: o.ref } : {}) });
      console.log(o.json ? JSON.stringify(r) : o.ok ? `${id} ok` : `${id} ${r.class} · ${r.unhealthy ? 'down' : 'cleared'} · repair ${r.repair ? `${r.repair.steps.join('→')} = ${r.repair.result}` : '-'}${r.cardSent ? ' · card sent' : ''}`);
    });
  route.command('policy').description('The effective routing policy (from kit/resource-facts: <state>/resource-facts/policy.json keys llm · review · caps ⊕ defaults)')
    .action(() => { const p = liveRouterPorts(stateRoot()); if (p.overrideError) console.error(`policy warning: ${p.overrideError}`); console.log(JSON.stringify(p.policy, null, 2)); });
}

/** One reviewer row of graphs/policies/llm/review.yaml `reviewers` (kit/review-mix loadReviewMixPolicy). */
export interface ReviewerChannelRow { readonly engine: string; readonly acpBackend?: string; readonly channels: readonly string[] }

function liveReviewerRows(): Readonly<Record<string, ReviewerChannelRow>> | null {
  try { return (require('../kit/review-mix/index.js') as typeof import('../kit/review-mix/index.js')).loadReviewMixPolicy().reviewers; } catch { return null; }
}

/** REVIEW-ROUTE-ENGINE-ARGS (0.4.18 P0 · #47130 r1: agy-claude-acp ran as `--model` → codex terra answered, recorded as agy-claude-acp):
 *  self review arguments for a route, derived from the reviewer row that names the route's engine (review.yaml
 *  reviewers.<r>.engine · then the reviewer key) — an ACP-only reviewer (no `native` channel) runs over its `acp_backend` with the
 *  route's model. A route no reviewer names: an ACP-only provider (claude · agy — no sanctioned native path) still runs over ACP
 *  on that provider; anything else is `--model`. */
export function selfReviewArgsFor(def: RouteDef, reviewers: Readonly<Record<string, ReviewerChannelRow>> | null = liveReviewerRows()): string[] {
  // REVIEW-NO-HARDCODED-REVIEWERS (B2 · #47141 r1d should ①): the same row readings as the review lanes (kit/review-mix
  //   reviewerOfEngine · isAcpOnlyReviewerRow · acpOnlyReviewerOfBackend) — the route keeps its own model (the router picked it)
  const mix = require('../kit/review-mix/index.js') as typeof import('../kit/review-mix/index.js');
  const acp = (backend: string): string[] => ['--acp', '--acp-backend', backend, '--acp-model', def.model];
  const key = mix.reviewerOfEngine(def.engine, reviewers);
  const row = key ? reviewers![key] : undefined;
  if (row) return mix.isAcpOnlyReviewerRow(row) ? acp(row.acpBackend!) : ['--model', def.model];
  // a route no reviewer row names runs over ACP when its provider is the ACP-only backend of a policy reviewer
  const acpOnly = Object.values(reviewers ?? {}).some((r) => mix.isAcpOnlyReviewerRow(r) && r.acpBackend === def.provider);
  return acpOnly ? acp(def.provider) : ['--model', def.model];
}

/** REVIEW-ROUTE-ENGINE-ARGS (대표 12-17 07:5x «테라가 정본일 이유가 없습니다»): the reviewer the placement actually approved instead
 *  of this route's reviewer (`fallback` reason ⊕ `reviewer` = another review.yaml reviewer · #47130 r1 «agy-claude placement: no
 *  eligible host») · null = no placement fallback. Which reviewer is never assumed — it is the one the placement named. */
export function placedFallbackReviewer(def: Pick<RouteDef, 'engine'>, result: Record<string, unknown> | null,
  reviewers: Readonly<Record<string, ReviewerChannelRow>> | null = liveReviewerRows()): string | null {
  if (!result || typeof result.fallback !== 'string' || typeof result.reviewer !== 'string') return null;
  const row = reviewers?.[result.reviewer];
  if (!row) return null;   // not a reviewer of the policy — no approved fallback (the engine check below refuses it)
  return row.engine === def.engine || result.reviewer === def.engine ? null : result.reviewer;
}
export const isPlacedFallback = (def: Pick<RouteDef, 'engine'>, result: Record<string, unknown> | null,
  reviewers?: Readonly<Record<string, ReviewerChannelRow>> | null): boolean => placedFallbackReviewer(def, result, reviewers) !== null;

/** The models a placement-approved fallback reviewer may answer with: the routes of its review.yaml engine (or named by it). */
export function fallbackReviewerModels(reviewer: string, routes: Readonly<Record<string, RouteDef>>,
  reviewers: Readonly<Record<string, ReviewerChannelRow>> | null = liveReviewerRows()): string[] {
  const engine = reviewers?.[reviewer]?.engine;
  return Object.entries(routes).filter(([id, r]) => (engine && (r.engine === engine || id === engine)) || r.engine === reviewer).map(([, r]) => r.model);
}

/** REVIEW-ROUTE-ENGINE-ARGS: a routed verdict counts only when the engine that answered is the engine the route asked for
 *  (assessReviewEngineValidity · fail-closed: a mismatch or an unreported responder is no verdict) · null = valid. */
export function routedReviewInvalid(def: RouteDef, result: Record<string, unknown> | null,
  /** a placement fallback (placedFallbackReviewer): only these responder models are its authorized answer (the approved reviewer's routes) */
  fallbackModels?: readonly string[]): string | null {
  if (!result) return null;   // no verdict to judge — judgeReviewEnd decides what an empty answer is
  const respondedModel = typeof result.respondedModel === 'string' ? result.respondedModel : undefined;
  const v = assessReviewEngineValidity({ requested: def.model, respondedModel,
    ...(fallbackModels ? {
      requestSource: 'fallback' as const,
      allowedFallbackModels: fallbackModels,
      ...(reviewEngineFamily(respondedModel) !== undefined ? { landingGateState: 'mismatch' as const } : {}),
    } : {}) });
  return v.invalid ? `${v.invalidReason ?? 'invalid'}: requested ${def.model} (${v.requestedEngine ?? '?'}) · responded ${respondedModel ?? 'unreported'} (${v.respondedEngine})` : null;
}

function lastJson(text: string): Record<string, unknown> | null {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean).reverse();
  for (const l of lines) {
    if (!l.startsWith('{') && !l.startsWith('[')) continue;
    try { const v = JSON.parse(l) as unknown; const o = Array.isArray(v) ? v[v.length - 1] : v; if (o && typeof o === 'object') return o as Record<string, unknown>; } catch { /* next */ }
  }
  return null;
}

function prHead(pr: string): string | null {
  const r = spawnSync('gh', ['pr', 'view', pr, '--json', 'headRefOid', '-q', '.headRefOid'], { encoding: 'utf8', timeout: 40_000 });
  const h = (r.stdout ?? '').trim().toLowerCase();
  return /^[0-9a-f]{40}$/u.test(h) ? h : null;
}

/** The review.yaml reviewer a route engine belongs to (its row's engine, else the reviewer key) · null = no reviewer row. */
export function reviewerOfEngine(engine: string, reviewers: Readonly<Record<string, ReviewerChannelRow>> | null = liveReviewerRows()): string | null {
  return (require('../kit/review-mix/index.js') as typeof import('../kit/review-mix/index.js')).reviewerOfEngine(engine, reviewers);
}

/** The reviewer name a route verdict is saved under: its review.yaml reviewer · a `when_blocked` reviewer (CEO rule 11-11: the
 *  fallback-only reviewer) as `<reviewer>(fallback)` · REVIEW-NO-HARDCODED-REVIEWERS: no reviewer name is spelled here. */
export function routeReviewerTag(engine: string, reviewers: Readonly<Record<string, ReviewerChannelRow>> | null = liveReviewerRows(),
  whenBlocked: readonly string[] | null = liveWhenBlocked()): { reviewer: string; fallback: boolean } {
  const r = reviewerOfEngine(engine, reviewers) ?? engine;
  const fallback = !!whenBlocked?.includes(r);
  return { reviewer: fallback ? `${r}(fallback)` : r, fallback };
}
function liveWhenBlocked(): readonly string[] | null {
  try { return (require('../kit/review-mix/index.js') as typeof import('../kit/review-mix/index.js')).loadReviewMixPolicy().whenBlocked; } catch { return null; }
}

/** Persist a verdict only after its head was re-verified (never on re-queue): review-results/route-<route>-<PR>-<head12>.json.
 *  A fallback-only reviewer's review is recorded as `reviewer=<r>(fallback)` with why (CEO rule 11-11). */
function persistVerifiedReview(route: string, engine: string, pr: string, head: string, result: Record<string, unknown>, why: string, fingerprint?: string): void {
  try {
    const { mkdirSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
    const { join } = require('node:path') as typeof import('node:path');
    const dir = join(stateRoot(), 'review-results'); mkdirSync(dir, { recursive: true });
    const file = join(dir, `route-${route}-${pr}-${head.slice(0, 12)}.json`);
    // REVIEW-MIX-CLAUDE-ACP-HALF ②: reviewer = the engine (terra | claude-acp) · the route (account) rides beside it · fingerprint.
    const tag = routeReviewerTag(engine);
    const fp = fingerprint ? { reviewerFingerprint: fingerprint.replace(/^reviewer=\S+/u, `reviewer=${tag.reviewer}`) } : {};
    const tagged = tag.fallback ? { ...result, reviewer: tag.reviewer, reviewerRoute: route, fallbackReason: why.slice(0, 600), ...fp } : { ...result, reviewer: tag.reviewer, reviewerRoute: route, ...fp };
    // REVIEW-SAME-HEAD-FULL-NO-LOWER C1: the router's copy never lowers a stored FAIL of this head either (the head file ⊕ every route file) —
    // a lowering (or scoped) result was already saved beside by `self review` (its own save goes through the same judgement); the route file stays.
    const kept = routeCopyKeepsFail(file, pr, head, tagged);
    if (kept) { console.error(`[review route] kept ${file} — ${kept}`); return; }
    const tmp = `${file}.${process.pid}.tmp`;   // atomic: a reader never sees a half-written verdict
    writeFileSync(tmp, `${JSON.stringify(tagged)}\n`);
    (require('node:fs') as typeof import('node:fs')).renameSync(tmp, file);
    console.error(`[review route] saved ${file}${tag.fallback ? ` · reviewer=${tag.reviewer}` : ''}`);
  } catch (e) { console.error(`[review route] verdict not saved: ${e instanceof Error ? e.message : String(e)}`); }
}

/** REVIEW-SAME-HEAD-FULL-NO-LOWER: why the router must not write `result` at `file` · null = write. A declared scoped review is never a
 *  route verdict (self review saved it beside the head's) · a same-head re-review never lowers a stored FAIL of the head (the head file ⊕
 *  every route file — the same judgement as the self review save). A judgement that cannot run keeps an existing FAIL at `file`. */
export function routeCopyKeepsFail(file: string, pr: string, head: string, result: Record<string, unknown>): string | null {
  if (typeof result.reviewScope === 'string' && result.reviewScope) return `scoped review (${result.reviewScope}) — it stands beside the head verdict, never a route verdict`;
  try {
    const { sameHeadLoweringOf } = require('../agent-substrate/self-review-cli.js') as typeof import('../agent-substrate/self-review-cli.js');
    const l = sameHeadLoweringOf(file, pr, head, result);
    if (!l.lowering) return null;
    const open = l.unclosed.reduce((n, u) => n + u.open.length, 0);
    return `same-head lowering (stored FAIL ${l.unclosed.map(u => u.file).join(' · ')} · open must ${open}) — the result stands beside, the head keeps its FAIL`;
  } catch (e) {
    try {
      const { readFileSync } = require('node:fs') as typeof import('node:fs');
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { verdict?: unknown };
      if (String(saved.verdict ?? '').toLowerCase() === 'fail') {
        return `same-head judgement unavailable (${e instanceof Error ? e.message.slice(0, 120) : String(e).slice(0, 120)}) — the stored FAIL is kept`;
      }
    } catch { /* no stored file — nothing to lower */ }
    return null;
  }
}

/** Only the selected route supplies engine flags. The router owns saving after the head re-check. */
function routedReviewExtras(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (/^--acp(?:=|$)/u.test(arg)) continue;
    if (/^--(?:save|model|acp-backend|acp-model)(?:=|$)/u.test(arg)) {
      if (!arg.includes('=') && !args[i + 1]?.startsWith('-')) i++;
      continue;
    }
    out.push(arg);
  }
  return out;
}

// 출처: CEO 11-27 brief — try at most this many routes for one review before the waiver path (each failure marks health).
const MAX_ROUTES_PER_REVIEW = 4;

/** REVIEW-ROUTE-ENGINE-ARGS: what one routed review touches — live = gh · the router ledger · the review mix · `self review` children. */
export interface RoutedReviewDeps {
  prHead(pr: string): string | null;
  readonly ports: RouterPorts;
  readonly mix: { readonly reviewer: string | null; readonly order: readonly string[]; readonly fallback?: readonly string[]; readonly blocked: Readonly<Record<string, unknown>>;
    readonly line: string; readonly env?: Readonly<Record<string, string>>; readonly fingerprint?: string };
  readonly engines: Readonly<Record<string, ReviewerChannelRow>> | null;
  spawn(args: readonly string[], env: Readonly<Record<string, string | undefined>>): { stdout: string; stderr: string; status: number | null };
  persist(route: string, engine: string, pr: string, head: string, result: Record<string, unknown>, why: string, fingerprint?: string): void;
  report: typeof reportResult;
  out(text: string): void;
  err(line: string): void;
}

/** The refusal line when review.yaml gives no reviewer rows (unreadable · an invalid / empty reviewer row). */
export const REVIEWER_ROWS_UNREADABLE = '[review route] review.yaml reviewer rows unreadable';

/** One `eln review <PR>` over the routes — the exit code (0 = a recorded verdict · 3 = waiver path · 75 = requeue). */
export function runRoutedReview(n: string, extra: readonly string[], dep: RoutedReviewDeps): number {
  const head = dep.prHead(n);
  if (!head) { dep.err(`review: could not read the head of #${n} (gh pr view)`); return 3; }
  const { ports, mix } = dep;
  const ref = `${n}@${head.slice(0, 12)}`;
  dep.err(mix.line);
  if (!mix.reviewer) { dep.err(`[review route] no reviewer — waiver path (#${n} ${head.slice(0, 12)})`); return 3; }
  // REVIEW-ROUTE-ENGINE-ARGS failure paths: review.yaml unreadable or a reviewer row without an engine (the parse refuses the whole
  // table) leaves no reviewer rows — every route would fall to `--model` and an ACP-only reviewer would run on whatever answers
  // (the #47130 shape). No rows = no route (fail-closed · waiver path) — nothing is spawned, no verdict is recorded.
  if (!dep.engines || !Object.keys(dep.engines).length) { dep.err(`${REVIEWER_ROWS_UNREADABLE} — no route · waiver path (#${n} ${head.slice(0, 12)})`); return 3; }
  const blockedRoutes = Object.entries(ports.policy.routes).filter(([, r]) => Object.hasOwn(mix.blocked, r.engine)).map(([id]) => id);
  const tried: string[] = [...blockedRoutes]; let fullTried = extra.includes('--full'); let fullWhy = '';
  for (let attempt = 0; attempt < MAX_ROUTES_PER_REVIEW; attempt++) {
    // REVIEW-ROUTE-HONORS-MIX: the mix names reviewers · the router ranks route ENGINES — each reviewer's review engine
    // (review.yaml reviewers.<r>.engine: gemini-acp → gemini-neon-acp · agy-claude → agy-claude-acp) first, its name after.
    const engines = dep.engines;
    const prefer = mix.order.flatMap((r) => [...(engines?.[r]?.engine && engines[r]!.engine !== r ? [engines[r]!.engine!] : []), r]);
    const d = decideRoute(ports, 'review', { ref, exclude: tried, prefer });
    for (const s of d.skipped) dep.err(`[review route] skip ${s.route}: ${s.reason}`);
    if (d.alarm) dep.err(d.alarm);
    if (!d.route || !d.def) { dep.err(`[review route] no route — ${d.via === 'wait' ? 'waiver path' : 'no candidate'} (#${n} ${head.slice(0, 12)})`); return 3; }
    dep.err(`[review route] #${n} ${head.slice(0, 12)} → ${d.route} (${d.def.provider}/${d.def.model}) via ${d.via}`);
    const args = ['self', 'review', n, ...selfReviewArgsFor(d.def, dep.engines), '--json', ...routedReviewExtras(extra), ...(fullTried && !extra.includes('--full') ? ['--full'] : [])];
    // REVIEW-NO-HARDCODED-REVIEWERS: the mix decision's account env rides every route (the route's own env wins — its account) ·
    // ELANOUS_REVIEW_TERRA_ALLOWED is no longer sent: no reader in src (rg 12-17 — a dead flag)
    // SMART-RECEIPT-GAPS-REVIEW: a --full this router added names itself (an inherited adder · the caller's --full keeps its own).
    const fullBy = fullTried && !extra.includes('--full') ? { [REVIEW_FULL_BY_ENV]: fullByValue('review-route:retry-full', fullWhy) } : {};
    const r = dep.spawn(args, { ...(mix.env ?? {}), ...(d.def.env ?? {}), ...fullBy });
    const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
    const result = lastJson(r.stdout ?? '');
    const end = judgeReviewEnd({ headAtStart: head, headNow: dep.prHead(n), result: result as never, text });
    // a placement that approved another reviewer (mix order · review.yaml — #47130 r1: «agy-claude placement: no eligible host») is
    // THAT reviewer's verdict (self review saved it under that reviewer with its fallback mark) — never this route's copy or its ok
    const approved = placedFallbackReviewer(d.def, result, dep.engines as Readonly<Record<string, ReviewerChannelRow>> | null);
    const placedFallback = approved !== null;
    // REVIEW-ROUTE-ENGINE-ARGS: another engine answered (or none reported) → no verdict for this route · never saved under its name ·
    // a placement fallback passes the same check — authorized only when the approved reviewer is in this PR's mix (order ⊕ its
    // fallback) and one of ITS routes' models answered; any other responder or none reported = no verdict (#47135 r1 · 대표 07:5x)
    const inMix = approved !== null && [...mix.order, ...(mix.fallback ?? [])].includes(approved);
    const allowed = approved !== null ? (inMix ? fallbackReviewerModels(approved, ports.policy.routes, dep.engines as Readonly<Record<string, ReviewerChannelRow>> | null) : []) : undefined;
    const wrongEngine = end.action === 'record' ? routedReviewInvalid(d.def, result, allowed) : null;
    if (wrongEngine) { dep.err(`[review route] ${d.route} verdict refused — ${wrongEngine}`); tried.push(d.route); continue; }
    if (end.action === 'record' && result && !placedFallback) dep.persist(d.route, d.def.engine, n, head, result, d.skipped.map(x => `${x.route}: ${x.reason}`).join(' · '), mix.fingerprint);
    if (end.action === 'record') { if (!placedFallback) dep.report(ports, d.route, { ok: true }); dep.out(r.stdout ?? ''); dep.err(`[review route] ${end.why}`); return r.status ?? 0; }
    if (end.action === 'requeue') { dep.err(`[review route] ${end.why}`); return 75; }
    // The full review was refused too: that is the PR's state, not a fault of this route — no third run, no other route.
    if (end.action === 'stop' || end.action === 'retry-full' && fullTried) { dep.out(r.stdout ?? ''); dep.err(`[review route] ${end.action === 'stop' ? end.why : `the full review was refused too: ${end.why.split(' — ')[0]}`}`); return r.status || 3; }
    if (end.action === 'retry-full') { fullTried = true; fullWhy = end.why; dep.err(`[review route] ${end.why}`); attempt--; continue; }
    if (placedFallback) { tried.push(d.route); continue; }
    const f = dep.report(ports, d.route, { ok: false, error: text.slice(-2000), ref });
    dep.err(`[review route] ${d.route} failed (${f.class}): ${end.why}${f.repair ? ` · repair ${f.repair.steps.join('→')} = ${f.repair.result}` : ''}${f.cardSent ? ' · card sent' : ''}`);
    tried.push(d.route);
  }
  dep.err(`[review route] ${MAX_ROUTES_PER_REVIEW} routes tried for #${n} — waiver path`); return 3;
}

export function registerReviewCommand(program: Command): void {
  program.command('review <pr> [extra...]')
    .description('Review a PR on the reviewer graphs/policies/review-mix.yaml picks (terra | claude-acp by PR number · the other half when one is blocked · grok when both are and <70% · never GLM), then the guardian\'s route for that engine. Prints every skip/refusal reason. Extra args go to `self review`.')
    .allowUnknownOption(true)
    .action((pr: string, extra: string[] = []) => {
      const n = pr.replace(/^#/u, '');
      if (!/^\d+$/u.test(n)) { console.error(`review: not a PR number: ${pr}`); process.exitCode = 2; return; }
      // REVIEW-MIX-CLAUDE-ACP-HALF: the ONE reviewer decision first — its order is the engine preference, its blocked reviewers'
      // routes are never tried. No reviewer at all → the waiver path (never GLM).
      const { liveReviewDecision } = require('../kit/review-mix/live.js') as typeof import('../kit/review-mix/live.js');
      const engines = (() => { try { return (require('../kit/review-mix/index.js') as typeof import('../kit/review-mix/index.js')).loadReviewMixPolicy().reviewers; } catch { return null; } })();
      // the mix decision reads the same review.yaml — unreadable = the same refusal line, not a crash
      let mix: ReturnType<typeof liveReviewDecision>;
      try { mix = liveReviewDecision(Number(n), { stateRoot: stateRoot() }); } catch (e) {
        console.error(`${REVIEWER_ROWS_UNREADABLE} — no route · waiver path (#${n} · ${(e instanceof Error ? e.message : String(e)).slice(0, 160)})`);
        process.exitCode = 3; return;
      }
      process.exitCode = runRoutedReview(n, extra, {
        prHead, ports: liveRouterPorts(stateRoot()), mix, engines,
        spawn: (args, env) => {
          const r = spawnSync(process.execPath, [process.argv[1]!, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 32 * 1024 * 1024 });
          return { stdout: r.stdout ?? '', stderr: r.stderr ?? '', status: r.status };
        },
        persist: persistVerifiedReview, report: reportResult,
        out: text => { process.stdout.write(text); }, err: line => console.error(line),
      });
    });
}

/** `eln route llm <use>` — the router as one entry under the shared `route` root (`route host <purpose>` = machines). */
export function registerRouteLlmCommand(program: Command): void {
  const root = program.commands.find(c => c.name() === 'route')
    ?? program.command('route').description('Ledger routing — every LLM and machine choice from the ledger (route llm · route host)');
  root.command('llm <use>').description('LLM route for a use: review · work · compaction · capsule · voice · ta (policy table ⊕ account facts ⊕ route health)')
    .option('--difficulty <tier>', 'work only: hard | medium | easy', 'medium').option('--ref <ref>', 'job ref (PR@head)').option('--exclude <csv>', 'routes already tried').option('--json')
    .action((use: string, o: { difficulty: string; ref?: string; exclude?: string; json?: boolean }) => {
      const difficulty = (['hard', 'medium', 'easy'].includes(o.difficulty) ? o.difficulty : 'medium') as 'hard' | 'medium' | 'easy';
      const d = routeLlm(use, { stateRoot: stateRoot(), difficulty, ...(o.ref ? { ref: o.ref } : {}), ...(o.exclude ? { exclude: o.exclude.split(',').map(x => x.trim()).filter(Boolean) } : {}) });
      if (o.json) console.log(JSON.stringify(d));
      else {
        for (const s of d.skipped) console.error(`skip ${s.route}: ${s.reason}`);
        if (d.alarm) console.error(d.alarm);
        console.log(d.route ? `${d.route} ${d.def!.provider}/${d.def!.model} (${d.via})` : `none (${d.via})`);
      }
      if (!d.route) process.exitCode = 3;
    });
}
