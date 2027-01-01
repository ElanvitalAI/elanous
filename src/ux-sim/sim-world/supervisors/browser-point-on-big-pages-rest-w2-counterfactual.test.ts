import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { simCli } from '../../in-process-cli.js';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Run the shipped scene in an isolated checkout, with only the product fix removed.
test('the W2 scene rejects the click without the geometry limit fix and passes when restored', async () => {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const temp = mkdtempSync(join(tmpdir(), 'browser-big-page-cut-'));
  const checkout = join(temp, 'checkout');
  try {
    const archive = join(temp, 'head.tar');
    execFileSync('git', ['archive', '--format=tar', `--output=${archive}`, 'HEAD'], { cwd: root, stdio: 'pipe' });
    mkdirSync(checkout);
    execFileSync('tar', ['-xf', archive, '-C', checkout], { stdio: 'pipe' });
    symlinkSync(join(root, 'node_modules'), join(checkout, 'node_modules'), 'dir');
    const scene = 'src/ux-sim/sim-world/supervisors/browser-point-on-big-pages.ts';
    copyFileSync(join(root, scene), join(checkout, scene));
    // This unrelated duplicate fixture prevents the simulator registry from loading;
    // omit it only from the temporary checkout used by this isolated scene.
    require('node:fs').rmSync(join(checkout, 'src/ux-sim/worlds/expect/supervisors/goal-clear-fu-49225-proof.json'));
    const w2Scene = 'src/ux-sim/sim-world/supervisors/browser-point-on-big-pages-rest-w2.ts';
    copyFileSync(join(root, w2Scene), join(checkout, w2Scene));
    const policy = join(checkout, 'graphs/policies/browser-page-interaction.yaml');
    const original = readFileSync(policy, 'utf8');
    expect(original.split('screenshot_geometry_nodes: 4000')).toHaveLength(2);
    writeFileSync(policy, original.replace('screenshot_geometry_nodes: 4000', 'screenshot_geometry_nodes: 2000'));
    const result = await simCli(['sim', 'run', 'supervisors/BROWSER-POINT-ON-BIG-PAGES-REST-W2', '--cell', 'BROWSER-POINT-ON-BIG-PAGES-REST-W2'], {
      mode: 'spawn', entrypoint: join(checkout, 'bin/elanous.mjs'), cwd: checkout,
      stateRoot: join(temp, 'state'), allowPaths: [['sim', 'run']], timeoutMs: 120_000,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('pass 0/5');
    expect(result.stderr).toContain('the selected button was clicked exactly once');
    writeFileSync(policy, original);
    const restored = await simCli(['sim', 'run', 'supervisors/BROWSER-POINT-ON-BIG-PAGES-REST-W2', '--cell', 'BROWSER-POINT-ON-BIG-PAGES-REST-W2'], {
      mode: 'spawn', entrypoint: join(checkout, 'bin/elanous.mjs'), cwd: checkout,
      stateRoot: join(temp, 'restored-state'), allowPaths: [['sim', 'run']], timeoutMs: 120_000,
    });
    expect(restored.exitCode).toBe(0);
    expect(restored.stdout).toContain('GREEN supervisors:supervisors/BROWSER-POINT-ON-BIG-PAGES-REST-W2');
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}, 180_000);
