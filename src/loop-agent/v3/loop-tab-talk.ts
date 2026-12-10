// LOOP-TAB-TALK (대표 12-01 09:5x «탭과 루프 에이전트가 차이가 없으려면 직접 루프 에이전트를 표시하는 탭에서 발화를 넣을 수 있도록»).
//
// S: a loop agent shows in els as a tab (`els loop open <agent>` → `eln loop view <id>` · SUP space) but it was read-only — a
//    person reached GUARDIAN only by `eln msg post --to GUARDIAN`, from another terminal, and saw its answer nowhere in the tab.
// C: everything a conversation needs already exists: the agent answers its own inbox on every tick (own-inbox.ts · reply_to ·
//    seen), the context bus keeps the CEO's raw words (`ceo-request`), the trigger registry wakes an agent when a watched file
//    changes. Missing: an input line in the tab, a proof that the line was typed by the person (not any process that can write
//    into the pane), and the thread drawn back into the same tab.
// A: this module — no new agent, no new protocol:
//    · tabSpeakerVerdict — the speaker is the person only when (a) the view runs in an els pane and the server says the pane's
//      newest bytes came from the owner's attach stream within SPEAKER_KEY_FRESH_MS (core.ts personKeyAt · machine lanes reset
//      it), or (b) the view runs in the person's own terminal outside els (stdin ⊕ stdout a TTY · no pane env · the server's
//      owner-token file is ours — human-terminal-auth.ts). Anything else is refused with one repair line.
//    · sayToLoopAgent — the existing doors: one mail (from CROWN · kind request · intent request · origin human) to the agent's
//      address ⊕ the raw words as one `ceo-request` on the OP bus (source els-loop-tab · refs msg:<id> loop:<ADDR>) ⊕ the agent's
//      wake.signal touched (agent-trigger.ts withTabWake adds it to the agent's wake) → the next registry tick runs the agent,
//      its own-inbox pass answers with reply_to → the reply lands in the thread this view draws.
//    · threadRows — the conversation drawn in the tab: speaker requests (CROWN · OP · CLAUDE-OP) to the agent and its replies.
//
// 세 얼굴: 관측 = the mail row ⊕ its receipts (`eln msg receipts <id>`) ⊕ the bus item (`eln bus search`) ⊕ the tab's «대화» section /
//   판단 근거 = the server's key clocks (status personKeyAt · machineInputAt) or the owner-token file — never the typed text / 수복과
//   인계 = a refused line stays in the input (nothing posted) with a repair line · a bus or wake failure never undoes the mail
//   (the agent's own cadence still answers) · the result line says which step failed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MsgStore } from '../../msg/msg-store.js';
import { agentHome } from '../memory.js';

/** The mail sender for the person typing in a loop tab (대표). */
export const TAB_SPEAKER = 'CROWN';
/** Seats whose requests to an agent (and its replies to them) are the tab's conversation. */
export const THREAD_SPEAKERS: readonly string[] = [TAB_SPEAKER, 'OP', 'CLAUDE-OP'];
/** The surface name on the bus and the mail ref. */
export const TAB_SURFACE = 'els-loop-tab';
/** A person's Enter reaches the view a few ms after the server wrote it; older than this it is not «the key just pressed». */
export const SPEAKER_KEY_FRESH_MS = 5_000; // not-policy: a transport bound (server write → pane read), not a behaviour knob
/** One spoken line at most this long (the mail body bound is the ledger's; a tab line is one thought). */
export const TAB_LINE_MAX = 2_000; // not-policy: a display/input bound

export const wakeSignalPath = (stateRoot: string, id: string): string => join(agentHome(stateRoot, id), 'wake.signal');

// ── who is speaking ─────────────────────────────────────────────────────────────────────────────────────────────────

/** What the view knows about where it runs and who wrote last. */
export interface SpeakerProbe {
  /** The els pane the view runs in (ELANOUS_ELS_PANE) · null = not in an els pane. */
  readonly pane: string | null;
  /** The server's key clocks for that pane (status) · null = the server did not answer. */
  readonly keys: { readonly personKeyAt: number | null; readonly machineInputAt: number | null } | null;
  /** Outside a pane: stdin and stdout are a terminal and the server's owner-token file is ours (humanOwnerToken). */
  readonly ownerTerminal: boolean;
  readonly now: number;
}
export type SpeakerVerdict = { readonly ok: true; readonly speaker: string; readonly via: 'owner-attach' | 'owner-terminal' } | { readonly ok: false; readonly line: string };

const REPAIR_PANE = '사람 터미널(els attach)에서 직접 친 줄만 보낸다 — 다른 자리·프로그램은 우편으로: eln msg post --from <내 자리> --to <주소> --kind request \'<말>\'';

/** Pure: may this line be sent as the person's words? */
export function tabSpeakerVerdict(p: SpeakerProbe): SpeakerVerdict {
  if (p.pane === null) {
    return p.ownerTerminal ? { ok: true, speaker: TAB_SPEAKER, via: 'owner-terminal' }
      : { ok: false, line: `✕ 보내지 않음 — 이 화면은 사람 터미널이 아니다(파이프·스크립트) · ${REPAIR_PANE}` };
  }
  if (!p.keys) return { ok: false, line: `✕ 보내지 않음 — els 서버가 누가 쳤는지 답하지 않았다 · 잠시 뒤 다시 Enter · ${REPAIR_PANE}` };
  const { personKeyAt, machineInputAt } = p.keys;
  if (personKeyAt === null) return { ok: false, line: `✕ 보내지 않음 — 이 탭에 사람 키 입력이 없다(기계 입력) · ${REPAIR_PANE}` };
  if (machineInputAt !== null && machineInputAt > personKeyAt) return { ok: false, line: `✕ 보내지 않음 — 마지막 입력이 기계 입력이다 · ${REPAIR_PANE}` };
  if (p.now - personKeyAt > SPEAKER_KEY_FRESH_MS) return { ok: false, line: `✕ 보내지 않음 — 방금 친 Enter 가 사람 키로 확인되지 않았다 · 다시 Enter · ${REPAIR_PANE}` };
  return { ok: true, speaker: TAB_SPEAKER, via: 'owner-attach' };
}

/** The key clocks out of an els `status` answer (JSON message) · null = unreadable. Pure. */
export function keysFromStatus(message: string): SpeakerProbe['keys'] {
  try {
    const j = JSON.parse(message) as { personKeyAt?: unknown; machineInputAt?: unknown };
    const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    return { personKeyAt: num(j.personKeyAt), machineInputAt: num(j.machineInputAt) };
  } catch { return null; }
}

// ── saying it ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface SayDeps {
  readonly store: MsgStore;
  readonly stateRoot: string;
  readonly agentId: string;
  readonly address: string;
  readonly speaker: string;
  readonly text: string;
  readonly now: Date;
  /** The bus write (production: busPost on the OP space) · returns the item id · throws on failure. Absent = no bus write. */
  bus?(input: { type: 'ceo-request'; from: string; body: string; source: string; refs: string[] }): string | null;
}
export type SayResult =
  | { readonly ok: true; readonly msgId: number; readonly busId: string | null; readonly woke: boolean; readonly line: string }
  | { readonly ok: false; readonly line: string };

/** Post the person's line through the agent's existing doors. Never throws. */
export function sayToLoopAgent(d: SayDeps): SayResult {
  const text = d.text.replace(/\s+/gu, ' ').trim();
  if (!text) return { ok: false, line: '✕ 빈 줄은 보내지 않는다' };
  if (text.length > TAB_LINE_MAX) return { ok: false, line: `✕ ${TAB_LINE_MAX}자가 넘는다 — 긴 글은 파일로 쓰고 우편에 경로를 적는다` };
  let msgId: number;
  try {
    msgId = d.store.post({ from: d.speaker, to: d.address, body: text, kind: 'request', intent: 'request', refs: [`surface:${TAB_SURFACE}`],
      origin: { kind: 'human', seat: d.speaker } }, { dedupe: false }).id;
  } catch (e) { return { ok: false, line: `✕ 우편을 쓰지 못했다(${e instanceof Error ? e.message : String(e)}) · eln msg post --to ${d.address} 로 다시` }; }
  const notes: string[] = [];
  let busId: string | null = null;
  if (d.bus) {
    try { busId = d.bus({ type: 'ceo-request', from: 'CEO', body: text, source: TAB_SURFACE, refs: [`msg:${msgId}`, `loop:${d.address}`] }); }
    catch { notes.push('버스 기록 실패(우편은 갔다)'); }
  }
  let woke = false;
  try {
    const p = wakeSignalPath(d.stateRoot, d.agentId);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, `${JSON.stringify({ at: d.now.toISOString(), msg: msgId, by: d.speaker })}\n`);
    woke = true;
  } catch { notes.push('깨움 신호 실패(자기 주기에 답한다)'); }
  return { ok: true, msgId, busId, woke, line: `→ #${msgId} ${d.address} 에 보냄${woke ? ' · 지금 깨움 신호' : ''}${notes.length ? ` · ${notes.join(' · ')}` : ''}` };
}

// ── the thread drawn in the tab ─────────────────────────────────────────────────────────────────────────────────────

export interface ThreadRow {
  readonly id: number; readonly at: string; readonly from: string; readonly to: string; readonly kind: string | null; readonly replyTo: number | null; readonly body: string;
  /** ELAN-VIEW-UX-1209: the 대표 crown directive id this mail carries (pinned on top of the tab's conversation) · absent = none. */
  readonly crown?: string | null;
}

/**
 * The newest `max` conversation rows between the agent and the speakers, oldest first (null = unreadable): their requests to it ·
 * everything it sent them (replies AND the lines it starts itself — ELAN-VIEW-UX-1209 «엘란이 먼저 거는 말») · any 대표 crown directive
 * to it. A ledger without the crown column (older store) reads the same rows without the crown mark.
 */
export function threadRows(store: MsgStore, addresses: readonly string[], max: number, speakers: readonly string[] = THREAD_SPEAKERS): ThreadRow[] | null {
  if (!addresses.length || !speakers.length) return [];
  const a = addresses.map(() => '?').join(','); const s = speakers.map(() => '?').join(',');
  type Raw = { id: number; sender: string; recipient: string; kind: string | null; reply_to: number | null; body: string; created_at: string; crown_directive?: string | null };
  const read = (crown: boolean): Raw[] => store.db.query(`SELECT id, sender, recipient, kind, reply_to, body, created_at${crown ? ', crown_directive' : ''} FROM msg_messages
      WHERE (recipient IN (${a}) AND sender IN (${s}) AND (kind = 'request' OR intent = 'request'))
         OR (sender IN (${a}) AND recipient IN (${s}))${crown ? `
         OR (recipient IN (${a}) AND crown_directive IS NOT NULL AND crown_directive <> '')` : ''}
      ORDER BY id DESC LIMIT ?`).all(...addresses, ...speakers, ...addresses, ...speakers, ...(crown ? addresses : []), max) as Raw[];
  let rows: Raw[];
  try { rows = read(true); } catch { try { rows = read(false); } catch { return null; } }
  return rows.reverse().map(r => ({ id: r.id, at: r.created_at, from: r.sender, to: r.recipient, kind: r.kind, replyTo: r.reply_to, body: r.body,
    ...(r.crown_directive ? { crown: r.crown_directive } : {}) }));
}
