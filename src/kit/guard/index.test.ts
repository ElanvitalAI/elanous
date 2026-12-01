import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { runSimWorldPackInProcess } from '../../ux-sim/sim-world/kernel.js';
import {
  __resetGuardianForTests,
  evaluateHostLeasePolicy,
  HOST_LEASE_ALTERNATIVE_HOSTS,
  isGuardianEnabled,
  runGuardian,
  summarizeArgs,
  type GuardianContext,
} from './index.js';

const temps: string[] = [];
const prevEnabled = process.env['HARNESS_GUARDIAN_ENABLED'];
const prevDisabled = process.env['HARNESS_GUARDIAN_DISABLED'];

afterEach(() => {
  __resetGuardianForTests();
  if (prevEnabled === undefined) delete process.env['HARNESS_GUARDIAN_ENABLED'];
  else process.env['HARNESS_GUARDIAN_ENABLED'] = prevEnabled;
  if (prevDisabled === undefined) delete process.env['HARNESS_GUARDIAN_DISABLED'];
  else process.env['HARNESS_GUARDIAN_DISABLED'] = prevDisabled;
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const PACK_ROOT = join(import.meta.dir, '..', '..', 'ux-sim', 'worlds');
const MACHINE_EXPECT = join(PACK_ROOT, 'expect', 'machine-infra.json');

describe('kit/guard (GUARDIAN-HOOKS-TO-KIT-GUARD)', () => {
  test('beforeCall hook (isGuardianEnabled, runGuardian, summarizeArgs) works directly from kit/guard', () => {
    delete process.env['HARNESS_GUARDIAN_ENABLED'];
    delete process.env['HARNESS_GUARDIAN_DISABLED'];
    expect(isGuardianEnabled()).toBe(false);
    process.env['HARNESS_GUARDIAN_ENABLED'] = '1';
    expect(isGuardianEnabled()).toBe(true);
    process.env['HARNESS_GUARDIAN_DISABLED'] = '1';
    expect(isGuardianEnabled()).toBe(false);

    const ctx: GuardianContext = {
      toolId: 'TestTool',
      surface: 'dashboard',
      argsSummary: summarizeArgs({ key: 'val' }),
    };
    const verdict = runGuardian({ kind: 'mutating-default' }, ctx);
    expect(verdict.decision).toBe('allow');
    expect(ctx.argsSummary).toEqual({ key: 'val' });
  });

  test('host-lease policy from kit/guard enforces exclusive rules and provides alternatives', () => {
    expect(HOST_LEASE_ALTERNATIVE_HOSTS.length).toBeGreaterThan(0); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    const general = evaluateHostLeasePolicy({ host: 'worker-free', consumer: 'any', purpose: 'test' });
    expect(general).toEqual({ allowed: true, alternatives: [], exclusive: false });
  });

  test('guardian machine-infra resource-facts sim scenarios stay green under kit/guard', async () => {
    const runRoot = mkdtempSync(join(tmpdir(), 'kit-guard-sim-'));
    temps.push(runRoot);
    for (const id of ['RF-UNHEALTHY', 'RF-MAINTENANCE']) {
      const out = await runSimWorldPackInProcess({
        world: 'machine-infra',
        packRoot: PACK_ROOT,
        only: id,
        seed: 1,
        engine: 'both',
        expectFile: MACHINE_EXPECT,
        expectBaseFile: null,
        runDir: join(runRoot, id),
      });
      expect(out.rows).toHaveLength(2); // 출처: 내부 문서 `RFC-ONE-RUNTIME` (legacy + graph)
      expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    }
  }, 30_000); // 출처: 내부 문서 `RFC-ONE-RUNTIME` (sim-world timeout)

  test('secret-exposure-scan CLI entrypoint executes in shadow mode from both canonical kit and facade', () => {
    const repoRoot = join(import.meta.dir, '..', '..', '..');
    const recipes = readFileSync(join(repoRoot, 'graphs', 'ops', 'recipes.yaml'), 'utf8');
    expect(recipes).toContain('src/kit/guard/secret-exposure-scan.ts');
    expect(recipes).not.toContain('src/guardian/secret-exposure-scan.ts');

    const isolatedState = mkdtempSync(join(tmpdir(), 'kit-guard-scan-cli-'));
    temps.push(isolatedState);
    for (const relScript of ['src/kit/guard/secret-exposure-scan.ts', 'src/guardian/secret-exposure-scan.ts']) {
      const res = spawnSync(process.execPath, [join(repoRoot, relScript)], {
        cwd: repoRoot,
        env: { ...process.env, ELANOUS_STATE_DIR: isolatedState, ELANOUS_CONFIG_DIR: isolatedState },
        encoding: 'utf8',
      });
      expect(res.status).toBe(0);
      const parsed = JSON.parse(res.stdout.trim()) as { mode?: unknown; candidates?: unknown; raised?: unknown };
      expect(parsed.mode).toBe('shadow');
      expect(Array.isArray(parsed.candidates)).toBe(true);
      expect(parsed.raised).toBe(0);
    }
  });

  test('zero non-test src/guardian/ callers remain outside src/guardian/', () => {
    const srcRoot = join(import.meta.dir, '..', '..');
    const callers: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        const st = statSync(full);
        if (st.isDirectory()) {
          if (name === 'fixtures') continue;
          walk(full);
          continue;
        }
        if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue;
        const rel = relative(srcRoot, full);
        if (rel.startsWith('guardian/')) continue;
        const text = readFileSync(full, 'utf8');
        if (/(?:from\s+|(?:require|import)\(\s*)['"][^'"]*\/guardian\/[^'"]+['"]/u.test(text)) {
          callers.push(rel);
        }
      }
    };
    walk(srcRoot);
    expect(callers).toEqual([]);
  });
});
