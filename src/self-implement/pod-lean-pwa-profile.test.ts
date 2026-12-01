import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import {
  goalTouchesPwa,
  preparePwaDependenciesOnDemand,
  prepareWorktreeDependencies,
} from '../git-fs/worktree.js';
import { runDependencyChangeGate } from './dependency-change-gate.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeFakeRepo(prefix: string): { root: string; wt: string } {
  const base = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(base);
  const root = join(base, 'repo');
  const wt = join(base, 'wt');
  for (const dir of [root, wt]) {
    mkdirSync(join(dir, 'apps/pwa/src'), { recursive: true });
    mkdirSync(join(dir, 'src/shared'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'root-test', dependencies: {} }));
    writeFileSync(join(dir, 'bun.lock'), 'lock-root-v1\n');
    writeFileSync(join(dir, 'apps/pwa/package.json'), JSON.stringify({ name: 'pwa-test', dependencies: { next: '15.0.0' } }));
    writeFileSync(join(dir, 'apps/pwa/bun.lock'), 'lock-pwa-v1\n');
    writeFileSync(join(dir, 'apps/pwa/src/page.tsx'), "import { x } from '../../../src/shared/a.js'; export default x;\n");
    writeFileSync(join(dir, 'src/shared/a.ts'), 'export const x = 1;\n');
  }
  return { root, wt };
}

describe('POD-LEAN-PWA-PROFILE', () => {
  test('goalTouchesPwa distinguishes lean backend goals from PWA goals', () => {
    expect(goalTouchesPwa({ goalTitle: 'fix(loops): trigger tick non-blocking', goalDescription: 'update src/loops/trigger-registry.ts' })).toBe(false);
    expect(goalTouchesPwa({ goalTitle: 'feat(pwa): update apps/pwa/src/app/space/page.tsx' })).toBe(true);
    expect(goalTouchesPwa({ goalDescription: 'fix pwa-build cache key' })).toBe(true);
    expect(goalTouchesPwa({ targetPaths: ['apps/pwa/src/app/page.tsx'] })).toBe(true);
    expect(goalTouchesPwa({ targetPaths: ['src/nexus/members/org-ledger.ts'] })).toBe(false);
  });

  test('lean goal skips apps/pwa dependency preparation (0 install calls) and logs method=lean-skipped; PWA goal prepares apps/pwa (1 call)', () => {
    const { root, wt } = makeFakeRepo('pod-lean-skip-');
    const logSpy = spyOn(debug, 'log');
    try {
      const leanCalls: string[] = [];
      prepareWorktreeDependencies(
        root,
        wt,
        { dependencyFallbackRoot: join(root, 'missing-fallback'), skipPwaDependencies: true },
        {
          installDependencies: (targetTree) => {
            leanCalls.push(targetTree);
            mkdirSync(join(targetTree, 'node_modules'), { recursive: true });
            return { status: 0, stderr: '' };
          },
        },
      );
      expect(leanCalls).toEqual([wt]);
      expect(existsSync(join(wt, 'node_modules'))).toBe(true);
      expect(existsSync(join(wt, 'apps/pwa/node_modules'))).toBe(false);
      expect(logSpy.mock.calls.some(([cat, ev, data]) =>
        cat === 'git-fs.worktree'
        && ev === 'dependencies.prepared'
        && (data as { path?: string; method?: string; installed?: boolean; ok?: boolean })?.path === 'apps/pwa/node_modules'
        && (data as { method?: string })?.method === 'lean-skipped'
        && (data as { installed?: boolean })?.installed === false
        && (data as { ok?: boolean })?.ok === true,
      )).toBe(true);

      // PWA goal prepares apps/pwa (1 call)
      const { root: root2, wt: wt2 } = makeFakeRepo('pod-full-pwa-');
      const fullCalls: string[] = [];
      prepareWorktreeDependencies(
        root2,
        wt2,
        { dependencyFallbackRoot: join(root2, 'missing-fallback'), skipPwaDependencies: false },
        {
          installDependencies: (targetTree) => {
            fullCalls.push(targetTree);
            mkdirSync(join(targetTree, 'node_modules'), { recursive: true });
            return { status: 0, stderr: '' };
          },
        },
      );
      expect(fullCalls).toEqual([wt2, join(wt2, 'apps/pwa')]);
      expect(existsSync(join(wt2, 'apps/pwa/node_modules'))).toBe(true);
    } finally {
      logSpy.mockRestore();
    }
  });

  test('lean worktree that later touches a PWA-reachable file hydrates apps/pwa on demand before pwa-build and returns measured=true', () => {
    const { root, wt } = makeFakeRepo('pod-lean-hydrate-');

    // Step 1: Lean worktree skips apps/pwa
    prepareWorktreeDependencies(
      root,
      wt,
      { dependencyFallbackRoot: join(root, 'missing-fallback'), skipPwaDependencies: true },
      {
        installDependencies: (targetTree) => {
          mkdirSync(join(targetTree, 'node_modules'), { recursive: true });
          return { status: 0, stderr: '' };
        },
      },
    );
    expect(existsSync(join(wt, 'apps/pwa/node_modules'))).toBe(false);

    // Step 2: Gate detects PWA-reachable change (src/shared/a.ts) -> hydrates apps/pwa on demand -> runs pwa-build -> measured: true
    let hydrateCalls = 0;
    let pwaBuildCalls = 0;
    const gate = runDependencyChangeGate({
      cwd: wt,
      changedFiles: ['src/shared/a.ts'],
      preparePwaDeps: () => {
        hydrateCalls += 1;
        preparePwaDependenciesOnDemand(
          root,
          wt,
          { dependencyFallbackRoot: join(root, 'missing-fallback') },
          {
            installDependencies: (targetTree) => {
              mkdirSync(join(targetTree, 'node_modules/next'), { recursive: true });
              writeFileSync(join(targetTree, 'node_modules/next/package.json'), '{"name":"next"}');
              return { status: 0, stderr: '' };
            },
          },
        );
      },
      run: (_cmd, args) => {
        if (args.includes('build')) pwaBuildCalls += 1;
        return { status: 0, stdout: 'ok', stderr: '' };
      },
    });

    expect(hydrateCalls).toBe(1);
    expect(pwaBuildCalls).toBe(1);
    expect(gate).toMatchObject({
      ran: true,
      passed: true,
      measured: true,
      trigger: 'pwa-reachable',
    });
    expect(existsSync(join(wt, 'apps/pwa/node_modules/next/package.json'))).toBe(true);
  });
});
