import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authorGoal, type GoalAuthorDeps } from './goal-author.js';
import { scopeGoalPathsAcrossPlainFolderArms, targetScopedGoalText } from './goal-text-path-scope.js';
import { inferDecompositionShadow } from './orchestrator.js';

const TARGET_AND_METADATA = [
  '대상 경로: src/onboarding/non-interactive.ts',
  '경계: 데몬 셋업 게이트(src/nexus/setup-status.ts)는 이 골이 아니다',
  '- UNVERIFIABLE: corrected example: src/example.ts',
  '출처: docs/RFC-first-run.md',
  '- Command help probe: no inline bun bin/elanous.mjs command was named',
].join('\n');

const authorDeps: GoalAuthorDeps = {
  ground: async () => ({
    grounded: true,
    context: '',
    files: [],
    codeFacts: [],
    skillFacts: [],
    memoryFacts: [],
    documentFacts: [],
    refFacts: [],
    ptyFacts: [],
  }),
  enhance: async (original) => ({ original, checklist: [], verbatimPreserved: true }),
  slugFn: async () => 'target-scoped-paths',
};

describe('targetScopedGoalText', () => {
  test('excludes boundary, diagnostic, source, and guidance path lines with markdown markers', () => {
    const text = [
      '  - 경계: src/boundary.ts',
      '> Boundary decision: src/decision.ts',
      '- ⭐ 결정 1: src/star.ts',
      '- ⛔ 결정 2: src/stop.ts',
      '- ⏸️ 결정 3: src/pause.ts',
      '  - UNVERIFIABLE: src/diagnostic.ts',
      '> 출처: docs/source.md',
      '- Command help probe: bin/elanous.mjs',
      '  - Scope-boundary candidates: src/candidate.ts',
      '> If adopted, state each boundary: src/guidance.ts',
      'Implement src/kept.ts',
    ].join('\n');

    expect(targetScopedGoalText(text)).toBe('Implement src/kept.ts');
  });

  test('removes marker combinations and normalized SCOPE BOUNDARY headings only until the next heading', () => {
    const text = [
      '> - 경계: src/out.ts',
      '  > ## SCOPE BOUNDARY',
      '> - Boundary decision: src/a.ts 는 안 만진다',
      '  > ## Answer',
      '- src/b.ts 는 남긴다',
    ].join('\n');

    expect(targetScopedGoalText(text)).toBe('  > ## Answer\n- src/b.ts 는 남긴다');
  });

  test('preserves CRLF and mixed line endings for retained text', () => {
    const unchanged = '## Answer\r\n⑴ src/c.ts 를 고친다\r\n';
    const mixed = 'src/kept-a.ts\r\n> - 경계: src/out.ts\nsrc/kept-b.ts\r';

    expect(targetScopedGoalText(unchanged)).toBe(unchanged);
    expect(targetScopedGoalText(mixed)).toBe('src/kept-a.ts\r\nsrc/kept-b.ts\r');
  });

  test('preserves ordinary target text unchanged', () => {
    const text = '## Answer\n⑴ src/c.ts 를 고친다';

    expect(targetScopedGoalText(text)).toBe(text);
  });

  test('scopes decomposition fallback paths to implementation targets', () => {
    expect(inferDecompositionShadow(TARGET_AND_METADATA)).toMatchObject({
      candidatePieceCount: 1,
      paths: ['src/onboarding/non-interactive.ts'],
    });
  });

  test('prevents excluded metadata paths from becoming new implementation targets', async () => {
    const repositoryRoot = mkdtempSync(join(tmpdir(), 'goal-text-path-scope-'));
    try {
      const authored = await authorGoal(`${TARGET_AND_METADATA}\nImplement src/new-target.ts`, {
        ...authorDeps,
        ground: async () => ({
          grounded: true,
          context: '',
          files: ['src/onboarding/non-interactive.ts'],
          codeFacts: [],
          skillFacts: [],
          memoryFacts: [],
          documentFacts: [],
          refFacts: [],
          ptyFacts: [],
        }),
        repositoryRoot: realpathSync(repositoryRoot),
      });

      expect(authored.document).toContain('- Implementation target is a new repository file: src/new-target.ts');
      expect(authored.document).not.toContain('new repository file: src/nexus/setup-status.ts');
      expect(authored.document).not.toContain('new repository file: src/example.ts');
      expect(authored.document).not.toContain('new repository file: docs/RFC-first-run.md');
      expect(authored.document).not.toContain('new repository file: bin/elanous.mjs');
    } finally {
      rmSync(repositoryRoot, { force: true, recursive: true });
    }
  });

  test('keeps removing the English scope metadata labels from the first landed piece', () => {
    const text = [
      'Implement src/kept.ts.',
      '  - > - Excluded boundary: src/excluded.ts',
      '> > Boundary decision: keep src/decided.ts unchanged',
      '  - Diagnostic: target candidates were inferred',
      'Verify src/kept.test.ts.',
    ].join('\n');

    expect(targetScopedGoalText(text)).toBe('Implement src/kept.ts.\nVerify src/kept.test.ts.');
  });

  test('preserves target text that merely mentions scope metadata away from a normalized line start', () => {
    const text = [
      'Decision signal: src/kept.ts must pass.',
      'The diagnostic output mentions src/kept.test.ts.',
      'Boundary decisions are recorded in src/kept.ts.',
    ].join('\r\n');

    expect(targetScopedGoalText(text)).toBe(text);
  });

  test('keeps the same goals scoped independently across three plain-folder arms in authorGoal', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'all-elanous-three-arms-'));
    try {
      const armIds = ['all-elanous', 'mixed', 'external-only'] as const;
      const armRoots = armIds.map((id) => {
        const dir = join(parent, id);
        mkdirSync(join(dir, 'src'), { recursive: true });
        return realpathSync(dir);
      });

      // All three are plain (non-git) folders; only the first arm already contains src/shared-target.ts.
      expect(armRoots.every((dir) => !existsSync(join(dir, '.git')))).toBe(true);
      writeFileSync(join(armRoots[0]!, 'src', 'shared-target.ts'), 'export const armOneExisting = true;\n');

      const sharedAsk = [
        TARGET_AND_METADATA,
        'Implement src/shared-target.ts and src/arm-artifact.ts',
        '  - 경계: src/sibling-only.ts',
        '## SCOPE BOUNDARY',
        '- src/excluded-section.ts',
      ].join('\n');

      const authoredByArm = await Promise.all(
        armIds.map((armId, index) =>
          authorGoal(`${sharedAsk}\n[bench-arm: ${armId}]`, {
            ...authorDeps,
            ground: async () => ({
              grounded: true,
              context: '',
              files: index === 0
                ? ['src/onboarding/non-interactive.ts', 'src/shared-target.ts']
                : ['src/onboarding/non-interactive.ts'],
              codeFacts: [],
              skillFacts: [],
              memoryFacts: [],
              documentFacts: [],
              refFacts: [],
              ptyFacts: [],
            }),
            repositoryRoot: armRoots[index],
          })),
      );

      // Arm 1 already has src/shared-target.ts -> not classified as a new target file; Arms 2 & 3 classify both as new.
      expect(authoredByArm[0]!.document).not.toContain('Implementation target is a new repository file: src/shared-target.ts');
      expect(authoredByArm[0]!.document).toContain('Implementation target is a new repository file: src/arm-artifact.ts');
      for (const armDoc of [authoredByArm[1]!.document, authoredByArm[2]!.document]) {
        expect(armDoc).toContain('Implementation target is a new repository file: src/shared-target.ts');
        expect(armDoc).toContain('Implementation target is a new repository file: src/arm-artifact.ts');
      }
      for (const authored of authoredByArm) {
        expect(authored.document).not.toContain('new repository file: src/sibling-only.ts');
        expect(authored.document).not.toContain('new repository file: src/excluded-section.ts');
        expect(authored.document).not.toContain('new repository file: src/example.ts');
      }
    } finally {
      rmSync(parent, { force: true, recursive: true });
    }
  });

  test('scopeGoalPathsAcrossPlainFolderArms isolates existing, new, boundary, and traversal paths per arm', () => {
    const parent = mkdtempSync(join(tmpdir(), 'arm-scope-helper-'));
    try {
      const arms = (['all-elanous', 'mixed', 'external-only'] as const).map((id) => {
        const folderRoot = join(parent, id);
        mkdirSync(join(folderRoot, 'reports'), { recursive: true });
        return { id, folderRoot };
      });

      writeFileSync(join(arms[0]!.folderRoot, 'sales.csv'), 'region,amount\nnorth,120\n');
      writeFileSync(join(arms[0]!.folderRoot, 'reports/summary.md'), '# Arm 1 existing\n');
      writeFileSync(join(arms[1]!.folderRoot, 'sales.csv'), 'region,amount\nsouth,80\n');
      symlinkSync(join(arms[0]!.folderRoot, 'reports/summary.md'), join(arms[2]!.folderRoot, 'reports/escape.md'));

      const sameGoals = [
        [
          'Summarize sales.csv into reports/summary.md',
          'Boundary decision: do not touch legacy/archive.md',
          '> Diagnostic: check ../mixed/reports/other.md',
        ].join('\n'),
        [
          'Write index.html and check reports/escape.md without reading ../all-elanous/sales.csv or /tmp/outside.md',
          '## SCOPE BOUNDARY',
          '- reports/ignored.md',
        ].join('\n'),
      ];

      const scoped = scopeGoalPathsAcrossPlainFolderArms(arms, sameGoals);
      expect(scoped.map((item) => item.armId)).toEqual(['all-elanous', 'mixed', 'external-only']);

      // Goal 1: arm 1 has both sales.csv & reports/summary.md; arm 2 has only sales.csv; arm 3 has neither.
      expect(scoped[0]!.goals[0]!.existingPaths).toEqual(['sales.csv', 'reports/summary.md']);
      expect(scoped[0]!.goals[0]!.newTargetPaths).toEqual([]);
      expect(scoped[1]!.goals[0]!.existingPaths).toEqual(['sales.csv']);
      expect(scoped[1]!.goals[0]!.newTargetPaths).toEqual(['reports/summary.md']);
      expect(scoped[2]!.goals[0]!.existingPaths).toEqual([]);
      expect(scoped[2]!.goals[0]!.newTargetPaths).toEqual(['sales.csv', 'reports/summary.md']);

      // Goal 2: symlink escape in arm 3 and cross-arm/absolute paths are rejected; SCOPE BOUNDARY ignored.
      expect(scoped[2]!.goals[1]!.rejectedPaths).toContain('reports/escape.md');
      expect(scoped[0]!.goals[1]!.rejectedPaths).toEqual(['../all-elanous/sales.csv', '/tmp/outside.md']);
      expect(scoped[0]!.goals[1]!.newTargetPaths).toEqual(['index.html', 'reports/escape.md']);
      expect(scoped[0]!.goals[1]!.scopedText).not.toContain('reports/ignored.md');
    } finally {
      rmSync(parent, { force: true, recursive: true });
    }
  });
});
