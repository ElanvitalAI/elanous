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
import { DESKTOP_BROWSER_RUNTIMES, exportBrowserSchema, selectDesktopBrowserInstance } from '../tool-runtime/desktop-browser-runtimes.js';
import type { runFleetBrowserVerb } from '../nexus/worker-registry/browser-fleet-remote.js';

import { debug } from '../debug/log.js';
import type { ResourceFacts } from '../kit/resource-facts/types.js';

type Reply = Record<string, unknown>;
export interface BrowserDoorDeps {
  tailnetDiscovery?: TailnetDiscoveryDeps;
  historyRoot?: string;
  formRoot?: string;
  support?: RemoteSupportDeps;
  facts?: () => ResourceFacts;
  demo?: import('./browser-demo.js').DemoDeps;
  screenHost?: (host?: string) => Promise<string | undefined>;
  screenAvailable?: (url: string) => Promise<boolean>;
  telegram?: { config: import('../user-config/types.js').UserConfig; fetchImpl: typeof fetch };
  notify?: (text: string, openUrl?: string) => Promise<boolean>;
  remote?: typeof runFleetBrowserVerb;
  pullGateway?: typeof import('../kit/compute-grant/spot-hq.js').hqGateway;
}
const { handoff } = policy as { handoff: Record<string, number> };
const clamp = (ms: number, min: number, max: number) => Number.isFinite(ms) ? Math.max(min, Math.min(max, ms)) : min;
const verbs = new Map(DESKTOP_BROWSER_RUNTIMES.map(rt => [rt.id.slice('desktop_browser_'.length), rt]));
const mode = (reply: Reply) => (reply.handoff as { mode?: string } | undefined)?.mode;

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

type Options = { runId?: string; args: string; host?: string; space?: string; profile?: string; wait: boolean; local?: boolean; json?: boolean; task?: string };

export async function executeBrowserDoor(verb: string, options: Options, deps: BrowserDoorDeps): Promise<Reply> {
  const { args, wait } = options;
  let host = options.host;
  const bad = { ok: false, code: 'bad-request', output: 'Check --args against the schema in --help.' };
  let raw: unknown;
  try { raw = JSON.parse(args === '-' ? readFileSync(0, 'utf8') : args); } catch { return bad; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad;
  const { browserProfile, ...toolArgs } = raw as Reply;
  if (options.runId !== undefined) {
    if (!validBrowserActorKey(options.runId) || (toolArgs.runId !== undefined && toolArgs.runId !== options.runId))
      return { ok: false, code: 'invalid-run-id', output: 'Use a valid, consistent browser run ID.' };
    toolArgs.runId = options.runId;
    if (toolArgs.actorId === undefined) toolArgs.actorId = randomUUID();
  }
  const profile = options.profile ?? browserProfile;
  if (profile !== undefined && (typeof profile !== 'string' || !profile.trim())) return bad;
  if (options.profile !== undefined && browserProfile !== undefined && options.profile !== browserProfile) return bad;
  if (options.space !== undefined) {
    if (!options.space.trim() || (toolArgs.spaceMember !== undefined && toolArgs.spaceMember !== options.space)) return bad;
    toolArgs.spaceMember = options.space;
  }
  if (toolArgs.spaceMember !== undefined && (typeof toolArgs.spaceMember !== 'string' || !toolArgs.spaceMember.trim())) return bad;
  // The existing profile body is an isolated Aside box, not a desktop space.
  if (profile !== undefined && (toolArgs.spaceMember !== undefined || toolArgs.instance !== undefined)) {
    return { ok: false, code: 'bad-request', output: 'Profile boxes cannot be combined with a desktop space or instance yet.' };
  }
  const checked = validateAndNormalizeToolArgs(verbs.get(verb)!.spec, toolArgs, validation as CodexStrictValidatePolicy);
  if (!checked.ok || !checked.normalizedArgs) return bad;
  const input = checked.normalizedArgs;
  if ((input.runId !== undefined || input.actorId !== undefined) && !browserRunContext(input)) return bad;
  if (options.local && host !== undefined) return bad;
  if (host === undefined && !options.local) {
    const { fleetHosts, parseBrowserFleetPolicy } = await import('../nexus/worker-registry/browser-fleet.js');
    const selector = parseBrowserFleetPolicy().hostSelector;
    host = fleetHosts(selector, deps.facts?.())[0];
    debug.log('browser.door', 'host-selected', { host: host ?? null, selector, source: 'world-facts' });
  }
  const step = async (name: string, data: Reply): Promise<Reply> => {
    if (host !== undefined) {
      const remote = deps.remote ?? (await import('../nexus/worker-registry/browser-fleet-remote.js')).runFleetBrowserVerb;
      const payload = { ...data, ...(profile !== undefined ? { browserProfile: profile } : {}) };
      try {
        const timeout = clamp(handoff.door_remote_timeout_ms, 1000, 600000);
        return await remote(host, name, payload, timeout, { facts: deps.facts, pullGateway: deps.pullGateway });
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
        { ...data, action: name, profile }, { surface: 'tui' });
    }
    return verbs.get(name)!.run(data, { surface: 'tui' });
  };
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
  if (first.ok !== true || mode(first) !== 'handed-off' || verb === 'state') return first;
  const instance = input.instance ?? first.instance;
  if (!wait || first.alreadyPending === true) return { ...first, instance };
  if (typeof instance !== 'string') return { ok: false, code: 'missing-instance' };
  const screen = await liveScreen(host, deps).catch(() => undefined);
  const reason = (first.handoff as { reason?: unknown }).reason;
  const explanation = reason === 'conditional-access' ? getMessages().browserConditionalAccess : '';
  const card = 'Elanous Browser · Human action required\n' +
    (screen ? 'Open the live desktop' : 'Live view unavailable. Go to the desktop') +
    ', complete the browser step, then press Done.' + (explanation ? '\n' + explanation : '');
  if (!await notify(card, screen, deps).catch(() => false)) return { ok: false, code: 'notification-failed' };
  const target = { instance, ...(input.spaceMember !== undefined ? { spaceMember: input.spaceMember } : {}),
    ...(input.runId ? { runId: input.runId, actorId: input.actorId } : {}) };
  const space = (first.handoff as { space?: string }).space;
  const deadline = Date.now() + clamp(handoff.door_wait_ms, 1000, 3600000);
  while (Date.now() < deadline) {
    const state = await step('state', target);
    if (state.ok !== true) return state;
    if (Date.now() >= deadline) break;
    if (state.handoffId !== first.handoffId || (state.handoff as { space?: string })?.space !== space)
      return { ok: false, code: 'handoff-interrupted' };
    if (mode(state) === 'returned') {
      return step('takeover', { ...target, ...(first.handoffId ? { handoffId: first.handoffId } : {}) });
    }
    if (mode(state) !== 'handed-off') return { ok: false, code: 'handoff-interrupted' };
    await delay(clamp(handoff.door_poll_ms, 250, 10000));
  }
  return { ok: false, code: 'handoff-timeout' };
}

// The pull worker terminates routing exactly like browser --local --no-wait.
export async function runLocalBrowserStep(step: unknown): Promise<Reply> {
  if (!step || typeof step !== 'object' || !('verb' in step) || typeof step.verb !== 'string' ||
      !verbs.has(step.verb) || !('args' in step)) return { ok: false, code: 'bad-request' };
  return executeBrowserDoor(step.verb, { local: true, wait: false, args: JSON.stringify(step.args) }, {})
    .catch(() => ({ ok: false, code: 'browser-unavailable' }));
}

export function registerDesktopVerbs(browser: Command, log: (s: string) => void, exit: (n: number) => void, deps: BrowserDoorDeps) {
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
    .option('--profile <box>', 'Use an isolated profile box through the existing browser contract (currently Aside open only; cannot combine with --space)');
  browser.hook('preAction', (_parent, command) => {
    const options = command.optsWithGlobals<Options>();
    if ((options.space !== undefined || options.profile !== undefined) && !verbs.has(command.name())) {
      command.error('--space and --profile apply only to browser tool verbs.');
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
    .option('--run-id <id>', 'Group all script step receipts under this browser run ID')
    .option('--json', 'Print the complete script results as JSON')
    .option('--no-wait', 'Stop at a pending handoff without waiting for Done')
    .addHelpText('after', '\nExample script: await browser.open({url: "https://example.org"}); await browser.snapshot();')
    .action(async (path: string, options: Options & { instance?: string }) => {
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
        executeBrowserDoor(verb, { ...options, args: JSON.stringify(args) }, deps), instance, options.runId);
      log(JSON.stringify(result));
      if (!result.ok) exit(1);
    });
  for (const [verb, { spec }] of verbs) {
    const command = browser.command(verb).description(spec.description).allowExcessArguments(false)
      .configureHelp({ showGlobalOptions: true })
      .option('--args <json>', 'Tool arguments as JSON, or - for stdin', '{}')
      .option('--json', 'Print the complete runtime result as JSON')
      .option('--host <host>', 'Run on an eligible host (default: world browser/health tags, then local discovery)')
      .option('--run-id <id>', 'Group step receipts under this browser run ID')
      .option('--local', 'Run on this machine without fleet selection')
      .option('--no-wait', 'Leave a handoff pending without sending Telegram or waiting for Done')
      .addHelpText('after', () => '\nArguments\n' + JSON.stringify(exportBrowserSchema(verb)[0]!.inputSchema, null, 2));
    if (verb === 'open') command.option('--task <work>', 'Remember this successful visit for a task on this device (site only)');
    command.action(async (_options: Options, invoked: Command) => {
        const options = invoked.optsWithGlobals<Options>();
        const result: Reply = await executeBrowserDoor(verb, options, deps).catch(() => ({ ok: false, code: 'browser-unavailable' }));
        log(options.json ? JSON.stringify(result) : String(result.output ?? result.code ?? JSON.stringify(result)));
        if (result.ok !== true) exit(1);
      });
  }
}
