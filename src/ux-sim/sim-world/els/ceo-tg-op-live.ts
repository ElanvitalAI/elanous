import { Database } from 'bun:sqlite';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { wireCeoIngressEntry } from '../../../agent-events/ceo-ingress-entry.js';
import { ENV_CEO_INGRESS_AUTH, type CeoClock } from '../../../agent-events/ceo-ingress.js';
import { openCeoMailDb } from '../../../els/ceo-channel-mail-watch.js';
import { CEO_ANSWER_SLA_MS, CEO_FAILover_TEXT } from '../../../els/ceo-channel.js';
import { ENV_CEO_ALLOW_CHAT, ENV_CEO_ALLOW_SENDER, ENV_CEO_TELEGRAM_TOKEN, startCeoChannelWiring } from '../../../els/ceo-ingress-wiring.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { postCeoTurnReply, type CeoTurnRef } from '../../../tui/ceo-turn-reply.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const id = 'CEO-TG-TO-ELS-OP-LIVE';
const legacyPid = 72264;

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!predicate()) {
    check(Date.now() < deadline, 'OP intake did not produce a seen receipt');
    await Bun.sleep(10);
  }
}

async function exercise(ctx: SimWorldScenarioContext, stateDir: string): Promise<void> {
  const source = join(ctx.universeRoot, 'legacy-bot-env.json');
  const serverEnv = join(ctx.universeRoot, 'els-env.json');
  const mailPath = join(ctx.universeRoot, 'mail.db');
  openMsgStore(mailPath).close();
  const logs: { event: string; data: Record<string, unknown> }[] = [];
  const pollers = new Set([legacyPid, legacyPid + 1]);
  const incoming: unknown[] = [];
  const sent: Array<{ chat_id: string; reply_to_message_id: number; text: string }> = [];
  let writeFails = false;
  let now = Date.now();
  const timers = new Map<() => void, number>();
  const clock: CeoClock = {
    now: () => now,
    after: (ms, fire) => { timers.set(fire, now + ms); return fire; },
    cancel: handle => { timers.delete(handle as () => void); },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [fire, at] of timers) if (at <= now) { timers.delete(fire); fire(); }
  };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const method = new URL(String(input)).pathname.split('/').at(-1);
    if (method === 'getUpdates') {
      if (pollers.has(legacyPid)) return Response.json({ ok: false, description: 'Conflict: another getUpdates request' }, { status: 409 });
      return Response.json({ ok: true, result: incoming.splice(0) });
    }
    check(method === 'sendMessage', 'Unexpected synthetic Telegram method');
    if (writeFails) return Response.json({ ok: false, description: 'Synthetic reply write failure' }, { status: 503 });
    sent.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true });
  }) as typeof fetch;
  const mailCursors: number[] = [];
  const boot = (env: NodeJS.ProcessEnv) => startCeoChannelWiring({
    env, stateDir, sideStateRoot: ctx.universeRoot, ws: 'sim', clock, fetchImpl,
    mailDb: () => {
      const mail = openCeoMailDb(mailPath);
      check(mail, 'Synthetic mail ledger is unavailable');
      return {
        ...mail,
        ceoRows: after => { mailCursors.push(after); return mail.ceoRows(after); },
      };
    },
    post: envelope => {
      const store = openMsgStore(mailPath);
      try { return store.post(envelope); } finally { store.close(); }
    },
    log: (event, data) => logs.push({ event, data }),
  });
  const bootFrom = (path: string) => {
    let env: NodeJS.ProcessEnv;
    try { env = JSON.parse(readFileSync(path, 'utf8')); } catch { env = { NODE_ENV: 'test' }; }
    return boot(env);
  };
  const assertInactive = (path: string) => {
    check(bootFrom(path) === undefined && logs.at(-1)?.event === 'ceo-channel-inactive', 'Failed environment read did not leave channel inactive');
  };
  assertInactive(source);
  assertInactive(serverEnv);
  writeFileSync(source, JSON.stringify({
    NODE_ENV: 'test',
    [ENV_CEO_TELEGRAM_TOKEN]: 'synthetic-existing-bot',
    [ENV_CEO_ALLOW_CHAT]: '555',
    [ENV_CEO_ALLOW_SENDER]: '777',
  }), { mode: 0o600 });
  copyFileSync(source, serverEnv);
  const mode = statSync(serverEnv).mode & 0o777;
  check(mode === 0o600, 'Copied environment must have mode 0600');
  ctx.recorder.event('ceo-env', { mode: '0600', source: 'existing synthetic bot', inactiveReads: 2 });

  let wiring = bootFrom(serverEnv);
  check(wiring, 'Copied environment did not activate channel');
  let listener: Awaited<ReturnType<typeof wireCeoIngressEntry>>;
  const turn = { sessionId: 'sim-op-eln', turnRunId: 'sim-op-turn' };
  try {
    const update = (updateId: number, messageId: number, line: string) => ({
      update_id: updateId, message: { message_id: messageId, date: Math.floor(now / 1000),
        text: line, chat: { id: 555, type: 'private' }, from: { id: 777 } },
    });
    const line = 'What landed in this release?';
    incoming.push(update(1, 9, line));
    check(await wiring.adapter.pollOnce() === 0 && wiring.adapter.offset() === 0, 'Conflicting poll advanced the offset');
    const telegramAudit = () => readFileSync(join(stateDir, 'ceo-telegram-audit.jsonl'), 'utf8');
    check(telegramAudit().includes('getUpdates failed Conflict'), 'Polling conflict was not recorded');
    pollers.delete(legacyPid);
    check(!pollers.has(legacyPid) && pollers.has(legacyPid + 1), 'Synthetic cutover stopped the wrong poller');
    ctx.recorder.event('ceo-poll-cutover', { conflict: true, stoppedPid: legacyPid });

    const opEnv = wiring.envFor('OP');
    let ref: CeoTurnRef | undefined;
    let input = '';
    type Intake = Parameters<Parameters<typeof wireCeoIngressEntry>[1]['onIntake']>[0];
    let intake: Intake | undefined;
    listener = await wireCeoIngressEntry({ ...opEnv, NODE_ENV: 'test' }, {
      enqueueNotice: (text, source, meta) => {
        if (source === 'ceo-ingress') { input = text; ref = meta?.ceo; }
        return { id: 'sim-op-input' };
      },
      knock: () => intake?.({ id: 'sim-op-input', status: 'accepted', turn }),
      onTransition: () => () => {},
      onIntake: fn => { intake = fn; return () => { intake = undefined; }; },
    });
    check(listener && await wiring.adapter.pollOnce() === 1, 'OP listener did not accept the Telegram update');
    await waitFor(() => logs.some(({ event, data }) =>
      event === 'ceo-receipt' && data.messageId === '9' && data.glyph === '👀'));
    check(ref && input.includes(line), 'The one-line request did not reach the authenticated OP turn');

    check(postCeoTurnReply({ ...ref, ...turn }, 'Release answer', opEnv[ENV_CEO_INGRESS_AUTH]!, mailPath), 'OP reply was not written to the ledger');
    writeFails = true;
    await wiring.scanMail();
    const db = new Database(join(stateDir, 'ceo-channel.db'), { readonly: true });
    try {
      check(db.query('SELECT reply_text FROM ceo_authorized_outbox WHERE chat_id = ? AND message_id = ?').get('555', '9'),
        'Failed Telegram write left no durable outbox record');
    } finally { db.close(); }
    check(telegramAudit().includes('sendReply failed Synthetic reply write failure'), 'Reply write failure was not recorded');
    wiring.stop();
    wiring = bootFrom(serverEnv);
    check(wiring && wiring.adapter.offset() === 2, 'Restart lost the durable Telegram cursor');
    writeFails = false;
    await wiring.scanMail();
    check(sent.length === 1 && sent[0]?.chat_id === '555' && sent[0]?.reply_to_message_id === 9
      && sent[0]?.text === 'Release answer', 'Restart did not deliver exactly one reply to the original conversation');
    check(mailCursors.at(-1) === 0, 'Restart did not catch up the mail ledger from boot');
    await wiring.scanMail();
    check((mailCursors.at(-1) ?? 0) > 0, 'Mail scan did not carry the settled cursor into the next pass');
    check(sent.length === 1, 'The settled mail row sent a duplicate reply');
    ctx.recorder.event('ceo-op-round-trip', { turn, seen: '👀', reply: sent[0], cursorAfterRestart: wiring.adapter.offset() });

    incoming.push(update(2, 10, 'Follow-up requiring takeover'));
    check(await wiring.adapter.pollOnce() === 1, 'Takeover fixture did not enter the channel');
    advance(CEO_ANSWER_SLA_MS - 1);
    check(!sent.some(reply => reply.reply_to_message_id === 10), 'Takeover triggered before five minutes');
    advance(1);
    check(sent.some(reply => reply.chat_id === '555' && reply.reply_to_message_id === 10 && reply.text === CEO_FAILover_TEXT),
      'Five-minute takeover was not sent to the original conversation');
    const mail = openMsgStore(mailPath);
    try {
      check(mail.db.query("SELECT id FROM msg_messages WHERE recipient = 'CLAUDE-OP' AND body LIKE ?")
        .get('%Follow-up requiring takeover%'), 'Five-minute takeover did not reach CLAUDE-OP');
    } finally { mail.close(); }
    ctx.recorder.event('ceo-takeover', { elapsedMs: CEO_ANSWER_SLA_MS, seat: 'CLAUDE-OP', messageId: 10 });
  } finally {
    await listener?.close();
    wiring?.stop();
  }
  rmSync(serverEnv);
  pollers.add(legacyPid);
  assertInactive(serverEnv);
  check(pollers.has(legacyPid) && pollers.has(legacyPid + 1), 'Synthetic legacy polling was not restored');
  ctx.recorder.event('ceo-rollback', { environmentRemoved: true, legacyPollerRestarted: true });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'CEO Telegram to ELS OP cutover and recovery with synthetic events',
  async run(ctx) {
    // The unix socket name must fit even when the SimKit universe has a long path.
    const stateDir = mkdtempSync(join('/tmp', 'ceo-tg-'));
    try {
      await exercise(ctx, stateDir);
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  },
}];
