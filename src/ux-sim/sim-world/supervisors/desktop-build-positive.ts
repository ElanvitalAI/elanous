// The release graph starts its real daily desktop-build CLI. Only external Mac tools are simulated.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRun, loadRun, readLedger, runDir, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { desktopReleasePolicy } from '../../../../scripts/release-loop/desktop-build-node.js';

export async function desktopBuildPositive(root: string, seed: number) {
  const policy = desktopReleasePolicy();
  const stateRoot = join(root, 'state'), prepared = join(root, 'prepared'), dist = join(prepared, policy.cli_dir), bin = join(root, 'bin');
  const trace = join(root, 'trace'), cut = join(root, 'cut.sha');
  mkdirSync(dist, { recursive: true }); mkdirSync(bin, { recursive: true }); mkdirSync(stateRoot, { recursive: true });
  const version = `0.4.${27 + seed}`, commit = 'a'.repeat(40);
  writeFileSync(cut, commit);
  writeFileSync(join(dist, policy.cli_package), 'fixture cli');
  writeFileSync(join(prepared, policy.release_manifest), JSON.stringify({ version, tag: `v${version}`, sourceCommit: commit, distDir: dist, publicRepo: 'example/elanous' }));
  const fixture = fileURLToPath(new URL('./desktop-build-external-fixture.ts', import.meta.url));
  for (const tool of ['git', 'env', 'eln', 'security', 'codesign', 'xcrun', 'spctl', 'bun'])
    writeFileSync(join(bin, tool), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fixture)} "$0" "$@"\n`, { mode: 0o755 });
  const cli = fileURLToPath(new URL('../../../../scripts/release-loop/desktop-build-node.ts', import.meta.url));
  const now = new Date('2026-12-23T13:00:00.000Z');
  const clock = { rehearsalAt: '2026-12-23T11:00:00.000Z', cutAt: '2026-12-23T12:00:00.000Z', publishAt: '2026-12-23T16:00:00.000Z' };
  const planOptions = { repo: root, railHqHost: null, pregateHosts: ['sim-host'], pregateHost: 'sim-host' };
  const run = createRun(stateRoot, { version, quick: true, prepDir: prepared, clock }, now, planOptions);
  // Earlier graph nodes are outside this scene; their prerequisite receipt is isolated to this fixture.
  for (const [id, step] of Object.entries(run.steps)) if (id !== 'desktop-build') step.status = 'done';
  saveRun(stateRoot, run);
  let exit: number | null = null, output = '', started = false;
  const deps: ExecDeps = {
    now: () => now, stateRoot, mode: () => 'live', planOptions,
    probes: { now: () => now, watch: async () => null, mtimeMs: () => null, readJson: () => null, readLines: () => [],
      cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
      publishedVersions: async () => [], installedVersion: async () => null },
    detect: async () => null, alive: () => false, post: () => 'msg#1',
    start: (step, _cmd, logPath, rcPath) => {
      if (step.id !== 'desktop-build') throw new Error(`unexpected step ${step.id}`);
      started = true;
      const receipt = join(dirname(rcPath), 'desktop-build.receipt.json');
      const built = spawnSync(process.execPath, [cli, '--daily', 'desktop-build', version, prepared, cut], {
        encoding: 'utf8', timeout: 60_000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`,
          SCENE_BUILD_SUCCESS: '1', SCENE_EXTERNAL_TRACE: trace, ELANOUS_RELEASE_STEP_RECEIPT: receipt,
          ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', NODE_ENV: 'test' },
      });
      exit = built.status; output = built.stdout + built.stderr;
      writeFileSync(logPath, output); writeFileSync(rcPath, String(exit ?? 2));
      return 1001;
    },
  };
  await tickRelease(version, deps);
  assert.ok(started, `C1 expected graph to start desktop-build, observed ${JSON.stringify(loadRun(stateRoot, version)?.steps['desktop-build'])}`);
  const before = loadRun(stateRoot, version)?.steps['desktop-build'];
  await tickRelease(version, deps);
  const after = loadRun(stateRoot, version)?.steps['desktop-build'];
  const logs = join(runDir(stateRoot, version), 'logs');
  const events = existsSync(trace) ? readFileSync(trace, 'utf8') : '';
  assert.equal(exit, 0, `U1 expected desktop-build exit 0, observed ${exit}: ${output}`);
  assert.match(events, /before-install win-sharp=false/, `U1 expected missing win32 sharp before install, observed ${events}`);
  assert.match(events, /mac-dmg-created/, `U1 expected dmg output, observed ${events}`);
  assert.match(events, /windows-build win-sharp=true/, `U1 expected prepared win32 sharp and completed Windows build, observed ${events}`);
  const receipt = JSON.parse(readFileSync(join(logs, 'desktop-build.receipt.json'), 'utf8'));
  const result = JSON.parse(readFileSync(join(logs, 'desktop-build.output.json'), 'utf8'));
  assert.equal(receipt.outcome, 'ok', `C1 expected successful desktop-build receipt, observed ${JSON.stringify(receipt)}`);
  assert.ok(result.assets.some((asset: { name: string }) => asset.name.endsWith('.dmg') && existsSync(join(result.assetsDir, asset.name))), `U1 expected staged dmg, observed ${JSON.stringify(result.assets)}`);
  assert.equal(before?.status, 'running', `C1 expected first graph round running, observed ${JSON.stringify(before)}`);
  assert.equal(after?.status, 'done', `C1 expected persisted desktop-build done next round, observed ${JSON.stringify(after)}`);
  assert.equal(after?.exit, 0, `C1 expected persisted exit 0, observed ${JSON.stringify(after)}`);
  const row = readLedger(stateRoot, version).find(entry => entry.kind === 'step-done' && entry.step === 'desktop-build');
  assert.ok(row && row.exit === 0 && row.outcome === 'ok' && row.commit === commit,
    `C1 expected persisted step-done receipt for the cut, observed ${JSON.stringify(row)}`);
  return { exit, events, receipt, after };
}
