// kit/homeostasis/inner — the inner layer: one self-homeostasis watchdog per loop-agent runtime (대표 08:31 «쓰레드 하나를 자기 항상성
// 와치독 용도로»). It runs as a SIDECAR PROCESS (`eln loop homeostasis inner <id>`), not a Bun Worker: a Worker lives inside the
// runtime it watches, so an OOM kill, a native hang or process.exit takes the watchdog down with it, and it cannot signal the turn
// it shares a process with. A sidecar keeps sampling while the main event loop is blocked and cancels the stuck turn by exact PID.
//
// One sample: duties (facts → lag) ⊕ vitals (tick lag · inbox depth/age · duty lag · last action · turn running · rss/cpu) against
// adaptive bands → at most ONE ordered self-heal action (cancel-turn · fold-backlog · re-tick · request-restart) → the homeostasis
// heartbeat (duty status, not «alive») ⊕ duty facts on transition ⊕ one case row and one lesson per action.
//
// 세 얼굴: 관측 = <state>/homeostasis/heartbeats/<id>.json ⊕ facts.jsonl ⊕ the agent's cases.jsonl (kind homeostasis) /
//          판단 근거 = judge.ts pickHeal over the spec bands / 수복과 인계 = the action's line in the heartbeat; what self-heal cannot fix
//          the outer ladder (outer.ts) takes to the deputy and a person.
import type { HealAction, HomeostasisSpec, Observe } from './spec.js';
import { dutyLagRatio, emptyHealState, judgeDuty, judgeVitals, nextHealState, nextHistory, pickHeal, type DutyRow, type FactRead, type HealState } from './judge.js';
import { statusOf, type Heartbeat } from './ledger.js';
import { TEST_USER_HOME_PID_ENV } from '../../instance/resolve.js';

export interface InnerState { readonly seq: number; readonly startedAt: string; readonly heal: HealState; readonly history: Readonly<Record<string, readonly number[]>>; readonly duties: ReadonlyArray<Pick<DutyRow, 'id' | 'state'>> }
export interface InnerPorts {
  now(): Date;
  readonly pid: number;
  /** Install identity running in this sidecar process (undefined/null when not from a versioned install). */
  readonly build?: string | null;
  /** Optional upgrade check; when non-null after a completed sample, runInner drains and exits cleanly. */
  upgradePending?(): { readonly from: string; readonly to: string } | null;
  fact(o: Observe): FactRead;
  inbox(): { depth: number | null; oldestMin: number | null };
  /** The turn that holds the tick lock now (null = no turn running). */
  turn(): { pid: number; ageMin: number } | null;
  proc(pid: number): { rssMb: number | null; cpuPct: number | null } | null;
  cancelTurn(pid: number): { ok: boolean; line: string };
  fold(): { ok: boolean; line: string };
  door(argv: readonly string[]): { ok: boolean; line: string };
  readState(): InnerState | null;
  writeState(s: InnerState): void;
  heartbeat(hb: Heartbeat): void;
  facts(prev: InnerState['duties'], rows: readonly DutyRow[], at: string): void;
  /** One case row ⊕ one lesson for an action that fired (the learn loop counts them). */
  record(action: HealAction, why: string, line: string, at: string): void;
}

const fill = (argv: readonly string[], id: string): string[] => argv.map(a => a.replaceAll('{id}', id));

/** One inner sample. Returns the heartbeat it published. Never throws (a port failure becomes the action's line). */
export function innerSample(spec: HomeostasisSpec, p: InnerPorts): Heartbeat {
  const now = p.now(); const nowMs = now.getTime(); const at = now.toISOString();
  const st: InnerState = p.readState() ?? { seq: 0, startedAt: at, heal: emptyHealState(), history: {}, duties: [] };
  const duties = spec.duties.map(d => judgeDuty(d, p.fact(d.observe), d.progress ? p.fact(d.progress) : null, nowMs));
  const lagOf = (o: Observe): number | null => { const f = p.fact(o); return f.atMs === null ? null : Math.max(0, (nowMs - f.atMs) / 60_000); };
  let inbox: { depth: number | null; oldestMin: number | null } = { depth: null, oldestMin: null };
  try { inbox = p.inbox(); } catch { /* unmeasured */ }
  let turn: { pid: number; ageMin: number } | null = null;
  try { turn = p.turn(); } catch { /* unmeasured */ }
  const proc = turn ? p.proc(turn.pid) : null;
  const vitals = judgeVitals({
    tick_lag_min: lagOf(spec.tick), inbox_depth: inbox.depth, inbox_oldest_min: inbox.oldestMin, duty_lag_ratio: dutyLagRatio(duties),
    last_action_min: lagOf(spec.actions), turn_running_min: turn ? turn.ageMin : 0, rss_mb: proc?.rssMb ?? null, cpu_pct: proc?.cpuPct ?? null,
  }, spec.vitals, st.history);
  const action = pickHeal(spec, vitals, st.heal, nowMs);
  let line: string | null = null;
  if (action) {
    const r = action === 'cancel-turn' ? (turn ? p.cancelTurn(turn.pid) : { ok: false, line: 'no turn' })
      : action === 'fold-backlog' ? p.fold()
      // HOMEOSTASIS-RETICK-SINGLE-FLIGHT (OP 12-09 20:2x KST): the registry ticked inside the tick band → a second tick from here
      // only races it for the tick lock (12-09: duty lag held by a 7.8-day unacked mail re-ticked train-manager every 10 min)
      : action === 're-tick' ? (vitals.find(v => v.id === 'tick_lag_min')?.state === 'ok'
        ? { ok: true, line: `skip — last tick ${vitals.find(v => v.id === 'tick_lag_min')!.value} min ago (within band) · the registry owns the tick` }
        : p.door(fill(spec.doors.tick, spec.agent)))
      : p.door(fill(spec.doors.restart, spec.agent));
    line = `${r.ok ? 'ok' : 'fail'} · ${r.line}`.slice(0, 300);
    const why = vitals.filter(v => v.state === 'high').map(v => `${v.id} ${v.value}>${v.high}`).join(' · ');
    try { p.record(action, why, line, at); } catch { /* the heartbeat still carries it */ }
  }
  const heal = nextHealState(st.heal, action, vitals, nowMs);
  const restartsExhausted = heal.restarts >= spec.maxRestarts;
  const hb: Heartbeat = {
    schema: 'homeostasis.heartbeat/1', agent: spec.agent, at, pid: p.pid, seq: st.seq + 1, startedAt: st.startedAt,
    ...(p.build ? { build: p.build } : {}),
    status: statusOf(duties, vitals, !!action), duties, vitals,
    healed: action ? { action, line, at } : { action: null, line: null, at: null }, restarts: heal.restarts, restartsExhausted,
  };
  try { p.facts(st.duties, duties, at); } catch { /* best effort */ }
  p.writeState({ seq: hb.seq, startedAt: st.startedAt, heal, history: nextHistory(st.history, vitals, spec.inner.history), duties: duties.map(d => ({ id: d.id, state: d.state })) });
  p.heartbeat(hb);
  return hb;
}

const abortableSleep = (ms: number, signal?: AbortSignal): Promise<void> => {
  if (signal?.aborted) return Promise.resolve();
  return new Promise<void>(resolve => {
    const onAbort = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
};

/** TEST-SIDECARS-END-WITH-THEIR-TEST: a sidecar outlives whoever started it on purpose, so one started inside a test run stayed for hours after it
 *  (12-27: up to 311 on one server, 200 MB each, and the checks of landings ran out of memory). A test run names its own process
 *  (TEST_USER_HOME_PID_ENV), a scene its launcher (SCENE_LAUNCHER_PID_ENV, often without NODE_ENV=test: 12-29, 1,300 left on twelve servers);
 *  once that process is gone there is nothing to watch. Outside tests and scenes this is always false. */
export const SCENE_LAUNCHER_PID_ENV = 'ELANOUS_SIM_WORLD_PARENT_PID';
export function testRunOver(env: Readonly<Record<string, string | undefined>>, alive: (pid: number) => boolean): boolean {
  const gone = (value: string | undefined): boolean => { const pid = Number(value); return Number.isSafeInteger(pid) && pid > 1 && !alive(pid); };
  return gone(env[SCENE_LAUNCHER_PID_ENV]) || (env.NODE_ENV === 'test' && gone(env[TEST_USER_HOME_PID_ENV]));
}

/** The sidecar loop: sample every sample_sec until max_runtime_h (the outer pass respawns it), `stop()`, or a pending upgrade drain.
 *  A stop/drain request observed mid-sample never cuts the in-flight sample short: it completes state + heartbeat first, then exits. */
export async function runInner(
  spec: HomeostasisSpec,
  p: InnerPorts,
  o: {
    sleep?: (ms: number) => Promise<void>;
    stop?: () => boolean;
    signal?: AbortSignal;
    maxSamples?: number;
    entryExists?: () => boolean;
    onMissingEntry?: (consecutiveRounds: number) => void;
  } = {},
): Promise<number> {
  const sleep = o.sleep ?? (ms => abortableSleep(ms, o.signal));
  const end = p.now().getTime() + spec.inner.maxRuntimeH * 3_600_000;
  let n = 0;
  let missingEntry = 0;
  const missingLimit = spec.inner.missingEntryRounds;
  while (p.now().getTime() < end && !(o.stop?.()) && !o.signal?.aborted && !p.upgradePending?.() && (o.maxSamples === undefined || n < o.maxSamples)) {
    if (o.entryExists && !o.entryExists()) {
      missingEntry++;
      if (missingEntry >= missingLimit) {
        o.onMissingEntry?.(missingEntry);
        break;
      }
    } else {
      missingEntry = 0;
      try { innerSample(spec, p); } catch { /* a sample never kills the watchdog */ }
      n++;
    }
    if (o.maxSamples !== undefined && n >= o.maxSamples) break;
    if (o.stop?.() || o.signal?.aborted || p.upgradePending?.()) break;
    await sleep(spec.inner.sampleSec * 1000);
  }
  return n;
}
