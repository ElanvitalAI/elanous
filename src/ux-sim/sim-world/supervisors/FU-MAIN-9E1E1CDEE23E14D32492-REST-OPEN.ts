import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gateReceiptChangedFileImpact } from '../../../../scripts/release-loop/gate-runtime.js';
import { planGateReceiptRadius, type GateShardReceipt } from '../../../../scripts/release-loop/gate-shard-dispatch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-9E1E1CDEE23E14D32492-REST-OPEN';
const prior = 'a'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'A non-TypeScript runtime change invalidates every recorded gate shard',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'cut-radius-'));
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
      git('init', '-q');
      writeFileSync(join(dir, 'package.json'), '{"name":"before"}\n');
      git('add', 'package.json');
      git('-c', 'user.name=Simulation', '-c', 'user.email=simulation@example.test', 'commit', '-qm', 'fixture before');
      const before = git('rev-parse', 'HEAD').toString().trim();
      writeFileSync(join(dir, 'package.json'), '{"name":"after"}\n');
      git('add', 'package.json');
      git('-c', 'user.name=Simulation', '-c', 'user.email=simulation@example.test', 'commit', '-qm', 'fixture after');

      const after = git('rev-parse', 'HEAD').toString().trim();
      const roster = JSON.parse(readFileSync(new URL('../../../../scenarios/ux-sim/fixtures/release-cut-0306-shards.json', import.meta.url), 'utf8')) as { shards: Array<{ id: string; files: string[] }> };
      const files = roster.shards.flatMap(shard => shard.files);
      const unique = [...new Set(files)].sort();
      if (roster.shards.length !== 81 || files.length !== 6608 || unique.length !== 6608)
        return simWorldFailure('invalid-roster', `shards=${roster.shards.length} files=${files.length} unique=${unique.length}`);
      const impact = gateReceiptChangedFileImpact(dir, before, after, unique);
      const receipts = roster.shards.map(shard => ({ ...shard, status: 'complete', head40: prior })) as GateShardReceipt[];
      const plan = planGateReceiptRadius({ receipts, tests: unique, selectedFiles: impact.files, priorCommit: prior });
      const plannedFiles = plan?.shards.flatMap(shard => shard.files) ?? [];
      const unreadable = gateReceiptChangedFileImpact(dir, 'f'.repeat(40), after, unique);
      const duplicate = planGateReceiptRadius({ receipts: [...receipts, receipts[0]!], tests: unique, selectedFiles: impact.files, priorCommit: prior });
      const unchanged = gateReceiptChangedFileImpact(dir, after, after, unique);
      const observed = {
        reason: impact.fullRerun,
        selected: impact.files.length,
        invalidated: plan?.invalidatedShardIds.length,
        unchanged: plan?.unchangedShardIds.length,
        planned: plannedFiles.length,
        uniquePlanned: new Set(plannedFiles).size,
        sameFiles: JSON.stringify([...plannedFiles].sort()) === JSON.stringify(unique),
        unreadableClosed: unreadable.fullRerun?.startsWith('changed-file-diff-unreadable:') === true && unreadable.files.length === 6608,
        duplicateRejected: duplicate === null,
        unchangedSelected: unchanged.files.length,
      };
      ctx.recorder.event('cut-radius', observed);
      if (JSON.stringify(observed) !== JSON.stringify({ reason: 'changed-runtime-environment-input', selected: 6608, invalidated: 81, unchanged: 0, planned: 6608, uniquePlanned: 6608, sameFiles: true, unreadableClosed: true, duplicateRejected: true, unchangedSelected: 0 }))
        return simWorldFailure('unexpected-cut-radius', JSON.stringify(observed));
      return { ok: true, reason: 'All 81 shards and 6,608 distinct tests are selected; unreadable diffs and duplicate receipts fail closed.' };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
