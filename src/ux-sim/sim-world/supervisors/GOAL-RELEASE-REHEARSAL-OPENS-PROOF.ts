// SIM-WORLD supervisors · RELEASE-REHEARSAL-OPENS (0.4.17 P1): the release door opens each due rehearsal step
// on a checkout it owns, and a step that ends no-checkout or skipped counts as a late milestone.
// C1 rc-7h, hard-5h and rc-150m each open on a checkout the door created or refreshed (never an unset
//     ELANOUS_REHEARSAL_GIT_CWD) and that checkout is the cut base · a no-checkout or skipped step is late, not met.
// E1 the checkout is reset to the cut base before each step · a step that cannot run raises one incident
//     naming its reason and owner.
// U1 a due step with no configured checkout: the door creates the checkout and opens the step; a forced
//     no-checkout counts late.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setSchedule, type ReleaseSchedule } from '../../../release-loop/release-schedule.js';
import { openRehearsalIncidents, runRehearsalTick, type RehearsalDeps, type StepId } from '../../../release-loop/rehearsal.js';
import type { CloudVmAdapter } from '../../../release-loop/cloud-vm-adapter.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const VERSION = '0.4.17';
const CUT = '2026-12-15T19:00:00.000Z';
const STEPS = ['rc-7h', 'hard-5h', 'rc-150m'] as const;
const DUE_MINUTES: Record<(typeof STEPS)[number], number> = { 'rc-7h': 420, 'hard-5h': 300, 'rc-150m': 150 };
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(diff) });

function git(cwd: string, args: string[]): string {
  const run = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`git ${args.join(' ')} rc=${run.status}: ${(run.stderr || run.stdout || '').trim()}`);
  return (run.stdout ?? '').trim();
}

/** A bare source whose origin/main is the cut base, plus a stale owned checkout the door must refresh. */
function sourceRepo(root: string): { source: string; checkout: string; base: string } {
  const source = join(root, 'source.git');
  const seed = join(root, 'seed');
  mkdirSync(seed, { recursive: true });
  git(seed, ['init', '-q', '-b', 'main']);
  writeFileSync(join(seed, 'README'), 'cut base\n');
  git(seed, ['add', 'README']);
  git(seed, ['-c', 'user.name=Rehearsal Door', '-c', 'user.email=rehearsal@example.invalid', 'commit', '-qm', 'cut base']);
  git(seed, ['clone', '--quiet', '--bare', seed, source]);
  git(source, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  const base = git(source, ['rev-parse', 'refs/heads/main']);
  const checkout = join(root, 'release', 'rehearsal-checkout');
  git(root, ['clone', '--quiet', source, checkout]);
  writeFileSync(join(checkout, 'STALE'), 'left by the previous step\n');
  git(checkout, ['add', 'STALE']);
  git(checkout, ['-c', 'user.name=Rehearsal Door', '-c', 'user.email=rehearsal@example.invalid', 'commit', '-qm', 'stale tree']);
  return { source, checkout, base };
}

function schedule(root: string): ReleaseSchedule {
  const row = setSchedule(VERSION, { cutAt: CUT, publishAt: '2026-12-15T21:30:00.000Z' }, 'RELEASE-ROCKET', root);
  return row;
}

function deps(now: Date, schedules: ReleaseSchedule[], source: string): RehearsalDeps {
  return {
    now: () => now,
    schedules: () => schedules,
    hardIntervalHours: 12,
    repoSource: source,
    resourceFacts: { ...resourceFacts(), hosts: resourceFacts().hosts.map(host => host.host === 'aws1' ? { ...host, paid: true, paidApproved: true } : host) },
    leakCheck: () => ({ status: 0 }),
    cloudVmAdapter: { async start() {}, async stop() {}, async status(host) { return { host, state: 'running' }; } } satisfies CloudVmAdapter,
    realpathProbe: () => ({ outcome: 'skipped', reason: 'probe not under test', stages: [] }),
    shardPlan: () => ({ shards: 4, testFiles: 30, gatePlanShards: 4, resources: { cpus: 16, freeBytes: 12e9, totalBytes: 24e9 }, unmeasured: null }),
    lightRc: async () => ({ version: VERSION, base: 'a'.repeat(40), measuredCommit: 'a'.repeat(40), worktreeHead: 'a'.repeat(40), importerTests: 0, unmeasured: null, introduced: 0, preexisting: 0, unclassified: 0, alwaysInclude: 0, alwaysIncludeMissing: [], shards: 4, remote: 'aws1', gateExitCode: 0, ok: true }),
    hardGate: async (_version, _checkout, sha) => ({ outcome: 'ok', commit: sha, executor: 'pod', introduced: [], preexisting: 0, receiptRecord: { available: true } }),
    notify: () => true,
  };
}

function at(minutesBeforeCut: number): Date {
  return new Date(Date.parse(CUT) - minutesBeforeCut * 60_000);
}

async function prove(universeRoot: string, recorder: { event(name: string, data?: unknown): void }): Promise<SimWorldScenarioOutcome> {
    const prior = process.env.ELANOUS_REHEARSAL_GIT_CWD;
    delete process.env.ELANOUS_REHEARSAL_GIT_CWD;
    try {
      const opened = join(universeRoot, 'opened');
      mkdirSync(opened, { recursive: true });
      const { source, checkout, base } = sourceRepo(opened);
      const row = schedule(opened);
      const heads: string[] = [];
      for (const step of STEPS) {
        const result = await runRehearsalTick({ ledgerRoot: opened, apply: true }, deps(at(DUE_MINUTES[step]), [row], source));
        const head = git(checkout, ['rev-parse', 'HEAD']);
        const staleGone = spawnSync('git', ['status', '--porcelain'], { cwd: checkout, encoding: 'utf8' }).stdout.trim();
        heads.push(head);
        recorder.event('rehearsal.step', { step, late: result.lateMilestones ?? null, checkout: result.checkout ?? null, head, outcome: result.stamps?.find(stamp => stamp.step === step)?.outcome ?? null });
        if (result.checkout !== checkout) return fail('C1: the door did not open its own checkout', { step, checkout: result.checkout, expected: checkout });
        if (head !== base) return fail('E1: the checkout was not reset to the cut base', { step, head, base });
        if (staleGone !== '') return fail('E1: a stale tree survived the reset', { step, status: staleGone });
        if ((result.lateMilestones ?? 0) !== 0) return fail('C1: a step the door opened counted late', { step, late: result.lateMilestones });
      }
      if (new Set(heads).size !== 1) return fail('E1: the three steps did not share the cut base', heads);

      // U1 · no configured checkout: the door creates one and opens rc-7h.
      const fresh = join(universeRoot, 'fresh');
      mkdirSync(fresh, { recursive: true });
      const freshBuilt = sourceRepo(join(universeRoot, 'fresh-source'));
      const freshRow = schedule(fresh);
      const created = await runRehearsalTick({ ledgerRoot: fresh, apply: true }, deps(at(420), [freshRow], freshBuilt.source));
      const createdDir = join(fresh, 'release', 'rehearsal-checkout');
      const createdHead = git(createdDir, ['rev-parse', 'HEAD']);
      recorder.event('rehearsal.created', { checkout: created.checkout ?? null, head: createdHead, late: created.lateMilestones ?? null });
      if (created.checkout !== createdDir || createdHead !== freshBuilt.base) return fail('U1: a missing checkout was not created at the cut base', { checkout: created.checkout, head: createdHead, base: freshBuilt.base });
      if ((created.lateMilestones ?? 0) !== 0) return fail('U1: creating the checkout counted late', created.lateMilestones);

      // U1 · a forced no-checkout counts late and raises one incident.
      const blocked = join(universeRoot, 'blocked');
      mkdirSync(blocked, { recursive: true });
      const blockedRow = schedule(blocked);
      const forced = await runRehearsalTick({ ledgerRoot: blocked, apply: true, forceNoCheckout: 'rc-7h' as StepId }, deps(at(420), [blockedRow], source));
      const incidents = openRehearsalIncidents(blocked);
      recorder.event('rehearsal.no-checkout', { late: forced.lateMilestones ?? null, incident: forced.incident ?? null, open: incidents.length });
      if (forced.lateMilestones !== 1) return fail('U1: a forced no-checkout did not count as one late milestone', forced.lateMilestones);
      if (incidents.length !== 1 || incidents[0]?.owner !== 'RELEASE-ROCKET' || !incidents[0]?.detail.includes('forced no-checkout')) return fail('E1: a step that cannot run did not raise one incident with reason and owner', incidents);

      // C1 · a skipped earlier step counts late, not met.
      const skipped = join(universeRoot, 'skipped');
      mkdirSync(skipped, { recursive: true });
      const skippedRow = schedule(skipped);
      const late = await runRehearsalTick({ ledgerRoot: skipped, apply: true }, deps(at(120), [skippedRow], source));
      const skippedSteps = (late.stamps ?? []).filter(stamp => stamp.outcome === 'superseded').map(stamp => stamp.step);
      recorder.event('rehearsal.skipped', { late: late.lateMilestones ?? null, skipped: skippedSteps });
      if (!skippedSteps.includes('rc-7h') || !skippedSteps.includes('hard-5h')) return fail('C1: the missed steps were not skipped', skippedSteps);
      if (late.lateMilestones !== 2) return fail('C1: skipped steps were not counted late', { late: late.lateMilestones, skipped: skippedSteps });
      return { ok: true };
    } finally {
      if (prior === undefined) delete process.env.ELANOUS_REHEARSAL_GIT_CWD;
      else process.env.ELANOUS_REHEARSAL_GIT_CWD = prior;
    }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RELEASE-REHEARSAL-OPENS-PROOF',
  title: 'The rehearsal door opens each due step on a checkout it owns and counts no-checkout or skipped as late',
  run: ({ universeRoot, recorder }) => prove(universeRoot, recorder),
}];

export const rehearsalOpensProof = prove;
