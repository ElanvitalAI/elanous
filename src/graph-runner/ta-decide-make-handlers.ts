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

export function createTaDecideHandler(deps: { readonly deciders?: Readonly<Record<string, Decider>>; readonly now?: () => string } = {}): InProcessHandler {
  const clock = deps.now ?? (() => new Date().toISOString());
  const deciders: Readonly<Record<string, Decider>> = { policy: policyDecider, brain: brainDecider, ...(deps.deciders ?? {}) };
  return async (context): Promise<InProcessHandlerResult> => {
    const at = clock();
    const { ask, ctx, prior } = envelopeOf(context);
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
      const brain = r.brain ? { brain: r.brain } : {};
      const cost = typeof r.costUsd === 'number' ? { costUsd: r.costUsd } : {};
      if (r.choice === null) return { ok: true, outcome: 'needs-human', result: { decided: false, why: r.why }, evidence: { handler: 'ta-decide', decider: name, at, why: r.why, ...brain }, ...cost };
      if (!options.some(o => o.key === r.choice)) return { ...fail(`decider ${name} chose ${r.choice}, which is not an option`, 'off-menu-choice'), ...cost };
      if (ctx.requiresApproval === true && !(typeof ctx.approvedBy === 'string' && ctx.approvedBy.trim()))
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
