// FAILURE-INBOX-ONE-CELL-PER-CAUSE — One open failure row and one FU-RECOVERY cell per cause, not per batch or worker
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures, submitFailure, sweepFailures, type Helpers } from '../../../kit/failure-inbox/index.js';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import {
  loadFleetConductorPolicy,
  nodePlace,
  readLedger,
  type ConductorDeps,
  type ConductorPorts,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import type { ChecklistAddInput } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAILURE-INBOX-ONE-CELL-PER-CAUSE',
    title: 'One open failure row and one FU-RECOVERY cell per cause, not per batch or worker',
    async run(ctx) {
      const sceneDir = join(ctx.universeRoot, `one-cell-s${ctx.seed}-${ctx.engine}`);
      const root = join(sceneDir, 'inbox');
      const serversRoot = join(sceneDir, 'servers-inbox');
      const conductorDirOf = (stateRoot: string) =>
        loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', stateRoot);
      const now = Date.parse('2026-12-25T00:00:00Z') + ctx.seed * 10_000;

      const initInbox = (stateRoot: string) => {
        const dir = conductorDirOf(stateRoot);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
        writeFileSync(
          join(dir, 'execution.json'),
          JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }),
        );
        return dir;
      };

      const makeHelpers = (registered: ChecklistAddInput[]): Helpers => ({
        brain: async () => 'P0 surgery STRUCTURAL',
        register: (_version, cell) => { registered.push(cell); },
      });

      const placeWaiting = (stateRoot: string, atMs: number, hosts: string[]) => {
        const basePolicy = loadFleetConductorPolicy();
        const ports = {
          ...liveGoalFactPorts(stateRoot),
          customerNames: () => [],
          openRepairs: () => [],
          cellBodies: () => new Map(),
          boardSet: () => true,
          preemptible: () => false,
          accountPin: () => ({ account: null, why: 'sim' }),
          hosts: () => hosts,
          readBatch: () => null,
          prView: () => null,
          mail: () => false,
          launch: () => ({ ok: true, detail: 'sim' }),
        } as unknown as ConductorPorts;
        nodePlace({
          now: new Date(atMs),
          dir: conductorDirOf(stateRoot),
          runId: `sim-s${ctx.seed}-${atMs}`,
          policy: { ...basePolicy, yield: { ...basePolicy.yield, explorationShare: 0, subagentShare: 0 } },
          ports,
        } as ConductorDeps);
      };

      const fail = (reason: string) => {
        ctx.recorder.event('failure-inbox-one-cell-per-cause', { ok: false, reason });
        return simWorldFailure(reason, reason);
      };

      try {
        const conductorDir = initInbox(root);
        const registered: ChecklistAddInput[] = [];
        const helpers = makeHelpers(registered);

        // U1 / C1: Three "Body capsule: lost" across batches + three "Body hand-tab: failed" across workers.
        // Sweep and place after the first report so each cause has an active FU-RECOVERY repair, then feed two more
        // batches/workers: with #50474 they fold at intake into the same row (count=3, latest evidence, 1 cell each);
        // without #50474 they open separate rows and extra FU-RECOVERY cells.
        const batches = ['fc-202612071455-6244', 'fc-202612071455-4248', 'fc-202612080005-2348'];
        const workers = ['worker-p83085123', 'worker-p9ad48b35', 'worker-p742d5823'];
        for (let i = 0; i < batches.length; i++) {
          const b = batches[i]!;
          const w = workers[i]!;
          await submitFailure('Body capsule: lost', { ref: `batch:${b}`, by: 'RUN-DOCTOR', evidence: b }, root, now + i * 20);
          await submitFailure('Body hand-tab: failed', { ref: `worker:${w}`, by: 'RUN-DOCTOR', evidence: w }, root, now + i * 20 + 1);
          await sweepFailures(root, now + i * 20 + 10, helpers);
          if (i === 0) placeWaiting(root, now + i * 20 + 15, ['pad-1', 'pad-2']);
        }

        const openAfterU1 = failures(root).filter(r => r.closed === undefined);
        if (openAfterU1.length !== 2) {
          return fail(`U1: expected 2 open failure rows (one per cause), got ${openAfterU1.length}`);
        }

        const capsuleRow = openAfterU1.find(r => r.line === 'Body capsule: lost');
        if (!capsuleRow) return fail('U1: missing open row for Body capsule: lost');
        if (capsuleRow.count !== 3) return fail(`U1: Body capsule: lost count must be 3, got ${capsuleRow.count}`);
        if (capsuleRow.evidence !== 'fc-202612080005-2348') {
          return fail(`U1: Body capsule: lost must keep latest batch evidence, got ${capsuleRow.evidence}`);
        }
        if (capsuleRow.cell !== 'FU-RECOVERY-' + capsuleRow.id) {
          return fail(`U1: Body capsule: lost must link to one FU-RECOVERY cell, got ${capsuleRow.cell}`);
        }

        const handTabRow = openAfterU1.find(r => r.line === 'Body hand-tab: failed');
        if (!handTabRow) return fail('U1: missing open row for Body hand-tab: failed');
        if (handTabRow.count !== 3) return fail(`U1: Body hand-tab: failed count must be 3, got ${handTabRow.count}`);
        if (handTabRow.evidence !== 'worker-p742d5823') {
          return fail(`U1: Body hand-tab: failed must keep latest worker evidence, got ${handTabRow.evidence}`);
        }
        if (handTabRow.cell !== 'FU-RECOVERY-' + handTabRow.id) {
          return fail(`U1: Body hand-tab: failed must link to one FU-RECOVERY cell, got ${handTabRow.cell}`);
        }

        if (capsuleRow.id === handTabRow.id) return fail('C1: different lines must remain separate');
        const u1Cells = registered.map(c => c.id).sort();
        const expectedU1Cells = ['FU-RECOVERY-' + capsuleRow.id, 'FU-RECOVERY-' + handTabRow.id].sort();
        if (u1Cells.length !== 2 || u1Cells[0] !== expectedU1Cells[0] || u1Cells[1] !== expectedU1Cells[1]) {
          return fail(`C1: expected 2 FU-RECOVERY cells after U1 sweep, got ${u1Cells.length}`);
        }

        // E1 (part A): Server ref vs batch ref (same line), different failure types, and distinct messages in the
        // same batch family ("Body capsule: refused", "Body capsule: lost after OOM kill") stay separate (count=1).
        await submitFailure('Body capsule: lost', { ref: 'server-alpha', by: 'RUN-DOCTOR', evidence: 'server-alpha' }, root, now + 200);
        await submitFailure('Batch runner: stalled', { kind: 'other', ref: 'batch:fc-kind-1', by: 'RUN-DOCTOR', evidence: 'kind-other' }, root, now + 201);
        await submitFailure('Batch runner: stalled', { kind: 'loop', ref: 'batch:fc-kind-2', by: 'RUN-DOCTOR', evidence: 'kind-loop' }, root, now + 202);
        await submitFailure('Body capsule: refused', { ref: 'batch:fc-refused', by: 'RUN-DOCTOR', evidence: 'fc-refused' }, root, now + 203);
        await submitFailure('Body capsule: lost after OOM kill', { ref: 'batch:fc-oom', by: 'RUN-DOCTOR', evidence: 'fc-oom' }, root, now + 204);

        await sweepFailures(root, now + 250, helpers);

        const openAfterE1 = failures(root).filter(r => r.closed === undefined);
        if (openAfterE1.length !== 7) {
          return fail(`E1: expected 7 open failure rows in main inbox (2 folded + 5 distinct), got ${openAfterE1.length}`);
        }

        const serverInMain = openAfterE1.find(r => r.ref === 'server-alpha' && r.line === 'Body capsule: lost');
        const kindOther = openAfterE1.find(r => r.line === 'Batch runner: stalled' && r.kind === 'other');
        const kindLoop = openAfterE1.find(r => r.line === 'Batch runner: stalled' && r.kind === 'loop');
        const refusedRow = openAfterE1.find(r => r.line === 'Body capsule: refused');
        const oomRow = openAfterE1.find(r => r.line === 'Body capsule: lost after OOM kill');

        const mainEdgeRows = [serverInMain, kindOther, kindLoop, refusedRow, oomRow];
        for (const row of mainEdgeRows) {
          if (!row) return fail('E1: expected distinct open failure row in main inbox');
          if (row.count !== 1) return fail(`E1: ${row.line} (${row.ref}) must have count=1, got ${row.count}`);
          if (row.cell !== 'FU-RECOVERY-' + row.id) {
            return fail(`E1: ${row.line} (${row.ref}) must have its own FU-RECOVERY cell`);
          }
        }
        if (new Set(mainEdgeRows.map(r => r!.id)).size !== 5) {
          return fail('E1: all 5 main inbox edge rows must have distinct IDs');
        }
        const mainCellIds = registered.map(c => c.id);
        if (mainCellIds.length !== 7 || new Set(mainCellIds).size !== 7) {
          return fail(`E1: expected 7 unique FU-RECOVERY cells in main inbox, got ${mainCellIds.length}`);
        }
        const mainGoals = readLedger({ dir: conductorDir }).goals;
        for (const row of openAfterE1) {
          if (!mainGoals['FU-RECOVERY-' + row.id]) {
            return fail(`expected ledger goal FU-RECOVERY-${row.id}`);
          }
        }

        // E1 (part B): Two distinct servers with the exact same "Body capsule: lost" line keep separate open rows
        // and separate FU-RECOVERY cells (count=1 each) once the first server's repair is placed.
        const serversConductorDir = initInbox(serversRoot);
        const serverRegistered: ChecklistAddInput[] = [];
        const serverHelpers = makeHelpers(serverRegistered);

        await submitFailure('Body capsule: lost', { ref: 'server-alpha', by: 'RUN-DOCTOR', evidence: 'server-alpha' }, serversRoot, now + 300);
        await sweepFailures(serversRoot, now + 310, serverHelpers);
        placeWaiting(serversRoot, now + 315, ['pad-alpha']);

        await submitFailure('Body capsule: lost', { ref: 'server-beta', by: 'RUN-DOCTOR', evidence: 'server-beta' }, serversRoot, now + 320);
        await sweepFailures(serversRoot, now + 330, serverHelpers);

        const openServers = failures(serversRoot).filter(r => r.closed === undefined);
        if (openServers.length !== 2) {
          return fail(`E1: expected 2 open failure rows for distinct servers, got ${openServers.length}`);
        }
        const serverAlpha = openServers.find(r => r.ref === 'server-alpha' && r.line === 'Body capsule: lost');
        const serverBeta = openServers.find(r => r.ref === 'server-beta' && r.line === 'Body capsule: lost');
        for (const row of [serverAlpha, serverBeta]) {
          if (!row) return fail('E1: missing distinct server row');
          if (row.count !== 1) return fail(`E1: server row ${row.ref} must have count=1, got ${row.count}`);
          if (row.cell !== 'FU-RECOVERY-' + row.id) {
            return fail(`E1: server row ${row.ref} must have its own FU-RECOVERY cell`);
          }
        }
        if (serverAlpha!.id === serverBeta!.id) {
          return fail('E1: distinct servers must not share a failure row ID');
        }
        const serverCellIds = serverRegistered.map(c => c.id);
        if (serverCellIds.length !== 2 || new Set(serverCellIds).size !== 2) {
          return fail(`E1: expected 2 unique FU-RECOVERY cells for distinct servers, got ${serverCellIds.length}`);
        }
        const serverGoals = readLedger({ dir: serversConductorDir }).goals;
        for (const row of openServers) {
          if (!serverGoals['FU-RECOVERY-' + row.id]) {
            return fail(`expected ledger goal FU-RECOVERY-${row.id}`);
          }
        }

        // Same exact ref and reporter must not trigger the legacy fallback for different lines.
        const collisionRoot = join(sceneDir, 'same-ref-inbox');
        initInbox(collisionRoot);
        const collisionCells: ChecklistAddInput[] = [];
        for (const [i, line] of ['Body capsule: lost', 'Body capsule: refused', 'Body capsule: lost after OOM kill'].entries()) {
          await submitFailure(line, { ref: 'batch:same', by: 'RUN-DOCTOR', evidence: 'batch:same' }, collisionRoot, now + 400 + i);
        }
        await sweepFailures(collisionRoot, now + 410, makeHelpers(collisionCells));
        const collisions = failures(collisionRoot).filter(r => r.closed === undefined);
        if (collisions.length !== 3) return fail(`same ref: expected 3 open rows, got ${collisions.length}`);
        for (const line of ['Body capsule: lost', 'Body capsule: refused', 'Body capsule: lost after OOM kill']) {
          const row = collisions.find(r => r.line === line);
          if (!row || row.count !== 1 || row.cell !== 'FU-RECOVERY-' + row.id) return fail(`same ref: missing independent row and cell for ${line}: ${JSON.stringify(row)}`);
        }
        if (collisionCells.length !== 3 || new Set(collisionCells.map(c => c.id)).size !== 3) return fail('same ref: expected 3 distinct registered cells');

        ctx.recorder.event('failure-inbox-one-cell-per-cause', {
          ok: true,
          mainOpenRows: openAfterE1.length,
          mainCells: mainCellIds.length,
          serverOpenRows: openServers.length,
          serverCells: serverCellIds.length,
          capsuleCount: capsuleRow.count,
          handTabCount: handTabRow.count,
        });
        ctx.recorder.event('simkit.metric', { tasks: 9, completed: 9, hints: 0, calls: 9 });
        return { ok: true };
      } finally {
        rmSync(sceneDir, { recursive: true, force: true });
      }
    },
  },
];
