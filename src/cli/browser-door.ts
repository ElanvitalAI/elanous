import { browserRunContext } from '../browser-world/receipts.js';
import { DESKTOP_BROWSER_TOOL_NAMES } from '../tool-runtime/desktop-browser-catalog.js';
import { buildBotWallUrl, resolveTailnetHost } from '../bots/screen-url.js';
import type { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import policy from '../../graphs/policies/desktop-browser-policy.js';
import validation from '../../graphs/policies/codex-tools-strict-arg-validate.yaml';
import { validateAndNormalizeToolArgs, type CodexStrictValidatePolicy } from '../tool-runtime/codex-strict-arg-validate.js';
import { DESKTOP_BROWSER_RUNTIMES, selectDesktopBrowserInstance } from '../tool-runtime/desktop-browser-runtimes.js';
import type { runFleetBrowserVerb } from '../nexus/worker-registry/browser-fleet-remote.js';

type Reply = Record<string, unknown>;
export interface BrowserDoorDeps {
  demo?: import('./browser-demo.js').DemoDeps;
  screenHost?: (host?: string) => Promise<string | undefined>;
  screenAvailable?: (url: string) => Promise<boolean>;
  telegram?: { config: import('../user-config/types.js').UserConfig; fetchImpl: typeof fetch };
  notify?: (text: string, openUrl?: string) => Promise<boolean>;
  remote?: typeof runFleetBrowserVerb;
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

type Options = { args: string; host?: string; wait: boolean; json?: boolean };

async function execute(verb: string, options: Options, deps: BrowserDoorDeps): Promise<Reply> {
  const { host, args, wait } = options;
  const bad = { ok: false, code: 'bad-request', output: 'Check --args against the schema in --help.' };
  let raw: unknown;
  try { raw = JSON.parse(args === '-' ? readFileSync(0, 'utf8') : args); } catch { return bad; }
  const checked = validateAndNormalizeToolArgs(verbs.get(verb)!.spec, raw, validation as CodexStrictValidatePolicy);
  if (!checked.ok || !checked.normalizedArgs) return bad;
  const input = checked.normalizedArgs;
  if ((input.runId !== undefined || input.actorId !== undefined) && !browserRunContext(input)) return bad;
  const step = async (name: string, data: Reply): Promise<Reply> => {
    if (host !== undefined) {
      const remote = deps.remote ?? (await import('../nexus/worker-registry/browser-fleet-remote.js')).runFleetBrowserVerb;
      try { return await remote(host, name, data, clamp(handoff.door_remote_timeout_ms, 1000, 600000)); }
      catch (error) {
        if (error instanceof Error && error.message === 'Unavailable browser host')
          return { ok: false, code: 'unknown-host', output: 'This host is not eligible for browser fleet work.' };
        throw error;
      }
    }
    return verbs.get(name)!.run(data, { surface: 'tui' });
  };
  if (host === undefined && input.instance === undefined) {
    try { input.instance = selectDesktopBrowserInstance(); }
    catch { return step(verb, input); } // Preserve the runtime's discovery errors.
  }
  const first = await step(verb, input);
  if (first.ok !== true || mode(first) !== 'handed-off' || verb === 'state') return first;
  const instance = input.instance ?? first.instance;
  if (!wait || first.alreadyPending === true) return { ...first, instance };
  if (typeof instance !== 'string') return { ok: false, code: 'missing-instance' };
  const screen = await liveScreen(host, deps).catch(() => undefined);
  const card = 'Elanous Browser · Human action required\n' +
    (screen ? 'Open the live desktop' : 'Live view unavailable. Go to the desktop') +
    ', complete the browser step, then press Done.';
  if (!await notify(card, screen, deps).catch(() => false)) return { ok: false, code: 'notification-failed' };
  const target = { instance, ...(input.runId ? { runId: input.runId, actorId: input.actorId } : {}) };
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

export function registerDesktopVerbs(browser: Command, log: (s: string) => void, exit: (n: number) => void, deps: BrowserDoorDeps) {
  for (const name of DESKTOP_BROWSER_TOOL_NAMES) {
    const spec = verbs.get(name.slice('desktop_browser_'.length))?.spec;
    if (spec?.name !== name || spec.parameters?.type !== 'object' || !spec.parameters.properties)
      throw new Error('Invalid browser verb schema for ' + name);
  }
  browser.command('demo <action> <name>')
    .description('Record, repeat or correct a single-page recipe in the open agent tab. Use data-el buttons and text fields, then press Done. Pipe JSON keyed by data-el into repeat.')
    .option('--instance <id>', 'Desktop instance')
    .option('--step <number>', 'One-based step to correct during handoff')
    .action(async (action, name, options) => {
      try {
        const { browserDemo } = await import('./browser-demo.js');
        log(JSON.stringify(await browserDemo(action, name, options, deps.demo)));
      } catch (error) {
        log(error instanceof Error && error.constructor === Error ? error.message : 'Recipe unavailable. Check the desktop, recipe and input.');
        exit(1);
      }
    });
  for (const [verb, { spec }] of verbs) {
    browser.command(verb).description(spec.description).allowExcessArguments(false)
      .option('--args <json>', 'Tool arguments as JSON, or - for stdin', '{}')
      .option('--json', 'Print the complete runtime result as JSON')
      .option('--host <host>', 'Run on a host eligible for browser fleet work')
      .option('--no-wait', 'Leave a handoff pending without sending Telegram or waiting for Done')
      .addHelpText('after', () => '\nArguments\n' + JSON.stringify(spec.parameters, null, 2))
      .action(async (options: Options) => {
        const result: Reply = await execute(verb, options, deps).catch(() => ({ ok: false, code: 'browser-unavailable' }));
        log(options.json ? JSON.stringify(result) : String(result.output ?? result.code ?? JSON.stringify(result)));
        if (result.ok !== true) exit(1);
      });
  }
}
