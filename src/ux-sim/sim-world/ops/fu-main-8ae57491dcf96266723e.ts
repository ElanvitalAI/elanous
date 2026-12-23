// FU-MAIN-8AE57491DCF96266723E — legacyVersions sorts semver ascending so history returns 0.2.9 before 0.2.10
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { listChecklist, type Checklist } from '../../../release-loop/checklist.js';
import * as features from '../../../release-loop/feature-store.js';
import type { SimWorldScenario } from '../types.js';

function writeFixture(root: string, version: string): void {
  const data: Checklist = {
    version,
    released: '0.2.6',
    dev: '0.2.10-dev.1',
    items: [
      {
        id: 'L13e',
        title: 'Original Title',
        status: 'yellow',
        disposition: 'move',
        owner: 'OP',
        evidence: '#123',
        updatedAt: '2026-10-01T00:00:00Z',
        updatedBy: 'OP',
      },
    ],
    history: [
      {
        at: '2026-10-01T00:00:00Z',
        by: 'OP',
        id: 'L13e',
        field: 'add',
        from: null,
        to: 'original',
        released: '0.2.6',
        dev: '0.2.10-dev.1',
      },
    ],
  };
  const folder = join(root, 'release', version);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'checklist.json'), JSON.stringify(data));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-8AE57491DCF96266723E',
    title: 'legacyVersions sorts semver ascending so history returns 0.2.9 before 0.2.10',
    async run(ctx) {
      const ledgerRoot = join(ctx.universeRoot, 'ledger');
      mkdirSync(ledgerRoot, { recursive: true });
      writeFixture(ledgerRoot, '0.2.10');
      writeFixture(ledgerRoot, '0.2.9');

      setElanousConfigDir(ledgerRoot);
      let versions: string[] = [];
      let title029: string | undefined;
      let title0210: string | undefined;
      try {
        versions = features.history('L13e').map((entry) => entry.version);
        features.retitle('L13e', 'New Title', 'OP');
        title029 = listChecklist('0.2.9').items[0]?.title;
        title0210 = listChecklist('0.2.10').items[0]?.title;
      } finally {
        resetElanousConfigDir();
      }

      const checks = [
        {
          name: 'history-semver-order',
          ok: versions.length === 2 && versions[0] === '0.2.9' && versions[1] === '0.2.10',
          detail: versions,
          reason: `expected history versions ['0.2.9', '0.2.10'], got ${JSON.stringify(versions)}`,
        },
        {
          name: 'retitle-unifies-unvisited-boards',
          ok: title029 === 'New Title' && title0210 === 'New Title',
          detail: { title029, title0210 },
          reason: `expected both boards retitled to 'New Title', got ${JSON.stringify({ title029, title0210 })}`,
        },
      ];

      for (const check of checks) ctx.recorder.event('fu-main-8ae57491dcf96266723e.check', check);
      ctx.recorder.event('simkit.metric', {
        checks: checks.length,
        passed: checks.filter((c) => c.ok).length,
      });

      const failed = checks.find((check) => !check.ok);
      return failed
        ? { ok: false, reason: failed.reason, diff: `${failed.reason}: ${JSON.stringify(failed.detail)}` }
        : { ok: true };
    },
  },
];
