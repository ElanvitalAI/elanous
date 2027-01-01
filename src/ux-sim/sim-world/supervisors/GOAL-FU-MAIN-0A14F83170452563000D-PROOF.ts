// GOAL-FU-MAIN-0A14F83170452563000D-PROOF — Verify feature-store history ordering, retry pinned FU-MAIN-0A14F83170452563000D, and harvest its open PR.
// Reviews landed commit e7b12570e4254f4e63c32ed23b8bfe54b7e67db4 (#51217, src/release-loop/feature-store.test.ts).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { listChecklist, type Checklist } from '../../../release-loop/checklist.js';
import * as featureStore from '../../../release-loop/feature-store.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-0A14F83170452563000D';
const file = 'src/release-loop/feature-store.test.ts';

function writeFixture(root: string, version: string): void {
  const data: Checklist = {
    version,
    released: '0.2.6',
    dev: '0.2.10-dev.1',
    items: [
      { id: 'L13e', title: '같은 제목', status: 'yellow', disposition: 'move', owner: 'OP', evidence: '#123', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'OP' },
      { id: `X${version}`, title: '화면', status: 'red', kind: 'screen', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'OP' },
    ],
    history: [{ at: '2026-10-01T00:00:00Z', by: 'OP', id: 'L13e', field: 'add', from: null, to: 'original', released: '0.2.6', dev: '0.2.10-dev.1' }],
  };
  const folder = join(root, 'release', version);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'checklist.json'), JSON.stringify(data));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-0A14F83170452563000D-PROOF',
    title: 'Verify feature-store history ordering, retry pinned FU-MAIN-0A14F83170452563000D, and harvest its open PR',
    async run(ctx) {
      const storeRoot = join(ctx.universeRoot, 'feature-store');
      mkdirSync(storeRoot, { recursive: true });
      setElanousConfigDir(storeRoot);
      let storeChecks: Record<string, boolean>;
      try {
        writeFixture(storeRoot, '0.2.9');
        writeFixture(storeRoot, '0.2.10');
        const historyVersions = featureStore.history('L13e').map((entry) => entry.version).sort();
        featureStore.retitle('L13e', '새 제목', 'OP');
        const retitled029 = listChecklist('0.2.9').items.find((item) => item.id === 'L13e')?.title;
        const retitled0210 = listChecklist('0.2.10').items.find((item) => item.id === 'L13e')?.title;

        let collisionRejected = false;
        try {
          featureStore.move('L13e', '0.2.9', '0.2.10', 'OP', '', '');
        } catch (err) {
          collisionRejected = err instanceof Error && err.message.includes('이미 있는 칸');
        }
        featureStore.remove('0.2.10', 'L13e', 'OP', '', '');
        const countBeforeMove = featureStore.history('L13e').length;
        featureStore.move('L13e', '0.2.9', '0.2.10', 'OP', '', '');
        const movedOut = listChecklist('0.2.9').items.find((item) => item.id === 'L13e') === undefined;
        const movedIn = listChecklist('0.2.10').items.find((item) => item.id === 'L13e');
        const tailFields = featureStore.history('L13e').slice(countBeforeMove).map((entry) => entry.field);

        storeChecks = {
          historyVersionsSorted: JSON.stringify(historyVersions) === JSON.stringify(['0.2.10', '0.2.9']),
          retitleAppliedToBoth: retitled029 === '새 제목' && retitled0210 === '새 제목',
          collisionRejected,
          movedOut,
          movedInPreserved: movedIn?.title === '새 제목' && movedIn?.status === 'yellow' && movedIn?.evidence === '#123' && movedIn?.disposition === 'move',
          moveAndWriterRecorded: JSON.stringify(tailFields) === JSON.stringify(['move', 'writer']),
        };
        ctx.recorder.event('feature-store.history-and-move', { storeChecks, historyVersions, tailFields });
      } finally {
        resetElanousConfigDir();
      }

      if (!Object.values(storeChecks).every(Boolean)) {
        return simWorldFailure('feature-store checks failed', JSON.stringify(storeChecks));
      }

      let batch = '';
      let views = 0;
      const world = rig(join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'), id, () => false, {
        readBatch: () => batch || null,
        prView: () => {
          views++;
          return { state: 'OPEN', branch: 'fleet/main-red-fu-main-0a14f83170452563000d', head: 'a'.repeat(40), isDraft: true, labels: ['elanous:fleet'], title: 'sim' };
        },
      });
      world.hosts = ['host-a', 'host-b'];
      let deps = world.d(new Date('2026-12-23T12:00:00Z'));
      const ledger = readLedger(deps);
      ledger.goals[id]!.files = [file];
      writeFileSync(join(world.dir, 'ledger.json'), JSON.stringify(ledger));

      const first = nodePlace(deps);
      batch = JSON.stringify({ envelopes: [{ id, state: 'failed', summary: 'ssh: connect to host host-a port 22: connection timed out' }] });
      const failed = nodeHarvest(deps);
      nodeAutopsy(deps);
      const requeued = readLedger(deps).goals[id];

      batch = '';
      deps = world.d(new Date('2026-12-23T12:01:00Z'));
      const retry = nodePlace(deps);
      const retryBatch = world.launches[1]?.batch;
      batch = JSON.stringify({ envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=51217 head=aaaaaaaaaaaa` }] });
      const openPr = deps.ports.prView(51217);
      const harvest = nodeHarvest(deps);
      const after = readLedger(deps);

      const conductorChecks = {
        firstPlaced: first.outcome === 'placed' && world.launches[0]?.host === 'host-a',
        failedRequeued: failed.outcome === 'failures' && requeued?.status === 'verified' && requeued?.cls === 'infra',
        pinnedRetry: JSON.stringify(requeued?.files) === JSON.stringify([file])
          && retry.outcome === 'placed'
          && world.launches[1]?.host === 'host-b'
          && JSON.stringify(world.launches[1]?.goals[0]?.files) === JSON.stringify([file]),
        harvestedOpenPr: harvest.outcome === 'ok'
          && JSON.stringify(harvest.queued) === '[51217]'
          && openPr?.state === 'OPEN'
          && views > 0
          && after.goals[id]?.status === 'done'
          && after.batches[retryBatch ?? '']?.outcomes?.[0]?.class === 'pr',
      };
      ctx.recorder.event('recovery.conductor', { conductorChecks, views });
      return Object.values(conductorChecks).every(Boolean)
        ? { ok: true }
        : simWorldFailure('recovery conductor mismatch', JSON.stringify(conductorChecks));
    },
  },
];
