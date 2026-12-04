// CHANNEL-SLACK — setup: token shapes, Slack refusing a token, the «DM the app» pairing (owner + test DM),
// the owner already on file, saving (secret store first, refs in config, other keys kept) and the wizard text.
// Expectations are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectSlack, runSlackSetup, checkSlackTokenShape } from './slack-setup.js';
import { readSlackSettings, storeSlackSettings } from './slack-config.js';
import type { WizardIO } from '../onboarding.js';

const APP = 'xapp-1-A0TEST-123-abcdef';
const BOT = 'xoxb-123-456-abcdefghij';

class FakeWs {
  static all: FakeWs[] = [];
  sent: string[] = [];
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { FakeWs.all.push(this); setTimeout(() => this.onmessage?.({ data: '{"type":"hello"}' }), 0); }
  send(d: string): void { this.sent.push(d); }
  close(): void {}
}

function fakeFetch(over: Record<string, Record<string, unknown>> = {}) {
  const calls: Array<{ method: string; auth: string; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const method = String(input).replace(/^.*\/api\//, '');
    const auth = String((init?.headers as Record<string, string>).Authorization ?? '').slice(7, 11);
    calls.push({ method, auth, body: typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {} });
    const base: Record<string, Record<string, unknown>> = {
      'auth.test': { ok: true, user_id: 'UBOT', team_id: 'T1', team: 'Acme' },
      'apps.connections.open': { ok: true, url: 'wss://fake/1' },
      'chat.postMessage': { ok: true, ts: '1.1', channel: 'D9' },
      'conversations.open': { ok: true, channel: { id: 'D9' } },
    };
    return Response.json(over[method] ?? base[method] ?? { ok: true });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe('connectSlack', () => {
  test('wrong token shapes are explained before Slack is asked', async () => {
    expect(checkSlackTokenShape('app', BOT)).toBe('An app-level token starts with "xapp-". Create one under Basic Information → App-Level Tokens with the connections:write scope.');
    expect(checkSlackTokenShape('bot', APP)).toBe('A bot token starts with "xoxb-". Find it under OAuth & Permissions after «Install to Workspace».');
    expect(await connectSlack({ appToken: BOT, botToken: BOT })).toEqual({ ok: false, error: 'An app-level token starts with "xapp-". Create one under Basic Information → App-Level Tokens with the connections:write scope.' });
  });
  test('Slack refusing the bot token says which one and what to do; nothing is saved', async () => {
    const { fetchImpl } = fakeFetch({ 'auth.test': { ok: false, error: 'invalid_auth' } });
    let saved = 0;
    const r = await connectSlack({ appToken: APP, botToken: BOT }, { fetchImpl, store: async () => { saved++; } });
    expect([r, saved]).toEqual([{ ok: false, error: 'Slack did not accept the bot token (invalid_auth). Copy it again from OAuth & Permissions.' }, 0]);
  });
  test('pairing: the first DM makes its sender the owner and gets the test reply; tokens go to the store', async () => {
    FakeWs.all = [];
    const { fetchImpl, calls } = fakeFetch();
    const stored: unknown[] = [];
    const waiting: string[] = [];
    const pending = connectSlack({ appToken: ` ${APP} `, botToken: BOT }, {
      fetchImpl, wsImpl: FakeWs as unknown as typeof WebSocket, store: async (i) => { stored.push(i); },
      onWaiting: (w) => waiting.push(w),
    });
    for (let i = 0; i < 50 && FakeWs.all.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 10));
    FakeWs.all[0]!.onmessage?.({ data: JSON.stringify({ envelope_id: 'e1', type: 'events_api', payload: { team_id: 'T1', event_id: 'Ev1', event: { type: 'message', channel_type: 'im', channel: 'D9', user: 'U42', text: 'hi', ts: '5.0' } } }) });
    expect(await pending).toEqual({ ok: true, teamId: 'T1', teamName: 'Acme', ownerId: 'U42' });
    expect(waiting).toEqual(['Acme']);
    expect(stored).toEqual([{ appToken: APP, botToken: BOT, ownerId: 'U42', teamId: 'T1', teamName: 'Acme' }]);
    expect(calls.find((c) => c.method === 'chat.postMessage')!.body).toEqual({ channel: 'D9', text: "You're connected. This is Elanous in Acme — message me here, or @mention me in a channel and I'll answer in the thread.", unfurl_links: false });
    expect(calls.filter((c) => c.method === 'apps.connections.open').map((c) => c.auth)).toEqual(['xapp', 'xapp']);
  });
  test('no DM in time → a clear next step', async () => {
    FakeWs.all = [];
    const { fetchImpl } = fakeFetch();
    const r = await connectSlack({ appToken: APP, botToken: BOT }, { fetchImpl, wsImpl: FakeWs as unknown as typeof WebSocket, store: async () => {}, waitMs: 30 });
    expect(r).toEqual({ ok: false, error: 'No message arrived. In Slack, open Elanous under Apps, send it any message, then run the setup again.' });
  });
  test('the owner on file for this workspace gets the test DM directly', async () => {
    const { fetchImpl, calls } = fakeFetch();
    const r = await connectSlack({ appToken: APP, botToken: BOT }, { fetchImpl, store: async () => {}, existing: { ownerId: 'U42', teamId: 'T1' } });
    expect(r).toEqual({ ok: true, teamId: 'T1', teamName: 'Acme', ownerId: 'U42' });
    expect(calls.map((c) => c.method)).toEqual(['auth.test', 'apps.connections.open', 'conversations.open', 'chat.postMessage']);
  });
});

describe('settings', () => {
  test('secrets first, references in config, other keys kept; read back through the secret store', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'slack-cfg-'));
    const configPath = join(dir, 'config.json');
    writeFileSync(configPath, JSON.stringify({ llm: { provider: 'x' }, slack: { allowedUsers: ['U0777'], teamId: 'T1' } }));
    const secrets = new Map<string, string>();
    await storeSlackSettings({ appToken: APP, botToken: BOT, ownerId: 'U42', teamId: 'T1', teamName: 'Acme' }, { configPath, setSecret: async (k, v) => { secrets.set(k, v); } });
    const raw = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>;
    expect(raw).toEqual({ llm: { provider: 'x' }, slack: { appTokenRef: 'ref:secret:slack_1__appToken', botTokenRef: 'ref:secret:slack_1__botToken', ownerId: 'U42', allowedUsers: ['U42', 'U0777'], teamId: 'T1', teamName: 'Acme' } });
    expect(readFileSync(configPath, 'utf8').includes('xoxb')).toBe(false);
    expect(await readSlackSettings(raw, async (id) => secrets.get(id))).toEqual({ ok: true, settings: { appToken: APP, botToken: BOT, ownerId: 'U42', allowedUsers: ['U42', 'U0777'], teamId: 'T1', teamName: 'Acme' } });
  });
  test('missing pieces are named, not thrown', async () => {
    expect(await readSlackSettings({}, async () => undefined)).toEqual({ ok: false, reason: 'not-set-up' });
    expect(await readSlackSettings({ slack: { ownerId: 'U42', appTokenRef: 'ref:secret:a' } }, async () => undefined)).toEqual({ ok: false, reason: 'token-missing' });
  });
});

describe('wizard', () => {
  test('prints the three steps with the manifest link, asks two tokens, reports the workspace', async () => {
    const lines: string[] = [];
    const io = { print: (t: string) => lines.push(t), ask: async () => '', close: () => {} } as unknown as WizardIO;
    const answers = [APP, BOT];
    const code = await runSlackSetup({
      io, open: () => false, ask: async () => answers.shift()!,
      connect: async (input, deps) => { deps?.onWaiting?.('Acme'); return input.appToken === APP ? { ok: true, teamId: 'T1', teamName: 'Acme', ownerId: 'U42' } : { ok: false, error: 'x' }; },
    });
    expect(code).toBe(0);
    expect(lines.filter((l) => /^\s+\d\. /.test(l))).toEqual([
      '  1. Create the Slack app (opens in your browser):',
      '  2. Copy two tokens from the app page:',
      '  3. In Slack, open Elanous under «Apps» and send it any message.',
    ]);
    expect(lines.some((l) => l.trim().startsWith('https://api.slack.com/apps?new_app=1&manifest_yaml='))).toBe(true);
    expect(lines.at(-2)).toBe('  ✓ Connected to Acme. A test message is in your Slack DMs.');
  });
});
