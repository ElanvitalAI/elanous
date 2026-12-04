// CHANNEL-SLACK — connect a Slack workspace in three steps.
//
//   1. Create the app from the manifest (one link — api.slack.com «Create from manifest», Socket Mode, minimal scopes).
//   2. Paste the two tokens once: app-level (xapp-…, connections:write) and bot (xoxb-…, after «Install to workspace»).
//   3. Send the app any DM in Slack — that person becomes the owner, and the reply is the test DM.
//
// `connectSlack` is the step-2/3 core the desktop Channels screen calls too (CHANNEL-SETUP-EASY); `runSlackSetup`
// is the terminal wizard around it (`eln nexus channel-bot setup slack`). Tokens never reach stdout or logs.

import { spawn } from 'node:child_process';
import { debug } from '../debug/log.js';
import type { WizardIO } from '../onboarding.js';
import { createSlackWebApi, SlackApiError } from './web-api.js';
import { SlackBot } from './slack-bot.js';
import { slackCreateAppUrl } from './manifest.js';
import { SLACK_POLICY } from './slack-policy.js';
import { readSlackSettings, storeSlackSettings } from './slack-config.js';

export interface ConnectSlackDeps {
  fetchImpl?: typeof fetch;
  apiBaseUrl?: string;
  wsImpl?: typeof WebSocket;
  store?: typeof storeSlackSettings;
  /** The owner already on file for this workspace — skip the «DM the app» wait and DM them directly. */
  existing?: { ownerId?: string; teamId?: string };
  /** How long to wait for the first DM. */
  waitMs?: number;
  /** Called when the setup is waiting for the person to DM the app. */
  onWaiting?: (workspace: string) => void;
}

export type ConnectSlackResult =
  | { ok: true; teamId: string; teamName: string; ownerId: string }
  | { ok: false; error: string };


export function checkSlackTokenShape(kind: 'app' | 'bot', value: string): string | null {
  const v = value.trim();
  if (kind === 'app') return /^xapp-[A-Za-z0-9-]{10,}$/.test(v) ? null : 'An app-level token starts with "xapp-". Create one under Basic Information → App-Level Tokens with the connections:write scope.';
  return /^xoxb-[A-Za-z0-9-]{10,}$/.test(v) ? null : 'A bot token starts with "xoxb-". Find it under OAuth & Permissions after «Install to Workspace».';
}

function explain(err: unknown, which: 'app' | 'bot'): string {
  const code = err instanceof SlackApiError ? err.code : 'network_error';
  if (code === 'invalid_auth' || code === 'not_authed' || code === 'token_revoked' || code === 'account_inactive') {
    return which === 'bot' ? `Slack did not accept the bot token (${code}). Copy it again from OAuth & Permissions.` : `Slack did not accept the app-level token (${code}). Make sure it has the connections:write scope.`;
  }
  if (code === 'not_allowed_token_type') return which === 'app' ? 'That is not an app-level token. It must start with "xapp-".' : 'That is not a bot token. It must start with "xoxb-".';
  if (code === 'network_error') return 'Could not reach Slack. Check the internet connection and try again.';
  return `Slack answered "${code}". Try again in a minute.`;
}

const welcome = (workspace: string) => `You're connected. This is Elanous in ${workspace} — message me here, or @mention me in a channel and I'll answer in the thread.`;

/** Verify both tokens, find the owner (first DM, or the one on file), send the test DM, then save. */
export async function connectSlack(input: { appToken: string; botToken: string }, deps: ConnectSlackDeps = {}): Promise<ConnectSlackResult> {
  const appToken = input.appToken.trim();
  const botToken = input.botToken.trim();
  const shape = checkSlackTokenShape('app', appToken) ?? checkSlackTokenShape('bot', botToken);
  if (shape) return { ok: false, error: shape };
  const net = { ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}), ...(deps.apiBaseUrl ? { baseUrl: deps.apiBaseUrl } : {}) };
  let teamId: string;
  let teamName: string;
  try {
    const me = await createSlackWebApi({ token: botToken, ...net }).call<{ team_id?: string; team?: string }>('auth.test');
    teamId = String(me.team_id ?? '');
    teamName = String(me.team ?? 'your workspace');
  } catch (err) {
    return { ok: false, error: explain(err, 'bot') };
  }
  try {
    await createSlackWebApi({ token: appToken, ...net }).call('apps.connections.open');
  } catch (err) {
    return { ok: false, error: explain(err, 'app') };
  }

  let ownerId = deps.existing?.teamId === teamId ? deps.existing.ownerId ?? '' : '';
  if (ownerId) {
    try {
      const api = createSlackWebApi({ token: botToken, ...net });
      const dm = await api.call<{ channel?: { id?: string } }>('conversations.open', { users: ownerId });
      await api.call('chat.postMessage', { channel: dm.channel?.id ?? '', text: welcome(teamName) });
    } catch (err) {
      return { ok: false, error: `Could not send the test message: ${explain(err, 'bot')}` };
    }
  } else {
    let found!: (user: string) => void;
    let failed!: (reason: string) => void;
    const owner = new Promise<string>((resolve, reject) => { found = resolve; failed = (r) => reject(new Error(r)); });
    owner.catch(() => undefined); // observed below; a fatal before the await must not surface as unhandled
    const bot = new SlackBot({
      botToken, appToken, allowedUsers: 'anyone',
      onMessage: async (ctx, streamer) => {
        if (!ctx.isDm) return undefined;
        await streamer.finalize(welcome(teamName));
        found(ctx.user);
        return undefined;
      },
      onFatal: (code) => failed(code),
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.apiBaseUrl ? { apiBaseUrl: deps.apiBaseUrl } : {}),
      ...(deps.wsImpl ? { wsImpl: deps.wsImpl } : {}),
    });
    const timer = setTimeout(() => failed('timeout'), deps.waitMs ?? SLACK_POLICY.pairingWaitMs);
    try {
      await bot.start();
      deps.onWaiting?.(teamName);
      ownerId = await owner;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return { ok: false, error: reason === 'timeout'
        ? 'No message arrived. In Slack, open Elanous under Apps, send it any message, then run the setup again.'
        : explain(err instanceof SlackApiError ? err : new SlackApiError('socket', reason), 'app') };
    } finally {
      clearTimeout(timer);
      bot.stop();
    }
  }
  try {
    await (deps.store ?? storeSlackSettings)({ appToken, botToken, ownerId, teamId, teamName });
  } catch (err) {
    debug.log('slack.setup', 'store-failed', { reason: err instanceof Error ? err.message.slice(0, 80) : 'unknown' }, { level: 'error' });
    return { ok: false, error: 'Slack is reachable, but saving the settings failed. Check the Elanous config folder is writable.' };
  }
  debug.log('slack.setup', 'connected', { teamId, paired: !deps.existing?.ownerId });
  return { ok: true, teamId, teamName, ownerId };
}

/** Best-effort: open a link in the local browser (skipped over SSH or without a display). */
export function openLink(url: string): boolean {
  if (process.env.SSH_CONNECTION || process.env.SSH_TTY) return false;
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : ['xdg-open', [url]];
  try {
    const child = spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true });
    child.on('error', () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export interface SlackSetupDeps {
  io: WizardIO;
  rawConfig?: Record<string, unknown>;
  open?: (url: string) => boolean;
  connect?: typeof connectSlack;
  ask?: (io: WizardIO, prompt: string, kind: 'app' | 'bot') => Promise<string>;
}

/** `eln nexus channel-bot setup slack` — the terminal wizard. Returns the process exit code. */
export async function runSlackSetup(deps: SlackSetupDeps): Promise<number> {
  const { io } = deps;
  const url = slackCreateAppUrl();
  io.print('');
  io.print('  Slack setup — three steps');
  io.print('');
  io.print('  1. Create the Slack app (opens in your browser):');
  io.print(`     ${url}`);
  io.print('     Pick your workspace → Next → Create → «Install to Workspace» → Allow.');
  if ((deps.open ?? openLink)(url)) io.print('     (opened in your browser)');
  io.print('');
  io.print('  2. Copy two tokens from the app page:');
  io.print('     · Basic Information → App-Level Tokens → Generate (scope connections:write) → xapp-…');
  io.print('     · OAuth & Permissions → Bot User OAuth Token → xoxb-…');
  io.print('');
  const ask = deps.ask ?? (async (wio: WizardIO, prompt: string, kind: 'app' | 'bot') => {
    const { askValidated } = await import('../onboarding/validators.js');
    return askValidated(wio, prompt, (v) => checkSlackTokenShape(kind, v), { secret: true, maxAttempts: 3 });
  });
  let appToken: string;
  let botToken: string;
  try {
    appToken = (await ask(io, '  App-level token (xapp-…): ', 'app')).trim();
    botToken = (await ask(io, '  Bot token (xoxb-…): ', 'bot')).trim();
  } catch {
    io.print('  Setup stopped — no tokens were saved.');
    return 1;
  }
  const existing = (deps.rawConfig?.slack ?? {}) as { ownerId?: unknown; teamId?: unknown };
  io.print('');
  io.print('  Checking the tokens with Slack…');
  const result = await (deps.connect ?? connectSlack)({ appToken, botToken }, {
    existing: {
      ...(typeof existing.ownerId === 'string' ? { ownerId: existing.ownerId } : {}),
      ...(typeof existing.teamId === 'string' ? { teamId: existing.teamId } : {}),
    },
    onWaiting: (workspace) => {
      io.print(`  ✓ Tokens work for ${workspace}.`);
      io.print('');
      io.print('  3. In Slack, open Elanous under «Apps» and send it any message.');
      io.print('     Waiting up to 5 minutes…');
    },
  });
  if (!result.ok) {
    io.print(`  ✗ ${result.error}`);
    return 1;
  }
  io.print(`  ✓ Connected to ${result.teamName}. A test message is in your Slack DMs.`);
  io.print('  Slack runs inside the Elanous daemon — it comes up on the next `eln nexus` start.');
  return 0;
}

/** For status screens: is Slack set up on this machine? */
export async function slackSetupState(raw: Record<string, unknown> | undefined): Promise<'ready' | 'not-set-up' | 'incomplete'> {
  const r = await readSlackSettings(raw);
  return r.ok ? 'ready' : r.reason === 'not-set-up' ? 'not-set-up' : 'incomplete';
}
