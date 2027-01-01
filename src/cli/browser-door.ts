import { getMessages } from '../expression/i18n/index.js';
import { discoverTailnetDevices, type TailnetDiscoveryDeps } from '../remote-helper/tailnet-discovery.js';
import { browserTaskHistory, taskName } from '../browser-world/task-history.js';
import { registerRemoteSupport, type RemoteSupportDeps } from './browser-remote-support.js';
import { randomUUID } from 'node:crypto';
import { browserRunContext, validBrowserActorKey } from '../browser-world/receipts.js';
import { DESKTOP_BROWSER_TOOL_NAMES } from '../tool-runtime/desktop-browser-catalog.js';
import { buildBotWallUrl, resolveTailnetHost } from '../bots/screen-url.js';
import type { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import policy from '../../graphs/policies/desktop-browser-policy.js';
import validation from '../../graphs/policies/codex-tools-strict-arg-validate.yaml';
import { validateAndNormalizeToolArgs, type CodexStrictValidatePolicy } from '../tool-runtime/codex-strict-arg-validate.js';
import { sayWhileWaiting } from '../browser-shared/browser-steps.js';
import { browserStepsPolicy, DESKTOP_BROWSER_RUNTIMES, exportBrowserSchema, selectDesktopBrowserInstance } from '../tool-runtime/desktop-browser-runtimes.js';
import type { runFleetBrowserVerb } from '../nexus/worker-registry/browser-fleet-remote.js';

import { debug } from '../debug/log.js';
import { browserChatApproval, browserPersonTextRoute, type BrowserChatApproval } from '../browser-shared/browser-chat-approval.js';
import { ASIDE_ABILITY_ROWS, validateAsideAbilityRows, type AsideAbilityRow } from '../browser-shared/aside-abilities.js';
import { evaluateAsideAbilities, KNOWN_BROWSER_COMMANDS, renderAsideAbilityTable } from '../browser-world/aside-ability-table.js';
import { browserTaskControl } from '../browser-world/task-control.js';
import type { ResourceFacts } from '../kit/resource-facts/types.js';

const BROWSER_DOOR_LABELS = {
  en: {
    'abilities.title': 'Aside abilities vs Elanous',
    'private.opened': 'Private window opened (no cookie, history, or saved sign-in is kept).',
    'private.notYet': 'This command cannot open a private window yet, so nothing was opened. In the app, press ⇧⌘N (Ctrl+Shift+N on Windows).',
    'task.notYet': 'Browser tasks cannot be run from here yet, so nothing was started. Ask for it in the chat instead.',
    'task.started': 'Browser task started',
    'task.steered': 'Browser task steered',
    'task.queued': 'Browser task instruction queued',
    'task.stopped': 'Browser task stopped',
    'task.resumed': 'Browser task resumed',
    'task.status': 'Browser task status',
  },
  ko: {
    'abilities.title': 'Aside 기능 대비 Elanous 현황',
    'private.opened': '비공개 창을 열었습니다 (쿠키·방문 기록·저장된 로그인을 남기지 않습니다).',
    'private.notYet': '이 명령으로는 아직 비공개 창을 열 수 없어 아무것도 열지 않았습니다. 앱에서 ⇧⌘N(윈도우는 Ctrl+Shift+N)을 눌러 주세요.',
    'task.notYet': '여기서는 아직 브라우저 작업을 실행할 수 없어 시작하지 않았습니다. 채팅에서 부탁해 주세요.',
    'task.started': '브라우저 작업을 시작했습니다',
    'task.steered': '실행 중인 브라우저 작업 방향을 조정했습니다',
    'task.queued': '브라우저 작업 대기열에 지시를 추가했습니다',
    'task.stopped': '브라우저 작업을 멈췄습니다',
    'task.resumed': '브라우저 작업을 다시 이어갑니다',
    'task.status': '브라우저 작업 상태',
  },
} as const;

function doorLabel(key: keyof typeof BROWSER_DOOR_LABELS.en): string {
  const lang = (process.env.ELANOUS_LANG || process.env.LANG || '').toLowerCase().startsWith('ko') ? 'ko' : 'en';
  return BROWSER_DOOR_LABELS[lang][key];
}

type Reply = Record<string, unknown>;
export interface BrowserDoorDeps {
  tailnetDiscovery?: TailnetDiscoveryDeps;
  historyRoot?: string;
  taskRoot?: string;
  asidePolicyPath?: string;
  expectRoot?: string;
  privateWindow?: (url?: string, options?: Options) => Promise<Reply>;
  movedJobsRoot?: string;
  formRoot?: string;
  support?: RemoteSupportDeps;
  facts?: () => ResourceFacts;
  demo?: import('./browser-demo.js').DemoDeps;
  screenHost?: (host?: string) => Promise<string | undefined>;
  screenAvailable?: (url: string) => Promise<boolean>;
  telegram?: { config: import('../user-config/types.js').UserConfig; fetchImpl: typeof fetch };
  notify?: (text: string, openUrl?: string) => Promise<boolean>;
  /** Lets this short process write to the log store that `elanous logs` reads. The command line gives it. */
  openLog?: () => Promise<unknown>;
  remote?: typeof runFleetBrowserVerb;
  pullGateway?: typeof import('../kit/compute-grant/spot-hq.js').hqGateway;
  /** Host-verified member identity; never read from command arguments. */
  verifiedOwner?: () => string | undefined;
  /** Optional benchmark adapter seam; the default Elanous body uses its own isolated box. */
  jobsAdapter?: (body: import('../browser-contract/jobs-runner.js').JobBody) => import('../browser-contract/jobs-runner.js').JobBodyAdapter;
  jobsRoot?: string;
  jobsProfileRoot?: string;
  /** Optional surface restriction for a batch: its verbs are the only single-step doors it may contain. */
  allowedBrowserVerbs?: readonly string[];
  /** Optional aside ability rows to validate against registered commands (defaults to ASIDE_ABILITY_ROWS). */
  asideAbilities?: readonly AsideAbilityRow[];
}
const { handoff } = policy as { handoff: Record<string, number> };
const clamp = (ms: number, min: number, max: number) => Number.isFinite(ms) ? Math.max(min, Math.min(max, ms)) : min;
const verbs = new Map(DESKTOP_BROWSER_RUNTIMES.map(rt => [rt.id.slice('desktop_browser_'.length), rt]));
/** To the error output: the answer on the normal output stays the only thing a program reads there. */
const sayWaiting = (text: string): void => { process.stderr.write(`${text}\n`); };
const mode = (reply: Reply) => (reply.handoff as { mode?: string } | undefined)?.mode;

/** Door used by the isolated jobs runner. It preserves the same approval/wait road as browser commands. */
export function browserJobsDoor(deps: BrowserDoorDeps, owner: string): import('../browser-contract/jobs-adapter.js').JobsDoor {
  let asks = 0;
  let waiting = false;
  const run = async (profile: string, verb: string, args: Record<string, unknown>, wait: boolean): Promise<Reply> => {
    const current = browserChatApproval.getStore();
    const wrapped: BrowserChatApproval | undefined = current ? {
      ...current,
      request: async (...requestArgs: Parameters<BrowserChatApproval['request']>) => {
        asks += 1; waiting = true;
        try { return await current.request(...requestArgs); } finally { waiting = false; }
      },
    } : undefined;
    const call = async () => {
      const prior = waiting;
      if (wait) waiting = true;
      try { return await executeBrowserDoor(verb, { local: true, wait, profile, args: JSON.stringify(args) }, { ...deps, verifiedOwner: () => owner }); }
      finally { waiting = prior; }
    };
    return wrapped ? browserChatApproval.run(wrapped, call) : call();
  };
  const door = Object.assign(
    (profile: string, verb: string, args: Record<string, unknown>) => run(profile, verb, args, false),
    {
      questionCount: () => asks,
      waitsForQuestion: () => waiting,
      waitForQuestion: (profile: string, verb: string, args: Record<string, unknown>) => run(profile, verb, args, true),
    },
  );
  return door;
}

async function liveScreen(host: string | undefined, deps: BrowserDoorDeps) {
  const timeout = clamp(handoff.screen_probe_ms, 250, 10000);
  async function discover() {
    const { defaultTailnetProbe, localScreenHost } = await import('../bots/screen-probe.js');
    if (!host) return localScreenHost(timeout);
    const peer = await resolveTailnetHost(host, defaultTailnetProbe);
    return peer.kind === 'ok' ? peer.host : undefined;
  }
  const dns = await (deps.screenHost ?? discover)(host);
  if (!dns || !/^[a-z0-9.-]+$/i.test(dns)) return;
  // Slot zero is the machine desktop. The viewer still requires its own VNC authentication.
  const url = buildBotWallUrl(dns, [{ kind: 'screen', personaId: 'Browser', label: 'Browser', botNumber: 0 }])!;
  const available = deps.screenAvailable ?? (async (target: string) =>
    (await fetch(target, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(timeout) })).ok);
  if (await available(url)) return url + '&control=1';
}

async function notify(text: string, openUrl: string | undefined, deps: BrowserDoorDeps) {
  if (deps.notify) return deps.notify(text, openUrl);
  const { getUserConfig } = await import('../user-config.js');
  const { sendTelegramReport } = await import('../telegram-report.js');
  return sendTelegramReport(deps.telegram?.config ?? getUserConfig(), text, {
    kind: 'op-report', markdown: false, openUrl, fetchImpl: deps.telegram?.fetchImpl,
  });
}

type Options = { runId?: string; args?: string; host?: string; space?: string; profile?: string; wait: boolean; local?: boolean; json?: boolean; task?: string; instance?: string; cliArgs?: Record<string, unknown>; personText?: string };

const RESERVED_BROWSER_OPTIONS = new Set(['args', 'json', 'host', 'runId', 'local', 'wait', 'task', 'space', 'profile', 'instance']);
const SECRET_BROWSER_PROPERTY = /(?:password|secret|code|token|credential)/i;

type BrowserCliOption = { property: string; flag: string; type: 'string' | 'number' | 'boolean'; description: string };

function kebabName(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/[_\s]+/g, '-').toLowerCase();
}

function browserSchemaProperties(verb: string): Record<string, { type?: unknown; description?: unknown }> {
  const schema = exportBrowserSchema(verb.replace(/-/g, '_'))[0]?.inputSchema as { properties?: Record<string, { type?: unknown; description?: unknown }> } | undefined;
  return schema?.properties ?? {};
}

export function browserCliOptions(verb: string): readonly BrowserCliOption[] {
  return Object.entries(browserSchemaProperties(verb)).flatMap(([property, schema]) => {
    const type = schema.type;
    if (RESERVED_BROWSER_OPTIONS.has(property) || SECRET_BROWSER_PROPERTY.test(`${property} ${String(schema.description ?? '')}`)) return [];
    if (type !== 'string' && type !== 'number' && type !== 'boolean') return [];
    return [{ property, flag: `--${kebabName(property)}`, type, description: typeof schema.description === 'string' ? schema.description : `Browser argument ${property}` }];
  });
}

function optionFlag(property: string): string { return `--${kebabName(property)}`; }

function sameCliValue(a: unknown, b: unknown): boolean {
  return Object.is(a, b) || (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b));
}

export function mergeBrowserCliArgs(toolArgs: Record<string, unknown>, cliArgs: Record<string, unknown>): { ok: true; args: Record<string, unknown> } | { ok: false; output: string } {
  const merged = { ...toolArgs };
  for (const [property, value] of Object.entries(cliArgs)) {
    if (Object.hasOwn(merged, property) && !sameCliValue(merged[property], value)) {
      return { ok: false, output: `Conflicting values for ${optionFlag(property)}: --args and the option disagree.` };
    }
    merged[property] = value;
  }
  return { ok: true, args: merged };
}

export async function executeBrowserDoor(verb: string, options: Options, deps: BrowserDoorDeps): Promise<Reply> {
  const { args = '{}', wait } = options;
  let host = options.host;
  const bad = { ok: false, code: 'bad-request', output: 'Check --args against the schema in --help.' };
  let raw: unknown;
  try { raw = JSON.parse(args === '-' ? readFileSync(0, 'utf8') : args); } catch { return bad; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad;
  const { browserProfile, ...rawToolArgs } = raw as Reply;
  const cliToolArgs = { ...(options.cliArgs ?? {}), ...(options.instance !== undefined ? { instance: options.instance } : {}),
    ...(options.runId !== undefined ? { runId: options.runId } : {}),
    ...(options.space !== undefined ? { spaceMember: options.space } : {}),
    ...(options.profile !== undefined ? { browserProfile: options.profile } : {}) };
  const merged = mergeBrowserCliArgs(rawToolArgs, cliToolArgs);
  if (!merged.ok) return { ok: false, code: 'bad-request', output: merged.output };
  const { browserProfile: mergedBrowserProfile, ...toolArgs } = merged.args;
  const effectiveBrowserProfile = browserProfile ?? mergedBrowserProfile;
  if (options.runId !== undefined) {
    if (!validBrowserActorKey(options.runId) || (toolArgs.runId !== undefined && toolArgs.runId !== options.runId))
      return { ok: false, code: 'invalid-run-id', output: 'Use a valid, consistent browser run ID.' };
    toolArgs.runId = options.runId;
    if (toolArgs.actorId === undefined) toolArgs.actorId = randomUUID();
  }
  const profile = options.profile ?? effectiveBrowserProfile;
  if (profile !== undefined && (typeof profile !== 'string' || !profile.trim())) return bad;
  if (options.profile !== undefined && browserProfile !== undefined && options.profile !== browserProfile) return bad;
  if (options.space !== undefined) {
    if (!options.space.trim() || (toolArgs.spaceMember !== undefined && toolArgs.spaceMember !== options.space)) return bad;
    toolArgs.spaceMember = options.space;
  }
  if (toolArgs.spaceMember !== undefined && (typeof toolArgs.spaceMember !== 'string' || !toolArgs.spaceMember.trim())) return bad;
  // A named box is separate sign-ins, not a workspace of the agent.
  if (profile !== undefined && (toolArgs.spaceMember !== undefined || toolArgs.instance !== undefined)) {
    return { ok: false, code: 'bad-request', output: 'Profile boxes cannot be combined with a desktop space or instance yet.' };
  }
  const checked = validateAndNormalizeToolArgs(verbs.get(verb)!.spec, toolArgs, validation as CodexStrictValidatePolicy);
  if (!checked.ok || !checked.normalizedArgs) return bad;
  const input = checked.normalizedArgs;
  if (verb === 'steps' && deps.allowedBrowserVerbs) {
    const allowed = new Set(deps.allowedBrowserVerbs);
    const steps = (input as { steps?: unknown }).steps;
    if (!Array.isArray(steps) || steps.some(step => !step || typeof step !== 'object' || Array.isArray(step) ||
      typeof (step as { verb?: unknown }).verb !== 'string' || ((step as { verb: string }).verb !== 'read' && !allowed.has((step as { verb: string }).verb)))) {
      return { ok: false, code: 'refused', output: 'This browser surface only permits its listed read verbs in a browser step list.' };
    }
  }
  if ((input.runId !== undefined || input.actorId !== undefined) && !browserRunContext(input)) return bad;
  if (options.local && host !== undefined) return bad;
  if (host === undefined && !options.local) {
    const { fleetHosts, parseBrowserFleetPolicy } = await import('../nexus/worker-registry/browser-fleet.js');
    const selector = parseBrowserFleetPolicy().hostSelector;
    host = fleetHosts(selector, deps.facts?.())[0];
    debug.log('browser.door', 'host-selected', { host: host ?? null, selector, source: 'world-facts' });
  }
  const step = async (name: string, data: Reply): Promise<Reply> => browserPersonTextRoute.run(options.personText ? { text: options.personText, from: 'command' } : undefined, async () => {
    const verifiedMember = deps.verifiedOwner?.();
    const { spaceMember: named, owner: _untrustedOwner, verifiedOwner: _untrustedVerifiedOwner, ...safe } = data;
    // «--space» names a workspace of its own. It never stands for a member, whose tabs and account boxes only that member's own command reaches.
    const caller = named === undefined ? verifiedMember : undefined;
    const spaceMember = named === undefined ? verifiedMember : `workspace:${String(named)}`;
    const trustedData = spaceMember === undefined ? safe : { ...safe, spaceMember };
    if (host !== undefined) {
      const remote = deps.remote ?? (await import('../nexus/worker-registry/browser-fleet-remote.js')).runFleetBrowserVerb;
      try {
        const timeout = name === 'open' ? clamp(handoff.door_remote_open_timeout_ms, 1000, 900000) : clamp(handoff.door_remote_timeout_ms, 1000, 600000);
        return await remote(host, name, { ...trustedData, ...(profile !== undefined ? { browserProfile: profile } : {}) }, timeout, { facts: deps.facts, pullGateway: deps.pullGateway });
      }
      catch (error) {
        if (error instanceof Error && error.message === 'Unavailable browser host')
          return { ok: false, code: 'unknown-host', output: 'This host is not eligible for browser fleet work.' };
        throw error;
      }
    }
    if (profile !== undefined) {
      const { BROWSER_CONTRACT_RUNTIMES } = await import('../tool-runtime/browser-contract-runtimes.js');
      return BROWSER_CONTRACT_RUNTIMES.find(rt => rt.id === 'browser_act')!.run(
        { ...trustedData, action: name, profile }, { surface: 'tui', ...(verifiedMember ? { verifiedOwner: { id: verifiedMember } } : {}) });
    }
    return verbs.get(name)!.run(trustedData, {
      surface: 'tui',
      ...(caller ? { verifiedOwner: { id: caller } } : {}),
      ...(deps.allowedBrowserVerbs ? { allowedBrowserVerbs: deps.allowedBrowserVerbs } : {}),
    });
  });
  if (host === undefined && profile === undefined && input.instance === undefined) {
    try { input.instance = selectDesktopBrowserInstance(); }
    catch { return step(verb, input); } // Preserve the runtime's discovery errors.
  }
  if (options.task !== undefined) {
    try { taskName(options.task); } catch { return { ok: false, code: 'invalid-task' }; }
  }
  const first = await step(verb, input);
  if (verb === 'open' && options.task !== undefined && first.ok === true) {
    try {
      if (typeof first.url !== 'string') throw new Error('Missing visited URL');
      browserTaskHistory(deps.historyRoot).remember(options.task, first.url);
      first.memory = { ok: true, scope: 'device-local' };
      debug.log('browser.memory', 'visit-saved', { scope: 'device-local' });
    } catch {
      debug.log('browser.memory', 'visit-save-failed', {});
      first.memory = { ok: false, next: 'Visit succeeded but could not be remembered. Check local storage and retry open --task.' };
      first.output = String(first.output ?? '') + '\n' + (first.memory as Reply).next;
    }
  }
  // «A sign-in is needed» is not ok, and it still waits for the person.
  if ((first.ok !== true && first.code !== 'login-required') || mode(first) !== 'handed-off' || verb === 'state') return first;
  let instance = input.instance ?? first.instance;
  // A box in the built-in browser names no app: the one that answered is the one to wait for.
  if (instance === undefined && host === undefined && first.body === 'desktop') {
    try { instance = selectDesktopBrowserInstance(); } catch { /* no single app: reported as missing-instance below */ }
  }
  if (!wait || first.alreadyPending === true) return { ...first, instance };
  const fail = (error: Reply): Reply => ({ ...first, instance, ...error, ok: false, handoffResult: first });
  if (typeof instance !== 'string') return fail({ code: 'missing-instance' });
  try {
    const screen = await liveScreen(host, deps).catch(() => undefined);
    const reason = (first.handoff as { reason?: unknown }).reason;
    const { prompt, locale, note } = first.handoff as { prompt?: unknown; locale?: unknown; note?: unknown };
    const language = locale === 'ko' || locale === 'ja' || locale === 'zh' ? locale : 'en';
    const messages = {
      en: ['Elanous Browser · Human action required', 'Open the live desktop, complete the browser step, then press Done.', 'Live view unavailable. Go to the desktop, complete the browser step, then press Done.'],
      ko: ['Elanous Browser · 직접 조작이 필요합니다', '실시간 데스크톱을 열어 브라우저 단계를 마친 뒤 완료를 누르세요.', '실시간 화면을 볼 수 없습니다. 데스크톱에서 브라우저 단계를 마친 뒤 완료를 누르세요.'],
      ja: ['Elanous Browser · ご本人の操作が必要です', 'ライブデスクトップを開き、ブラウザの操作を終えてから「完了」を押してください。', 'ライブ画面を表示できません。デスクトップでブラウザの操作を終えてから「完了」を押してください。'],
      zh: ['Elanous Browser · 需要您亲自操作', '打开实时桌面，完成浏览器操作后按“完成”。', '无法查看实时画面。请在桌面完成浏览器操作后按“完成”。'],
    } as const;
    // The desktop prompt may include the private handoff note; never forward it to Telegram.
    const explanation = !note && typeof prompt === 'string' && prompt ? prompt
      : reason === 'conditional-access' ? getMessages().browserConditionalAccess : '';
    const card = [messages[language][0], messages[language][screen ? 1 : 2], explanation].filter(Boolean).join('\n');
    if (!await notify(card, screen, deps).catch(() => false)) return fail({ code: 'notification-failed' });
    const target = { instance, ...(input.spaceMember !== undefined ? { spaceMember: input.spaceMember } : {}),
      ...(input.runId ? { runId: input.runId, actorId: input.actorId } : {}) };
    const space = (first.handoff as { space?: string }).space;
    const deadline = Date.now() + clamp(handoff.door_wait_ms, 1000, 3600000);
    while (Date.now() < deadline) {
      const state = await step('state', target);
      if (state.ok !== true) return fail(state);
      if (Date.now() >= deadline) break;
      if (state.handoffId !== first.handoffId || (state.handoff as { space?: string })?.space !== space)
        return fail({ code: 'handoff-interrupted' });
      if (mode(state) === 'returned') {
        const takeover = await step('takeover', { ...target, ...(first.handoffId ? { handoffId: first.handoffId } : {}) });
        return takeover.ok === true ? takeover : fail(takeover);
      }
      if (mode(state) !== 'handed-off') return fail({ code: 'handoff-interrupted' });
      // Space handoff state polls while the human completes the browser step.
      await delay(clamp(handoff.door_poll_ms, 250, 10000));
    }
    return fail({ code: 'handoff-timeout' });
  } catch { return fail({ code: 'browser-unavailable' }); }
}

// The pull worker terminates routing exactly like browser --local --no-wait.
export async function runLocalBrowserStep(step: unknown): Promise<Reply> {
  if (!step || typeof step !== 'object' || !('verb' in step) || typeof step.verb !== 'string' ||
      !verbs.has(step.verb) || !('args' in step)) return { ok: false, code: 'bad-request' };
  return executeBrowserDoor(step.verb, { local: true, wait: false, args: JSON.stringify(step.args) }, {})
    .catch(() => ({ ok: false, code: 'browser-unavailable' }));
}

export function registerDesktopVerbs(browser: Command, log: (s: string) => void, exit: (n: number) => void, deps: BrowserDoorDeps) {
  const jobs = browser.command('jobs').description('Measure synthetic browser jobs without using personal tabs');
  jobs.command('run').option('--body <body>', 'elanous or aside', 'elanous').option('--job <id>', 'Run one job')
    .action(async (options: { body: string; job?: string }) => {
      try {
        const { runBrowserJobs, saveBrowserJobRows } = await import('../browser-contract/jobs-runner.js');
        const { browserJobsLimits, createElanousJobsAdapter } = await import('../browser-contract/jobs-adapter.js');
        const { BROWSER_JOBS } = await import('../browser-contract/jobs.js');
        if (options.body !== 'elanous' && options.body !== 'aside') throw new Error('Body must be elanous or aside.');
        if (options.job && !BROWSER_JOBS.some(j => j.id === options.job)) throw new Error('Unknown browser job.');
        const root = deps.jobsRoot ?? (await import('node:path')).join((await import('../elanous-config-dir.js')).getElanousConfigDir(), 'browser-jobs');
        const owner = deps.verifiedOwner?.() ?? 'agent';
        const adapter = deps.jobsAdapter?.(options.body) ?? (options.body === 'elanous'
          ? createElanousJobsAdapter({ owner, configDir: deps.jobsProfileRoot, door: browserJobsDoor(deps, owner) })
          : { unavailableReason: 'Aside is not configured for isolated benchmark jobs.', async createBox() { return null; } });
        const rows = await runBrowserJobs({ body: options.body, job: options.job as import('../browser-contract/jobs.js').JobId | undefined, adapter, limitMs: browserJobsLimits.jobMs, cleanupLimitMs: browserJobsLimits.cleanupMs });
        await saveBrowserJobRows(root, rows);
        for (const row of rows) log(`${row.job} | ${row.status} | ${row.timeMs}ms | ${row.steps} steps | ${row.asks} asks | ${row.reason}`);
      } catch (error) { log(error instanceof Error ? error.message : 'Browser jobs unavailable.'); exit(1); }
    });
  jobs.command('show').description('Show latest measurements side by side').action(async () => {
    try {
      const { formatBrowserJobTable, loadBrowserJobRows } = await import('../browser-contract/jobs-runner.js');
      const root = deps.jobsRoot ?? (await import('node:path')).join((await import('../elanous-config-dir.js')).getElanousConfigDir(), 'browser-jobs');
      log(formatBrowserJobTable(await loadBrowserJobRows(root)));
    } catch { log('Browser job results unavailable.'); exit(1); }
  });
  jobs.command('moved')
    .description('Show why browser jobs continued in Aside, newest reason first')
    .option('--json', 'Print the grouped reasons as JSON')
    .action(async (options: { json?: boolean }) => {
      try {
        const { getElanousConfigDir } = await import('../elanous-config-dir.js');
        const { summarizeMovedJobs } = await import('../browser-world/moved-jobs.js');
        const rows = summarizeMovedJobs(deps.movedJobsRoot ?? getElanousConfigDir());
        log(options.json ? JSON.stringify(rows) : rows.length
          ? rows.map(row => `${row.reason} · ${row.count} · ${row.newest}`).join('\n')
          : 'No browser jobs moved to Aside.');
      } catch {
        log('Could not read moved browser jobs.');
        exit(1);
      }
    });
  jobs.command('compare <results>')
    .description('Show Elanous and Aside browser job results side by side')
    .option('--json', 'Print the comparison table as JSON')
    .action(async (file: string, options: { json?: boolean }) => {
      try {
        const { compareTenJobsBesideAside } = await import('../browser-world/ten-jobs-compare.js');
        const report = compareTenJobsBesideAside(JSON.parse(readFileSync(file, 'utf8')));
        log(options.json ? JSON.stringify(report) : report.table);
      } catch (error) {
        const output = error instanceof Error ? error.message : 'Could not build browser jobs comparison table.';
        log(options.json ? JSON.stringify({ ok: false, code: 'invalid-compare-input', output }) : output);
        exit(1);
      }
    });
  browser.command('recall <task>').description('Recall sites visited for a task on this device (literal task-name search)')
    .option('--json', 'Print matching visits as JSON')
    .action((task: string, options: { json?: boolean }) => {
      try {
        const visits = browserTaskHistory(deps.historyRoot).recall(task);
        debug.log('browser.memory', 'recall', { matches: visits.length });
        log(options.json ? JSON.stringify({ ok: true, visits }) : visits.length
          ? visits.map(v => `${v.task} · ${v.site} · ${v.visitedAt}`).join('\n')
          : 'No matching visits on this device. Use browser open --task <work> to remember a visit.');
      } catch {
        const error = { ok: false, code: 'recall-unavailable', output: 'Recall unavailable. Check the task and local browser memory storage.' };
        log(options.json ? JSON.stringify(error) : error.output);
        exit(1);
      }
    });
  browser.command('form-site [url] [form]').description('Save which page is an office form (approval, board or attendance), so a browser task can fill it in. Without a page: list them')
    .option('--field <name=selector...>', 'Where a field is on the page, when it is not named after the field')
    .option('--remove', 'Forget this page')
    .action(async (url: string | undefined, form: string | undefined, options: { field?: string[]; remove?: boolean }) => {
      try {
        const { officeSites, saveOfficeSite } = await import('../browser-shared/office-webapp-pack.js');
        const root = deps.formRoot ?? (await import('../elanous-config-dir.js')).getElanousConfigDir();
        if (!url) { log(JSON.stringify(officeSites(root))); return; }
        if (!options.remove && !form) throw new Error('Name the form: approval, board or attendance.');
        const fields = Object.fromEntries((options.field ?? []).map(pair => { const at = pair.indexOf('='); return [pair.slice(0, Math.max(at, 0)), pair.slice(at + 1)]; }));
        const page = saveOfficeSite(root, url, options.remove ? null : form!, fields);
        log(options.remove ? `Forgot ${page}` : `Saved ${page} as the ${form} form.`);
      } catch (error) {
        log(error instanceof Error ? error.message : 'The page could not be saved.');
        exit(1);
      }
    });
  browser.option('--space <name>', 'Reuse a named agent workspace in the desktop browser')
    .option('--profile <box>', 'Use an isolated profile box through the existing browser contract (the built-in browser first; cannot combine with --space)');
  browser.hook('preAction', (_parent, command) => {
    const options = command.optsWithGlobals<Options>();
    if ((options.space !== undefined || options.profile !== undefined) && !verbs.has(command.name()) && command.name() !== 'run') {
      command.error('--space and --profile apply only to browser tool verbs and run.');
    }
  });
  registerRemoteSupport(browser, log, exit, deps.support);
  for (const name of DESKTOP_BROWSER_TOOL_NAMES) {
    const spec = verbs.get(name.slice('desktop_browser_'.length))?.spec;
    if (spec?.name !== name || spec.parameters?.type !== 'object' || !spec.parameters.properties)
      throw new Error('Invalid browser verb schema for ' + name);
  }
  browser.command('schema [verb]').description('Export browser tool descriptions and JSON argument schemas for CLI, MCP and SDK clients')
    .allowExcessArguments(false)
    .action((verb?: string) => {
      try { log(JSON.stringify(exportBrowserSchema(verb), null, 2)); }
      catch (error) { log((error as Error).message); exit(1); }
    });
  browser.command('devices').description('Discover tailnet devices and eligible remote browser hosts')
    .option('--json', 'Print discovered devices as JSON')
    .action(async (options: { json?: boolean }) => {
      try {
        const devices = await discoverTailnetDevices(deps.tailnetDiscovery);
        log(options.json ? JSON.stringify({ ok: true, devices }) : devices.length
          ? devices.map(d => `${d.name} | ${d.host ? `--host ${d.host}` : 'Not eligible for browser work'}`).join('\n')
          : 'No tailnet devices discovered.');
      } catch (error) {
        const output = error instanceof Error ? error.message : 'Tailnet discovery unavailable.';
        log(options.json ? JSON.stringify({ ok: false, code: 'discovery-unavailable', output }) : output);
        exit(1);
      }
    });
  browser.command('parity <cases>')
    .description('Execute browser cases on a fleet host; print every result and automatic failure cells as JSON')
    .requiredOption('--host <host>', 'Target host from fleet facts (use the Windows host for Windows parity)')
    .action(async (file: string, options: { host: string }) => {
      try {
        const { browserParitySweep } = await import('./browser-parity.js');
        const cases = JSON.parse(readFileSync(file, 'utf8'));
        const report = await browserParitySweep(options.host, cases, (verb, args) =>
          executeBrowserDoor(verb, { host: options.host, args: JSON.stringify(args), wait: false }, deps));
        log(JSON.stringify(report));
        if (!report.ok) exit(1);
      } catch {
        log(JSON.stringify({ ok: false, code: 'invalid-parity-cases' }));
        exit(1);
      }
    });
  browser.command('print-read')
    .description('Save the current browser page as one PDF, read its text, and record both recipe steps.')
    .option('--instance <id>', 'Desktop instance')
    .option('--page-ranges <ranges>', 'Pages to print, for example 1-3,5')
    .action(async (options: { instance?: string; pageRanges?: string }) => {
      const { runBrowserPdfRecipe } = await import('../browser-world/pdf-recipe.js');
      const result = await runBrowserPdfRecipe(options);
      log(JSON.stringify(result));
      if (!result.ok) exit(1);
    });
  browser.command('recipe-market <action> <name>')
    .description('Publish or install an internal web recipe; installation never runs or replaces a recipe')
    .requiredOption('--market-dir <dir>', 'Internal recipe market directory')
    .requiredOption('--revision <number>', 'Published recipe revision')
    .option('--trust <keyId:publicKey>', 'Reviewed publisher key required for installation')
    .action(async (action, name, options) => {
      try {
        const { browserRecipeMarket } = await import('../market/browser-recipe.js');
        log(JSON.stringify(await browserRecipeMarket(action, name, options, deps.demo)));
      } catch {
        log('Recipe market operation failed. Check the release, publisher trust key and existing recipe; nothing is overwritten.');
        exit(1);
      }
    });
  browser.command('demo <action> <name>')
    .description('Record, repeat, correct, diff, share or import a single-page recipe in the open agent tab. Use data-el buttons and text fields, then press Done. Pipe JSON keyed by data-el into repeat.')
    .option('--org <id>', 'Organization to share with or import from')
    .option('--digest <sha256>', 'Exact shared revision to import; returned by share')
    .option('--instance <id>', 'Desktop instance')
    .option('--companion-tab <id>', 'Repeat in a tab shared by the Elanous extension in Chrome, Edge or Whale')
    .option('--revision <number>', 'Saved revision to view with diff; defaults to the latest')
    .option('--json', 'Print the diff view as JSON')
    .option('--step <number>', 'One-based step to correct; omit to detect one changed target from a complete demonstration')
    .option('--sheet', 'Repeat once per sheet row: pipe a JSON array of objects keyed by data-el; stop on failure')
    .option('--fleet', 'Distribute sheet rows in parallel across eligible browser fleet hosts')
    .action(async (action, name, options) => {
      try {
        const { browserDemo } = await import('./browser-demo.js');
        const fleetDeps = options.fleet ? {
          fleetHosts: deps.demo?.fleetHosts ?? (async () => {
            const { fleetHosts, parseBrowserFleetPolicy } = await import('../nexus/worker-registry/browser-fleet.js');
            return fleetHosts(parseBrowserFleetPolicy().hostSelector, deps.facts?.());
          }),
          sendHost: deps.demo?.sendHost ?? (async (host: string, tool: string, args: Record<string, unknown>) => {
            const remote = deps.remote ?? (await import('../nexus/worker-registry/browser-fleet-remote.js')).runFleetBrowserVerb;
            const verb = tool.startsWith('desktop_browser_') ? tool.slice('desktop_browser_'.length) : tool;
            const timeout = clamp(handoff.door_remote_timeout_ms, 1000, 600000);
            return remote(host, verb, args, timeout, { facts: deps.facts, pullGateway: deps.pullGateway });
          }),
        } : {};
        const demoDeps = deps.demo || options.fleet ? { ...deps.demo, ...fleetDeps } : undefined;
        const result = await browserDemo(action, name, options, demoDeps);
        log(action === 'diff' && !options.json && typeof result.text === 'string' ? result.text : JSON.stringify(result));
      } catch (error) {
        log(error instanceof Error && error.constructor === Error ? error.message : 'Recipe unavailable. Check the desktop, recipe and input.');
        exit(1);
      }
    });
  browser.command('run <script>').allowExcessArguments(false)
    .description('Run a trusted local TypeScript body (or - for stdin). Await browser.<verb>(args); stops on failure. Runs with your CLI permissions.')
    .option('--host <host>', 'Run on a host eligible for browser fleet work')
    .option('--instance <id>', 'Pin the desktop instance for every action')
    .option('--space <name>', 'Reuse a named agent workspace in the desktop browser')
    .option('--run-id <id>', 'Group all script step receipts under this browser run ID')
    .option('--json', 'Print the complete script results as JSON')
    .option('--no-wait', 'Stop at a pending handoff without waiting for Done')
    .addHelpText('after', '\nExample script: await browser.open({url: "https://example.org"}); await browser.snapshot();')
    .action(async (path: string, _options: Options, command: Command) => {
      const options = command.optsWithGlobals<Options>();
      if (options.runId !== undefined && !validBrowserActorKey(options.runId)) {
        log(JSON.stringify({ ok: false, code: 'invalid-run-id', results: [] }));
        exit(1);
        return;
      }
      const { runBrowserScript } = await import('./browser-script.js');
      let instance = options.instance;
      if (!instance && options.host === undefined) {
        try { instance = selectDesktopBrowserInstance(); } catch { /* Runtime reports discovery failure. */ }
      }
      const result = await runBrowserScript(path, verbs.keys(), (verb, args) =>
        executeBrowserDoor(verb, { ...options, args: JSON.stringify(args) }, deps), instance, options.runId, { afterMs: browserStepsPolicy().waitingNoticeMs, say: sayWaiting });
      log(JSON.stringify(result));
      if (!result.ok) exit(1);
    });
  for (const [verb, { spec }] of verbs) {
    const command = browser.command(verb === 'open' ? 'open [address]' : verb).description(spec.description).allowExcessArguments(false)
      .configureHelp({ showGlobalOptions: true })
      .option('--args <json>', 'Tool arguments as JSON, or - for stdin')
      .option('--json', 'Print the complete runtime result as JSON')
      .option('--host <host>', 'Run on an eligible host (default: world browser/health tags, then local discovery)')
      .option('--run-id <id>', 'Group step receipts under this browser run ID')
      .option('--local', 'Run on this machine without fleet selection')
      .option('--no-wait', 'Leave a handoff pending without sending Telegram or waiting for Done')
      .addHelpText('after', () => '\nArguments\n' + JSON.stringify(exportBrowserSchema(verb)[0]!.inputSchema, null, 2));
    command.option('--instance <id>', 'Desktop discovery file name (when more than one desktop app is running)');
    for (const option of browserCliOptions(verb)) {
      const syntax = option.type === 'boolean' ? option.flag : `${option.flag} <${option.type}>`;
      if (option.type === 'number') command.option(syntax, option.description, (value: string) => Number(value));
      else command.option(syntax, option.description);
    }
    if (verb === 'open') command.option('--task <work>', 'Remember this successful visit for a task on this device (site only)');
    command.action(async (...invocation: unknown[]) => {
        const invoked = invocation[invocation.length - 1] as Command;
        const address = verb === 'open' && typeof invocation[0] === 'string' ? invocation[0] : undefined;
        const options = invoked.optsWithGlobals<Options>();
        await deps.openLog?.().catch(() => undefined);
        const cliArgs = Object.fromEntries(browserCliOptions(verb).flatMap(option => {
          const value = (options as unknown as Record<string, unknown>)[option.property];
          return value === undefined ? [] : [[option.property, value]];
        }));
        // The address and --url are the same argument: two different ones are refused like a conflict with --args.
        const twoAddresses = address !== undefined && cliArgs.url !== undefined && cliArgs.url !== address;
        if (address !== undefined) cliArgs.url = address;
        const result: Reply = twoAddresses ? { ok: false, code: 'bad-request', output: 'Conflicting values for --url: the address and the option disagree.' } : await sayWhileWaiting(verb, browserStepsPolicy().waitingNoticeMs, sayWaiting, () => executeBrowserDoor(verb, { ...options, cliArgs, personText: address ?? options.args }, deps)).catch(() => ({ ok: false, code: 'browser-unavailable' }));
        log(options.json ? JSON.stringify(result) : String(result.output ?? result.code ?? JSON.stringify(result)));
        if (result.ok !== true) exit(1);
      });
  }
  const collectKnownCommands = (): ReadonlySet<string> => {
    const known = new Set<string>(KNOWN_BROWSER_COMMANDS);
    for (const c of browser.commands) known.add(`browser ${c.name()}`);
    return known;
  };
  browser.command('abilities')
    .description('Show Aside abilities alongside Elanous equivalents and their sealed scene status')
    .option('--json', 'Print the ability table as JSON')
    .action((options: { json?: boolean }) => {
      const rows = evaluateAsideAbilities({
        policyPath: deps.asidePolicyPath,
        expectRoot: deps.expectRoot,
        knownCommands: collectKnownCommands(),
      });
      if (options.json) {
        log(JSON.stringify({ ok: true, abilities: rows }));
        return;
      }
      log(`${doorLabel('abilities.title')}\n${renderAsideAbilityTable(rows)}`);
    });
  browser.command('private [address]')
    .description('Open an ephemeral private browser window leaving no cookie, history, or saved sign-in behind')
    .option('--url <url>', 'Address to open in the private window')
    .option('--json', 'Print the result as JSON')
    .option('--host <host>', 'Run on an eligible host')
    .option('--instance <id>', 'Pin the desktop instance')
    .option('--local', 'Run on this machine without fleet selection')
    .option('--no-wait', 'Leave a handoff pending without waiting for Done')
    .action(async (address: string | undefined, _options: Options, command: Command) => {
      const options = command.optsWithGlobals<Options & { url?: string }>();
      const targetUrl = address ?? options.url ?? 'about:blank';
      // The app's open door has no private window yet: it would open the page in the ordinary window and keep its history.
      // Nothing is opened until the app itself answers with a private window (12-27).
      const result: Reply = deps.privateWindow
        ? await deps.privateWindow(targetUrl, options)
        : { ok: false, code: 'private-window-not-connected', output: doorLabel('private.notYet') };
      const output = result.ok === true
        ? { ...result, private: true }
        : result;
      log(options.json ? JSON.stringify(output) : String(output.output ?? (output.ok === true ? doorLabel('private.opened') : output.code ?? 'browser-unavailable')));
      if (output.ok !== true) exit(1);
    });
  browser.command('task <actionOrPrompt> [rest...]')
    .description('Run a browser task from one sentence, or steer, queue, stop, resume, or check status of a running task')
    .option('--json', 'Print the task result as JSON')
    .option('--space <name>', 'Reuse a named agent workspace in the desktop browser')
    .option('--host <host>', 'Run on an eligible host')
    .option('--instance <id>', 'Pin the desktop instance')
    .option('--run-id <id>', 'Group task receipts under this browser run ID')
    .action((actionOrPrompt: string, rest: string[] | undefined, _options: Options, command: Command) => {
      const options = command.optsWithGlobals<Options>();
      const root = deps.taskRoot ?? deps.historyRoot;
      if (!root) { // the list is only written, nothing in the product runs it yet: never say «started»
        log(options.json ? JSON.stringify({ ok: false, code: 'browser-task-not-connected', output: doorLabel('task.notYet') }) : doorLabel('task.notYet'));
        exit(1);
        return;
      }
      const ctrl = browserTaskControl(root, deps.asidePolicyPath);
      const args = rest ?? [];
      try {
        let payload: Reply;
        let labelKey: keyof typeof BROWSER_DOOR_LABELS.en;
        if (actionOrPrompt === 'steer') {
          const [taskId, ...words] = args;
          if (!taskId || words.length === 0) throw new Error('Usage: browser task steer <taskId> <instruction>');
          const record = ctrl.steer(taskId, words.join(' '));
          payload = { ok: true, action: 'steer', ...record };
          labelKey = 'task.steered';
        } else if (actionOrPrompt === 'queue') {
          const [taskId, ...words] = args;
          if (!taskId || words.length === 0) throw new Error('Usage: browser task queue <taskId> <instruction>');
          const record = ctrl.queue(taskId, words.join(' '));
          payload = { ok: true, action: 'queue', ...record };
          labelKey = 'task.queued';
        } else if (actionOrPrompt === 'stop') {
          const [taskId] = args;
          if (!taskId) throw new Error('Usage: browser task stop <taskId>');
          const record = ctrl.stop(taskId);
          payload = { ok: true, action: 'stop', ...record };
          labelKey = 'task.stopped';
        } else if (actionOrPrompt === 'resume') {
          const [taskId] = args;
          if (!taskId) throw new Error('Usage: browser task resume <taskId>');
          const record = ctrl.resume(taskId);
          payload = { ok: true, action: 'resume', ...record };
          labelKey = 'task.resumed';
        } else if (actionOrPrompt === 'status') {
          const [taskId] = args;
          const result = ctrl.status(taskId);
          payload = Array.isArray(result) ? { ok: true, action: 'status', tasks: result } : { ok: true, action: 'status', ...result };
          labelKey = 'task.status';
        } else {
          const prompt = actionOrPrompt === 'start' ? args.join(' ') : [actionOrPrompt, ...args].join(' ');
          const record = ctrl.start(prompt);
          payload = { ok: true, action: 'start', ...record };
          labelKey = 'task.started';
        }
        log(options.json ? JSON.stringify(payload) : `${doorLabel(labelKey)}: ${String(payload.taskId ?? '')} (${String(payload.status ?? '')})`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log(options.json ? JSON.stringify({ ok: false, code: 'task-error', error: message }) : message);
        exit(1);
      }
    });
  if (deps.asidePolicyPath) {
    evaluateAsideAbilities({
      policyPath: deps.asidePolicyPath,
      expectRoot: deps.expectRoot,
      knownCommands: collectKnownCommands(),
    });
  }
  const registeredCommands = new Set(browser.commands.map(c => c.name()));
  validateAsideAbilityRows(deps.asideAbilities ?? ASIDE_ABILITY_ROWS, registeredCommands);
}
