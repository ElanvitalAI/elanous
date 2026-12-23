import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { runGate } from '../../../../scripts/ci-typecheck-changed.js';
import { buildOverlay } from '../../../../scripts/land/tsc-dts-overlay.js';
import { git } from '../../../../scripts/land/tsc-radius-process.js';
import { loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const remedy = 'apps/desktop/src/doctor-remedy.ts';

function invokeGate(
  cwd: string,
  changed: ReadonlySet<string>,
  runTscCmd?: (cmd: string) => { ran: boolean; exitCode?: number; out: string },
) {
  const lines: string[] = [];
  const exits: number[] = [];
  const tscPath = join(repo, 'node_modules/typescript/bin/tsc');
  try {
    runGate({
      cwd,
      env: { NODE_ENV: 'test' },
      changedTsFiles: () => new Set(changed),
      requiredExportFields: () => [],
      resolveTscScript: () => tscPath,
      withSlot: (_kind, _label, fn) => fn(),
      narrowPwaEnv: true,
      ...(runTscCmd ? { runTscCmd } : {}),
      log: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      error: (line) => lines.push(line),
      exit: ((code: number) => {
        exits.push(code);
        throw new Error('gate-exit');
      }) as never,
    });
  } catch (cause) {
    if (!(cause instanceof Error) || cause.message !== 'gate-exit') throw cause;
  }
  return { exits, joined: lines.join('\n') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CHANGED-TSC-PWA-DOCTOR-REMEDY-IMPORT-PROOF',
  title: 'Changed typecheck remedy gate and overlay proof',
  async run(ctx) {
    const scratch = mkdtempSync(join(ctx.universeRoot, 'remedy-gate-'));
    const tree = join(scratch, 'tree');
    const put = (file: string, body: string) => {
      mkdirSync(dirname(join(tree, file)), { recursive: true });
      writeFileSync(join(tree, file), body);
    };
    const source = readFileSync(join(repo, remedy), 'utf8');
    put(remedy, source);
    for (const config of ['tsconfig.json', 'tsconfig.gate.json', 'tsconfig.pwa-env.json']) {
      put(config, readFileSync(join(repo, config), 'utf8'));
    }
    put('src/platform/win-node-install.ts', "export { findPartSync } from '../../apps/desktop/src/doctor-remedy.js';\n");
    put('src/cli/doctor-cli.ts', "export const load = () => import('../../apps/desktop/src/doctor-remedy.js');\n");
    const kit = 'src/kit/probe.ts';
    put(kit, "import '../platform/win-node-install.js';\nimport '../cli/doctor-cli.js';\nexport const probe = 1;\n");
    git(tree, ['init', '-q']);
    git(tree, ['add', '.']);
    symlinkSync(join(repo, 'node_modules'), join(tree, 'node_modules'), 'dir');

    // 1. Real compiler + overlay checks (clean kit-only, missing remedy, invalid remedy)
    const policy = loadTscRadiusPolicy();
    policy.dts.dir = join(scratch, 'overlays');
    const cache = join(scratch, 'cache');
    mkdirSync(cache);
    const overlay = buildOverlay(tree, { dir: cache, main: 'base', kind: 'reuse', extraRoots: [], ms: 0 },
      [kit], policy, { extendsConfig: 'tsconfig.pwa-env.json' });
    const runOverlayTsc = () => {
      const result = spawnSync(process.execPath, [join(repo, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', overlay.config],
        { cwd: overlay.dir, encoding: 'utf8' });
      return { status: result.status, output: result.stdout + result.stderr };
    };

    const cleanOverlay = runOverlayTsc();
    if (cleanOverlay.status !== 0 || cleanOverlay.output.trim()) {
      return simWorldFailure(`Expected clean overlay check, got: ${cleanOverlay.output}`, 'clean overlay check failed');
    }

    const staged = join(overlay.dir, remedy);
    unlinkSync(staged);
    const missingOverlay = runOverlayTsc();
    if (missingOverlay.status !== 2 || !['src/platform/win-node-install.ts', 'src/cli/doctor-cli.ts'].every((file) =>
      missingOverlay.output.split('\n').some((line) => line.startsWith(`${file}(`) && line.includes("TS2307: Cannot find module '../../apps/desktop/src/doctor-remedy.js'")))) {
      return simWorldFailure(`Expected TS2307 at both import sites, got: ${missingOverlay.output}`, 'missing remedy TS2307 not reported');
    }

    writeFileSync(staged, `${source}\nconst broken: number = "bad";\n`);
    const brokenOverlay = runOverlayTsc();
    if (brokenOverlay.status !== 2 || !/apps\/desktop\/src\/doctor-remedy\.ts\(\d+,\d+\): error TS2322:/.test(brokenOverlay.output)) {
      return simWorldFailure(`Expected TS2322 in doctor-remedy, got: ${brokenOverlay.output}`, 'invalid remedy TS2322 not reported');
    }

    // 2. Real gate verdicts
    const kitGate = invokeGate(tree, new Set([kit]));
    ctx.recorder.event('kit-only-real-gate', { exits: kitGate.exits, passed: !kitGate.exits.includes(1) });
    if (kitGate.exits.includes(1) || !kitGate.joined.includes('[tsc-gate] PASS')) {
      return simWorldFailure(`Expected kit-only real gate PASS, got exits=${JSON.stringify(kitGate.exits)}: ${kitGate.joined}`, 'kit-only gate failed');
    }

    const importerGate = invokeGate(tree, new Set(['src/platform/win-node-install.ts', 'src/cli/doctor-cli.ts']), () => ({
      ran: true, exitCode: 2, out: missingOverlay.output,
    }));
    ctx.recorder.event('importer-missing-remedy-gate', { exits: importerGate.exits });
    if (!importerGate.exits.includes(1) || !importerGate.joined.includes('TS2307')) {
      return simWorldFailure(`Expected gate failure for missing remedy in changed importers, got exits=${JSON.stringify(importerGate.exits)}`, 'importer gate passed missing remedy');
    }

    const outsideGate = invokeGate(tree, new Set([kit]), () => ({
      ran: true, exitCode: 2, out: missingOverlay.output,
    }));
    ctx.recorder.event('kit-outside-changed-gate', { exits: outsideGate.exits });
    if (outsideGate.exits.includes(1) || !outsideGate.joined.includes('src/platform/win-node-install.ts')) {
      return simWorldFailure(`Expected touch-clean warning for outside-changed diagnostics, got exits=${JSON.stringify(outsideGate.exits)}`, 'outside-changed policy mismatch');
    }

    const remedyGate = invokeGate(tree, new Set([remedy]), () => ({
      ran: true, exitCode: 2, out: brokenOverlay.output,
    }));
    ctx.recorder.event('remedy-type-error-gate', { exits: remedyGate.exits });
    if (!remedyGate.exits.includes(1) || !remedyGate.joined.includes('TS2322')) {
      return simWorldFailure(`Expected gate failure for TS2322 in doctor-remedy.ts, got exits=${JSON.stringify(remedyGate.exits)}`, 'remedy gate passed TS2322');
    }

    return { ok: true };
  },
}];
