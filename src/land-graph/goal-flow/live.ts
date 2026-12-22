// GOAL-TO-MAIN live doors. Each gate asks the door the hand uses: git merge-tree · the gate desk's cheap-check · the remote typecheck ·
// `eln land review-gate`. Nothing here merges. A shadow stops when every gate passed and starts no repair. A run gives the goal and its
// repairs to the fleet conductor's one placement door, which picks host and body, and waits for the landing the train or a person makes.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../graph-runner/runner.js';
import type { GraphRunState } from '../../graph-runner/runner-types.js';
import { liveDeskStore, liveSubmitAsk, loadJobKinds } from '../../kit/gate-desk/live.js';
import { appendJsonl } from '../../kit/homeostasis/ledger.js';
import { spawnElanousBun } from '../../instance/spawn-elanous.js';
import type { Job } from '../../kit/gate-desk/index.js';
import { runtimeRoot } from '../../instance/cli-bin.js';
import { liveRepairConductorFleet } from '../../kit/elan-implement/live.js';
import { readLedger } from '../../kit/fleet-conductor/graph-nodes.js';
import { mainStatus } from '../train/main-status.js';
import { goalFlow, loadFlowPolicy, type FlowAnswer, type FlowPorts, type FlowRow, type FlowWork } from './index.js';

export const goalFlowLedger = (root: string): string => join(root, 'land-graph', 'goal-to-main.jsonl');
const rowsOf = (root: string): FlowRow[] => { const f = goalFlowLedger(root); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as FlowRow) : []; };
export interface GoalFlowAsk {
  readonly pr?: number;
  /** The goal text for the fleet; its first line names the cell. */
  readonly goal?: string;
  /** Wait for the landing and for main, instead of stopping when every gate passed. */
  readonly wait?: boolean;
  /** Replay a past judgment: this head against this main. The desk and the review door serve only an open PR, so a replay takes the
   *  cheap-check's printed row from outside (`checks`) and does not judge review. */
  readonly replay?: { readonly head: string; readonly main: string; readonly checks: CheapRow };
}
export interface CheapRow { readonly head: string; readonly main: string; readonly failures: readonly string[] }
const red = (code: string, why: string): FlowAnswer => ({ ok: false, code, why });

/** The code of a red cheap-check, from the names it printed. */
export function checkCode(failures: readonly string[]): string {
  if (failures.includes('merge conflict')) return 'conflict';
  return failures.length && failures.every(f => /ratchet|isolation/i.test(f)) ? 'ratchet' : 'new-failure';
}

const checksAnswer = (failures: readonly string[], from: string): FlowAnswer => failures.length ? red(checkCode(failures), failures.join(' · ').slice(0, 600)) : { ok: true, evidence: from };
/** The desk's answer for one job. A job the desk ended without a measurement is not asked again in silence: the reason comes out. */
export function deskAnswer(job: Pick<Job, 'key' | 'status' | 'host' | 'result' | 'cancellation'>): FlowAnswer {
  if (job.status === 'queued' || job.status === 'running') return red('pending', `${job.key} ${job.status}`);
  if (job.cancellation?.why?.startsWith('pr-closed')) return red('pr-closed', job.cancellation.why);
  if (job.status !== 'done') return red('no-host', `${job.key} ${job.status}: ${job.cancellation?.why ?? job.result?.outTail?.slice(-200) ?? ''}`);
  if (job.result?.rc === 0) return checksAnswer([], `${job.key} on ${job.host}`);
  const failures = (job.result?.outTail ?? '').split('\n').filter(Boolean);
  return failures.length ? checksAnswer(failures, '') : red('new-failure', `${job.key} is red without a name`);
}

export function liveFlowPorts(root: string, repo: string, ask: GoalFlowAsk, run: string): FlowPorts {
  const read = async (p: { stdout: ReadableStream<Uint8Array>; stderr: ReadableStream<Uint8Array>; exited: Promise<number> }) => {
    const [out, err, rc] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { rc, out: out.trim(), err: err.trim() };
  };
  const exec = async (argv: string[]): Promise<{ rc: number; out: string; err: string }> => {
    return read(Bun.spawn(argv, { cwd: repo, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' }));
  };
  const must = async (argv: string[]) => { const r = await exec(argv); if (r.rc) throw new Error(`${argv.slice(0, 3).join(' ')}: ${(r.err || r.out).slice(-300)}`); return r.out; };
  const ref = `refs/elanous/goal-flow/${run}`, fleet = liveRepairConductorFleet(root);
  let worker: string | undefined;
  const mainNow = async () => { if (ask.replay) return ask.replay.main; await must(['git', 'fetch', '-q', '--refmap=', 'origin', `+refs/heads/main:${ref}/main`]); return must(['git', 'rev-parse', `${ref}/main`]); };
  /** The squash commit of this PR on main. */
  const landing = async (pr: number) => (await must(['git', 'log', '--first-parent', '-n', '400', '--format=%H %s', await mainNow()])).split('\n').find(l => l.endsWith(`(#${pr})`))?.slice(0, 40);
  let desk: string | undefined;   // the job this walk waits for
  const gates: Record<string, (w: FlowWork) => Promise<FlowAnswer>> = {
    'merge-state': async ({ pr, head }) => {
      const main = await mainNow();
      await must(['git', 'fetch', '-q', '--refmap=', 'origin', `+${ask.replay ? head : `refs/pull/${pr}/head`}:${ref}/head`]);
      if (!ask.replay && mainStatus(root, new Date(), main).status === 'red') return red('main-red', `main ${main.slice(0, 12)} is red`);
      const merged = await exec(['git', 'merge-tree', '--write-tree', '--name-only', main, head]);
      if (merged.rc > 1) throw new Error(merged.err.slice(-300));
      return merged.rc ? red('conflict', merged.out.split('\n\n')[0]!.split('\n').slice(1).join(', ')) : { ok: true, evidence: `merges with ${main.slice(0, 12)}` };
    },
    // One job per head and main: the train asking later gets the same receipt.
    checks: async ({ pr, head }) => {
      if (ask.replay) return checksAnswer(ask.replay.checks.failures, 'the given cheap-check row');
      const store = liveDeskStore(root), asked = desk && store.read(desk);
      if (asked && asked.params.head === head) {
        const a = deskAnswer(asked);
        if (a.ok || a.code !== 'pending') desk = undefined;   // a job that ended unmeasured is asked again on the next read
        return a;
      }
      const params = { pr: String(pr), head, main: await mainNow(), protocol: 'preland-importers-v1' };
      const { answered, submitted } = liveSubmitAsk(store, loadJobKinds(), root, { kind: 'cheap-check', by: 'goal-to-main', params }, Date.now());
      const job = answered?.job ?? submitted!.job;
      desk = job.key;
      return deskAnswer(job);
    },
    types: async ({ pr, head }) => {
      const main = await mainNow(), r = await exec(['bun', join(runtimeRoot(), 'src/land-graph/land-checks-remote.ts'), 'tsc', String(pr), head, main, '--repo', repo, '--json']);
      if (/^TSC_PREFLIGHT result=passed/m.test(r.out)) return { ok: true, evidence: r.out.split('\n').at(-1)! };
      const row = JSON.parse(r.out.split('\n').at(-1) || 'null') as { status: string; host: string; errors: string[]; tried: { host: string; why?: string }[] } | null;
      if (row?.status === 'passed') return { ok: true, evidence: `types pass on ${row.host}` };
      if (row?.status === 'failed' || row?.status === 'conflict') return red(row.status === 'failed' ? 'type-error' : 'conflict', row.errors.slice(0, 5).join(' · '));
      return red('no-host', row?.tried.map(t => `${t.host}: ${t.why ?? ''}`).join(' · ') || r.err.slice(-300));
    },
    review: async ({ pr, head }) => {
      if (ask.replay) return { ok: true, evidence: 'not judged in a replay' };
      const r = await read(spawnElanousBun(['land', 'review-gate', String(pr), '--json'], { cwd: repo, stdin: 'ignore' } as never));
      const row = JSON.parse(r.out.split('\n').at(-1) || 'null') as { head: string; admit: boolean; cls?: string; via?: string; why: string } | null;
      if (!row || row.head !== head) return red('pending', row ? 'the review door reads another head' : r.err.slice(-300));
      return row.admit ? { ok: true, evidence: `${row.via}: ${row.why}` } : red(row.cls === 'held' ? 'paused' : row.cls === 'review-required' ? 'pending' : 'review-fail', row.why);
    },
  };
  return {
    implemented: async () => {
      if (ask.pr) return ask.pr;
      if (!worker) {
        const r = await fleet.spawn({ target: 'child-harness', owner: 'goal-to-main', goal: ask.goal!, params: { elan: 'goal-to-main' } });
        if (!r.ok) { if (r.refused.startsWith('busy')) return undefined; return { code: 'no-host', why: r.refused }; }
        worker = r.workerId;
      }
      const c = await fleet.collect(worker);
      if ('refused' in c || !c.final) return undefined;
      return implementOutcome(c.result!, goalClass(root, worker));
    },
    headOf: async pr => ask.replay?.head ?? (await must(['git', 'ls-remote', 'origin', `refs/pull/${pr}/head`])).split('\t')[0]!,
    gate: (name, work) => gates[name]!(work),
    // The conductor owns one repair per PR and head; `busy` = another repair still holds this PR.
    repair: async ({ pr, head }, r) => {
      const { landRepairUnitGoal } = await import('../../kit/elan-organ/form-source.js');
      const s = await fleet.spawn({ target: 'child-harness', owner: 'goal-to-main', goal: landRepairUnitGoal(pr, head, r.code, r.why), params: { elan: 'goal-to-main' } });
      return s.ok ? null : s.refused;
    },
    seats: async () => { /* the limit is in the ledger row: the guardian reads demand from the desk's own queue */ },
    landed: async ({ pr }) => {
      if (!ask.wait) return { ok: true, landed: false, evidence: 'every gate passed; nothing was merged' };
      const at = await landing(pr);
      return at ? { ok: true, landed: true, evidence: at } : red('pending', 'every gate passed; waiting for the landing');
    },
    // Green counts only when main was measured at this landing or after it.
    confirm: async ({ pr }) => {
      const at = await landing(pr), { row, status } = mainStatus(root, new Date(), await mainNow());
      if (!at || !row?.head) return red('pending', 'main is not measured yet');
      const covers = (await exec(['git', 'merge-base', '--is-ancestor', at, row.head])).rc === 0;
      if (covers && status === 'red') return red('main-red', `main is red at ${row.head.slice(0, 12)}: ${(row.failingChecks ?? []).join(', ')}`);
      return covers && row.status === 'green' ? { ok: true, evidence: `${at.slice(0, 12)} is in main, green at ${row.head.slice(0, 12)}` } : red('pending', `main measured at ${row.head.slice(0, 12)}, not yet past ${at.slice(0, 12)}`);
    },
    rows: () => rowsOf(root),
    record: row => appendJsonl(goalFlowLedger(root), { run, mode: ask.replay ? 'replay' : ask.wait ? 'run' : 'shadow', ...row }),
    now: Date.now, sleep: ms => Bun.sleep(ms),
  };
}

/** The conductor's class for a goal without a PR (execution-yield.ts GoalOutcome), newest first. */
function goalClass(root: string, worker: string): { class: string; reason: string } | undefined {
  const goal = /^conductor:([^@#]+)/.exec(worker)?.[1];
  return Object.values(readLedger({ dir: join(root, 'loop-agents', 'fleet-conductor') }).batches).sort((a, b) => b.at.localeCompare(a.at)).flatMap(b => b.outcomes ?? []).find(o => o.goal === goal);
}
export function implementOutcome(result: { ok: boolean; summary: string; outputPr?: string }, outcome?: { class: string; reason: string }): Exclude<Awaited<ReturnType<FlowPorts['implemented']>>, undefined> {
  if (result.outputPr) return Number(result.outputPr);
  const why = outcome?.reason || result.summary;
  return outcome?.class === 'verified-elsewhere' ? { code: 'already-done', why, already: true } : { code: outcome?.class ?? 'unknown', why };
}

/** Walk one PR through every gate. `green` = the graph would land this head; otherwise the last refusal says why not. */
export async function runGoalFlow(ports: FlowPorts, repairs = false, signal?: AbortSignal): Promise<{ green: boolean; run: GraphRunState; refusal?: { code: string; why: string } }> {
  const flow = goalFlow(ports, loadFlowPolicy(), repairs);
  const run = await runGraph(join(runtimeRoot(), 'graphs/goal-flow/goal-to-main.yaml'), { input: {}, quiet: true, deps: { inProcessHandlers: flow.handlers, dispatchGraphSubscription: flow.subscribe }, ...(signal ? { signal } : {}) });
  const { refusal } = flow.last();
  return { green: run.path.at(-1) === 'shadow' || run.path.at(-1) === 'done', run, ...(refusal ? { refusal } : {}) };
}

export interface ShadowResult { pr: number; head: string; green: boolean; code: string; why: string; run: string; steps: FlowRow[] }
/** One goal (or one PR) to main. The landing itself is not made here. */
export async function runGoal(root: string, repo: string, ask: { goal?: string; pr?: number }, repairs: boolean): Promise<ShadowResult> {
  if (!!ask.goal?.trim() === !!ask.pr) throw new Error('Give one of --goal and --pr');
  return walkOnce(root, repo, { ...ask, wait: true }, repairs);
}
export async function shadowGoal(root: string, repo: string, pr: number, checks?: CheapRow): Promise<ShadowResult> {
  if (!(pr > 0) || (checks && (![checks.head, checks.main].every(s => /^[a-f0-9]{40}$/.test(s)) || !Array.isArray(checks.failures)))) throw new Error('A replay needs one cheap-check row: {head, main, failures}');
  return walkOnce(root, repo, { pr, ...(checks ? { replay: { head: checks.head, main: checks.main, checks } } : {}) }, false);
}
async function walkOnce(root: string, repo: string, ask: GoalFlowAsk, repairs: boolean): Promise<ShadowResult> {
  const id = crypto.randomUUID(), steps: FlowRow[] = [], ports = liveFlowPorts(root, repo, ask, id);
  const r = await runGoalFlow({ ...ports, record: row => { steps.push(row); ports.record(row); } }, repairs);
  return { pr: [...steps].reverse().find(s => s.pr)?.pr ?? ask.pr ?? 0, head: [...steps].reverse().find(s => s.head)?.head ?? '', green: r.green, code: r.green ? '' : r.refusal?.code ?? 'error', why: r.green ? steps.at(-1)?.why ?? '' : r.refusal?.why ?? r.run.reason ?? '', run: r.run.runId, steps };
}
