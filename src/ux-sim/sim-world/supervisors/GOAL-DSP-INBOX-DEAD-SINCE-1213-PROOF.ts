// GOAL-DSP-INBOX-DEAD-SINCE-1213-PROOF (OP 12-19 · cell DSP-INBOX-DEAD-SINCE-1213) — a loop coordinator's own-inbox pass reads the
// requests that arrived this tick even when its box is deep and its answer cursor sits far below the 6 h window.
// S: 12-19 live — DSP answer cursor 290,379 (mail ids ≈ 442,000) · 6 OP requests (#442039…#442494) unread with no reply · the fold
//    ledger's last row 12-13 · 100+ unread since the 11-12 broadcasts. The pager walked OLDER one 512-row page a tick and came back to
//    the head only at the bottom of the box; the fold had no cursor in the live tick and re-read the oldest (all acked) page forever.
// C: the tick ran (observe · act · supply) — only the mail it was handed never reached the voice.
// Q: with a deep box (700 old rows · 100 «ALL» broadcasts) and a damaged cursor, does the next bounded tick answer every fresh OP
//    request once, never again, and does the backlog drain — and with the old pager does it answer none (repair off = RED)?
// A: core — 5 OP requests (3 with a deadline · 2 without) → 5 replies in tick 1, one per request · tick 2 = 0 voice turns on them ·
//    the 100 broadcasts drain · fold — 520 already-acked oldest rows then 40 old broadcasts (under the disposition cap, so only the fold
//    can take them) → acked through the live fold cursor · edge — a garbage cursor and a cursor above the head both read the head ·
//    universe — the live entry liveOwnInboxPass (agent home cursor files · shipped policies) on a real MsgStore under a real tick
//    budget · repair off (legacyPager: the old pager ⊕ no fold cursor) → 0 replies on the next tick and 0 broadcasts folded.
// No shadow mode — the pass is the live code; only the LLM voice and the clock are synthetic.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { agentHome } from '../../../loop-agent/memory.js';
import type { OwnInboxVoice } from '../../../loop-agent/own-inbox.js';
import type { VoiceMessage } from '../../../loop-agent/runtime.js';
import { budget, withTickBudget } from '../../../kit/tick-clock/index.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-19T12:00:00.000Z');
const MIN = 60_000; // one minute in ms (the scene clock unit)
const DAY = 24 * 60 * MIN;
const OLD_BROADCASTS = 100; // Source: live DSP unread 12-19 — 100+ rows since the 11-12 ALL broadcasts
const OLD_FILLER = 520;     // just deeper than graphs/policies/inbox-backlog-disposition.yaml tick_scan_rows (512)
const ACKED_FLOOR = 520;    // fold world: the oldest page (tick_scan_rows 512) is all acked
const FOLD_BROADCASTS = 40; // fold world: under unread_cap (50) — the disposition does not run, only the fold can take them

interface World { store: MsgStore; root: string; home: string; clock: { now: number }; requests: number[]; broadcasts: number[] }

function world(root: string, shape: 'deep' | 'fold'): World {
  const clock = { now: T0 - 8 * DAY };
  mkdirSync(root, { recursive: true });
  const store = new MsgStore(join(root, 'msg', 'messages.db'), { now: () => new Date(clock.now) });
  const broadcasts: number[] = [];
  const post = (from: string, kind: string, body: string): number => { const id = store.post({ from, to: 'DSP', kind, intent: 'info', body }, { dedupe: false }).id; clock.now += MIN; return id; };
  if (shape === 'fold') for (let i = 0; i < ACKED_FLOOR; i++) store.ackMessage('DSP', post(`HAND-${String(i % 30).padStart(2, '0')}`, 'status', `읽은 손 상태 ${i}`));
  for (let i = 0; i < (shape === 'deep' ? OLD_BROADCASTS : FOLD_BROADCASTS); i++) broadcasts.push(post('OP', 'bulletin', `[연방 공보 ${i}] 모든 리더 — 옛 방송`));
  if (shape === 'deep') for (let i = 0; i < OLD_FILLER; i++) post(`HAND-${String(i % 30).padStart(2, '0')}`, 'status', `손 상태 ${i}`);
  clock.now = T0 - 10 * MIN;
  const lists = [['#48201', '#48205', '#48162'], ['#43816', '#43813'], ['#48098'], ['#47001'], ['#47002', '#47003']];
  const requests = lists.map((prs, i) => store.post({
    from: 'OP', to: 'DSP', kind: 'request', intent: 'request', needsAck: true,
    // r1: two of the five carry no deadline — each is still answered on its own
    ...(i < 3 ? { deadlineAt: new Date(T0 + 60 * MIN).toISOString(), doneWhen: '목록 PR 전부 수리 칸 등록 또는 수리 불가 사유 회신' } : {}),
    body: `[OP · 수리 목록 ${i + 1}] ${prs.join(' ')} — 작은 수리로 손 배정` }, { dedupe: false }).id);
  clock.now = T0;
  const home = agentHome(root, 'dsp');
  mkdirSync(home, { recursive: true });
  return { store, root, home, clock, requests, broadcasts };
}

const repliesTo = (store: MsgStore, id: number): number =>
  (store.db.query(`SELECT COUNT(*) AS n FROM msg_messages WHERE sender = 'DSP' AND reply_to = ?`).get(id) as { n: number }).n;
const acked = (store: MsgStore, ids: readonly number[]): number => ids.filter(id => store.explicitAck('DSP', id) === 'acked').length;

async function tick(w: World, repaired: boolean, voiced: number[]): Promise<void> {
  const voice = async (m: VoiceMessage): Promise<OwnInboxVoice> => {
    if (typeof m.id === 'number') voiced.push(m.id);
    return { reply: `받음 — 수리 목록을 칸으로 돌린다 · 근거 msg:${m.id}`, refs: [], folded: false, model: 'sim-voice' };
  };
  await withTickBudget(budget('mail', { mail: 600 }), () => liveOwnInboxPass('dsp', {
    stateRoot: w.root, now: new Date(w.clock.now), voice, fallback: { address: 'DSP', l0: 'OP' }, l0: 'OP',
    openStore: () => ({ store: w.store, close() {} }), requestCells: false, // the pager is under test, not the supply-order door
    ...(repaired ? {} : { legacyPager: true }),
  }));
  w.clock.now += 5 * MIN;
}

type Run = { replies: number[]; total: number[]; voicedTick2: number; broadcastsAcked: number; foldCursor: string | null };

async function scene(root: string, shape: 'deep' | 'fold', repaired: boolean, cursor: string, ticks = 5): Promise<Run> {
  const w = world(root, shape);
  try {
    // the live damage: the answer cursor parked on an old broadcast far below the window (12-19: 290,379)
    writeFileSync(join(w.home, 'inbox-answer.cursor'), cursor === 'old' ? String(w.broadcasts[Math.floor(w.broadcasts.length / 2)]) : cursor);
    await tick(w, repaired, []);
    const replies = w.requests.map(id => repliesTo(w.store, id));
    const voiced2: number[] = [];
    await tick(w, repaired, voiced2);
    for (let i = 2; i < ticks; i++) await tick(w, repaired, []);
    const cf = join(w.home, 'inbox-fold.cursor');
    return { replies, total: w.requests.map(id => repliesTo(w.store, id)), voicedTick2: voiced2.filter(id => w.requests.includes(id)).length,
      broadcastsAcked: acked(w.store, w.broadcasts), foldCursor: existsSync(cf) ? readFileSync(cf, 'utf8') : null };
  } finally { w.store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-DSP-INBOX-DEAD-SINCE-1213-PROOF', title: 'DSP 우편함 — 깊은 우편함·손상 커서에서도 이번 틱 OP 요청을 한 번씩 답하고 옛 방송을 접는다',
  async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
    const fail = (why: string, data: Readonly<Record<string, unknown>>) => { ctx.recorder.event('fail', data); return simWorldFailure(why); };
    // core — the live damage (cursor below the window) on a deep box
    const core = await scene(join(ctx.universeRoot, 'core'), 'deep', true, 'old');
    ctx.recorder.event('core', core);
    if (core.replies.some(n => n !== 1)) return fail('core: every OP request (with or without a deadline) gets its own reply on the next tick', core);
    if (core.total.some(n => n !== 1)) return fail('core: no second reply over 5 ticks', core);
    if (core.voicedTick2 !== 0) return fail('core: tick 2 re-processes no request', core);
    if (core.broadcastsAcked !== OLD_BROADCASTS) return fail('core: the 100 old broadcasts drain over the ticks', core);
    // fold — only the live fold cursor reaches the broadcasts behind an acked oldest page
    const fold = await scene(join(ctx.universeRoot, 'fold'), 'fold', true, 'old');
    ctx.recorder.event('fold', fold);
    if (fold.broadcastsAcked !== FOLD_BROADCASTS || fold.foldCursor === null) return fail('fold: the live fold cursor walks past the acked page and folds every old broadcast', fold);
    // edge — a garbage cursor, and a cursor above the head
    for (const cursor of ['garbage', '999999999']) {
      const edge = await scene(join(ctx.universeRoot, `edge-${cursor}`), 'deep', true, cursor, 2);
      ctx.recorder.event('edge', { cursor, ...edge });
      if (edge.replies.some(n => n !== 1)) return fail(`edge: cursor ${cursor} still answers each request once`, edge);
    }
    // repair off = RED — the old pager walks below the window (it reaches the head again only at the bottom of the box: 2 ticks here,
    // days on the live box) · no fold cursor: the fold re-reads the acked oldest page
    const red = await scene(join(ctx.universeRoot, 'red'), 'deep', false, 'old', 2);
    ctx.recorder.event('red', red);
    if (red.replies.some(n => n !== 0)) return fail('red: the pre-fix pager answers none on the next tick (proof of the repair)', red);
    const redFold = await scene(join(ctx.universeRoot, 'red-fold'), 'fold', false, 'old');
    ctx.recorder.event('red-fold', redFold);
    if (redFold.broadcastsAcked !== 0) return fail('red: without the fold cursor no broadcast behind the acked page is folded', redFold);
    return { ok: true };
  },
}];
