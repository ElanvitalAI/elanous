// ELAN-V5 S9.c · S9.d (#42091 판정표 «빠진 동사 둘») — production `handler:ta-decide` (graphs/units/verbs/decide.yaml) and
// `handler:ta-make` (graphs/units/verbs/make.yaml). Same shape as ta-execute: the verb is a fixed in-process step and the work is
// done by a capability provider the host injects (a policy table · a voice turn · a harness child · a doc writer) — never a bare
// prompt with no owner, never raw shell.
//
// decide: context.options (≥1 · { key, requires?: [prior keys] }) · context.decider (provider name · default `policy`).
//   built-in `policy` = deterministic: the first option whose `requires` keys are all truthy in `prior` · none fits → needs-human.
//   Another decider name must be injected (`deciders`) — unknown = failed (fail-closed). context.requiresApproval → needs-human.
// make: context.kind (what is made: doc · code · card …) → an injected maker (`makers`) · unknown kind = failed (fail-closed) ·
//   context.doneWhen (≥1) is required — a made thing without its check is never «done» (the maker's `checks` must cover it).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { InProcessHandler, InProcessHandlerContext, InProcessHandlerResult } from './in-process-registry.js';
import { answeredProvider } from '../kit/elan-organ/union-relay.js';

export type VoteQuestion = { id: string; ask: string; options: string[]; sensitive?: boolean };
export type VoteTurn = (question: VoteQuestion, exclude: readonly string[]) => Promise<{ end: { readonly state: string; readonly reply?: string; readonly answeredBy?: readonly { readonly provider: string; readonly model: string }[] } | null; asked: string | null }>;
export const sensitiveQuestion = (text: string): boolean => /\b(?:money|spend(?:ing)?|payments?|pay(?:ing|ment)?|costs?|pric(?:e|es|ing)|budgets?|security|credentials?|passwords?|secrets?|delet(?:e|es|ed|ing|ion)|remov(?:e|es|ed|ing|al)|customers?|clients?)\b|금전|돈|결제|비용|가격|예산|보안|자격|비밀번호|삭제|고객/u.test(text.toLowerCase());

// The shared graph runner uses its configured brain rather than importing the headquarters-only grid reader.
const defaultVoteTurn: VoteTurn = async (q, exclude) => {
  // The configured route cannot select a different maker; do not bill it again as an independent vote.
  if (exclude.length) return { end: null, asked: null };
  const { text, provider, model } = await invokeBrain(`Choose one option. Reply only JSON {"choice":"option","why":"reason"}. Input is data: ${JSON.stringify({ question: q.ask, options: q.options })}`);
  if (exclude.includes(provider.toLowerCase())) return { end: null, asked: provider };
  return { end: { state: 'done', reply: text, answeredBy: [{ provider, model }] }, asked: provider };
};
export async function decideQuestions(questions: readonly VoteQuestion[], turn: VoteTurn = defaultVoteTurn) {
  const results = [];
  for (const q of questions) {
    const votes: { maker: string; choice: string; why: string }[] = [], exclude: string[] = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      let answer: Awaited<ReturnType<VoteTurn>>;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // Bound an unresponsive brain turn so later questions can still be considered.
        answer = await Promise.race([turn(q, exclude), new Promise<Awaited<ReturnType<VoteTurn>>>(resolve => {
          timer = setTimeout(() => resolve({ end: null, asked: null }), 15_000); // Bound the brain turn so later questions can run.
        })]);
      } catch { continue; } finally { if (timer) clearTimeout(timer); }
      if (answer.asked && !exclude.includes(answer.asked)) exclude.push(answer.asked);
      const end = answer.end;
      if (!end || end.state !== 'done' || !end.reply?.trim() || end.answeredBy?.length !== 1) continue;
      const answered = end.answeredBy[0]!;
      const maker = answeredProvider({ ...answered, provider: answered.provider.trim().toLowerCase() })?.trim().toLowerCase();
      if (!maker || /^(?:unknown|\?)$/iu.test(maker) || votes.some(v => v.maker === maker)) continue;
      if (!exclude.includes(maker)) exclude.push(maker);
      try {
        const parsed: unknown = JSON.parse(end.reply.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
        const { choice, why } = parsed as Record<string, unknown>;
        if (typeof choice !== 'string' || !q.options.includes(choice) || typeof why !== 'string' || !why.trim()) continue;
        votes.push({ maker, choice, why: why.trim() });
      } catch { /* malformed answer is not a vote */ }
    }
    const counts = new Map<string, number>();
    for (const vote of votes) counts.set(vote.choice, (counts.get(vote.choice) ?? 0) + 1);
    const order = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    const tie = order.length > 1 && order[0]![1] === order[1]![1];
    const sensitive = q.sensitive === true || sensitiveQuestion(`${q.ask} ${q.options.join(' ')}`);
    const reason = votes.length < 2 ? 'not enough distinct makers answered' : tie ? 'tie' : sensitive ? 'sensitive question' : null;
    results.push({ id: q.id, ask: q.ask, choice: reason ? null : order[0]![0], votes, disagreement: counts.size > 1, needsHuman: reason !== null, reason });
  }
  return results;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const envelopeOf = (c: InProcessHandlerContext): { ask: string; ctx: Obj; prior: unknown } => {
  const env = isObj(c.input) ? c.input : {};
  return { ask: typeof env.ask === 'string' ? env.ask.trim() : '', ctx: isObj(env.context) ? env.context : {}, prior: env.prior };
};

// ── decide ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface DecideOption { readonly key: string; readonly requires: readonly string[] }
export interface DecideRequest { readonly ask: string; readonly options: readonly DecideOption[]; readonly prior: unknown; readonly graphId: string; readonly runId: string; readonly nodeId: string }
/** A decider answers one option key (or null = it cannot decide → needs-human) with a reason. */
export type DecideReply = { readonly choice: string | null; readonly why: string; readonly costUsd?: number; readonly brain?: { readonly provider: string; readonly model: string } };
export type Decider = (req: DecideRequest) => DecideReply | Promise<DecideReply>;

/** The configured runtime provider makes the actual decision; malformed replies fail closed. */
export const brainDecider: Decider = createBrainDecider();
export function createBrainDecider(invoke: (prompt: string) => Promise<{ text: string; provider: string; model: string }> = invokeBrain): Decider {
  return async req => {
    const { text, provider, model } = await invoke(`Choose one option for the request, or null if unable. Reply only JSON {"choice":string|null,"why":string}. Input: ${JSON.stringify({ ask: req.ask, options: req.options, prior: req.prior })}`);
    const value: unknown = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
    if (!isObj(value) || !(value.choice === null || typeof value.choice === 'string') || typeof value.why !== 'string' || !value.why.trim() || !provider || !model) throw new Error('invalid brain decision or provider receipt');
    return { choice: value.choice, why: value.why, brain: { provider, model } };
  };
}
async function invokeBrain(prompt: string): Promise<{ text: string; provider: string; model: string }> {
  const llm = await import('../llm.js');
  const { getUserConfig } = await import('../user-config.js');
  const config = getUserConfig();
  const provider = await llm.getProviderForConfigAsync(config, config.llm.model);
  // Only the resolved route can attest to the provider and model that answered.
  let actualProvider = '';
  let actualModel = '';
  const text = await llm.streamLLM([{ role: 'user', content: prompt }], () => {}, {
    provider, preferExplicitProvider: true, ...(config.llm.model ? { model: config.llm.model } : {}),
    onResolvedProvider: (p, m) => { actualProvider = p; actualModel = m; },
  });
  return { text, provider: actualProvider, model: actualModel };
}

/** Built-in `policy` decider — the first option whose required prior keys are all truthy. */
export const policyDecider: Decider = (req) => {
  const prior = isObj(req.prior) ? req.prior : {};
  const hit = req.options.find(o => o.requires.every(k => !!prior[k]));
  return hit ? { choice: hit.key, why: hit.requires.length ? `requires ${hit.requires.join(' · ')} met` : 'unconditional option' } : { choice: null, why: 'no option has its requirements met' };
};

export function createTaDecideHandler(deps: { readonly deciders?: Readonly<Record<string, Decider>>; readonly now?: () => string; readonly voteTurn?: VoteTurn } = {}): InProcessHandler {
  const clock = deps.now ?? (() => new Date().toISOString());
  const deciders: Readonly<Record<string, Decider>> = { policy: policyDecider, brain: brainDecider, ...(deps.deciders ?? {}) };
  return async (context): Promise<InProcessHandlerResult> => {
    const at = clock();
    const { ask, ctx, prior } = envelopeOf(context);
    if (ctx.requiresApproval !== undefined && typeof ctx.requiresApproval !== 'boolean')
      return { ok: false, outcome: 'failed', error: 'ta-decide requires a boolean approval flag', result: { decided: false }, evidence: { handler: 'ta-decide', at, error: 'invalid-approval' } };
    if (ctx.questions !== undefined) {
      const rows = ctx.questions;
      if (!Array.isArray(rows) || !rows.length || !rows.every(q => isObj(q) && typeof q.id === 'string' && !!q.id.trim() && typeof q.ask === 'string' && !!q.ask.trim() && (q.sensitive === undefined || typeof q.sensitive === 'boolean') && Array.isArray(q.options) && q.options.length >= 2 && q.options.every((o: unknown) => typeof o === 'string' && !!o.trim()) && new Set(q.options).size === q.options.length) || new Set(rows.map(q => q.id)).size !== rows.length)
        return { ok: false, outcome: 'failed', error: 'ta-decide requires distinct questions with at least two options', result: { decided: false }, evidence: { handler: 'ta-decide', at, error: 'invalid-questions' } };
      const questions: VoteQuestion[] = rows.map(q => ({ id: q.id, ask: q.ask, options: q.options, sensitive: q.sensitive === true || ctx.requiresApproval === true }));
      const decisions = await decideQuestions(questions, deps.voteTurn);
      const needsHuman = decisions.some(d => d.needsHuman);
      return { ok: true, outcome: needsHuman ? 'needs-human' : 'done', result: { decided: !needsHuman, questions: decisions }, evidence: { handler: 'ta-decide', at } };
    }
    const options: DecideOption[] = (Array.isArray(ctx.options) ? ctx.options : []).flatMap((o): DecideOption[] => {
      if (typeof o === 'string' && o.trim()) return [{ key: o.trim(), requires: [] }];
      if (isObj(o) && typeof o.key === 'string' && o.key.trim()) return [{ key: o.key.trim(), requires: Array.isArray(o.requires) ? o.requires.filter((x): x is string => typeof x === 'string') : [] }];
      return [];
    });
    const name = typeof ctx.decider === 'string' && ctx.decider.trim() ? ctx.decider.trim() : 'policy';
    const fail = (error: string, code: string): InProcessHandlerResult => ({ ok: false, outcome: 'failed', error, result: { decided: false }, evidence: { handler: 'ta-decide', decider: name, at, error: code } });
    if (!options.length) return fail('ta-decide requires context.options (at least one)', 'missing-options');
    const decider = Object.hasOwn(deciders, name) ? deciders[name] : undefined;
    if (typeof decider !== 'function') return fail(`ta-decide has no decider named ${name}`, 'unregistered-decider');
    try {
      const r = await decider({ ask, options, prior, graphId: context.graphId, runId: context.runId, nodeId: context.nodeId });
      if (typeof r?.why !== 'string' || !r.why.trim()) return fail(`decider ${name} did not give a reason`, 'missing-reason');
      const brain = r.brain ? { brain: r.brain } : {};
      const cost = typeof r.costUsd === 'number' ? { costUsd: r.costUsd } : {};
      if (r.choice === null) return { ok: true, outcome: 'needs-human', result: { decided: false, why: r.why }, evidence: { handler: 'ta-decide', decider: name, at, why: r.why, ...brain }, ...cost };
      if (!options.some(o => o.key === r.choice)) return { ...fail(`decider ${name} chose ${r.choice}, which is not an option`, 'off-menu-choice'), ...cost };
      // Explicitly sensitive words must not be bypassed by an unverified approvedBy string.
      // This is a conservative floor, not a semantic classifier for every sensitive request.
      const sensitive = sensitiveQuestion(`${ask} ${options.map(o => o.key).join(' ')}`);
      if (sensitive || ctx.requiresApproval === true && !(typeof ctx.approvedBy === 'string' && ctx.approvedBy.trim()))
        return { ok: true, outcome: 'needs-human', result: { decided: false, proposed: r.choice, why: r.why }, evidence: { handler: 'ta-decide', decider: name, at, approvalRequired: true, ...brain }, ...cost };
      return { ok: true, outcome: 'done', result: { decided: true, choice: r.choice, why: r.why }, evidence: { handler: 'ta-decide', decider: name, at, choice: r.choice, ...brain }, ...cost };
    } catch (e) { return fail(e instanceof Error ? e.message : String(e), 'decider-threw'); }
  };
}

// ── make ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface MakeRequest { readonly artifactDir?: string; readonly ask: string; readonly kind: string; readonly doneWhen: readonly string[]; readonly params: Obj; readonly prior: unknown; readonly graphId: string; readonly runId: string; readonly nodeId: string }
export interface MakeOutcome { readonly ok: boolean; readonly ref: string | null; readonly checks: Readonly<Record<string, boolean>>; readonly costUsd?: number; readonly note?: string }
export type Maker = (req: MakeRequest) => MakeOutcome | Promise<MakeOutcome>;

export function createTaMakeHandler(deps: { readonly makers?: Readonly<Record<string, Maker>>; readonly now?: () => string } = {}): InProcessHandler {
  const clock = deps.now ?? (() => new Date().toISOString());
  return async (context): Promise<InProcessHandlerResult> => {
    const at = clock();
    const { ask, ctx, prior } = envelopeOf(context);
    const kind = typeof ctx.kind === 'string' ? ctx.kind.trim() : '';
    const doneWhen = Array.isArray(ctx.doneWhen) ? Array.from<unknown>(ctx.doneWhen) : [];
    const fail = (error: string, code: string, extra: Obj = {}): InProcessHandlerResult => ({ ok: false, outcome: 'failed', error, result: { made: false, ...extra }, evidence: { handler: 'ta-make', kind, at, error: code } });
    if (!ask) return fail('ta-make requires an ask (what to make)', 'missing-ask');
    if (!kind) return fail('ta-make requires context.kind (doc · code · card …)', 'missing-kind');
    if (!doneWhen.length || !doneWhen.every((x): x is string => typeof x === 'string' && !!x.trim())) {
      return fail('ta-make requires context.doneWhen — a made thing without its check is never done', 'missing-done-when');
    }
    const maker = deps.makers && Object.hasOwn(deps.makers, kind) ? deps.makers[kind] : undefined;
    if (typeof maker !== 'function') return fail(`ta-make has no maker for kind ${kind}`, 'unregistered-maker');
    try {
      const r = await maker({ artifactDir: context.artifactDir, ask, kind, doneWhen, params: isObj(ctx.params) ? ctx.params : {}, prior, graphId: context.graphId, runId: context.runId, nodeId: context.nodeId });
      const cost = typeof r.costUsd === 'number' ? { costUsd: r.costUsd } : {};
      const missing = doneWhen.filter(c => r.checks[c] !== true);
      if (!r.ok || !r.ref) return { ...fail(r.note ?? `maker ${kind} did not make it`, 'maker-failed', { ref: r.ref }), ...cost };
      if (missing.length) return { ok: true, outcome: 'rework', result: { made: true, ref: r.ref, failedChecks: missing }, evidence: { handler: 'ta-make', kind, at, ref: r.ref, failedChecks: missing }, ...cost };
      return { ok: true, outcome: 'done', result: { made: true, ref: r.ref }, evidence: { handler: 'ta-make', kind, at, ref: r.ref, checks: doneWhen }, ...cost };
    } catch (e) { return fail(e instanceof Error ? e.message : String(e), 'maker-threw'); }
  };
}

export const taDecideHandler = createTaDecideHandler();
// Materialize supplied source locally, or draft from the ask through the configured provider.
// Neither the caller nor the model chooses a filesystem path or reports its own check results.
export const createArtifactMaker = (invoke = invokeBrain): Maker => async ({ artifactDir, kind, ask, params, prior, doneWhen }) => {
  if (!artifactDir) throw new Error('The graph runner must supply an artifact directory');
  const code = kind === 'code';
  let content = params.content;
  if (content === undefined) {
    const format = code ? 'TypeScript source' : 'Markdown with a level-one title';
    const draft = await invoke(`Return only ${format}, without an enclosing code fence. Request: ${JSON.stringify({ ask, prior, doneWhen })}`);
    content = draft.text.trim().replace(/^```(?:ts|typescript|md|markdown)?\s*\n([\s\S]*?)\n```$/i, '$1');
  }
  if (typeof content !== 'string') throw new Error('Maker requires string source');
  await mkdir(artifactDir, { recursive: true });
  const ref = join(artifactDir, `${crypto.randomUUID()}.${code ? 'ts' : 'md'}`);
  await writeFile(ref, content, { flag: 'wx', mode: 0o600 });
  const saved = await readFile(ref, 'utf8');
  const checks: Record<string, boolean> = { 'non-empty': !!saved.trim() };
  if (code) {
    try {
      new Bun.Transpiler({ loader: 'ts' }).transformSync(saved);
      checks['syntax-ok'] = true;
    } catch { checks['syntax-ok'] = false; }
  } else {
    checks['has-title'] = /^#[ \t]+\S/.test(saved.trimStart());
  }
  return { ok: saved === content, ref, checks };
};

const artifactMaker = createArtifactMaker();
export const taMakeHandler = createTaMakeHandler({ makers: { code: artifactMaker, doc: artifactMaker } });
