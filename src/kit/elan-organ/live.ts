// kit/elan-organ/live — a `level: live` organ really starts its task Elans (ELAN-ORGAN-LIVE-STARTELAN · 0.4.5 P0 · 대표 12-04 «부서
//엘란은 하나의 러너 안의 역할이 아니라 진짜 엘란 — 자기 임대 · 몸 · 기억 · 두뇌»).
//
// S: the organ engine (#42288) decides formation · captain · split · reap · dissolve, and the 12-03 고객사 demo showed it — but the
//    department Elans were roles inside one runner: no startElan life (own lease · body · memory · brain), no door, no death.
// C: a live organ had nothing that turns a `split` into a running Elan, watches it end or die, gives its lease back and starts the
//    next one — so «one Elan dies → the organ heals» and «each department thinks with its own brain» could not happen.
// Q: one driver, shared by every live organ (no per-organ TS), that runs the tick, opens each slot's Elan through THE assignment
//    door (#42280) with its own workdir body (#42305) and its own brain (uses.yaml grades), in parallel, and feeds what happened back
//    into the next tick?
// A: `driveLiveOrgan(input, deps)`: tick (runOrganTick) → the tick's `assign` port = the door: brain (brain.ts) → `deps.door.open`
//    (live: assignWork · the fleet backend = startElan) → the Elan handle is kept by lease; the door call returns at once, so N
//    splits = N Elans running together. Between ticks the driver waits for the first Elan to end (or the tick period): done → its
//    units leave the source · failed → the slot's stage failed (units back to the board) · died (the handle threw) → the slot is
//    down → the doctor reaps → the driver releases that lease on the door ledger (`deps.door.release`) → the tick re-splits onto a
//    NEW Elan. Every step is an organ-event@1 line (events.ts) on `deps.emit`; the Elans' artifact envelopes are collected by role
//    for the captain (aggregate@1).
//
// 세 얼굴: 관측 = organ-event@1 lines (events-g<n>.jsonl) ⊕ the organ channel ⊕ the door's lease rows / 판단 근거 = organ.yaml ⊕ the
//          Elan ends ⊕ uses.yaml grades / 수복과 인계 = a dead Elan's lease is released and its units re-split (reap · resplit) · a brain
//          that fits nothing = no body (the tick records the missing organ) · a door refusal = the same.
import { OrganGenerationFenced } from './store.js';
import type { OrganMemoryNote, OrganMove, OrganNeed, OrganTickDeps, OrganTickResult } from './tick.js';
import type { OrganSpec } from './spec.js';
import { taskMemberFor } from './spec.js';
import type { ElanBrain } from './brain.js';
import { elanEvents, organEvents, organEventSay, STOPPED_BY_CHAT, type ElanFact, type OrganEventLine, type RaisedOrganDecision } from './events.js';
import { aggregateEvents, type AggregateResult, type AggregateSpec } from './aggregate-package.js';
import type { ArtifactEnvelope } from './artifact.js';
import { createAskDesk, type AskRow, type OrganAskPort } from './ask-desk.js';
import type { ApprovalPort } from '../../loop-agent/v5/elan-life.js';

/** One work unit the live organ forms on (the source of a live organ is the caller's list — an RFP's department units …). */
export interface LiveUnit {
  readonly ladderLevel?: number;
  /** Explicit executable verification; requires an L2b workspace adapter at the captain boundary. */
  readonly testArgv?: readonly string[];
  /** The fleet body that takes this unit (hetero-body.yaml code_slice). */ readonly body?: string; /** Minutes it may work there. */ readonly timeoutMin?: number;
  /** The brain of its first attempt: a route of the LLM catalog, or `hq:<backend>` for HQ's own session. */ readonly brain?: string;
  readonly verb?: string; readonly deliverable?: string; readonly base?: string; /** A commit that already holds part of this slice: its first body starts there. */ readonly start?: string; readonly avoidHosts?: readonly string[];
  /** The one server its first attempt runs on. A later attempt may go anywhere else, since that server may be the reason. */ readonly host?: string;
  readonly expectedRamMb?: number; readonly isolationTags?: readonly string[];
  readonly id: string; readonly role?: string; readonly goal: string; readonly files?: readonly string[];
  /** A short name for the board card and the tile (the goal can be a whole brief) — absent = the goal. */
  readonly title?: string;
  /** The Elan's work units for this unit (a PR number for a land repair · the pr-ready judge reads it) — absent = the goal. */
  readonly items?: readonly string[];
  /** The done-when checks the unit's Elan must pass (e.g. probe:pr-ready) — the source that formed the unit knows its judge. */
  readonly doneWhen?: readonly string[];
}

/** An artifact a department Elan produced (elanous/elan-artifact@1 envelope). */
export type LiveArtifact = ArtifactEnvelope;
export interface LiveElanEnd { /** Its server turned it away before any work: no failure of the unit. `later` = the server was only full. */ readonly turnedAway?: 'elsewhere' | 'later'; readonly member?: import('../../worker/union-member.js').UnionMember; /** Folders the body could not clean. */ readonly left?: number; readonly billing?: 'subscription' | 'credit'; readonly minutes?: number | null; /** The model that worked. */ readonly selectedBrain?: string; /** false = the body did not name it; selectedBrain is the one asked for. */ readonly brainMeasured?: boolean; readonly gbHours?: number | null; readonly bodyKind?: string; /** Worker-measured execution driver, distinct from the model provider. */ readonly memberBody?: string; readonly code?: import('../../worker/code-deliverable.js').CodeDeliverable; readonly report?: { readonly kind: 'REPORT'; readonly text: string }; readonly pid?: number; readonly verdict: 'done' | 'failed'; readonly reason: string; readonly artifacts: readonly LiveArtifact[] }
export interface LiveElanRequest {
  readonly onProgress?: (event: import('../../worker/union-member.js').UnionMemberProgress) => void;
  readonly organ: string; readonly lease: string; readonly role: string; readonly template: string;
  readonly brain: ElanBrain; readonly units: readonly LiveUnit[]; readonly goal: string;
  /** The part's own lane in its area: the lease, when the member declares an isolation (worktree · pod) — null = the whole area. */
  readonly lane: string | null;
  /** The organ's ask desk for this part (ELAN-ORGAN-ASK-DEDUPE) — its approval cards go through the organ, one ask per question. */
  readonly approval?: ApprovalPort;
  /** DESKTOP-PROJECT-CONTEXT — what the project-context receptor answered for the organ's working folder (instruction files ⊕
   *  retrieved passages, each under its file name) — the world's facts, not a hint. Absent = the folder belongs to no project. */
  readonly context?: string;
  readonly upstream?: readonly Pick<LiveArtifact, 'id' | 'path' | 'facts'>[];
}
/** A started Elan: its instance id and the promise of its end (a rejection = the Elan died). */
export interface LiveElanHandle { /** What the body has committed, read once it ended: HQ has it, also when the body died. */ readonly made?: () => string | null; readonly body?: string; readonly host?: string | null; readonly branch?: string; readonly base?: string; readonly elan: string; readonly done: Promise<LiveElanEnd>; stop?(reason: string): void }

export interface LiveOrganDeps {
  /** The one assignment door: lease the need on the door's ledger and open the body by running `start` (live = assignWork ·
   *  backend fleet). Answers the body id or a refusal. */
  readonly door: {
    open(need: OrganNeed, brain: ElanBrain, start: () => Promise<LiveElanHandle | { readonly refused: string; readonly busy?: boolean; readonly permanent?: boolean }>): Promise<{ readonly body: string; readonly host?: string | null; readonly handle: LiveElanHandle } | { readonly refused: string; readonly busy?: boolean; readonly permanent?: boolean }>;
    /** Give the lease back (a reaped / dissolved slot) — the door's ledger row is closed. */
    release(organ: string, lease: string, previousBody?: string): void;
    /** True only when the current member's ledger row is known to have expired. */
    expired?(lease: string, body: string, now: Date): boolean;
  };
  /** startElan (src/loop-agent/v5/elan-life.ts) for this template with this brain and this lease's own workdir body. */
  start(req: LiveElanRequest): Promise<LiveElanHandle | { readonly refused: string; readonly busy?: boolean; readonly permanent?: boolean }>;
  /** The brain of a need (brain.ts elanBrain over the member's / template's declaration). */
  brainOf(need: OrganNeed): ElanBrain | { readonly refused: string };
  /** Classify a member failure before the captain schedules the next tick. */
  autopsy?(reason: string): Promise<string>;
  /** The brain door's receptor (GUARDIAN-BRAIN-ROUTER · kit/brain-door): every Elan end is a call result of its brain — done with
   *  artifacts = ok · failed / died / done with no artifact = a failure (classified there). Answers the hold it put on the brain
   *  (null = none) — the next brainOf already routes around it, on this organ and on every other consumer. */
  brainReport?(brain: ElanBrain, result: { readonly ok: true } | { readonly ok: false; readonly error: string }): string | null;
  /** One organ tick with its writes (store.ts runOrganTick · sims may pass organTick over an in-memory state). */
  tick(facts: import('./tick.js').OrganFacts, now: Date, deps: OrganTickDeps & { readonly ownerGeneration?: number; readonly ownerPhase?: 'active' | 'dormant' }): Promise<OrganTickResult>;
  /** Resident members by role (convener · doctor) — the driver IS the convener of a live organ it was asked to run. */
  readonly residents?: () => Readonly<Record<string, 'up' | 'down'>>;
  readonly decide?: OrganTickDeps['decide'];
  /** aggregate@1 — the captain merges and checks the parts (live = aggregate.ts runAggregate · graph runner · Jev decide). */
  aggregate?(input: { readonly spec: AggregateSpec; readonly parts: Record<string, ArtifactEnvelope[]>; readonly prior?: AggregateResult; readonly runId: string }): Promise<AggregateResult>;
  /** The owner's human node (ELAN-ORGAN-HUMAN-DECISION): ask = one card on the real decision ledger (same ref → same card) ·
   *  answer = its recorded choice (null = not answered yet). Absent = the old line: human.needed is emitted and the organ packages. */
  readonly human?: {
    /** `delegated` = the question went to the routed owner (not a card): the slot waits, the next run opens the door again. */
    ask(q: OrganHumanAsk): RaisedOrganDecision | { readonly delegated: string } | { readonly refused: string };
    answer(id: string): { readonly choice: string; readonly by: string } | null;
  };
  /** DESKTOP-PROJECT-CONTEXT — the project-context receptor for the organ's working folder (src/project/project-context.ts): read
   *  once when the organ convenes; its files become one `context.read` event («Read: <file>» per file). Absent / null = the folder
   *  belongs to no project. */
  context?(): OrganContextReading | null | Promise<OrganContextReading | null>;
  emit(line: OrganEventLine): void;
  eventCursor?(generation: number): number;
  recoverState?(): import('./tick.js').OrganState | null;
  recoverOutputs?(generation: number, slots: readonly string[]): Readonly<Record<string, readonly LiveArtifact[]>>;
  markBlockedNotified?(generation: number, unit: string, decision: string): void;
  recoverSlots?(): ReadonlyArray<{ readonly slot: string; readonly units: readonly string[]; readonly status: 'running' | 'done' | 'failed'; readonly reason: string }>;
  now(): Date;
  /** Wait at most ms (the tick period) — resolves early when an Elan ends. */
  sleep(ms: number): Promise<void>;
  log?(event: string, data: Record<string, unknown>): void;
  /** The decision path the organ asks the person through (live = the decision ledger) — absent = cards stop the part (needsApproval). */
  readonly ask?: OrganAskPort;
}

/** The project context an organ read (src/project/project-context.ts organProjectContext): files ⊕ evidence ⊕ the text its Elans get. */
export interface OrganContextReading {
  readonly projectId: string; readonly projectName: string;
  readonly files: readonly string[]; readonly evidence: readonly string[];
  /** Instruction files ⊕ passages, each under its file name — handed to every Elan the organ starts (LiveElanRequest.context). */
  readonly block: string;
}

/** One question the organ puts to its owner — choices are keyed by the organ's own words (approve · rework-<role> · accept-with-note · stop). */
export interface OrganHumanAsk {
  readonly organ: string; readonly gen: number; readonly node: string; readonly round: number;
  readonly title: string; readonly situation: string; readonly problem: string;
  /** Each packaged part as a ref (elan-artifact:<id>?<facts>) — the detail the card's short SCQA leaves out. */
  readonly parts?: readonly string[];
  readonly choices: ReadonlyArray<{ readonly key: string; readonly label: string; readonly consequence: string }>;
}

export interface LiveOrganInput {
  readonly sourceFormation?: string;
  readonly startDormant?: boolean;
  readonly spec: OrganSpec;
  readonly units: readonly LiveUnit[];
  /** Ticks at most (a live organ also ends on its own wall / idle budget). */
  readonly maxTicks: number;
  readonly missionFolder?: string;
  readonly packFolder?: string;
  /** The run as the chat that started it knows it: every Elan is written down there, and its stop ends this drive. */
  readonly team?: import('../team-run/run.js').TeamRun;
  /** Tick period while Elans run. */
  readonly tickEveryMs: number;
}

export interface CaptainPlacement {
  readonly branch?: string;
  readonly base?: string;
  /** The commit of an earlier body it went on from. */ readonly start?: string;
  readonly slot: string;
  readonly units: readonly string[];
  readonly body: string;
  readonly host: string | null;
  readonly route: string;
  readonly reason: string;
}

export interface LiveOrganResult {
  readonly dissolved: boolean;
  /** The package reached its owner and was accepted (or needs no owner): a dissolve alone is not a delivery. */
  readonly delivered: boolean;
  readonly note: OrganMemoryNote | null;
  readonly ticks: number;
  /** role → the artifacts its Elans produced (latest last) — the captain's aggregation input. */
  readonly outputs: Readonly<Record<string, readonly LiveArtifact[]>>;
  /** lease → the Elans that held it, in order (a dead Elan's lease is released · the re-split gets a new lease). */
  readonly elans: ReadonlyArray<{ readonly lease: string; readonly role: string; readonly elan: string; readonly brain: ElanBrain; readonly end: 'done' | 'failed' | 'died' | 'running' }>;
  readonly released: readonly string[];
  readonly events: readonly OrganEventLine[];
  readonly moves: readonly OrganMove[];
  /** Every aggregate@1 round of the captain (the last = the package verdict) — [] = the organ declares no aggregate. */
  readonly aggregates: readonly AggregateResult[];
  /** Every owner question and its answer (null answer = the wait budget ran out). */
  readonly human: ReadonlyArray<{ readonly node: string; readonly decision: string | null; readonly choice: string | null; readonly by: string | null; readonly refused?: string }>;
  /** One row per question the organ asked the person (ELAN-ORGAN-ASK-DEDUPE) — joined parts ride the same row. */
  readonly asks: readonly AskRow[];
}

interface Running { lease: string; role: string; elan: string; body: string; brain: ElanBrain; units: string[]; handle: LiveElanHandle; settled: null | { end: LiveElanEnd } | { died: string } }

/** Drive one live organ from its unit list to dissolution (or maxTicks). */
/** The delivery contract of a role's part, from the organ YAML: each artifact it owes (package.parts) and the facts the captain's
 *  checks read from it. null = the organ declares no package part for the role. */
export function partContract(spec: OrganSpec, role: string): string | null {
  const parts = spec.package?.package.parts.filter(p => p.role === role) ?? [];
  if (!parts.length) return null;
  const facts = (artifact: string): string[] => [...new Set((spec.package?.checks ?? []).flatMap(c => [c.left, ...(c.rightSum ?? [c.right])])
    .filter(ref => ref.startsWith(`${artifact}.`) && !ref.endsWith('.$filename')).map(ref => ref.slice(artifact.length + 1)))];
  const owed = parts.map(p => { const f = facts(p.artifact); return `${p.artifact}${f.length ? ` (facts: ${f.join(', ')})` : ''}${p.required ? '' : ' — optional'}`; });
  return `deliver: elan-artifact@1 envelope(s) ${owed.join(' · ')} — each artifact file and its envelope in $ELANOUS_ELAN_ARTIFACTS (format graphs/loop-agents/_shared/elan-artifact.yaml); facts are values read from the artifact itself`;
}

export async function driveLiveOrgan(input: LiveOrganInput, deps: LiveOrganDeps): Promise<LiveOrganResult> {
  const { spec } = input;
  const units: LiveUnit[] = [...input.units];
  const unitById = new Map(units.map(u => [u.id, u]));
  const aggregates: AggregateResult[] = []; let packaged = !spec.package || !deps.aggregate;
  const toldRefused = new Set<string>();
  const humanLog: { node: string; decision: string | null; choice: string | null; by: string | null; refused?: string }[] = []; let humanRounds = 0;
  const since = deps.now().toISOString();
  const initialState = deps.recoverState?.();
  if (input.startDormant && initialState?.phase === 'active') throw new OrganGenerationFenced();
  const done = new Set<string>(initialState?.phase === 'active' ? Object.entries(initialState.units).filter(([, u]) => u.done).map(([id]) => id) : []);
  const running = new Map<string, Running>();
  const placements: CaptainPlacement[] = [];
  const history: { lease: string; role: string; elan: string; brain: ElanBrain; end: 'done' | 'failed' | 'died' | 'running' }[] = [];
  const outputs: Record<string, LiveArtifact[]> = {};
  const restoreOutputs = (slots: readonly string[]): void => {
    if (!initialState || slots.length === 0) return;
    for (const [role, artifacts] of Object.entries(deps.recoverOutputs?.(initialState.generation, slots) ?? {})) {
      (outputs[role] ??= []).push(...artifacts);
    }
  };
  if (initialState?.phase === 'active') restoreOutputs(initialState.slots.filter(s => s.status === 'done' && s.units.some(id => unitById.has(id))).map(s => s.id));
  const released: string[] = [];
  const events: OrganEventLine[] = []; const allMoves: OrganMove[] = [];
  let ownerGeneration = initialState?.generation ?? 0;
  let ownerPhase: 'active' | 'dormant' = initialState?.phase ?? 'dormant';
  let gen = initialState?.phase === 'active' ? initialState.generation : 0;
  let seq = gen ? deps.eventCursor?.(gen) ?? 0 : 0;
  let contextRead = false;
  // DESKTOP-PROJECT-CONTEXT — read once, before the first tick can start an Elan (the tick's assign starts them)
  let projectContext: OrganContextReading | null = null;
  if (deps.context) { try { projectContext = await deps.context(); } catch { projectContext = null; } }
  let wake: (() => void) | null = null;
  const halt = input.team?.signal;
  const halted = (): boolean => halt?.aborted === true;
  const pause = (ms: number): Promise<void> => halted() ? Promise.resolve() : new Promise<void>((resolve, reject) => {
    const go = (): void => { halt?.removeEventListener('abort', go); resolve(); };
    halt?.addEventListener('abort', go, { once: true });
    deps.sleep(ms).then(go, reject); // wait-reason: the driver rests until its next look; a stop wakes it at once
  });
  // The chat was stopped: the questions of the organ close, its Elans were asked to end, and the next tick tells the engine. Who has
  // ended and who has not becomes one line, once: before the organ dissolves, or as soon as the wait for them is over.
  let stopTold = false, stopSaid = false;
  const sayStop = async (): Promise<void> => {
    const stop = await input.team!.stop(STOPPED_BY_CHAT);
    if (!stopSaid) { stopSaid = true; factsQueue.push({ kind: 'stopped', stop }); }
  };
  const onHalt = (): void => { desk.close(); void sayStop().then(() => wake?.()); wake?.(); };
  const emit = (lines: readonly OrganEventLine[]): void => { for (const line of lines) { const l = organEventSay(line); events.push(l); deps.emit(l); } seq = lines.at(-1)?.seq ?? seq; };
  const factsQueue: ElanFact[] = [];
  // the organ asks the person once per question (ask-desk.ts) — its lines are flushed with the tick's other events
  const deskLines: { type: string; say: string; [k: string]: unknown }[] = [];
  const desk = createAskDesk({ organ: spec.id, run: `${spec.id}@${since}`, port: deps.ask ?? null,
    sleep: () => pause(input.tickEveryMs), event: (e) => { deskLines.push(e); deps.log?.(`elan.organ.${e.type}`, { organ: spec.id, ...e }); } });
  // ELAN-STAGE-LIVE-RUN (§8a interaction contract): a line «to» a role must name the Elan doing that role now, or the stage has no
  // tile to draw it on — the newest running Elan of the role, else the newest one that ran it
  let captainId: string | null = null; // the elected captain's member id (the stage's captain tile) — sign-off answers go back to it
  const elanOfRole = (role: string): string | null =>
    [...running.values()].reverse().find(r => r.role === role)?.elan ?? [...history].reverse().find(h => h.role === role)?.elan ?? null;
  const flushDesk = (at: string): void => {
    if (!deskLines.length) return;
    // each answer the organ receives is also an Elan answer line (signal.sent kind answer · from the person → the asking Elan) —
    // the producer the stage's question ⇄ answer wires read (#43099)
    const withAnswers = deskLines.splice(0).flatMap(e => e.type !== 'human.replied' ? [e]
      : [e, { type: 'signal.sent', kind: 'answer', from: 'person', who: typeof e.by === 'string' ? e.by : 'person', to: elanOfRole(String(e.dept ?? '')) ?? String(e.dept ?? 'organ'),
        dept: e.dept, decisionId: e.decisionId, text: String(e.answer ?? ''), say: `The answer «${String(e.answer ?? '')}» goes back to the ${String(e.dept ?? '')} Elan.` }]);
    const lines = withAnswers.map((e, i) => ({ v: 1 as const, seq: seq + i + 1, at, organ: spec.id, gen, ...e }));
    emit(lines as OrganEventLine[]);
  };

  // DOOR-PERMANENT-REFUSAL: one owner card per refusal reason · «retry» re-opens the door · «stop» ends the organ undelivered
  const blockedCards = new Map<string, { id: string | null; answered: boolean }>(); let stoppedBy: string | null = null;
  const blocked = (role: string, why: string): { readonly wait: string } => {
    const card = blockedCards.get(why);
    if (card?.id && !card.answered && deps.human) {
      const got = deps.human.answer(card.id);
      if (got) {
        card.answered = true;
        emit([{ v: 1, seq: seq + 1, at: deps.now().toISOString(), organ: spec.id, gen, type: 'human.answered', node: 'world-blocked', decision: card.id, choice: got.choice, by: got.by, say: `The owner answered ${got.choice} (${got.by}).` }]); emit([{ v: 1, seq: seq + 1, at: deps.now().toISOString(), organ: spec.id, gen, type: 'signal.sent', kind: 'answer', from: 'person', who: got.by, to: captainId ?? 'organ', decision: card.id, text: got.choice, say: `The answer «${got.choice}» goes back to the captain.` }]);
        if (got.choice === 'stop') stoppedBy = `${card.id} ${got.by}`;
        else blockedCards.delete(why); // retry: the next refusal for the same reason asks again
      }
      return { wait: why };
    }
    if (card) return { wait: why };
    const q: OrganHumanAsk = { organ: spec.id, gen, node: 'world-blocked', round: blockedCards.size + 1, title: `${spec.title} — the world refuses a part`,
      situation: `${spec.id} cannot start its ${role} part here and spends no run on it.`, problem: why.slice(0, 150),
      choices: [{ key: 'retry', label: 'Retry after fixing it', consequence: 'the organ tries the part again on its next tick' },
        { key: 'stop', label: 'Stop here', consequence: 'the organ dissolves without delivering the package' }] };
    const raised = deps.human ? deps.human.ask(q) : null;
    const id = raised && 'id' in raised ? raised.id : null;
    const delegated = raised && 'delegated' in raised ? raised.delegated : null;
    blockedCards.set(why, { id, answered: false });
    emit([{ v: 1, seq: seq + 1, at: deps.now().toISOString(), organ: spec.id, gen, type: 'human.needed', node: 'world-blocked', role, ask: why,
      ...(raised && 'id' in raised ? { decision: raised.id, options: raised.options } : {}), ...(raised && 'refused' in raised ? { refused: raised.refused } : {}),
      ...(delegated ? { delegated } : {}),
      say: `The ${role} part cannot start here (${why.slice(0, 120)}) — the captain asks the owner${id ? ` (${id})` : delegated ? ` (${delegated})` : ''} and spends no run.` }]);
    return { wait: why };
  };

  const assign = async (need: OrganNeed): Promise<string | null | { readonly wait: string }> => {
    if (halted()) return { wait: STOPPED_BY_CHAT };
    const brain = deps.brainOf(need);
    if ('refused' in brain) {
      deps.log?.('elan.organ.brain-refused', { organ: spec.id, lease: need.lease, why: brain.refused });
      factsQueue.push({ kind: 'refused', slot: need.lease, role: need.role ?? taskMemberFor(spec, null).role, by: 'brain', why: brain.refused, to: elanOfRole(need.role ?? taskMemberFor(spec, null).role) });
      return null;
    }
    const units = (need.units ?? []).map(id => unitById.get(id) ?? { id, goal: id });
    const role = need.role ?? taskMemberFor(spec, null).role;
    const template = need.template ?? taskMemberFor(spec, role).template!;
    const work = units.length === 1 ? units[0]!.goal : `${spec.goal} — ${units.map(u => u.goal).join(' · ')}`;
    // the organ's own declared contract for this role's part (package.parts ⊕ the facts its checks read) rides with the work — the
    // Elan learns what to deliver from the organ YAML, never from a hint in the units (12-04 canary aws2: two bodies wrote their notes
    // into the repo with no envelope, because only the demo units happened to spell the envelope id out)
    const contract = partContract(spec, role);
    const member = taskMemberFor(spec, role);
    const upstream = (member.after ?? []).flatMap(role => {
      const latest = new Map((outputs[role] ?? []).map(a => [a.id, a]));
      return [...latest.values()].map(({ id, path, facts }) => ({ id, path, facts }));
    });
    const goal = [work, contract,
      input.missionFolder ? `Mission folder: ${input.missionFolder}` : null,
      input.packFolder ? `Installed organ pack: ${input.packFolder}` : null,
      upstream.length ? `Upstream artifacts: ${JSON.stringify(upstream)}` : null].filter(Boolean).join('\n');
    // a member that declares an isolated body (worktree · pod) runs each part in its own lane of the area (ELAN-ORGAN-PART-AREA)
    const isolation = member.isolation ?? 'none';
    const lane = isolation === 'none' ? null : need.lease;
    const opened = await deps.door.open(need, brain, () => deps.start({ organ: spec.id, lease: need.lease, role, template, brain, units, goal, lane, upstream, approval: desk.portFor({ role }), ...(projectContext?.block ? { context: projectContext.block } : {}) }));
    if ('refused' in opened) {
      deps.log?.('elan.organ.door-refused', { organ: spec.id, lease: need.lease, why: opened.refused });
      // the reason is an organ event too (12-04 real run: the promo door refused six times and only the debug log knew why)
      factsQueue.push({ kind: 'refused', slot: need.lease, role, by: 'door', why: opened.refused, to: elanOfRole(role) });
      // permanent = no retry changes it (a code body outside a checkout · a missing template): the owner is asked ONCE per reason and
      // the slot waits without spending a run (12-04 installed build aws2: the same refusal spent all 10 runs, no one was told)
      if (opened.permanent) return blocked(role, opened.refused);
      // busy = the world host has no room now (capacity) — the slot waits and spends no task-Elan run; any other refusal spends one
      return opened.busy ? { wait: opened.refused } : null;
    }
    const r: Running = { lease: need.lease, role, elan: opened.handle.elan, body: opened.body, brain, units: units.map(u => u.id), handle: opened.handle, settled: null };
    running.set(need.lease, r);
    history.push({ lease: need.lease, role, elan: r.elan, brain, end: 'running' });
    input.team?.add({ id: r.elan, name: member.label ?? role, running: () => !r.settled, stop: (why) => r.handle.stop?.(why) });
    const placement = { slot: r.lease, units: r.units, body: opened.body, host: opened.host ?? null,
      ...(opened.handle.branch ? { branch: opened.handle.branch, base: opened.handle.base } : {}),
      route: brain.route, reason: brain.routerReason ?? 'First eligible route in declared order' };
    placements.push(placement);
    factsQueue.push({ kind: 'started', placement, slot: need.lease, elan: r.elan, role, units: r.units, brain: { route: brain.route, family: brain.family, channel: brain.channel, model: brain.model } });
    opened.handle.done.then(end => { r.settled = { end }; }, (e: unknown) => { r.settled = { died: e instanceof Error ? e.message : String(e) }; }).finally(() => wake?.());
    return opened.body;
  };

  const rework = (role: string, suffix: string, reason: string): LiveUnit => {
    const affected = new Set([role]);
    for (const member of spec.members) {
      if (member.kind === 'task' && member.after?.some(upstream => affected.has(upstream))) affected.add(member.role);
    }
    const base = units.find(u => u.role === role);
    if (done.has(`${role}-${suffix}`) || unitById.has(`${role}-${suffix}`)) suffix += `-${units.length + done.size}`;
    const fix: LiveUnit = { ...base, id: `${role}-${suffix}`, role, goal: `${base?.goal ?? role} — rework: ${reason}` };
    const reruns: LiveUnit[] = [];
    if (affected.size > 1) {
      // New units make the existing prerequisite check wait for the repaired inputs.
      for (let i = units.length - 1; i >= 0; i--) {
        const unit = units[i]!;
        if (!unit.role || !affected.has(unit.role)) continue;
        units.splice(i, 1);
        unitById.delete(unit.id);
        delete outputs[unit.role];
        if (unit.role !== role) reruns.unshift({ ...unit, id: `${unit.id}-${suffix}` });
      }
    }
    for (const unit of [fix, ...reruns]) {
      units.push(unit);
      unitById.set(unit.id, unit);
    }
    return fix;
  };

  // Both fresh and inherited member failures use the same subgraph and observable row.
  const autopsy = async (slot: string, role: string, reason: string, at: string): Promise<void> => {
    if (!deps.autopsy || units.length <= 1) return;
    const route = await deps.autopsy(reason).catch(() => 'needs-human');
    emit([{ v: 1, seq: seq + 1, at, organ: spec.id, gen, type: 'signal.sent',
      from: role, to: captainId, kind: 'autopsy@1', slot, reason, route, text: route }]);
  };

  const inherited = new Set(deps.recoverSlots?.().map(s => s.slot) ?? []);
  let ticks = 0; let note: OrganMemoryNote | null = null;
  // why the package is not delivered (card refused · no answer · stop · owner judgment with no desk) — the dissolve line says so
  // instead of «goal met» (12-08 rehearsal 2 D1: a Failed card under a «goal met» banner)
  let undelivered: string | null = null;
  if (halted()) onHalt(); else halt?.addEventListener('abort', onHalt, { once: true });
  while (ticks < input.maxTicks) {
    if (halted() && ownerPhase === 'dormant' && !running.size) break;
    const current = deps.recoverState?.();
    if (deps.recoverState && ((current?.generation ?? 0) !== ownerGeneration || (current?.phase ?? 'dormant') !== ownerPhase)) {
      emit([{ v: 1, seq: seq + 1, at: deps.now().toISOString(), organ: spec.id, gen, type: 'organ.fenced', say: 'Driver stopped: organ generation changed.' }]);
      break;
    }
    if (stoppedBy) {
      emit([{ v: 1, seq: seq + 1, at: deps.now().toISOString(), organ: spec.id, gen, type: 'organ.stopped', say: `The owner stopped the organ (${stoppedBy}) — nothing is delivered.` }]);
      break;
    }
    ticks += 1;
    const now = deps.now();
    // ── what the Elans did since the last tick ──
    const members: Record<string, 'up' | 'down'> = { convener: 'up', ...(spec.members.some(m => m.role === 'doctor') ? { doctor: 'up' } : {}), ...(deps.residents?.() ?? {}) };
    const stages: Record<string, 'done' | 'failed'> = {};
    const failureReasons: Record<string, string> = {}, turnedAway: Record<string, 'elsewhere' | 'later'> = {};
    for (const old of deps.recoverSlots?.() ?? []) {
      if (!inherited.has(old.slot) || old.status === 'running') continue;
      inherited.delete(old.slot);
      deps.door.release(spec.id, old.slot); released.push(old.slot);
      if (old.status === 'done') {
        restoreOutputs([old.slot]);
        for (const unit of old.units) done.add(unit);
        stages[old.slot] = 'done';
      } else {
        stages[old.slot] = 'failed'; failureReasons[old.slot] = old.reason;
        const role = initialState?.slots.find(s => s.id === old.slot)?.role ?? old.slot;
        await autopsy(old.slot, role, old.reason, now.toISOString());
      }
    }

    for (const r of [...running.values()]) {
      // A silent member may never settle. Consult the door before accepting even a
      // late success; an unreadable ledger is not evidence of expiry.
      let expired = false;
      try { expired = deps.door.expired?.(r.lease, r.body, now) === true; }
      catch (error) { deps.log?.('elan.organ.lease-read-failed', { organ: spec.id, lease: r.lease, why: String(error) }); }
      if (expired) {
        try { r.handle.stop?.('lease-expired'); } catch { /* the old body may already be gone */ }
        r.settled = { died: 'lease-expired' };
      }
      if (!r.settled) continue;
      running.delete(r.lease);
      // the Elan ended (done · failed · died): its lease row goes back to the door at once — a re-split takes a NEW lease
      if (!released.includes(r.lease)) { deps.door.release(spec.id, r.lease); released.push(r.lease); }
      const h = history.find(x => x.lease === r.lease && x.elan === r.elan)!;
      const away = 'end' in r.settled ? r.settled.end.turnedAway : undefined;
      // An Elan that the person stopped says nothing about its brain and needs no autopsy.
      if (deps.brainReport && !away && !halted()) {
        const st = r.settled;
        const result = 'died' in st ? { ok: false as const, error: st.died }
          : st.end.verdict !== 'done' ? { ok: false as const, error: st.end.reason || 'failed' }
          : st.end.artifacts.length === 0 ? { ok: false as const, error: `produced no artifacts (${st.end.reason || 'done'})` } : { ok: true as const };
        const held = deps.brainReport(r.brain, result);
        if (held) {
          deps.log?.('elan.organ.brain-held', { organ: spec.id, family: r.brain.family, route: r.brain.route, why: held });
          emit([{ v: 1, seq: seq + 1, at: deps.now().toISOString(), organ: spec.id, gen, type: 'signal.sent', from: 'world', to: r.role, kind: 'brain-held',
            family: r.brain.family, route: r.brain.route, text: held, say: `${r.brain.route} cannot think here now (${held}) — the ${r.role} Elan gets the next brain the guardian's door names.` }]);
        }
      }
      if (!away && !halted() && ('died' in r.settled || r.settled.end.verdict === 'failed')) {
        const reason = 'died' in r.settled ? r.settled.died : r.settled.end.reason;
        await autopsy(r.lease, r.role, reason, now.toISOString());
      }
      if ('died' in r.settled) {
        members[r.lease] = 'down';
        if (r.settled.died !== 'lease-expired') failureReasons[r.lease] = r.settled.died;
        h.end = 'died';
        factsQueue.push({ kind: 'ended', slot: r.lease, elan: r.elan, role: r.role, units: r.units, verdict: 'died', reason: r.settled.died, stopped: halted() });
        continue;
      }
      const end = r.settled.end;
      h.end = end.verdict;
      for (const raw of end.artifacts) {
        // the organ names who produced it (the Elan does not know its organ role) — the captain's parts are keyed by role
        const a: LiveArtifact = { ...raw, producedBy: { ...raw.producedBy, elan: r.elan, role: r.role } };
        (outputs[r.role] ??= []).push(a);
        factsQueue.push({ kind: 'artifact', slot: r.lease, role: r.role, node: r.units[0] ?? r.lease, artifact: a });
      }
      factsQueue.push({ kind: 'ended', slot: r.lease, elan: r.elan, role: r.role, units: r.units, verdict: end.verdict, reason: end.reason, stopped: halted() });
      if (end.verdict === 'done') for (const u of r.units) done.add(u);
      else { stages[r.lease] = 'failed'; failureReasons[r.lease] = end.reason; if (away) turnedAway[r.lease] = away; }
    }
    // ── aggregate@1: every unit done and no Elan running → the captain merges · checks · decides (a reassign = one rework unit) ──
    if (!halted() && !packaged && !running.size && units.every(u => done.has(u.id))) {
      // CUSTOMER-A 예행 3 D11 — the parts that just ended go on the board before the captain merges and asks the owner: the
      // sign-off can wait minutes, and the last writer stayed «Working» on the stage the whole time (its node.done and
      // artifacts arrived after the approval, stamped with the old time). Started/refused facts still follow this tick's moves.
      const finished = factsQueue.filter(f => f.kind !== 'started' && f.kind !== 'refused');
      if (finished.length) {
        for (const f of finished) factsQueue.splice(factsQueue.indexOf(f), 1);
        emit(elanEvents(finished, { spec, gen, at: now.toISOString(), seq0: seq }));
      }
      const prior = aggregates.at(-1);
      // the latest artifact of an id wins (a rework replaces the part it fixed)
      const parts = Object.fromEntries(Object.entries(outputs).map(([role, list]) => [role, [...list].reverse()]));
      const a = await deps.aggregate!({ spec: spec.package!, parts, ...(prior ? { prior } : {}), runId: `${spec.id}-g${gen}-aggregate-${aggregates.length + 1}` });
      aggregates.push(a);
      emit(aggregateEvents(a, { organ: spec.id, gen, at: now.toISOString(), seq0: seq }) as unknown as OrganEventLine[]);
      allMoves.push(...a.moves.map(m => ({ kind: m.kind as OrganMove['kind'], by: 'captain', why: m.why, ...(m.units ? { units: m.units } : {}), shadow: false, say: m.why })));
      if (a.outcome === 'reassign' && a.reassign) {
        undelivered = null;
        rework(a.reassign.role, `fix-${aggregates.length}`, a.reassign.note);
      } else {
        packaged = true;
        const needsOwner = a.outcome === 'ask-owner' || a.outcome === 'missing';
        const askText = a.outcome === 'missing' ? `missing part(s): ${(a.missing ?? []).join(', ')}` : `${a.conflict?.check ?? 'package'}: ${a.conflict?.why ?? 'owner judgment'}`;
        if (halted()) undelivered = STOPPED_BY_CHAT;
        else if (deps.human && (needsOwner || spec.signOff)) {
          // the owner's node: a real decision card · the organ waits (bounded by sign_off.wait_min) · a send-back is a rework unit
          const node = needsOwner ? 'ask-owner' : 'sign-off';
          const roles = [...new Set(spec.package!.package.parts.map(p => p.role))];
          const sendBack = humanRounds < spec.package!.conflict.maxReassign
            ? (needsOwner ? [a.conflict ? (spec.package!.checks.find(c => c.id === a.conflict!.check)?.owner ?? null) : null, ...(a.missing ?? []).map(m => m.split('.')[0]!)].filter((r): r is string => !!r && roles.includes(r)) : roles)
            : [];
          const approval = needsOwner
            ? { key: 'accept-with-note', label: 'Accept as is, with a note', consequence: 'the package is delivered with the discrepancy noted' }
            : { key: 'approve', label: 'Approve the package', consequence: 'the package is delivered and the organ dissolves' };
          const choices = [
            // a repair-owner package offers no acceptance while a part can still go back — once no part can (the rework budget is
            // spent), «accept with a note» stays so the owner keeps a real choice (12-08 rehearsal 2 D1: «Stop here» alone → the
            // decision ledger refused a one-option card → Failed while the stage said «goal met»)
            ...(needsOwner && spec.package!.conflict.repairOwner && sendBack.length ? [] : [approval]),
            ...[...new Set(sendBack)].map(r => ({ key: `rework-${r}`, label: `Send ${r} back to rework`, consequence: `a new ${r} Elan redoes its part, the captain re-checks and asks again` })),
            { key: 'stop', label: 'Stop here', consequence: 'the organ dissolves without delivering the package' },
          ];
          humanRounds += 1;
          // 12-04 run9 aws2: real part titles + facts overflowed the card's SCQA limit (≤ 2 sentences · ≤ 240 chars) → the card was
          // refused and the package went out unsigned. The situation is the count; each part (id + facts) rides the card's refs.
          const parts = a.package.parts.map(p => `elan-artifact:${p.id}${Object.keys(p.facts ?? {}).length ? `?${Object.entries(p.facts ?? {}).map(([k, v]) => `${k}=${v}`).join('&')}` : ''}`);
          const q: OrganHumanAsk = { organ: spec.id, gen, node, round: humanRounds, title: `${spec.title} — ${node === 'sign-off' ? 'owner sign-off' : 'owner judgment'}`,
            situation: `${spec.id} packaged ${a.package.parts.length} part(s) into one package · checks ${a.checks.filter(c => c.ok).length}/${a.checks.length} ok`, parts,
            problem: needsOwner ? askText : 'the package is checked — it needs the owner before delivery', choices };
          const asked = deps.human.ask(q);
          // a sign-off is the owner's own card — a «delegated» answer (world-blocked only) is no card here
          const raised = 'delegated' in asked ? { refused: `no card (${asked.delegated})` } : asked;
          if ('refused' in raised) {
            deps.log?.('elan.organ.human-refused', { organ: spec.id, node, why: raised.refused });
            humanLog.push({ node, decision: null, choice: null, by: null, refused: raised.refused });
            undelivered = `the owner's card could not be raised (${raised.refused})`;
            emit([{ v: 1, seq: seq + 1, at: now.toISOString(), organ: spec.id, gen, type: 'human.refused', node, ask: q.problem, refused: raised.refused,
              say: `The owner's card could not be raised (${raised.refused}) — the package stays undelivered.` }]);
          } else {
            emit([{ v: 1, seq: seq + 1, at: now.toISOString(), organ: spec.id, gen, type: 'human.needed', node, ask: q.problem, decision: raised.id, options: raised.options,
              say: `The captain asks the owner (${raised.id}): ${q.problem}` }]);
            const waitUntil = now.getTime() + (spec.signOff?.waitMin ?? 0) * 60_000;
            let got = deps.human.answer(raised.id);
            while (!got && !halted() && deps.now().getTime() < waitUntil) { await pause(input.tickEveryMs); got = deps.human.answer(raised.id); }
            humanLog.push({ node, decision: raised.id, choice: got?.choice ?? null, by: got?.by ?? null });
            const at2 = deps.now().toISOString();
            undelivered = !got ? `no owner answer on ${raised.id}` : got.choice === 'stop' ? `the owner stopped at ${node}` : null;
            if (!got) emit([{ v: 1, seq: seq + 1, at: at2, organ: spec.id, gen, type: 'human.timeout', node, decision: raised.id, say: `No answer on ${raised.id} within ${spec.signOff?.waitMin ?? 0} min — the package stays undelivered.` }]);
            else {
              emit([{ v: 1, seq: seq + 1, at: at2, organ: spec.id, gen, type: 'human.answered', node, decision: raised.id, choice: got.choice, by: got.by, say: `The owner answered ${got.choice} (${got.by}).` }]);
              emit([{ v: 1, seq: seq + 1, at: at2, organ: spec.id, gen, type: 'signal.sent', kind: 'answer', from: 'person', who: got.by, to: captainId ?? 'organ', decision: raised.id, text: got.choice, say: `The answer «${got.choice}» goes back to the captain.` }]);
              const role = /^rework-(.+)$/u.exec(got.choice)?.[1];
              if (role && roles.includes(role)) {
                packaged = false;
                const fix = rework(role, `owner-${humanRounds}`, `the owner sent this part back at ${node} (${raised.id})`);
                emit([{ v: 1, seq: seq + 1, at: at2, organ: spec.id, gen, type: 'signal.sent', kind: 'send-back', role, unit: fix.id, say: `The ${role} part goes back for rework.` }]);
              }
            }
          }
        } else if (needsOwner) {
          undelivered = `owner judgment needed — ${askText}`;
          emit([{ v: 1, seq: seq + 1, at: now.toISOString(), organ: spec.id, gen, type: 'human.needed', node: spec.package!.package.id, ask: askText }]);
        } else undelivered = null;
      }
    }
    if (halted()) { stopTold = true; if (!running.size) await sayStop(); }
    const pending = units.filter(u => !done.has(u.id)).map(u => ({ id: u.id, since, ...(u.files ? { files: [...u.files] } : {}), ...(u.role ? { role: u.role } : {}) }));
    let res: OrganTickResult;
    try {
      res = await deps.tick({ sourceFormation: input.sourceFormation, pending, members, stages, failureReasons, turnedAway, liveUnits: units, hands: null, ...(halted() ? { stop: STOPPED_BY_CHAT } : {}) }, now, { assign, ownerGeneration, ownerPhase, ...(deps.decide ? { decide: deps.decide } : {}), ...(undelivered ? { undelivered } : {}) });
    } catch (e) {
      if (!(e instanceof OrganGenerationFenced)) throw e;
      emit([{ v: 1, seq: seq + 1, at: now.toISOString(), organ: spec.id, gen, type: 'organ.fenced', say: 'Driver stopped: organ generation changed.' }]);
      break;
    }
    ownerGeneration = res.state.generation;
    ownerPhase = res.state.phase;
    allMoves.push(...res.moves);
    for (const m of res.moves) if (m.kind === 'elect' && m.by) captainId = m.by;
    const g = res.note?.generation ?? res.state.generation;
    if (g !== gen) { gen = g; seq = deps.eventCursor?.(gen) ?? 0; }
    const at = now.toISOString();
    // a reaped slot's lease goes back to the door (the re-split took a new lease)
    for (const m of res.moves) if ((m.kind === 'reap' || m.kind === 'dissolve') && m.slot && !released.includes(m.slot)) { deps.door.release(spec.id, m.slot); released.push(m.slot); }
    // elan facts are written after the moves that caused them (split → started) — the started facts of this tick follow its moves
    const slotRole = (slot: string): string | null => history.find(h => h.lease === slot)?.role ?? res.state.slots.find(s => s.id === slot)?.role ?? null;
    const slotElan = (slot: string): string | null => [...history].reverse().find(h => h.lease === slot)?.elan ?? null;
    // a door/brain refusal answers this tick's split too (ELAN-STAGE-LIVE-RUN 12-06 run 4: the refusal and its member.left came
    // before the member.joined they undo, so the empty slot stayed on the stage)
    const afterMoves = (f: ElanFact): boolean => f.kind === 'started' || f.kind === 'refused';
    const ended = factsQueue.filter(f => !afterMoves(f)); const started = factsQueue.filter(afterMoves);
    factsQueue.length = 0;
    emit(elanEvents(ended, { spec, gen, at, seq0: seq }));
    emit(organEvents(res.moves, { spec, gen, at, seq0: seq, slotRole, slotElan, units }));
    for (const [unit, state] of Object.entries(res.state.units).filter(([, u]) => u.retry?.blocked && !u.retry.notification)) {
      const reason = state.retry!.reason;
      const q: OrganHumanAsk = { organ: spec.id, gen, node: `unit-blocked:${unit}`, round: 1,
        title: `${spec.title} — unit blocked`, situation: `Unit ${unit} cannot continue after repeated failures.`, problem: reason,
        choices: [] };
      let raised: ReturnType<NonNullable<LiveOrganDeps['human']>['ask']> | undefined;
      try { raised = deps.human?.ask(q); } catch (e) { raised = { refused: e instanceof Error ? e.message : String(e) }; }
      if (raised && 'id' in raised) deps.markBlockedNotified?.(gen, unit, raised.id);
      // told to the log only: the unit counts as told, or it would hold the organ open for ever and be told again every tick
      if (raised && 'delegated' in raised) deps.markBlockedNotified?.(gen, unit, raised.delegated);
      if (raised && 'refused' in raised) { // it is tried again at every tick and told once
        if (toldRefused.has(q.node)) continue;
        toldRefused.add(q.node);
      }
      // Told to the one who repairs runs: no question to a person, so no line that asks for one (the Work board makes a card of such a line).
      if (raised && !('id' in raised)) {
        const to = 'delegated' in raised ? raised.delegated : 'nobody';
        emit([{ v: 1, seq: seq + 1, at, organ: spec.id, gen, type: 'signal.sent', from: 'convener', to, kind: 'unit-blocked', unit, text: reason, ...('refused' in raised ? { refused: raised.refused } : {}), say: `${unit} keeps failing — told ${to}: ${reason}` }]);
        continue;
      }
      emit([{ v: 1, seq: seq + 1, at, organ: spec.id, gen, type: 'human.needed', node: q.node, unit, ask: reason,
        ...(raised ? { decision: raised.id } : {}) }]);
    }

    if (!contextRead && projectContext && res.moves.some(m => m.kind === 'convene')) {
      contextRead = true;
      const ctx = projectContext;
      if (ctx.files.length) emit([{ v: 1, seq: seq + 1, at, organ: spec.id, gen, type: 'context.read', project: ctx.projectId, files: [...ctx.files],
        say: `The organ reads the ${ctx.projectName} project's context — ${ctx.evidence.join(' · ')}.` }]);
    }
    emit(elanEvents(started, { spec, gen, at, seq0: seq }));
    flushDesk(at);
    if (res.note) {
      note = res.note;
      for (const [lease] of running) if (!released.includes(lease)) { deps.door.release(spec.id, lease); released.push(lease); }
      emit(elanEvents([{ kind: 'memory', placements, note: res.note, artifacts: Object.values(outputs).reduce((n, a) => n + a.length, 0), humanTouches: desk.touches() + humanLog.filter(h => h.choice).length }], { spec, gen, at, seq0: seq }));
      break;
    }
    if (res.state.phase === 'dormant' && !running.size && !res.moves.length) break;
    // wait one tick unless an Elan just ended: a busy world host with no Elan running waits too (12-04 run6 aws2: every door busy
    // → the captain re-split with no pause and spent the driver's 200 ticks in seconds)
    if (![...running.values()].some(r => r.settled) && (!halted() || stopTold)) await new Promise<void>(resolveWait => { wake = resolveWait; void deps.sleep(input.tickEveryMs).then(resolveWait); });
    wake = null;
  }
  halt?.removeEventListener('abort', onHalt);
  desk.close(); flushDesk(deps.now().toISOString());
  // delivered = the package passed its checks AND (when the owner is asked) the owner's last answer delivers it — a refused card,
  // a timeout or «stop» is never a delivery, even when every unit is done and the organ dissolves
  const lastAgg = aggregates.at(-1);
  const lastAnswer = humanLog.at(-1);
  const delivered = note !== null && !stopTold && (!spec.package || !deps.aggregate
    || (!!lastAgg && (lastAnswer ? ['approve', 'accept-with-note'].includes(lastAnswer.choice ?? '') : (lastAgg.outcome === 'package-ok' && !(deps.human && spec.signOff)))));
  const strictDelivery = !spec.package?.conflict.repairOwner ||
    (lastAgg?.outcome === 'package-ok' && (!spec.signOff || lastAnswer?.choice === 'approve'))
    || (lastAnswer?.choice === 'accept-with-note' && lastAnswer.node === 'ask-owner');
  return { dissolved: note !== null, delivered: delivered && strictDelivery, note, ticks, outputs, elans: history, released, events, moves: allMoves, aggregates, asks: desk.asks(), human: humanLog };
}
