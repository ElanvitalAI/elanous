// CHAT-OPENS-EVERY-SCREEN — the chat's hand on the desktop window: open, close, bring forward and report every screen, terminal,
// panel and studio of the Elanous app. The list comes live from the running app (its register ⊕ the menu tree), so this file names
// no feature. No Skydive and no screen permission: it is the app's own command, over the same loopback bridge as the browser tools.
import { EVERYTHING, type FeatureResult, type FeatureRow } from '../../maturity/desktop-features.js';
import { debug } from '../../debug/log.js';
import type { DaemonToolSurface } from './types.js';

export const FEATURE_CONTROL_TOOL = 'feature_control';

type Send = (request: Record<string, unknown>) => Promise<Record<string, unknown>>;

export interface StudioInfo {
  readonly id: string;
  readonly label: string;
  readonly note?: string;
}

export interface StudioRuntimeState {
  activeStudio: string;
  owner: string | null;
  openStudios: Set<string>;
  offeredForTask: Map<string, Set<string>>;
  declinedForTask: Map<string, Set<string>>;
}

export const DEFAULT_STUDIOS: readonly StudioInfo[] = [
  { id: 'basic', label: 'Basic', note: 'general chat, terminal, browser and automations' },
  { id: 'atelier', label: 'Atelier', note: '3D booths, visual canvas, image, storyboard and motion/video creation' },
  { id: 'developer', label: 'Developer', note: 'repository coding, tests, builds, debugging and PR workflows' },
  { id: 'finance', label: 'Finance', note: 'stock screening, market data, account tracking and rule-based trading' },
];

const studioStates = new Map<string, StudioRuntimeState>();

function getStudioState(sessionKey: string): StudioRuntimeState {
  let state = studioStates.get(sessionKey);
  if (!state) {
    state = {
      activeStudio: 'basic',
      owner: null,
      openStudios: new Set(['basic']),
      offeredForTask: new Map(),
      declinedForTask: new Map(),
    };
    studioStates.set(sessionKey, state);
  }
  return state;
}

export function resetStudioControlState(sessionKey?: string): void {
  if (sessionKey === undefined) studioStates.clear();
  else studioStates.delete(sessionKey);
}

function normalizeKey(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function studioTaskOfferReason(studioId: string, studios: readonly StudioInfo[]): string {
  const found = studios.find((s) => s.id === studioId);
  return found?.note ? `${found.label} studio is built for ${found.note}.` : `${studioId} studio is better suited for this task.`;
}

export function recommendStudioForTask(
  task: string,
  currentStudio: string,
  studios: readonly StudioInfo[] = DEFAULT_STUDIOS,
): { studio: string; label: string; reason: string } | null {
  const text = normalizeKey(task);
  if (!text) return null;
  const rules: ReadonlyArray<{ studio: string; pattern: RegExp }> = [
    { studio: 'atelier', pattern: /\b(3d|booth|pavilion|canvas|storyboard|motion|video|render|glb|psd|image|design)\b/ },
    { studio: 'developer', pattern: /\b(code|repo|repository|pr|pull request|git|test|build|debug|refactor|typescript|lint)\b/ },
    { studio: 'finance', pattern: /\b(stock|screen|screener|trade|trading|portfolio|kis|toss|market|finance|order)\b/ },
  ];
  for (const rule of rules) {
    if (!rule.pattern.test(text)) continue;
    if (rule.studio === currentStudio) return null;
    const info = studios.find((s) => s.id === rule.studio);
    if (!info) continue;
    return { studio: info.id, label: info.label, reason: studioTaskOfferReason(info.id, studios) };
  }
  return null;
}

export interface FeatureControlDeps {
  readonly present: () => boolean;
  /** One sentence when the only open window shows another service; null = no such window. */
  readonly elsewhere?: () => string | null;
  readonly send: Send;
  readonly studios?: readonly StudioInfo[];
}

/** The person's page stands on a phone or another computer: what opens here would stand on a screen they do not see. */
const PERSON_ELSEWHERE = 'The person uses this chat from a phone or another computer than the one it works on, so nothing was opened: a terminal, a team of terminals or a screen would stand on that computer\'s own display, where they do not see it. Tell the person this.';

const desktopDeps = (personElsewhere = false): FeatureControlDeps => {
  const desktop = require('../../tool-runtime/desktop-browser-runtimes.js') as typeof import('../../tool-runtime/desktop-browser-runtimes.js');
  if (personElsewhere) return { present: () => false, elsewhere: () => PERSON_ELSEWHERE, send: async () => ({ ok: false, code: 'window-elsewhere', message: PERSON_ELSEWHERE }) };
  return { present: desktop.desktopBrowserBridgePresent, elsewhere: desktop.windowOfAnotherService, send: (request) => desktop.callDesktopBrowser('desktop_feature', request) };
};

function describe(rows: readonly FeatureRow[], studios: readonly StudioInfo[]): string {
  const line = (row: FeatureRow) => `- ${row.id} (${row.label}): ${row.verbs.join(', ')}${row.note ? ` · ${row.note}` : ''}${
    row.acts ? ` · act names: ${Object.entries(row.acts).map(([name, what]) => `${name} = ${what}`).join('; ')}` : ''}`;
  const studioLine = (studio: StudioInfo) => `- ${studio.id} (${studio.label})${studio.note ? `: ${studio.note}` : ''}`;
  return ['Open, close or bring forward a part of the Elanous desktop app the person is using, or ask what is open now. Use this whenever the person asks to open, show, close or hide one of these. '
    + 'It is the app\'s own command: do not use screen control, a shell command or another program for it.',
  'verb: open | close | focus | state (state without a feature = everything that is open) | act | stop | switch | take | offer. args: what the feature lists below; for act, args.name is the act.',
  'For studios (feature: "studio"): switch (args.studio), take (take ownership, args.studio, args.owner?), close (args.studio?), state, or offer (args.task, args.studio?, args.reason? — offer a better-fitting studio once with a reason; never repeat if declined for that task).',
  'The answer says in «happened» what was done and lists what is open after the step. Say what happened from the answer only. If code is «which», ask the person which one.',
  'Features:', ...rows.map(line),
  'Studios:', ...studios.map(studioLine)].join('\n');
}

/** CHAT-SAYS-WHAT-THE-TOOL-SAID — one sentence of what happened, first in the answer. The facts alone (closed: 1 and a list of what is
 *  open) were right and the chat still said «it stays open» after a close (12-24, Windows). */
export function sayWhatHappened(verb: unknown, result: FeatureResult): FeatureResult {
  if (!result.ok || !result.label || (verb !== 'close' && verb !== 'open' && verb !== 'focus')) return result;
  // An incomplete device answer is not evidence that an action succeeded.
  if (!result.feature || !Array.isArray(result.open)
    || result.open.some((item) => !item || typeof item.feature !== 'string' || typeof item.label !== 'string')
    || (verb === 'close' && (typeof result.closed !== 'number' || !Number.isInteger(result.closed) || result.closed < 0))
    || (verb === 'open' && !result.open.some((item) => item.feature === result.feature))) {
    return { ok: false, code: 'failed', message: 'The device did not provide enough information to confirm what happened. Check its current state before saying the action succeeded.' };
  }
  const left = result.open.filter((item) => item.feature === result.feature).length;
  const kept = Array.isArray(result.kept) && result.kept.length > 0;
  const said = verb === 'open' ? `«${result.label}» is open now.`
    : verb === 'focus' ? `«${result.label}» is in front now.`
      : kept ? (result.closed === 0 ? 'Nothing was closed: «message» names what was left open.' : 'Closed, except what «message» names.')
        : result.closed === 0 ? `Nothing was open to close («${result.label}»).`
          : left > 0 ? `«${result.label}»: ${typeof result.closed === 'number' ? result.closed : 1} closed now, ${left} still open.`
            : `«${result.label}» is closed now. It is not open any more.`;
  return { happened: `${said} Tell the person this, in their language.`, ...result };
}

type ApproveFn = (args: { feature: string; verb: 'close' | 'offer'; label?: unknown; loss?: unknown; reason: string }) => Promise<boolean>;

function addTaskStudio(map: Map<string, Set<string>>, taskKey: string, studioId: string): void {
  let set = map.get(taskKey);
  if (!set) {
    set = new Set();
    map.set(taskKey, set);
  }
  set.add(studioId);
}

async function handleStudioControl(
  verb: string,
  featureArg: unknown,
  given: Record<string, unknown>,
  studios: readonly StudioInfo[],
  rows: readonly FeatureRow[],
  refused: Set<string>,
  approve: ApproveFn,
  deps: FeatureControlDeps,
  ctx: { sessionId?: string; verifiedOwner?: { id: string }; signal: AbortSignal },
): Promise<Record<string, unknown>> {
  const sessionKey = ctx.sessionId ?? 'default';
  const state = getStudioState(sessionKey);
  const effectiveVerb = verb === 'act' && typeof given.name === 'string' ? given.name : verb;
  const rawStudio = given.studio ?? given.id ?? (typeof featureArg === 'string' && featureArg !== 'studio' ? featureArg : undefined);

  const findStudio = (id: unknown): StudioInfo | null => {
    const key = normalizeKey(id);
    return studios.find((s) => s.id === key) ?? null;
  };

  /** Is the studio on the screen? A window can be opened from the list and closed by hand, so the app is asked. `null`: no window of its own, or no answer. */
  const onScreen = async (id: string): Promise<boolean | null> => {
    if (!rows.some((r) => r.id === id)) return null;
    const now = await deps.send({ verb: 'state', feature: id, args: {} }).catch(() => null) as FeatureResult | null;
    return now?.ok === true ? (now.open?.length ?? 0) > 0 : null;
  };

  if (effectiveVerb === 'state') {
    return {
      ok: true,
      feature: 'studio',
      activeStudio: state.activeStudio,
      owner: state.owner,
      openStudios: [...state.openStudios],
      studios: studios.map((s) => s.id),
      declinedTasks: Object.fromEntries([...state.declinedForTask].map(([k, v]) => [k, [...v]])),
    };
  }

  if (effectiveVerb === 'switch' || effectiveVerb === 'open') {
    if (rawStudio === undefined || normalizeKey(rawStudio) === '') {
      return { ok: false, code: 'bad-request', message: 'Specify which studio to switch to.', studios: studios.map((s) => s.id) };
    }
    const target = findStudio(rawStudio);
    if (!target) {
      return { ok: false, code: 'unknown-feature', message: `Unknown studio «${String(rawStudio)}».`, studios: studios.map((s) => s.id) };
    }
    // The studio's own window comes first: it may have been closed by hand, and what did not open is not called open.
    const windowed = rows.some((r) => r.id === target.id);
    let wasOpen: boolean | null = null;
    if (windowed) {
      wasOpen = await onScreen(target.id);
      const opened = await deps.send({ verb: 'open', feature: target.id, args: {} })
        .catch((err: unknown) => ({ ok: false, code: 'failed', message: `${target.label} did not open: ${err instanceof Error ? err.message : String(err)}` })) as unknown as FeatureResult;
      if (!opened.ok) return opened;
    }
    if (wasOpen !== false && state.activeStudio === target.id && state.openStudios.has(target.id)) {
      return {
        ok: true,
        feature: 'studio',
        studio: target.id,
        label: target.label,
        activeStudio: target.id,
        owner: state.owner,
        already: true,
        openStudios: [...state.openStudios],
        happened: `«${target.label}» studio is already active${windowed ? ' and its window is in front' : ''}. Tell the person this, in their language.`,
      };
    }
    const previousStudio = state.activeStudio;
    state.activeStudio = target.id;
    state.openStudios.add(target.id);
    debug.log('desktop.features', 'studio.switch', { from: previousStudio, to: target.id, sessionKey });
    return {
      ok: true,
      feature: 'studio',
      studio: target.id,
      label: target.label,
      previousStudio,
      activeStudio: target.id,
      owner: state.owner,
      openStudios: [...state.openStudios],
      happened: `Switched to «${target.label}» studio${windowed ? wasOpen === false ? ' and opened its window' : wasOpen ? ' and brought its window to the front' : '; its window is in front' : target.id === 'basic' ? '' : '; it has no window of its own in this app, so nothing new is on the screen'}. Tell the person this, in their language.`,
    };
  }

  if (effectiveVerb === 'take') {
    const target = rawStudio !== undefined ? findStudio(rawStudio) : findStudio(state.activeStudio);
    if (!target) {
      return { ok: false, code: 'unknown-feature', message: `Unknown studio «${String(rawStudio)}».`, studios: studios.map((s) => s.id) };
    }
    const owner = typeof given.owner === 'string' && given.owner.trim() ? given.owner.trim() : ctx.verifiedOwner?.id ?? 'owner';
    state.activeStudio = target.id;
    state.openStudios.add(target.id);
    state.owner = owner;
    debug.log('desktop.features', 'studio.take', { studio: target.id, owner, sessionKey });
    return {
      ok: true,
      feature: 'studio',
      studio: target.id,
      label: target.label,
      activeStudio: target.id,
      owner,
      openStudios: [...state.openStudios],
      happened: `You now own «${target.label}» studio. Tell the person this, in their language.`,
    };
  }

  if (effectiveVerb === 'close') {
    let target = rawStudio !== undefined ? findStudio(rawStudio) : findStudio(state.activeStudio);
    // «Close the studio», without a name: the one whose window is there, also when the list opened it.
    if (rawStudio === undefined && target?.id === 'basic') for (const s of studios) if (await onScreen(s.id)) { target = s; break; }
    if (!target) {
      return { ok: false, code: 'unknown-feature', message: `Unknown studio «${String(rawStudio)}».`, studios: studios.map((s) => s.id) };
    }
    if (!(await onScreen(target.id) ?? state.openStudios.has(target.id)) || (target.id === 'basic' && state.openStudios.size === 1)) {
      return { ok: false, code: 'not-open', message: `${target.label} studio is not open to close.` };
    }
    if (rows.some((r) => r.id === target.id)) {
      const { confirm: _confirm, ...rest } = given;
      const first = await deps.send({ verb: 'close', feature: target.id, args: rest }).catch(() => null) as FeatureResult | null;
      if (first && !first.ok && first.code === 'needs-confirm') {
        const stays = { ok: false, code: 'not-approved', message: 'The person did not agree. It stays open. Do not try again in this answer; say that it is still open.' };
        if (refused.has(target.id) || refused.has(EVERYTHING.id)) return stays;
        const approved = await approve({ feature: target.id, verb: 'close', label: first.label, loss: first.loss, reason: first.message });
        if (!approved) refused.add(target.id);
        if (!approved || ctx.signal.aborted) return stays;
        await deps.send({ verb: 'close', feature: target.id, args: { ...rest, confirm: true } }).catch(() => null);
      }
    }
    state.openStudios.delete(target.id);
    if (state.activeStudio === target.id) {
      state.activeStudio = 'basic';
      state.openStudios.add('basic');
      state.owner = null;
    }
    debug.log('desktop.features', 'studio.close', { studio: target.id, activeStudio: state.activeStudio, sessionKey });
    return {
      ok: true,
      feature: 'studio',
      studio: target.id,
      label: target.label,
      closed: 1,
      activeStudio: state.activeStudio,
      owner: state.owner,
      openStudios: [...state.openStudios],
      happened: `«${target.label}» studio is closed now. It is not open any more. Tell the person this, in their language.`,
    };
  }

  if (effectiveVerb === 'decline') {
    const taskKey = normalizeKey(given.task ?? given.taskId);
    if (!taskKey) return { ok: false, code: 'bad-request', message: 'Specify the task for which the studio offer was declined.' };
    const target = rawStudio !== undefined ? findStudio(rawStudio) : null;
    if (!target) return { ok: false, code: 'unknown-feature', message: 'Specify a valid studio to decline.' };
    addTaskStudio(state.offeredForTask, taskKey, target.id);
    addTaskStudio(state.declinedForTask, taskKey, target.id);
    return {
      ok: true,
      feature: 'studio',
      declined: true,
      studio: target.id,
      label: target.label,
      task: taskKey,
      happened: `Declined «${target.label}» studio for this task. It will not be offered again for this task.`,
    };
  }

  if (effectiveVerb === 'offer') {
    const taskKey = normalizeKey(given.task ?? given.taskId);
    if (!taskKey) return { ok: false, code: 'bad-request', message: 'Provide a task description to check studio fit.' };
    const explicit = rawStudio !== undefined ? findStudio(rawStudio) : null;
    if (rawStudio !== undefined && !explicit) {
      return { ok: false, code: 'unknown-feature', message: `Unknown studio «${String(rawStudio)}».`, studios: studios.map((s) => s.id) };
    }
    const recommended = explicit
      ? (explicit.id === state.activeStudio ? null : { studio: explicit.id, label: explicit.label, reason: studioTaskOfferReason(explicit.id, studios) })
      : recommendStudioForTask(taskKey, state.activeStudio, studios);
    if (!recommended) {
      return {
        ok: true,
        feature: 'studio',
        offered: false,
        activeStudio: state.activeStudio,
        reason: 'Current studio already fits this task.',
      };
    }
    if (state.declinedForTask.get(taskKey)?.has(recommended.studio)) {
      return {
        ok: true,
        feature: 'studio',
        offered: false,
        declined: true,
        repeatPrevented: true,
        studio: recommended.studio,
        task: taskKey,
        message: 'The person already declined this studio for this task. Do not offer it again.',
      };
    }
    if (state.offeredForTask.get(taskKey)?.has(recommended.studio)) {
      return {
        ok: true,
        feature: 'studio',
        offered: false,
        alreadyOffered: true,
        repeatPrevented: true,
        studio: recommended.studio,
        task: taskKey,
        message: 'This studio was already offered for this task. Do not repeat the offer.',
      };
    }
    addTaskStudio(state.offeredForTask, taskKey, recommended.studio);
    const reason = typeof given.reason === 'string' && given.reason.trim() ? given.reason.trim() : recommended.reason;
    const approved = ctx.signal.aborted
      ? false
      : await approve({ feature: 'studio', verb: 'offer', label: recommended.label, reason });
    if (approved) {
      state.activeStudio = recommended.studio;
      state.openStudios.add(recommended.studio);
      if (rows.some((r) => r.id === recommended.studio)) {
        await deps.send({ verb: 'open', feature: recommended.studio, args: {} }).catch(() => null);
      }
      return {
        ok: true,
        feature: 'studio',
        offered: true,
        accepted: true,
        switched: true,
        studio: recommended.studio,
        label: recommended.label,
        reason,
        activeStudio: recommended.studio,
        happened: `Offered «${recommended.label}» studio (${reason}) and switched to it. Tell the person this, in their language.`,
      };
    }
    addTaskStudio(state.declinedForTask, taskKey, recommended.studio);
    return {
      ok: true,
      feature: 'studio',
      offered: true,
      accepted: false,
      declined: true,
      studio: recommended.studio,
      label: recommended.label,
      reason,
      activeStudio: state.activeStudio,
      happened: `Offered «${recommended.label}» studio (${reason}), and the person declined. Remembered for this task.`,
    };
  }

  return { ok: false, code: 'unknown-verb', message: 'Say switch, take, close, state, or offer for studios.' };
}

/** Add the tool for this turn when a desktop app of this person is running and knows the command. */
export async function withFeatureControl(
  surface: DaemonToolSurface,
  approve: ApproveFn,
  deps: FeatureControlDeps | 'person-elsewhere' = desktopDeps(),
): Promise<DaemonToolSurface> {
  if (deps === 'person-elsewhere') return withFeatureControl(surface, approve, desktopDeps(true));
  if (!deps.present()) {
    const elsewhere = deps.elsewhere?.() ?? null;
    if (!elsewhere) return surface;
    // The person sees an Elanous window and asks for it: the tool stays and says why nothing opens, instead of silence.
    debug.log('desktop.features', 'window-elsewhere', {});
    return {
      ...surface,
      specs: [...surface.specs, { name: FEATURE_CONTROL_TOOL, alwaysLoad: true,
        description: `Open or close a part of the Elanous desktop app. Not possible in this chat now: ${elsewhere} Use no screen control, shell command or other program for it.`,
        parameters: { type: 'object', properties: { verb: { type: 'string' }, feature: { type: 'string' } }, required: ['verb'] } }],
      dispatch: async (name, args, ctx) => (name === FEATURE_CONTROL_TOOL ? { ok: false, code: 'window-elsewhere', message: elsewhere } : surface.dispatch(name, args, ctx)),
    };
  }
  const listed = await deps.send({ verb: 'list' }).catch(() => null) as { ok?: unknown; code?: unknown; features?: unknown; studios?: unknown } | null;
  // An older desktop app does not know the action: the chat keeps the tools it had. Say why the tool is missing this turn.
  if (listed?.ok !== true || !Array.isArray(listed.features) || listed.features.length === 0) {
    debug.log('desktop.features', 'tool-missing', { code: typeof listed?.code === 'string' ? listed.code : 'no-answer' }, { level: 'warn' });
    return surface;
  }
  const rows = listed.features as FeatureRow[];
  const studios = deps.studios ?? (Array.isArray(listed.studios) && listed.studios.length > 0 ? listed.studios as StudioInfo[] : DEFAULT_STUDIOS);
  const featureIds = rows.some((row) => row.id === 'studio') ? rows.map((row) => row.id) : [...rows.map((row) => row.id), 'studio'];
  // This surface lives for one turn. After a no (or no answer) the same close is not asked again in it, however often the brain tries.
  const refused = new Set<string>();
  return {
    ...surface,
    specs: [...surface.specs, {
      name: FEATURE_CONTROL_TOOL,
      alwaysLoad: true,
      description: describe(rows, studios),
      parameters: {
        type: 'object',
        properties: {
          verb: { type: 'string', enum: ['open', 'close', 'focus', 'state', 'act', 'stop', 'switch', 'take', 'offer'] },
          feature: { type: 'string', enum: featureIds },
          args: { type: 'object', additionalProperties: true },
        },
        required: ['verb'],
      },
    }],
    async dispatch(name, args, ctx) {
      if (name !== FEATURE_CONTROL_TOOL) return surface.dispatch(name, args, ctx);
      const given = args.args && typeof args.args === 'object' && !Array.isArray(args.args) ? args.args as Record<string, unknown> : {};
      if (args.feature === 'studio' || args.verb === 'switch' || args.verb === 'take' || args.verb === 'offer') {
        return handleStudioControl(String(args.verb), args.feature, given, studios, rows, refused, approve, deps, ctx);
      }
      // Only the person's answer below confirms a loss, never the brain.
      const { confirm: _confirm, ...rest } = given;
      const request = { verb: args.verb, feature: args.feature, args: rest };
      const startedAt = Date.now();
      const first = await deps.send(request) as unknown as FeatureResult;
      debug.log('desktop.features', 'tool', { feature: args.feature, verb: args.verb, result: first.ok ? 'ok' : first.code, ms: Date.now() - startedAt });
      if (first.ok || first.code !== 'needs-confirm') return sayWhatHappened(args.verb, first);
      const stays = { ok: false, code: 'not-approved', message: 'The person did not agree. It stays open. Do not try again in this answer; say that it is still open.' };
      const feature = String(args.feature);
      if (refused.has(feature) || refused.has(EVERYTHING.id)) return stays;
      const approved = await approve({ feature, verb: 'close', label: first.label, loss: first.loss, reason: first.message });
      if (!approved) refused.add(feature);
      if (!approved || ctx.signal.aborted) return stays;
      return sayWhatHappened(args.verb, await deps.send({ ...request, args: { ...rest, confirm: true } }) as unknown as FeatureResult);
    },
  };
}
