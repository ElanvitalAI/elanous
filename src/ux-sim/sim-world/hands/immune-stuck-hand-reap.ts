// IMMUNE-STUCK-HAND-REAP — SimKit scene driving the RUN-DOCTOR observation entrance
// against fake git hub, checkout, and cell-writer-lease stores in ctx.universeRoot.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { createBody, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { triagePolicy } from '../../../kit/stall-elan/triage-policy.js';
import { acquireLease, activeLease, fileLeaseStore, releaseLease } from '../../../nexus/cell-writer-lease.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MINUTE_MS = 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'IMMUNE-STUCK-HAND-REAP',
    title: 'Reclaim and reassign a stuck hand once beyond stuck_hand_reap_minutes',
    async run(ctx) {
      const root = realpathSync(mkdtempSync(join(ctx.universeRoot, `immune-reap-${ctx.engine}-s${ctx.seed}-`)));
      const policyPath = join(import.meta.dir, '../../../../graphs/loop-agents/run-doctor/policies.yaml');
      const policy = parse(readFileSync(policyPath, 'utf8'));
      const triage = triagePolicy();

      // Independent literal checks for the shipped hand-triage policy
      if (triage.stuck_hand_reap_minutes !== 20 || triage.period_min !== 10 || policy.stuck_hand_recovery_min !== 10) {
        return simWorldFailure(
          'unexpected hand-triage policy defaults',
          `expected stuck_hand_reap_minutes=20, period_min=10, stuck_hand_recovery_min=10; got ${JSON.stringify({
            stuck_hand_reap_minutes: triage.stuck_hand_reap_minutes,
            period_min: triage.period_min,
            stuck_hand_recovery_min: policy.stuck_hand_recovery_min,
          })}`,
        );
      }

      const hub = join(root, 'hub');
      const cwd = join(root, 'checkout');
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

      const seat = 'HAND-SIM';
      const cell = 'SIM';
      const nextSeat = 'HAND-NEXT';
      const start = Date.parse('2026-12-01T00:00:00Z');
      const delayMin = 10; // ceil(min(20, 10) / 10) * 10
      const leases = fileLeaseStore(join(root, 'leases'));
      const claim = { version: 'sim', cell, seat, nowMs: start, worktree: cwd, head: 'sim' };
      const ownerOf = () => activeLease(leases.read(), claim.version, cell, start)?.seat;

      try {
        git('init', '-q', '--bare', hub);
        git('init', '-q', cwd);
        git('-C', cwd, 'config', 'user.name', 'SimKit');
        git('-C', cwd, 'config', 'user.email', 'sim@elanous.local');
        writeFileSync(join(cwd, 'work.txt'), 'base\n', 'utf8');
        git('-C', cwd, 'add', 'work.txt');
        git('-C', cwd, 'commit', '-qm', 'base');
        writeFileSync(join(cwd, 'work.txt'), 'preserve this unfinished work\n', 'utf8');

        const acquired = acquireLease(leases, claim);
        if (!acquired.ok) {
          return simWorldFailure('failed to acquire initial cell lease', JSON.stringify(acquired));
        }

        const actions: string[] = [];
        let harvestContent = '';
        let releasedSeat: string | undefined;

        let elapsedMin = 0, held = true, approval = false;
        const card = loadCard('run-doctor');
        const memory = fileAgentMemory(root, card.id, card.supervisor);
        const deps: RunDoctorDeps = {
          redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => [], inflight: () => false,
          diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [],
          retry: () => ({ ok: false, line: 'none' }), recordRetry: () => {},
          handStall: {
            policy: () => readHandStallPolicy(),
            views: async () => [{ seat: approval ? 'HAND-APP' : seat, address: 'sim/work/hand', ledger: { heldCells: held ? [cell] : [] },
              progress: start - 16 * MINUTE_MS, heartbeat: start + elapsedMin * MINUTE_MS,
              status: approval ? { state: 'WAITING_APPROVAL', since: start } : undefined }],
            recheck: async () => ({ ok: false, why: 'no approval' }),
            approve: async () => ({ ok: false, line: 'no approval' }),
            post: () => 1, record: () => {},
            reap: () => ({
              hub, mail: [], paths: () => [cwd], committed: () => false,
              async nudge() { actions.push('nudge'); },
              release() {
                harvestContent = git('-C', hub, 'show', `OP/harvest/${seat}/${cell}:work.txt`);
                releasedSeat = releaseLease(leases, claim)?.seat;
                actions.push('release');
              },
              post(_, to) {
                if (to !== 'DSP') return true;
                if (ownerOf() !== undefined) throw new Error(`Expected no active lease before reassign, got ${ownerOf()}`);
                const reacquired = acquireLease(leases, { ...claim, seat: nextSeat });
                if (!reacquired.ok) throw new Error(`Failed to reassign lease to ${nextSeat}`);
                actions.push('reassign'); return true;
              },
              async close() {
                if (ownerOf() !== nextSeat) throw new Error(`Expected lease owner ${nextSeat} before close, got ${ownerOf()}`);
                actions.push('close');
              },
            }),
          },
        };
        const body = createBody({ stateRoot: root, card }, deps);
        const tick = async (elapsed: number, stillHeld = true) => {
          elapsedMin = elapsed; held = stillHeld;
          await withPolicies(card.policies, async () => body.observe({ now: new Date(start + elapsed * MINUTE_MS), card,
            state: memory.readState(), recall: null, level: 'live' }));
          return { kpi: JSON.parse(readFileSync(join(root, 'loop-agents/run-doctor/hand-reap-kpi.json'), 'utf8')) };
        };

        // 1. Initial tick probes the stuck hand (nudge)
        await tick(0);
        ctx.recorder.event('reap-probe', { actions: [...actions], owner: ownerOf() });

        // 2. Tick at stuck_hand_recovery_min / stuck_hand_reap_minutes boundary reaps & reassigns once
        const result = await tick(delayMin);
        ctx.recorder.event('reap-executed', {
          actions: [...actions],
          owner: ownerOf(),
          kpi: result.kpi,
          harvestContent,
          releasedSeat,
        });

        // 3. Repeated ticks in same window and next window must NOT reap a second time
        await tick(delayMin);
        await tick(delayMin + 10, false);

        const expectedActions = ['nudge', 'release', 'reassign', 'close'];
        if (
          actions.join(',') !== expectedActions.join(',') ||
          ownerOf() !== nextSeat ||
          releasedSeat !== seat ||
          harvestContent !== 'preserve this unfinished work' ||
          result.kpi.stuck_hands_open !== 0 ||
          result.kpi.stuck_hand_reap_minutes !== 11 ||
          result.kpi.harvested_commit_ratio !== 1 ||
          result.kpi.heal_success_ratio !== 1
        ) {
          return simWorldFailure(
            'stuck hand was not reclaimed exactly once and reassigned',
            `actions=${JSON.stringify(actions)} owner=${ownerOf()} releasedSeat=${releasedSeat} harvest=${JSON.stringify(harvestContent)} kpi=${JSON.stringify(result.kpi)}`,
          );
        }

        approval = true;
        await tick(delayMin + 20);
        if (actions.join(',') !== 'nudge,release,reassign,close') {
          return simWorldFailure('WAITING_APPROVAL hand must not be reaped', `actions=${JSON.stringify(actions)}`);
        }

        ctx.recorder.event('simkit.metric', {
          tasks: 2,
          completed: 2,
          hints: 0,
          calls: actions.length,
        });

        return { ok: true, notes: 'stuck hand reclaimed once, work harvested, lease reassigned to HAND-NEXT' };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
