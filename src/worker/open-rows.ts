// One measurement of each goal scene per checkout tree; failures to measure are never green.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveSimKitPackRef } from '../ux-sim/simkit/pack-ref.js';
import { contractFromGoal } from '../kit/goal-contract/index.js';
import { errorsOf } from './body-wrap.js';
import { onceBeforeBlocked, type AskDoctor } from './ask-doctor.js';
import { liveCheckRun, type CheckRun } from './self-check.js';
import { sceneOnce } from './wrap-author.js';

export interface OpenRow { readonly id: string; readonly words: string; readonly reason: string; readonly unmeasured?: boolean }
export interface OpenRowsInput {
  readonly goal: string; readonly checkout: string; readonly reply: string;
  readonly run?: CheckRun; readonly signal: AbortSignal; readonly runMs?: number;
}
/** How the end of a body reads whose rows stayed open. */
export const GAVE_UP = 'gave up with work left';
const measurements = new Map<string, { code: number | null; out: string }>();
const tail = (s: string) => s.trim().split('\n').slice(-5).join(' | ').slice(-1000);
const unmeasuredResult = (r: { code: number | null; out: string }) => r.code === null || /no run was measured|setup: simkit:/i.test(r.out);
function tree(checkout: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'eln-rows-index-'));
  try {
    const git = (args: string[]) => {
      const r = spawnSync('git', args, { cwd: checkout, encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: join(dir, 'index') } });
      if (r.status !== 0) throw new Error(r.stderr || 'git failed');
      return r.stdout.trim();
    };
    git(['read-tree', 'HEAD']);
    git(['add', '-A']);
    return git(['write-tree']);
  } catch { return ''; } finally { rmSync(dir, { recursive: true, force: true }); }
}
/** Rows with absent or red synthetic proof, or an explicit admission of unfinished work. */
export async function openRows(input: OpenRowsInput): Promise<OpenRow[]> {
  const parsed = contractFromGoal({ goal: input.goal });
  if (!('value' in parsed)) return [];
  const c = parsed.value;
  const rows = [...c.core.map(r => ({ id: r.id, words: r.claim, proof: r.proof })),
    ...c.edges.map(r => ({ id: r.id, words: r.case, proof: r.proof })),
    ...(c.universe ?? []).map(r => ({ id: r.id, words: r.event, proof: r.proof }))];
  const mark = tree(input.checkout), seen = new Map<string, { code: number | null; out: string }>();
  const run = input.run ?? liveCheckRun(process.env);
  const out: OpenRow[] = [];
  for (const row of rows) {
    if (/\b(?:AFTER-INSTALL|real device|installed build)\b/i.test(row.words)) continue;
    const ref = row.proof.ref;
    if (row.proof.kind === 'sim' || row.proof.kind === 'synthetic') {
      if (!existsSync(join(input.checkout, 'src/ux-sim/worlds/packs'))) {
        out.push({ id: row.id, words: row.words, reason: `unmeasured ${ref}: scene registry unavailable in checkout`, unmeasured: true });
        continue;
      }
      try { resolveSimKitPackRef(ref, { packRoot: join(input.checkout, 'src/ux-sim/worlds') }); }
      catch (error) {
        const why = String(error), missing = /no pack shard or scene named|not a registered sim world|no world, pack shard or scene named/i.test(why);
        out.push({ id: row.id, words: row.words, reason: missing ? `scene ${ref} is missing` : `unmeasured ${ref}: ${why}`, ...(missing ? {} : { unmeasured: true }) });
        continue;
      }
      const key = `${input.checkout}\0${mark}\0${ref}`;
      let result = seen.get(ref) ?? (mark ? measurements.get(key) : undefined);
      if (!result) {
        try { result = await run(input.checkout, sceneOnce(ref), input.runMs ?? 480_000, input.signal); }
        catch (e) { result = { code: null, out: String(e) }; }
        if (unmeasuredResult(result) && !input.signal.aborted) {
          try { result = await run(input.checkout, sceneOnce(ref), input.runMs ?? 480_000, input.signal); }
          catch (e) { result = { code: null, out: String(e) }; }
        }
        // A server that could not measure may be well again at the next ask: only a measurement is kept.
        if (mark && !unmeasuredResult(result)) measurements.set(key, result);
        seen.set(ref, result);
      }
      const unmeasured = unmeasuredResult(result);
      if (unmeasured || result.code !== 0) out.push({ id: row.id, words: row.words, reason: `${unmeasured ? 'unmeasured' : 'red'} ${ref}: ${tail(result.out)}`, ...(unmeasured ? { unmeasured: true } : {}) });
    }
  }
  const admissions = input.reply.split('\n').filter(l => !/AFTER-INSTALL:/i.test(l) && /expect=red|\bincomplete\b|\bREST:/i.test(l));
  for (const line of admissions) {
    const named = rows.filter(r => new RegExp(`\\b${r.id}\\b`, 'u').test(line));
    const actionable = (r: typeof rows[number]) => r.proof.kind !== 'device' && !/\b(?:AFTER-INSTALL|real device|installed build)\b/i.test(r.words);
    for (const row of (named.length ? named : rows.filter(actionable).slice(0, 1)).filter(actionable)) if (!out.some(r => r.id === row.id)) out.push({ id: row.id, words: row.words, reason: line.trim() });
  }
  return out;
}

/** Count consecutive asks without any row closing or changing its diagnostic errors. */
export function rowsProgress() {
  let previous: Map<string, string> | undefined, idle = 0;
  return (rows: readonly OpenRow[]): number => {
    const current = new Map(rows.map(r => [r.id, JSON.stringify(errorsOf(r.reason))]));
    const moved = previous && [...previous].some(([id, errors]) => !current.has(id) || current.get(id) !== errors);
    idle = !previous || moved ? 0 : idle + 1;
    previous = current;
    return idle;
  };
}

export type RowsDecision = { kind: 'done'; unmeasured?: string } | { kind: 'continue'; next: string } | { kind: 'stop'; reason: string };
/** One body's row state. A measurement failure is reported, never assigned to the body to repair. */
export function rowContinuation(goal: string, ask: AskDoctor, idleLimit: number) {
  const progress = rowsProgress(), doctor = onceBeforeBlocked(ask, goal);
  let asked = false;
  return async (rows: readonly OpenRow[]): Promise<RowsDecision> => {
    if (!rows.length) return { kind: 'done' };
    const measurable = rows.filter(r => !r.unmeasured);
    const lines = (rs: readonly OpenRow[]) => rs.map(r => `${r.id}: ${r.words} — ${r.reason}`).join('\n');
    if (!measurable.length) return { kind: 'done', unmeasured: `unmeasured: ${lines(rows)}` };
    const idle = progress(measurable), next = `${lines(measurable)}\nDo these lines now. Do not report them.`;
    if (idle < idleLimit) return { kind: 'continue', next };
    if (asked) return { kind: 'stop', reason: `${GAVE_UP}: ${lines(rows)}` };
    asked = true;
    const advice = await doctor(lines(measurable), { accept: true, kind: 'server', evidence: 'rows did not move' });
    return advice.accept ? { kind: 'stop', reason: `${GAVE_UP}: ${lines(rows)}` }
      : { kind: 'continue', next: `${next}\n${advice.next}` };
  };
}
