// DR-PHONE-TRIGGER — the scene. The real DR bot poller (src/hq/dr-bot-poller.ts · pollOnce → handleUpdate) and the real failover door
// (src/hq/dr-failover-door.ts · doorRequest · doorTick · withDoorLock) over a fake Telegram and a fake control host
// (tailscale · curl · gcloud · the card command), one universe home per world.
// U1: /hq_move through getUpdates → one summary card with [시험][실제 이전][취소] · dry-run moves nothing · cancel closes a menu ·
//     [실제 이전] = doorRequest's FOV card · the tick without its YES moves nothing · YES (the second confirmation) → one start.
// F1 request read failure → recorded (set aside · ledger · crown told) · nothing moves.
// F2 request write failure → recorded (poller ledger · crown told) · no card · nothing moves · the menu stays usable.
// F3 two [실제 이전] at once → one FOV card; each press has its own record · two ticks on the YES at once → one start (the other: busy, rc 4).
// F4 poller restart (a fresh context on the same home) → the saved offset and menu carry over · the move completes after restart.
// G1 another chat, another user, another text, a button or a YES from a stranger → nothing is sent, recorded as an answer or moved.
// G2 a forged tag, the button of an older menu, the button on another message, an expired menu, a used button → refused, no card.
// G3 the HQ is healthy: no reason → refused · with a reason → a PLANNED card, moves only on its YES, the reason is in the decision ·
//     another STOP (the hold file) is never waived.
// G4 the crown's NO → the hold file, the old record format, no move · a NO on a [SIM] card holds nothing · a YES after the expiry moves nothing.
// F5 empty answers (no updates · getUpdates failure · no YES until expiry) → nothing moves · the expiry is recorded.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buttonData, pollOnce, readAudience, type Menu, type PollerDeps, type TgCall } from '../../../hq/dr-bot-poller.js';
import { doorContext, drFailoverDoorMain, homeIn, loadDoorPolicy, type DoorPorts } from '../../../hq/dr-failover-door.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const CHAT = 9001; const CROWN = 9002;

export interface World {
  home: string; cfg: string; deps: PollerDeps; tgCalls: { method: string; body: Record<string, unknown> }[]; runs: string[][];
  sent: string[]; clock: { t: number }; queued: unknown[]; nextUpdate: number; getUpdatesFail: boolean; ports: DoorPorts;
}

export function world(root: string, alive: boolean): World {
  const home = mkdtempSync(join(root, 'dr-home-'));
  const cfg = join(home, 'cfg');
  mkdirSync(join(home, '.elanous-hq', 'dr', 'decisions'), { recursive: true });
  mkdirSync(cfg, { recursive: true });
  writeFileSync(join(cfg, 'config.json'), JSON.stringify({
    hq: { hostName: 'control-1', standby: 'standby-1' },
    telegram: { channels: [{ name: 'dr', botToken: 'sim-only', chatId: CHAT, allowedUsers: [CROWN] }] },
  }));
  const clock = { t: Date.parse('2026-12-18T05:00:00.000Z') / 1000 };
  writeFileSync(join(home, '.elanous-hq', 'lease.json'), JSON.stringify({ holder: 'office-hq', generation: 16, renewedAt: clock.t - (alive ? 30 : 3600) }));
  const w = { home, cfg, clock, queued: [], nextUpdate: 1, getUpdatesFail: false, tgCalls: [], runs: [], sent: [] } as unknown as World;
  w.ports = {
    now: () => clock.t, home, env: {},
    readText: (path) => readFileSync(path, 'utf8'),
    send: async (text) => { w.sent.push(text); return { sent: true }; },
    run: (cmd, args) => {
      w.runs.push([cmd, ...args]);
      if (cmd === 'tailscale' && args[0] === 'status') return { status: 0, stdout: JSON.stringify({ BackendState: 'Running', MagicDNSSuffix: 'tn.example' }), stderr: '' };
      if (cmd === 'tailscale' && args[0] === 'ping') return alive ? { status: 0, stdout: 'pong', stderr: '' } : { status: 1, stdout: '', stderr: 'timed out' };
      if (cmd === 'curl') return alive ? { status: 0, stdout: '200', stderr: '' } : { status: 28, stdout: '000', stderr: '' };
      if (cmd === 'gcloud' && args[2] === 'describe') return { status: 0, stdout: 'TERMINATED\n', stderr: '' };
      if (cmd === 'gcloud' && args[2] === 'start') return { status: 0, stdout: '', stderr: '' };
      if (cmd === 'python3') return { status: 0, stdout: JSON.stringify({ ok: true, messageId: 77 }), stderr: '' };
      return { status: 1, stdout: '', stderr: 'unreadable' };
    },
  };
  restart(w);
  return w;
}

/** A fresh poller process on the same control host: new door context, same home (files are the only memory). */
export function restart(w: World): void {
  let mid = 500 + w.tgCalls.length;
  const tg: TgCall = async (method, body) => {
    w.tgCalls.push({ method, body });
    if (method === 'sendMessage') return { ok: true, result: { message_id: ++mid } };
    if (method === 'getUpdates') {
      if (w.getUpdatesFail) return { ok: false, description: 'Bad Gateway' };
      const r = w.queued; w.queued = []; return { ok: true, result: r };
    }
    return { ok: true };
  };
  const { c, observe } = doorContext(['--config-dir', w.cfg], w.ports, () => {});
  w.deps = { c, observe, tg, audience: () => readAudience(w.cfg, 'dr') };
}

export const dr = (w: World, ...p: string[]) => join(w.home, '.elanous-hq', 'dr', ...p);
export const msg = (w: World, text: string, from = CROWN, chat = CHAT) => ({ update_id: w.nextUpdate++, message: { message_id: 1, text, chat: { id: chat }, from: { id: from } } });
export const btn = (w: World, data: string, messageId: number, from = CROWN, chat = CHAT, text = '') =>
  ({ update_id: w.nextUpdate++, callback_query: { id: `q${w.nextUpdate}`, data, from: { id: from }, message: { message_id: messageId, text, chat: { id: chat } } } });
/** One poller pass over the given updates (the real getUpdates path). */
export const poll = async (w: World, ...updates: unknown[]) => { w.queued.push(...updates); return pollOnce(w.deps, 0); };
export const menu = (w: World): Menu => JSON.parse(readFileSync(dr(w, 'hq-move-menu.json'), 'utf8')) as Menu;
export const starts = (w: World) => w.runs.filter((r) => r[0] === 'gcloud' && r[3] === 'start').length;
export const cards = (w: World) => w.runs.filter((r) => r[0] === 'python3').length;
const fovId = (w: World) => { const a = w.runs.filter((r) => r[0] === 'python3').at(-1)!; return a[a.indexOf('--id') + 1]!; };
const decisions = (w: World) => readdirSync(dr(w, 'decisions')).length;
export const tick = (w: World) => drFailoverDoorMain(['tick', '--config-dir', w.cfg], w.deps.c.ports, () => {});
export const rows = (w: World, file: string): Record<string, unknown>[] =>
  existsSync(dr(w, file)) ? readFileSync(dr(w, file), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
export const events = (w: World) => rows(w, 'dr-bot-poller.jsonl').map((r) => String(r.event));
const doorActions = (w: World) => rows(w, 'failover-door.jsonl').map((r) => String(r.action));
export const lastSay = (w: World) => String(w.tgCalls.filter((x) => x.method === 'sendMessage').at(-1)?.body.text ?? '');

async function mainFlow(root: string) {
  const w = world(root, false);
  const first = await poll(w, msg(w, '/hq_move office dark'));
  const card = w.tgCalls.find((x) => x.method === 'sendMessage')!;
  const kb = (card.body.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]!.map((b) => b.callback_data.split(':')[2]);
  const m = menu(w);
  const dry = await poll(w, btn(w, buttonData(m, 'd'), m.messageId!));
  const afterDry = { starts: starts(w), cards: cards(w), decisions: decisions(w) };
  const real = await poll(w, btn(w, buttonData(m, 'r'), m.messageId!));
  const noYes = [await tick(w), starts(w)];
  const yes = await poll(w, btn(w, `dr:${fovId(w)}:yes`, 77));
  const applied = [await tick(w), starts(w), decisions(w)];
  // cancel on a fresh menu closes it: its [실제 이전] is refused and nothing more moves
  await poll(w, msg(w, '/hq_move'));
  const m2 = menu(w);
  const cancel = await poll(w, btn(w, buttonData(m2, 'c'), m2.messageId!), btn(w, buttonData(m2, 'r'), m2.messageId!));
  return { first, card: [['Door: OPEN', 'HQ office-hq', 'golden', 'backup LATEST', 'Expected gap:', 'office dark'].map((x) => String(card.body.text).includes(x)), kb], dry, afterDry, real, cards: cards(w), noYes, yes, applied, cancel, startsEnd: starts(w) };
}

async function summarySendCount(root: string) {
  const w = world(root, false);
  await poll(w, msg(w, '/hq_move office dark'));
  return w.tgCalls.filter((call) => call.method === 'sendMessage').length;
}

async function readFailure(root: string) {
  const w = world(root, false);
  await poll(w, msg(w, '/hq_move'));
  const m = menu(w);
  await poll(w, btn(w, buttonData(m, 'r'), m.messageId!));
  await poll(w, btn(w, `dr:${fovId(w)}:yes`, 77));
  writeFileSync(dr(w, 'failover-request.json'), '{torn');          // the request is unreadable when the tick reads it
  const rc = await tick(w);
  const aside = readdirSync(dr(w)).some((n) => n.startsWith('failover-request.unreadable-'));
  return [rc, starts(w), doorActions(w).at(-1), aside, w.sent.some((s) => s.includes('unreadable')), existsSync(dr(w, 'failover-request.json'))];
}

async function writeFailure(root: string) {
  const w = world(root, false);
  await poll(w, msg(w, '/hq_move'));
  const m = menu(w);
  mkdirSync(`${dr(w, 'failover-request.json')}.tmp-${process.pid}`); // the request cannot be written (a directory sits on its temporary name)
  const out = await poll(w, btn(w, buttonData(m, 'r'), m.messageId!));
  return [out, events(w).at(-1), lastSay(w).includes('not recorded'), cards(w), starts(w), menu(w).used];
}

async function concurrent(root: string) {
  const w = world(root, false);
  await poll(w, msg(w, '/hq_move'));
  const m = menu(w);
  const presses = await Promise.all([0, 1].map(() => pollOnce({ ...w.deps, tg: async (method, body) => {
    if (method === 'getUpdates') return { ok: true, result: [btn(w, buttonData(m, 'r'), m.messageId!)] };
    return w.deps.tg(method, body);
  } }, 0)));
  const outcomes = presses.flat().sort();
  const perPress = events(w).filter((e) => e.startsWith('request-')).length;
  const id = fovId(w);
  await poll(w, btn(w, `dr:${id}:yes`, 77));
  const ticks = (await Promise.all([tick(w), tick(w)])).sort();
  return { sent: outcomes.filter((o) => o === 'request-sent').length, other: outcomes.filter((o) => o !== 'request-sent'), perPress, cards: cards(w), ticks, starts: starts(w) };
}

async function restartFlow(root: string) {
  const w = world(root, false);
  await poll(w, msg(w, '/hq_move after restart'));
  const offsetBefore = JSON.parse(readFileSync(dr(w, 'tg-dr-state.json'), 'utf8')).offset;
  const m = menu(w);
  restart(w);                                                       // the poller process dies and comes back
  const real = await poll(w, btn(w, buttonData(m, 'r'), m.messageId!));
  const offsetAsked = (w.tgCalls.filter((x) => x.method === 'getUpdates').at(-1)!.body as { offset: number }).offset;
  restart(w);
  const yes = await poll(w, btn(w, `dr:${fovId(w)}:yes`, 77));
  restart(w);
  const rc = await tick(w);
  return [offsetAsked === offsetBefore, real, yes, rc, starts(w), events(w).includes('request-sent')];
}

const STRANGER = 9003; const ELSEWHERE = 9004;
const sends = (w: World) => w.tgCalls.filter((x) => x.method === 'sendMessage').length;
const holdFile = (w: World) => homeIn(w.home, w.deps.c.lp.paths.hold);
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;

async function strangers(root: string) {
  const w = world(root, false);
  const words = await poll(w, msg(w, '/hq_move', CROWN, ELSEWHERE), msg(w, '/hq_move', STRANGER), msg(w, 'move the HQ'), msg(w, '/hq_mover'));
  const silent = [sends(w), existsSync(dr(w, 'hq-move-menu.json'))];
  await poll(w, msg(w, '/hq_move'));
  const m = menu(w);
  const presses = await poll(w, btn(w, buttonData(m, 'r'), m.messageId!, STRANGER), btn(w, buttonData(m, 'r'), m.messageId!, CROWN, ELSEWHERE));
  const noCard = cards(w);
  await poll(w, btn(w, buttonData(m, 'r'), m.messageId!));
  const yes = await poll(w, btn(w, `dr:${fovId(w)}:yes`, 77, STRANGER), btn(w, `dr:${fovId(w)}:yes`, 77, CROWN, ELSEWHERE));
  return { words, silent, presses, noCard, yes, answers: rows(w, 'crown-answers.jsonl').length, tick: [await tick(w), starts(w)] };
}

async function badButtons(root: string) {
  const w = world(root, false);
  await poll(w, msg(w, '/hq_move'));
  const old = menu(w);
  await poll(w, msg(w, '/hq_move'));
  const m = menu(w);
  const [head, nonce, , dryTag] = buttonData(m, 'd').split(':');
  const forged = await poll(w, btn(w, `${head}:${nonce}:r:${dryTag}`, m.messageId!), btn(w, `${head}:${nonce}:r:${'0'.repeat(16)}`, m.messageId!));
  const stale = await poll(w, btn(w, buttonData(old, 'r'), old.messageId!), btn(w, buttonData(old, 'r'), m.messageId!));
  const elsewhere = await poll(w, btn(w, buttonData(m, 'r'), m.messageId! + 1));
  const untouched = [cards(w), starts(w), menu(w).used, existsSync(dr(w, 'failover-request.json'))];
  w.clock.t = m.expiresAt - 1;
  const lastSecond = await poll(w, btn(w, buttonData(m, 'd'), m.messageId!));
  w.clock.t = m.expiresAt;
  const expired = await poll(w, ...(['d', 'r', 'c'] as const).map((act) => btn(w, buttonData(m, act), m.messageId!)));
  const none = cards(w);
  await poll(w, msg(w, '/hq_move'));
  const live = menu(w);
  const twice = await poll(w, btn(w, buttonData(live, 'r'), live.messageId!), btn(w, buttonData(live, 'r'), live.messageId!));
  return { forged, stale, elsewhere, untouched, lastSecond, expired, none, twice, cards: cards(w), starts: starts(w) };
}

async function configuredMenuExpiry(root: string) {
  const w = world(root, false);
  // Feed the production policy reader a non-default phone.menu_ttl_min, not a manufactured expiry.
  w.deps.c.dp = loadDoorPolicy(undefined, path => {
    const policy = readFileSync(path, 'utf8');
    const configured = policy.replace(/(menu_ttl_min:\s*)\d+(?:\.\d+)?/, '$12');
    if (configured === policy) throw new Error('expected to configure phone.menu_ttl_min to 2');
    return configured;
  });
  const created = w.clock.t;
  await poll(w, msg(w, '/hq_move'));
  const m = menu(w);
  w.clock.t = created + 119;
  const before = await poll(w, btn(w, buttonData(m, 'd'), m.messageId!));
  w.clock.t = created + 120;
  const at = await poll(w, btn(w, buttonData(m, 'r'), m.messageId!));
  w.clock.t = created + 121;
  const after = await poll(w, btn(w, buttonData(m, 'r'), m.messageId!));
  return { duration: m.expiresAt - created, before, at, after, cards: cards(w), starts: starts(w), request: existsSync(dr(w, 'failover-request.json')) };
}

async function healthyHq(root: string) {
  const w = world(root, true);
  await poll(w, msg(w, '/hq_move'));
  const says = lastSay(w).includes('CLOSED (HQ healthy)');
  const bare = menu(w);
  const noReason = [await poll(w, btn(w, buttonData(bare, 'r'), bare.messageId!)), lastSay(w).includes('needs a reason'), cards(w), existsSync(dr(w, 'failover-request.json'))];
  await poll(w, msg(w, '/hq_move office power work'));
  const m = menu(w);
  const asked = [await poll(w, btn(w, buttonData(m, 'r'), m.messageId!)), readJson(dr(w, 'failover-request.json')).planned, w.runs.filter((r) => r[0] === 'python3').at(-1)?.at(-1)?.includes('PLANNED')];
  const noYes = [await tick(w), starts(w), decisions(w)];
  await poll(w, btn(w, `dr:${fovId(w)}:yes`, 77));
  const applied = [await tick(w), starts(w)];
  const files = readdirSync(dr(w, 'decisions'));
  const why = String(readJson(dr(w, 'decisions', files[0] ?? 'none')).reason);
  const held = world(root, true);
  writeFileSync(holdFile(held), '{}\n');
  await poll(held, msg(held, '/hq_move office power work'));
  const h = menu(held);
  const stop = [await poll(held, btn(held, buttonData(h, 'r'), h.messageId!)), cards(held), starts(held)];
  return { says, noReason, asked, noYes, applied, decision: [files.length, why.includes('PLANNED'), why.includes('office power work')], stop };
}

async function crownSaysNo(root: string) {
  const ask = async () => { const w = world(root, false); await poll(w, msg(w, '/hq_move')); const m = menu(w); await poll(w, btn(w, buttonData(m, 'r'), m.messageId!)); return w; };
  const w = await ask();
  const id = fovId(w);
  const no = await poll(w, btn(w, `dr:${id}:no`, 77));
  const { at, ...record } = rows(w, 'crown-answers.jsonl').at(-1)!;
  const declined = [await tick(w), starts(w), decisions(w), doorActions(w).at(-1), existsSync(holdFile(w)), existsSync(dr(w, 'failover-request.json'))];
  const sim = await ask();
  await poll(sim, btn(sim, 'dr:FOV-rehearsal:no', 77, CROWN, CHAT, '[SIM] rehearsal'));
  const late = await ask();
  late.clock.t = Number(readJson(dr(late, 'failover-request.json')).expiresAt);
  await poll(late, btn(late, `dr:${fovId(late)}:yes`, 77));
  return { no, record: { ...record, id: record.id === id }, stamped: typeof at === 'string', declined, simHold: existsSync(holdFile(sim)), late: [await tick(late), starts(late), doorActions(late).at(-1)] };
}

async function emptyAnswers(root: string) {
  const w = world(root, false);
  const none = await poll(w);
  w.getUpdatesFail = true;
  const failed = await pollOnce(w.deps, 0);
  w.getUpdatesFail = false;
  await poll(w, msg(w, '/hq_move'));
  const m = menu(w);
  await poll(w, btn(w, buttonData(m, 'r'), m.messageId!));
  const waiting = [await tick(w), starts(w)];
  w.clock.t += 24 * 3600;                                          // no YES ever comes: the request expires
  const expired = [await tick(w), starts(w), doorActions(w).at(-1), w.sent.some((s) => s.includes('expired'))];
  return { none, failed, waiting, expired };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot;
  const summarySends = await summarySendCount(root);
  if (summarySends !== 1) {
    return { ok: false, reason: 'Authorized /hq_move summary-card sendMessage count', diff: `expected 1, observed ${summarySends}` };
  }
  const seen = {
    main: await mainFlow(root), readFail: await readFailure(root), writeFail: await writeFailure(root),
    concurrent: await concurrent(root), restart: await restartFlow(root), empty: await emptyAnswers(root),
    strangers: await strangers(root), badButtons: await badButtons(root), configuredExpiry: await configuredMenuExpiry(root), healthy: await healthyHq(root), no: await crownSaysNo(root),
  };
  ctx.recorder.event('dr-phone-trigger', seen);
  const expected = {
    main: {
      first: ['menu-sent'], card: [[true, true, true, true, true, true], ['d', 'r', 'c']], dry: ['dry-run'], afterDry: { starts: 0, cards: 0, decisions: 0 },
      real: ['request-sent'], cards: 1, noYes: [0, 0], yes: ['answer:yes'], applied: [0, 1, 1], cancel: ['cancelled', 'refused:used:cancel'], startsEnd: 1,
    },
    readFail: [1, 0, 'request-unreadable', true, true, false],
    writeFail: [['request-failed'], 'request-failed', true, 0, 0, null],
    concurrent: { sent: 1, other: ['busy'], perPress: 2, cards: 1, ticks: [0, 4], starts: 1 },
    restart: [true, ['request-sent'], ['answer:yes'], 0, 1, true],
    empty: { none: [], failed: ['getUpdates-fail'], waiting: [0, 0], expired: [0, 0, 'expired', true] },
    strangers: { words: ['ignored:chat', 'ignored:user', 'ignored:text', 'ignored:text'], silent: [0, false], presses: ['refused:audience', 'refused:audience'],
      noCard: 0, yes: ['refused:audience', 'refused:audience'], answers: 0, tick: [0, 0] },
    badButtons: { forged: ['refused:bad-tag', 'refused:bad-tag'], stale: ['refused:stale-nonce', 'refused:stale-nonce'], elsewhere: ['refused:other-message'],
      untouched: [0, 0, null, false], lastSecond: ['dry-run'], expired: ['refused:expired', 'refused:expired', 'refused:expired'], none: 0,
      twice: ['request-sent', 'refused:used:real'], cards: 1, starts: 0 },
    configuredExpiry: { duration: 120, before: ['dry-run'], at: ['refused:expired'], after: ['refused:expired'], cards: 0, starts: 0, request: false },
    healthy: { says: true, noReason: [['request-refused'], true, 0, false], asked: [['request-sent'], true, true], noYes: [0, 0, 0], applied: [0, 1],
      decision: [1, true, true], stop: [['request-refused'], 0, 0] },
    no: { no: ['answer:no'], record: { event: 'crown-answer', id: true, answer: 'no', sim: false, messageId: 77, hold: true }, stamped: true,
      declined: [0, 0, 0, 'declined', true, false], simHold: false, late: [0, 0, 'expired'] },
  };
  if (JSON.stringify(seen.configuredExpiry) !== JSON.stringify(expected.configuredExpiry)) {
    return { ok: false, reason: 'Configured menu expiry', diff: JSON.stringify({ expected: expected.configuredExpiry, observed: seen.configuredExpiry }) };
  }
  return JSON.stringify(seen) === JSON.stringify(expected) ? { ok: true }
    : { ok: false, reason: 'DR phone trigger evidence', diff: JSON.stringify({ seen, expected }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-DR-PHONE-TRIGGER-PROOF', title: 'DR-PHONE-TRIGGER: /hq_move card → double YES → one start; read/write failure, concurrency, restart and empty answers never move silently', run },
];
