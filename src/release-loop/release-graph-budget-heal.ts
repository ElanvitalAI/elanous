/** Release stop supervisor: classify captured evidence, bound recovery, and hand off unsafe repairs. */
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { redactSecretText } from '../debug/log.js';
import { ledger, loadRun, readLedger, releaseRunnableSince, resumeFrom, runDir, type ExecDeps } from './release-graph-exec.js';

function policy() {
  const p = parse(readFileSync(new URL('../../graphs/policies/release-graph-heal.yaml', import.meta.url), 'utf8'));
  const bounded = (v: unknown, min: number, max: number) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('Invalid release heal policy number');
    return Math.max(min, Math.min(max, Math.floor(v)));
  };
  if (typeof p.actor !== 'string' || !/^graph:[a-z-]+$/.test(p.actor)) throw new Error('Invalid release heal policy');
  if (!Array.isArray(p.recipes) || !p.recipes.every((r: Recipe) => typeof r.cause === 'string' &&
      typeof r.recipe === 'string' && ['retry', 'handoff'].includes(r.action) && Array.isArray(r.patterns) &&
      r.patterns.length && r.patterns.every(v => typeof v === 'string' && v.length))) throw new Error('Invalid release recipes');
  return { recipes: p.recipes as Recipe[], windowMs: bounded(p.release_window_minutes, 1, 120) * 60_000,
    stallMs: bounded(p.stall_minutes, 1, 5) * 60_000, actor: p.actor as string, attempts: bounded(p.max_attempts, 0, 2), waitMs: bounded(p.wait_seconds, 30, 120) * 1000,
    tailBytes: bounded(p.tail_bytes, 256, 16384) };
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
  const readySince = running.length ? latest : releaseRunnableSince(state, nowMs, deps.planOptions);
  const stalled = !growing && (!state.done || !!stop) && nowMs >= Date.parse(state.clock.publishAt) - p.windowMs &&
    (!!stop || readySince !== null) && nowMs - (stop ? Date.parse(stop.at) : Math.max(latest, readySince!)) > p.stallMs;
  const step = stop?.step ?? running[0]?.[0];
  if (!stop && !stalled) return;
  const dir = runDir(deps.stateRoot, version);
  const rows = readLedger(deps.stateRoot, version);
  const path = join(dir, 'logs', `${step}.log`);
  let tail = '';
  try {
    const size = statSync(path).size;
    const fd = openSync(path, 'r');
    try { const b = Buffer.alloc(Math.min(size, p.tailBytes)); readSync(fd, b, 0, b.length, Math.max(0, size - b.length)); tail = b.toString('utf8'); }
    finally { closeSync(fd); }
  } catch { /* Missing evidence is an unknown incident, never permission to retry. */ }
  const marker = `[release-node ${step}] starting`;
  if (tail.includes(marker)) tail = tail.slice(tail.lastIndexOf(marker) + marker.length);
  const recipe = p.recipes.find(r => r.patterns.some(pattern => tail.toLowerCase().includes(pattern.toLowerCase())));
  const cause = recipe?.cause ?? 'unknown';
  const record = (row: Record<string, unknown> & { kind: string }) => ledger(deps.stateRoot, version, { step, cause, ...row }, now);
  let deliveredThisTick = false;
  const incident = async (reason: string) => {
    const key = `release-incident:${version}:${state.createdAt}:${step ?? 'graph'}`;
    if (deliveredThisTick || rows.some(r => r.kind === 'supervisor-incident' && r.key === key)) return;
    const body = redactSecretText(`[Release incident · ${version}] ${step ?? 'graph'}: ${reason}. Cause: ${cause}.\n` +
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
}
