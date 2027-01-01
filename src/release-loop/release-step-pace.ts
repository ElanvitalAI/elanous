/** RELEASE-LATE-BY-USUAL-TIME: how long a release step usually takes, whether it still makes files, and the plain words for the CEO.
 *  12-30 04:37 the CEO read «desktop-build: stopped or stalled … recovery time unknown» about a Mac build that ended nine minutes later,
 *  after the 23 minutes it always takes. That step writes nothing to its log while it builds, and silence was all that was looked at. */
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { listRuns, loadRun, stepsFor, type PlanOptions, type RunState } from './release-graph-exec.js';

export interface PacePolicy { releases: number; least: number; latePercent: number; names: Record<string, string>; workDirs: Record<string, string[]> }

/** The middle of the step's own times in the newest finished releases before this one, in ms · null = too few to say. */
export function usualStepMs(stateRoot: string, version: string, step: string, policy: Pick<PacePolicy, 'releases' | 'least'>): number | null {
  const times: number[] = [];
  const earlier = listRuns(stateRoot).filter(v => !v.endsWith('-rehearsal') && Bun.semver.order(v, version) < 0).sort((a, b) => Bun.semver.order(b, a));
  for (const v of earlier) {
    if (times.length >= policy.releases) break;
    let st: RunState['steps'][string] | undefined;
    try { st = loadRun(stateRoot, v)?.steps[step]; } catch { continue; } // an unreadable old release says nothing about this one
    const ms = Date.parse(st?.endedAt ?? '') - Date.parse(st?.startedAt ?? '');
    // Only a run of the step by the graph itself is a measured time; a hand-marked one ends when somebody wrote it down.
    if (st?.status === 'done' && st.by === 'graph' && ms > 0) times.push(ms);
  }
  if (times.length < policy.least) return null;
  times.sort((a, b) => a - b);
  const mid = times.length >> 1;
  return times.length % 2 ? times[mid]! : (times[mid - 1]! + times[mid]!) / 2;
}

const SKIP = new Set(['node_modules', '.git']);
const LOOK_AT_MOST = 20_000; // not-policy: files looked at once, when a message is about to go out

/** Did a file under the step's own work folders change at or after `sinceMs`? null = no such folder, or too many files to say no. */
export function filesGrowing(prepDir: string, prefixes: readonly string[] | undefined, sinceMs: number): boolean | null {
  if (!prefixes?.length) return null;
  let open: string[];
  try { open = readdirSync(prepDir).filter(name => prefixes.some(prefix => name.startsWith(prefix))).map(name => join(prepDir, name)); } catch { return null; }
  if (!open.length) return null;
  for (let seen = 0; open.length; seen++) {
    if (seen >= LOOK_AT_MOST) return null;
    const path = open.pop()!;
    try {
      const st = lstatSync(path);
      if (st.isFile() && st.mtimeMs >= sinceMs) return true;
      if (st.isDirectory()) for (const name of readdirSync(path)) if (!SKIP.has(name)) open.push(join(path, name));
    } catch { /* a file the build has just taken away */ }
  }
  return false;
}

/** Minutes of other steps between the end of `step` and the publication · null = the publication does not wait for this step. */
export function minutesToPublishAfter(state: RunState, step: string, opts?: PlanOptions): number | null {
  const steps = new Map(stepsFor(state, opts).map(s => [s.id, s]));
  const longest = (id: string): number | null => {
    if (id === step) return 0;
    const ways = (steps.get(id)?.needs ?? []).map(longest).filter((m): m is number => m !== null);
    if (!ways.length) return null;
    return Math.max(...ways) + (id === 'publish' || state.steps[id]?.status === 'done' ? 0 : steps.get(id)!.expectMin);
  };
  return longest('publish');
}

export interface StepPace {
  usualMs: number; startedMs: number; elapsedMs: number;
  /** Past the usual time by the policy's margin. */
  over: boolean;
  /** Before the publication is due: at the usual speed this step and what stands between them end well after it. */
  endangersPublish: boolean;
  published: boolean;
  /** null = the publication does not wait for this step. */
  afterMin: number | null;
}

/** null = there is no measured usual time: the caller judges by silence as before. */
export function stepPace(state: RunState, step: string, startedAt: string | undefined, nowMs: number, stateRoot: string, policy: PacePolicy, slackMs: number, opts?: PlanOptions): StepPace | null {
  const startedMs = Date.parse(startedAt ?? '');
  const usualMs = Number.isFinite(startedMs) ? usualStepMs(stateRoot, state.version, step, policy) : null;
  if (usualMs === null) return null;
  const afterMin = minutesToPublishAfter(state, step, opts), elapsedMs = nowMs - startedMs, due = Date.parse(state.clock.publishAt);
  return { usualMs, startedMs, elapsedMs, afterMin, over: elapsedMs > usualMs * policy.latePercent / 100, published: state.steps.publish?.status === 'done',
    endangersPublish: afterMin !== null && step !== 'publish' && nowMs < due && Math.max(nowMs, startedMs + usualMs) + afterMin * 60_000 > due + slackMs };
}

const clock = (ms: number): string => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit' }).format(ms);
const minutes = (ms: number): number => Math.max(1, Math.round(ms / 60_000));

/** The name of a step in the words of a person. */
export const stepName = (step: string | undefined, names: Record<string, string>): string => step ? names[step] ?? `«${step}» 단계` : '발행 전체';

/** Whether the publication is in danger, in one sentence. */
function publishLine(publishAt: string, pace: StepPace, nowMs: number): string {
  const due = Date.parse(publishAt), at = clock(due);
  if (pace.published) return `${at} 발행은 이미 나갔습니다.`;
  if (pace.afterMin === null) return `${at} 발행은 이 일을 기다리지 않으므로 위험하지 않습니다. 이 일로 만드는 것만 늦어질 수 있습니다.`;
  if (nowMs >= due) return `${at} 발행이 이미 늦어지고 있습니다.`;
  return pace.endangersPublish ? `${at} 발행이 늦어질 수 있습니다.` : `${at} 발행은 지금으로는 위험하지 않습니다.`;
}

/** What the CEO reads when a step takes longer than it usually does. */
export function lateStepWords(input: { version: string; step: string; names: Record<string, string>; publishAt: string; pace: StepPace; growing: boolean | null; told: boolean; nowMs: number }): string {
  const { pace } = input;
  const head = input.growing === false ? '멈춘 것 같습니다. 새로 만들어지는 파일이 없습니다.'
    : pace.over ? `평소보다 오래 걸리고 있습니다.${input.growing ? ' 일은 계속하고 있습니다.' : ''}` : '늦게 시작해서 발행 시각까지 끝나지 않을 수 있습니다.';
  return [`[${input.version} 발행] ${stepName(input.step, input.names)}: ${head}`,
    `평소 ${minutes(pace.usualMs)}분 걸리는 일입니다. ${clock(pace.startedMs)}에 시작해 ${minutes(pace.elapsedMs)}분째입니다.`,
    input.told ? '발행 담당(REL)에게 알렸고, 담당이 살펴봅니다.' : '발행 담당(REL)에게 알리지 못했습니다. 다시 알려야 합니다.',
    publishLine(input.publishAt, pace, input.nowMs)].join('\n');
}
