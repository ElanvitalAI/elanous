// ROOMS-MENTION-ROUTE (내부 문서 `ELANOUS-ROOMS` §4-3) — a line that addresses an invited agent becomes one turn of
// that agent; the reply lands in the same thread AS the agent (the ledger stamps the sender from the principal).
//   · runtime cli  — subscription CLIs on this host (`codex exec` · `claude -p`): one subprocess per turn, the thread on stdin.
//   · runtime mail — seats · hands · elans: a pointer mail (`room:<id>#<seq>` · body never copied twice); the agent answers
//                    with `eln room post <room> --as <address>`.
// Ask-only: bots wake only when named by a person, and a bot reply wakes nobody. Legacy agents may still route
// to other legacy agents, subject to the ledger's ping-pong judge.
// Observation: every turn start/finish/failure is a `rooms.route` debug line; a failed or late turn leaves one server line
// in the thread («<agent> did not answer: …») so the room never waits silently.
import { randomUUID } from 'node:crypto';
import { wantsRoomDebate, roomDebatePlan, debateContext } from './room-debate.js';
import { debug } from '../debug/log.js';
import { sharedDrawings, type Drawing, type DrawingChange } from '../design/drawing-change.js';
import { saidWith } from '../share/shared-thing.js';
import type { RoomAgentSpec, RoomFeedbackSignal, RoomsPolicy } from './room-policy.js';
import type { RoomAgentAddress, RoomLedger, RoomMessage, RoomState } from './room-ledger.js';
import { OWN_SPACE, roomConversation, takeSchedule, withoutScheduleBlock } from './room-schedule.js';
import type { AskWords } from '../acp/ask-in-words.js';
import type { PageBeside } from './room-turn-material.js';
import { dropAsk, waitForAsk, type RoomAskAnswer } from './room-asks.js';
import { askLine, automationLine, inMainTalk, TOOL_ASK } from './room-talk.js';
import type { RoomQuestion } from './room-tool-turn.js';
import { roomOneAnswer, type RoomSynthesis } from './room-one-answer.js';

export interface RoomTurnInput {
  readonly agent: RoomAgentAddress;
  readonly label: string;
  readonly room: { readonly id: string; readonly title: string; readonly space: string; readonly topic?: string };
  /** Everyone else a person can call here (so a bot knows who is in the room). */
  readonly others?: readonly RoomAgentAddress[];
  /** Last bot in a multi-bot request, responsible for bringing the contributions together. */
  readonly consolidate?: boolean;
  /** Bots of the same line that gave no answer: the combined answer says so. */
  readonly missing?: readonly RoomAgentAddress[];
  /** The line that woke the agent. */
  readonly trigger: RoomMessage;
  /** The thread so far (oldest first, policy.router.contextMessages at most), trigger included. */
  readonly context: readonly RoomMessage[];
  /** ROOMS-SLACK-LIKE: a person's reaction on this agent's previous answer, as one signal (look-again · redo). */
  readonly feedback?: RoomFeedbackSignal;
  /** ROOMS-ONE-PERSON-AND-BOTS — the answer so far, while it is written. Never stored; the finished answer is the line. */
  readonly onText?: (soFar: string) => void;
  /** The words of the line itself, without what was shared with it. */
  readonly said?: string;
  /** ROOMS-BOT-TOOLS — only in the owner's own room. */
  readonly tools?: {
    readonly ask: (question: RoomQuestion) => Promise<RoomAskAnswer>;
    readonly drawings: readonly Drawing[];
    readonly onDrawing: (change: DrawingChange) => void;
    readonly onStep: (tool?: string) => void;
    readonly page?: PageBeside;
  };
}

/** ROOMS-ONE-PERSON-AND-BOTS — one agent's part of the work one line started. */
export interface RoomLiveTurn {
  readonly trigger: string;
  readonly agent: RoomAgentAddress;
  readonly state: 'waiting' | 'working' | 'done' | 'failed' | 'stopped';
  readonly text?: string;
  readonly since?: number;
  /** Ordered debate turn, retained in the live card after completion or stop. */
  readonly debate?: boolean;
  /** The name of the tool it uses now. */
  readonly doing?: string;
  /** The question that waits for the owner: which card, and what would be done. Shown now, stored nowhere. */
  readonly asks?: { readonly card: string; readonly detail: string; readonly plain?: AskWords };
}

/** One agent turn. Returns the reply text, or undefined when the agent answers later by itself (mail runtime). */
export type RoomResponder = (input: RoomTurnInput, signal: AbortSignal) => Promise<string | undefined>;

export interface RoomRouterOptions {
  readonly ledger: RoomLedger;
  readonly policy: RoomsPolicy;
  /** Resolve a runtime for an address. Default: policy agents (cli) and families (mail) through the factories below. */
  readonly responderFor?: (agent: RoomAgentAddress) => RoomResponder | undefined;
  /** cli runtime factory (tests inject a fake). */
  readonly cliResponder?: (spec: RoomAgentSpec) => RoomResponder;
  /** mail runtime (the daemon wires the msg store). */
  readonly mailResponder?: RoomResponder;
  /** Persona-backed bots use the brain, not the CLI or pointer-mail runtime. */
  readonly personaResponder?: RoomResponder;
  /** Tool-free synthesis; omitted in isolated router tests. */
  readonly synthesize?: RoomSynthesis;
}

export interface RoomRouter {
  /** Agents with a turn in flight per room (the «working…» chips). */
  readonly working: (roomId: string) => RoomAgentAddress[];
  /** What each named agent does now for the lines still being worked on: waiting · working (with the words so far) · done. */
  readonly live: (roomId: string) => RoomLiveTurn[];
  /** A person stops the work of a room (or of one line). Words already written stay as the answer. Returns how many turns ended. */
  readonly stop: (roomId: string, trigger?: string) => number;
  /** ROOMS-BROWSER-BESIDE: this line came from the app, where the person's own browser page can stand beside the talk. Forgotten when it is answered. */
  readonly besideLine: (roomId: string, message: string) => void;
  /** ROOMS-SENTENCE-BECOMES-AUTOMATION: a due Automation of this room. One line says what it is, then its bot answers. Returns how the turn ended. */
  readonly scheduled: (roomId: string, agent: RoomAgentAddress, text: string, signal?: AbortSignal) => Promise<'end_turn' | 'cancelled' | 'error'>;
  /** Resolves when every turn started so far has finished (tests · orderly shutdown). */
  readonly idle: () => Promise<void>;
  readonly dispose: () => void;
}

export function roomAgentLabel(policy: RoomsPolicy, agent: RoomAgentAddress): string {
  return policy.agents.find((a) => a.address === agent)?.label ?? agent;
}

/** SHARE-INTO-CHAT-AND-ROOM: every runtime reads a shared thing under the person's line, quoted as material. */
function readsShared(responder: RoomResponder | undefined): RoomResponder | undefined {
  if (!responder) return undefined;
  const read = (m: RoomMessage): RoomMessage => (m.shared ? { ...m, body: `${saidWith(m.body, m.shared)}${m.shared.some((thing) => thing.file) ? '\n(Of a file you see only the name here, not what is in it. Say so if you are asked about it.)' : ''}` } : m);
  return (input, signal) => responder({ ...input, said: input.trigger.body, trigger: read(input.trigger), context: input.context.map(read) }, signal);
}

/** The text one turn sees. Plain and short: who is in the room, the thread, and what to answer. */
export function renderTurnPrompt(input: RoomTurnInput): string {
  const who = (m: RoomMessage): string => (m.fromKind === 'server' ? 'system' : m.fromName ? `${m.fromName} (${m.from})` : m.from);
  const lines = input.context.map((m) => `[${who(m)}] ${m.body}`);
  return [
    `You are ${input.label} (${input.agent}), invited into the Elanous room "${input.room.title}".`,
    'People and other agents talk here. Answer the last message that addressed you, in plain text, briefly.',
    'Your answer is posted into the room as you.',
    '',
    '--- thread ---',
    ...lines,
    '--- end ---',
    ...(input.feedback ? ['', `Feedback on your previous answer: ${input.feedback}.`] : []),
  ].join('\n');
}

export function createRoomRouter(options: RoomRouterOptions): RoomRouter {
  const { ledger, policy } = options;
  const inflight = new Map<string, Map<RoomAgentAddress, number>>();
  const chains = new Map<string, Promise<void>>();
  const aborts = new Set<AbortController>();
  type Turn = { trigger: string; agent: RoomAgentAddress; state: RoomLiveTurn['state']; text?: string; since?: number; doing?: string; asks?: RoomLiveTurn['asks']; abort?: AbortController; consolidate?: boolean; debate?: boolean };
  const turns = new Map<string, Turn[]>();
  /** Lines whose «stopped» is not written yet: until then they stay in the live view, or a reader would see a failure. */
  const stopping = new Set<string>();
  /** Lines written where the person's own browser page can stand beside the talk, while they are answered. */
  const pages = new Map<string, PageBeside>();
  /** Once nothing of a line waits or works any more, its card goes: the answers themselves are in the room. */
  const settle = (roomId: string, trigger: string): void => {
    const all = turns.get(roomId) ?? [];
    if (stopping.has(trigger) || all.some((t) => t.trigger === trigger && (t.state === 'waiting' || t.state === 'working'))) { ledger.nudge(roomId); return; }
    pages.delete(trigger);
    const left = all.filter((t) => t.trigger !== trigger || t.debate);
    if (left.length) turns.set(roomId, left); else turns.delete(roomId);
    ledger.nudge(roomId);
  };
  let disposed = false;

  const responderFor = options.responderFor ?? ((agent: RoomAgentAddress): RoomResponder | undefined => {
    const spec = policy.agents.find((a) => a.address === agent);
    if (spec?.runtime === 'cli') return options.cliResponder?.(spec);
    if (spec?.runtime === 'mail') return options.mailResponder;
    const family = policy.families.find((f) => agent.startsWith(f.prefix));
    if (family?.runtime === 'mail') return options.mailResponder;
    if (family?.runtime === 'persona') return options.personaResponder;
    return undefined;
  });

  const bump = (roomId: string, agent: RoomAgentAddress, delta: 1 | -1): void => {
    const m = inflight.get(roomId) ?? new Map<RoomAgentAddress, number>();
    const n = (m.get(agent) ?? 0) + delta;
    if (n > 0) m.set(agent, n); else m.delete(agent);
    if (m.size) inflight.set(roomId, m); else inflight.delete(roomId);
  };

  const contextOf = (room: RoomState, agent: RoomAgentAddress, trigger: RoomMessage): RoomMessage[] => {
    if (agent.startsWith('bot:')) {
      // A bot also sees what the bots named before it answered to the same line; in a one-person room the answers are the talk.
      const onePerson = room.space.startsWith('personal:');
      const root = trigger.thread ?? trigger.id;
      return room.recent.filter((m) => !room.deleted.has(m.id) && (m.seq <= trigger.seq || (m.fromKind === 'agent' && m.replyTo === trigger.id))
        && (m.id === root || m.thread === root || (!trigger.thread && (onePerson ? inMainTalk(m) : !m.thread))))
        .map((m) => { const edit = room.edits.get(m.id); return edit ? { ...m, body: edit.body } : m; })
        .slice(-policy.router.contextMessages);
    }
    const thread = trigger.thread ?? trigger.id;
    const inThread = room.recent.filter((m) => m.seq <= trigger.seq && (m.id === thread || m.thread === thread || (!trigger.thread && !m.thread)));
    return inThread.slice(-policy.router.contextMessages);
  };

  const runTurn = async (room: RoomState, agent: RoomAgentAddress, trigger: RoomMessage, feedback?: RoomFeedbackSignal, planned?: Turn): Promise<void> => {
    const turn: Turn = planned ?? { trigger: trigger.id, agent, state: 'waiting' };
    if (disposed) return;
    if (turn.state === 'stopped') { settle(room.id, trigger.id); return; }
    if (!room.agents.has(agent) || (agent.startsWith('bot:') && room.deleted.has(trigger.id))) { turn.state = 'stopped'; settle(room.id, trigger.id); return; }
    const responder = readsShared(responderFor(agent));
    const label = roomAgentLabel(policy, agent);
    if (!responder) {
      ledger.system(room.id, `${agent} has no runtime on this host — the message is kept here for it`, trigger.id);
      debug.log('rooms.route', 'no-runtime', { room: room.id, agent });
      turn.state = 'failed';
      settle(room.id, trigger.id);
      return;
    }
    const abort = new AbortController();
    aborts.add(abort);
    // wait: a brain that says nothing at all gives up after the policy's time, so the room is told
    let timer = setTimeout(() => abort.abort(), policy.router.replyTimeoutMs);
    bump(room.id, agent, 1);
    const started = Date.now();
    turn.abort = abort; turn.state = 'working'; turn.since = started;
    ledger.nudge(room.id);
    let shown = 0;
    const own = agent.startsWith('bot:') && room.space === OWN_SPACE;
    const onText = (soFar: string): void => {
      if (abort.signal.aborted || disposed) return;
      turn.text = (own ? withoutScheduleBlock(soFar) : soFar).slice(0, policy.router.replyMaxChars);
      const at = Date.now();
      if (at - shown < policy.router.liveEveryMs) return;
      shown = at;
      // Words are coming: the deadline starts again, up to the longest a growing answer may take.
      alive();
      ledger.nudge(room.id);
    };
    let waited = 0, questions = 0;
    const alive = (): void => {
      if (turn.asks) return;
      clearTimeout(timer);
      // wait: the same deadline from the newest words or step on, capped by the longest answer; time spent waiting for the owner is not counted
      timer = setTimeout(() => abort.abort(), Math.max(1, Math.min(policy.router.replyTimeoutMs, started + waited + policy.router.growingMaxMs - Date.now())));
    };
    const drawn: DrawingChange[] = [];
    const ask = async (question: RoomQuestion): Promise<RoomAskAnswer> => {
      if (abort.signal.aborted || (questions += 1) > policy.router.questionsMax) return 'cancelled';
      const ref = `${TOOL_ASK}${randomUUID()}`, from = Date.now();
      const answer = waitForAsk(ref, policy.router.questionMaxMs, abort.signal, question.needsFinger);
      const posted = ledger.post({ kind: 'agent', address: agent }, room.id, { body: askLine(question.title), replyTo: trigger.id, kind: 'answer', card: { options: question.options, decisionRef: ref } });
      if (!posted.ok) { dropAsk(ref); debug.log('rooms.ask', 'refused', { room: room.id, error: posted.error }, { level: 'warn' }); return 'cancelled'; }
      clearTimeout(timer);
      turn.asks = { card: posted.value.message.id, detail: question.detail, ...(question.plain ? { plain: question.plain } : {}) };
      ledger.nudge(room.id);
      debug.log('rooms.ask', 'asked', { room: room.id, agent, tool: question.title });
      try { return await answer; } finally {
        delete turn.asks;
        waited += Date.now() - from;
        if (!abort.signal.aborted) alive();
        ledger.nudge(room.id);
      }
    };
    const drawings = (): Drawing[] => sharedDrawings(room.recent.filter((m) => m.fromKind === 'human' && !room.deleted.has(m.id)).flatMap((m) => m.shared ?? []));
    debug.log('rooms.route', 'turn-start', { room: room.id, agent, trigger: trigger.id });
    // Every answer of the bots before this one is a line of the room already. The last bot combines what is there; with nothing there it answers for itself.
    const before = turn.consolidate ? (turns.get(room.id) ?? []).filter((t) => t.trigger === trigger.id && t !== turn && t.agent.startsWith('bot:')) : [];
    const missing = before.filter((t) => t.state !== 'done').map((t) => t.agent);
    const combining = before.length > missing.length ? { consolidate: true, ...(missing.length ? { missing } : {}) } : {};
    try {
      const reply = await Promise.race([
        responder({ agent, label, room: { id: room.id, title: room.title, space: room.space, ...(room.topic ? { topic: room.topic } : {}) }, others: [...room.agents.keys()].filter((a) => a !== agent), ...combining, trigger, context: contextOf(room, agent, trigger), onText, ...(own ? { tools: { ask, drawings: drawings(), onDrawing: (change) => drawn.push(change), ...(!feedback && pages.has(trigger.id) ? { page: pages.get(trigger.id)! } : {}), onStep: (tool) => { alive(); if (tool !== undefined && tool !== (turn.doing ?? '')) { if (tool) turn.doing = tool; else delete turn.doing; ledger.nudge(room.id); } } } } : {}), ...(feedback ? { feedback } : {}) }, abort.signal),
        new Promise<never>((_, reject) => abort.signal.addEventListener('abort', () => reject(new Error(`no answer within ${Math.round(policy.router.replyTimeoutMs / 1000)}s`)), { once: true })),
      ]);
      if (disposed) return;
      if (reply === undefined) { debug.log('rooms.route', 'turn-handed', { room: room.id, agent, ms: Date.now() - started }); return; }
      if (!reply.trim()) throw new Error('empty answer');
      // A sentence about a repeated time becomes a card; the person's press on it sets the Automation.
      const taken = own ? takeSchedule(reply, roomConversation(room.id, agent)) : { body: reply.trim() };
      const text = (taken.body || taken.schedule?.title || taken.refused || '').slice(0, policy.router.replyMaxChars);
      // The reply is the agent's own line: the ledger checks the agent is still invited and judges it like any post.
      const posted = ledger.post({ kind: 'agent', address: agent }, room.id, { body: text, replyTo: trigger.id, kind: 'answer', ...(drawn.length ? { drawings: drawn } : {}), ...(taken.schedule ? { schedule: taken.schedule } : {}), ...(taken.refused ? { scheduleRefused: taken.refused } : {}) });
      if (!posted.ok) {
        turn.state = 'failed';
        if (posted.error !== 'refused-ping-pong') ledger.system(room.id, `${agent} reply refused (${posted.error}): ${posted.message}`.slice(0, 400), trigger.id);
        debug.log('rooms.route', 'reply-refused', { room: room.id, agent, error: posted.error });
        return;
      }
      turn.state = 'done';
      debug.log('rooms.route', 'turn-done', { room: room.id, agent, ms: Date.now() - started, reply: posted.value.message.id });
      // An answer that names another invited agent is a new turn for it (ask-only · ping-pong judged at that agent's post).
      if (!agent.startsWith('bot:')) route(posted.value.message, posted.value.route.filter((address) => !address.startsWith('bot:')));
    } catch (error) {
      if (disposed) return;
      if ((turn.state as string) === 'stopped') {
        // The person pressed Stop: what was written so far stays, and one line says so (written by stop()).
        // A drawing that was changed before that stays changed, so it is shown with its way back.
        const left = turn.text?.trim() || drawn[0]?.title;
        if (left) ledger.post({ kind: 'agent', address: agent }, room.id, { body: left, replyTo: trigger.id, kind: 'answer', ...(drawn.length ? { drawings: drawn } : {}) });
        debug.log('rooms.route', 'turn-stopped', { room: room.id, agent, ms: Date.now() - started });
        return;
      }
      turn.state = 'failed';
      if (drawn.length) ledger.post({ kind: 'agent', address: agent }, room.id, { body: turn.text?.trim() || drawn[0]!.title, replyTo: trigger.id, kind: 'answer', drawings: drawn });
      const why = (error instanceof Error ? error.message : String(error)).slice(0, 200);
      ledger.system(room.id, `${agent} did not answer: ${why}`, trigger.id);
      debug.log('rooms.route', 'turn-failed', { room: room.id, agent, error: why });
    } finally {
      clearTimeout(timer);
      if (!disposed && turn.consolidate && options.synthesize && !trigger.thread && !abort.signal.aborted) {
        const lineTurns = (turns.get(room.id) ?? []).filter(t => t.trigger === trigger.id && t.agent.startsWith('bot:'));
        const answers = lineTurns.flatMap(t => t.state === 'done' ? room.recent.filter(m => m.replyTo === trigger.id && m.from === t.agent && m.kind === 'answer' && !m.card && !room.deleted.has(m.id)).slice(-1) : []);
        if (answers.length >= 2 && !lineTurns.some(t => t.state === 'stopped')) {
          const previous = turn.state;
          turn.state = 'working';
          ledger.nudge(room.id);
          try { await roomOneAnswer(ledger, trigger, answers, a => roomAgentLabel(policy, a), options.synthesize, abort.signal, policy.router.replyTimeoutMs); }
          catch (error) { debug.log('rooms.route', 'synthesis-failed', { room: room.id, error: String(error) }); }
          if ((turn.state as string) !== 'stopped') turn.state = previous;
        }
      }
      aborts.delete(abort);
      bump(room.id, agent, -1);
      if (turn.state === 'working') turn.state = 'done';
      if (!disposed) settle(room.id, trigger.id);
    }
  };

  const runDebate = async (room: RoomState, trigger: RoomMessage, plan: readonly Turn[]): Promise<void> => {
    const prior: { agent: RoomAgentAddress; text: string }[] = [];
    for (let i = 0; i < plan.length; i++) {
      const turn = plan[i]!;
      if (disposed || turn.state === 'stopped') break;
      if (!room.agents.has(turn.agent) || room.deleted.has(trigger.id)) { turn.state = 'failed'; ledger.system(room.id, 'Debate did not finish: a bot or the request is no longer available', trigger.id); break; }
      const responder = readsShared(responderFor(turn.agent));
      if (!responder) { turn.state = 'failed'; ledger.system(room.id, `Debate did not finish: ${turn.agent} has no runtime`, trigger.id); break; }
      const abort = new AbortController();
      turn.abort = abort; turn.state = 'working'; turn.since = Date.now();
      aborts.add(abort); bump(room.id, turn.agent, 1); ledger.nudge(room.id);
      const timer = setTimeout(() => abort.abort(), policy.router.replyTimeoutMs);
      try {
        const context = debateContext(trigger, contextOf(room, turn.agent, trigger), prior, i === plan.length - 1);
        const reply = await Promise.race([
          responder({ agent: turn.agent, label: roomAgentLabel(policy, turn.agent), room: { id: room.id, title: room.title, space: room.space, ...(room.topic ? { topic: room.topic } : {}) }, others: [...room.agents.keys()].filter(a => a !== turn.agent), trigger: context[context.length - 1]!, context, onText: text => { if (!abort.signal.aborted) { turn.text = text.slice(0, policy.router.replyMaxChars); ledger.nudge(room.id); } } }, abort.signal),
          new Promise<never>((_, reject) => abort.signal.addEventListener('abort', () => reject(new Error('debate stopped or timed out')), { once: true })),
        ]);
        if (abort.signal.aborted || disposed || (turn.state as string) === 'stopped') break;
        if (!reply?.trim()) throw new Error('empty debate answer');
        turn.text = reply.trim().slice(0, policy.router.replyMaxChars); turn.state = 'done';
        if (i === plan.length - 1) {
          const posted = ledger.post({ kind: 'agent', address: turn.agent }, room.id, { body: turn.text, replyTo: trigger.id, kind: 'answer' });
          if (!posted.ok) throw new Error(`decision refused: ${posted.error}`);
        } else prior.push({ agent: turn.agent, text: turn.text });
      } catch (error) {
        if ((turn.state as string) !== 'stopped' && !disposed) {
          turn.state = 'failed';
          ledger.system(room.id, `Debate did not finish: ${error instanceof Error ? error.message : String(error)}`, trigger.id);
        }
        break;
      } finally {
        clearTimeout(timer); aborts.delete(abort); bump(room.id, turn.agent, -1); delete turn.abort; ledger.nudge(room.id);
      }
    }
    for (const turn of plan) if (turn.state === 'waiting') turn.state = 'stopped';
    ledger.nudge(room.id);
  };

  // One chain per (room, agent): an agent answers one line of a room at a time, in order. Bots named in ONE line also answer
  // one after the other, in the order they were named, so each sees what the earlier ones said. A bot's answer wakes nobody,
  // so the work of a line ends with the last bot it named.
  const route = (message: RoomMessage, agents: readonly RoomAgentAddress[]): void => {
    const room = ledger.roomState(message.room);
    if (!room || disposed) return;
    let before: Promise<void> = Promise.resolve();
    const bots = agents.filter((a) => a !== message.from && room.agents.has(a) && a.startsWith('bot:'));
    if (bots.length > 3 && /토론|debate/i.test(message.body)) {
      ledger.system(room.id, 'A debate can include at most three bots.', message.id);
      return;
    }
    const structuredDebate = message.fromKind === 'human' && bots.length >= 2 && wantsRoomDebate(message.body);
    if (structuredDebate) {
      let addresses: RoomAgentAddress[];
      try { addresses = roomDebatePlan(bots); } catch (error) { ledger.system(room.id, `Debate cannot start: ${String(error)}`, message.id); return; }
      const plan: Turn[] = addresses.map(agent => ({ trigger: message.id, agent, state: 'waiting', debate: true }));
      turns.set(room.id, [...(turns.get(room.id) ?? []), ...plan]);
      const keys = bots.map(agent => `${room.id}\u0000${agent}`);
      const next = Promise.all(keys.map(key => chains.get(key) ?? Promise.resolve())).then(() => runDebate(room, message, plan));
      for (const key of keys) chains.set(key, next);
      void next.finally(() => { for (const key of keys) if (chains.get(key) === next) chains.delete(key); });
      ledger.nudge(room.id);
    }
    const debate = !structuredDebate && bots.length > 1 && /토론|debate/i.test(message.body);
    const ordered = structuredDebate ? agents.filter(agent => !agent.startsWith('bot:')) : debate ? [...agents, ...bots] : [...agents];
    for (let index = 0; index < ordered.length; index++) {
      const agent = ordered[index]!;
      if (agent === message.from || !room.agents.has(agent)) continue;
      const key = `${room.id}\u0000${agent}`;
      const bot = agent.startsWith('bot:');
      const finalBot = debate ? index === ordered.length - 1 : bots[bots.length - 1] === agent;
      const turn: Turn = { trigger: message.id, agent, state: 'waiting', ...(bots.length > 1 && bot && finalBot ? { consolidate: true } : {}) };
      turns.set(room.id, [...(turns.get(room.id) ?? []), turn]);
      const mine = chains.get(key) ?? Promise.resolve();
      const next = (bot ? Promise.all([mine, before]) : mine).then(() => runTurn(room, agent, message, undefined, turn));
      if (bot) before = next;
      chains.set(key, next);
      void next.finally(() => { if (chains.get(key) === next) chains.delete(key); });
    }
  };

  // ROOMS-SLACK-LIKE: a person's reaction on an agent's own answer is one feedback signal to that agent (policy
  // reactions.feedback). accept is recorded (the reaction event itself · a `rooms.feedback` line); look-again and redo
  // start one new turn on the line the agent answered, with the signal and nothing else added.
  const feedbackSub = ledger.onChange((event) => {
    if (event.type !== 'reaction.added' || !event.by.startsWith('human:')) return;
    const signal = policy.reactions.feedback[event.emoji];
    const room = ledger.roomState(event.room);
    const answer = room?.recent.find((m) => m.id === event.message);
    if (!signal || !room || !answer || answer.fromKind !== 'agent' || answer.from.startsWith('bot:') || !room.agents.has(answer.from) || room.deleted.has(answer.id)) return;
    debug.log('rooms.feedback', signal, { room: room.id, agent: answer.from, message: answer.id, emoji: event.emoji });
    if (signal === 'accept') return;
    const asked = answer.replyTo ? room.recent.find((m) => m.id === answer.replyTo) : undefined;
    if (!asked) return;
    const agent = answer.from;
    const key = `${room.id}\u0000${agent}`;
    const next = (chains.get(key) ?? Promise.resolve()).then(() => runTurn(room, agent, asked, signal));
    chains.set(key, next);
    void next.finally(() => { if (chains.get(key) === next) chains.delete(key); });
  });

  const sub = ledger.onMessage((message, room) => {
    // Agent answers are routed by runTurn above (it knows the route); server lines never route.
    if (message.fromKind !== 'human') return;
    route(message, (message.to ?? []).filter((t) => room.agents.has(t)));
  });

  const api: RoomRouter = {
    working: (roomId) => [...(inflight.get(roomId)?.keys() ?? [])],
    live: (roomId) => (turns.get(roomId) ?? []).map(({ abort: _abort, ...turn }) => ({ ...turn })),
    stop: (roomId, trigger) => {
      const ending = (turns.get(roomId) ?? []).filter((t) => (!trigger || t.trigger === trigger) && (t.state === 'waiting' || t.state === 'working'));
      const lines = new Map<string, Turn[]>();
      for (const t of ending) { t.state = 'stopped'; lines.set(t.trigger, [...(lines.get(t.trigger) ?? []), t]); }
      for (const [line, stopped] of lines) {
        stopping.add(line);
        for (const t of stopped) t.abort?.abort();
        // wait: one turn of the loop, so that the words already written take their place before the line that says «stopped»
        setTimeout(() => { stopping.delete(line); if (!disposed) { ledger.system(roomId, `stopped: ${stopped.map((t) => t.agent).join(', ')}`, line); settle(roomId, line); } }, 0);
      }
      return ending.length;
    },
    scheduled: async (roomId, agent, text, signal) => {
      const room = ledger.roomState(roomId);
      if (disposed || !room?.agents.has(agent)) throw new Error('the bot is not in this room');
      const line = ledger.system(roomId, automationLine(agent, text));
      if (!line) throw new Error('the room was not found');
      const turn: Turn = { trigger: line.id, agent, state: 'waiting' };
      turns.set(roomId, [...(turns.get(roomId) ?? []), turn]);
      const stop = (): void => { api.stop(roomId, line.id); };
      signal?.addEventListener('abort', stop, { once: true });
      if (signal?.aborted) stop();
      const key = `${roomId}\u0000${agent}`;
      const next = (chains.get(key) ?? Promise.resolve()).then(() => runTurn(room, agent, line, undefined, turn));
      chains.set(key, next);
      try { await next; } finally { signal?.removeEventListener('abort', stop); if (chains.get(key) === next) chains.delete(key); }
      return turn.state === 'done' ? 'end_turn' : turn.state === 'stopped' ? 'cancelled' : 'error';
    },
    besideLine: (roomId, message) => { if (turns.get(roomId)?.some((t) => t.trigger === message)) pages.set(message, { read: false }); },
    idle: async () => { while (chains.size) await Promise.all([...chains.values()]); },
    dispose: () => { disposed = true; sub.dispose(); feedbackSub.dispose(); for (const a of aborts) a.abort(); },
  };
  return api;
}

// ── runtimes ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** cli runtime: `command` with the prompt on stdin, the reply = stdout. The subprocess is killed on abort. */
export function cliRoomResponder(spec: RoomAgentSpec, spawnImpl: typeof Bun.spawn = Bun.spawn): RoomResponder {
  return async (input, signal) => {
    const command = spec.command ?? [];
    const child = spawnImpl([...command], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    const kill = (): void => { try { child.kill(); } catch { /* already gone */ } };
    signal.addEventListener('abort', kill, { once: true });
    try {
      const stdin = child.stdin as unknown as { write: (s: string) => void; end: () => void };
      stdin.write(renderTurnPrompt(input));
      stdin.end();
      const [out, err, code] = await Promise.all([
        new Response(child.stdout as ReadableStream).text(),
        new Response(child.stderr as ReadableStream).text(),
        child.exited,
      ]);
      if (code !== 0) throw new Error(`${command[0]} exited ${code}: ${err.trim().split('\n').slice(-1)[0] ?? ''}`.slice(0, 200));
      return out;
    } finally { signal.removeEventListener('abort', kill); }
  };
}

/** mail runtime: a pointer mail to the seat/hand/elan; it answers by itself with `eln room post --as`. */
export function mailRoomResponder(post: (envelope: { readonly to: string; readonly body: string; readonly refs: readonly string[] }) => void): RoomResponder {
  return async (input) => {
    const to = input.agent.replace(/^(seat|hand):/, '');
    post({
      to,
      body: `[room] ${input.room.title}: ${input.trigger.fromName ?? input.trigger.from} addressed you — ${input.trigger.body.slice(0, 280)}\n`
        + `Answer in the room: eln room post ${input.room.id} --as ${input.agent} --reply-to ${input.trigger.id} "<answer>"`,
      refs: [`room:${input.room.id}#${input.trigger.seq}`],
    });
    return undefined;
  };
}
