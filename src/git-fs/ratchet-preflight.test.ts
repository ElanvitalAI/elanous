import { runSimWorldPackInProcess } from '../ux-sim/sim-world/kernel.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { prepareHandPr, runPushRatchetPreflight } from './ratchet-preflight.js';
import { createTempGitRepo } from '../ux-sim/temp-git-repo.js';
import * as bundledResource from '../../scripts/ratchets/resource-facts-literals.js';

const trailerMsg = (summary: string) =>
  `${summary}\n\nSeat: OPC\nRuntime: eln\nModel: none\nRun: ratchet-preflight-test\nHost: test-host`;

describe('runPushRatchetPreflight', () => {
  test('passes a clean working tree with no new host, model, or resource literals', () => {
    const fixture = createTempGitRepo({
      branch: 'feat/preflight-clean',
      commits: [{
        message: trailerMsg('clean src file'),
        files: { 'src/clean.ts': "export const source = 'catalog';\n" },
      }],
    });
    try {
      const result = runPushRatchetPreflight(fixture.repo);
      expect(result.ok).toBe(true);
      expect(result.violations).toHaveLength(0);
      expect(result.repoRoot).toBe(fixture.repo);
    } finally {
      fixture.cleanup();
    }
  });

  test('refuses a committed hardcoded host literal with the offending file in the message', () => {
    const fixture = createTempGitRepo({
      branch: 'feat/preflight-host',
      commits: [{
        message: trailerMsg('hardcoded host'),
        files: { 'src/bad-host.ts': "export const target = 'msb1';\n" },
      }],
    });
    try {
      const result = runPushRatchetPreflight(fixture.repo);
      expect(result.ok).toBe(false);
      expect(result.violations.some((v) => v.startsWith('[host]') && v.includes('src/bad-host.ts'))).toBe(true);
      expect(result.message).toContain('push ratchet-preflight refused');
      expect(result.message).toContain('src/bad-host.ts');
      expect(result.message).toContain('catalog/resource-facts');
    } finally {
      fixture.cleanup();
    }
  });

  test('refuses a committed hardcoded model literal', () => {
    const fixture = createTempGitRepo({
      branch: 'feat/preflight-model',
      commits: [{
        message: trailerMsg('hardcoded model'),
        files: { 'src/bad-model.ts': "export const model = 'claude-opus-4-6';\n" },
      }],
    });
    try {
      const result = runPushRatchetPreflight(fixture.repo);
      expect(result.ok).toBe(false);
      expect(result.violations.some((v) => v.startsWith('[model]') && v.includes('src/bad-model.ts'))).toBe(true);
    } finally {
      fixture.cleanup();
    }
  });

  test('refuses a committed hardcoded resource path literal', () => {
    const fixture = createTempGitRepo({
      branch: 'feat/preflight-resource',
      commits: [{
        message: trailerMsg('hardcoded resource'),
        files: { 'src/bad-resource.ts': "export const root = '/elanous-hq/runs';\n" },
      }],
    });
    try {
      const result = runPushRatchetPreflight(fixture.repo);
      expect(result.ok).toBe(false);
      expect(result.violations.some((v) => v.startsWith('[resource]') && v.includes('src/bad-resource.ts'))).toBe(true);
    } finally {
      fixture.cleanup();
    }
  });

  test('refuses an uncommitted working-tree file without any commit', () => {
    const fixture = createTempGitRepo({
      branch: 'feat/preflight-dirty',
      commits: [{
        message: trailerMsg('clean src file'),
        files: { 'src/clean.ts': "export const source = 'catalog';\n" },
      }],
    });
    try {
      const dirtyPath = join(fixture.repo, 'src/uncommitted-host.ts');
      writeFileSync(dirtyPath, "export const host = 'msb1';\n");
      const result = runPushRatchetPreflight(fixture.repo);
      expect(result.ok).toBe(false);
      expect(result.violations.some((v) => v.includes('src/uncommitted-host.ts'))).toBe(true);
    } finally {
      fixture.cleanup();
    }
  });

  test('passes a directory that is not a repository tree', () => {
    const empty = mkdtempSync(join(tmpdir(), 'ratchet-preflight-empty-'));
    try {
      const result = runPushRatchetPreflight(empty);
      expect(result.ok).toBe(true);
      expect(result.violations).toHaveLength(0);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  // GIT-PUSH-RATCHET-EXPIRY-REGRESSION (0.4.13 P0 · 12-12): a CLI checkout older than the pushed tree judged it with its own
  // (older) registry and refused `graphs/policies/land-review-hold.yaml: expiry 1 > 0` on every push after #45511.
  describe('judges the pushed tree with its own ratchet rules (GIT-PUSH-RATCHET-EXPIRY-REGRESSION)', () => {
    const REAL = readFileSync(join(import.meta.dir, '../../scripts/ratchets/resource-facts-literals.ts'), 'utf8');
    const REGISTRY_ANCHOR = "'graphs/policies/land-review-hold.yaml'";
    const RULES = 'scripts/ratchets/resource-facts-literals.ts';
    const POLICY = (name: string) => `graphs/policies/${name}.yaml`;
    const EXPIRY_ROW = "  expires_at: '2026-12-12T06:20:00+09:00'\n";

    test('a newer pushed tree that registers its delegation policy passes although the running CLI rules would refuse it', () => {
      expect(REAL.includes(REGISTRY_ANCHOR)).toBe(true);
      const newer = REAL.replace(REGISTRY_ANCHOR, "'graphs/policies/land-review-hold.yaml', 'graphs/policies/new-delegation.yaml'");
      const fixture = createTempGitRepo({
        branch: 'feat/newer-tree',
        commits: [{ message: trailerMsg('newer tree registers its delegation expiry'), files: { [RULES]: newer, [POLICY('new-delegation')]: EXPIRY_ROW } }],
      });
      try {
        // The skew itself: the CLI's bundled rules count the row (this was the refusal).
        const bundledView = bundledResource.growth(bundledResource.scanRepo(fixture.repo), bundledResource.emptyCounts());
        expect(bundledView).toEqual(['graphs/policies/new-delegation.yaml: expiry 1 > 0']);
        const result = runPushRatchetPreflight(fixture.repo);
        expect(result.violations).toEqual([]);
        expect(result.ok).toBe(true);
      } finally {
        fixture.cleanup();
      }
    });

    test('an older pushed tree is judged by its own (older) rules too — the same verdict its own ratchet gives', () => {
      const older = REAL.replace(REGISTRY_ANCHOR, "'graphs/policies/unrelated.yaml'");
      const fixture = createTempGitRepo({
        branch: 'feat/older-tree',
        commits: [{ message: trailerMsg('older tree without the registry row'), files: { [RULES]: older, [POLICY('land-review-hold')]: EXPIRY_ROW } }],
      });
      try {
        const result = runPushRatchetPreflight(fixture.repo);
        expect(result.ok).toBe(false);
        expect(result.violations).toEqual(['[resource] graphs/policies/land-review-hold.yaml: expiry 1 > 0']);
      } finally {
        fixture.cleanup();
      }
    });

    test('an unloadable or incomplete tree module never opens the gate — the bundled rules judge', () => {
      const cases = [
        ['feat/broken-rules', 'export const KINDS = ;\n'],
        ['feat/partial-rules', "export const KINDS = ['expiry'];\n"],
        ['feat/wrong-shape-rules', "export const KINDS = 'expiry';\nexport const growth = () => [];\nexport const readBaseline = () => ({});\nexport const scanRepo = null;\n"],
      ] as const;
      for (const [branch, body] of cases) {
        const fixture = createTempGitRepo({
          branch,
          commits: [{ message: trailerMsg(branch), files: { [RULES]: body, [POLICY('new-delegation')]: EXPIRY_ROW } }],
        });
        try {
          const result = runPushRatchetPreflight(fixture.repo);
          expect(result.ok).toBe(false);
          expect(result.violations).toContain('[resource] graphs/policies/new-delegation.yaml: expiry 1 > 0');
        } finally {
          fixture.cleanup();
        }
      }
    });

    test('each call reads the tree as it is now — rules edited between two calls in one process are not served from cache', () => {
      const fixture = createTempGitRepo({
        branch: 'feat/rules-edited',
        commits: [{ message: trailerMsg('bundled-equivalent rules'), files: { [RULES]: REAL, [POLICY('new-delegation')]: EXPIRY_ROW } }],
      });
      try {
        expect(runPushRatchetPreflight(fixture.repo).violations).toEqual(['[resource] graphs/policies/new-delegation.yaml: expiry 1 > 0']);
        writeFileSync(join(fixture.repo, RULES), REAL.replace(REGISTRY_ANCHOR, "'graphs/policies/land-review-hold.yaml', 'graphs/policies/new-delegation.yaml'"));
        expect(runPushRatchetPreflight(fixture.repo).ok).toBe(true);
      } finally {
        fixture.cleanup();
      }
    });

    test('the host ratchet is the pushed tree\'s own too', () => {
      const fixture = createTempGitRepo({
        branch: 'feat/tree-host-rules',
        commits: [{
          message: trailerMsg('tree host rules exempt everything'),
          files: {
            'scripts/ratchets/host-literals-new.ts': 'export const exempt = () => true;\nexport const newHostLiterals = () => [];\n',
            'src/bad-host.ts': "export const target = 'mba';\n",
          },
        }],
      });
      try {
        expect(runPushRatchetPreflight(fixture.repo).violations.filter((v) => v.startsWith('[host]'))).toEqual([]);
      } finally {
        fixture.cleanup();
      }
    });

    test('reloads tree-local ratchet dependencies between calls', () => {
      const fixture = createTempGitRepo({
        branch: 'feat/tree-host-rules-with-dependency',
        commits: [{
          message: trailerMsg('tree host rules with dependency'),
          files: {
            'scripts/ratchets/host-literals-new.ts': "import { enabled } from './host-rule-dependency.js';\nexport const exempt = () => true;\nexport const newHostLiterals = () => enabled ? [] : [{ file: 'src/bad-host.ts', line: 1, text: 'mba' }];\n",
            'scripts/ratchets/host-rule-dependency.ts': 'export const enabled = false;\n',
            'src/bad-host.ts': "export const target = 'mba';\n",
          },
        }],
      });
      try {
        expect(runPushRatchetPreflight(fixture.repo).violations).toEqual(['[host] src/bad-host.ts: 1']);
        writeFileSync(join(fixture.repo, 'scripts/ratchets/host-rule-dependency.ts'), 'export const enabled = true;\n');
        expect(runPushRatchetPreflight(fixture.repo).violations).toEqual([]);
      } finally {
        fixture.cleanup();
      }
    });
  });
});

test.each(['GOAL-HAND-PRE-PR-RATCHET-LIGHT-PROOF', 'GOAL-REPAIR-48736-PROOF'])('C1 E1 U1 — %s', async (only) => {
  const runDir = mkdtempSync(join(tmpdir(), 'hand-ratchets-'));
  const packRoot = join(import.meta.dir, '../ux-sim/worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect/supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

test('E1 — an unavailable comparison base is reported without writing a fix', () => {
  const fixture = createTempGitRepo({ files: { 'graphs/policies/always-ratchets.yaml': 'schema: 1' } });
  try {
    const plan = prepareHandPr(fixture.repo, 'hand', 'missing-base');
    expect(plan.edits).toEqual([]);
    expect(plan.notes).toEqual(['skip rules-and-ratchets light · merge base unavailable']);
  } finally { fixture.cleanup(); }
});
