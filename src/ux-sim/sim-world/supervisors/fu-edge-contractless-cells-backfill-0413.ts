// FU-EDGE-CONTRACTLESS-CELLS-BACKFILL-0413 — backfillContractlessCell preserves parseable legacy contract core, edges, and universe on --apply
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { missingContractBlocks, parseGoalContract } from '../../../kit/goal-contract/index.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import * as store from '../../../release-loop/feature-store.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const V = '0.4.13';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({
    ok: false,
    reason,
    diff: JSON.stringify(data),
  });

  const root = join(ctx.universeRoot, 'fu-edge-contractless-backfill');
  const configDir = join(root, 'config');
  const factsDir = join(root, 'facts');
  mkdirSync(configDir, { recursive: true });
  mkdirSync(factsDir, { recursive: true });

  const readItems = () => {
    const prev = getElanousConfigDirOverride();
    try {
      setElanousConfigDir(configDir, 'programmatic');
      return listChecklist(V).items;
    } finally {
      resetElanousConfigDir();
      if (prev) setElanousConfigDir(prev, 'programmatic');
    }
  };

  try {
    const old = getElanousConfigDirOverride();
    try {
      setElanousConfigDir(configDir, 'programmatic');
      store.mutate(V, store.releasedVersion(), `${V}-dev.0`, (data) => {
        const at = '2026-12-10T00:00:00.000Z';
        data.items.push(
          {
            id: 'FU-PARSEABLE-LEGACY',
            title: 'Parseable legacy goal-contract@1 missing sim block',
            status: 'yellow',
            dispatchKind: 'code',
            priority: 'P1',
            doneCriterion: 'fallback criterion that must not replace existing core claim · 완료 경계 증거 명령: bun test src/kit/cell-door/index.test.ts',
            contract: {
              contract: 'goal-contract@1',
              goal: 'LEGACY-GOAL-ID',
              core: [
                {
                  id: 'C-ORIG-1',
                  claim: 'Preserve original legacy requirement 1',
                  security4: 'none',
                  proof: { kind: 'test', ref: 'src/kit/cell-door/index.test.ts', status: 'exists' },
                },
              ],
              edges: [
                {
                  id: 'E-ORIG-1',
                  case: 'Preserve original legacy edge case',
                  expect: 'pinned',
                  proof: { kind: 'sim', ref: 'supervisors/CONTRACTLESS-CELLS-BACKFILL-0413', status: 'exists' },
                },
              ],
              universe: [
                {
                  id: 'U-ORIG-1',
                  universe: 'test',
                  event: 'Preserve original legacy universe event',
                  proof: { kind: 'synthetic', ref: 'bun test src/kit/cell-door/index.test.ts', status: 'exists' },
                },
              ],
            },
            updatedAt: at,
            updatedBy: 'sim',
          } as never,
          {
            id: 'FU-LEGACY-CARD',
            title: 'Legacy card with doneCriterion and doneProof',
            status: 'yellow',
            dispatchKind: 'code',
            priority: 'P1',
            doneCriterion: 'Legacy card requirement preserved',
            doneProof: { universe: 'test', command: 'bun test src/kit/cell-door/index.test.ts' },
            updatedAt: at,
            updatedBy: 'sim',
          } as never,
        );
        return true;
      });
    } finally {
      resetElanousConfigDir();
      if (old) setElanousConfigDir(old, 'programmatic');
    }

    writeFileSync(join(factsDir, 'pr-facts.json'), JSON.stringify({}));
    writeFileSync(join(factsDir, 'pr-meta.json'), JSON.stringify({}));

    // Verify BEFORE saving with --apply.
    const beforeItems = new Map(readItems().map((i) => [i.id, i]));
    const beforeLegacy = beforeItems.get('FU-PARSEABLE-LEGACY');
    const beforeParsed = beforeLegacy?.contract ? parseGoalContract(beforeLegacy.contract) : null;
    if (
      !beforeParsed ||
      !('value' in beforeParsed) ||
      beforeParsed.incomplete?.join(',') !== 'sim' ||
      beforeParsed.value.core[0]?.id !== 'C-ORIG-1' ||
      beforeParsed.value.edges[0]?.id !== 'E-ORIG-1' ||
      beforeParsed.value.universe?.[0]?.id !== 'U-ORIG-1'
    ) {
      return fail('before-save-legacy-contract-invalid', beforeLegacy);
    }

    const exec = async () => {
      const r = await simCli(
        ['--config-dir', configDir, 'work', 'cell', 'proof-gaps', '--retarget', '--apply', '--version', V, '--facts-dir', factsDir, '--json'],
        { mode: 'spawn', stateRoot: configDir, allowPaths: [['work', 'cell', 'proof-gaps']] },
      );
      const line = r.stdout.trim().split('\n').reverse().find((l) => l.startsWith('{')) ?? 'null';
      return { code: r.exitCode, stderr: r.stderr, json: JSON.parse(line) };
    };

    const applied = await exec();
    if (applied.code !== 0 || !applied.json?.backfill) {
      return fail('cli-apply-failed', applied);
    }
    if (applied.json.backfill.backfilled !== 2 || applied.json.backfill.nonPlaceable !== 0) {
      return fail('unexpected-backfill-counts', applied.json.backfill);
    }

    // Verify AFTER saving with --apply: all existing core, edges, universe, and goal are preserved.
    const afterItems = new Map(readItems().map((i) => [i.id, i]));
    const afterLegacy = afterItems.get('FU-PARSEABLE-LEGACY');
    const afterParsed = afterLegacy?.contract ? parseGoalContract(afterLegacy.contract) : null;
    if (!afterParsed || !('value' in afterParsed) || missingContractBlocks(afterParsed.value).length > 0) {
      return fail('after-save-incomplete-contract', afterLegacy);
    }
    const c = afterParsed.value;
    if (c.goal !== 'LEGACY-GOAL-ID') {
      return fail('goal-id-discarded', c);
    }
    if (
      c.core.length !== 1 ||
      c.core[0]?.id !== 'C-ORIG-1' ||
      c.core[0]?.claim !== 'Preserve original legacy requirement 1' ||
      c.core[0]?.security4 !== 'none' ||
      c.core[0]?.proof.kind !== 'test' ||
      c.core[0]?.proof.ref !== 'src/kit/cell-door/index.test.ts'
    ) {
      return fail('core-discarded-or-overwritten', c.core);
    }
    if (
      c.edges.length !== 1 ||
      c.edges[0]?.id !== 'E-ORIG-1' ||
      c.edges[0]?.case !== 'Preserve original legacy edge case' ||
      c.edges[0]?.expect !== 'pinned' ||
      c.edges[0]?.proof.kind !== 'sim' ||
      c.edges[0]?.proof.ref !== 'supervisors/CONTRACTLESS-CELLS-BACKFILL-0413'
    ) {
      return fail('edges-discarded-or-overwritten', c.edges);
    }
    if (
      !c.universe ||
      c.universe.length !== 1 ||
      c.universe[0]?.id !== 'U-ORIG-1' ||
      c.universe[0]?.universe !== 'test' ||
      c.universe[0]?.event !== 'Preserve original legacy universe event' ||
      c.universe[0]?.proof.kind !== 'synthetic' ||
      c.universe[0]?.proof.ref !== 'bun test src/kit/cell-door/index.test.ts'
    ) {
      return fail('universe-discarded-or-overwritten', c.universe);
    }

    const afterCard = afterItems.get('FU-LEGACY-CARD');
    const afterCardParsed = afterCard?.contract ? parseGoalContract(afterCard.contract) : null;
    if (
      !afterCardParsed ||
      !('value' in afterCardParsed) ||
      missingContractBlocks(afterCardParsed.value).length > 0 ||
      afterCardParsed.value.core[0]?.claim !== 'Legacy card requirement preserved' ||
      afterCardParsed.value.core[0]?.proof.ref !== 'src/kit/cell-door/index.test.ts'
    ) {
      return fail('legacy-card-not-preserved', afterCard);
    }

    // Idempotency: a second --apply writes nothing more.
    const repeat = await exec();
    if (repeat.code !== 0 || repeat.json?.backfill?.backfilled !== 0 || repeat.json?.backfill?.nonPlaceable !== 0) {
      return fail('second-run-not-idempotent', repeat);
    }

    ctx.recorder.event('fu-edge-contractless-backfill', applied.json.backfill);
    ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2 });
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-EDGE-CONTRACTLESS-CELLS-BACKFILL-0413',
    title: 'backfillContractlessCell preserves parseable legacy contract core, edges, and universe on --apply',
    run,
  },
];
