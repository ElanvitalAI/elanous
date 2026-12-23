// GOAL-TO-MAIN live doors. Each gate asks the door the hand uses: git merge-tree · the gate desk's cheap-check · the remote typecheck ·
// `eln land review-gate`. Nothing here merges. A shadow stops when every gate passed and starts no repair. A run gives the goal and its
// repairs to the fleet conductor's one placement door, which picks host and body, and waits for the landing the train or a person makes.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { continueRefusal } from '../../agent-mission/mission-continue.js';
import { createMissionOutStore } from '../../agent-mission/mission-out.js';
import { hasGoalEvidence, type WrapPorts } from '../../worker/body-wrap.js';
import { runGraph } from '../../graph-runner/runner.js';
import type { GraphRunState } from '../../graph-runner/runner-types.js';
import { liveDeskStore, liveSubmitAsk, loadJobKinds } from '../../kit/gate-desk/live.js';
import { appendJsonl } from '../../kit/homeostasis/ledger.js';
import { spawnElanousBun } from '../../instance/spawn-elanous.js';
import type { Job } from '../../kit/gate-desk/index.js';
import { runtimeRoot } from '../../instance/cli-bin.js';
import { liveRepairConductorFleet } from '../../kit/elan-implement/live.js';
import { readLedger, type GoalStatus, type BatchState } from '../../kit/fleet-conductor/graph-nodes.js';
import type { FleetCollect } from '../../worker/fleet.js';
import { mainStatus } from '../train/main-status.js';
import { policiesDir, withOpsValues } from '../../kit/ops-values/reader.js';
import { readOpenPrSnapshotFile, type SnapshotTarget } from '../../kit/gh-governor/open-pr-snapshot.js';
import { processBorn } from '../../kit/gate-desk/runner.js';
import { startWalks, takeRun, type StarterPorts } from './starter.js';
import { goalFlow, loadFlowPolicy, type CleanupReceipt, type CleanupResource, type FlowAnswer, type FlowPorts, type FlowRow, type FlowWork } from './index.js';

export const goalFlowLedger = (root: string): string => join(root, 'land-graph', 'goal-to-main.jsonl');
const rowsOf = (root: string): FlowRow[] => { const f = goalFlowLedger(root); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as FlowRow) : []; };
export interface GoalFlowAsk {
  readonly pr?: number;
  /** The goal text for the fleet; its first line names the cell. */
  readonly goal?: string;
  /** Optional mission id of the body that implemented this PR, for same-session repair (#50473). */
  readonly missionId?: string;
  /** The part of the system that starts this walk; a typed command names nobody and is a person. */
  readonly startedBy?: string;
  /** Wait for the landing and for main, instead of stopping when every gate passed. */
  readonly wait?: boolean;
  /** Replay a past judgment: this head against this main. The desk and the review door serve only an open PR, so a replay takes the
   *  cheap-check's printed row from outside (`checks`) and does not judge review. */
  readonly replay?: { readonly head: string; readonly main: string; readonly checks: CheapRow };
}
export interface CheapRow { readonly head: string; readonly main: string; readonly failures: readonly string[] }
/** Did the system merge this PR? Its landings are counted under the merge lock (system-landings.json); every other landing is a hand's. */
function systemLanded(root: string, pr: number): boolean {
  try { return (JSON.parse(readFileSync(join(root, 'land-graph', 'system-landings.json'), 'utf8')) as { prs?: unknown[] }).prs?.includes(pr) === true; } catch { return false; }
}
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

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const keepReceipt = (code: string, why: string): { code: string; why: string } =>
  ({ code, why: `Not removed: ${why}; recheck the conductor and resource ownership before cleanup.` });

type GoalCleanupContext =
  | { readonly ok: false; readonly cause: { readonly code: string; readonly why: string } }
  | { readonly ok: true; readonly goalId: string; readonly goal: Record<string, unknown> };

function readGoalCleanupContext(root: string, work: FlowWork): GoalCleanupContext {
  let data: unknown;
  try { data = JSON.parse(readFileSync(join(root, 'loop-agents', 'fleet-conductor', 'ledger.json'), 'utf8')) as unknown; }
  catch (error) {
    return { ok: false, cause: (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? keepReceipt('ownership-unavailable', 'the conductor ledger is absent')
      : keepReceipt('ledger-unavailable', 'the conductor ledger could not be read or parsed') };
  }
  if (!isRecord(data) || !isRecord(data.goals) || !isRecord(data.batches))
    return { ok: false, cause: keepReceipt('ledger-unavailable', 'the conductor ledger has an invalid shape') };
  const matches = Object.entries(data.goals).filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]) && entry[1].pr === work.pr);
  if (matches.length > 1) return { ok: false, cause: keepReceipt('ownership-ambiguous', 'multiple conductor goals name this PR') };
  const match = matches[0];
  if (!match) return { ok: false, cause: keepReceipt('ownership-unavailable', 'no conductor goal names this PR') };
  const [entryId, goal] = match;
  const goalId = typeof goal.id === 'string' && goal.id.trim() ? goal.id.trim() : entryId;
  const goalStatuses: readonly GoalStatus[] = ['routed', 'written', 'verified', 'placed', 'autopsy', 'ship', 'card', 'carded', 'done', 'failed'];
  const batchStates: readonly BatchState[] = ['placed', 'refused', 'harvested', 'unreadable', 'lost'];
  if (typeof goal.status !== 'string' || !goalStatuses.includes(goal.status as GoalStatus))
    return { ok: false, cause: keepReceipt('ledger-unavailable', 'the goal status is missing or invalid') };
  if (typeof goal.batch !== 'string' || !goal.batch.trim())
    return { ok: false, cause: keepReceipt('ledger-unavailable', 'the goal batch reference is missing or invalid') };
  const batch = data.batches[goal.batch];
  if (!isRecord(batch)) return { ok: false, cause: keepReceipt('ledger-unavailable', 'the referenced batch is missing or invalid') };
  if (typeof batch.state !== 'string' || !batchStates.includes(batch.state as BatchState))
    return { ok: false, cause: keepReceipt('ledger-unavailable', 'the batch state is missing or invalid') };
  const batchState = batch.state === 'lost' || batch.state === 'unreadable' ? batch.state : undefined;
  if (goal.status === 'placed' && batchState)
    return { ok: false, cause: keepReceipt('body-active+host-unavailable', `the conductor still reports a placed body and last marked the batch ${batchState}`) };
  if (goal.status === 'placed') return { ok: false, cause: keepReceipt('body-active', 'the conductor still reports a placed body') };
  if (batchState) return { ok: false, cause: keepReceipt('host-unavailable', `the conductor last marked the batch ${batchState}`) };
  return { ok: true, goalId, goal };
}

/** A conservative read of the conductor snapshot; it never grants authority to delete. */
export function cleanupCause(root: string, work: FlowWork): { code: string; why: string } {
  const ctx = readGoalCleanupContext(root, work);
  return ctx.ok ? keepReceipt('ownership-unavailable', 'the conductor does not provide verified ownership and safe cleanup evidence for each resource') : ctx.cause;
}

/** This graph observes only: a ledger reference never authorizes deletion or release. */
export function cleanupResource(root: string, _repo: string, work: FlowWork, _resource: CleanupResource, _now = Date.now): CleanupReceipt {
  return { outcome: 'retained', ...cleanupCause(root, work) };
}

export interface LiveFlowDeps {
  readonly spawnElanous?: typeof spawnElanousBun;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export function liveFlowPorts(root: string, repo: string, ask: GoalFlowAsk, run: string, deps: LiveFlowDeps = {}): FlowPorts {
  const runElanous = deps.spawnElanous ?? spawnElanousBun;
  const now = deps.now ?? Date.now, sleep = deps.sleep ?? Bun.sleep;
  const read = async (p: { stdout: ReadableStream<Uint8Array>; stderr: ReadableStream<Uint8Array>; exited: Promise<number> }) => {
    const [out, err, rc] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { rc, out: out.trim(), err: err.trim() };
  };
  const exec = async (argv: string[]): Promise<{ rc: number; out: string; err: string }> => {
    return read(Bun.spawn(argv, { cwd: repo, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' }));
  };
  const must = async (argv: string[]) => { const r = await exec(argv); if (r.rc) throw new Error(`${argv.slice(0, 3).join(' ')}: ${(r.err || r.out).slice(-300)}`); return r.out; };
  const ref = `refs/elanous/goal-flow/${run}`, fleet = liveRepairConductorFleet(root);
  let worker: string | undefined, currentMissionId = ask.missionId, wrappedPr: number | undefined, wrappedAlready: { readonly code: string; readonly why: string; readonly already: true } | undefined, lastWorkResult: FleetCollect['result'] = null;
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
      const r = await read(runElanous(['land', 'review-gate', String(pr), '--json'], { cwd: repo, stateDir: root, stdin: 'ignore' } as never));
      const row = JSON.parse(r.out.split('\n').at(-1) || 'null') as { head: string; admit: boolean; cls?: string; via?: string; why: string } | null;
      if (!row || row.head !== head) return red('pending', row ? 'the review door reads another head' : r.err.slice(-300));
      return row.admit ? { ok: true, evidence: `${row.via}: ${row.why}` } : red(row.cls === 'held' ? 'paused' : row.cls === 'review-required' ? 'pending' : 'review-fail', row.why);
    },
  };
  return {
    ...(!ask.pr && ask.goal ? {
      wrap: {
        acts: ['retry'],
        now: Date.now,
        record: () => {},
        repair: async () => null,
        step: async name => {
          if (name === 'pick') return hasGoalEvidence({ id: 'goal', goal: ask.goal! }) ? null : 'evidence missing for goal';
          if (name === 'place') {
            if (worker) return null;
            const r = await fleet.spawn({ target: 'child-harness', owner: 'goal-to-main', goal: ask.goal!, params: { elan: 'goal-to-main' } });
            if (!r.ok) return r.refused;
            worker = r.workerId;
            return null;
          }
          if (name === 'prepare') {
            if (!worker) return 'prepare: no worker placed';
            const g = goalRow(root, worker);
            if (g?.status === 'failed') return g.why || 'prepare: goal failed';
            const wt = await exec(['git', 'rev-parse', '--is-inside-work-tree']);
            return wt.rc === 0 && wt.out === 'true' ? null : `must be run in a work tree: ${wt.err || wt.out}`;
          }
          if (name === 'author') return null;
          if (name === 'start') {
            if (!worker) return 'start: no worker placed';
            const c = await fleet.collect(worker);
            if ('refused' in c) return c.refused;
            if (c.final && !c.result?.ok) return c.result?.summary || 'start: worker failed';
            return null;
          }
          if (name === 'work') {
            if (wrappedPr || wrappedAlready) return null;
            const started = now(), wallMs = loadFlowPolicy().wallMs.implement;
            while (true) {
              const c = await fleet.collect(worker!);
              if ('refused' in c) return c.refused;
              if (c.final) {
                lastWorkResult = c.result;
                currentMissionId ??= goalMissionId(root, worker!);
                const out = implementOutcome(c.result!, goalClass(root, worker!));
                if (typeof out === 'number') { wrappedPr = out; return null; }
                if (out.already) { wrappedAlready = { ...out, already: true }; return null; }
                return `${out.code}: ${out.why}`;
              }
              if (now() - started + 30_000 > wallMs) return 'turn timeout: the goal has no PR yet';
              // Poll fleet.collect on the 30s cadence until the worker finishes implementing or wallMs expires.
              await sleep(30_000);
            }
          }
          if (wrappedAlready) return null;
          if (name === 'check') {
            if (!wrappedPr || !(wrappedPr > 0)) return 'check: no PR produced by work';
            return lastWorkResult && !lastWorkResult.ok ? lastWorkResult.summary || 'check: work result was not ok' : null;
          }
          if (name === 'commit') {
            if (!wrappedPr || !(wrappedPr > 0)) return 'no new commit: no PR produced';
            const ls = await exec(['git', 'ls-remote', 'origin', `refs/pull/${wrappedPr}/head`]);
            const head = ls.rc === 0 ? ls.out.split('\t')[0]?.trim() ?? '' : '';
            if (!/^[a-f0-9]{40}$/i.test(head)) return `no new commit: PR #${wrappedPr} head missing on origin`;
            const main = await mainNow().catch(() => '');
            return main && head === main ? `no new commit: PR #${wrappedPr} head matches main` : null;
          }
          if (name === 'push') {
            if (!wrappedPr || !(wrappedPr > 0)) return 'push failed: no PR produced';
            const fetched = await exec(['git', 'fetch', '-q', '--refmap=', 'origin', `+refs/pull/${wrappedPr}/head:${ref}/wrap-head`]);
            if (fetched.rc !== 0) return `push failed: ${(fetched.err || fetched.out || 'could not fetch PR head').slice(-200)}`;
            const main = await mainNow().catch(() => '');
            if (main) {
              const ahead = await exec(['git', 'rev-list', '--count', `${ref}/main..${ref}/wrap-head`]);
              if (ahead.rc !== 0 || Number(ahead.out) < 1) return 'no new commit: PR branch has 0 commits ahead of main';
            }
            return null;
          }
          if (name === 'pr') {
            if (!wrappedPr || !(wrappedPr > 0)) return 'pr-missing: no PR produced';
            const ls = await exec(['git', 'ls-remote', 'origin', `refs/pull/${wrappedPr}/head`]);
            const head = ls.rc === 0 ? ls.out.split('\t')[0]?.trim() ?? '' : '';
            return /^[a-f0-9]{40}$/i.test(head) ? null : `pr-missing: PR #${wrappedPr} not found on origin`;
          }
          return `unknown wrap step: ${name}`;
        },
      } satisfies WrapPorts,
    } : {}),
    implemented: async () => {
      if (ask.pr) return ask.pr;
      if (wrappedAlready) return wrappedAlready;
      if (wrappedPr) return wrappedPr;
      if (!worker) {
        const r = await fleet.spawn({ target: 'child-harness', owner: 'goal-to-main', goal: ask.goal!, params: { elan: 'goal-to-main' } });
        if (!r.ok) { if (r.refused.startsWith('busy')) return undefined; return { code: 'no-host', why: r.refused }; }
        worker = r.workerId;
      }
      const ans = implementedAnswer(root, worker, await fleet.collect(worker));
      if (typeof ans === 'number') currentMissionId ??= goalMissionId(root, worker);
      return ans;
    },
    headOf: async pr => ask.replay?.head ?? (await must(['git', 'ls-remote', 'origin', `refs/pull/${pr}/head`])).split('\t')[0]!,
    gate: (name, work) => gates[name]!(work),
    repairSameSession: async ({ pr, head }, r) => {
      if (!currentMissionId && worker) currentMissionId = goalMissionId(root, worker);
      if (!currentMissionId) return { ok: false, refused: 'continue-not-found: no missionId for this goal' };
      const store = createMissionOutStore(root), refused = continueRefusal(id => store.read(id), currentMissionId);
      if (refused) return { ok: false, refused };
      const { landRepairUnitGoal } = await import('../../kit/elan-organ/form-source.js');
      const promptFile = join(root, 'land-graph', `repair-${pr}-${Date.now()}.md`);
      mkdirSync(dirname(promptFile), { recursive: true });
      writeFileSync(promptFile, landRepairUnitGoal(pr, head, r.code, r.why));
      const res = await read(runElanous(['mission', 'continue', currentMissionId, '--prompt-file', promptFile, '--output-format', 'json'], { cwd: repo, stateDir: root, stdin: 'ignore' } as never));
      try {
        const parsed = JSON.parse(res.out.split('\n').at(-1) || '{}') as { missionId?: string; reason?: string };
        if (res.rc === 0 && parsed.missionId) { currentMissionId = parsed.missionId; return { ok: true, via: 'same-session', id: parsed.missionId }; }
        return { ok: false, refused: parsed.reason ?? (res.err || res.out || 'continue-refused') };
      } catch { return { ok: false, refused: res.err || res.out || 'continue-refused' }; }
    },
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
      return at ? { ok: true, landed: true, evidence: at, ...(systemLanded(root, pr) ? {} : { hand: 'landed by the hand line' }) } : red('pending', 'every gate passed; waiting for the landing');
    },
    // Green counts only when main was measured at this landing or after it.
    confirm: async ({ pr }) => {
      const at = await landing(pr), { row, status } = mainStatus(root, new Date(), await mainNow());
      if (!at || !row?.head) return red('pending', 'main is not measured yet');
      const covers = (await exec(['git', 'merge-base', '--is-ancestor', at, row.head])).rc === 0;
      if (covers && status === 'red') return red('main-red', `main is red at ${row.head.slice(0, 12)}: ${(row.failingChecks ?? []).join(', ')}`);
      return covers && row.status === 'green' ? { ok: true, evidence: `${at.slice(0, 12)} is in main, green at ${row.head.slice(0, 12)}` } : red('pending', `main measured at ${row.head.slice(0, 12)}, not yet past ${at.slice(0, 12)}`);
    },
    cleanupCause: work => cleanupCause(root, work),
    cleanup: (work, resource) => cleanupResource(root, repo, work, resource, Date.now),
    rows: () => rowsOf(root),
    record: row => appendJsonl(goalFlowLedger(root), { run, mode: ask.replay ? 'replay' : ask.wait ? 'run' : 'shadow', ...row }),
    now, sleep,
  };
}

const goalRow = (root: string, worker: string) => readLedger({ dir: join(root, 'loop-agents', 'fleet-conductor') }).goals[/^conductor:([^@#]+)/.exec(worker)?.[1] ?? ''];
const goalMissionId = (root: string, worker: string): string | undefined => {
  const ledger = readLedger({ dir: join(root, 'loop-agents', 'fleet-conductor') });
  const g = ledger.goals[/^conductor:([^@#]+)/.exec(worker)?.[1] ?? ''];
  return g?.batch ? ledger.batches[g.batch]?.missionId : undefined;
};
/** The conductor's class for a goal without a PR (execution-yield.ts GoalOutcome), newest first. */
function goalClass(root: string, worker: string): { class: string; reason: string } | undefined {
  const goal = /^conductor:([^@#]+)/.exec(worker)?.[1];
  return Object.values(readLedger({ dir: join(root, 'loop-agents', 'fleet-conductor') }).batches).sort((a, b) => b.at.localeCompare(a.at)).flatMap(b => b.outcomes ?? []).find(o => o.goal === goal);
}
/** What the walk is told about the goal it waits for. */
export function implementedAnswer(root: string, worker: string, c: FleetCollect | { readonly refused: string }): Awaited<ReturnType<FlowPorts['implemented']>> {
  const wait = goalRow(root, worker)?.wait;
  if (wait?.code === 'already-on-main') return { code: wait.code, why: wait.why, already: true };
  if (wait?.code === 'closed-elsewhere') return { code: wait.code, why: `${wait.why}; its work was not seen on main` };   // a person's question, not a success
  if ('refused' in c || !c.final) return wait ? { code: wait.code, why: `${wait.why}${wait.hosts ? ` on ${wait.hosts.join(', ')}` : ''}, since ${wait.since}`, waiting: true } : undefined;
  return implementOutcome(c.result!, goalClass(root, worker));
}
export function implementOutcome(result: { ok: boolean; summary: string; outputPr?: string }, outcome?: { class: string; reason: string }): Exclude<Awaited<ReturnType<FlowPorts['implemented']>>, undefined> {
  if (result.outputPr) return Number(result.outputPr);
  const why = outcome?.reason || result.summary;
  // Only main itself says a goal is done (`wait` above). This class also covers a goal that was only closed on its board.
  return outcome?.class === 'verified-elsewhere' ? { code: 'closed-elsewhere', why: `${why}; its work was not seen on main` } : { code: outcome?.class ?? 'unknown', why };
}

/** Walk one PR through every gate. `green` = the graph would land this head; otherwise the last refusal says why not. */
export async function runGoalFlow(ports: FlowPorts, repairs = false, signal?: AbortSignal, startedBy?: string): Promise<{ green: boolean; run: GraphRunState; refusal?: { code: string; why: string } }> {
  const flow = goalFlow(ports, loadFlowPolicy(), repairs);
  const run = await runGraph(join(runtimeRoot(), 'graphs/goal-flow/goal-to-main.yaml'), { input: {}, quiet: true, deps: { ...(startedBy ? { startedBy } : {}), inProcessHandlers: flow.handlers, dispatchGraphSubscription: flow.subscribe }, ...(signal ? { signal } : {}) });
  const { refusal } = flow.last();
  return { green: run.path.at(-1) === 'shadow' || run.path.at(-1) === 'done', run, ...(refusal ? { refusal } : {}) };
}

const starterPolicy = (root: string) => {
  const p = withOpsValues('goal-to-main.yaml', parse(readFileSync(join(policiesDir(), 'goal-to-main.yaml'), 'utf8')), { stateRoot: root }) as { runs_at_once?: unknown; runs?: { branches?: unknown } };
  if (!Array.isArray(p.runs?.branches) || !p.runs.branches.every(b => typeof b === 'string' && b)) throw new Error('Invalid goal-to-main runs.branches');
  return { run: Number(p.runs_at_once) || 0, branches: p.runs.branches as string[] };
};
/** One pass reads the shared open-PR copy and starts fleet runs with available capacity. */
export function startGoalWalks(root: string, repo: string, target: SnapshotTarget, argv: readonly string[], ports: Partial<StarterPorts> = {}): ReturnType<typeof startWalks> {
  const policy = starterPolicy(root);
  return startWalks({ root, prs: () => readOpenPrSnapshotFile(root, target)?.prs ?? [], rows: () => rowsOf(root), born: processBorn, now: Date.now,
    start: pr => { const child = spawn(argv[0]!, [...argv.slice(1), 'land', 'goal-run', '--pr', String(pr), '--repair', '--started-by', 'goal-walks'], { cwd: repo, detached: true, stdio: 'ignore' });
      child.on('error', () => console.error(`goal-walks: #${pr} did not start`)).unref(); return child.pid; },
    ...ports }, policy.run, policy.branches);
}

export interface ShadowResult { pr: number; head: string; green: boolean; code: string; why: string; run: string; steps: FlowRow[] }
/** One goal (or one PR) to main. The landing itself is not made here. */
export async function runGoal(root: string, repo: string, ask: { goal?: string; pr?: number; missionId?: string; startedBy?: string }, repairs: boolean): Promise<ShadowResult> {
  if (!!ask.goal?.trim() === !!ask.pr) throw new Error('Give one of --goal and --pr');
  return walkOnce(root, repo, { ...ask, wait: true }, repairs);
}
export async function shadowGoal(root: string, repo: string, pr: number, checks?: CheapRow, startedBy?: string): Promise<ShadowResult> {
  if (!(pr > 0) || (checks && (![checks.head, checks.main].every(s => /^[a-f0-9]{40}$/.test(s)) || !Array.isArray(checks.failures)))) throw new Error('A replay needs one cheap-check row: {head, main, failures}');
  return walkOnce(root, repo, { pr, ...(startedBy ? { startedBy } : {}), ...(checks ? { replay: { head: checks.head, main: checks.main, checks } } : {}) }, false);
}
/** The PR of a run, once this run has it. Two runs of one PR would both send repair bodies to it. */
export async function takenOnce(root: string, ports: Pick<FlowPorts, 'implemented' | 'headOf'>, born = processBorn, me = process.pid): ReturnType<FlowPorts['implemented']> {
  const pr = await ports.implemented();
  if (typeof pr !== 'number') return pr;
  const other = takeRun(root, pr, await ports.headOf(pr), born, me);
  return other === null ? pr : { code: 'running', why: `another run (process ${other}) already takes #${pr} to main` };
}
async function walkOnce(root: string, repo: string, ask: GoalFlowAsk, repairs: boolean): Promise<ShadowResult> {
  const id = crypto.randomUUID(), steps: FlowRow[] = [], ports = liveFlowPorts(root, repo, ask, id);
  const r = await runGoalFlow({ ...ports, ...(repairs ? { implemented: () => takenOnce(root, ports) } : {}), record: row => { steps.push(row); ports.record(row); } }, repairs, undefined, ask.startedBy ?? 'person');
  return { pr: [...steps].reverse().find(s => s.pr)?.pr ?? ask.pr ?? 0, head: [...steps].reverse().find(s => s.head)?.head ?? '', green: r.green, code: r.green ? '' : r.refusal?.code ?? 'error', why: r.green ? steps.at(-1)?.why ?? '' : r.refusal?.why ?? r.run.reason ?? '', run: r.run.runId, steps };
}
