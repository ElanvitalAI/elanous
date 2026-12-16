// kit/mail-door · loop-body liveness — «is the loop body behind this address ticking?» (TC-ORG-REPARENT · 대표 12-17 «TC 몸 무응답이면
// COS 로 상향 흘림» · 내부 문서 `TC-SUPER-ELAN` §4.9 R1).
//
// S: 12-17 — the TC loop body (tc-super-agent) had not ticked for hours while mail kept arriving at TC; the sub-organs' escalations sat
//    in a box nobody read («TC» 우편 증발 · the same shape as 12-16 «--to OP 오더 증발»).
// C: the reader registry's live probe ({@link liveByWake}) only sees panes / tabs — a loop address resolves to `cron`, never «live».
// A: the store's reader probe = a live pane ⊕ a loop body whose newest tick (state.json lastTickAt · last-tick.json at · its
//    `loop:<id>` beat) is within 2 × the liaison-map sla_min. Only rows marked probe: true consult it (mail-readers.yaml
//    `deputy_when_silent` → liaison-map deputy). No tick at all = silent (the deputy reads it — nothing evaporates).
// 세 얼굴: 관측 = the registry row (source deputy · why) ⊕ debug.log('msg','msg.reader.*') on the store · 판단 근거 = the body's newest
// tick vs 2 × sla_min · 수복과 인계 = a body that ticks again gets its mail directly at the next post.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** graphs/policies/mail-readers.yaml `deputy_liveness` — the values live in the policy, never here (POLICY-CONSTANTS-RATCHET). */
export interface LivenessPolicy { readonly silentAfterSla: number; readonly futureTickToleranceMin: number; readonly defaultSlaMin: number }

/** The policy row, or null when the file / row is unreadable (then nothing reads as live — the deputy gets the mail). */
export function readLivenessPolicy(file?: string): LivenessPolicy | null {
  try {
    const { MAIL_READERS_FILE } = require('./readers.js') as typeof import('./readers.js');
    const { parse } = require('yaml') as typeof import('yaml');
    const raw = (parse(readFileSync(file ?? MAIL_READERS_FILE, 'utf8')) as Record<string, unknown> | null)?.deputy_liveness as Record<string, unknown> | undefined;
    const n = (k: string): number | null => (typeof raw?.[k] === 'number' && (raw[k] as number) > 0 ? raw[k] as number : null);
    const silentAfterSla = n('silent_after_sla'); const futureTickToleranceMin = n('future_tick_tolerance_min'); const defaultSlaMin = n('default_sla_min');
    return silentAfterSla && futureTickToleranceMin && defaultSlaMin ? { silentAfterSla, futureTickToleranceMin, defaultSlaMin } : null;
  } catch { return null; }
}

export interface LoopLivenessDeps {
  readonly stateRoot: string;
  readonly now?: () => Date;
  /** address → the loop agent id that owns it (agent.yaml identity.address) · null = no loop body. */
  readonly loopAgentOf?: (address: string) => string | null;
  /** address → liaison-map sla_min (null = unknown → policy default_sla_min). */
  readonly slaMinOf?: (address: string) => number | null;
  /** Injected in tests · absent = {@link readLivenessPolicy} (unreadable → silent). */
  readonly policy?: LivenessPolicy | null;
}

const readAt = (file: string, key: string): number | null => {
  try {
    if (!existsSync(file)) return null;
    const v = (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>)[key];
    const t = typeof v === 'string' ? Date.parse(v) : NaN;
    return Number.isFinite(t) ? t : null;
  } catch { return null; }
};

/** The newest tick of loop agent `id` under `stateRoot` (ms) · null = it never ticked here, or a tick is stamped more than
 *  `futureToleranceMs` ahead of `nowMs` (unmeasurable = silent · a negative age would keep a silent body «live» forever). */
export function lastLoopTickMs(stateRoot: string, id: string, nowMs: number, futureToleranceMs: number): number | null {
  let home = join(stateRoot, 'loop-agents', id);
  try { home = (require('../../loop-agent/memory.js') as typeof import('../../loop-agent/memory.js')).agentHome(stateRoot, id); } catch { /* the plain home */ }
  const ticks = [readAt(join(home, 'state.json'), 'lastTickAt'), readAt(join(home, 'last-tick.json'), 'at')];
  try {
    const hb = require('../heartbeat/index.js') as typeof import('../heartbeat/index.js');
    const b = hb.lastBeat(`loop:${id}`, { root: stateRoot });
    if (b && !b.err) ticks.push(Date.parse(b.at));
  } catch { /* no beat ledger */ }
  const known = ticks.filter((t): t is number => t !== null && Number.isFinite(t));
  // a tick stamped in the future = the clock cannot be trusted = unmeasurable = silent (the deputy reads the mail · nothing evaporates)
  if (known.some(t => t > nowMs + futureToleranceMs)) return null;
  return known.length ? Math.max(...known) : null;
}

// r1c/r1d should (#47064): no cache — the policy is read at every judgement (a small YAML · only probe rows ask), so a row that
// breaks later is silent at once and a read that failed once recovers at the next judgement (no stale value either way).
function livePolicy(): LivenessPolicy | null { return readLivenessPolicy(); }

/** Pure-ish probe: true when a loop body owns `address` and ticked within `silent_after_sla` × its sla_min. */
export function loopBodyLive(deps: LoopLivenessDeps): (address: string) => boolean {
  return (address: string) => {
    try {
      const id = (deps.loopAgentOf ?? defaultLoopAgentOf)(address);
      if (!id) return false;
      const policy = deps.policy === undefined ? livePolicy() : deps.policy;
      if (!policy) return false;
      const nowMs = (deps.now?.() ?? new Date()).getTime();
      const at = lastLoopTickMs(deps.stateRoot, id, nowMs, policy.futureTickToleranceMin * 60_000);
      if (at === null) return false;
      const sla = (deps.slaMinOf ?? defaultSlaMinOf)(address) ?? policy.defaultSlaMin;
      return nowMs - at <= policy.silentAfterSla * sla * 60_000;
    } catch { return false; }
  };
}

function defaultLoopAgentOf(address: string): string | null {
  return (require('../../loops/msg-wake.js') as typeof import('../../loops/msg-wake.js')).loopAgentIdOf(address);
}
function defaultSlaMinOf(address: string): number | null {
  const a = (require('../liaison/index.js') as typeof import('../liaison/index.js')).loadLiaisonMap()?.actors.get(address.trim().toUpperCase());
  return a && a.slaMin > 0 ? a.slaMin : null;
}

/** The ONE reader probe (store ⊕ fed-analyst): a live pane / tab (the wake resolver) ⊕ a ticking loop body. */
export function readerLiveProbe(stateRoot?: string, opts: { pane?: (address: string) => boolean; now?: () => Date } = {}): (address: string) => boolean {
  const pane = opts.pane ?? (require('../../msg/dormant-reroute.js') as typeof import('../../msg/dormant-reroute.js')).liveByWake();
  let loop: ((address: string) => boolean) | null = null;
  return (address: string) => {
    if (pane(address)) return true;
    try {
      loop ??= loopBodyLive({ stateRoot: stateRoot ?? (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot(), ...(opts.now ? { now: opts.now } : {}) });
      return loop(address);
    } catch { return false; }
  };
}
