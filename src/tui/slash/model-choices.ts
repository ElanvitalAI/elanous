// TUI-MODEL-SWITCH-EASY (대표 12-14 16:4x «provider 와 model 에서 쉽게 모델 전환이 안 된다» · 16:5x «slash command 로 쉽게»).
// One list of what a person can switch to with one line — `/model terra` · `/model agy` · `/model agy claude` · `/model claude` ·
// `/model grok` · `/model openrouter hydrogen` · `/model gemini` — built from the LLM catalog (graphs/policies/llm/catalog.yaml,
// the same door `eln seat model` resolves through) plus the providers the session selection accepts. Each name carries what
// it runs, what pays for it and whether this host can run it now (signed in · credential · the guardian's brain-door hold).
//
// 세 얼굴: 관측 = bare `/model` prints the list with ✓ / sign-in needed / HELD per name; the apply line names the model and
//          the route that answers · 인지 = names come from catalog routes (no hand-kept model table); a name that exists on
//          several providers carries the provider as its first word · 수복과 인계 = an unknown name lists the closest names
//          and points at `/model`; a held or signed-out choice still applies (the brain door never stops a turn) but the
//          apply line says so and names a ready alternative.
// Nothing here reads or prints a credential value: availability is flags from provider detection only.
import { isAcpLlmBackendId } from '../../llm/acp-llm/backends.js';
import type { CatalogRoute, LlmCatalog } from '../../kit/resource-facts/llm-catalog.js';
import type { SeatModelResolution } from '../../seat/seat-model-desired.js';

export interface ModelChoice {
  /** What to type after `/model` (lower case · one or two words). */
  readonly name: string;
  /** Other accepted spellings (`agy opus` for `agy claude`). */
  readonly aliases: readonly string[];
  /** Runtime provider for availability and holds (`acp:agy` · `openai-codex` · `openrouter` …). */
  readonly runtime: string;
  /** The session selection `/provider use` sets. */
  readonly selection: { readonly provider: string; readonly model: string };
  /** The model as shown (an ACP ref keeps its backend prefix; an API route shows `provider:model`). */
  readonly display: string;
  /** Who answers and who pays, in words (`agy subscription` · `codex subscription` · `openrouter API key`). */
  readonly via: string;
  /** The world-ledger model id (a catalog choice) — what a seat records; absent for a raw provider/model pair. */
  readonly ledgerId?: string;
}

export interface ModelAvailability {
  /** Providers with a usable credential (env · auth store · OAuth) or configured as current/rotation. */
  readonly credentialed: ReadonlySet<string>;
  /** Signed-in state of the subscription CLIs (true · false · null = installed, sign-in unknown · undefined = not found). */
  readonly agentCli: Readonly<Partial<Record<'agy' | 'claude', boolean | null>>>;
  /** The guardian's brain-door hold on a runtime provider on this host now (null = free). */
  readonly held: (runtime: string) => string | null;
}

export type ModelChoiceState =
  | { readonly kind: 'ready' }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'sign-in'; readonly hint: string }
  | { readonly kind: 'held'; readonly reason: string };

const VIA_SUBSCRIPTION: Readonly<Record<string, string>> = { 'openai-codex': 'codex', grok: 'grok', glm: 'glm plan' };
const CHANNEL_RANK: Readonly<Record<string, number>> = { cli: 0, acp: 1, api: 2 };
/** Providers the session selection accepts that are internal plumbing, not a person's choice. */
const INTERNAL_PROVIDERS = new Set(['auto', 'hq-proxy']);

function viaOf(runtime: string, billing: string | undefined): string {
  if (runtime.startsWith('acp:')) return `${runtime.slice(4)} subscription`;
  if (billing === 'subscription' || VIA_SUBSCRIPTION[runtime]) return `${VIA_SUBSCRIPTION[runtime] ?? runtime} subscription`;
  if (runtime === 'local' || runtime === 'ollama') return 'local model';
  return `${runtime} API key`;
}

/** The family a subscription CLI is «for» (agy → gemini · claude → claude): the most common family among its ACP routes. */
function homeFamily(catalog: LlmCatalog, backend: string): string | undefined {
  const counts = new Map<string, number>();
  for (const model of catalog.models) {
    if (model.status !== 'active') continue;
    if (model.routes.some((route) => route.provider === backend && route.channel === 'acp' && !route.account)) {
      counts.set(model.family, (counts.get(model.family) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/** The short word for a model on a provider: its first alias, else the subscription CLI route name of the same model, else its id. */
function shortWord(model: LlmCatalog['models'][number]): string {
  return model.aliases[0] ?? model.routes.find((route) => route.channel === 'cli' && !route.account)?.name ?? model.id;
}

export interface BuildModelChoicesInput {
  readonly catalog: LlmCatalog;
  /** Provider → its default model (PROVIDER_DEFAULT_MODEL). */
  readonly providerDefaults: Readonly<Record<string, string>>;
  /** The one door from a catalog route name to the session selection (resolveSeatModelId). */
  readonly resolve: (name: string) => SeatModelResolution;
}

/** Every name a person can switch to, in list order: subscription CLIs (codex · grok) → subscription ACP CLIs (agy · claude) → API routes and provider defaults. */
export function buildModelChoices(input: BuildModelChoicesInput): ModelChoice[] {
  const choices: (ModelChoice & { readonly rank: number; readonly group: string; readonly lead: number })[] = [];
  const taken = new Set<string>();
  /** rank = channel band · group = ACP backend (agy rows together) · lead 0 = the backend's default name first. */
  const add = (choice: ModelChoice, rank: number, group = '', lead = 1): void => {
    const names = [choice.name, ...choice.aliases].filter((name) => !taken.has(name));
    if (names.length === 0 || choices.some((c) => c.selection.provider === choice.selection.provider && c.selection.model === choice.selection.model)) return;
    for (const name of names) taken.add(name);
    choices.push({ ...choice, name: names[0]!, aliases: names.slice(1), rank, group, lead });
  };
  const homes = new Map<string, string | undefined>();
  const backendDefaultTaken = new Set<string>();
  const routes: { route: CatalogRoute; model: LlmCatalog['models'][number] }[] = [];
  for (const model of input.catalog.models) {
    if (model.status !== 'active') continue;
    for (const route of model.routes) if (!route.account && route.channel in CHANNEL_RANK) routes.push({ route, model });
  }
  routes.sort((a, b) => (CHANNEL_RANK[a.route.channel]! - CHANNEL_RANK[b.route.channel]!)
    || (a.route.channel === 'acp' ? a.route.provider.localeCompare(b.route.provider) : 0));
  for (const { route, model } of routes) {
    const resolved = input.resolve(route.name);
    if (!resolved.ok) continue; // a route the session cannot run (provider not in the tier map · retired)
    const { choice } = resolved;
    const acp = route.channel === 'acp' && isAcpLlmBackendId(route.provider);
    const runtime = acp ? `acp:${route.provider}` : choice.selection.provider;
    let name: string;
    const aliases: string[] = [];
    if (route.channel === 'cli') name = route.name.toLowerCase();
    else if (acp) {
      if (!homes.has(route.provider)) homes.set(route.provider, homeFamily(input.catalog, route.provider));
      const home = homes.get(route.provider);
      if (model.family === home) {
        name = `${route.provider} ${shortWord(model)}`.toLowerCase();
        if (!backendDefaultTaken.has(route.provider)) { backendDefaultTaken.add(route.provider); aliases.push(name); name = route.provider; }
      } else {
        name = `${route.provider} ${model.family}`.toLowerCase();
        aliases.push(`${route.provider} ${shortWord(model)}`.toLowerCase());
      }
    } else if (input.providerDefaults[choice.selection.provider] === choice.selection.model) {
      // The provider's own default model takes the bare provider name (`/model glm`).
      name = choice.selection.provider;
      aliases.push(`${choice.selection.provider} ${shortWord(model)}`.toLowerCase());
    } else name = `${choice.selection.provider} ${shortWord(model)}`.toLowerCase();
    add({
      name, aliases, runtime, selection: choice.selection,
      display: acp || route.channel === 'cli' ? choice.selection.model : `${choice.selection.provider}:${choice.selection.model}`,
      via: viaOf(runtime, route.billing), ledgerId: choice.id,
    }, CHANNEL_RANK[route.channel]!, acp ? route.provider : '', acp && name === route.provider ? 0 : 1);
  }
  // Provider defaults (`/model gemini` · `/model openrouter`) for providers without a single-word catalog name.
  for (const [provider, model] of Object.entries(input.providerDefaults)) {
    if (INTERNAL_PROVIDERS.has(provider) || !model) continue;
    if (choices.some((choice) => choice.rank === 0 && choice.selection.provider === provider)) continue; // codex · grok have their route names
    const resolved = input.resolve(`${provider}:${model}`);
    add({
      name: provider, aliases: [], runtime: provider, selection: { provider, model },
      display: `${provider}:${model}`, via: viaOf(provider, undefined),
      ...(resolved.ok ? { ledgerId: resolved.choice.id } : {}),
    }, 3);
  }
  return choices.map((choice, index) => ({ choice, index }))
    .sort((a, b) => a.choice.rank - b.choice.rank || a.choice.group.localeCompare(b.choice.group) || a.choice.lead - b.choice.lead || a.index - b.index)
    .map(({ choice: { rank: _rank, group: _group, lead: _lead, ...choice } }) => choice);
}

/** Can this host run the choice now? Unknown availability (not detected yet) is `unknown`, never a guess. */
export function modelChoiceState(choice: ModelChoice, availability: ModelAvailability | undefined, loginHint?: (backend: 'agy' | 'claude') => string): ModelChoiceState {
  if (!availability) return { kind: 'unknown' };
  const held = availability.held(choice.runtime);
  if (held) return { kind: 'held', reason: held };
  if (choice.runtime.startsWith('acp:')) {
    const backend = choice.runtime.slice(4) as 'agy' | 'claude';
    const signedIn = availability.agentCli[backend];
    if (signedIn === true || signedIn === null) return { kind: 'ready' };
    return { kind: 'sign-in', hint: loginHint?.(backend) ?? `sign in to ${backend}` };
  }
  if (availability.credentialed.has(choice.runtime)) return { kind: 'ready' };
  return { kind: 'sign-in', hint: choice.runtime === 'openai-codex' ? 'run `elanous onboarding sign-in`' : '`elanous setup keys` or sign in' };
}

const norm = (text: string): string => text.trim().replace(/\s+/gu, ' ').toLowerCase();
const namesOf = (choice: ModelChoice): readonly string[] => [choice.name, ...choice.aliases];

export type ModelArgResolution =
  | { readonly ok: true; readonly choice: ModelChoice }
  | { readonly ok: false; readonly message: string };

export interface ResolveModelArgsDeps {
  readonly resolve: (name: string) => SeatModelResolution;
  readonly providerDefaults: Readonly<Record<string, string>>;
}

function fromResolution(resolution: Extract<SeatModelResolution, { ok: true }>, choices: readonly ModelChoice[]): ModelChoice {
  const { choice } = resolution;
  const same = choices.find((c) => c.selection.provider === choice.selection.provider && c.selection.model === choice.selection.model);
  if (same) return same;
  const acp = choice.family.startsWith('acp:');
  const runtime = acp ? choice.family : choice.selection.provider;
  return { name: choice.id, aliases: [], runtime, selection: choice.selection,
    display: acp ? choice.selection.model : `${choice.selection.provider}:${choice.selection.model}`,
    via: viaOf(runtime, choice.billing), ledgerId: choice.id };
}

/** Choices whose names contain the text, best first (exact → prefix → word prefix → contains). */
export function nearModelChoices(text: string, choices: readonly ModelChoice[], limit = 6): ModelChoice[] {
  const q = norm(text);
  if (!q) return choices.slice(0, limit);
  const score = (choice: ModelChoice): number => {
    let best = Infinity;
    for (const name of namesOf(choice)) {
      const s = name === q ? 0 : name.startsWith(q) ? 1 : name.split(' ').some((w) => w.startsWith(q)) ? 2
        : name.includes(q) || choice.display.toLowerCase().includes(q) ? 3 : Infinity;
      best = Math.min(best, s);
    }
    return best;
  };
  return choices.map((choice, index) => ({ choice, index, s: score(choice) }))
    .filter((row) => Number.isFinite(row.s))
    .sort((a, b) => a.s - b.s || a.index - b.index)
    .slice(0, limit).map((row) => row.choice);
}

/** `/model <args>` → a choice. Accepts a choice name (`agy claude`), `<provider> <model>` (`openrouter deepseek/deepseek-v4`),
 *  any id the catalog door resolves (`agy:claude-opus-5-5` · `opus` · `sol`), a provider name (`gemini`) or a unique prefix (`ter`). */
export function resolveModelArgs(raw: string, choices: readonly ModelChoice[], deps: ResolveModelArgsDeps): ModelArgResolution {
  const text = raw.trim().replace(/\s+/gu, ' ');
  const q = text.toLowerCase();
  if (!q) return { ok: false, message: 'Model name is empty · /model lists the choices' };
  const exact = choices.find((choice) => namesOf(choice).includes(q));
  if (exact) return { ok: true, choice: exact };
  const words = text.split(' ');
  if (words.length === 1) {
    const resolved = deps.resolve(text);
    if (resolved.ok) return { ok: true, choice: fromResolution(resolved, choices) };
  } else if (words.length === 2) {
    const [provider, model] = [words[0]!.toLowerCase(), words[1]!];
    if (isAcpLlmBackendId(provider) || Object.hasOwn(deps.providerDefaults, provider)) {
      const resolved = deps.resolve(`${provider}:${model}`);
      if (resolved.ok) return { ok: true, choice: fromResolution(resolved, choices) };
      if (!isAcpLlmBackendId(provider) && !INTERNAL_PROVIDERS.has(provider)) {
        // A model id the catalog does not name: the provider gets it as is (its own model list is the authority).
        return { ok: true, choice: { name: `${provider} ${model}`, aliases: [], runtime: provider, selection: { provider, model },
          display: `${provider}:${model}`, via: viaOf(provider, undefined) } };
      }
    }
  }
  const near = nearModelChoices(text, choices);
  // A unique prefix (`ter` → terra) picks it; a mere substring match (`ter` in «openrouter») never does.
  const prefixed = choices.filter((choice) => namesOf(choice).some((name) => name.startsWith(q)));
  if (prefixed.length === 1) return { ok: true, choice: prefixed[0]! };
  const hint = near.length > 0 ? ` · did you mean: ${near.map((c) => c.name).join(' · ')}` : '';
  return { ok: false, message: `Unknown model "${text}"${hint} · /model lists every choice` };
}

const STATE_MARK: Readonly<Record<ModelChoiceState['kind'], string>> = { ready: '✓', unknown: '·', 'sign-in': '✗', held: '⚠' };

function stateText(state: ModelChoiceState): string {
  if (state.kind === 'sign-in') return ` · sign-in needed: ${state.hint}`;
  if (state.kind === 'held') return ` · HELD: ${shortHold(state.reason)}`;
  return '';
}

/** A brain-door hold, shortened to its class and until-time (the full reason is in `eln brain status`). */
export function shortHold(reason: string): string {
  const until = /until (\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/u.exec(reason);
  const kind = /^(\w+)/u.exec(reason)?.[1] ?? 'held';
  return until ? `${kind} until ${until[1]!.slice(5)} ${until[2]}` : reason.slice(0, 60);
}

/** Is this choice what the session runs now? */
export function isCurrentChoice(choice: ModelChoice, current: { provider: string; model?: string } | undefined): boolean {
  if (!current?.model) return false;
  return choice.selection.model === current.model && (choice.selection.provider === current.provider || choice.selection.provider === 'auto');
}

/** Bare `/model`: the current model and every name on one screen — ready names first, the rest folded into one line. */
export function modelListLines(input: {
  readonly choices: readonly ModelChoice[];
  readonly current?: { provider: string; model?: string };
  readonly availability?: ModelAvailability;
  readonly loginHint?: (backend: 'agy' | 'claude') => string;
  readonly seat?: string;
}): string[] {
  const width = Math.min(22, Math.max(...input.choices.map((c) => c.name.length), 4));
  const rows = input.choices.map((choice) => ({ choice, state: modelChoiceState(choice, input.availability, input.loginHint) }));
  const shown = rows.filter((row) => row.state.kind !== 'sign-in');
  const folded = rows.filter((row) => row.state.kind === 'sign-in');
  const currentChoice = input.choices.find((choice) => isCurrentChoice(choice, input.current));
  const now = currentChoice ? `${currentChoice.name} → ${currentChoice.display} (${currentChoice.via})`
    : input.current ? `${input.current.provider}/${input.current.model ?? 'default'}` : 'unknown';
  const lines = [`Model now: ${now}`];
  for (const { choice, state } of shown) {
    lines.push(`  ${STATE_MARK[state.kind]} ${choice.name.padEnd(width)} ${choice.display} · ${choice.via}${stateText(state)}${choice === currentChoice ? ' ← now' : ''}`);
  }
  if (folded.length > 0) lines.push(`  ✗ sign-in needed: ${folded.map((row) => row.choice.name).join(' · ')}`);
  lines.push('Switch: /model <name> (Tab completes) · /model <provider> <model> · speed: /model fast|normal|deep');
  if (input.seat) lines.push(`Seat ${input.seat}: /model also records the seat model (world ledger) · \`eln seat model ${input.seat} <id>\` from outside`);
  return lines;
}

/** The one-line receipt after a switch (status line). */
export function modelAppliedLine(choice: ModelChoice, state: ModelChoiceState, alternative?: ModelChoice): string {
  const base = `Model → ${choice.display} (${choice.via}) · applies next request`;
  if (state.kind === 'held') return `${base} · ⚠ HELD ${shortHold(state.reason)}${alternative ? ` — ready: /model ${alternative.name}` : ''}`;
  if (state.kind === 'sign-in') return `${base} · ⚠ sign-in needed: ${state.hint}${alternative ? ` — ready: /model ${alternative.name}` : ''}`;
  return base;
}

/** Picker rows for `/model <partial>`: value = the full command, description = model · via · state. */
export function modelArgCandidates(partial: string, choices: readonly ModelChoice[], availability: ModelAvailability | undefined,
  loginHint?: (backend: 'agy' | 'claude') => string, limit = 12): { value: string; description: string }[] {
  const near = partial.trim() ? nearModelChoices(partial, choices, limit) : choices.slice(0, limit);
  const rank = (choice: ModelChoice): number => {
    const kind = modelChoiceState(choice, availability, loginHint).kind;
    return kind === 'ready' || kind === 'unknown' ? 0 : kind === 'held' ? 1 : 2;
  };
  // Ready names first when the text does not single one out; the order inside a readiness band is the match order.
  const ordered = partial.trim() ? near : near.map((choice, index) => ({ choice, index })).sort((a, b) => rank(a.choice) - rank(b.choice) || a.index - b.index).map((row) => row.choice);
  return ordered.map((choice) => {
    const state = modelChoiceState(choice, availability, loginHint);
    return { value: `/model ${choice.name}`, description: `${choice.display} · ${choice.via}${stateText(state)}` };
  });
}
