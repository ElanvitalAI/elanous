/**
 * WORKER-SELECTOR-TA-VS-HAND (0.4.4 P1) E4 synthetic test suite:
 *   1. Shipped `graphs/policies/worker-selector.yaml` parses cleanly; malformed policies fail closed.
 *   2. TA traits (완료조건 분명 · 시험 검증 · 병렬 묶음 · 격리 필요 · 재현 중요) and Hand-tab traits
 *      (탐색 · 설계 · 디버깅 · 긴 맥락 · 운영/인프라 · 사람 끼어들기) route `kind: auto` via structured
 *      cell nature fields (both `cell.nature` and ChecklistItem structural fields).
 *   3. Hard-route (`human_in_loop`) & tie-break (`hand`) + explicit `requestedKind` override behavior.
 *   4. Shared WorkerRegistryStore + UnifiedWorkerRegistry supervision (`listSupervised`, `badgeFor`,
 *      `watchEvents`, uniform `stop`) for both TA workers and Hand-tab workers.
 *   5. Idempotent evidence recording (`[worker-selector kind:auto] ... reason=...`) preserving human lines
 *      and `runWorkSelectCli` end-to-end verification (synthetic universe, zero HQ ledger writes).
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkerCompletionOutcome } from '../els/worker-registry.js';
import type { ChecklistItem } from '../release-loop/checklist.js';
import {
  applyWorkerSelectionEvidence,
  createMemoryEvidencePort,
  loadWorkerSelectorPolicy,
  parseWorkerSelectorPolicy,
  recordWorkerSelectionEvidence,
  selectWorkerForCell,
  workerSelectorPolicyPath,
  type WorkerSelectionCell,
} from './selector.js';
import { runWorkSelectCli } from './selector-cli.js';
import { createWorkerSelectorSupervisor } from './selector-supervisor.js';

function createCompletionSource() {
  const listeners = new Set<(outcome: WorkerCompletionOutcome, reason: string | null) => void>();
  return {
    onCompletion(cb: (outcome: WorkerCompletionOutcome, reason: string | null) => void) {
      listeners.add(cb);
      return { dispose: () => { listeners.delete(cb); } };
    },
    emit(outcome: WorkerCompletionOutcome, reason: string | null) {
      for (const cb of listeners) cb(outcome, reason);
    },
  };
}

describe('WORKER-SELECTOR-TA-VS-HAND E4', () => {
  test('shipped worker-selector.yaml loads cleanly and malformed docs fail closed', () => {
    const path = workerSelectorPolicyPath();
    expect(existsSync(path)).toBe(true);
    const loaded = loadWorkerSelectorPolicy(path);
    expect(loaded.errors).toEqual([]);
    expect(loaded.policy).not.toBeNull();
    expect(loaded.policy!.traits.ta.map((t) => t.id)).toEqual([
      'clear_done',
      'test_verification',
      'parallel_batch',
      'isolation_needed',
      'reproducible',
    ]);
    expect(loaded.policy!.traits.hand.map((t) => t.id)).toEqual([
      'exploration',
      'design',
      'debugging',
      'long_context',
      'ops_infra',
      'human_in_loop',
    ]);

    const bad = parseWorkerSelectorPolicy({ version: 2 });
    expect(bad.policy).toBeNull();
    expect(bad.errors[0]).toContain('version: must be 1');

    const missing = loadWorkerSelectorPolicy(join(tmpdir(), 'nonexistent-worker-selector-policy.yaml'));
    expect(missing.policy).toBeNull();
    expect(missing.errors[0]).toContain('missing');
  });

  test('kind:auto selects TA for clear-done, verified, parallel, isolated, reproducible cells', () => {
    const { policy } = loadWorkerSelectorPolicy();
    expect(policy).not.toBeNull();

    const taCell: WorkerSelectionCell = {
      id: 'SYN-TA-STRUCTURED',
      dispatchKind: 'code',
      doneCriterion: 'E4 deterministic sim suite passes 5/5 seeds',
      doneProof: { universe: 'sim', command: 'bun test src/worker/selector.sim.test.ts' },
      isolation: 'inline-isolated',
      batchSize: 4,
    };
    const decision = selectWorkerForCell(taCell, policy!);
    expect(decision.mode).toBe('auto');
    expect(decision.selected).toBe('ta');
    expect(decision.contractKind).toBe('cli');
    expect(decision.sourceKind).toBe('mission');
    expect(decision.scores.ta).toBe(10);
    expect(decision.scores.hand).toBe(0);
    expect(decision.matchedTraits.map((t) => t.id)).toEqual([
      'clear_done',
      'test_verification',
      'parallel_batch',
      'isolation_needed',
      'reproducible',
    ]);
    expect(decision.evidenceLine).toContain('[worker-selector kind:auto]');
    expect(decision.evidenceLine).toContain('selected=ta');
    expect(decision.evidenceLine).toContain('reason=TA=10 > hand=0');
  });

  test('kind:auto selects hand tab for exploration, design, debugging, long-context, ops/infra, and human-in-loop cells', () => {
    const { policy } = loadWorkerSelectorPolicy();
    expect(policy).not.toBeNull();

    const opsDebugCell: WorkerSelectionCell = {
      id: 'SYN-HAND-OPS',
      dispatchKind: 'ops',
      priorAttempts: 2,
      refs: ['docs/a.md', 'docs/b.md', 'docs/c.md'],
      nature: { exploration: true },
    };
    const d1 = selectWorkerForCell(opsDebugCell, policy!);
    expect(d1.selected).toBe('hand');
    expect(d1.contractKind).toBe('pane-agent');
    expect(d1.sourceKind).toBe('eln');
    expect(d1.scores.hand).toBe(8);
    expect(d1.matchedTraits.filter((t) => t.side === 'hand').map((t) => t.id)).toEqual([
      'exploration',
      'debugging',
      'long_context',
      'ops_infra',
    ]);

    // Decision cells map to `design` and land on hand tab even without extra nature flags.
    const designCell: WorkerSelectionCell = {
      id: 'SYN-HAND-DESIGN',
      dispatchKind: 'decision',
    };
    const d2 = selectWorkerForCell(designCell, policy!);
    expect(d2.selected).toBe('hand');
    expect(d2.matchedTraits.map((t) => t.id)).toEqual(['design']);

    // Human-in-the-loop hard-routes to hand tab even when TA verification/isolation traits score higher.
    const humanOverrideCell: WorkerSelectionCell = {
      id: 'SYN-HUMAN-GATE',
      doneCriterion: 'Live deploy approval check',
      doneProof: { universe: 'test', command: 'bun test foo.test.ts' },
      isolation: 'isolated-session',
      parallel: true,
      nature: { humanInLoop: true, reproducible: true },
    };
    const d3 = selectWorkerForCell(humanOverrideCell, policy!);
    expect(d3.selected).toBe('hand');
    expect(d3.hardRoutedBy).toBe('human_in_loop');
    expect(d3.reason).toContain('사람 끼어들기');
  });

  test('tie-breaker, explicit false nature suppressions, and explicit workerKind override', () => {
    const { policy } = loadWorkerSelectorPolicy();
    expect(policy).not.toBeNull();

    // Empty structured traits tie at 0/0 -> fallback tie_breaker (hand).
    const emptyDecision = selectWorkerForCell({ id: 'SYN-EMPTY' }, policy!);
    expect(emptyDecision.selected).toBe('hand');
    expect(emptyDecision.tieBroken).toBe(true);

    // Explicitly setting `reproducible: false` and `testVerification: false` prevents auto-inference from doneProof.
    const suppressed = selectWorkerForCell(
      {
        id: 'SYN-SUPPRESS',
        doneProof: { universe: 'sim', command: 'bun test x.test.ts' },
        doneCriterion: 'passes',
        nature: { reproducible: false, testVerification: false, clearDone: false, opsInfra: true },
      },
      policy!,
    );
    expect(suppressed.selected).toBe('hand');
    expect(suppressed.scores).toEqual({ ta: 0, hand: 2 });

    // Explicit non-auto requestedKind bypasses `kind: auto` while retaining traceability.
    const explicit = selectWorkerForCell({ id: 'SYN-EXPLICIT' }, policy!, { requestedKind: 'cli' });
    expect(explicit.mode).toBe('explicit');
    expect(explicit.selected).toBe('ta');
    expect(explicit.contractKind).toBe('cli');
  });

  test('supervises both TA workers and Hand tabs in one WorkerRegistryStore and records cell evidence', () => {
    const { policy } = loadWorkerSelectorPolicy();
    expect(policy).not.toBeNull();

    const nowMs = Date.parse('2026-12-02T10:00:00.000Z');
    const now = () => new Date(nowMs);
    const seedCells: ChecklistItem[] = [
      {
        id: 'CELL-TA-1',
        title: 'Run isolated reproducible test batch',
        status: 'yellow',
        dispatchKind: 'code',
        doneCriterion: 'E4 tests pass',
        doneProof: { universe: 'sim', command: 'bun test a.sim.test.ts' },
        evidence: 'human note: keep this line intact',
        nature: { isolationNeeded: true, parallelBatch: true },
        updatedAt: '2026-12-02T09:50:00.000Z',
        updatedBy: 'TC',
      },
      {
        id: 'CELL-HAND-1',
        title: 'Investigate ops debugging incident',
        status: 'yellow',
        dispatchKind: 'ops',
        refs: ['docs/1.md', 'docs/2.md', 'docs/3.md'],
        nature: { exploration: true, debugging: true },
        updatedAt: '2026-12-02T09:50:00.000Z',
        updatedBy: 'OP',
      },
    ];
    const evidencePort = createMemoryEvidencePort(seedCells);
    const supervisor = createWorkerSelectorSupervisor({ policy: policy!, now });

    const stoppedIds: string[] = [];
    const taComp = createCompletionSource();
    const handComp = createCompletionSource();

    try {
      const taReg = supervisor.selectAndRegister({
        cell: {
          id: seedCells[0]!.id,
          dispatchKind: seedCells[0]!.dispatchKind,
          doneCriterion: seedCells[0]!.doneCriterion,
          doneProof: seedCells[0]!.doneProof,
          nature: seedCells[0]!.nature,
        },
        workerId: 'w-ta-1',
        host: 'sim-msb1',
        owner: 'DSP',
        place: { runtime: 'pod', host: 'sim-msb1' },
        stop: () => stoppedIds.push('w-ta-1'),
        onCompletion: taComp.onCompletion,
        evidencePort,
        checklistVersion: '0.4.4',
        recordBy: 'DSP',
      });

      const handReg = supervisor.selectAndRegister({
        cell: {
          id: seedCells[1]!.id,
          dispatchKind: seedCells[1]!.dispatchKind,
          refs: seedCells[1]!.refs,
          nature: seedCells[1]!.nature,
        },
        workerId: 'w-hand-1',
        host: 'sim-mbp',
        owner: 'HAND-AGY-9',
        place: { runtime: 'process', host: 'sim-mbp' },
        stop: () => stoppedIds.push('w-hand-1'),
        onCompletion: handComp.onCompletion,
        evidencePort,
        checklistVersion: '0.4.4',
        recordBy: 'DSP',
      });

      expect(taReg.decision.selected).toBe('ta');
      expect(taReg.evidenceUpdated).toBe(true);
      expect(handReg.decision.selected).toBe('hand');
      expect(handReg.evidenceUpdated).toBe(true);

      // Both TA and Hand workers appear in the SAME unified supervisor view and WorkerRegistryStore.
      const supervised = supervisor.listSupervised();
      expect(supervised.map((w) => `${w.id}:${w.track}:${w.sourceKind}:${w.nexusKind}:${w.state}`)).toEqual([
        'w-hand-1:hand:eln:pane-agent:working',
        'w-ta-1:ta:mission:inline-agent:working',
      ]);
      expect(supervised.every((w) => w.badge?.state === 'working')).toBe(true);

      // State updates & completion flow identically through the shared WorkerRegistryStore + watch events.
      taComp.emit('done', 'all green');
      expect(supervisor.getSupervised('w-ta-1')?.state).toBe('done');
      expect(supervisor.getSupervised('w-ta-1')?.badge?.state).toBe('done');

      expect(supervisor.stop('w-hand-1', 'operator pause')).toBe(true);
      expect(stoppedIds).toEqual(['w-hand-1']);
      expect(supervisor.getSupervised('w-hand-1')?.state).toBe('failed');

      const events = supervisor.watchEvents(0);
      expect(events.some((e) => e.workerId === 'w-ta-1' && e.type === 'registered')).toBe(true);
      expect(events.some((e) => e.workerId === 'w-hand-1' && e.type === 'registered')).toBe(true);

      // Verify evidence was written cleanly without clobbering existing human notes and is idempotent.
      const storedItems = evidencePort.items();
      expect(storedItems[0]!.evidence).toContain('human note: keep this line intact');
      expect(storedItems[0]!.evidence).toContain('[worker-selector kind:auto] cell=CELL-TA-1 selected=ta');
      expect(storedItems[1]!.evidence).toContain('[worker-selector kind:auto] cell=CELL-HAND-1 selected=hand');

      const repeat = recordWorkerSelectionEvidence(
        evidencePort,
        '0.4.4',
        'CELL-TA-1',
        taReg.decision,
        'DSP',
        policy!,
      );
      expect(repeat.updated).toBe(false);

      // Re-selecting with updated trait score replaces the existing selector line in place.
      const updatedDecision = selectWorkerForCell(
        { id: 'CELL-TA-1', dispatchKind: 'ops', nature: { humanInLoop: true } },
        policy!,
      );
      const replaced = applyWorkerSelectionEvidence(storedItems[0]!.evidence, updatedDecision, policy!);
      expect(replaced.split('\n').filter((l) => l.startsWith('[worker-selector kind:auto] cell=CELL-TA-1'))).toHaveLength(1);
      expect(replaced).toContain('selected=hand');
      expect(replaced).toContain('human note: keep this line intact');
    } finally {
      supervisor.dispose();
    }
  });

  test('CLI runWorkSelectCli evaluates a cell and records evidence deterministically across seeds 1..5', async () => {
    const { policy } = loadWorkerSelectorPolicy();
    expect(policy).not.toBeNull();
    const tmp = mkdtempSync(join(tmpdir(), 'worker-selector-cli-'));
    try {
      const policyCopyPath = join(tmp, 'worker-selector.yaml');
      writeFileSync(policyCopyPath, readFileSync(workerSelectorPolicyPath(), 'utf8'));

      for (const seed of [1, 2, 3, 4, 5]) {
        const port = createMemoryEvidencePort([
          {
            id: `CLI-CELL-${seed}`,
            title: `Seed ${seed} reproducible verification`,
            status: 'yellow',
            dispatchKind: 'code',
            doneCriterion: 'all tests green',
            doneProof: { universe: 'test', command: 'bun test foo.test.ts' },
            nature: { isolationNeeded: true },
            updatedAt: '2026-12-02T10:00:00.000Z',
            updatedBy: 'TC',
          },
        ]);
        const exit = await runWorkSelectCli(`CLI-CELL-${seed}`, {
          version: '0.4.4',
          kind: 'auto',
          record: true,
          by: 'DSP',
          json: true,
          policyPath: policyCopyPath,
          evidencePort: port,
        });
        expect(exit).toBe(0);
        const item = port.getCell('0.4.4', `CLI-CELL-${seed}`)!;
        expect(item.evidence).toContain(`[worker-selector kind:auto] cell=CLI-CELL-${seed} selected=ta`);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
