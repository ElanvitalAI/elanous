#!/usr/bin/env bun
// DR-PHONE-TRIGGER (0.4.18 · P0 · owner OP → GUARDIAN · 대표 12-16 «옮길 수 있는 트리거 길이 늘 살아 있어야 · 폰에서 편하게 dream 에 트리거») —
// the DR bot's one consumer on the control host (replaces ~/elanous-dr/dr-tg.py poll · systemd --user, see `unit`).
//   bun src/hq/dr-bot-poller.ts poll  [--config-dir <dir>]    long-poll loop (the bot's only getUpdates consumer)
//   bun src/hq/dr-bot-poller.ts once  [--config-dir <dir>]    one getUpdates pass (diagnosis)
//   bun src/hq/dr-bot-poller.ts unit  [--config-dir <dir>]    print the systemd --user unit (never installs it)
// S: the cloud move could only be started from a shell on the control host; the old poller dropped every text message.
// C: the crown, away with a phone only, had no way to ask the control host for the move.
// Q: one text on the DR bot that shows the state and offers the move — and never moves anything on one tap or a forged button?
// A: `/hq_move [reason]` from the crown chat and an allowed user (both from the control host config · never code) → one summary card
//    (HQ · door · materials · expected gap) with [dry-run] [real move] [cancel]. Buttons carry a nonce ⊕ HMAC tag bound to that card,
//    expire (phone.menu_ttl_min) and [real move]/[cancel] are single-use. [real move] = doorRequest → the FOV YES/NO card; its YES (the
//    second confirmation) is applied by the door tick with every guard again. A healthy HQ (door CLOSED by hq-down only) → a PLANNED
//    request, which needs a reason line. Legacy `dr:<id>:yes|no` buttons keep dr-tg.py's record (crown-answers.jsonl · hold on live NO).
// 세 얼굴: 관측 = state_dir/dr-bot-poller.jsonl (one row per handled update · no chat id · no token) · 판단 근거 = the door's guards on
//          every card · 수복과 인계 = the door ledger and tick (this poller never writes a decision or starts a VM itself).
// No shadow mode — this is the live poller; tests drive it with a fake Telegram and a fake control host.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { kst } from './dr-ladder.js';
import { doorContext, doorRequest, doorStart, extraStatus, homeIn, judgeDoor, printObservation, withDoorLock, type Ctx, type DoorObservation } from './dr-failover-door.js';

// ── ports ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Telegram Bot API call — the token never leaves the port. */
export type TgCall = (method: string, body: Record<string, unknown>, timeoutMs?: number) => Promise<{ ok?: boolean; result?: unknown; description?: string }>;
/** Who may talk to the bot: the channel's chat and its allowed users (ids as strings). */
export interface Audience { chatId: string; allowed: Set<string> }

export interface PollerDeps { c: Ctx; observe: () => DoorObservation; tg: TgCall; audience: () => Audience | null; random?: (n: number) => Buffer }

interface TgUser { id?: number | string }
interface TgMessage { message_id?: number; text?: string; chat?: { id?: number | string }; from?: TgUser }
interface TgUpdate { update_id: number; message?: TgMessage; callback_query?: { id: string; data?: string; from?: TgUser; message?: TgMessage } }

/** The DR channel of the control host config (telegram.channels[name]) — same reader shape as dr-tg.py. */
export function readAudience(configDir: string, channel: string): (Audience & { token: string }) | null {
  try {
    const cfg = JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8')) as { telegram?: { channels?: { name?: string; botToken?: string; chatId?: number | string; allowedUsers?: (number | string)[] }[] } };
    const ch = cfg.telegram?.channels?.find((x) => x.name === channel);
    const id = (v: unknown) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^-?\d+$/.test(v)) ? String(v) : null;
    const chatId = id(ch?.chatId);
    // Fail closed: no token · no numeric chat id · an allowed list with a non-numeric entry → no audience (every update ignored).
    if (!ch?.botToken || chatId === null) return null;
    const users = (ch.allowedUsers?.length ? ch.allowedUsers : [ch.chatId]).map(id);
    if (users.some((u) => u === null)) return null;
    return { token: ch.botToken, chatId, allowed: new Set(users as string[]) };
  } catch { return null; }
}

/** Live Telegram: the token is read from the config on every call (a rotated token needs no restart). */
export function liveTg(configDir: string, channel: string, fetchImpl: typeof fetch = fetch): TgCall {
  return async (method, body, timeoutMs = 20_000) => {
    const a = readAudience(configDir, channel);
    if (!a) return { ok: false, description: `no telegram channel ${channel}` };
    try {
      const r = await fetchImpl(`https://api.telegram.org/bot${a.token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
      return await r.json() as { ok?: boolean; result?: unknown; description?: string };
    } catch (e) { return { ok: false, description: (e as Error).name || 'error' }; }
  };
}

// ── state files (under the ladder's state_dir) ───────────────────────────────────────────────────────────────────────────

const dirOf = (c: Ctx) => homeIn(c.ports.home, c.lp.paths.stateDir);
const fileOf = (c: Ctx, rel: string) => join(dirOf(c), rel);
function writeAtomic(path: string, body: string): void { const tmp = `${path}.tmp-${process.pid}`; writeFileSync(tmp, body, { mode: 0o600 }); renameSync(tmp, path); }
function row(c: Ctx, r: Record<string, unknown>): void {
  mkdirSync(dirOf(c), { recursive: true });
  appendFileSync(fileOf(c, c.dp.phone.files.ledger), `${JSON.stringify({ at: kst(c.ports.now()).full, ...r })}\n`);
}

export interface Menu { nonce: string; secret: string; createdAt: number; expiresAt: number; messageId: number | null; reason: string; used: string | null }
const readMenu = (c: Ctx): Menu | null => { try { return JSON.parse(c.ports.readText(fileOf(c, c.dp.phone.files.menu))) as Menu; } catch { return null; } };
const saveMenu = (c: Ctx, m: Menu) => { mkdirSync(dirOf(c), { recursive: true }); writeAtomic(fileOf(c, c.dp.phone.files.menu), `${JSON.stringify(m)}\n`); };

// ── button signature ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type MenuAct = 'd' | 'r' | 'c';
export const tagOf = (secret: string, nonce: string, act: string) => createHmac('sha256', Buffer.from(secret, 'hex')).update(`hm:${nonce}:${act}`).digest('hex').slice(0, 16);
export const buttonData = (m: Pick<Menu, 'nonce' | 'secret'>, act: MenuAct) => `hm:${m.nonce}:${act}:${tagOf(m.secret, m.nonce, act)}`;

/** A menu button is good only for the open menu: same nonce · valid tag · the same message · not expired · not used. */
export function verifyButton(m: Menu | null, data: string, messageId: number | undefined, nowSec: number): { ok: true; act: MenuAct } | { ok: false; why: string } {
  const p = /^hm:([0-9a-f]{12}):([drc]):([0-9a-f]{16})$/.exec(data);
  if (!p) return { ok: false, why: 'malformed' };
  if (!m) return { ok: false, why: 'no-menu' };
  const [, nonce, act, tag] = p as unknown as [string, string, MenuAct, string];
  if (nonce !== m.nonce) return { ok: false, why: 'stale-nonce' };
  const want = Buffer.from(tagOf(m.secret, nonce, act)); const got = Buffer.from(tag);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, why: 'bad-tag' };
  if (m.messageId === null || messageId !== m.messageId) return { ok: false, why: 'other-message' };
  if (nowSec >= m.expiresAt) return { ok: false, why: 'expired' };
  if (m.used) return { ok: false, why: `used:${m.used}` };
  return { ok: true, act };
}

// ── handlers ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const clip = (s: string, n = 3500) => (s.length > n ? `${s.slice(0, n)}\n…` : s);
function capture(c: Ctx): { c: Ctx; lines: string[] } { const lines: string[] = []; return { c: { ...c, out: (l) => lines.push(l) }, lines }; }

export function commandMatch(text: string, command: string): { reason: string } | null {
  const esc = command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`^${esc}(?:@\\w+)?(?:\\s+([\\s\\S]*))?$`).exec(text.trim());
  return m ? { reason: (m[1] ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) } : null;
}

async function sendMenu(d: PollerDeps, a: Audience, reason: string): Promise<string> {
  const { c } = d;
  const o = d.observe();
  const j = judgeDoor(o, c.lp, c.dp);
  const cap = capture(c);
  printObservation(cap.c, o, j);
  const materials = extraStatus(c).map((l) => l.trim().replace(/^·\s+/, ''));
  const now = c.ports.now();
  const rnd = d.random ?? randomBytes;
  const m: Menu = { nonce: rnd(6).toString('hex'), secret: rnd(32).toString('hex'), createdAt: now, expiresAt: now + c.dp.phone.menuTtlMin * 60, messageId: null, reason, used: null };
  const stops = j.guards.filter((g) => !g.ok).map((g) => g.id);
  const planned = !j.open && stops.length === 1 && stops[0] === 'hq-down';
  const text = clip([
    `🧭 HQ move menu · ${kst(now).full} · buttons expire ${kst(m.expiresAt).hm}`,
    `Door: ${j.open ? 'OPEN — the HQ is down by the ladder rule' : planned ? 'CLOSED (HQ healthy) — [real move] = a PLANNED move' : `CLOSED (${stops.join(', ')}) — a move would be refused`}`,
    ...cap.lines.slice(1).map((l) => l.trim()),
    ...materials,
    `Expected gap: ${c.dp.phone.expectedGap}`,
    `Reason: ${reason || (j.open ? '(none given)' : '(none — a planned move needs `/hq_move <reason>`)')}`,
    '[real move] sends the YES/NO card · its YES is the second confirmation · nothing moves on this card alone',
  ].join('\n'));
  const kb = { inline_keyboard: [[{ text: '🧪 시험(dry-run)', callback_data: buttonData(m, 'd') }, { text: '🚚 실제 이전', callback_data: buttonData(m, 'r') }, { text: '✖ 취소', callback_data: buttonData(m, 'c') }]] };
  const r = await d.tg('sendMessage', { chat_id: a.chatId, text, reply_markup: kb, disable_web_page_preview: true });
  const mid = (r.result as { message_id?: number } | undefined)?.message_id;
  if (!r.ok || typeof mid !== 'number') { row(c, { event: 'menu-failed', why: String(r.description ?? '?').slice(0, 120) }); return 'menu-failed'; }
  saveMenu(c, { ...m, messageId: mid });
  row(c, { event: 'menu-sent', nonce: m.nonce, door: j.open ? 'open' : planned ? 'closed-healthy' : 'closed', reason });
  return 'menu-sent';
}

async function say(d: PollerDeps, a: Audience, text: string) { await d.tg('sendMessage', { chat_id: a.chatId, text: clip(text), disable_web_page_preview: true }); }
async function closeButtons(d: PollerDeps, chatId: unknown, messageId: unknown, label: string) {
  await d.tg('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [[{ text: label, callback_data: 'dr:noop:noop' }]] } });
}

async function onMenuButton(d: PollerDeps, a: Audience, q: NonNullable<TgUpdate['callback_query']>): Promise<string> {
  const { c } = d;
  const m = readMenu(c);
  const v = verifyButton(m, q.data ?? '', q.message?.message_id, c.ports.now());
  if (!v.ok) {
    row(c, { event: 'button-refused', why: v.why });
    await d.tg('answerCallbackQuery', { callback_query_id: q.id, text: v.why === 'expired' ? '만료 — /hq_move 다시' : '무효한 버튼 — /hq_move 다시' });
    if (v.why === 'expired' && m && q.message?.message_id === m.messageId) await closeButtons(d, q.message?.chat?.id, q.message?.message_id, `⌛ 만료 ${kst(m.expiresAt).hm}`);
    return `refused:${v.why}`;
  }
  const menu = m as Menu;
  const hm = kst(c.ports.now()).hm;
  if (v.act === 'd') {
    await d.tg('answerCallbackQuery', { callback_query_id: q.id, text: '시험 중…' });
    const cap = capture(c);
    const r = await doorStart(cap.c, d.observe(), { apply: false, reason: 'phone dry-run' });
    row(c, { event: 'dry-run', nonce: menu.nonce, rc: r.rc });
    await say(d, a, `🧪 dry-run · ${kst(c.ports.now()).full} · nothing was written, no VM was touched\n${cap.lines.map((l) => l.trim()).join('\n')}`);
    return 'dry-run';
  }
  if (v.act === 'c') {
    saveMenu(c, { ...menu, used: 'cancel' });
    row(c, { event: 'cancelled', nonce: menu.nonce });
    await d.tg('answerCallbackQuery', { callback_query_id: q.id, text: '취소됨' });
    await closeButtons(d, q.message?.chat?.id, q.message?.message_id, `✖ 취소 ${hm} — 아무것도 움직이지 않음`);
    return 'cancelled';
  }
  // [real move]: one door request (the FOV card · its YES applies at the tick). A healthy HQ → planned (needs a reason).
  await d.tg('answerCallbackQuery', { callback_query_id: q.id, text: '요청 중…' });
  const o = d.observe();
  const jj = judgeDoor(o, c.lp, c.dp);
  const open = jj.open;
  const healthyOnly = !open && jj.guards.filter((g) => !g.ok).every((g) => g.id === 'hq-down');
  const reason = menu.reason || (open ? 'crown /hq_move (phone · no reason given)' : '');
  const cap = capture(c);
  let rc: number;
  try {
    rc = await withDoorLock(cap.c, 'phone-request', () => doorRequest(cap.c, o, reason ? `crown /hq_move · ${reason}` : '', { planned: true, by: 'crown-phone' }));
  } catch (e) {
    // The request could not be written (or the lock could not be taken): record it, tell the crown, keep the menu usable — nothing moved.
    const why = String((e as { code?: string }).code ?? (e as Error).message ?? e).slice(0, 120);
    row(c, { event: 'request-failed', nonce: menu.nonce, why });
    await say(d, a, `⛔ move request not recorded (${why}) — nothing moved · press [실제 이전] again or /hq_move`);
    return 'request-failed';
  }
  if (rc === 4) { row(c, { event: 'request-busy', nonce: menu.nonce }); await say(d, a, '⏳ the door is busy (another action) — press [실제 이전] again in a minute'); return 'busy'; }
  if (rc === 5) {
    saveMenu(c, { ...menu, used: 'real' });
    row(c, { event: 'request-uncertain', nonce: menu.nonce, rc });
    await closeButtons(d, q.message?.chat?.id, q.message?.message_id, `⚠ 요청됨 ${hm} — 원장 확인`);
    await say(d, a, '⚠️ The request was saved and the YES/NO card was sent, but the door ledger write failed. Check the request and ledgers before taking further action.');
    return 'request-uncertain';
  }
  saveMenu(c, { ...menu, used: 'real' });
  if (rc === 5) {
    row(c, { event: 'request-partial', nonce: menu.nonce, rc });
    await closeButtons(d, q.message?.chat?.id, q.message?.message_id, `⚠ 요청 확인 ${hm}`);
    await say(d, a, '⚠ Request saved and FOV card sent, but the ledger write failed. Check the existing request and card before retrying; its YES can still trigger the move.');
    return 'request-partial';
  }
  row(c, { event: rc === 0 ? 'request-sent' : 'request-refused', nonce: menu.nonce, rc, planned: healthyOnly, reason });
  await closeButtons(d, q.message?.chat?.id, q.message?.message_id, rc === 0 ? `✔ 이전 요청 ${hm} — 새 카드의 YES 가 두 번째 확인` : `⛔ 거절 ${hm}`);
  const last = cap.lines.filter((l) => /^(request|card)/.test(l)).at(-1) ?? cap.lines.at(-1) ?? '';
  if (rc !== 0) await say(d, a, `⛔ move not requested · ${last}${healthyOnly && !reason ? '\nA planned move (HQ healthy) needs a reason: /hq_move <reason>' : ''}`);
  return rc === 0 ? 'request-sent' : 'request-refused';
}

/** The legacy YES/NO card answer — the exact record dr-tg.py kept (the door's crownAnswer reads it · a live NO writes the hold). */
async function onLegacyButton(d: PollerDeps, q: NonNullable<TgUpdate['callback_query']>): Promise<string> {
  const { c } = d;
  const mm = /^dr:([^:]*):(.*)$/.exec(q.data ?? '');
  const cid = mm?.[1] ?? ''; const ans = mm?.[2] ?? '';
  if (cid === 'noop') { await d.tg('answerCallbackQuery', { callback_query_id: q.id }); return 'noop'; }
  if (!cid || (ans !== 'yes' && ans !== 'no')) { await d.tg('answerCallbackQuery', { callback_query_id: q.id, text: '무효' }); row(c, { event: 'button-refused', why: 'malformed-legacy' }); return 'refused:malformed'; }
  const msg = q.message ?? {};
  const sim = (msg.text ?? '').startsWith('[SIM]');
  const at = kst(c.ports.now()).full;
  const dir = dirOf(c);
  mkdirSync(dir, { recursive: true });
  const rec: Record<string, unknown> = { at, event: 'crown-answer', id: cid, answer: ans, sim, messageId: msg.message_id };
  const hold = !sim && ans === 'no';
  if (hold) { writeFileSync(homeIn(c.ports.home, c.lp.paths.hold), `${JSON.stringify({ at, by: 'CROWN', card: cid })}\n`); rec.hold = true; }
  appendFileSync(join(dir, c.dp.files.crownAnswers), `${JSON.stringify(rec)}\n`);
  appendFileSync(join(dir, 'ledger.jsonl'), `${JSON.stringify({ at, source: sim ? 'sim' : 'live', runner: 'crown-button', decision: cid, answer: ans, hold })}\n`);
  await d.tg('answerCallbackQuery', { callback_query_id: q.id, text: `기록됨: ${ans.toUpperCase()}` });
  await closeButtons(d, msg.chat?.id, msg.message_id, `✔ ${ans.toUpperCase()} 기록 ${kst(c.ports.now()).hm}`);
  return `answer:${ans}`;
}

/** One update → one outcome word (tests read it · the ledger keeps the row). Anything not from the crown audience is ignored silently. */
export async function handleUpdate(d: PollerDeps, u: TgUpdate): Promise<string> {
  const a = d.audience();
  if (!a) { row(d.c, { event: 'no-audience' }); return 'no-audience'; }
  const q = u.callback_query;
  if (q) {
    const who = String(q.from?.id ?? '');
    const chat = String(q.message?.chat?.id ?? '');
    if (!a.allowed.has(who) || chat !== a.chatId) {
      await d.tg('answerCallbackQuery', { callback_query_id: q.id, text: '권한 없음' });
      row(d.c, { event: 'button-refused', why: !a.allowed.has(who) ? 'user' : 'chat' });
      return 'refused:audience';
    }
    if ((q.data ?? '').startsWith('hm:')) return onMenuButton(d, a, q);
    if ((q.data ?? '').startsWith('dr:')) return onLegacyButton(d, q);
    await d.tg('answerCallbackQuery', { callback_query_id: q.id, text: '무효' });
    return 'refused:unknown-button';
  }
  const msg = u.message;
  if (!msg) return 'ignored:other';
  const chatOk = String(msg.chat?.id ?? '') === a.chatId; const userOk = a.allowed.has(String(msg.from?.id ?? ''));
  const cmd = typeof msg.text === 'string' ? commandMatch(msg.text, d.c.dp.phone.command) : null;
  if (!chatOk || !userOk || !cmd) { row(d.c, { event: 'ignored', why: !chatOk ? 'chat' : !userOk ? 'user' : 'text' }); return `ignored:${!chatOk ? 'chat' : !userOk ? 'user' : 'text'}`; }
  return sendMenu(d, a, cmd.reason);
}

/** One getUpdates pass: the offset is saved after every update (a crash re-reads at most one). */
export async function pollOnce(d: PollerDeps, timeoutSec = 30): Promise<string[]> {
  const { c } = d;
  const offFile = fileOf(c, c.dp.phone.files.offset);
  let st: { offset: number } = { offset: 0 };
  try { st = JSON.parse(c.ports.readText(offFile)) as { offset: number }; } catch { st = { offset: 0 }; }
  const j = await d.tg('getUpdates', { offset: st.offset, timeout: timeoutSec, allowed_updates: ['callback_query', 'message'] }, (timeoutSec + 15) * 1000);
  if (!j.ok || !Array.isArray(j.result)) { process.stderr.write(`${kst(c.ports.now()).full} getUpdates fail ${String(j.description ?? '').slice(0, 80)}\n`); return ['getUpdates-fail']; }
  const out: string[] = [];
  for (const u of j.result as TgUpdate[]) {
    st.offset = u.update_id + 1;
    mkdirSync(dirOf(c), { recursive: true });
    writeAtomic(offFile, JSON.stringify(st));
    try { out.push(await handleUpdate(d, u)); } catch (e) { out.push('error'); row(c, { event: 'error', why: String((e as Error).message ?? e).slice(0, 160) }); }
  }
  return out;
}

export function systemdUnit(repoRoot: string, bunPath: string, configDir: string): string {
  return ['[Unit]', 'Description=elanous DR bot poller (DR-PHONE-TRIGGER · the bot\'s single getUpdates consumer · /hq_move menu ⊕ YES/NO answers)',
    'After=network-online.target', '[Service]', `WorkingDirectory=${repoRoot}`, `ExecStart=${bunPath} ${join(repoRoot, 'src/hq/dr-bot-poller.ts')} poll --config-dir ${configDir}`,
    'Restart=always', 'RestartSec=10', '[Install]', 'WantedBy=default.target', ''].join('\n');
}

export async function drBotPollerMain(argv: readonly string[]): Promise<number> {
  const sub = argv[0];
  if (sub !== 'poll' && sub !== 'once' && sub !== 'unit') { console.log('usage: dr-bot-poller poll | once | unit [--config-dir <dir>]'); return 2; }
  const { c, configDir, observe } = doorContext(argv, undefined, (l) => console.log(l));
  if (sub === 'unit') { process.stdout.write(systemdUnit(resolve(import.meta.dir, '../..'), process.execPath, configDir)); return 0; }
  const ch = c.dp.phone.channel;
  const d: PollerDeps = { c, observe, tg: liveTg(configDir, ch), audience: () => readAudience(configDir, ch) };
  if (!existsSync(join(configDir, 'config.json'))) { console.error(`dr-bot-poller: no config at ${configDir}`); return 2; }
  if (sub === 'once') { console.log((await pollOnce(d, 0)).join(' ') || 'no updates'); return 0; }
  for (;;) {
    const r = await pollOnce(d, 30);
    if (r[0] === 'getUpdates-fail') await Bun.sleep(5_000);
  }
}

if (import.meta.main) drBotPollerMain(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(`dr-bot-poller: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; });
