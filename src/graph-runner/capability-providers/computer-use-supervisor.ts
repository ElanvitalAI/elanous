// RTCU-ELAN-SUPERVISOR — the supervisor elan attached to every computer-use run (REALTIME-COMPUTER-USE §3b · §8.3 ⑦).
// Observation: frame hashes, command lines, elapsed time and the six clocks of each run.
// Judgment: a repeat loop on one frame, the time limit, an action outside the bound app or an
//   irreversible step without a confirm step → stop ⊕ needs-human card. Thresholds = graphs/policies/computer-use.yaml.
// Recovery and handoff: the stop and its card are ledger rows; the failure pattern becomes an immune
//   memory, so the same pattern is blocked before the next run starts. A supervisor fault fails the run closed.
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { readMemory, recordMemory } from '../../kit/immune/memory-ledger.js';
import { signatureKey, type AntigenSignature } from '../../kit/immune/types.js';

export const COMPUTER_USE_POLICY_FILE = new URL('../../../graphs/policies/computer-use.yaml', import.meta.url);

/** Observation, transport, inference, dispatch, app response and feedback (REALTIME-COMPUTER-USE §1 · six clocks). */
export const SIX_CLOCKS = ['observe', 'transport', 'inference', 'dispatch', 'app', 'feedback'] as const;
export type SupervisorClock = typeof SIX_CLOCKS[number];

export type SupervisorStopKind = 'repeat-frame' | 'time-limit' | 'out-of-target' | 'unconfirmed-irreversible'
  | 'unclassifiable' | 'immune-preblock';

export interface SupervisorPolicy {
  repeat_frame_max: number;
  run_time_max_ms: number;
  scope_verbs: string[];
  confirm_verbs: string[];
  action_verbs: string[];
}

export interface SupervisorVerdict { kind: SupervisorStopKind; reason: string; }

export interface NeedsHumanCard {
  kind: 'needs-human';
  cardId: string;
  title: string;
  reason: string;
  stopKind: SupervisorStopKind;
  targetApp: string;
  runId: string;
  nodeId: string;
  /** Present when the hand repeats on one frame: the same intent may work one layer up (app API · canvas · DOM). */
  suggestion?: 'layer-up';
}

export interface SupervisorDeps {
  /** Instance root for the supervisor ledger and immune memory. Default: the effective instance root. */
  stateRoot?: string;
  now?: () => number;
  policyFile?: string | URL;
  /** The supervisor's own deadline signal for run_time_max_ms. Default: a real timer. */
  deadline?: (ms: number) => AbortSignal;
}

export interface SupervisorRun {
  graphId: string;
  runId: string;
  nodeId: string;
  goal: string;
  targetApp: string;
  irreversible: readonly string[];
}

// Lower-case words with surrounding quotes and punctuation removed: `click "Delete account"` → click · delete · account.
const words = (line: string) => line.trim().split(/\s+/).map(w => w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
  .filter(Boolean);
const contains = (tokens: readonly string[], phrase: readonly string[]) => phrase.length > 0
  && tokens.some((_, i) => phrase.every((word, j) => tokens[i + j] === word));
const positiveInt = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const verbList = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0
  && v.every(item => typeof item === 'string' && /^[a-z][a-z_-]*$/.test(item));

/** Read the supervisor block. An invalid policy throws, and the caller fails the run closed. */
export function loadSupervisorPolicy(file: string | URL = COMPUTER_USE_POLICY_FILE): SupervisorPolicy {
  const block = (parseYaml(readFileSync(file, 'utf8')) as { supervisor?: Partial<SupervisorPolicy> } | null)?.supervisor;
  if (!block || !positiveInt(block.repeat_frame_max) || !positiveInt(block.run_time_max_ms)
    || !verbList(block.scope_verbs) || !verbList(block.confirm_verbs) || !verbList(block.action_verbs))
    throw new Error('invalid computer-use supervisor policy');
  return { repeat_frame_max: block.repeat_frame_max, run_time_max_ms: block.run_time_max_ms,
    scope_verbs: block.scope_verbs, confirm_verbs: block.confirm_verbs, action_verbs: block.action_verbs };
}

export const supervisorLedgerPath = (stateRoot: string) => join(stateRoot, 'computer-use', 'supervisor.jsonl');

export function readSupervisorLedger(stateRoot: string): Record<string, unknown>[] {
  let text = '';
  try { text = readFileSync(supervisorLedgerPath(stateRoot), 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return text.split('\n').filter(line => line.trim()).map(line => JSON.parse(line) as Record<string, unknown>);
}

/** The failure pattern: the stop kind on one goal in one app. The goal is hashed, never stored. */
function signature(run: SupervisorRun, kind: SupervisorStopKind): AntigenSignature {
  const goal = createHash('sha256').update(run.goal.trim()).digest('hex').slice(0, 16);
  return { zone: 'hand', antigen: 'computer-use-stop', cause: `${kind}|${run.targetApp}|${goal}`, target: run.targetApp };
}

const PATTERN_KINDS: readonly SupervisorStopKind[] = ['repeat-frame', 'time-limit', 'out-of-target', 'unconfirmed-irreversible',
  'unclassifiable'];

// Only the supervisor can issue a one-use delivery. Keep the judged snapshot private across async ledger I/O.
type Delivery = { signal: AbortSignal; mode: string };
const admitted = new WeakMap<object, Delivery & { app: string; snapshot: Record<string, unknown>; active: () => boolean }>();
export function consumeDelivery(cmd: object, app: string, mode: string, signal: AbortSignal) {
  const entry = admitted.get(cmd);
  admitted.delete(cmd);
  return entry && entry.app === app && entry.mode === mode && entry.signal === signal && entry.active()
    ? entry.snapshot : undefined;
}

export function attachComputerUseSupervisor(run: SupervisorRun, deps: SupervisorDeps = {}) {
  const policy = loadSupervisorPolicy(deps.policyFile);
  const stateRoot = deps.stateRoot ?? effectiveInstanceRoot();
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const frames = new Map<number, string>();
  const frameEvidence: { seq: number | null; sha256: string }[] = [];
  const steps: { step: number; frameSha256: string | null }[] = [];
  let closed = false;
  let cleared = false;
  let latestFrame = '';
  let previousStep = '';
  let repeats = 0;
  let pendingConfirm = '';
  const clocks: Record<SupervisorClock, number | null> = Object.fromEntries(SIX_CLOCKS.map(c => [c, null])) as never;
  const irreversible = run.irreversible.map(words).filter(phrase => phrase.length > 0);
  const known = new Set([...policy.action_verbs, ...policy.scope_verbs, ...policy.confirm_verbs]);
  const ledger = supervisorLedgerPath(stateRoot);
  // Probe the ledger before the hand starts: a supervisor that cannot record a stop must not let the run begin.
  mkdirSync(dirname(ledger), { recursive: true });
  appendFileSync(ledger, JSON.stringify({ type: 'computer-use.attach', at: new Date(now()).toISOString(),
    runId: run.runId, nodeId: run.nodeId, graphId: run.graphId, targetApp: run.targetApp }) + '\n', { mode: 0o600 });
  /** Aborts when the run outlives run_time_max_ms, even while a hand call is stalled. */
  const deadline = (deps.deadline ?? ((ms: number) => AbortSignal.timeout(ms)))(policy.run_time_max_ms);
  const stop = (kind: SupervisorStopKind, reason: string): SupervisorVerdict => ({ kind, reason });

  return {
    policy,
    deadline,
    /** Immune lookup before the hand starts: a pattern stopped before is blocked now. */
    preflight(): SupervisorVerdict | undefined {
      const keys = new Map(PATTERN_KINDS.map(kind => [signatureKey(signature(run, kind)), kind]));
      const hit = readMemory(stateRoot).find(row => row.kind === 'b-memory' && keys.has(row.key)
        && row.body.status === 'open');
      cleared = !hit;
      return hit ? stop('immune-preblock', `remembered ${keys.get(hit.key)} on this goal and app`) : undefined;
    },
    frame(seq: number | undefined, hash: string) {
      frameEvidence.push({ seq: seq ?? null, sha256: hash });
      latestFrame = hash;
      if (seq !== undefined) frames.set(seq, hash);
    },
    clock(name: SupervisorClock, ms: number) {
      if (Number.isFinite(ms) && ms >= 0) clocks[name] = (clocks[name] ?? 0) + ms;
    },
    tick(): SupervisorVerdict | undefined {
      return deadline.aborted || now() - startedAt > policy.run_time_max_ms ? stop('time-limit', 'run time limit exceeded') : undefined;
    },
    command(cmd: { line: string; frame_seq?: number }, delivery?: Delivery): SupervisorVerdict | undefined {
      admitted.delete(cmd);
      const snapshot = structuredClone(cmd);
      const allow = () => {
        if (delivery && cleared) admitted.set(cmd, { ...delivery, app: run.targetApp, snapshot,
          active: () => !closed && !deadline.aborted });
        return undefined;
      };
      const frame = (snapshot.frame_seq !== undefined ? frames.get(snapshot.frame_seq) : undefined) ?? latestFrame;
      steps.push({ step: steps.length + 1, frameSha256: frame || null });
      const late = this.tick();
      if (late) return late;
      const tokens = words(snapshot.line);
      const verb = tokens[0] ?? '';
      // Only actions on the policy allowlist are classified. Anything else is not judged safe: blocked (fail-closed).
      if (!known.has(verb)) return stop('unclassifiable', 'command action is not on the policy allowlist');
      const step = `${frame}\u0000${tokens.join(' ')}`;
      repeats = step === previousStep ? repeats + 1 : 1;
      previousStep = step;
      if (repeats >= policy.repeat_frame_max) return stop('repeat-frame', 'same action repeated on the same frame');
      if (policy.scope_verbs.includes(verb) && tokens.slice(1).join(' ') !== words(run.targetApp).join(' '))
        return stop('out-of-target', 'action outside the bound target app');
      // A confirm step names the exact action it approves (`confirm click delete account` → `click delete account`)
      // and approves only the very next command. Any other irreversible step stops the run.
      const action = tokens.join(' ');
      const approved = pendingConfirm !== '' && pendingConfirm === action;
      pendingConfirm = '';
      if (policy.confirm_verbs.includes(verb)) {
        pendingConfirm = tokens.slice(1).join(' ');
        return allow();
      }
      if (!approved && irreversible.some(phrase => contains(tokens, phrase)))
        return stop('unconfirmed-irreversible', 'irreversible step without confirmation of that action');
      return allow();
    },
    /** Write the clocks, and for a stop the card and the immune memory. Throws on a ledger fault. */
    close(outcome: string, verdict?: SupervisorVerdict, reported: Partial<Record<SupervisorClock, number>> = {}) {
      closed = true;
      for (const name of SIX_CLOCKS) {
        const ms = reported[name];
        if (clocks[name] === null && typeof ms === 'number') this.clock(name, ms);
      }
      const at = new Date(now()).toISOString();
      const rows: Record<string, unknown>[] = [{ type: 'computer-use.clocks', at, runId: run.runId, nodeId: run.nodeId,
        graphId: run.graphId, targetApp: run.targetApp, outcome, clocks: { ...clocks } }];
      // One run receipt links observed frames to attempted steps without persisting screen bytes or command text.
      rows.push({ type: 'computer-use.receipt', schema: 1, at, runId: run.runId, nodeId: run.nodeId,
        graphId: run.graphId, outcome, startedAt: new Date(startedAt).toISOString(),
        frames: frameEvidence, steps });
      let card: NeedsHumanCard | undefined;
      if (verdict) {
        card = { kind: 'needs-human', cardId: `cu-${run.runId}-${run.nodeId}-${verdict.kind}`,
          title: 'Screen hand stopped by its supervisor', reason: verdict.reason, stopKind: verdict.kind,
          targetApp: run.targetApp, runId: run.runId, nodeId: run.nodeId,
          ...(verdict.kind === 'repeat-frame' && { suggestion: 'layer-up' as const }) };
        rows.push({ type: 'computer-use.stop', at, card });
      }
      appendFileSync(ledger, rows.map(row => JSON.stringify(row) + '\n').join(''), { mode: 0o600 });
      if (verdict && verdict.kind !== 'immune-preblock') {
        const sig = signature(run, verdict.kind);
        recordMemory({ kind: 'b-memory', key: signatureKey(sig), at,
          body: { status: 'open', signature: sig, runId: run.runId, cardId: card!.cardId } }, stateRoot);
      }
      return { clocks: { ...clocks }, card };
    },
  };
}

export type ComputerUseSupervisor = ReturnType<typeof attachComputerUseSupervisor>;
