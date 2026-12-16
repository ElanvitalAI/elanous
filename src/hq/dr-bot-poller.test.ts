// DR-PHONE-TRIGGER — the DR bot poller: /hq_move menu (crown chat ⊕ allowed user only) · signed single-use expiring buttons ·
// [real move] = doorRequest's FOV card, applied only after its YES (double confirmation) · planned move on a healthy HQ · legacy YES/NO.
// Sim scenes: a fake Telegram and a fake control host (the door's real code · fake tailscale/curl/gcloud/card door).
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buttonData, commandMatch, handleUpdate, pollOnce, readAudience, tagOf, verifyButton, type Menu, type PollerDeps, type TgCall } from './dr-bot-poller.js';
import { doorContext, drFailoverDoorMain, type DoorPorts } from './dr-failover-door.js';

const CHAT = '9001'; const CROWN = '9002'; const STRANGER = '9003';

interface Sim {
  home: string; deps: PollerDeps; tgCalls: { method: string; body: Record<string, unknown> }[]; runs: string[][]; sent: string[];
  clock: { t: number }; alive: { v: boolean }; nextUpdate: number; queued: unknown[];
}

function sim(o: { alive: boolean }): Sim {
  const home = mkdtempSync(join(tmpdir(), 'dr-bot-'));
  const cfg = join(home, 'cfg');
  mkdirSync(join(home, '.elanous-hq', 'dr', 'decisions'), { recursive: true });
  mkdirSync(cfg, { recursive: true });
  writeFileSync(join(cfg, 'config.json'), JSON.stringify({ hq: { hostName: 'control-1', standby: 'standby-1' } }));
  const clock = { t: Math.floor(Date.now() / 1000) };
  const alive = { v: o.alive };
  writeFileSync(join(home, '.elanous-hq', 'lease.json'), JSON.stringify({ holder: 'office-hq', generation: 16, renewedAt: clock.t - (o.alive ? 30 : 3600) }));
  const runs: string[][] = []; const sent: string[] = [];
  const ports: DoorPorts = {
    now: () => clock.t, home, env: {},
    readText: (path) => readFileSync(path, 'utf8'),
    send: async (text) => { sent.push(text); return { sent: true }; },
    run: (cmd, args) => {
      runs.push([cmd, ...args]);
      if (cmd === 'tailscale' && args[0] === 'status') return { status: 0, stdout: JSON.stringify({ BackendState: 'Running', MagicDNSSuffix: 'tn.example' }), stderr: '' };
      if (cmd === 'tailscale' && args[0] === 'ping') return alive.v ? { status: 0, stdout: 'pong from x', stderr: '' } : { status: 1, stdout: '', stderr: 'ping "x" timed out' };
      if (cmd === 'curl') return alive.v ? { status: 0, stdout: '200', stderr: '' } : { status: 28, stdout: '000', stderr: '' };
      if (cmd === 'gcloud' && args[2] === 'describe') return { status: 0, stdout: 'TERMINATED\n', stderr: '' };
      if (cmd === 'gcloud' && args[2] === 'start') return { status: 0, stdout: '', stderr: '' };
      if (cmd === 'python3') return { status: 0, stdout: JSON.stringify({ ok: true, messageId: 77 }), stderr: '' };
      return { status: 1, stdout: '', stderr: 'unreadable' };
    },
  };
  const tgCalls: Sim['tgCalls'] = [];
  let mid = 500;
  const s = { queued: [] as unknown[] } as Sim;
  const tg: TgCall = async (method, body) => {
    tgCalls.push({ method, body });
    if (method === 'sendMessage') return { ok: true, result: { message_id: ++mid } };
    if (method === 'getUpdates') { const r = s.queued; s.queued = []; return { ok: true, result: r }; }
    return { ok: true };
  };
  const { c, observe } = doorContext(['--config-dir', cfg], ports, () => {});
  Object.assign(s, { home, deps: { c, observe, tg, audience: () => ({ chatId: CHAT, allowed: new Set([CROWN]) }) }, tgCalls, runs, sent, clock, alive, nextUpdate: 1 });
  return s;
}

const text = (s: Sim, body: string, from = CROWN, chat = CHAT) => handleUpdate(s.deps, { update_id: s.nextUpdate++, message: { message_id: 1, text: body, chat: { id: Number(chat) }, from: { id: Number(from) } } });
const press = (s: Sim, data: string, messageId: number, from = CROWN, chat = CHAT, msgText = '') =>
  handleUpdate(s.deps, { update_id: s.nextUpdate++, callback_query: { id: `q${s.nextUpdate}`, data, from: { id: Number(from) }, message: { message_id: messageId, text: msgText, chat: { id: Number(chat) } } } });
const menu = (s: Sim): Menu => JSON.parse(readFileSync(join(s.home, '.elanous-hq', 'dr', 'hq-move-menu.json'), 'utf8')) as Menu;
const starts = (s: Sim) => s.runs.filter((r) => r[0] === 'gcloud' && r[3] === 'start').length;
const cards = (s: Sim) => s.runs.filter((r) => r[0] === 'python3');
const decisions = (s: Sim) => readdirSync(join(s.home, '.elanous-hq', 'dr', 'decisions'));
const tick = (s: Sim) => drFailoverDoorMain(['tick', '--config-dir', join(s.home, 'cfg')], s.deps.c.ports, () => {});
const fovId = (s: Sim) => { const a = cards(s).at(-1)!; return a[a.indexOf('--id') + 1]!; };
const says = (s: Sim) => s.tgCalls.filter((x) => x.method === 'sendMessage').map((x) => String(x.body.text));

describe('commandMatch · verifyButton (pure)', () => {
  test('only the policy command (with an optional @bot suffix) matches; the rest is the reason', () => {
    expect(commandMatch('/hq_move', '/hq_move')).toEqual({ reason: '' });
    expect(commandMatch('/hq_move@elan_bot  office power  cut ', '/hq_move')).toEqual({ reason: 'office power cut' });
    expect(commandMatch('/hq_moveX', '/hq_move')).toBeNull();
    expect(commandMatch('please /hq_move', '/hq_move')).toBeNull();
    expect(commandMatch('/start', '/hq_move')).toBeNull();
  });
  const m: Menu = { nonce: 'a1b2c3d4e5f6', secret: '11'.repeat(32), createdAt: 100, expiresAt: 700, messageId: 42, reason: '', used: null };
  test('a good button verifies; forged tag · other nonce · other message · expired · used are refused', () => {
    expect(verifyButton(m, buttonData(m, 'r'), 42, 200)).toEqual({ ok: true, act: 'r' });
    expect(verifyButton(m, `hm:${m.nonce}:r:${tagOf(m.secret, m.nonce, 'd')}`, 42, 200)).toEqual({ ok: false, why: 'bad-tag' });   // a dry-run tag reused for real
    expect(verifyButton(m, `hm:${m.nonce}:r:${'0'.repeat(16)}`, 42, 200)).toEqual({ ok: false, why: 'bad-tag' });
    expect(verifyButton(m, buttonData({ ...m, nonce: 'ffffffffffff' }, 'r'), 42, 200)).toEqual({ ok: false, why: 'stale-nonce' });
    expect(verifyButton(m, buttonData(m, 'r'), 43, 200)).toEqual({ ok: false, why: 'other-message' });
    expect(verifyButton(m, buttonData(m, 'r'), 42, 700)).toEqual({ ok: false, why: 'expired' });
    expect(verifyButton({ ...m, used: 'cancel' }, buttonData(m, 'r'), 42, 200)).toEqual({ ok: false, why: 'used:cancel' });
    expect(verifyButton(m, 'hm:zz:r:1', 42, 200)).toEqual({ ok: false, why: 'malformed' });
    expect(verifyButton(null, buttonData(m, 'r'), 42, 200)).toEqual({ ok: false, why: 'no-menu' });
    expect(buttonData(m, 'r').length).toBeLessThanOrEqual(64);   // Telegram callback_data limit
  });
});

describe('sim scenes — the crown audience only', () => {
  test('another chat · another user · another text → ignored, no reply, no card', async () => {
    const s = sim({ alive: false });
    expect(await text(s, '/hq_move', CROWN, '1234')).toBe('ignored:chat');
    expect(await text(s, '/hq_move', STRANGER)).toBe('ignored:user');
    expect(await text(s, 'move the hq please')).toBe('ignored:text');
    expect(s.tgCalls).toEqual([]);
    expect(cards(s)).toEqual([]);
    expect(existsSync(join(s.home, '.elanous-hq', 'dr', 'hq-move-menu.json'))).toBe(false);
  });
  test('a button pressed by a stranger (or in another chat) is refused, even with a valid signature', async () => {
    const s = sim({ alive: false });
    await text(s, '/hq_move power cut');
    const m = menu(s);
    expect(await press(s, buttonData(m, 'r'), m.messageId!, STRANGER)).toBe('refused:audience');
    expect(await press(s, buttonData(m, 'r'), m.messageId!, CROWN, '1234')).toBe('refused:audience');
    expect(cards(s)).toEqual([]);
    expect(menu(s).used).toBeNull();
  });
});

describe('sim scenes — HQ down (door OPEN): menu → real → FOV card → YES → apply', () => {
  test('the menu shows the door and the three buttons; nothing is written', async () => {
    const s = sim({ alive: false });
    expect(await text(s, '/hq_move office dark')).toBe('menu-sent');
    const card = s.tgCalls.find((x) => x.method === 'sendMessage')!;
    expect(String(card.body.text)).toContain('Door: OPEN');
    expect(String(card.body.text)).toContain('Expected gap:');
    const kb = (card.body.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]!;
    expect(kb.map((b) => b.callback_data.split(':')[2])).toEqual(['d', 'r', 'c']);
    expect(decisions(s)).toEqual([]);
    expect(starts(s)).toBe(0);
  });
  test('[real move] without the second YES → apply 0 (tick does nothing) · with YES → one start', async () => {
    const s = sim({ alive: false });
    await text(s, '/hq_move office dark');
    const m = menu(s);
    expect(await press(s, buttonData(m, 'r'), m.messageId!)).toBe('request-sent');
    expect(cards(s).length).toBe(1);
    expect(await tick(s)).toBe(0);
    expect(starts(s)).toBe(0);
    expect(decisions(s)).toEqual([]);
    // a second press of the same button: single use
    expect(await press(s, buttonData(m, 'r'), m.messageId!)).toBe('refused:used:real');
    expect(cards(s).length).toBe(1);
    // the second confirmation = YES on the FOV card (recorded by this poller's legacy handler) → the tick applies once
    expect(await press(s, `dr:${fovId(s)}:yes`, 77)).toBe('answer:yes');
    expect(await tick(s)).toBe(0);
    expect(starts(s)).toBe(1);
    expect(decisions(s).length).toBe(1);
    const dec = JSON.parse(readFileSync(join(s.home, '.elanous-hq', 'dr', 'decisions', decisions(s)[0]!), 'utf8'));
    expect(dec.reason).toContain('office dark');
    expect(dec.reason).not.toContain('PLANNED');
  });
  test('[dry-run] sends the plan and changes nothing (and can be pressed again)', async () => {
    const s = sim({ alive: false });
    await text(s, '/hq_move');
    const m = menu(s);
    expect(await press(s, buttonData(m, 'd'), m.messageId!)).toBe('dry-run');
    expect(await press(s, buttonData(m, 'd'), m.messageId!)).toBe('dry-run');
    expect(says(s).at(-1)).toContain('dry-run');
    expect(says(s).at(-1)).toContain('PLAN');
    expect(starts(s)).toBe(0); expect(decisions(s)).toEqual([]); expect(cards(s)).toEqual([]);
  });
  test('[cancel] closes the menu; its [real move] is then refused · nothing moves', async () => {
    const s = sim({ alive: false });
    await text(s, '/hq_move');
    const m = menu(s);
    expect(await press(s, buttonData(m, 'c'), m.messageId!)).toBe('cancelled');
    expect(await press(s, buttonData(m, 'r'), m.messageId!)).toBe('refused:used:cancel');
    expect(cards(s)).toEqual([]); expect(starts(s)).toBe(0);
  });
  test('an expired menu refuses every button', async () => {
    const s = sim({ alive: false });
    await text(s, '/hq_move');
    const m = menu(s);
    s.clock.t = m.expiresAt;
    expect(await press(s, buttonData(m, 'r'), m.messageId!)).toBe('refused:expired');
    expect(await press(s, buttonData(m, 'd'), m.messageId!)).toBe('refused:expired');
    expect(cards(s)).toEqual([]); expect(starts(s)).toBe(0);
  });
  test('a new /hq_move replaces the menu: the old card\'s buttons are stale', async () => {
    const s = sim({ alive: false });
    await text(s, '/hq_move');
    const old = menu(s);
    await text(s, '/hq_move');
    expect(await press(s, buttonData(old, 'r'), old.messageId!)).toBe('refused:stale-nonce');
    expect(cards(s)).toEqual([]);
  });
});

describe('sim scenes — HQ healthy (door CLOSED): planned move', () => {
  test('no reason → refused (no card) · the crown is told to add one', async () => {
    const s = sim({ alive: true });
    await text(s, '/hq_move');
    expect(says(s)[0]).toContain('PLANNED');
    const m = menu(s);
    expect(await press(s, buttonData(m, 'r'), m.messageId!)).toBe('request-refused');
    expect(cards(s)).toEqual([]);
    expect(says(s).at(-1)).toContain('needs a reason');
  });
  test('with a reason → PLANNED FOV card · YES → apply with hq-down waived and the reason recorded', async () => {
    const s = sim({ alive: true });
    await text(s, '/hq_move office move day');
    const m = menu(s);
    expect(await press(s, buttonData(m, 'r'), m.messageId!)).toBe('request-sent');
    const cardText = cards(s)[0]![cards(s)[0]!.indexOf('--text') + 1]!;
    expect(cardText).toContain('PLANNED');
    expect(await tick(s)).toBe(0);
    expect(starts(s)).toBe(0);                                  // no second YES → nothing
    await press(s, `dr:${fovId(s)}:yes`, 77);
    expect(await tick(s)).toBe(0);
    expect(starts(s)).toBe(1);
    const dec = JSON.parse(readFileSync(join(s.home, '.elanous-hq', 'dr', 'decisions', decisions(s)[0]!), 'utf8'));
    expect(dec.reason).toContain('PLANNED');
    expect(dec.reason).toContain('office move day');
    expect(dec.incident_id).toStartWith('INC-DOOR-PLANNED-');
    const doorLedger = readFileSync(join(s.home, '.elanous-hq', 'dr', 'failover-door.jsonl'), 'utf8');
    expect(doorLedger).toContain('"planned":true');
  });
  test('a typed apply never gets the planned waiver (healthy HQ → refused)', async () => {
    const s = sim({ alive: true });
    const lines: string[] = [];
    const rc = await drFailoverDoorMain(['start', '--apply', '--config-dir', join(s.home, 'cfg')], { ...s.deps.c.ports, env: { DR_FAILOVER_CONFIRM: 'TRANSFER' } }, (l) => lines.push(l));
    expect(rc).toBe(3);
    expect(starts(s)).toBe(0);
  });
});

describe('review s1 · s2', () => {
  test('HQ down but a hold file closes the door → refused with the hold reason, never «needs a reason»', async () => {
    const s = sim({ alive: false });
    writeFileSync(join(s.home, '.elanous-hq', 'dr', 'hold'), '{}\n');
    await text(s, '/hq_move');
    const m = menu(s);
    expect(await press(s, buttonData(m, 'r'), m.messageId!)).toBe('request-refused');
    expect(says(s).at(-1)).not.toContain('needs a reason');
    expect(says(s).at(-1)).toContain('no-hold');
    expect(cards(s)).toEqual([]);
  });
  test('HQ healthy and a hold file → refused (no planned waiver past another STOP)', async () => {
    const s = sim({ alive: true });
    writeFileSync(join(s.home, '.elanous-hq', 'dr', 'hold'), '{}\n');
    await text(s, '/hq_move office move');
    const m = menu(s);
    expect(await press(s, buttonData(m, 'r'), m.messageId!)).toBe('request-refused');
    expect(cards(s)).toEqual([]);
  });
  test('config with a null/empty chat id or a non-numeric allowed user → no audience (fail closed)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dr-aud-'));
    const put = (ch: Record<string, unknown>) => writeFileSync(join(dir, 'config.json'), JSON.stringify({ telegram: { channels: [{ name: 'dr', botToken: 'x', ...ch }] } }));
    put({ chatId: null }); expect(readAudience(dir, 'dr')).toBeNull();
    put({ chatId: '' }); expect(readAudience(dir, 'dr')).toBeNull();
    put({ chatId: 5, allowedUsers: ['5', 'everyone'] }); expect(readAudience(dir, 'dr')).toBeNull();
    put({ chatId: 5 }); expect([...readAudience(dir, 'dr')!.allowed]).toEqual(['5']);
    put({ chatId: '-100', allowedUsers: [7] }); expect(readAudience(dir, 'dr')!.chatId).toBe('-100');
  });
});

describe('legacy YES/NO buttons — the dr-tg.py record', () => {
  test('a live NO writes the hold and the crown-answers row · [SIM] records only', async () => {
    const s = sim({ alive: false });
    expect(await press(s, 'dr:FOV-x:no', 5)).toBe('answer:no');
    expect(existsSync(join(s.home, '.elanous-hq', 'dr', 'hold'))).toBe(true);
    const rows = readFileSync(join(s.home, '.elanous-hq', 'dr', 'crown-answers.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows.at(-1)).toMatchObject({ event: 'crown-answer', id: 'FOV-x', answer: 'no', sim: false, hold: true });
    const s2 = sim({ alive: false });
    await press(s2, 'dr:SIM-1:no', 5, CROWN, CHAT, '[SIM] drill');
    expect(existsSync(join(s2.home, '.elanous-hq', 'dr', 'hold'))).toBe(false);
    expect(await press(s2, 'dr:noop:noop', 5)).toBe('noop');
    expect(await press(s2, 'dr:FOV-x:maybe', 5)).toBe('refused:malformed');
  });
});

describe('pollOnce — offset saved per update · no secrets in the ledger', () => {
  test('updates are handled in order and the offset moves past them', async () => {
    const s = sim({ alive: false });
    s.queued = [
      { update_id: 10, message: { message_id: 1, text: 'hi', chat: { id: Number(CHAT) }, from: { id: Number(CROWN) } } },
      { update_id: 11, message: { message_id: 2, text: '/hq_move', chat: { id: Number(CHAT) }, from: { id: Number(CROWN) } } },
    ];
    expect(await pollOnce(s.deps, 0)).toEqual(['ignored:text', 'menu-sent']);
    expect(JSON.parse(readFileSync(join(s.home, '.elanous-hq', 'dr', 'tg-dr-state.json'), 'utf8'))).toEqual({ offset: 12 });
    const ledger = readFileSync(join(s.home, '.elanous-hq', 'dr', 'dr-bot-poller.jsonl'), 'utf8');
    expect(ledger).not.toContain(CHAT); expect(ledger).not.toContain(CROWN);
  });
});
