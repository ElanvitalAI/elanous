import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { BookforgePdfResult } from '../../../graph-runner/capability-providers/bookforge-app-docs.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import {
  invokeBookforgeToolCli,
  probeAndExerciseBookforgeProvision,
  type BookforgeProbeRow,
} from './host-bookforge-provision.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/host-bookforge-provision.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/host-bookforge-provision.json');

const temps: string[] = [];
const mkTemp = (prefix: string): string => {
  const base = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
  const dir = mkdtempSync(join(base, prefix));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('HOST-BOOKFORGE-PROVISION-1: real CLI probe and nonmatching input retention', () => {
  test('records the pre-change probe result against the real CLI entry point (bin/elanous.mjs) and retains current nonmatching refusal', async () => {
    const root = mkTemp('host-bookforge-baseline-');
    const stateDir = join(root, 'state');
    const cfgDir = join(root, 'cfg');
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(cfgDir, { recursive: true });

    // Pre-change baseline probe via real spawned CLI process in an isolated --test + --config-dir universe.
    const hostProbe = await invokeBookforgeToolCli({
      stateDir,
      cfgDir,
      mode: 'spawn',
      args: ['probe'],
    });
    expect(hostProbe.exitCode).toBe(0);
    const hostRows = JSON.parse(hostProbe.stdout.trim()) as BookforgeProbeRow[];
    const hostBookforge = hostRows.find((row) => row.tool === 'bookforge');
    expect(hostBookforge).toBeDefined();
    expect(hostBookforge!.host).toBe(hostname());
    expect(typeof hostBookforge!.ready).toBe('boolean');
    expect(hostBookforge!.ready ? hostBookforge!.why === null : typeof hostBookforge!.why === 'string').toBe(true);

    // Nonmatching input (plain .txt instead of .md / book dir) against the unmodified CLI entry point.
    const badPath = join(root, 'not-a-manuscript.txt');
    writeFileSync(badPath, 'nonmatching plain text input\n');
    const badOut = join(root, 'bad-out');
    const badRun = await invokeBookforgeToolCli({
      stateDir,
      cfgDir,
      mode: 'spawn',
      args: [
        'run',
        'bookforge',
        '--input',
        JSON.stringify({ manuscript: badPath, style: 'business' }),
        '--folder',
        badOut,
      ],
    });
    expect(badRun.exitCode).toBe(1);
    const badResult = JSON.parse(badRun.stdout.trim()) as BookforgePdfResult;
    expect(badResult.ok).toBe(false);
    expect(badResult.pdf).toBeNull();
    expect(badResult.pages).toBe(0);
    expect(badResult.qc_pass).toBe(false);
    expect(badResult.why).toBe('Manuscript must be an existing Markdown file or Bookforge book directory');
  }, 30_000);

  test('verifies spawned real-CLI probe -> provisioned 1-page synthetic PDF -> nonmatching input retention round-trip', async () => {
    const root = mkTemp('host-bookforge-roundtrip-');
    const report = await probeAndExerciseBookforgeProvision({ root, mode: 'spawn' });

    expect(report.preChangeProbe).toEqual({
      tool: 'bookforge',
      ready: false,
      why: 'Typst 0.14 or newer is required. Install Typst and retry.',
      host: hostname(),
    });
    expect(report.provisionedProbe).toEqual({
      tool: 'bookforge',
      ready: true,
      why: null,
      host: hostname(),
    });
    expect(report.syntheticRender.exitCode).toBe(0);
    expect(report.syntheticRender.result.ok).toBe(true);
    expect(report.syntheticRender.result.pages).toBe(1);
    expect(report.syntheticRender.result.qc_pass).toBe(true);
    expect(report.nonmatchingInput.exitCode).toBe(1);
    expect(report.nonmatchingInput.result.ok).toBe(false);
    expect(report.nonmatchingInput.result.pdf).toBeNull();
    expect(report.nonmatchingInput.result.pages).toBe(0);
    expect(report.nonmatchingInput.result.qc_pass).toBe(false);
    expect(report.nonmatchingInput.result.why).toBe('Manuscript must be an existing Markdown file or Bookforge book directory');
  }, 30_000);

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`SimKit supervisors/HOST-BOOKFORGE-PROVISION seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkTemp(`sim-host-bookforge-s${seed}-`);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'HOST-BOOKFORGE-PROVISION',
        seed,
        engine: 'both',
        expectFile: SHARD_EXPECT,
        expectBaseFile: null,
        runDir,
      });
      expect(out.rows.map((row) => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    }, 30_000);
  }

  test('HOST-BOOKFORGE-PROVISION is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('HOST-BOOKFORGE-PROVISION');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['supervisors/HOST-BOOKFORGE-PROVISION']?.expect).toBe('green');
  });
});
