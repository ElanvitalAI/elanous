// A-GOALS-OWN-REFUSAL-HOLDS-NO-SERVER — a goal whose own body is refused does not hold the server.
// Real: nodePlace, nodeHarvest, nodeAutopsy, loadFleetConductorPolicy, validateSubagentWorkspace, loadCausePolicy.
// Made up: one server 'h1' with fake launch/readBatch/hosts/batchHost/accountPin ports.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  heldHosts,
  loadFleetConductorPolicy,
  nodeHarvest,
  nodePlace,
  readLedger,
  type ConductorDeps,
  type ConductorPorts,
  type GoalRow,
  type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { validateSubagentWorkspace } from '../../../worker/capsule-isolation.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REFUSAL_TEXT = 'subagent spawn: {"code":"workspace-requires-child-harness","level":"L3","tag":"risk:security4"}';

function makeGoal(id: string, over: Partial<GoalRow> = {}): GoalRow {
  return {
    id,
    version: '0.4.6',
    kind: 'implement',
    world: 'fleet',
    priority: 'P0',
    title: id,
    done: `${id} done`,
    route: 'goal',
    why: '',
    status: 'verified',
    attempts: 0,
    at: '2026-12-27T00:00:00Z',
    triedHosts: [],
    files: ['src/auth/guard.ts'],
    goal: `# ${id}\n\nImplement ${id} in src/auth/guard.ts.\n`,
    ...over,
  };
}

function readEvents(dir: string): Array<Record<string, unknown>> {
  const file = join(dir, 'events.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as Record<string, unknown>);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-GOALS-OWN-REFUSAL-HOLDS-NO-SERVER',
  title: 'A goal whose own body is refused does not hold the server',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'a-goals-own-refusal-'));
    try {
      const policy = loadFleetConductorPolicy();
      let now = new Date('2026-12-27T12:00:00Z');
      const launched: Array<{ host: string; batchId: string; kind?: string; goals: string[] }> = [];
      const batchOutputs = new Map<string, string>();

      const makeDeps = (): ConductorDeps => {
        const ports = {
          hosts: () => ['h1'],
          batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 1 }),
          accountPin: () => ({ account: null, why: 'sim' }),
          capsuleReady: () => true,
          launch: (host: string, batchId: string, goals: readonly { id: string }[], _env: Record<string, string>, kind?: 'child-harness' | 'subagent') => {
            launched.push({ host, batchId, kind, goals: goals.map(g => g.id) });
            return { ok: true, detail: 'ok' };
          },
          readBatch: (_host: string, batchId: string) => batchOutputs.get(batchId) ?? null,
        } as unknown as ConductorPorts;
        return { now, dir, runId: 'sim', policy, ports };
      };

      const writeLedger = (ledger: Partial<Ledger>) => {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {}, ...ledger }));
      };

      // Guardrail: validateSubagentWorkspace must still refuse L3 with risk:security4.
      assert.throws(
        () => validateSubagentWorkspace({ level: 'L3', tag: 'risk:security4' }, () => undefined),
        /"code":"workspace-requires-child-harness"/,
      );

      // C1: A goal of level L3 with tag risk:security4 runs in a child harness at first run and at continuation.
      writeLedger({
        goals: {
          'G-SEC': makeGoal('G-SEC', {
            isolationLevel: 'L3',
            isolationTags: ['verb:make', 'kind:code', 'risk:security4'],
            contract: {
              contract: 'goal-contract@1',
              goal: 'G-SEC',
              sim: { device: 'fleet', status: 'exists' },
              core: [{ id: 'C1', claim: 'security guarded', security4: 'secret', proof: { kind: 'test', ref: 'src/auth/guard.test.ts', status: 'exists' } }],
              edges: [],
              universe: [],
            },
          }),
        },
      });
      const place1 = nodePlace(makeDeps());
      if (place1.outcome !== 'placed' || launched[0]?.kind !== 'child-harness') {
        return simWorldFailure(`C1 first run expected child-harness, got ${JSON.stringify({ place1, launch: launched[0] })}`, 'c1-first-run');
      }

      // Continuation: simulate a checkpointed continuation of G-SEC, then place again.
      const lCont = readLedger(makeDeps());
      lCont.goals['G-SEC']!.status = 'verified';
      lCont.goals['G-SEC']!.childNext = true;
      lCont.goals['G-SEC']!.resumedFrom = { branch: 'checkpoint/g-sec', host: 'h1', head: 'a'.repeat(40), ref: 'refs/heads/checkpoint/g-sec', at: now.toISOString() };
      delete lCont.goals['G-SEC']!.batch;
      lCont.batches = {};
      writeLedger(lCont);
      now = new Date(now.getTime() + 60_000);
      const placeCont = nodePlace(makeDeps());
      if (placeCont.outcome !== 'placed' || launched[1]?.kind !== 'child-harness') {
        return simWorldFailure(`C1 continuation expected child-harness, got ${JSON.stringify({ placeCont, launch: launched[1] })}`, 'c1-continuation');
      }

      // C2: An outcome carrying workspace-requires-child-harness writes no host-held row,
      // and the next goal is placed on that same server at once.
      launched.length = 0;
      batchOutputs.clear();
      writeLedger({
        goals: {
          'G-REF': makeGoal('G-REF', { status: 'placed', batch: 'b-ref-1', host: 'h1' }),
          'G-NEXT': makeGoal('G-NEXT', { status: 'verified', files: ['src/other.ts'], goal: '# G-NEXT\n\nEdit src/other.ts.\n' }),
        },
        batches: {
          'b-ref-1': {
            id: 'b-ref-1',
            host: 'h1',
            goals: ['G-REF'],
            at: now.toISOString(),
            state: 'placed',
            account: null,
            executionPath: 'subagent',
          },
        },
      });
      batchOutputs.set('b-ref-1', JSON.stringify({
        slots: 2,
        envelopes: [{ id: 'G-REF', state: 'refused', summary: REFUSAL_TEXT }],
      }));
      nodeHarvest(makeDeps());

      const afterRef1 = readLedger(makeDeps());
      const events1 = readEvents(dir);
      if (events1.some(e => e.kind === 'host-held') || heldHosts({ now }, afterRef1).has('h1')) {
        return simWorldFailure(`C2 expected no host-held for workspace-requires-child-harness, got ${JSON.stringify(afterRef1.hostHolds)}`, 'c2-host-held');
      }
      if (events1.some(e => e.kind === 'infra-requeue') || (afterRef1.goals['G-REF']?.infraRequeues ?? 0) > 0) {
        return simWorldFailure(`C2 expected no infra-requeue for workspace-requires-child-harness, got ${JSON.stringify(afterRef1.goals['G-REF'])}`, 'c2-infra-requeue');
      }
      if (afterRef1.goals['G-REF']?.status !== 'verified' || afterRef1.goals['G-REF']?.isolationLevel !== 'L3') {
        return simWorldFailure(`C2 expected G-REF verified at L3 for one child-harness retry, got ${JSON.stringify(afterRef1.goals['G-REF'])}`, 'c2-requeue-state');
      }

      // Place again on the same server h1 at once: G-NEXT and/or G-REF (with child-harness) must be placed on h1.
      now = new Date(now.getTime() + 60_000);
      const placeAfter1 = nodePlace(makeDeps());
      const refLaunch = launched.find(l => l.goals.includes('G-REF'));
      const nextLaunch = launched.find(l => l.goals.includes('G-NEXT'));
      if (placeAfter1.outcome !== 'placed' || !nextLaunch || nextLaunch.host !== 'h1') {
        return simWorldFailure(`C2 expected G-NEXT placed on h1 at once, got ${JSON.stringify({ placeAfter1, launched })}`, 'c2-next-not-placed');
      }
      if (refLaunch && refLaunch.kind !== 'child-harness') {
        return simWorldFailure(`C2 expected G-REF retry to use child-harness, got ${JSON.stringify(refLaunch)}`, 'c2-retry-not-child-harness');
      }

      // E1: The same refusal comes twice for one goal: it stops with the cause named and is not placed a third time.
      const lBefore2 = readLedger(makeDeps());
      const retryBatchId = refLaunch?.batchId ?? 'b-ref-2';
      if (!refLaunch) {
        lBefore2.goals['G-REF']!.status = 'placed';
        lBefore2.goals['G-REF']!.batch = retryBatchId;
        lBefore2.goals['G-REF']!.host = 'h1';
        lBefore2.batches[retryBatchId] = {
          id: retryBatchId,
          host: 'h1',
          goals: ['G-REF'],
          at: now.toISOString(),
          state: 'placed',
          account: null,
          executionPath: 'capsule',
        };
      }
      // Mark G-NEXT done so only G-REF remains if it were wrongly placed a third time.
      lBefore2.goals['G-NEXT']!.status = 'done';
      writeLedger(lBefore2);
      batchOutputs.set(retryBatchId, JSON.stringify({
        slots: 2,
        envelopes: [{ id: 'G-REF', state: 'refused', summary: REFUSAL_TEXT }],
      }));
      now = new Date(now.getTime() + 60_000);
      nodeHarvest(makeDeps());

      const afterRef2 = readLedger(makeDeps());
      const events2 = readEvents(dir);
      if (events2.some(e => e.kind === 'host-held') || heldHosts({ now }, afterRef2).has('h1')) {
        return simWorldFailure('E1 expected no host-held on second refusal', 'e1-host-held');
      }
      if (events2.some(e => e.kind === 'infra-requeue')) {
        return simWorldFailure('E1 expected no infra-requeue on second refusal', 'e1-infra-requeue');
      }
      const gRef2 = afterRef2.goals['G-REF']!;
      if (gRef2.status !== 'card' && gRef2.status !== 'carded' && gRef2.status !== 'failed') {
        return simWorldFailure(`E1 expected G-REF stopped on second refusal, got status=${gRef2.status}`, 'e1-not-stopped');
      }
      if (gRef2.cls !== 'workspace-requires-child-harness' && !String(gRef2.why ?? '').includes('workspace-requires-child-harness')) {
        return simWorldFailure(`E1 expected cause workspace-requires-child-harness named, got cls=${gRef2.cls} why=${gRef2.why}`, 'e1-cause-missing');
      }
      const outcome2 = afterRef2.batches[retryBatchId]?.outcomes?.find(o => o.goal === 'G-REF');
      if (outcome2?.cause !== 'workspace-requires-child-harness') {
        return simWorldFailure(`E1 expected outcome cause workspace-requires-child-harness, got ${JSON.stringify(outcome2)}`, 'e1-outcome-cause');
      }

      const launchesBefore3 = launched.length;
      now = new Date(now.getTime() + 60_000);
      nodePlace(makeDeps());
      if (launched.slice(launchesBefore3).some(l => l.goals.includes('G-REF'))) {
        return simWorldFailure('E1 expected G-REF not to be placed a third time', 'e1-placed-third-time');
      }

      // Change 3: Real server fault (disk full) still holds the server.
      writeLedger({
        goals: {
          'G-DISK': makeGoal('G-DISK', { status: 'placed', batch: 'b-disk-1', host: 'h1' }),
        },
        batches: {
          'b-disk-1': {
            id: 'b-disk-1',
            host: 'h1',
            goals: ['G-DISK'],
            at: now.toISOString(),
            state: 'placed',
            account: null,
            executionPath: 'capsule',
          },
        },
      });
      batchOutputs.set('b-disk-1', JSON.stringify({
        slots: 2,
        envelopes: [{ id: 'G-DISK', state: 'refused', summary: 'error: No space left on device' }],
      }));
      now = new Date(now.getTime() + 60_000);
      nodeHarvest(makeDeps());
      const afterDisk = readLedger(makeDeps());
      if (!heldHosts({ now }, afterDisk).has('h1')) {
        return simWorldFailure('Expected real server fault (ENOSPC / No space left on device) to hold h1', 'real-fault-not-held');
      }

      ctx.recorder.event('a-goals-own-refusal-holds-no-server', { ok: true });
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
