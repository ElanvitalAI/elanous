import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { missingContractBlocks, parseGoalContract } from '../../../kit/goal-contract/index.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import * as store from '../../../release-loop/feature-store.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const V = '0.4.13';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });
  const root = mkdtempSync(join(tmpdir(), 'contractless-backfill-'));
  const configDir = join(root, 'config');
  const factsDir = join(root, 'facts');
  mkdirSync(configDir, { recursive: true });
  mkdirSync(factsDir, { recursive: true });

  try {

  const old = getElanousConfigDirOverride();
  try {
    setElanousConfigDir(configDir, 'programmatic');
    store.mutate(V, store.releasedVersion(), `${V}-dev.0`, (data) => {
      const at = '2026-12-10T00:00:00.000Z';
      data.items.push(
        {
          id: 'CL-RUNNABLE',
          title: 'Contractless code cell with runnable command',
          status: 'yellow',
          dispatchKind: 'code',
          priority: 'P0',
          doneCriterion: 'passes unit test · 완료 경계 증거 명령: bun test src/kit/cell-door/index.test.ts',
          updatedAt: at,
          updatedBy: 'sim',
        } as never,
        {
          id: 'CL-PR-TEST',
          title: 'Legacy contractless code cell with bound landed PR test',
          status: 'yellow',
          priority: 'P0',
          doneCriterion: 'landed PR proves it',
          updatedAt: at,
          updatedBy: 'sim',
        } as never,
        {
          id: 'CL-INCOMPLETE',
          title: 'Incomplete contract code cell with runnable command',
          status: 'yellow',
          dispatchKind: 'code',
          priority: 'P0',
          doneCriterion: '완료 경계 증거 명령: bun test src/kit/cell-door/index.test.ts',
          contract: {
            contract: 'goal-contract@1',
            core: [{ id: 'C1', claim: 'incomplete', security4: 'unknown', proof: { kind: 'test', ref: 'src/kit/cell-door/index.test.ts', status: 'exists' } }],
            edges: [],
          },
          updatedAt: at,
          updatedBy: 'sim',
        } as never,
        {
          id: 'CL-LEGACY-CARD',
          title: 'Legacy card with doneCriterion and doneProof',
          status: 'yellow',
          dispatchKind: 'code',
          priority: 'P0',
          doneCriterion: 'legacy requirement kept intact',
          doneProof: { universe: 'test', command: 'bun test src/kit/cell-door/index.test.ts' },
          updatedAt: at,
          updatedBy: 'sim',
        } as never,
        {
          id: 'CL-MISSING-CORE',
          title: 'Incomplete goal-contract@1 missing core with runnable command',
          status: 'yellow',
          dispatchKind: 'code',
          priority: 'P0',
          doneCriterion: '완료 경계 증거 명령: bun test src/kit/cell-door/index.test.ts',
          contract: {
            contract: 'goal-contract@1',
            core: [],
            sim: { device: 'supervisors', status: 'exists' },
            edges: [{ id: 'E-CUSTOM', case: 'custom edge preserved', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/CONTRACTLESS-CELLS-BACKFILL-0413', status: 'exists' } }],
            universe: [{ id: 'U-CUSTOM', universe: 'test', event: 'custom universe preserved', proof: { kind: 'synthetic', ref: 'bun test src/kit/cell-door/index.test.ts', status: 'exists' } }],
          },
          updatedAt: at,
          updatedBy: 'sim',
        } as never,
        {
          id: 'CL-NO-CMD',
          title: 'Contractless code cell without any runnable command',
          status: 'yellow',
          dispatchKind: 'code',
          priority: 'P0',
          doneCriterion: 'looks good manually',
          updatedAt: at,
          updatedBy: 'sim',
        } as never,
        {
          id: 'CL-OPS',
          title: 'Contractless ops cell (out of scope)',
          status: 'yellow',
          dispatchKind: 'ops',
          priority: 'P0',
          doneCriterion: 'manual ops check',
          updatedAt: at,
          updatedBy: 'sim',
        } as never,
        {
          id: 'CL-GREEN',
          title: 'Already green code cell without contract',
          status: 'green',
          dispatchKind: 'code',
          priority: 'P0',
          doneCriterion: 'already done',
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

  writeFileSync(join(factsDir, 'pr-facts.json'), JSON.stringify({
    '101': {
      facts: {
        pr: 101,
        merged: true,
        body: '칸: CL-PR-TEST',
        receipt: { focusedExit: 0, focusedList: ['src/kit/cell-door/index.test.ts'] },
      },
    },
  }));
  writeFileSync(join(factsDir, 'pr-meta.json'), JSON.stringify({
    '101': { title: 'fix CL-PR-TEST' },
  }));

  const exec = async () => {
    const r = await simCli(
      ['--config-dir', configDir, 'work', 'cell', 'proof-gaps', '--retarget', '--apply', '--version', V, '--facts-dir', factsDir, '--json'],
      { mode: 'spawn', allowPaths: [['work', 'cell', 'proof-gaps']] },
    );
    const line = r.stdout.trim().split('\n').reverse().find((l) => l.startsWith('{')) ?? 'null';
    return { code: r.exitCode, stderr: r.stderr, json: JSON.parse(line) };
  };

  const first = await exec();
  if (first.code !== 0 || !first.json?.backfill) return fail('first-run-failed', first);
  if (first.json.backfill.backfilled !== 5 || first.json.backfill.nonPlaceable !== 1) {
    return fail('first-run-counts', first.json.backfill);
  }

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

  const items = readItems();
  const byId = new Map(items.map((i) => [i.id, i]));
  for (const id of ['CL-RUNNABLE', 'CL-PR-TEST', 'CL-INCOMPLETE', 'CL-LEGACY-CARD', 'CL-MISSING-CORE']) {
    const item = byId.get(id);
    const parsed = item?.contract ? parseGoalContract(item.contract) : null;
    if (!parsed || !('value' in parsed) || missingContractBlocks(parsed.value).length > 0) {
      return fail(`missing-complete-contract-${id}`, item);
    }
  }
  const legacyItem = byId.get('CL-LEGACY-CARD');
  const legacyParsed = legacyItem?.contract ? parseGoalContract(legacyItem.contract) : null;
  if (!legacyParsed || !('value' in legacyParsed) || legacyParsed.value.core[0]?.claim !== 'legacy requirement kept intact' || legacyParsed.value.core[0]?.security4 !== 'none') {
    return fail('legacy-contract-not-preserved', legacyItem);
  }
  const missingCoreItem = byId.get('CL-MISSING-CORE');
  const missingCoreParsed = missingCoreItem?.contract ? parseGoalContract(missingCoreItem.contract) : null;
  if (!missingCoreParsed || !('value' in missingCoreParsed) || missingCoreItem?.disposition === 'block' || missingCoreParsed.value.core[0]?.proof.ref !== 'src/kit/cell-door/index.test.ts' || missingCoreParsed.value.edges[0]?.id !== 'E-CUSTOM' || missingCoreParsed.value.universe?.[0]?.id !== 'U-CUSTOM') {
    return fail('missing-core-not-recovered', missingCoreItem);
  }
  const noCmd = byId.get('CL-NO-CMD');
  if (noCmd?.disposition !== 'block' || noCmd?.contract) return fail('expected-non-placeable-CL-NO-CMD', noCmd);
  const ops = byId.get('CL-OPS');
  if (ops?.disposition === 'block' || ops?.contract) return fail('non-code-cell-should-stay-untouched', ops);
  const green = byId.get('CL-GREEN');
  if (green?.disposition === 'block' || green?.contract) return fail('green-cell-should-stay-untouched', green);

  // Idempotency: second run writes nothing more.
  const second = await exec();
  if (second.code !== 0 || second.json?.backfill?.backfilled !== 0 || second.json?.backfill?.nonPlaceable !== 0 || second.json?.backfill?.alreadyNonPlaceable !== 1) {
    return fail('second-run-not-idempotent', second);
  }

  ctx.recorder.event('contractless-backfill', first.json.backfill);
  return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'CONTRACTLESS-CELLS-BACKFILL-0413',
  title: 'Yellow code cells without a complete goal-contract@1 either get one or are marked non-placeable',
  run,
}];
