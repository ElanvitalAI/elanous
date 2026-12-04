// Scene CHANNEL-SLACK-TURN — the Slack channel against a fake Slack at the boundary only
// (a local HTTP Web API + a real Socket Mode WebSocket). Everything inside is the shipped code path:
// startSlackChannel → SlackBot → buildSlackTurn → slack-hitl → DecisionCardService → DecisionLedger.
//   ① DM → turn → reply edited in place in the DM
//   ② @mention in a channel → reply in its thread · a plain reply in that thread continues the same session
//   ③ a Slack retry of the same event is not a second turn
//   ④ the socket drops → reconnects → the next DM still answers
//   ⑤ a turn asks «may I?» → Approve button → the turn continues with yes
//   ⑥ a decision card in the owner's DM → button → recorded in the ledger via slack; another person's tap refused
// Expectations are literals (rule 11).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { runTurn } from '../session/chat.js';
import type { UserConfig } from '../user-config/types.js';
import { openChannelBindingsStore } from '../channel/bindings-store.js';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { startSlackChannel, type SlackChannel } from './slack-channel.js';

type Call = { method: string; body: Record<string, unknown> };
type Sock = { send(data: string): void; close(): void };

const calls: Call[] = [];
const acks: string[] = [];
const sockets: Sock[] = [];
let opens = 0;
let tsCounter = 0;
let server: ReturnType<typeof Bun.serve>;

function startFakeSlack(): void {
  server = Bun.serve({
    port: 0,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === '/socket') {
        if ((srv as unknown as { upgrade(r: Request): boolean }).upgrade(req)) return undefined;
        return new Response('upgrade required', { status: 426 });
      }
      if (url.pathname === '/upload') { calls.push({ method: 'upload', body: {} }); return new Response('OK'); }
      const method = url.pathname.replace('/api/', '');
      const raw = await req.text();
      let body: Record<string, unknown>;
      try { body = raw ? JSON.parse(raw) as Record<string, unknown> : {}; } catch { body = Object.fromEntries(new URLSearchParams(raw)); }
      calls.push({ method, body });
      const json = (o: Record<string, unknown>) => Response.json(o);
      switch (method) {
        case 'apps.connections.open': opens += 1; return json({ ok: true, url: `ws://127.0.0.1:${server.port}/socket` });
        case 'auth.test': return json({ ok: true, user_id: 'UBOT', team_id: 'T1', team: 'Acme' });
        case 'chat.postMessage': tsCounter += 1; return json({ ok: true, ts: `${tsCounter}.0001`, channel: body.channel });
        case 'conversations.open': return json({ ok: true, channel: { id: 'DOWNER' } });
        case 'files.getUploadURLExternal': return json({ ok: true, upload_url: `http://127.0.0.1:${server.port}/upload`, file_id: 'F1' });
        default: return json({ ok: true });
      }
    },
    websocket: {
      open(ws) { sockets.push(ws as unknown as Sock); ws.send(JSON.stringify({ type: 'hello' })); },
      message(_ws, m) { acks.push((JSON.parse(String(m)) as { envelope_id: string }).envelope_id); },
      close(ws) { const i = sockets.indexOf(ws as unknown as Sock); if (i >= 0) sockets.splice(i, 1); },
    },
  });
}

async function waitFor<T>(probe: () => T | undefined | false, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = probe();
    if (v) return v;
    if (Date.now() > end) throw new Error('scene: timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

function push(env: Record<string, unknown>): void { sockets.at(-1)!.send(JSON.stringify(env)); }
const event = (id: string, ev: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ envelope_id: `env-${id}-${extra.retry_attempt ?? 0}`, type: 'events_api', payload: { team_id: 'T1', event_id: id, event: ev }, ...extra });
const tap = (actionId: string, user: string, channel: string, messageTs: string) => ({
  envelope_id: `act-${actionId}-${user}`, type: 'interactive',
  payload: { type: 'block_actions', user: { id: user }, team: { id: 'T1' }, channel: { id: channel }, container: { channel_id: channel, message_ts: messageTs },
    message: { ts: messageTs }, trigger_id: 'trig-1', actions: [{ action_id: actionId, value: actionId }] },
});
const lastText = (channel: string) => [...calls].reverse().find((c) => (c.method === 'chat.update' || c.method === 'chat.postMessage') && c.body.channel === channel && !c.body.blocks)?.body.text;

const turns: Array<{ sessionId: string; text: string }> = [];
const fakeTurn = (async (opts: Parameters<typeof runTurn>[0]) => {
  turns.push({ sessionId: opts.sessionId!, text: opts.userText });
  if (opts.userText === 'deploy now') {
    const ok = await opts.hitlConfirmChannel!.request({ prompt: 'Deploy to production?', requestId: 'hitl-1' });
    return { text: ok ? 'Deployed.' : 'Not deployed.' };
  }
  opts.onDelta?.('Hello ');
  opts.onDelta?.(`about ${opts.userText}`);
  return { text: `Hello about ${opts.userText}` };
}) as unknown as typeof runTurn;

const dir = mkdtempSync(join(tmpdir(), 'slack-scene-'));
const ledger = new DecisionLedger({ stateDir: dir, now: () => new Date('2026-12-06T01:00:00Z'), resolveVersion: () => ({ released: '0.4.5', dev: '0.4.6-dev.0' }) as never });
let n = 0;
let channel: SlackChannel;

beforeAll(async () => {
  startFakeSlack();
  channel = await startSlackChannel({
    botToken: 'xoxb-scene', appToken: 'xapp-scene', ownerId: 'U1',
    userConfig: { llm: { provider: 'test', model: 'test' } } as unknown as UserConfig,
    runTurnImpl: fakeTurn,
    bindings: openChannelBindingsStore({ storePath: join(dir, 'channel-bindings.json') }),
    newSession: () => `session-${++n}`,
    decisions: { ledger, now: () => new Date('2026-12-06T01:00:00Z'), statePath: join(dir, 'cards-slack.json'), tickMs: 0 },
    apiBaseUrl: `http://127.0.0.1:${server.port}/api`,
    backoffMs: [20],
    editIntervalMs: 0,
  });
  await waitFor(() => channel.bot.connected);
});

afterAll(() => { channel?.stop(); server?.stop(true); });

describe('CHANNEL-SLACK-TURN', () => {
  test('① a DM gets a turn and the answer is edited in place in the DM', async () => {
    push(event('Ev1', { type: 'message', channel_type: 'im', channel: 'D1', user: 'U1', text: 'status report', ts: '10.0' }));
    await waitFor(() => lastText('D1') === 'Hello about status report');
    const posts = calls.filter((c) => c.method === 'chat.postMessage' && c.body.channel === 'D1');
    expect([channel.identity, posts.length, posts[0]!.body.thread_ts, acks.includes('env-Ev1-0')]).toEqual([{ botUserId: 'UBOT', teamId: 'T1', teamName: 'Acme' }, 1, undefined, true]);
    expect(turns).toEqual([{ sessionId: 'session-1', text: 'status report' }]);
  });

  test('② a mention answers in its thread; ③ a retry is not a second turn; a thread reply continues the session', async () => {
    const mention = { type: 'app_mention', channel: 'C1', user: 'U1', text: '<@UBOT> plan the launch', ts: '20.0' };
    push(event('Ev2', mention));
    await waitFor(() => lastText('C1') === 'Hello about plan the launch');
    push(event('Ev2', mention, { retry_attempt: 1, retry_reason: 'timeout' }));
    push(event('Ev3', { type: 'message', channel_type: 'channel', channel: 'C1', user: 'U1', text: 'and the budget?', ts: '21.0', thread_ts: '20.0' }));
    await waitFor(() => lastText('C1') === 'Hello about and the budget?');
    expect(calls.filter((c) => c.method === 'chat.postMessage' && c.body.channel === 'C1').map((c) => c.body.thread_ts)).toEqual(['20.0', '20.0']);
    expect(turns.slice(1)).toEqual([{ sessionId: 'session-2', text: 'plan the launch' }, { sessionId: 'session-2', text: 'and the budget?' }]);
    expect(acks.includes('env-Ev2-1')).toBe(true);
  });

  test('④ the socket drops, reconnects, and the next DM still answers on the same session', async () => {
    const before = opens;
    sockets.at(-1)!.close();
    await waitFor(() => opens > before && sockets.length > 0 && channel.bot.connected);
    push(event('Ev4', { type: 'message', channel_type: 'im', channel: 'D1', user: 'U1', text: 'still there?', ts: '30.0' }));
    await waitFor(() => lastText('D1') === 'Hello about still there?');
    expect(turns.at(-1)).toEqual({ sessionId: 'session-1', text: 'still there?' });
  });

  test('⑤ a turn asks «may I?» → Approve → the turn continues with yes', async () => {
    push(event('Ev5', { type: 'message', channel_type: 'im', channel: 'D1', user: 'U1', text: 'deploy now', ts: '40.0' }));
    const ask = await waitFor(() => calls.find((c) => c.method === 'chat.postMessage' && c.body.channel === 'D1' && Array.isArray(c.body.blocks)));
    const buttons = ((ask.body.blocks as Array<{ type: string; elements?: Array<{ action_id: string; text: { text: string } }> }>)[1]!.elements ?? []);
    expect(buttons.map((b) => [b.text.text, b.action_id])).toEqual([['Approve', 'elanous-hitl-slack:hitl-1-1:yes'], ['Deny', 'elanous-hitl-slack:hitl-1-1:no']]);
    const askTs = await waitFor(() => calls.filter((c) => c.method === 'chat.postMessage').indexOf(ask) + 1);
    push(tap('elanous-hitl-slack:hitl-1-1:yes', 'U1', 'D1', `${askTs}.0001`));
    await waitFor(() => lastText('D1') === 'Deployed.');
    const resolved = calls.find((c) => c.method === 'chat.update' && String(c.body.text).includes('Approved by <@U1>'));
    expect(resolved?.body.text).toBe('Deploy to production?\n_Approved by <@U1>._');
  });

  test('⑥ a decision card lands in the owner DM; the owner taps → recorded via slack; another person is refused', async () => {
    const entry = ledger.raise({
      title: 'Ship the Slack channel on Saturday', category: 'scope',
      scqa: { s: 'Slack must work from 12-06.', c: 'Two ways to ship.' },
      options: [{ key: 'a', label: 'Ship', consequence: 'Live Saturday' }, { key: 'b', label: 'Wait', consequence: 'Next week' }],
      recommendation: { option: 'a', why: 'CEO asked' }, raisedBy: { agent: 'TC', track: 'T' },
    });
    expect((await channel.decisions.service.tick()).sent).toBe(1);
    const card = calls.find((c) => c.method === 'chat.postMessage' && c.body.channel === 'DOWNER')!;
    const actionIds = (card.body.blocks as Array<{ type: string; elements?: Array<{ action_id: string }> }>).filter((b) => b.type === 'actions').map((b) => b.elements!.map((e) => e.action_id));
    expect(actionIds).toEqual([[`dec:${entry.id}:a`, `dec:${entry.id}:b`], [`dec:${entry.id}:memo`]]);
    push(tap(`dec:${entry.id}:a`, 'U2', 'DOWNER', '1.0001'));
    await new Promise((r) => setTimeout(r, 100));
    expect(ledger.show(entry.id).status).toBe('open');
    push(tap(`dec:${entry.id}:a`, 'U1', 'DOWNER', '1.0001'));
    await waitFor(() => ledger.show(entry.id).status === 'decided');
    expect([ledger.show(entry.id).choice, ledger.show(entry.id).decidedBy]).toEqual(['a', { kind: 'human', via: 'slack', platformUserId: 'U1' }]);
    await waitFor(() => calls.some((c) => c.method === 'chat.update' && c.body.channel === 'DOWNER'));
  });
});
