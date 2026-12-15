import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getSessionTierOverride, setSessionTierOverride } from '../../model-tier/session-override.js';
import type { ModelTier } from '../../model-tier/types.js';
import {
  buildModelChoices, isCurrentChoice, modelAppliedLine, modelArgCandidates, modelChoiceState, modelListLines, resolveModelArgs, shortHold,
  type ModelAvailability, type ModelChoice, type ModelChoiceState,
} from './model-choices.js';

export type NextTuiModelChoice = 'fast' | 'normal' | 'deep';

const CHOICES: Readonly<Record<string, { choice: NextTuiModelChoice; tier: ModelTier; label: string }>> = {
  fast: { choice: 'fast', tier: 'budget', label: 'fast' },
  빠름: { choice: 'fast', tier: 'budget', label: 'fast' },
  normal: { choice: 'normal', tier: 'balanced', label: 'normal' },
  보통: { choice: 'normal', tier: 'balanced', label: 'normal' },
  deep: { choice: 'deep', tier: 'best', label: 'deep' },
  깊음: { choice: 'deep', tier: 'best', label: 'deep' },
};

export type NextTuiModelCommand =
  | { readonly kind: 'tier'; readonly choice: NextTuiModelChoice; readonly tier: ModelTier; readonly label: string }
  | { readonly kind: 'provider'; readonly providerCommand: string; readonly model?: ModelChoice }
  | { readonly kind: 'list' }
  | { readonly kind: 'invalid'; readonly message: string };

const MODEL_USAGE = 'Usage: /model <fast|normal|deep> (Korean aliases 빠름|보통|깊음 also work) · /model <name> (e.g. terra · agy · agy claude · grok · openrouter hydrogen) · /model alone lists every choice · /provider is an alias';

// TUI-MODEL-SWITCH-EASY — the switchable names (catalog routes ⊕ provider defaults), built once per TUI process.
let choicesMemo: ModelChoice[] | undefined;
const choiceDeps = () => {
  const { resolveSeatModelId } = require('../../seat/seat-model-desired.js') as typeof import('../../seat/seat-model-desired.js');
  const { PROVIDER_DEFAULT_MODEL } = require('../../user-config.js') as typeof import('../../user-config.js');
  return { resolve: (name: string) => resolveSeatModelId(name), providerDefaults: PROVIDER_DEFAULT_MODEL as Readonly<Record<string, string>> };
};
function nextTuiModelChoices(): ModelChoice[] {
  if (choicesMemo) return choicesMemo;
  try {
    const { loadLlmCatalog } = require('../../kit/resource-facts/llm-catalog.js') as typeof import('../../kit/resource-facts/llm-catalog.js');
    choicesMemo = buildModelChoices({ catalog: loadLlmCatalog(), ...choiceDeps() });
  } catch { choicesMemo = []; /* an unreadable catalog leaves only raw provider/model pairs */ }
  return choicesMemo;
}

/** Parse /model and its /provider alias; retain the older /provider subcommands. */
export function parseNextTuiModelCommand(input: string): NextTuiModelCommand {
  const normalized = input.trim().replace(/\s+/g, ' ');
  const separator = normalized.indexOf(' ');
  const command = separator < 0 ? normalized : normalized.slice(0, separator);
  const args = separator < 0 ? '' : normalized.slice(separator + 1).trim();
  const normalizedChoice = args.toLowerCase();
  const selected = args
    ? (Object.hasOwn(CHOICES, normalizedChoice) ? CHOICES[normalizedChoice] : undefined)
      ?? (Object.hasOwn(CHOICES, args) ? CHOICES[args] : undefined)
    : undefined;

  if (selected) {
    return { kind: 'tier', choice: selected.choice, tier: selected.tier, label: selected.label };
  }
  if (command === '/provider' && (!args || args === 'list' || /^(models|refresh|use)(\s|$)/.test(args))) {
    return { kind: 'provider', providerCommand: args };
  }
  // TUI-MODEL-SWITCH-EASY: bare /model shows the current model and every switchable name (it printed only a hidden usage line).
  if (command === '/model' && !args) return { kind: 'list' };
  // SEAT-MODEL-DESIRED ⊕ TUI-MODEL-SWITCH-EASY: `/model <name>` — a short name (`agy claude`), `<provider> <model>`, or any id the
  // LLM catalog resolves (the same door `eln seat model` uses) becomes the session selection `/provider use` sets; in a seat it is
  // also written to the world ledger (applyNextTuiModelSelection).
  if (command === '/model' && args) {
    try {
      const resolved = resolveModelArgs(args, nextTuiModelChoices(), choiceDeps());
      if (resolved.ok) return { kind: 'provider', providerCommand: `use ${resolved.choice.selection.provider} ${resolved.choice.selection.model}`, model: resolved.choice };
      return { kind: 'invalid', message: `${resolved.message}\n${MODEL_USAGE}` };
    } catch { /* an unreadable catalog falls through to the usage line */ }
  }
  return { kind: 'invalid', message: MODEL_USAGE };
}

// ── availability (sign-in · credential · brain-door hold) — flags only, never a credential value ──
let availabilityCache: { readonly at: number; readonly value: ModelAvailability } | undefined;
let availabilityLoading: Promise<ModelAvailability> | undefined;
const RECEIPT_DETECT_WAIT_MS = 1_500; // not-policy: a switch receipt waits at most this long for a cold sign-in detection
const AVAILABILITY_TTL_MS = 120_000; // not-policy: sign-ins change rarely; a stale flag only colors a list row (a turn shows the real error)

const heldHere = (runtime: string): string | null => {
  try { return (require('../../kit/brain-door/llm-hook.js') as typeof import('../../kit/brain-door/llm-hook.js')).brainHeldHere(runtime); } catch { return null; }
};
const modelLoginHint = (backend: 'agy' | 'claude'): string => {
  try { return (require('../../llm/acp-llm/backends.js') as typeof import('../../llm/acp-llm/backends.js')).ACP_LLM_BACKENDS[backend].loginHint; } catch { return `sign in to ${backend}`; }
};

/** The last detected availability, if fresh (null-free: undefined = not detected yet). */
function cachedModelAvailability(now = Date.now()): ModelAvailability | undefined {
  return availabilityCache && now - availabilityCache.at < AVAILABILITY_TTL_MS ? availabilityCache.value : undefined;
}

/** Detect which providers and subscription CLIs this host can run (one detection in flight; cached for a short while). */
function loadModelAvailability(): Promise<ModelAvailability> {
  const cached = cachedModelAvailability();
  if (cached) return Promise.resolve(cached);
  availabilityLoading ??= (async () => {
    const [{ detectProviders }, { getUserConfig }] = await Promise.all([import('../../llm/provider-detect.js'), import('../../user-config.js')]);
    const rows = await detectProviders().catch(() => []);
    const llm = getUserConfig().llm;
    const credentialed = new Set<string>([llm.provider, ...(llm.rotation ?? []).map((item) => item.provider)]);
    for (const row of rows) if (row.available && row.auth !== 'agent-cli') credentialed.add(row.provider);
    const cli = (name: string): boolean | null | undefined => {
      const row = rows.find((r) => r.agent?.cli === name);
      return row ? (row.agent?.loggedIn ?? null) : undefined;
    };
    const value: ModelAvailability = { credentialed, agentCli: { agy: cli('agy'), claude: cli('claude') }, held: heldHere };
    availabilityCache = { at: Date.now(), value };
    return value;
  })().finally(() => { availabilityLoading = undefined; });
  return availabilityLoading;
}

/** The state of a choice without waiting: a brain-door hold is read now (cheap); sign-in comes from the cached detection. */
function quickModelChoiceState(choice: ModelChoice): ModelChoiceState {
  const held = heldHere(choice.runtime);
  if (held) return { kind: 'held', reason: held };
  return modelChoiceState(choice, cachedModelAvailability(), modelLoginHint);
}

/** Bare `/model`: the list lines (waits for detection — at most the detector's own wall-clock bound). */
export async function nextTuiModelListLines(sessionId: string | undefined): Promise<string[]> {
  const availability = await loadModelAvailability().catch(() => undefined);
  const [{ getUserConfig }, { configForSessionProviderTurn, getSessionProvider }] = await Promise.all([
    import('../../user-config.js'), import('../../tui-client/session-provider.js')]);
  const llm = (await configForSessionProviderTurn(getUserConfig(), sessionId ? getSessionProvider(sessionId) : undefined)).llm;
  return modelListLines({ choices: nextTuiModelChoices(), current: { provider: llm.provider, ...(llm.model ? { model: llm.model } : {}) },
    ...(availability ? { availability } : {}), loginHint: modelLoginHint, ...(liveSeat() ? { seat: liveSeat()! } : {}) });
}

/** `/model <partial>` picker rows (Tab completes · Enter switches). Without a fresh detection the rows show no state yet and
 *  `onAvailability` is called once detection lands so the caller can repaint them. */
export function nextTuiModelArgCandidates(partial: string, onAvailability?: () => void): { value: string; description: string }[] {
  const availability = cachedModelAvailability();
  if (!availability && onAvailability) void loadModelAvailability().then(onAvailability, () => {});
  // The speed words are choices too (`/model de` → deep, never a model whose id happens to contain «de»).
  const q = partial.trim().toLowerCase();
  const tiers = q ? (['fast', 'normal', 'deep'] as const).filter((word) => word.startsWith(q))
    .map((word) => ({ value: `/model ${word}`, description: `speed tier ${CHOICES[word]!.tier} · same model family` })) : [];
  return [...tiers, ...modelArgCandidates(partial, nextTuiModelChoices(), availability, modelLoginHint)];
}

/** Picker entries for bare `/provider`: model-level choices (subscriptions included), ready first. */
export async function nextTuiModelPickerEntries(sessionId: string | undefined): Promise<{ provider: string; model: string; current: boolean; ready: boolean; command: string; detail: string }[]> {
  const availability = await loadModelAvailability().catch(() => undefined);
  const [{ getUserConfig }, { configForSessionProviderTurn, getSessionProvider }] = await Promise.all([
    import('../../user-config.js'), import('../../tui-client/session-provider.js')]);
  const llm = (await configForSessionProviderTurn(getUserConfig(), sessionId ? getSessionProvider(sessionId) : undefined)).llm;
  const current = { provider: llm.provider, ...(llm.model ? { model: llm.model } : {}) };
  const rows = nextTuiModelChoices().map((choice) => {
    const state = modelChoiceState(choice, availability, modelLoginHint);
    return { provider: choice.name, model: choice.display, current: isCurrentChoice(choice, current),
      ready: state.kind === 'ready' || state.kind === 'unknown' || state.kind === 'held',
      command: `use ${choice.selection.provider} ${choice.selection.model}`,
      detail: `${choice.via}${state.kind === 'held' ? ` · HELD ${shortHold(state.reason)}` : state.kind === 'sign-in' ? ' · sign-in needed' : ''}` };
  });
  return [...rows.filter((row) => row.current), ...rows.filter((row) => !row.current && row.ready), ...rows.filter((row) => !row.current && !row.ready)];
}

/** Apply an explicit model choice to this session — every door (`/model <name>` · `/provider use` · the picker) lands here:
 *  the session selection is set, a `/model fast|normal|deep` tier no longer moves it (it silently ran `/model luna` as sol),
 *  a seat records it in the world ledger, and the receipt line names the model, who answers, and any hold or missing sign-in. */
export async function applyNextTuiModelSelection(sessionId: string, providerCommand: string, chosen?: ModelChoice): Promise<{ status: string; lines: string[] }> {
  const { runLocalProviderCommand } = await import('../../tui-client/local-provider-command.js');
  const lines: string[] = [];
  await runLocalProviderCommand(providerCommand, new AbortController().signal, (line) => { lines.push(line); }, sessionId);
  // Every explicit choice — a global default too — outranks an earlier `/model fast|normal|deep` tier.
  const { clearSessionTierOverride } = require('../../model-tier/session-override.js') as typeof import('../../model-tier/session-override.js');
  clearSessionTierOverride(sessionId);
  if (/\s--global(\s|$)/u.test(providerCommand)) return { status: lines.at(-1) ?? 'Global provider changed', lines };
  // A cold TUI has not detected sign-ins yet: wait briefly so the receipt can say «sign-in needed» and name a ready alternative.
  await Promise.race([loadModelAvailability().catch(() => undefined), new Promise((resolve) => { setTimeout(resolve, RECEIPT_DETECT_WAIT_MS).unref?.(); })]);
  const { getSessionProvider } = await import('../../tui-client/session-provider.js');
  const { PROVIDER_DEFAULT_MODEL } = require('../../user-config.js') as typeof import('../../user-config.js');
  const selection = getSessionProvider(sessionId);
  // `/provider use grok` carries no model: the session runs the provider default, so the receipt names that.
  const model = selection ? selection.model ?? (PROVIDER_DEFAULT_MODEL as Readonly<Record<string, string>>)[selection.provider] ?? '' : '';
  const choices = nextTuiModelChoices();
  const choice = chosen ?? (selection ? choices.find((c) => c.selection.provider === selection.provider && c.selection.model === model) : undefined)
    ?? (selection ? { name: `${selection.provider} ${model}`.trim(), aliases: [], runtime: selection.provider,
      selection: { provider: selection.provider, model }, display: `${selection.provider}:${model || 'default'}`, via: selection.provider } : undefined);
  if (!choice) return { status: lines.at(-1) ?? 'Provider command done', lines };
  const state = quickModelChoiceState(choice);
  const alternative = state.kind === 'held' || state.kind === 'sign-in'
    ? choices.find((c) => c !== choice && quickModelChoiceState(c).kind === 'ready') : undefined;
  let status = modelAppliedLine(choice, state, alternative);
  const seat = liveSeat();
  if (seat && selection) {
    const converge = await import('../../tui-client/seat-model-converge.js');
    status += converge.recordHumanSeatModel(sessionId, selection) ? ` · seat ${seat} model recorded` : ` · not recorded for seat ${seat} — \`eln seat model ${seat} <id>\``;
  }
  return { status, lines };
}

/** SEAT-MODEL-SURVIVES-MIGRATION: a seat's /model choice is kept per seat (<root>/seat-model/<SEAT>.tier.json) — the session
 *  override is in memory and every `els update-all` migration (rails every 2 h) restarted the tab onto the default tier. */
export interface SeatTierChoice { readonly seat: string; readonly tier: ModelTier; readonly choice: NextTuiModelChoice; readonly at: string }
export const seatTierPath = (root: string, seat: string): string => join(root, 'seat-model', `${seat.toUpperCase().replace(/[^A-Z0-9._-]/gu, '_')}.tier.json`);
const liveRoot = (): string => (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();
/** SEAT-MODEL-PERSIST-OP: the seat this TUI runs as. ELANOUS_TRACK alone missed the OP tab — the els server mints the OP
 *  pane with ELANOUS_ELS_WS=OP and cwd seats/OP but no ELANOUS_TRACK, so `/model deep` there was never persisted and every
 *  rail restart came back on the default tier (live 11-27 21:00: terra 57 · sol 0 · no *.tier.json for any seat).
 *  Order = the caller-identity kit (ELANOUS_TRACK → ELANOUS_SEAT → seats/<SEAT> cwd) → the els workspace of the pane. */
export function tuiSeat(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): string | undefined {
  const { callerSeat } = require('../../kit/mail-route/sender.js') as typeof import('../../kit/mail-route/sender.js');
  const ws = env.ELANOUS_ELS_WS?.trim().toUpperCase() ?? '';
  return callerSeat(env, cwd) ?? (/^[A-Z][A-Z0-9_-]{0,63}$/u.test(ws) ? ws : undefined);
}
const liveSeat = (): string | undefined => tuiSeat();

export function readSeatTierChoice(root: string, seat: string): SeatTierChoice | null {
  try {
    const j = JSON.parse(readFileSync(seatTierPath(root, seat), 'utf8')) as Partial<SeatTierChoice>;
    const known = Object.values(CHOICES).find(c => c.choice === j.choice && c.tier === j.tier);
    return known && typeof j.at === 'string' ? { seat: seat.toUpperCase(), tier: known.tier, choice: known.choice, at: j.at } : null;
  } catch { return null; }
}

/** Persist the person's tier choice for this session (the shared turn resolver applies it) and, in a seat, for the seat. */
export function applyNextTuiModelTier(sessionId: string, tier: ModelTier, choice: NextTuiModelChoice, opts: { seat?: string; root?: string; now?: Date } = {}): void {
  setSessionTierOverride(sessionId, {
    llm: tier,
    rationale: `next TUI /model ${choice}`,
  });
  const seat = opts.seat ?? liveSeat();
  if (!seat) return;
  try {
    const path = seatTierPath(opts.root ?? liveRoot(), seat);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.tmp`, `${JSON.stringify({ seat: seat.toUpperCase(), tier, choice, at: (opts.now ?? new Date()).toISOString() } satisfies SeatTierChoice)}\n`);
    renameSync(`${path}.tmp`, path);
  } catch { /* the session choice still holds; persistence is best-effort */ }
}

/** On a fresh session (boot · migration · child restart) with no override: re-apply the seat's last /model choice.
 *  Returns the restored choice, or null (no seat · no choice · the session already has one). */
export function restoreSeatTier(sessionId: string, opts: { seat?: string; root?: string } = {}): SeatTierChoice | null {
  const seat = opts.seat ?? liveSeat();
  if (!seat || getSessionTierOverride(sessionId)) return null;
  const c = readSeatTierChoice(opts.root ?? liveRoot(), seat);
  if (!c) return null;
  setSessionTierOverride(sessionId, { llm: c.tier, rationale: `seat ${c.seat} /model ${c.choice} (restored · ${c.at})` });
  return c;
}

/** SEAT-MODEL-SURVIVES-MIGRATION (live 11-27 11:1x): `/model deep` sent while a turn ran went into the queue and the tier
 *  never applied. A tier choice only changes the NEXT turn, so it never needs to wait: while busy it applies at once (same
 *  apply as an idle send). Returns the tier command to apply now, or null (anything else keeps the queued path). */
export function busyModelCommand(text: string): Extract<NextTuiModelCommand, { kind: 'tier' }> | null {
  const parsed = parseNextTuiModelCommand(text);
  return parsed.kind === 'tier' ? parsed : null;
}

/** A model-id choice during a running seat turn changes only the desired ledger; convergence is at the next boundary. */
export function writeBusySeatModel(text: string, opts: { seat?: string; stateRoot?: string } = {}):
  | { ok: true; model: string }
  | { ok: false; message: string }
  | null {
  const seat = opts.seat ?? liveSeat();
  if (!seat || !/^\/model\s+\S/u.test(text.trim())) return null;
  const parsed = parseNextTuiModelCommand(text);
  // TUI-MODEL-SWITCH-EASY: a short name (`agy claude`) records its catalog id; a raw provider/model pair has none (queued instead).
  if (parsed.kind !== 'provider' || !parsed.providerCommand.startsWith('use ') || !parsed.model?.ledgerId) return null;
  try {
    const { writeSeatModelDesired, seatModelWriter } = require('../../seat/seat-model-desired.js') as typeof import('../../seat/seat-model-desired.js');
    const { elanousStateRoot } = require('../../autopilot/state-paths.js') as typeof import('../../autopilot/state-paths.js');
    const result = writeSeatModelDesired({ stateRoot: opts.stateRoot ?? elanousStateRoot(), seat,
      model: parsed.model.ledgerId, by: seatModelWriter(null)!, reason: `/model in the ${seat} TUI` });
    return result.ok ? { ok: true, model: result.choice.id } : { ok: false, message: result.message };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}
