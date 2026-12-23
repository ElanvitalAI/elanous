// SIM-WORLD supervisors · LOOP-TAB-PARITY step 2 (대표 11-30 10:2x «탭과 루프의 갭도 계속 좁혀라»). Every scene drives the REAL shared
// pass (src/loop-agent/own-inbox-pass.ts) for each loop agent as its REAL agent.yaml declares it (address · old addresses · L0 ·
// space — ownInboxAgent), on a universe MsgStore ⊕ bus ⊕ ✋ ladder, then reads the REAL fed snapshot builder (buildFedSnapshot ⊕
// loopElsRows). Only the voice's LLM line is a port. Expectations are independent literals (rule 11).
//   SUP-LOOP-TAB-PARITY      — tabs ask each of 7 loop agents one question (guardian · judge-butler · run-doctor · train-manager ·
//                              release-rocket · COS · DSP/DSP) → each answered in its tick (≤ 15 min) in one line with
//                              reply_to ⊕ 근거 msg:<id> · receipts delivered → seen · acked · a ✋ to GUARDIAN gets ONE outcome in
//                              the tick · every loop acks its bus cursor (HQ ⊕ its space) · the fed snapshot has 7 role=loop rows
//                              (LIVE · last tick · unread 0) · the next pass owes nothing.
//   SUP-LOOP-INBOX-FOLD      — a JUDGE-BUTLER box with old info ⊕ old unanswered questions (past the 6 h window): info = seen ·
//                              questions = ONE note per sender, then seen · unread 0 · one bus status in the L0 space · undo restores
//                              exactly the fold's rows (unread back) · the notes stay.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readAgents } from '../../../kit/supervisor-index/owners.js';
import { cardsRoot } from '../../../loop-agent/card.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { ownInboxAgent, runOwnInboxPass, undoBacklogFold, type OwnInboxPassReport } from '../../../loop-agent/own-inbox-pass.js';
import { loadLoopViewPolicy, loopElsRows } from '../../../loop-agent/v3/loop-view.js';
import { filterPanesBySeatState, parsePaneSeatStatus, statusBoardLines } from '../../../els/seat-status.js';
import { buildFedSnapshot, type FedSources } from '../../../fed-observe/snapshot.js';
import { MsgStore, type MessageEnvelope } from '../../../msg/msg-store.js';
import { buildFederationLadder, handClosedOn, readHandMail } from '../../../msg/hand-raise-ladder.js';
import { busPost, readAcks, readBus } from '../../../op-context-bus/bus.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const MIN = 60_000; // not-policy: unit conversion (the scenario clock unit)
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const seeds = (s: number) => [s, s + 1, s + 2, s + 3, s + 4];
/** The loop agents a tab talks to (agent ids · their addresses come from agent.yaml). */
const AGENTS = ['guardian', 'judge-butler', 'run-doctor', 'train-manager', 'release-rocket', 'steward-mail', 'dsp'] as const;
const TABS = ['TC', 'BRD', 'UX', 'OP', 'JUD', 'MK', 'TC'] as const;

interface World { store: MsgStore; stateRoot: string; T0: number; close: () => void }
function world(ctx: SimWorldScenarioContext, tag: string): World {
  const root = join(ctx.universeRoot, tag); mkdirSync(join(root, 'msg'), { recursive: true });
  const stateRoot = join(root, 'state'); mkdirSync(stateRoot, { recursive: true });
  const store = new MsgStore(join(root, 'msg', 'messages.db'));
  return { store, stateRoot, T0: Date.now(), close: () => store.close() };
}
const post = (s: MsgStore, m: MessageEnvelope): number => s.post(m, { dedupe: false }).id;
const ladderOf = (now: number) => ({ ladder: buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', 'GUARDIAN', 'COS', 'RUN-DOCTOR', 'TRAIN-MANAGER', 'RELEASE-ROCKET', 'DSP', 'HAND-05'] }, { coordinator: 'JUD', seats: ['JUD', 'JUDGE-BUTLER'] }] }),
  now: () => now, raiseDecision: () => {} });
const busOf = (stateRoot: string) => (item: Parameters<NonNullable<Parameters<typeof runOwnInboxPass>[0]['bus']>>[0], space: string): string | null => { const r = busPost(stateRoot, item, { space }); return r.kind === 'posted' ? r.entry.id : r.id; };

async function pass(w: World, id: string, now: Date, voice: Parameters<typeof runOwnInboxPass>[0]['voice']): Promise<OwnInboxPassReport> {
  const a = ownInboxAgent(id, { address: id.toUpperCase(), l0: 'OP' });
  const r = await runOwnInboxPass({ address: a.address, aliases: a.aliases, l0: a.l0, space: a.space, store: w.store, stateRoot: w.stateRoot, now, voice,
    ladder: ladderOf(now.getTime()), bus: busOf(w.stateRoot), undoFile: join(agentHome(w.stateRoot, id), 'inbox-fold.jsonl'), undoCommand: (run) => `eln loop agent ${id} inbox undo ${run}` });
  // the tick's own report file (the cli writes it after the pass) — what `els ls` / fed snapshot read as «last tick»
  mkdirSync(agentHome(w.stateRoot, id), { recursive: true });
  writeFileSync(join(agentHome(w.stateRoot, id), 'last-tick.json'), JSON.stringify({ at: now.toISOString(), mailed: r.answered, inbox: { read: r.read, answered: r.answered } }));
  return r;
}

function fedSources(w: World, now: Date): FedSources {
  const rows = loopElsRows({ cardsRoot: cardsRoot(), stateRoot: w.stateRoot, now, policy: loadLoopViewPolicy(), listing: { panes: [], workspaces: [] },
    unread: (addresses) => addresses.reduce((n, a) => n + w.store.unreadCount(a), 0) });
  return { now, installedSha: null, panes: [], pool: null, turns: null, errors: null, queues: null, mail: null, hands: null, blocks: null, landingFreeze: null, landHolds: null,
    commitments: null, land: null, judge: null, loops: null, release: null, kpi: null, unmeasured: [],
    loopAgents: rows.map(r => ({ agent: r.agent, address: r.address, space: r.workspace, l0: r.l0, level: r.level, state: r.state, lastTickAt: r.lastTickAt, unread: r.unread, oldestUnreadAt: null, action: null })) };
}

async function sceneParity(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const seed of seeds(ctx.seed)) {
    const w = world(ctx, `parity-${seed}`);
    try {
      busPost(w.stateRoot, { type: 'status', from: 'TC', body: `s${seed} TC 진행 한 줄` }, { space: 'HQ' });
      const decl = AGENTS.map(id => ({ id, ...ownInboxAgent(id, { address: id.toUpperCase(), l0: 'OP' }) }));
      const prevTick = new Date(w.T0 - 2 * MIN);
      for (const a of decl) {
        mkdirSync(agentHome(w.stateRoot, a.id), { recursive: true });
        writeFileSync(join(agentHome(w.stateRoot, a.id), 'last-tick.json'), JSON.stringify({ at: prevTick.toISOString(), mailed: 0 }));
      }
      const asks = decl.map((a, i) => ({ ...a, tab: TABS[i]!, q: post(w.store, { from: TABS[i]!, to: a.address, kind: 'question', body: `s${seed} ${a.address} 지금 막힌 것 하나만?` }) }));
      const hand = post(w.store, { from: 'HAND-05', to: 'GUARDIAN', kind: 'request', intent: 'decision', refs: [`block:b-s${seed}`, 'seat:HAND-05', 'reason:RESOURCE'], body: `[✋ NEED HUMAN · HAND-05] s${seed} 시험 호스트가 없다` });
      // ③-before: els ls loop rows show WORKING while unread questions await the tick
      const unreadOf = (addresses: readonly string[]) => addresses.reduce((n, addr) => n + w.store.unreadCount(addr), 0);
      const elsBefore = loopElsRows({ cardsRoot: cardsRoot(), stateRoot: w.stateRoot, now: new Date(w.T0), policy: loadLoopViewPolicy(), listing: { panes: [], workspaces: [] }, unread: unreadOf });
      // Installed loop rows retain their roster identity when their mail owner is renamed.
      const roster = readAgents(resolve(cardsRoot(), '..', '..'));
      const want = AGENTS.map(id => roster.find(a => a.id === id)?.address).sort();
      if (want.some(a => !a)) return fail('els-loop-roster', `seed ${seed}: ${JSON.stringify(want)}`);
      const workingBefore = filterPanesBySeatState(elsBefore, { states: ['WORKING'] }).map(r => r.seat).filter(s => want.includes(s)).sort();
      if (JSON.stringify(workingBefore) !== JSON.stringify(want)) return fail('els-ls-working-before', `seed ${seed}: ${JSON.stringify(workingBefore)}`);

      // ① Tab → Loop question answered inside 15-min SLA boundary (spanning 1m..15m wake delays)
      const wakeDelaysMin = [1, 10, 15, 15, 15, 5, 10] as const;
      const answerTimes = new Map<string, Date>();
      const reports = new Map<string, OwnInboxPassReport>();
      for (let i = 0; i < asks.length; i++) {
        const a = asks[i]!;
        const delayMin = wakeDelaysMin[i] ?? 10;
        const answerAt = new Date(w.T0 + delayMin * MIN);
        answerTimes.set(a.id, answerAt);
        reports.set(a.id, await pass(w, a.id, answerAt, async (m) => ({ reply: `${m.from} 님 — #${m.id} 지금 막힌 것 없음\n— 근거: mail:${m.id}`, refs: [`mail:${m.id}`], folded: false })));
      }
      for (let i = 0; i < asks.length; i++) {
        const a = asks[i]!;
        const rep = w.store.listReplies(a.q).filter(m => m.from === a.address);
        if (rep.length !== 1) return fail('one-reply', `seed ${seed} ${a.address}: ${rep.length}`);
        if (rep[0]!.body.includes('\n') || !rep[0]!.body.includes(`msg:${a.q}`)) return fail('one-line-with-id', `seed ${seed} ${a.address}: ${rep[0]!.body}`);
        const waitedWall = Date.parse(rep[0]!.createdAt) - Date.parse(w.store.getMessage(a.q)!.createdAt);
        const waitedSim = answerTimes.get(a.id)!.getTime() - w.T0;
        if (!(waitedWall >= 0 && waitedWall <= 15 * MIN && waitedSim >= 0 && waitedSim <= 15 * MIN)) return fail('answer-within-15m', `seed ${seed} ${a.address}: wall=${waitedWall} sim=${waitedSim}`);
        const states = w.store.listReceipts({ messageId: a.q }).filter(x => x.recipient === a.address).map(x => x.state);
        if (JSON.stringify(states) !== '["posted","delivered","seen","accepted"]') return fail('receipts-seen', `seed ${seed} ${a.address}: ${JSON.stringify(states)}`);
        if (w.store.explicitAck(a.address, a.q) !== 'acked') return fail('acked', `seed ${seed} ${a.address}`);
        if (!readAcks(w.stateRoot, 'HQ').some(x => x.by === a.address)) return fail('bus-ack-hq', `seed ${seed} ${a.address}`);
      }
      const g = reports.get('guardian')!;
      if (JSON.stringify(g.hands) !== JSON.stringify({ open: 1, resolved: [hand], escalated: [], failed: [] })) return fail('hand-one-outcome', `seed ${seed}: ${JSON.stringify(g.hands)}`);
      if (handClosedOn(w.store, readHandMail(w.store, hand)!) !== 'resolved') return fail('hand-resolved', `seed ${seed}`);

      // ② Loop → Tab request → Tab replies via the same mail door (reply_to) → Loop marks reply seen without ping-pong
      const reverseNow = new Date(w.T0 + 16 * MIN);
      for (const a of asks) {
        const reqId = post(w.store, { from: a.address, to: a.tab, kind: 'request', intent: 'request', body: `s${seed} ${a.address} → ${a.tab} 확인 요청` });
        const tabInbox = w.store.list(a.tab, w.store.getCursor(a.tab), 50);
        const gotReq = tabInbox.find(m => m.id === reqId);
        if (!gotReq) return fail('tab-received-loop-request', `seed ${seed} ${a.address}→${a.tab}`);
        w.store.recordReceipt({ messageId: reqId, recipient: a.tab, state: 'delivered', source: 'tui-mail-wake' });
        const tabReplyId = post(w.store, { from: a.tab, to: a.address, kind: 'reply', replyTo: reqId, refs: [`msg:${reqId}`], body: `s${seed} ${a.tab} 회신 완료 · 근거 msg:${reqId}` });
        w.store.recordReceipt({ messageId: reqId, recipient: a.tab, state: 'seen', source: 'tui-mail-wake' });
        const tabReplies = w.store.listReplies(reqId).filter(m => m.from === a.tab && m.replyTo === reqId);
        if (tabReplies.length !== 1) return fail('tab-reply-via-reply-to', `seed ${seed} ${a.address}→${a.tab}: ${tabReplies.length}`);
        const tabRecStates = w.store.listReceipts({ messageId: reqId }).filter(x => x.recipient === a.tab).map(x => x.state);
        if (JSON.stringify(tabRecStates) !== '["posted","delivered","seen"]') return fail('tab-receipts-seen', `seed ${seed} ${a.tab}: ${JSON.stringify(tabRecStates)}`);
        // Loop's next pass consumes the tab's reply (delivered → seen) without sending a reply-to-reply
        const afterRev = await pass(w, a.id, reverseNow, async () => { throw new Error('voice must not ping-pong a tab reply'); });
        if (afterRev.answered !== 0 || afterRev.seen !== 1 || w.store.listReplies(tabReplyId).length !== 0) {
          return fail('loop-acked-tab-reply-no-pingpong', `seed ${seed} ${a.address}: ${JSON.stringify(afterRev)}`);
        }
        if (w.store.explicitAck(a.address, tabReplyId) !== 'acked') return fail('loop-reply-acked', `seed ${seed} ${a.address}`);
      }

      // ③-after: els ls loop rows show IDLE + lastTurn matching seat rows, and fed snapshot shows 7 LIVE role=loop rows
      const checkAt = new Date(w.T0 + 16 * MIN);
      const elsAfter = loopElsRows({ cardsRoot: cardsRoot(), stateRoot: w.stateRoot, now: checkAt, policy: loadLoopViewPolicy(), listing: { panes: [], workspaces: [] }, unread: unreadOf });
      const idleAfter = filterPanesBySeatState(elsAfter, { states: ['IDLE'] }).map(r => r.seat).filter(s => want.includes(s)).sort();
      if (JSON.stringify(idleAfter) !== JSON.stringify(want)) return fail('els-ls-idle-after', `seed ${seed}: ${JSON.stringify(idleAfter)}`);
      for (const row of elsAfter.filter(r => want.includes(r.seat))) {
        const parsed = parsePaneSeatStatus(row.status);
        if (!parsed || parsed.state !== 'IDLE' || row.lastTurn.outcome !== 'tick' || row.lastTurn.at !== reverseNow.toISOString()) {
          return fail('els-ls-last-turn-parity', `seed ${seed} ${row.seat}: ${JSON.stringify({ status: row.status, lastTurn: row.lastTurn })}`);
        }
      }
      const boardText = statusBoardLines([
        { seat: 'TC', workspace: 'OP', status: { state: 'IDLE', since: reverseNow.getTime(), source: 'derived' }, address: 'sim:w1/t1/TC' },
        ...elsAfter.filter(r => want.includes(r.seat)),
      ], checkAt.getTime()).join('\n');
      if (!boardText.includes('TC') || !boardText.includes('COS') || !boardText.includes('IDLE')) return fail('status-board-parity', `seed ${seed}: ${boardText}`);

      const snap = buildFedSnapshot(fedSources(w, checkAt));
      const loops = snap.seats.filter(r => r.role === 'loop');
      if (JSON.stringify(loops.map(r => r.seat).filter(s => want.includes(s)).sort()) !== JSON.stringify(want)) return fail('fed-loop-rows', `seed ${seed}: ${loops.map(r => r.seat).join(',')}`);
      for (const r of loops.filter(x => want.includes(x.seat))) {
        if (r.pane !== 'LIVE' || r.lastTurn?.outcome !== 'tick' || r.lastTurn.at !== reverseNow.toISOString() || r.mail?.unacked !== 0) return fail('fed-loop-row-live', `seed ${seed} ${r.seat}: ${JSON.stringify({ pane: r.pane, lastTurn: r.lastTurn, mail: r.mail })}`);
      }
      // the next pass owes nothing
      for (const a of asks) {
        const again = await pass(w, a.id, new Date(w.T0 + 18 * MIN), async () => { throw new Error('not called'); });
        if (again.read !== 0 || again.hands.open !== 0 || again.fold.scanned !== 0) return fail('second-pass-quiet', `seed ${seed} ${a.address}: ${JSON.stringify(again)}`);
      }
      ctx.recorder.event('sup:loop-tab-parity', { seed, loops: asks.length, hand, fedRows: loops.length, elsWorkingBefore: workingBefore.length, elsIdleAfter: idleAfter.length });
    } finally { w.close(); }
  }
  return { ok: true };
}

async function sceneFold(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const seed of seeds(ctx.seed)) {
    const w = world(ctx, `fold-${seed}`);
    try {
      const agent = ownInboxAgent('judge-butler', { address: 'JUDGE-BUTLER', l0: 'OP' });
      const old = new Date(w.T0 - 9 * 60 * MIN).toISOString();
      const ids = [
        post(w.store, { from: 'JUD', to: 'JUDGE-BUTLER', kind: 'info', intent: 'info', body: `s${seed} 판정 소식 1` }),
        post(w.store, { from: 'JUD', to: 'JUDGE-BUTLER', kind: 'status', intent: 'info', body: `s${seed} 판정 소식 2` }),
        post(w.store, { from: 'TC', to: 'JUDGE-BUTLER', kind: 'info', intent: 'info', body: `s${seed} TC 소식` }),
        post(w.store, { from: 'TC', to: 'JUDGE-BUTLER', kind: 'question', body: `s${seed} 칸 A 서명 언제?` }),
        post(w.store, { from: 'TC', to: 'JUDGE-BUTLER', kind: 'request', intent: 'request', body: `s${seed} 칸 B 영수 봐 주세요` }),
      ];
      // history: these rows came in 9 h ago (past the door's 6 h answer window)
      for (const id of ids) w.store.db.query('UPDATE msg_messages SET created_at = ? WHERE id = ?').run(old, id);
      const before = w.store.unreadCount('JUDGE-BUTLER');
      const r = await pass(w, 'judge-butler', new Date(w.T0), async () => { throw new Error('not called — nothing inside the window'); });
      if (before !== 5 || w.store.unreadCount('JUDGE-BUTLER') !== 0) return fail('unread-5-to-0', `seed ${seed}: ${before} → ${w.store.unreadCount('JUDGE-BUTLER')}`);
      if (r.fold.info !== 3 || r.fold.questions !== 2 || r.fold.seen !== 5 || r.fold.notes.length !== 1) return fail('fold-counts', `seed ${seed}: ${JSON.stringify(r.fold)}`);
      const note = w.store.getMessage(r.fold.notes[0]!)!;
      if (note.to !== 'TC' || note.from !== agent.address || !note.body.includes(`답하지 못한 질문 2통(#${ids[3]} #${ids[4]})`) || note.body.includes('\n')) return fail('one-note-per-sender', `seed ${seed}: ${note.to} ${note.body}`);
      const status = readBus(w.stateRoot, agent.l0).filter(i => i.type === 'status' && i.from === agent.address);
      if (status.length !== 1 || !status[0]!.body.includes('오래된 정보성 3통') || !status[0]!.body.includes(`eln loop agent judge-butler inbox undo ${r.fold.run}`)) return fail('bus-status', `seed ${seed}: ${JSON.stringify(readBus(w.stateRoot, agent.l0))}`);
      const u = undoBacklogFold(w.store, r.fold.run);
      if (u.receipts !== 10 || u.acks !== 5 || w.store.unreadCount('JUDGE-BUTLER') !== 5 || !w.store.getMessage(r.fold.notes[0]!)) return fail('undo-exact', `seed ${seed}: ${JSON.stringify(u)} unread ${w.store.unreadCount('JUDGE-BUTLER')}`);
      ctx.recorder.event('sup:loop-inbox-fold', { seed, fold: r.fold, undo: u });
    } finally { w.close(); }
  }
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'SUP-LOOP-TAB-PARITY', title: 'tab → 7 loop agents one question each: answered ≤15 min in one line (reply_to · 근거 msg) · delivered→seen · acked · ✋ to GUARDIAN one outcome · bus cursor acked · fed snapshot 7 role=loop rows LIVE · next pass quiet', run: sceneParity },
  { id: 'SUP-LOOP-INBOX-FOLD', title: 'JUDGE-BUTLER backlog past 6 h: info 3 = seen · questions 2 = one note to the sender · unread 5 → 0 · one bus status (undo line) · undo restores exactly', run: sceneFold },
];
