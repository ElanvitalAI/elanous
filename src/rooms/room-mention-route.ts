// ROOMS-MENTION-ROUTE (내부 문서 `ELANOUS-ROOMS` §4-3) — a line that addresses an invited agent becomes one turn of
// that agent; the reply lands in the same thread AS the agent (the ledger stamps the sender from the principal).
//   · runtime cli  — subscription CLIs on this host (`codex exec` · `claude -p`): one subprocess per turn, the thread on stdin.
//   · runtime mail — seats · hands · elans: a pointer mail (`room:<id>#<seq>` · body never copied twice); the agent answers
//                    with `eln room post <room> --as <address>`.
// Ask-only: bots wake only when named by a person, and a bot reply wakes nobody. Legacy agents may still route
// to other legacy agents, subject to the ledger's ping-pong judge.
// Observation: every turn start/finish/failure is a `rooms.route` debug line; a failed or late turn leaves one server line
// in the thread («<agent> did not answer: …») so the room never waits silently.
import { debug } from '../debug/log.js';
import type { RoomAgentSpec, RoomFeedbackSignal, RoomsPolicy } from './room-policy.js';
import type { RoomAgentAddress, RoomLedger, RoomMessage, RoomState } from './room-ledger.js';

export interface RoomTurnInput {
  readonly agent: RoomAgentAddress;
  readonly label: string;
  readonly room: { readonly id: string; readonly title: string; readonly space: string };
  /** The line that woke the agent. */
  readonly trigger: RoomMessage;
  /** The thread so far (oldest first, policy.router.contextMessages at most), trigger included. */
  readonly context: readonly RoomMessage[];
  /** ROOMS-SLACK-LIKE: a person's reaction on this agent's previous answer, as one signal (look-again · redo). */
  readonly feedback?: RoomFeedbackSignal;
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
}

export interface RoomRouter {
  /** Agents with a turn in flight per room (the «working…» chips). */
  readonly working: (roomId: string) => RoomAgentAddress[];
  /** Resolves when every turn started so far has finished (tests · orderly shutdown). */
  readonly idle: () => Promise<void>;
  readonly dispose: () => void;
}

export function roomAgentLabel(policy: RoomsPolicy, agent: RoomAgentAddress): string {
  return policy.agents.find((a) => a.address === agent)?.label ?? agent;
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

  const contextOf = (room: RoomState, trigger: RoomMessage): RoomMessage[] => {
    const thread = trigger.thread ?? trigger.id;
    const inThread = room.recent.filter((m) => m.seq <= trigger.seq && (m.id === thread || m.thread === thread || (!trigger.thread && !m.thread)));
    return inThread.slice(-policy.router.contextMessages);
  };

  const runTurn = async (room: RoomState, agent: RoomAgentAddress, trigger: RoomMessage, feedback?: RoomFeedbackSignal): Promise<void> => {
    if (disposed || !room.agents.has(agent)) return;
    const responder = responderFor(agent);
    const label = roomAgentLabel(policy, agent);
    if (!responder) {
      ledger.system(room.id, `${agent} has no runtime on this host — the message is kept here for it`, trigger.id);
      debug.log('rooms.route', 'no-runtime', { room: room.id, agent });
      return;
    }
    const abort = new AbortController();
    aborts.add(abort);
    const timer = setTimeout(() => abort.abort(), policy.router.replyTimeoutMs);
    bump(room.id, agent, 1);
    const started = Date.now();
    debug.log('rooms.route', 'turn-start', { room: room.id, agent, trigger: trigger.id });
    try {
      const reply = await Promise.race([
        responder({ agent, label, room: { id: room.id, title: room.title, space: room.space }, trigger, context: contextOf(room, trigger), ...(feedback ? { feedback } : {}) }, abort.signal),
        new Promise<never>((_, reject) => abort.signal.addEventListener('abort', () => reject(new Error(`no answer within ${Math.round(policy.router.replyTimeoutMs / 1000)}s`)), { once: true })),
      ]);
      if (disposed) return;
      if (reply === undefined) { debug.log('rooms.route', 'turn-handed', { room: room.id, agent, ms: Date.now() - started }); return; }
      if (!reply.trim()) throw new Error('empty answer');
      const text = reply.trim().slice(0, policy.router.replyMaxChars);
      // The reply is the agent's own line: the ledger checks the agent is still invited and judges it like any post.
      const posted = ledger.post({ kind: 'agent', address: agent }, room.id, { body: text, replyTo: trigger.id, kind: 'answer' });
      if (!posted.ok) {
        if (posted.error !== 'refused-ping-pong') ledger.system(room.id, `${agent} reply refused (${posted.error}): ${posted.message}`.slice(0, 400), trigger.id);
        debug.log('rooms.route', 'reply-refused', { room: room.id, agent, error: posted.error });
        return;
      }
      debug.log('rooms.route', 'turn-done', { room: room.id, agent, ms: Date.now() - started, reply: posted.value.message.id });
      // An answer that names another invited agent is a new turn for it (ask-only · ping-pong judged at that agent's post).
      if (!agent.startsWith('bot:')) route(posted.value.message, posted.value.route.filter((address) => !address.startsWith('bot:')));
    } catch (error) {
      if (disposed) return;
      const why = (error instanceof Error ? error.message : String(error)).slice(0, 200);
      ledger.system(room.id, `${agent} did not answer: ${why}`, trigger.id);
      debug.log('rooms.route', 'turn-failed', { room: room.id, agent, error: why });
    } finally {
      clearTimeout(timer);
      aborts.delete(abort);
      bump(room.id, agent, -1);
    }
  };

  // One chain per (room, agent): an agent answers one line of a room at a time, in order.
  const route = (message: RoomMessage, agents: readonly RoomAgentAddress[]): void => {
    const room = ledger.roomState(message.room);
    if (!room || disposed) return;
    for (const agent of agents) {
      if (agent === message.from || !room.agents.has(agent)) continue;
      const key = `${room.id}\u0000${agent}`;
      const next = (chains.get(key) ?? Promise.resolve()).then(() => runTurn(room, agent, message));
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

  return {
    working: (roomId) => [...(inflight.get(roomId)?.keys() ?? [])],
    idle: async () => { while (chains.size) await Promise.all([...chains.values()]); },
    dispose: () => { disposed = true; sub.dispose(); feedbackSub.dispose(); for (const a of aborts) a.abort(); },
  };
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
