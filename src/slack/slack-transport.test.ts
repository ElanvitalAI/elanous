// CHANNEL-SLACK — transport unit tests: Web API (429 · ok:false · no token in errors), Socket Mode
// (ack before handling · duplicate envelope · refresh · drop/reconnect · dead token), the bot's inbound
// rules (DM · mention · thread follow · duplicates · allowlist · uninstall) and in-place streaming.
// Expectations are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSlackWebApi, SlackApiError } from './web-api.js';
import { SlackSocketMode, type SlackEnvelope } from './socket-mode.js';
import { SlackBot, toSlackText, type SlackIncoming } from './slack-bot.js';
import { SLACK_APP_MANIFEST_YAML, slackCreateAppUrl } from './manifest.js';
import { SLACK_POLICY, parseSlackPolicy } from './slack-policy.js';

const BOT_TOKEN = 'xoxb-test-bot-token-value';
const APP_TOKEN = 'xapp-test-app-token-value';

type Call = { method: string; body: Record<string, unknown> };

function fakeSlackFetch(handler: (method: string, body: Record<string, unknown>) => Response | Record<string, unknown>): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = url.replace(/^.*\/api\//, '');
    const raw = typeof init?.body === 'string' ? init.body : '';
    let body: Record<string, unknown> = {};
    try { body = raw ? JSON.parse(raw) as Record<string, unknown> : {}; } catch { body = Object.fromEntries(new URLSearchParams(raw)); }
    calls.push({ method, body });
    const out = handler(method, body);
    return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

class FakeWs {
  static all: FakeWs[] = [];
  sent: string[] = [];
  closed = false;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { FakeWs.all.push(this); }
  send(data: string): void { this.sent.push(data); }
  close(): void { this.closed = true; }
  frame(msg: Record<string, unknown>): void { this.onmessage?.({ data: JSON.stringify(msg) }); }
  drop(): void { this.onclose?.(); }
}

const tick = (ms = 0) => new Promise<void>((r) => setTimeout(r, ms));

describe('web api', () => {
  test('429 waits Retry-After then succeeds; the bearer token only travels in the header', async () => {
    let n = 0;
    const waits: number[] = [];
    const seen: string[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push(`${String(input)} ${(init?.headers as Record<string, string>).Authorization}`);
      n += 1;
      return n === 1 ? new Response('', { status: 429, headers: { 'Retry-After': '2' } }) : new Response('{"ok":true,"ts":"1.2"}');
    }) as typeof fetch;
    const api = createSlackWebApi({ token: BOT_TOKEN, fetchImpl, sleep: async (ms) => { waits.push(ms); } });
    const res = await api.call('chat.postMessage', { channel: 'C1', text: 'hi' });
    expect([res.ts, waits]).toEqual(['1.2', [2000]]);
    expect(seen).toEqual([
      'https://slack.com/api/chat.postMessage Bearer xoxb-test-bot-token-value',
      'https://slack.com/api/chat.postMessage Bearer xoxb-test-bot-token-value',
    ]);
  });
  test('gives up after the retry budget with code ratelimited', async () => {
    const fetchImpl = (async () => new Response('', { status: 429, headers: { 'Retry-After': '1' } })) as unknown as typeof fetch;
    const api = createSlackWebApi({ token: BOT_TOKEN, fetchImpl, maxRateLimitRetries: 1, sleep: async () => {} });
    const err = await api.call('chat.update').catch((e: unknown) => e) as SlackApiError;
    expect([err.code, err.status, err.message]).toEqual(['ratelimited', 429, 'slack chat.update failed: ratelimited']);
  });
  test('ok:false becomes the Slack code; an invalid token is fatal and its text never appears', async () => {
    const { fetchImpl } = fakeSlackFetch(() => ({ ok: false, error: 'invalid_auth' }));
    const err = await createSlackWebApi({ token: BOT_TOKEN, fetchImpl }).call('auth.test').catch((e: unknown) => e) as SlackApiError;
    expect([err.code, err.fatalAuth, err.message.includes('xoxb')]).toEqual(['invalid_auth', true, false]);
  });
  test('a network failure reports only the method', async () => {
    const fetchImpl = (async () => { throw new Error(`connect failed https://x?token=${BOT_TOKEN}`); }) as unknown as typeof fetch;
    const err = await createSlackWebApi({ token: BOT_TOKEN, fetchImpl }).call('auth.test').catch((e: unknown) => e) as SlackApiError;
    expect(err.message).toBe('slack auth.test failed: network_error');
  });
  test('text upload: ticket, bytes, complete into the thread', async () => {
    const { fetchImpl, calls } = fakeSlackFetch((method) => method === 'files.getUploadURLExternal'
      ? { ok: true, upload_url: 'https://files.example/api/upload-here', file_id: 'F1' } : { ok: true });
    await createSlackWebApi({ token: BOT_TOKEN, fetchImpl }).uploadText({ channel: 'C1', threadTs: '9.9', filename: 'reply.md', content: 'héllo' });
    expect(calls.map((c) => c.method)).toEqual(['files.getUploadURLExternal', 'upload-here', 'files.completeUploadExternal']);
    expect(calls[0]!.body).toEqual({ filename: 'reply.md', length: '6' });
    expect(calls[2]!.body).toEqual({ files: [{ id: 'F1', title: 'reply.md' }], channel_id: 'C1', thread_ts: '9.9' });
  });
});

describe('socket mode', () => {
  function socket(opts: { open?: (n: number) => Record<string, unknown> } = {}) {
    FakeWs.all = [];
    let opens = 0;
    const { fetchImpl } = fakeSlackFetch(() => { opens += 1; return opts.open?.(opens) ?? { ok: true, url: `wss://fake/${opens}` }; });
    const got: SlackEnvelope[] = [];
    const fatal: string[] = [];
    const sm = new SlackSocketMode({ appToken: APP_TOKEN, fetchImpl, wsImpl: FakeWs as unknown as typeof WebSocket, backoffMs: [5], onEnvelope: (e) => { got.push(e); }, onFatal: (c) => fatal.push(c) });
    return { sm, got, fatal, opens: () => opens };
  }
  test('acks every envelope, hands each envelope id over once', async () => {
    const { sm, got } = socket();
    await sm.start();
    const ws = FakeWs.all[0]!;
    ws.frame({ type: 'hello' });
    const env = { envelope_id: 'E1', type: 'events_api', payload: { event_id: 'Ev1' } };
    ws.frame(env);
    ws.frame({ ...env, retry_attempt: 1 });
    await tick();
    expect([sm.connected, ws.sent, got.map((e) => e.envelope_id)]).toEqual([true, ['{"envelope_id":"E1"}', '{"envelope_id":"E1"}'], ['E1']]);
    sm.stop();
  });
  test('refresh_requested opens a new socket and lets the old one go', async () => {
    const { sm } = socket();
    await sm.start();
    FakeWs.all[0]!.frame({ type: 'disconnect', reason: 'refresh_requested' });
    await tick();
    expect([FakeWs.all.map((w) => w.url), FakeWs.all[0]!.closed]).toEqual([['wss://fake/1', 'wss://fake/2'], true]);
    FakeWs.all[0]!.drop(); // the old socket closing must not trigger another reconnect
    await tick(20);
    expect(FakeWs.all.length).toBe(2);
    sm.stop();
  });
  test('a dropped socket reconnects after backoff', async () => {
    const { sm } = socket();
    await sm.start();
    FakeWs.all[0]!.drop();
    await tick(30);
    expect(FakeWs.all.map((w) => w.url)).toEqual(['wss://fake/1', 'wss://fake/2']);
    sm.stop();
  });
  test('a revoked app token stops for good and reports once', async () => {
    const { sm, fatal, opens } = socket({ open: () => ({ ok: false, error: 'invalid_auth' }) });
    await sm.start();
    await tick(30);
    expect([fatal, opens(), FakeWs.all.length]).toEqual([['invalid_auth'], 1, 0]);
  });
  test('a transient open failure retries', async () => {
    const { sm, opens } = socket({ open: (n) => (n === 1 ? { ok: false, error: 'internal_error' } : { ok: true, url: 'wss://fake/ok' }) });
    await sm.start();
    await tick(30);
    expect([opens(), FakeWs.all.map((w) => w.url)]).toEqual([2, ['wss://fake/ok']]);
    sm.stop();
  });
});

describe('bot inbound', () => {
  async function bot(opts: { allowed?: string[]; follow?: boolean; inlineMax?: number } = {}) {
    FakeWs.all = [];
    const { fetchImpl, calls } = fakeSlackFetch((method) => {
      if (method === 'auth.test') return { ok: true, user_id: 'UBOT', team_id: 'T1', team: 'Acme' };
      if (method === 'apps.connections.open') return { ok: true, url: 'wss://fake/1' };
      if (method === 'chat.postMessage') return { ok: true, ts: '100.1', channel: 'C1' };
      if (method === 'files.getUploadURLExternal') return { ok: true, upload_url: 'https://files.example/api/up', file_id: 'F1' };
      return { ok: true };
    });
    const seen: SlackIncoming[] = [];
    const fatal: string[] = [];
    const b = new SlackBot({
      botToken: BOT_TOKEN, appToken: APP_TOKEN, allowedUsers: opts.allowed ?? ['U1'], fetchImpl,
      wsImpl: FakeWs as unknown as typeof WebSocket, editIntervalMs: 0, ...(opts.inlineMax ? { inlineMaxChars: opts.inlineMax } : {}),
      followThread: () => opts.follow ?? false,
      onMessage: async (ctx) => { seen.push(ctx); return `echo ${ctx.text}`; },
      onFatal: (c) => fatal.push(c),
    });
    const who = await b.start();
    return { b, calls, seen, fatal, who };
  }
  const ev = (event: Record<string, unknown>, id: string) => ({ envelope_id: `env-${id}`, type: 'events_api', payload: { team_id: 'T1', event_id: id, event } });

  test('a DM gets a turn and the answer in the DM; identity comes from auth.test', async () => {
    const { b, calls, seen, who } = await bot();
    await b.onEnvelope(ev({ type: 'message', channel_type: 'im', channel: 'D1', user: 'U1', text: 'hello', ts: '1.0' }, 'Ev1'));
    expect(who).toEqual({ botUserId: 'UBOT', teamId: 'T1', teamName: 'Acme' });
    expect(seen.map((s) => [s.channel, s.text, s.isDm, s.replyThreadTs, s.conversation])).toEqual([['D1', 'hello', true, undefined, '']]);
    expect(calls.filter((c) => c.method === 'chat.postMessage').map((c) => c.body)).toEqual([{ channel: 'D1', text: 'echo hello', unfurl_links: false }]);
    b.stop();
  });
  test('a channel mention answers in its thread; the same message as a channel event is dropped', async () => {
    const { b, calls, seen } = await bot();
    await b.onEnvelope(ev({ type: 'app_mention', channel: 'C1', user: 'U1', text: '<@UBOT> plan the launch', ts: '2.0' }, 'Ev2'));
    await b.onEnvelope(ev({ type: 'message', channel_type: 'channel', channel: 'C1', user: 'U1', text: '<@UBOT> plan the launch', ts: '2.0' }, 'Ev3'));
    await b.onEnvelope(ev({ type: 'app_mention', channel: 'C1', user: 'U1', text: '<@UBOT> plan the launch', ts: '2.0' }, 'Ev2'));
    expect(seen.map((s) => [s.text, s.replyThreadTs, s.conversation])).toEqual([['plan the launch', '2.0', '2.0']]);
    expect(calls.filter((c) => c.method === 'chat.postMessage').map((c) => c.body.thread_ts)).toEqual(['2.0']);
    b.stop();
  });
  test('a thread reply without a mention continues only in a thread that is ours', async () => {
    const ours = await bot({ follow: true });
    await ours.b.onEnvelope(ev({ type: 'message', channel_type: 'channel', channel: 'C1', user: 'U1', text: 'and the budget?', ts: '3.0', thread_ts: '2.0' }, 'Ev4'));
    expect(ours.seen.map((s) => [s.text, s.conversation])).toEqual([['and the budget?', '2.0']]);
    ours.b.stop();
    const other = await bot({ follow: false });
    await other.b.onEnvelope(ev({ type: 'message', channel_type: 'channel', channel: 'C1', user: 'U1', text: 'side chat', ts: '3.1', thread_ts: '2.5' }, 'Ev5'));
    expect(other.seen).toEqual([]);
    other.b.stop();
  });
  test('bots, edits and people not on the allowlist get no turn', async () => {
    const { b, seen } = await bot();
    await b.onEnvelope(ev({ type: 'message', channel_type: 'im', channel: 'D1', user: 'U1', bot_id: 'B9', text: 'x', ts: '4.0' }, 'Ev6'));
    await b.onEnvelope(ev({ type: 'message', channel_type: 'im', channel: 'D1', user: 'U1', subtype: 'message_changed', text: 'x', ts: '4.1' }, 'Ev7'));
    await b.onEnvelope(ev({ type: 'message', channel_type: 'im', channel: 'D2', user: 'U2', text: 'x', ts: '4.2' }, 'Ev8'));
    expect(seen).toEqual([]);
    b.stop();
  });
  test('uninstall stops the bot and reports once; later events are ignored', async () => {
    const { b, seen, fatal } = await bot();
    await b.onEnvelope(ev({ type: 'app_uninstalled' }, 'Ev9'));
    await b.onEnvelope(ev({ type: 'tokens_revoked' }, 'Ev10'));
    await b.onEnvelope(ev({ type: 'message', channel_type: 'im', channel: 'D1', user: 'U1', text: 'x', ts: '5.0' }, 'Ev11'));
    expect([fatal, seen.length, FakeWs.all[0]!.closed]).toEqual([['app_uninstalled'], 0, true]);
  });
  test('streaming edits one message in place; a long answer keeps its head inline and goes whole as a file', async () => {
    const { b, calls } = await bot({ inlineMax: 200 });
    const s = b.streamerFor('C1', '2.0');
    await s.edit('Working');
    await tick(5);
    await s.edit('Working on it');
    await tick(5);
    await s.finalize('x'.repeat(300));
    const methods = calls.map((c) => c.method).filter((m) => m !== 'auth.test' && m !== 'apps.connections.open');
    expect(methods).toEqual(['chat.postMessage', 'chat.update', 'chat.update', 'files.getUploadURLExternal', 'up', 'files.completeUploadExternal']);
    const last = calls.filter((c) => c.method === 'chat.update').at(-1)!.body;
    expect([last.ts, String(last.text).endsWith('_The full reply is attached as a file._'), String(last.text).length]).toEqual(['100.1', true, 122]);
    b.stop();
  });
});

describe('policy', () => {
  test('the numbers come from graphs/policies/slack-channel.yaml; a broken file is refused loudly', () => {
    expect(SLACK_POLICY).toEqual({ editIntervalMs: 1200, inlineMaxChars: 3500, dedupeIds: 1000, rateLimit: { defaultWaitS: 1, maxWaitS: 30, retries: 3 },
      reconnectBackoffMs: [1000, 2000, 5000, 10000, 30000], decisionCardTickMs: 20000, pairingWaitMs: 300000 });
    expect(() => parseSlackPolicy({ edit_interval_ms: 0 })).toThrow('graphs/policies/slack-channel.yaml: reconnect_backoff_ms must list at least one wait');
  });
});

describe('text and manifest', () => {
  test('Slack references survive; other angle brackets are escaped', () => {
    expect(toSlackText('ask <@U1> in <#C2> <!here> but not <script>')).toBe('ask <@U1> in <#C2> <!here> but not &lt;script&gt;');
  });
  test('markdown becomes Slack mrkdwn; code blocks keep their stars', () => {
    expect(toSlackText('# Plan\n**bold** see [docs](https://e.x/a) a<b\n```\n**x** <y>\n```')).toBe('*Plan*\n*bold* see <https://e.x/a|docs> a&lt;b\n```\n**x** &lt;y&gt;\n```');
  });
  test('the YAML file and the constant are the same manifest: socket mode, minimal scopes', () => {
    expect(readFileSync(join(import.meta.dir, 'slack-app-manifest.yaml'), 'utf8')).toBe(SLACK_APP_MANIFEST_YAML);
    expect(SLACK_APP_MANIFEST_YAML).toContain('socket_mode_enabled: true');
    const scopes = SLACK_APP_MANIFEST_YAML.split('bot:\n')[1]!.split('settings:')[0]!.trim().split('\n').map((l) => l.trim().replace('- ', ''));
    expect(scopes).toEqual(['app_mentions:read', 'chat:write', 'im:history', 'im:read', 'im:write', 'channels:history', 'files:write', 'reactions:write']);
    expect(slackCreateAppUrl().startsWith('https://api.slack.com/apps?new_app=1&manifest_yaml=%23%20Elanous%20Slack%20app')).toBe(true);
  });
});
