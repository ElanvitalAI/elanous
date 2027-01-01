// One measurement of each goal scene per checkout tree; failures to measure are never green.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveSimKitPackRef } from '../ux-sim/simkit/pack-ref.js';
import { discoverSimWorldIds } from '../ux-sim/sim-world/world-registry.js';
import { contractFromGoal, type GoalContract } from '../kit/goal-contract/index.js';
import { sceneRef } from '../kit/goal-contract/settled.js';
import { DEVICE_SCENE } from '../kit/requirement-judge/sim-evidence.js';
import { RUNS, sceneOf, seedsPassed, testPathIn, testsOf, UNSTEADY } from './already-green.js';
import { capsuleBaseSyncPolicy } from './fleet-child-harness-worktree.js';
import { errorsOf } from './body-wrap.js';
import { onceBeforeBlocked, type AskDoctor } from './ask-doctor.js';
import { liveCheckRun, type CheckRun } from './self-check.js';
import { sceneOnce } from './wrap-author.js';

export interface OpenRow { readonly id: string; readonly words: string; readonly reason: string; readonly unmeasured?: boolean; /** its proof is green; only the body's own words call it unfinished */ readonly said?: boolean }
export interface OpenRowsInput {
  readonly goal: string; readonly checkout: string; readonly reply: string;
  readonly run?: CheckRun; readonly signal: AbortSignal; readonly runMs?: number;
}
/** How the end of a body reads whose rows stayed open. */
export const GAVE_UP = 'gave up with work left';
const measurements = new Map<string, { code: number | null; out: string }>();
const tail = (s: string) => s.trim().split('\n').slice(-5).join(' | ').slice(-1000);
/** Keep the assertion and test name even when later output pushes them out of the summary. */
function bunFailure(out: string): string {
  const lines = out.split(/\r?\n/u);
  const error = lines.findIndex(line => /^\s*(?:error|(?:\w+)?Error):\s*\S/i.test(line));
  const fail = lines.find(line => /^\s*\(fail\)\s+\S/i.test(line));
  if (error < 0 && !fail) return tail(out);
  const block = error < 0 ? [] : lines.slice(error, error + 6);
  const end = block.findIndex(line => /^\s*(?:\(fail\)|at\s)/u.test(line));
  const assertion = (end < 0 ? block : block.slice(0, end)).join(' | ').slice(0, 1200);
  return [fail?.trim().slice(0, 500), assertion, tail(out)].filter(Boolean).join(' | ');
}
const unmeasuredResult = (r: { code: number | null; out: string }) => r.code === null || /no run was measured|setup: simkit:/i.test(r.out);
const skippedBunTest = (r: { code: number | null; out: string }) =>
  r.code === 0 && /^\s*[1-9]\d* skip\s*$/mu.test(r.out) && !/^\s*[1-9]\d* fail\s*$/mu.test(r.out) && !/^\s*\(fail\)\s/mu.test(r.out);
function bunSkipReason(out: string): string {
  const lines = out.split(/\r?\n/u).map(l => l.trim()).filter(Boolean);
  const notes = [...new Set(lines.filter(l => /not measured here\b|^\(skip\)\s+\S/i.test(l)))].slice(0, 5);
  const summary = tail(out);
  const extra = notes.filter(n => !summary.includes(n));
  return [...extra, summary].filter(Boolean).join(' | ').slice(0, 1200);
}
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
/** A synthetic proof may name its command: a scene run is measured as that scene, a test run as itself, and any other command is not run here. */
function measured(proof: Parameters<typeof sceneRef>[0]): { scene: string } | { test: string[] } | null {
  const scene = sceneRef(proof);
  if (scene) return { scene };
  if (/^[\w./-]+$/u.test(proof.ref)) return { scene: proof.ref };
  const argv = proof.ref.trim().split(/\s+/u);
  return argv[0] === 'bun' && argv[1] === 'test' && /^[\w@][\w.@/-]*\/[\w.@/-]+$/u.test(argv[2] ?? '') && argv.every(a => /^[\w.@/-]+$/u.test(a)) ? { test: argv } : null;
}
/** The task's own words, not the standing rule «never delete a test» below it. */
const MAY_DELETE = /^(?:Task|Cell done-when): (?!.*\bnever\b.*\bdelet).*\b(?:delete|remove)\s+(?:the\s+|this\s+|an?\s+)?(?:obsolete\s+|stale\s+|failing\s+|named\s+)?test/imu;
/** Whether main, where this work began, has a file of that name. */
function atBase(checkout: string, name: string): boolean {
  const git = (...args: string[]) => { const r = spawnSync('git', ['-C', checkout, ...args], { encoding: 'utf8', timeout: capsuleBaseSyncPolicy().timeoutMs }); return r.status === 0 ? r.stdout.trim() : ''; };
  return git('ls-files', `--with-tree=${git('merge-base', 'HEAD', 'refs/remotes/origin/main') || 'HEAD'}`, '--', name, ...(name.includes('/') ? [] : [`**/${name}`])) !== '';
}
/** REPAIR-ENDS-ON-ITS-TEST: a goal that repairs one failing test ends when that test passes in the changed folder. The scene the body wrote for it said
 *  «green» for repairs on 12-24 whose own test was still red. A run without a number of passed tests is not a pass. A removed test is no repair, unless
 *  the task itself says to delete it. A file that main never had cannot be measured here, and the result says so. */
async function repairedTest(input: OpenRowsInput, run: CheckRun, named: string, id: string): Promise<OpenRow | null> {
  const scene = sceneOf(named);
  if (scene) {
    let r: { code: number | null; out: string };
    try { r = await run(input.checkout, ['bun', 'bin/elanous.mjs', 'sim', 'run', scene], input.runMs ?? 480_000, input.signal); } catch (e) { r = { code: null, out: String(e) }; }   // not-policy: the same limit as a test file below
    return r.code === 0 && seedsPassed(scene, r.out) ? null : { id, words: `scene ${scene} passes`, reason: `${r.code === null ? 'did not end' : 'red'} ${scene}: ${tail(r.out)}` };
  }
  const file = testPathIn(input.checkout, named);
  if (!file) {
    const words = `${named} passes`;
    if (!atBase(input.checkout, named)) return { id, words, reason: `unmeasured ${named}: main has no such file, or several of that name`, unmeasured: true };
    return MAY_DELETE.test(input.goal) ? null : { id, words, reason: `red ${named}: the test was deleted. Its goal is to repair it: bring it back` };
  }
  for (let n = input.goal.includes(UNSTEADY) ? RUNS : 1; n; n -= 1) {
    let r: { code: number | null; out: string };
    try { r = await run(input.checkout, ['bun', 'test', file], input.runMs ?? 480_000, input.signal); } catch (e) { r = { code: null, out: String(e) }; }
    if (skippedBunTest(r)) return { id, words: `${file} passes`, reason: `unmeasured ${file}: ${bunSkipReason(r.out)}`, unmeasured: true };
    if (r.code !== 0 || !/^\s*[1-9]\d* pass$/mu.test(r.out)) return { id, words: `${file} passes`, reason: `${r.code === null ? 'did not end' : 'red'} ${file}: ${[...new Set(r.out.match(/^\(fail\) .*?(?= \[[\d.]+ms\]|$)/gmu) ?? [])].slice(0, 5).join(' | ')} ${tail(r.out)}` };
  }
  return null;
}
/** Parser-reserved C0 row for device availability (mirrors contract-evidence.ts availableDeviceRow). */
function reservedDeviceRow(c: GoalContract): { row: GoalContract['core'][number]; device: string } | null {
  const row = c.core.find(r => {
    if (r.id !== 'C0' || r.security4 !== 'none' || r.proof.kind !== 'sim') return false;
    const [device, scene, extra] = r.proof.ref.split('/');
    return !!device && scene === DEVICE_SCENE && extra === undefined && r.claim === `build sim device ${device}` && (!c.sim || c.sim.device === device);
  });
  if (!row) return null;
  const [device] = row.proof.ref.split('/');
  return device ? { row, device } : null;
}

/** NAMED-PIECE-ENDS-THE-BODY: the goal asks a body to name what it leaves as `REST: <NAME> — <what must be true>`, and the harvest puts each of them on
 *  the board. 2027-01-01: that same line sent a body on four times after its scene was green, for 90 minutes, until it was cut off and shipped nothing. */
const PIECE = /(?:^|\s)REST: [A-Z][A-Z0-9-]* [—–-]+ \S/u;

/** Rows with absent or red synthetic proof, or an explicit admission of unfinished work. */
export async function openRows(input: OpenRowsInput): Promise<OpenRow[]> {
  const run = input.run ?? liveCheckRun(process.env), named = testsOf(input.goal), first = named[0], tests: OpenRow[] = [];
  for (const [i, t] of named.entries()) { const row = await repairedTest(input, run, t.file, named.length > 1 ? `TEST${i + 1}` : 'TEST'); if (row) tests.push(row); }
  const parsed = contractFromGoal({ goal: input.goal });
  if (!('value' in parsed)) return tests;
  const c = parsed.value;
  const c0 = reservedDeviceRow(c), settledDeviceIds = new Set<string>();
  const rows = [...c.core.map(r => ({ id: r.id, words: r.claim, proof: r.proof })),
    ...c.edges.map(r => ({ id: r.id, words: r.case, proof: r.proof })),
    ...(c.universe ?? []).map(r => ({ id: r.id, words: r.event, proof: r.proof }))]
    // the scene its contract made up from the goal's number: the test itself is the proof
    .filter(r => !first || !r.proof.ref.toUpperCase().endsWith(`/GOAL-${first.goal.toUpperCase()}-PROOF`));
  const mark = tree(input.checkout), seen = new Map<string, { code: number | null; out: string }>();
  const out: OpenRow[] = [...tests];
  for (const row of rows) {
    if (/\b(?:AFTER-INSTALL|real device|installed build)\b/i.test(row.words)) continue;
    if (row.proof.kind === 'sim' || row.proof.kind === 'synthetic') {
      const what = measured(row.proof), ref = what && 'scene' in what ? what.scene : row.proof.ref;
      if (!what) {
        out.push({ id: row.id, words: row.words, reason: `unmeasured ${ref}: a command this check does not run`, unmeasured: true });
        continue;
      }
      if ('test' in what && !existsSync(join(input.checkout, what.test[2]!))) {
        out.push({ id: row.id, words: row.words, reason: `test ${what.test[2]} is missing` });
        continue;
      }
      if ('scene' in what && !existsSync(join(input.checkout, 'src/ux-sim/worlds/packs'))) {
        out.push({ id: row.id, words: row.words, reason: `unmeasured ${ref}: scene registry unavailable in checkout`, unmeasured: true });
        continue;
      }
      if (c0 && row.id === c0.row.id) {
        let registered = false;
        try { registered = discoverSimWorldIds(join(input.checkout, 'src/ux-sim/worlds')).includes(c0.device); }
        catch (error) {
          out.push({ id: row.id, words: row.words, reason: `unmeasured ${ref}: ${String(error)}`, unmeasured: true });
          continue;
        }
        if (registered) { settledDeviceIds.add(row.id); continue; }
      }
      if ('scene' in what) try { resolveSimKitPackRef(ref, { packRoot: join(input.checkout, 'src/ux-sim/worlds') }); }
      catch (error) {
        const why = String(error), missing = /no pack shard or scene named|not a registered sim world|no world, pack shard or scene named/i.test(why);
        out.push({ id: row.id, words: row.words, reason: missing ? `scene ${ref} is missing` : `unmeasured ${ref}: ${why}`, ...(missing ? {} : { unmeasured: true }) });
        continue;
      }
      const key = `${input.checkout}\0${mark}\0${ref}`;
      const argv = 'scene' in what ? sceneOnce(ref) : ['bun', 'test', ...what.test.slice(2)];
      let result = seen.get(ref) ?? (mark ? measurements.get(key) : undefined);
      if (!result) {
        try { result = await run(input.checkout, argv, input.runMs ?? 480_000, input.signal); }
        catch (e) { result = { code: null, out: String(e) }; }
        if (unmeasuredResult(result) && !input.signal.aborted) {
          try { result = await run(input.checkout, argv, input.runMs ?? 480_000, input.signal); }
          catch (e) { result = { code: null, out: String(e) }; }
        }
        // A server that could not measure may be well again at the next ask: only a measurement is kept.
        if (mark && !unmeasuredResult(result)) measurements.set(key, result);
        seen.set(ref, result);
      }
      const unmeasured = unmeasuredResult(result);
      if (unmeasured || result.code !== 0) out.push({ id: row.id, words: row.words, reason: `${unmeasured ? 'unmeasured' : 'red'} ${ref}: ${!unmeasured && 'test' in what ? bunFailure(result.out) : tail(result.out)}`, ...(unmeasured ? { unmeasured: true } : {}) });
    }
  }
  const admissions = input.reply.split('\n').filter(l => !/AFTER-INSTALL:/i.test(l) && /expect=red|\bincomplete\b|\bREST:/i.test(l));
  const proven = rows.length > 0 && !out.length && rows.every(r => settledDeviceIds.has(r.id) || ((r.proof.kind === 'sim' || r.proof.kind === 'synthetic') && !/\b(?:AFTER-INSTALL|real device|installed build)\b/i.test(r.words)));
  for (const line of admissions) {
    const named = rows.filter(r => new RegExp(`\\b${r.id}\\b`, 'u').test(line));
    if (proven && !named.length && PIECE.test(line) && !/expect=red/i.test(line)) continue;
    const actionable = (r: typeof rows[number]) => r.proof.kind !== 'device' && !settledDeviceIds.has(r.id) && !/\b(?:AFTER-INSTALL|real device|installed build)\b/i.test(r.words);
    for (const row of (named.length ? named : rows.filter(actionable).slice(0, 1)).filter(actionable)) if (!out.some(r => r.id === row.id)) out.push({ id: row.id, words: row.words, reason: line.trim(), ...(proven ? { said: true } : {}) });
  }
  return out;
}

/** Count consecutive asks without any row closing or changing its diagnostic errors. */
export function rowsProgress() {
  let previous: Map<string, string> | undefined, idle = 0;
  return (rows: readonly OpenRow[]): number => {
    // new words about a row whose proof stays green are no movement: each answer had others, and the count never rose
    const current = new Map(rows.map(r => [r.id, r.said ? 'said' : JSON.stringify(errorsOf(r.reason))]));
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
