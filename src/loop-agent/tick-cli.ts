// `eln loop agent <id> tick` — the coordinator tick command body (ORGAN-TARGET-FROM-PHASE-LEDGER r1d · review must: «run the CLI tick
// entry on a temp stateRoot with only the outside ports stubbed»). src/loop-agent/cli.ts is a thin wrapper over runCoordinatorTickCli;
// the scene (src/ux-sim/sim-world/supervisors/ORGAN-TARGET-FROM-PHASE-LEDGER.ts) runs this same function with stub ports and reads
// the last-tick.json it leaves. Every live resource the command touches outside its stateRoot is a port with a live default.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { budget, tickTimeoutMs, withTickBudget } from '../kit/tick-clock/index.js';
import type { AgentCard } from './card.js';
import type { LivePorts } from './live.js';
import { agentHome, fileAgentMemory } from './memory.js';
import type { BodyEnv } from './registry.js';
import type { AgentBody, AgentPorts, TickNodeRunner, VoiceMessage } from './runtime.js';
import type { OwnInboxVoice } from './own-inbox.js';
import type { MsgStore } from '../msg/msg-store.js';

type CompiledAgent = NonNullable<ReturnType<typeof import('./v3/agent-yaml.js')['lintAgentDir']>['compiled']>;

/** ELAN-TALK-RESPONSE-RULES: a talk turn answers in words only — the voice's action commands are dropped (an instruction runs
 *  through its declared door as a talk:rx mail, never through a voice action). */
export function talkOnlyPorts<P extends Pick<AgentPorts, 'llm'>>(ports: P, m: VoiceMessage): P {
  const llm = ports.llm;
  const { ELAN_TALK_SURFACE } = require('../policy/rules.js') as typeof import('../policy/rules.js');
  if (!llm || !m.refs?.includes(ELAN_TALK_SURFACE)) return ports;
  const { parseVoice } = require('./runtime.js') as typeof import('./runtime.js');
  return { ...ports, llm: { complete: async (...args: Parameters<typeof llm.complete>) => {
    const result = await llm.complete(...args);
    return { ...result, text: JSON.stringify({ reply: parseVoice(result.text).reply }) };
  } } };
}

/** The listed v3 row of an agent.yaml-only agent (null = a v2 card, no agent.yaml, or a refused one). */
export async function listedOf(id: string, stateRoot: string): Promise<import('./v3/listed.js').ListedAgent | null> {
  const { lintAgentDir } = await import('./v3/agent-yaml.js');
  const { listedRow } = await import('./v3/listed.js');
  const root = (await import('./card.js')).cardsRoot();
  const r = lintAgentDir(join(root, id), { triggersDir: join(root, '..', 'triggers') });
  return r.ok && r.compiled ? listedRow(r.compiled, stateRoot) : null;
}

/** The plan lines a tick printed (LOOP-AGENT-V3-SMART-2): action ← body action · why · cited memory rows. */
export function planLines(p: import('./v3/smart.js').ShellPlan): string[] {
  return [...(p.purpose ? [`  목적: ${p.purpose}`] : []), ...p.lines.map(l => `  plan ${l.refused ? '✗ ' : ''}${l.action} ${l.target}${l.from ? ` ← ${l.from}` : ''} — ${l.why.slice(0, 200)}${l.cites.length ? `\n    근거: ${l.cites.join(' | ')}` : ''}`),
    ...(p.memory.length ? [`  기억(사람): ${p.memory.join(' | ')}`] : [])];
}

/** The v2 supervisor tick report (supervisorTick ⊕ coordinatorTickRecord) — not any record that happens to carry `level`: a listed v3
 *  body may write its own last-tick.json (gate-desk.scale) whose keys runLockedTick merges into the returned record. */
export function isSupervisorTickRecord<T extends object>(tick: T): tick is T & { level: string; acted: string[]; failed: string[]; candidates: string[] } {
  const r = tick as { level?: unknown; acted?: unknown; failed?: unknown; candidates?: unknown };
  return 'level' in r && Array.isArray(r.acted) && Array.isArray(r.failed) && Array.isArray(r.candidates);
}

type InboxPass = typeof import('./own-inbox-pass.js').liveOwnInboxPass;

const TICK_END_MARGIN_SEC = 60; // not-policy: process start ⊕ exit around the tick

/** The outside of the tick command — each port has a live default (liveCoordinatorTickPorts). */
export interface CoordinatorTickPorts {
  readonly stateRoot: string;
  readonly now: Date;
  /** Optional isolated lever devices for simulation; live ticks use the production devices. */
  readonly selfBreachLevers?: typeof import('../kit/elan-organ/self-breach-act.js').liveSelfLevers;
  /** External repair-board device, injectable for isolated simulations. */
  readonly repairGoalDevice?: import('../kit/elan-organ/rx-levers-live.js').RepairGoalDevice;
  /** graphs/loop-agents/<id>/goal.yaml (null = no v2 card) */
  loadCard(id: string): AgentCard | null;
  /** the agent's live ports (mail · bus · incidents · llm · heartbeat …) */
  agentPorts(card: AgentCard, stateRoot: string): Promise<LivePorts>;
  /** the registered body (src/loop-agent/registry.ts) */
  loadBody(id: string, env: BodyEnv): Promise<AgentBody>;
  /** agent.yaml node kinds that reach outside the body (supply · scale-out · risk report) */
  nodeRunners(stateRoot: string): Readonly<Record<string, TickNodeRunner>>;
  /** the replaced seat tab that still reads this address (null = none) */
  replacedTab(id: string): string | null;
  /** the agent's own mail pass (own-inbox-pass) */
  inboxPass: InboxPass;
  /** KPI breach / recovery lines out to loop:<id> ⊕ ws:supervisors before exit */
  flushSpeakers(timeoutMs: number): Promise<void>;
  /** the trigger-registry run timeout of this agent (stale tick-lock holder bound) */
  staleSec(id: string): number | undefined;
  /** Simulation clock and sleep for the pending wake. */
  tickWaitClock?: { now(): Date; sleep(ms: number): Promise<void>; startedMs: number };
  /** one deduped mail (stale holder card) */
  mail(key: string, m: { from: string; to: string; body: string; refs: string[] }): void;
  print(v: unknown, json: boolean | undefined, text: string): void;
  setExitCode(code: number): void;
  /** ELAN-TALK-RESPONSE-RULES: the mail store the talk-first turn reads (null = unavailable → the tick runs as before) */
  talkStore(): MsgStore | null;
  /** ELAN-TALK-RESPONSE-RULES: one talk turn's voice for a listed (agent.yaml-only) agent (null = no voice route) */
  listedVoice(compiled: CompiledAgent): ((m: VoiceMessage) => Promise<OwnInboxVoice>) | null;
  /** ELAN-GAP-JUDGE-BUTLER r3: a listed body's outside — the resident organ pass ports (brain · build · contract) and its incident post, and the walk clock (live: each runner's own) */
  elanDeps?(id: string, stateRoot: string, existence: string, address: string): Promise<import('../kit/elan-resident/index.js').ElanOrganDeps>;
  elanPost?(key: string, m: { from: string; to: string; body: string; refs: string[] }): void;
  listedClock?(): { readonly nowMs?: number; readonly now?: () => Date };
  /** a scene's world overlay on the compiled agent.yaml (live: none) */
  listedCompiled?(c: NonNullable<ReturnType<typeof import('./v3/agent-yaml.js')['lintAgentDir']>['compiled']>): NonNullable<ReturnType<typeof import('./v3/agent-yaml.js')['lintAgentDir']>['compiled']>;
  /** the listed v3 door's node-kind runners (absent = KIND_RUNNERS · scenes stub one kind, the door around it stays real) */
  readonly listedRunners?: Readonly<Record<string, import('./v3/kind-runners.js').KindRunner>>;
}

export function liveCoordinatorTickPorts(): CoordinatorTickPorts {
  const { liveStateRoot } = require('./live.js') as typeof import('./live.js');
  return {
    stateRoot: liveStateRoot(),
    now: new Date(),
    loadCard: (id) => { try { return (require('./card.js') as typeof import('./card.js')).loadCard(id); } catch { return null; } },
    agentPorts: async (card, stateRoot) => (require('./live.js') as typeof import('./live.js')).livePorts(card, { stateRoot, speak: (await import('./speak.js')).channelSpeaker(card.id) }),
    loadBody: async (id, env) => (await import('./registry.js')).loadBody(id, env),
    nodeRunners: (stateRoot) => ({
      'dsp.supply-watermark': async () => {
        try {
          const { liveSupplyWatermark } = await import('../kit/supply-watermark/live.js');
          console.error(await liveSupplyWatermark(stateRoot));
          return 'ok' as const;
        } catch (e) {
          console.error('supply watermark:', e);
          return 'error' as const;
        }
      },
      // DSP-CONDUCTOR-QUEUE-PIN-REFILL: the supply line → pinned goals (kit/supply-refill · fail-open: never blocks the tick)
      'dsp.supply-refill': async () => {
        try {
          const { liveSupplyRefill } = await import('../kit/supply-refill/live.js');
          console.error(await liveSupplyRefill(stateRoot));
          return 'ok' as const;
        } catch (e) {
          console.error('supply refill:', e);
          return 'error' as const;
        }
      },
      // ORPHAN-FAIL-PR-ADOPTION: review-FAILed PRs whose author body ended → their repair cell back into supply (kit/orphan-pr · fail-open)
      'dsp.orphan-adopt': async () => {
        try {
          const { liveOrphanAdopt } = await import('../kit/orphan-pr/live.js');
          console.error(await liveOrphanAdopt(stateRoot));
          return 'ok' as const;
        } catch (e) {
          console.error('orphan adopt:', e);
          return 'error' as const;
        }
      },
      // ELAN-IMPLEMENTS-VIA-BODY: the DSP Elan leases bodies for unpulled repair cells and supervises them (kit/elan-implement · fail-open)
      'dsp.elan-implement': async () => {
        try {
          const { liveElanImplement } = await import('../kit/elan-implement/live.js');
          console.error(await liveElanImplement(stateRoot, 'DSP'));
          return 'ok' as const;
        } catch (e) {
          console.error('elan implement:', e);
          return 'error' as const;
        }
      },
      'loop-scale-out.dispatch': async (agentId: string) => { const { liveScaleDispatch } = await import('./v3/scale-dispatch.js'); await liveScaleDispatch(agentId, stateRoot); return 'ok' as const; },
      // RISK-REPORT-RESPONDERS (0.4.4 P1 · OP #282775): a 10-minute auto-answer to COS's risk-phase report request —
      // fail-open (never blocks the tick) via kit/risk-phase live.ts liveRiskReportRespond.
      'board.read': async (agentId: string) => { try { const { liveBoardRead } = await import('../coordination/board-live.js'); console.error(liveBoardRead(stateRoot, agentId).line); return 'ok' as const; } catch (e) { console.error('board.read:', e); return 'ok' as const; } },
      'risk-report.respond': async (agentId: string) => { const { liveRiskReportRespond } = await import('../kit/risk-phase/live.js'); liveRiskReportRespond(stateRoot, agentId); return 'ok' as const; },
    }),
    replacedTab: (id) => (require('./v3/rights-turn-kind.js') as typeof import('./v3/rights-turn-kind.js')).liveReplacedTab(id),
    inboxPass: async (...a) => (await import('./own-inbox-pass.js')).liveOwnInboxPass(...a),
    flushSpeakers: async (ms) => (await import('./speak.js')).flushSpeakers(ms),
    staleSec: (id) => {
      try {
        const { readFileSync } = require('node:fs') as typeof import('node:fs');
        const { resolve } = require('node:path') as typeof import('node:path');
        const tl = require('../loops/trigger-launch.js') as typeof import('../loops/trigger-launch.js');
        const text = readFileSync(resolve(import.meta.dir, '../..', 'graphs', 'policies', 'trigger-registry.yaml'), 'utf8');
        const p = tl.parseRunTimeoutPolicy(text);
        const { lintAgentDir } = require('./v3/agent-yaml.js') as typeof import('./v3/agent-yaml.js');
        const { cardsRoot } = require('./card.js') as typeof import('./card.js');
        const root = cardsRoot();
        const compiled = lintAgentDir(join(root, id), { triggersDir: join(root, '..', 'triggers') }).compiled;
        const graphId = compiled?.wake?.registeredAs ?? `${id}-agent`;
        const goalDeadlineMin = compiled?.wake?.failure?.goalDeadlineMin ?? undefined;
        return p.perGraph[graphId] ?? p.perGraph[`${id}-agent`] ?? p.perGraph[id] ?? tl.runTimeoutSec(p, graphId, goalDeadlineMin);
      } catch { return undefined; }
    },
    mail: (key, m) => {
      const ms = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
      const { appendOnce } = require('../msg/append-once.js') as typeof import('../msg/append-once.js');
      const store = ms.openMsgStore(ms.defaultMsgStorePath());
      try { appendOnce(store, key, () => ({ ...m, kind: 'request', intent: 'request' })); } finally { store.close(); }
    },
    print: (v, json, text) => console.log(json ? JSON.stringify(v) : text),
    setExitCode: (code) => { process.exitCode = code; },
    talkStore: () => { try { return (require('./live.js') as typeof import('./live.js')).openLiveStore(); } catch { return null; } },
    listedVoice: (compiled) => {
      try {
        const { agentVoiceLlm, loopVoicePolicy } = require('./role-llm.js') as typeof import('./role-llm.js');
        const { parseVoice } = require('./runtime.js') as typeof import('./runtime.js');
        const llm = agentVoiceLlm({ id: compiled.id, voice: { role: compiled.card?.voiceRole ?? 'coordinator', model: compiled.voice.model ?? null } },
          { site: 'loop-agent:talk-first', maxTokens: 900 }, undefined, loopVoicePolicy()).llm;
        if (!llm) return null;
        const system = [compiled.soul.purpose, compiled.soul.voice, compiled.goal ? `목표: ${compiled.goal}` : '',
          '사람의 말에 짧게 답한다 · 실행은 선언된 문으로만 한다 · {"reply": "<답>"} JSON 한 줄'].filter(Boolean).join('\n');
        return async m => ({ reply: parseVoice((await llm.complete(system, m.body)).text).reply, refs: [], folded: false });
      } catch { return null; }
    },
  };
}

const MAIL_PASS_FILE = 'inbox-pass.at';

/** REVIEW-TICK-MAIL-GAP: an automatic mail turn can hold the tick lock for minutes, so an agent may keep `gapMin` between two mail
 *  passes. The mail waits unread and the next pass takes it; a person's talk never waits (talkFirst). True = this tick skips mail. */
function mailRests(home: string, gapMin: number | undefined, now: Date): boolean {
  if (!gapMin) return false;
  const file = join(home, MAIL_PASS_FILE);
  let last = NaN;
  try { last = Date.parse(readFileSync(file, 'utf8')); } catch { /* no pass yet */ }
  const ageMs = now.getTime() - last;
  if (ageMs >= 0 && ageMs < gapMin * 60_000) return true; // a mark from the future never silences the agent
  try { writeFileSync(file, now.toISOString()); } catch { /* without a mark the next tick answers too */ }
  return false;
}

/** `eln loop agent <id> tick` — one locked tick of a loop agent (v2 card ⊕ agent.yaml, or a listed v3 agent) · runLockedTick writes
 *  last-tick.json · returns what it wrote (undefined = skipped busy · a listed agent's summary otherwise). */
export async function runCoordinatorTickCli(args: { readonly id: string; readonly json?: boolean }, ports: Partial<CoordinatorTickPorts> = {}): Promise<unknown> {
  const prevStateDir = process.env.ELANOUS_STATE_DIR;
  if (ports.stateRoot !== undefined) process.env.ELANOUS_STATE_DIR = ports.stateRoot;
  try {
    return await runCoordinatorTickCliInner(args, ports);
  } finally {
    if (ports.stateRoot !== undefined) {
      if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = prevStateDir;
    }
  }
}

async function runCoordinatorTickCliInner(args: { readonly id: string; readonly json?: boolean }, ports: Partial<CoordinatorTickPorts> = {}): Promise<unknown> {
  const p: CoordinatorTickPorts = { ...liveCoordinatorTickPorts(), ...ports };
  const { id } = args; const o = { json: args.json };
  const { stateRoot, now, print } = p;
  const { beginAgentTickResult } = await import('./trigger-tick-receipt.js');
  const finishReceipt = beginAgentTickResult(stateRoot, id);
  const card = p.loadCard(id);
  // RUN-DOCTOR-ACT-ZERO: one tick per agent home, including a v3-only agent. The listed door used to return
  // before the lock, so a second tick ran while the first still held the home (state.json read before write,
  // the same hand lease taken twice). The skip is the same literal the v2 door prints.
  // The lock is taken before the timeout policy walk. Judge wakes may reserve one bounded wait; other agents skip.
  const tickLock = await import('../kit/tick-lock/locked-tick.js');
  const home = agentHome(stateRoot, id);
  mkdirSync(home, { recursive: true }); // the CLI's fileAgentMemory made it before · a fresh stateRoot has none
  // A held lock is decided by runLockedTick, not by a probe that returns first. The probe used to print a plain
  // skip and exit 0 before the stale bound was read, so a holder past its run timeout stayed `ok` and GUARDIAN
  // never got the card (TRAIN-MANAGER-RETRY-WAIT-STALL-1209). The bound is the run_timeout numbers only — not
  // loadRunTimeoutPolicy, whose reserve walk reads every agent dir (RUN-DOCTOR-ACT-ZERO-1). The tick body still
  // runs only after the lock is taken.
  const staleSec = p.staleSec(id);
  // PROMISE-KEPT-JUDGE-TICK-NO-IDLE-GAP: wait up to the run's own stale bound minus margin so a wake during a long tick survives until lock release.
  const waitSec = staleSec && id === 'judge-butler' ? Math.max(0, staleSec - TICK_END_MARGIN_SEC) : 0;
  // TC-RX-SUB-READER: a sub-coordinator governed by rx-levers.yaml reads the TC rows addressed to it and pulls its lever before its
  // own body runs (done → TC sweep verifies · no lever / authority → handed to COS → OP) · fail-open (the tick still runs) · every
  // door (v3 compiled · v3 uncompiled · v2 card) prints the same summary (r1 should-3)
  let rxSummary: ReturnType<typeof import('../kit/elan-organ/rx-levers-live.js').subRxAtDoor> = {};
  let rxLine = '';
  // ELAN-TALK-RESPONSE-RULES: a person's talk mail (surface:els-loop-tab · origin human) waiting at the head of the agent's own inbox
  // takes this tick's slot — one inbox turn answers it and the automatic body is deferred to the next tick. Every door (v3 listed ·
  // v2 card) runs it before its body. Best-effort: a store / voice / inbox failure falls through to the normal tick.
  const talkFirst = async (address: string, answer: () => Promise<number>): Promise<boolean> => {
    if (p.replacedTab(id)) return false; // the replaced seat tab reads this address while it is live
    const store = p.talkStore();
    if (!store) return false;
    try { return await (await import('./own-inbox.js')).runElanTalkFirst(store, address, now, answer); }
    catch { return false; }
    finally { store.close(); }
  };
  const talkServed = () => {
    const r = { at: new Date().toISOString(), talk: 'served' as const, automatic: 'deferred' as const };
    print(r, o.json, `${id} 사람 대화 먼저 응답 · 자동 틱 유예`);
    return r;
  };
  // RUN-DOCTOR-ACT-ZERO (12-09 · «acted-0: 27분 동안 행동 0» while the journal shows acts at 10:11·10:14·10:23Z): the
  // homeostasis inner re-tick (10:26:11.444Z) started a second tick while the 10:23Z tick was still acting — the second read
  // state.json before the first wrote it (self-check saw no act → false acted-0 → brain turn), and both took the same hand
  // leases («HAND-T8 lease is held»). One tick per agent home, for every agent (train-manager's single-flight, generalised):
  // a busy tick is skipped or waits in the judge's single pending slot · runLockedTick writes last-tick.json itself.
  // TRAIN-MANAGER-RETRY-WAIT-STALL-1209 (12-09 22:40 KST · train-manager last-tick 12:59Z): a tick past its run timeout held the
  // lock and every trigger run skipped as `ok` for 40 min. A holder older than this agent's run timeout (trigger-registry
  // run_timeout · per_graph `<id>-agent` else default_sec) is stale: the skip fails the run (the registry's retry ⊕ owner card)
  // and GUARDIAN gets ONE card per stuck holder (pid ⊕ start).
  const tick = await tickLock.runLockedTick(home, async () => {
  try { const rl = await import('../kit/elan-organ/rx-levers-live.js'); rxSummary = rl.subRxAtDoor(stateRoot, id, home, now, undefined, undefined, undefined, p.selfBreachLevers, p.repairGoalDevice); rxLine = rl.rxDoorLine(rxSummary); } catch { /* fail-open */ }
  if (!card) {
    // JUDGE-BUTLER-V3-LISTED: the shared v3 door — agent.yaml body.entry_node kind → its runner (the bespoke door is an alias)
    const v3 = await listedOf(id, stateRoot);
    if (v3) {
      const { KIND_RUNNERS, KIND_DOORS } = await import('./v3/kind-runners.js');
      const runners = p.listedRunners ?? KIND_RUNNERS;
      const run = runners[v3.body];
      if (!run) throw new Error(`${id}: node kind ${v3.body} has no runner on the shared door yet — ${KIND_DOORS[v3.body] ?? 'no door'}`);
      // JUDGE-SCALE-OUT-WIRE (D6): walk the agent.yaml body (entry ⊕ e.g. the scale-out dispatch node behind it, even when the entry fails)
      const { lintAgentDir } = await import('./v3/agent-yaml.js');
      const { cardsRoot } = await import('./card.js');
      const linted = lintAgentDir(join(cardsRoot(), id), { triggersDir: join(cardsRoot(), '..', 'triggers') }).compiled;
      const compiled = linted && p.listedCompiled ? p.listedCompiled(linted) : linted;
      if (!compiled) { const r = await run({ stateRoot, agentId: id }); print(r.summary && typeof r.summary === 'object' ? { ...r.summary as object, ...rxSummary } : r.summary, o.json, [r.text, rxLine].filter(Boolean).join('\n')); return { at: new Date().toISOString() }; }
      const listedL0 = (await import('./v3/agent-yaml.js')).supervisorSeat(compiled.supervisor, 'OP', {}, compiled.address);
      const talkVoice = p.listedVoice(compiled);
      if (talkVoice && await talkFirst(compiled.address, async () => (await p.inboxPass(id, { stateRoot, now, max: 1, answerOnly: true,
        fallback: { address: compiled.address, l0: listedL0 }, l0: listedL0, voice: talkVoice }))?.answered ?? 0)) return talkServed();
      const clock = p.listedClock?.() ?? {};
      const startedMs = clock.nowMs ?? Date.now();
      const listedWall = budget('tick_wall_budget_sec', compiled.policies, { startedMs: tickLock.tickWaitEndedMs() ?? now.getTime(), ...(clock.now ? { clock: () => clock.now!().getTime() } : {}) });
      // ELAN-BRAIN-RESULT-WIRING: one listed tick (lease picks → walk → organ pass → settle) — the scenes run the same function
      const { runListedTick } = await import('./v3/listed-tick.js');
      const { supervisorSeat } = await import('./v3/agent-yaml.js');
      const { walked, elanPass } = await runListedTick({ agentId: id, stateRoot, home: agentHome(stateRoot, id), compiled, level: v3.level,
        wall: listedWall, startedMs, ...(p.listedRunners ? { runners: p.listedRunners } : {}), supervisor: supervisorSeat(compiled.supervisor, 'OP', {}, compiled.address),
        ...(clock.nowMs !== undefined ? { nowMs: clock.nowMs } : {}), ...(clock.now ? { now: clock.now } : {}),
        deps: async () => {
          const existence = [compiled.soul.purpose, ...compiled.soul.serves.map(x => `섬기는 이: ${x}`), `목표: ${compiled.goal}`].filter(Boolean).join('\n');
          if (p.elanDeps) return p.elanDeps(id, stateRoot, existence, compiled.address);
          const { liveElanOrganDeps } = await import('../kit/elan-resident/live.js');
          return liveElanOrganDeps(id, stateRoot, existence, compiled.address);
        },
        post: (key, to, body) => {
          if (p.elanPost) { p.elanPost(key, { from: compiled.address, to, body, refs: [`loop:${id}`, key] }); return; }
          const m = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
          const { appendOnce } = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
          const store = m.openMsgStore(m.defaultMsgStorePath());
          try { appendOnce(store, key, () => ({ from: compiled.address, to, kind: 'request', intent: 'request', refs: [`loop:${id}`, key], body })); } finally { store.close(); }
        } });
      const entry = walked.runs.find(x => x.node === compiled.body.entry);
      const others = walked.runs.filter(x => x !== entry && x.outcome !== 'skip');
      print({ ...(entry?.summary && typeof entry.summary === 'object' ? entry.summary as object : {}), nodes: walked.runs.map(x => ({ node: x.node, kind: x.kind, outcome: x.outcome, ...(x.error ? { error: x.error } : {}) })),
        ...Object.fromEntries(others.map(x => [x.node, x.summary ?? { error: x.error }])), ...(elanPass ? { elanOrgans: elanPass } : {}), ...rxSummary }, o.json,
        [entry?.text ?? (entry?.error ? `${id} ${entry.node} error: ${entry.error}` : ''), ...others.map(x => x.text ?? `${x.node} error: ${x.error}`), rxLine].filter(Boolean).join('\n'));
      if (walked.failed) throw walked.failed;
      return { ...(compiled.policies.tick_wall_budget_sec !== undefined && entry?.summary && typeof entry.summary === 'object' ? entry.summary : {}), at: new Date().toISOString() };
    }
  }
  if (!card) {
    const { BESPOKE_AGENTS } = await import('./registry.js');
    throw new Error(`${id}: no v2 card graphs/loop-agents/${id}/goal.yaml${BESPOKE_AGENTS[id] ? ` — bespoke agent: ${BESPOKE_AGENTS[id]}` : ''}`);
  }
  const c = card;
  const mem = fileAgentMemory(stateRoot, id, c.supervisor);
  const wall = budget('tick_wall_budget_sec', c.policies ?? {}, { startedMs: now.getTime() });
  const finishMs = (c.policies?.tick_finish_reserve_sec ?? 0) * 1000; // not-policy: unit conversion
  const mail = wall.slice(Infinity, finishMs);
  const served = await talkFirst(c.address, async () => {
    const ports = await p.agentPorts(c, stateRoot);
    try {
      const { supervisorDef } = await import('./v3/supervisor.js');
      const { cardsRoot: cr } = await import('./card.js');
      const def = supervisorDef(c, cr());
      if (def.refused) return 0;
      const body = await p.loadBody(id, { stateRoot, card: c });
      const { voiceAgent, levelOf } = await import('./runtime.js');
      return (await p.inboxPass(id, { stateRoot, now, max: 1, fallback: { address: c.address, l0: c.supervisor }, l0: c.supervisor,
        acts: !['off', 'shadow'].includes(levelOf(c, mem).level),
        voice: (m) => voiceAgent({ card: def.card, body, ports: talkOnlyPorts(ports, m), now, ...(def.policies ? { policies: def.policies } : {}), ...(def.soul ? { soul: def.soul } : {}) }, m) }))?.answered ?? 0;
    } finally { ports.close(); }
  });
  if (served) return talkServed();
  const { coordinatorTickRecord } = await import('./v3/tick-kpi.js');
  return await coordinatorTickRecord(id, c.address, stateRoot, now, async (flowKpi) => {
    // ORGAN-TARGET-FROM-PHASE-LEDGER r1e: the flow verdict (target in force) enters the tick's own KPI judgement — supervisorTick's
    // breach ladder reads it before it decides open · ongoing (L0 card) · recovered, so a missed flow KPI is never «recovered».
    const ports = Object.assign(await p.agentPorts(c, stateRoot), { flowKpi });
    try {
      const body = await p.loadBody(id, { stateRoot, card: c });
      // LOOP-AGENT v3: graphs/loop-agents/<id>/agent.yaml (when present and clean) is the definition — policies · step graph · L0 by duty.
      // A refused agent.yaml posts one deduped L0 card. DSP stops before running its body or inbox pass.
      // JUDGE-SCALE-OUT-WIRE (D6): the body's loop-scale-out.dispatch node runs the live dispatcher (after observe ok AND error)
      const nodeRunners = p.nodeRunners(stateRoot);
      const { cardsRoot: cr } = await import('./card.js');
      const { supervisorTick } = await import('./v3/supervisor.js');
      const startedMs = Date.now();
      const { def, report: r } = await withTickBudget(wall, () => supervisorTick(c, body, ports, now, cr(), undefined, nodeRunners));
      const walkedMs = Date.now();
      if (id === 'dsp' && def.refused) return r;
      // its own mail (address · loop:<id>) like a tab (LOOP-TAB-PARITY · own-inbox-pass.ts — the same pass every loop agent runs):
      // bus read (L0 space ⊕ HQ) → delivered → the voice answers ≤ max (12) bundled replies per tick → seen (= ack) → decision / commitment on the
      // L0's bus → each open ✋ to it gets ONE outcome → the backlog past the 6 h window is folded (undo line) → bus cursor ack
      // BRD-LOOP-AGENT: an agent that replaces a seat tab (agent.yaml rights_turn.tab · the same address) leaves the mail to that
      // tab while it is live — one address, one reader; the loop's pass starts when the tab is closed.
      const tabLive = p.replacedTab(id);
      if (tabLive) Object.assign(r, { inbox: { skipped: `tab-live:${tabLive}` } });
      else if (!mail.hasTime()) Object.assign(r, { partial: true, inbox: { skipped: 'no-wall-room' } });
      else if (mailRests(home, c.policies?.tick_inbox_min_gap_min, now)) Object.assign(r, { inbox: { skipped: 'mail-rests' } });
      else try {
        const { voiceAgent, levelOf } = await import('./runtime.js');
        const inbox = await withTickBudget(mail, () => p.inboxPass(id, { stateRoot, now, fallback: { address: c.address, l0: c.supervisor }, l0: c.supervisor, acts: !['off', 'shadow'].includes(levelOf(c, mem).level),
          voice: (m) => voiceAgent({ card: def.card, body, ports: talkOnlyPorts(ports, m), now, ...(def.policies ? { policies: def.policies } : {}), ...(def.soul ? { soul: def.soul } : {}) }, m) }));
        if (inbox && (inbox.read || inbox.hands.open || inbox.fold.scanned || inbox.busRead)) Object.assign(r, { mailed: inbox.answered, inbox });
      } catch { /* mail is best-effort; the tick already counted */ }
      const mailedMs = Date.now();
      if (wall.hasTime()) await withTickBudget(wall, async () => p.flushSpeakers(tickTimeoutMs(5_000))); // KPI breach / recovery lines reach loop:<id> ⊕ ws:supervisors before exit
      // Where the whole tick went: budget.phases names only the steps (12-23: 2 of DSP's 6 minutes had no name).
      const sec = (from: number, to: number) => Math.round((to - from) / 1000);
      return Object.assign(r, { wallSec: { before: sec(now.getTime(), startedMs), steps: sec(startedMs, walkedMs), mail: sec(walkedMs, mailedMs), after: sec(mailedMs, Date.now()) } });
    } finally { ports.close(); }
  });
  }, p.tickWaitClock?.now ?? (() => new Date()), {
    ...(staleSec ? { staleSec } : {}),
    ...(waitSec > 0 ? { wait: {
      deadlineMs: (p.tickWaitClock?.startedMs ?? Date.now() - Math.round(process.uptime() * 1000)) + waitSec * 1000,
      ...(p.tickWaitClock ? { sleep: p.tickWaitClock.sleep } : {}),
    } } : {}),
    onStale: (h) => {
      const key = `tick-stale-holder:${id}:${h.pid}:${h.startedAt}`;
      p.mail(key, { from: card?.address ?? card?.supervisor ?? (id === 'judge-butler' ? 'JUD' : 'OP'), to: 'GUARDIAN', refs: [`loop:${id}`, key],
        body: `[${id}] tick 잠금 주인 pid ${h.pid} 가 ${Math.round(h.ageSec / 60)}분째(실행 한도 ${Math.round((staleSec ?? 0) / 60)}분 초과) 틱을 끝내지 못함 — 그 사이 트리거 실행은 모두 건너뜀. 정확한 pid(시작 ${h.startedAt}) 확인 후 처치` });
    },
  });
  finishReceipt?.('skipped' in tick);
  if ('skipped' in tick) {
    print(tick, o.json, `${id} tick skipped because a tick is already running${tick.holder ? ` (pid ${tick.holder.pid} · ${tick.holder.ageSec}s)` : ''}${tick.stale ? ' — stale holder past its run timeout' : ''}.`);
    if (tick.stale) p.setExitCode(1);
    return undefined;
  }
  // GATE-DESK-TICK-DIES-AFTER-MAILBOX (12-17 20:46 KST~): a listed v3 body that writes its own last-tick.json with `level` (gate-desk.scale
  // since #47196) came back through runLockedTick's merge carrying `level` — the v2 print then read r.acted.length of undefined and
  // every completed gate-desk tick exited 1 (graph run exception · retry-wait on the reserve). A v2 record is the supervisor report.
  if (!('level' in tick) || !isSupervisorTickRecord(tick)) return tick;
  const r = tick;
  print({ ...tick, ...rxSummary }, o.json, [`${id} ${r.level} · ${tick.kpiLine} · 대상 ${r.subjects} · 행동 ${r.acted.length}/${r.planned}${r.acted.length ? ` (${r.acted.join(', ')})` : ''}${r.failed.length ? ` · 실패 ${r.failed.join(',')}` : ''}${r.breach ? ` · breach ${r.breach}` : ''}${r.escalated ? ' · → L0' : ''}${r.candidates.length ? ` · 교훈 후보 ${r.candidates.join(',')}` : ''}${r.error ? ` · error ${r.error}` : ''}`,
      ...(r.plan ? planLines(r.plan) : []), ...(r.learned?.promoted.length ? [`  배움(노하우): ${r.learned.promoted.join(', ')}`] : []), ...(r.retro ? [`  ${r.retro}`] : []), ...(rxLine ? [rxLine] : [])].join('\n'));
  if (r.error) p.setExitCode(1);
  return tick;
}
