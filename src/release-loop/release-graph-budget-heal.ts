/** Release stop supervisor: classify captured evidence, bound recovery, and hand off unsafe repairs. */
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { redactSecretText } from '../debug/log.js';
import { ledger, loadRun, readLedger, releaseRunnableSince, resumeFrom, runDir, type ExecDeps, type RunState } from './release-graph-exec.js';
import { filesGrowing, lateStepWords, stepName, stepPace, type PacePolicy } from './release-step-pace.js';

const POLICY_URL = new URL('../../graphs/policies/release-graph-heal.yaml', import.meta.url);
type ParsedHealPolicy = { recipes: Recipe[]; windowMs: number; stallMs: number; actor: string; attempts: number; waitMs: number; tailBytes: number; pace: PacePolicy };
let cachedPolicy: { mtimeMs: number; size: number; value: ParsedHealPolicy } | undefined;

function policy(): ParsedHealPolicy {
  const st = statSync(POLICY_URL);
  if (cachedPolicy && cachedPolicy.mtimeMs === st.mtimeMs && cachedPolicy.size === st.size) return cachedPolicy.value;
  const p = parse(readFileSync(POLICY_URL, 'utf8'));
  const bounded = (v: unknown, min: number, max: number) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('Invalid release heal policy number');
    return Math.max(min, Math.min(max, Math.floor(v)));
  };
  const words = (v: unknown): Record<string, string> => Object.fromEntries(Object.entries(v ?? {}).map(([k, name]) => [k, String(name)]));
  if (typeof p.actor !== 'string' || !/^graph:[a-z-]+$/.test(p.actor)) throw new Error('Invalid release heal policy');
  if (!Array.isArray(p.recipes) || !p.recipes.every((r: Recipe) => typeof r.cause === 'string' &&
      typeof r.recipe === 'string' && ['retry', 'handoff'].includes(r.action) && Array.isArray(r.patterns) &&
      r.patterns.length && r.patterns.every(v => typeof v === 'string' && v.length))) throw new Error('Invalid release recipes');
  const value: ParsedHealPolicy = { recipes: p.recipes as Recipe[], windowMs: bounded(p.release_window_minutes, 1, 120) * 60_000,
    stallMs: bounded(p.stall_minutes, 1, 5) * 60_000, actor: p.actor as string, attempts: bounded(p.max_attempts, 0, 2), waitMs: bounded(p.wait_seconds, 30, 120) * 1000,
    tailBytes: bounded(p.tail_bytes, 256, 16384),
    pace: { releases: bounded(p.usual_time?.releases, 1, 20), least: bounded(p.usual_time?.least, 1, 20), latePercent: bounded(p.usual_time?.late_percent, 100, 300),
      names: words(p.step_names), workDirs: Object.fromEntries(Object.entries(p.work_dirs ?? {}).map(([step, dirs]) => [step, (dirs as unknown[]).map(String)])) } };
  cachedPolicy = { mtimeMs: st.mtimeMs, size: st.size, value };
  return value;
}

export function releaseChildActor(): string { return policy().actor; }

interface Recipe { cause: string; recipe: string; patterns: string[]; action: 'retry' | 'handoff' }

export async function healReleaseBudgetStop(version: string, deps: ExecDeps): Promise<void> {
  const state = loadRun(deps.stateRoot, version);
  if (!state || deps.mode(state.version, state) !== 'live') return;
  const p = policy(), now = deps.now(), nowMs = now.getTime();
  const stop = state.hardStop;
  const running = Object.entries(state.steps).filter(([, s]) => s.status === 'running');
  // Output is progress too: a long build emitting logs must not be labelled stalled.
  const latest = Math.max(Date.parse(state.lastProgressAt), ...running.map(([, s]) => Date.parse(s.lastOutputAt ?? s.startedAt ?? state.lastProgressAt)));
  const growing = running.some(([id, s]) => {
    try { return statSync(join(runDir(deps.stateRoot, version), 'logs', `${id}.log`)).size !== (s.logSize ?? 0); } catch { return false; }
  });
  // The runnable-graph projection rebuilds the release plan and reads live host facts.
  // It is needed only for an unfinished, quiet run inside the incident window;
  // a hard stop uses its own timestamp and must still be classified outside it.
  const inWindow = nowMs >= Date.parse(state.clock.publishAt) - p.windowMs;
  const readySince = !stop && !state.done && !growing && inWindow
    ? (running.length ? latest : releaseRunnableSince(state, nowMs, deps.planOptions)) : null;
  const stalled = !growing && (!state.done || !!stop) && inWindow &&
    (!!stop || readySince !== null) && nowMs - (stop ? Date.parse(stop.at) : Math.max(latest, readySince!)) > p.stallMs;
  const dir = runDir(deps.stateRoot, version);
  // A step with measured times of earlier releases is judged by them, each on its own; silence judges only a step nobody has timed.
  const paced = new Set<string>();
  if (!stop && !state.done && inWindow) for (const [id, s] of running) if (await lateStep(id, s)) paced.add(id);
  const untimed = running.filter(([id]) => !paced.has(id));
  const step = stop?.step ?? untimed[0]?.[0];
  if (!stop && (!stalled || (running.length > 0 && !untimed.length))) return;
  const rows = readLedger(deps.stateRoot, version);
  const tail = step ? logTail(dir, step, p.tailBytes) : '';
  const recipe = p.recipes.find(r => r.patterns.some(pattern => tail.toLowerCase().includes(pattern.toLowerCase())));
  const cause = recipe?.cause ?? 'unknown';
  const record = (row: Record<string, unknown> & { kind: string }) => ledger(deps.stateRoot, version, { step, cause, ...row }, now);
  let deliveredThisTick = false;
  const incident = async (reason: string) => {
    const key = `release-incident:${version}:${state.createdAt}:${step ?? 'graph'}`;
    if (deliveredThisTick || rows.some(r => r.kind === 'supervisor-incident' && r.key === key)) return;
    const body = redactSecretText(`[${version} 발행] ${stepName(step, p.pace.names)}: ${stop ? '실패해서 발행이 멈췄습니다' : '진행이 멈춘 것 같습니다'}. 아래는 담당자용 기록입니다.\n[Release incident · ${version}] ${step ?? 'graph'}: ${reason}. Cause: ${cause}.\n` +
      `Publish due ${state.clock.publishAt}; ETA impact: blocked, recovery time unknown; ${Math.ceil((Date.parse(state.clock.publishAt) - nowMs) / 60_000)} minutes to deadline.\n` +
      `Next: ${recipe?.recipe ?? 'inspect captured evidence'}; release gates remain required.\nLog tail:\n${tail || '(no captured evidence)'}`);
    try {
      const delivered = await deps.incident?.(key, body);
      deliveredThisTick = delivered === true;
      record({ kind: delivered ? 'supervisor-incident' : 'supervisor-incident-failed', key, reason });
    } catch (error) { record({ kind: 'supervisor-incident-failed', key, reason, error: String(error) }); }
  };
  if (stalled) await incident('stopped or stalled beyond release-window limit');
  if (!stop || stop.by !== 'graph' || !step) return;
  if (existsSync(join(dir, 'security4.jsonl')) || existsSync(join(dir, 'logs', `${step}.security4`))) return;
  const attempts = rows.filter(row => row.kind === 'supervisor-heal' && row.step === step).length;
  // Old step-heal retries are part of the same budget, not a fresh allocation after a hard stop.
  const prior = Object.values(state.steps[step]?.healRetries ?? {}).reduce((sum, n) => sum + n, 0);
  if (!recipe || recipe.action === 'handoff' || attempts + prior >= p.attempts) {
    await incident(!recipe ? 'unknown failure' : recipe.action === 'handoff' ? 'repair needs verified context' : 'heal attempts exhausted');
    return;
  }
  // Never duplicate a still-running process or retry an irreversible publish/signing operation.
  if (/publish|sign|notari|^go$/.test(step) || running.some(([, s]) => s.pid && deps.alive(s.pid))) {
    await incident('automatic retry unsafe; operator verification required'); return;
  }
  if (nowMs < Date.parse(stop.at) + p.waitMs * 2 ** attempts) return;
  if (cause === 'network' && deps.networkUp && !deps.networkUp()) return;
  let result = 'resumed';
  try { resumeFrom(deps.stateRoot, version, step, 'release-supervisor', now, deps.planOptions, { alive: deps.alive }); }
  catch (error) { result = `resume-failed: ${String(error)}`; }
  record({ kind: 'supervisor-heal', recipe: recipe.recipe, attempt: attempts + 1, result });
  if (result !== 'resumed' && attempts + prior + 1 >= p.attempts) await incident('heal attempts exhausted');

  /** true = this step lives and has a usual time, so its silence alone says nothing. Speaks once when it is late and once more when it stands still. */
  async function lateStep(id: string, s: RunState['steps'][string]): Promise<boolean> {
    // A process that is gone is the tick's to end or start again; until then the silence rule holds as for a step without times.
    if (!s.pid || !deps.alive(s.pid)) return false;
    const pace = stepPace(state!, id, s.startedAt, nowMs, deps.stateRoot, p.pace, p.stallMs, deps.planOptions);
    if (!pace) return false;
    const quiet = !grew(id, s) && nowMs - Date.parse(s.lastOutputAt ?? s.startedAt ?? '') > p.stallMs;
    if (!quiet || (!pace.over && !pace.endangersPublish)) return true;
    const growing = filesGrowing(state!.prepDir, p.pace.workDirs[id], nowMs - p.stallMs);
    // «Late» does not use up the word for a step that stands still afterwards, nor the one for a real stop.
    const key = `release-incident:${version}:${state!.createdAt}:${id}:${growing === false ? 'still' : 'late'}`;
    const earlier = readLedger(deps.stateRoot, version).filter(r => r.key === key);
    if (earlier.some(r => r.kind === 'supervisor-incident')) return true;
    const reason = `${pace.over ? 'past its usual time' : 'its usual end is after the publication'}${growing === false ? ', no file grows' : ''}`;
    let told = earlier.some(r => r.told === true);
    if (!told) try {
      deps.post('REL', 'wake', redactSecretText(`[release graph LATE · ${version}] ${id}: ${reason} · usual ${Math.round(pace.usualMs / 60_000)} min, running ${Math.round(pace.elapsedMs / 60_000)} min, `
        + `process alive, files ${growing === null ? 'not measured' : growing ? 'growing' : 'not growing'}. Look at it now.\nLog tail:\n${logTail(dir, id, p.tailBytes) || '(no captured evidence)'}`));
      told = true;
    } catch { /* said to the CEO as «not told», and tried again with the message */ }
    const row = { step: id, key, reason, told };
    try {
      const delivered = await deps.incident?.(key, lateStepWords({ version, step: id, names: p.pace.names, publishAt: state!.clock.publishAt, pace, growing, told, nowMs }));
      ledger(deps.stateRoot, version, { kind: delivered ? 'supervisor-incident' : 'supervisor-incident-failed', ...row }, now);
    } catch (error) { ledger(deps.stateRoot, version, { kind: 'supervisor-incident-failed', ...row, error: String(error) }, now); }
    return true;
  }
  function grew(id: string, s: RunState['steps'][string]): boolean {
    try { return statSync(join(dir, 'logs', `${id}.log`)).size !== (s.logSize ?? 0); } catch { return false; }
  }
}

/** The end of a step's log, from its last start on. Missing evidence is an unknown incident, never permission to retry. */
function logTail(dir: string, step: string, bytes: number): string {
  let tail = '';
  try {
    const path = join(dir, 'logs', `${step}.log`), size = statSync(path).size;
    const fd = openSync(path, 'r');
    try { const b = Buffer.alloc(Math.min(size, bytes)); readSync(fd, b, 0, b.length, Math.max(0, size - b.length)); tail = b.toString('utf8'); }
    finally { closeSync(fd); }
  } catch { /* no log */ }
  const marker = `[release-node ${step}] starting`;
  return tail.includes(marker) ? tail.slice(tail.lastIndexOf(marker) + marker.length) : tail;
}
