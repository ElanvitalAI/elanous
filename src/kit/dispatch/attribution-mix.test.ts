// kit/dispatch/attribution-mix — HAND-MIX-FROM-ATTRIBUTION (HAND-CONTRACT §9 · §13).
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadClaudeHandsPolicy } from '../claude-hands/index.js';
import { lintPack } from '../resource-facts/llm-accounts.js';
import {
  buildHandDifficultyTable, collectGitAttribution, computeMixWeights, formatHandDifficultyMarkdown,
  parseCommitFingerprint, renderUpdatedDispatchYaml, UNATTRIBUTED_KIND, type AttributionRecord,
} from './attribution-mix.js';
import { dispatchPolicyPath, lintDispatch, loadDispatchPolicy, pickWorkerByMix } from './index.js';
import { llmPackView } from '../resource-facts/llm-pack.js';

const REPO = resolve(import.meta.dir, '../../..');
const LOCAL = 'sim-hq';

function shippedPolicy() {
  const { policy, errors } = loadDispatchPolicy();
  expect(errors).toEqual([]);
  return policy!;
}

describe('parseCommitFingerprint', () => {
  test('parses LAND-AUTHOR-ATTRIBUTION trailers and normalizes codex-cli → codex', () => {
    const fp = parseCommitFingerprint(
      'feat(els): stabilize pane reconnect (ELS-RECONNECT) (#41101)',
      '칸: ELS-RECONNECT\nSeat: HAND-07\nRuntime: codex-cli\nModel: provider-x/model-a\nRun: run-99\nHost: sim-remote\n',
    );
    expect(fp).toEqual({
      pr: 41101,
      cellId: 'ELS-RECONNECT',
      seat: 'HAND-07',
      runtime: 'codex',
      model: 'provider-x/model-a',
      run: 'run-99',
      host: 'sim-remote',
      isRevert: false,
      revertedPr: null,
    });
  });

  test('parses legacy 작성:/Co-Authored-By and Revert commits', () => {
    const legacy = parseCommitFingerprint('fix(docs): clarify guide (#41102)', '작성: HAND-03\nCo-Authored-By: Claude <noreply@anthropic.com>\n');
    expect(legacy).toMatchObject({ pr: 41102, seat: 'HAND-03', runtime: 'claude-code', isRevert: false });
    const rev = parseCommitFingerprint('Revert "feat(els): stabilize pane reconnect (#41101)" (#41109)', 'This reverts commit abc1234.\n');
    expect(rev).toMatchObject({ pr: 41109, isRevert: true, revertedPr: 41101 });
  });
});

describe('buildHandDifficultyTable & computeMixWeights', () => {
  test('computes land rate · revert rate · review finding rate · shifts weights toward stronger hands while keeping easy claude-free', () => {
    const p = shippedPolicy();
    const records: AttributionRecord[] = [];
    // hard: claude-hand 5/5 clean (score 1.00) · hand-tab 4/5 with 1 revert + 2 findings · remote-hand 2/5 with 1 revert
    for (let i = 0; i < 5; i++) {
      records.push({ pr: 100 + i, cellId: 'HARD-A', paths: ['src/els/server.ts'], runtime: 'claude-code', host: LOCAL, landed: true, reverted: false, reviewFindings: 0 });
    }
    for (let i = 0; i < 5; i++) {
      records.push({ pr: 200 + i, cellId: 'HARD-B', paths: ['src/els/server.ts'], runtime: 'eln', host: LOCAL, landed: i < 4, reverted: i === 0, reviewFindings: i < 2 ? 1 : 0 });
    }
    for (let i = 0; i < 5; i++) {
      records.push({ pr: 300 + i, cellId: 'HARD-C', paths: ['src/els/server.ts'], runtime: 'codex', host: 'sim-remote', landed: i < 2, reverted: i === 0, reviewFindings: 1 });
    }
    // easy: hand-tab 4/4 clean · remote-hand 4/4 with 1 revert · unattributed 2 rows
    for (let i = 0; i < 4; i++) {
      records.push({ pr: 400 + i, cellId: 'EASY-A', paths: ['docs/a.md'], runtime: 'eln', host: LOCAL, landed: true, reverted: false, reviewFindings: 0 });
      records.push({ pr: 500 + i, cellId: 'EASY-B', paths: ['docs/b.md'], runtime: 'codex', host: 'sim-remote', landed: true, reverted: i === 0, reviewFindings: 0 });
    }
    records.push({ pr: 601, cellId: 'EASY-U', paths: ['docs/c.md'], runtime: null, host: null, landed: true, reverted: false, reviewFindings: 0 });

    const table = buildHandDifficultyTable(records, p, { localHost: LOCAL });
    expect(table.totalRecords).toBe(24);
    expect(table.attributedRecords).toBe(23);
    expect(table.unattributedRecords).toBe(1);
    expect(table.byTier.easy[UNATTRIBUTED_KIND]?.total).toBe(1);
    expect(table.byTier.hard['claude-hand']).toMatchObject({ total: 5, landed: 5, reverted: 0, landRate: 1, revertRate: 0, effectiveScore: 1 });
    expect(table.byTier.hard['hand-tab']).toMatchObject({ total: 5, landed: 4, reverted: 1, reviewFindings: 2, landRate: 0.8, revertRate: 0.25, reviewFindingRate: 0.4, effectiveScore: 0.64 });

    const comp = computeMixWeights(table, p);
    expect(comp.changed).toBe(true);
    // hard sum === 100 and claude-hand > hand-tab > remote-hand
    const hardW = comp.weights.hard;
    expect(Object.values(hardW).reduce((a, b) => a + b, 0)).toBe(100);
    expect(hardW['claude-hand']!).toBeGreaterThan(hardW['hand-tab']!);
    expect(hardW['hand-tab']!).toBeGreaterThan(hardW['remote-hand']!);
    expect(hardW['remote-hand']!).toBeGreaterThanOrEqual(p.mix!.floorWeight);
    // medium had 0 samples → keeps baseline weights unchanged
    expect(comp.tiers.medium.changed).toBe(false);
    expect(comp.weights.medium).toEqual(p.mix!.weights.medium);
    // easy sum === 100, no claude-hand, hand-tab > remote-hand
    expect(Object.keys(comp.weights.easy).sort()).toEqual(['agy-hand', 'codex-hand', 'hand-tab', 'remote-hand']); // 대표 12-01 llm/hands.yaml runtimes.easy
    expect(Object.values(comp.weights.easy).reduce((a, b) => a + b, 0)).toBe(100);
    expect(comp.weights.easy['hand-tab']!).toBeGreaterThan(comp.weights.easy['remote-hand']!);

    // Markdown table renders cleanly and dispatch.yaml updates without breaking lintDispatch
    const md = formatHandDifficultyMarkdown(table, comp);
    expect(md).toContain('| tier | worker kind | total | landed |');
    expect(md).toContain('| hard | claude-hand | 5 | 5 | 100% |');

    const rawYaml = readFileSync(dispatchPolicyPath(REPO), 'utf8');
    const updated = renderUpdatedDispatchYaml(rawYaml, comp.weights);
    expect(updated.policy.mix!.weights).toEqual(comp.weights);
    const pack = lintPack(llmPackView('llm-accounts')).pack!;
    const claude = loadClaudeHandsPolicy();
    expect(lintDispatch(updated.policy, { llmTiers: pack.handModels!.tiers, claudeTiers: claude.route.tiers })).toEqual([]);
  });

  test('collectGitAttribution reads real git trailers and reverts end-to-end', () => {
    const dir = mkdtempSync(join(tmpdir(), 'attr-mix-git-'));
    try {
      const g = (args: string[]) => {
        const r = spawnSync('git', ['-C', dir, ...args], {
          encoding: 'utf8',
          timeout: 30_000, // 출처: 내부 문서 `HAND-CONTRACT` §13 — 로컬 임시 git 저장소 상한
          env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.test', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.test' },
        });
        expect(r.status).toBe(0);
      };
      const commitFile = (rel: string, content: string, msg: string) => {
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), content);
        g(['add', '.']);
        g(['commit', '-q', '-m', msg]);
      };
      g(['init', '-q', '-b', 'main']);
      for (let i = 1; i <= 4; i++) {
        commitFile('src/els/server.ts', `export const c = ${i};\n`, `feat(els): fix ${i} (#${700 + i})\n\nSeat: HAND-01\nRuntime: claude-code\nHost: ${LOCAL}\n`);
      }
      for (let i = 1; i <= 4; i++) {
        commitFile('src/els/server.ts', `export const r = ${i};\n`, `feat(els): remote ${i} (#${800 + i})\n\nSeat: HAND-02\nRuntime: codex-cli\nHost: sim-remote\n`);
      }
      // Revert two of the remote-hand commits on main.
      commitFile('src/els/server.ts', 'export const rev = 1;\n', 'Revert "feat(els): remote 1 (#801)" (#891)\n\nThis reverts commit 1111111.\n');
      commitFile('src/els/server.ts', 'export const rev = 2;\n', 'Revert "feat(els): remote 2 (#802)" (#892)\n\nThis reverts commit 2222222.\n');

      const records = collectGitAttribution(dir, { limit: 20, reviewFindingsByPr: { 803: 2, 804: 1 } });
      expect(records.length).toBe(8);
      expect(records.filter(r => r.reverted).map(r => r.pr).sort()).toEqual([801, 802]);

      const p = shippedPolicy();
      const table = buildHandDifficultyTable(records, p, { localHost: LOCAL });
      const comp = computeMixWeights(table, p);
      expect(comp.weights.hard['claude-hand']!).toBeGreaterThan(comp.weights.hard['remote-hand']!);

      const updated = renderUpdatedDispatchYaml(readFileSync(dispatchPolicyPath(REPO), 'utf8'), comp.weights);
      // Verify pickWorkerByMix follows the updated hard weights over 10 dispatches.
      const idle = [{ seat: 'H-C', kind: 'claude-hand' }, { seat: 'H-T', kind: 'hand-tab' }, { seat: 'H-R', kind: 'remote-hand' }];
      const picked: Record<string, number> = { 'claude-hand': 0, 'hand-tab': 0, 'remote-hand': 0 };
      for (let i = 0; i < 10; i++) {
        const res = pickWorkerByMix({ id: `SIM-ELS-${i}`, paths: ['src/els/server.ts'] }, idle, updated.policy, ['code'], picked);
        if ('kind' in res) picked[res.kind] = (picked[res.kind] ?? 0) + 1;
      }
      expect(picked['claude-hand']!).toBeGreaterThan(picked['remote-hand']!);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
