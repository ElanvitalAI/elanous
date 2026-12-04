// CHILD-HARNESS-BG-SUBAGENT-WAIT (0.4.5 P0 · fleet 12-04: ~10 capsules ended their turn with background subagents alive —
// «병렬로 진행 중» — and pushed nothing: the `eln agent --json` process exited and its subagents died with it).
//
// S: a capsule child is one non-interactive `eln agent --json` process; its Agent tool may run subagents in the background
//    (src/skills/tools/agent.ts · globalAgentRegistry).
// C: the turn ended while they were still running; the process then exited — their work and results were lost.
// Q: in a non-interactive capsule, how does «turn end» become «work end»?
// A: after the turn, while live background subagents remain, the child WAITS for them (bounded by policy) and runs one more
//    same-session turn that hands it their results — up to `max_rounds`. Only a capsule child does this (its harness policy
//    carries the CHILD_HARNESS_END instruction); an interactive or plain `agent --json` call is unchanged.
//    Numbers: graphs/policies/worker-fleet.yaml drivers.child-harness.background_wait.
// 세 얼굴: 관측 = the follow-up turn's text names each subagent (id · state) ⊕ the timed-out ones · 판단 근거 = the registry's task
//          states ⊕ the policy block · 수복과 인계 = a subagent past the wait is named «still running» in the follow-up turn (the
//          child reports it, never silently dropped).
import { existsSync, readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';

export interface BackgroundTaskView {
  readonly id: string;
  readonly state?: string;
  readonly background?: boolean;
  readonly queued?: boolean;
  readonly result?: string;
  readonly error?: string;
  readonly description?: string;
}

export interface BackgroundWaitPolicy {
  readonly pollMs: number;
  readonly maxWaitMs: number;
  readonly maxRounds: number;
  /** How much of each subagent's result goes into the follow-up turn. */
  readonly resultChars: number;
}

const TERMINAL = new Set(['done', 'error', 'aborted']);

/** Background subagents that are not finished (queued ones will still run — they count). */
export function liveBackgroundTasks(tasks: readonly BackgroundTaskView[]): BackgroundTaskView[] {
  return tasks.filter((t) => t.background === true && !TERMINAL.has(t.state ?? ''));
}

/** A capsule child: its harness policy carries the child-harness end-line instruction (set by the capsule driver). */
export function isCapsuleChild(harnessPolicy: string | undefined): boolean {
  return typeof harnessPolicy === 'string' && harnessPolicy.includes('CHILD_HARNESS_END');
}

export function parseBackgroundWaitPolicy(raw: unknown): { policy: BackgroundWaitPolicy | null; errors: string[] } {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const errors: string[] = [];
  const pos = (k: string): number => {
    const v = b[k];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
    errors.push(`drivers.child-harness.background_wait.${k}: a number > 0 is required`);
    return 0;
  };
  const policy = { pollMs: pos('poll_ms'), maxWaitMs: pos('max_wait_min') * 60_000, maxRounds: Math.floor(pos('max_rounds')), resultChars: Math.floor(pos('result_chars')) };
  return errors.length > 0 ? { policy: null, errors } : { policy, errors };
}

export function loadBackgroundWaitPolicy(path: string): BackgroundWaitPolicy {
  if (!existsSync(path)) throw new Error(`worker-fleet policy missing: ${path}`);
  const doc = parseYaml(readFileSync(path, 'utf8')) as { drivers?: Record<string, { background_wait?: unknown } | undefined> } | null;
  const parsed = parseBackgroundWaitPolicy(doc?.drivers?.['child-harness']?.background_wait);
  if (!parsed.policy) throw new Error(parsed.errors.join('; '));
  return parsed.policy;
}

/** Wait until every task in `ids` is terminal or the wait is spent. Returns the finished and the still-running. */
export async function waitForBackgroundTasks(input: {
  readonly ids: readonly string[];
  readonly get: (id: string) => BackgroundTaskView | undefined;
  readonly policy: BackgroundWaitPolicy;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}): Promise<{ finished: BackgroundTaskView[]; stillRunning: BackgroundTaskView[] }> {
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = input.now ?? Date.now;
  const deadline = now() + input.policy.maxWaitMs;
  const views = (): BackgroundTaskView[] => input.ids.map((id) => input.get(id) ?? { id, state: 'done' });
  for (;;) {
    const v = views();
    const running = v.filter((t) => !TERMINAL.has(t.state ?? ''));
    if (running.length === 0 || now() >= deadline) {
      return { finished: v.filter((t) => TERMINAL.has(t.state ?? '')), stillRunning: running };
    }
    await sleep(input.policy.pollMs);
  }
}

/** The follow-up turn's text: each finished subagent's result (clipped) · each one still running · then «continue». */
export function backgroundResultsTurn(finished: readonly BackgroundTaskView[], stillRunning: readonly BackgroundTaskView[], resultChars: number): string {
  const clip = (s: string): string => (s.length > resultChars ? `${s.slice(0, resultChars)} …[clipped]` : s);
  const lines = ['Your background subagents have reported. Use their results and continue the SAME work until done-when is met.'];
  for (const t of finished) {
    const body = t.state === 'done' ? (t.result ?? '').trim() : (t.error ?? t.state ?? '').trim();
    lines.push(`- subagent ${t.id}${t.description ? ` (${t.description})` : ''} · ${t.state}: ${clip(body) || '(no output)'}`);
  }
  for (const t of stillRunning) lines.push(`- subagent ${t.id}${t.description ? ` (${t.description})` : ''} · still running past the wait — finish without it or report it.`);
  lines.push('Commit and push your work, open the PR, and end with one line: CHILD_HARNESS_END done <PR> — or CHILD_HARNESS_END blocked <reason>.');
  return lines.join('\n');
}
