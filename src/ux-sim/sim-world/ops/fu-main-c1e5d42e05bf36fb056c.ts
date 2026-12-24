import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { listChecklist, type Checklist } from '../../../release-loop/checklist.js';
import * as features from '../../../release-loop/feature-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { measureConductor } from './fu-main-c1e5d42e05bf36fb056c-conductor.js';

function writeFixture(configDir: string, version: string): void {
  const data: Checklist = {
    version,
    released: '0.2.6',
    dev: '0.2.10-dev.1',
    items: [
      { id: 'L13e', title: '같은 제목', status: 'yellow', disposition: 'move', owner: 'OP', evidence: '#123', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'OP' },
    ],
    history: [{ at: '2026-10-01T00:00:00Z', by: 'OP', id: 'L13e', field: 'add', from: null, to: 'original', released: '0.2.6', dev: '0.2.10-dev.1' }],
  };
  const folder = join(configDir, 'release', version);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'checklist.json'), JSON.stringify(data));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-C1E5D42E05BF36FB056C',
    title: 'Verify feature-store move preserves state, title, evidence, and carried writer history',
    async run(ctx) {
      const conductor = await measureConductor(ctx);
      if (!conductor.ok) return conductor;
      const configDir = join(ctx.universeRoot, 'config');
      setElanousConfigDir(configDir);
      try {
        writeFixture(configDir, '0.2.9');
        writeFixture(configDir, '0.2.10');
        features.importJson('0.2.9');
        features.importJson('0.2.10');

        const beforeFrom = listChecklist('0.2.9').items;
        const beforeTo = listChecklist('0.2.10').items;
        const beforeHistory = features.history('L13e');

        let conflictMessage = '';
        try {
          features.move('L13e', '0.2.9', '0.2.10', 'OP', '', '');
        } catch (err) {
          conflictMessage = err instanceof Error ? err.message : String(err);
        }
        if (conflictMessage !== '이미 있는 칸: L13e — 0.2.10 · 담당 OP · 같은 제목') {
          return simWorldFailure('conflict-error-mismatch', `expected conflict error, got ${JSON.stringify(conflictMessage)}`);
        }
        if (JSON.stringify(listChecklist('0.2.9').items) !== JSON.stringify(beforeFrom) ||
            JSON.stringify(listChecklist('0.2.10').items) !== JSON.stringify(beforeTo) ||
            JSON.stringify(features.history('L13e')) !== JSON.stringify(beforeHistory)) {
          return simWorldFailure('conflict-mutated-state', 'conflict move mutated checklist or history');
        }

        features.remove('0.2.10', 'L13e', 'OP', '', '');
        const count = features.history('L13e').length;
        features.move('L13e', '0.2.9', '0.2.10', 'OP', '', '');

        if (listChecklist('0.2.9').items.some((i) => i.id === 'L13e')) {
          return simWorldFailure('source-still-present', 'L13e still present in 0.2.9 after move');
        }
        const moved = listChecklist('0.2.10').items.find((i) => i.id === 'L13e');
        if (!moved || moved.title !== '같은 제목' || moved.status !== 'yellow' || moved.evidence !== '#123' || moved.disposition !== 'move') {
          return simWorldFailure('target-fields-mismatch', `unexpected target cell: ${JSON.stringify(moved)}`);
        }

        const delta = features.history('L13e').slice(count);
        if (delta.length !== 2 ||
            delta[0]?.version !== '0.2.10' || delta[0]?.field !== 'move' || delta[0]?.from !== '0.2.9' || delta[0]?.to !== '0.2.10' ||
            delta[1]?.version !== '0.2.10' || delta[1]?.field !== 'writer' || delta[1]?.to !== null || delta[1]?.reason !== 'carry writer from 0.2.9') {
          return simWorldFailure('history-delta-mismatch', `unexpected history delta: ${JSON.stringify(delta)}`);
        }

        ctx.recorder.event('feature-store.move.verified', { movedId: moved.id, deltaFields: delta.map((e) => e.field) });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2, costUsd: 0, timeMs: 1 });
        return { ok: true };
      } finally {
        resetElanousConfigDir();
      }
    },
  },
];
