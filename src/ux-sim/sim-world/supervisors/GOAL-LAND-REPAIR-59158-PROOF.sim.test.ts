import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { majoritySpotInstall, majoritySpots } from './GOAL-FLEET-CANARY-AFTER-RAIL-PROOF.js';

test('PR #59158 repair and landing receipt scene runs through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-59158-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-59158-PROOF',
      seeds: [1],
      isolate: 'inline',
      parent,
      publish: () => null,
      sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict }).toEqual({ graphStatus: 'done', verdict: 'green' });
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-59158-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);

test('both merged majority spot paths retain their receipts and failure pins', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'merged-majority-'));
  try {
    const install = await majoritySpotInstall(join(parent, 'install'));
    expect([install.rc, install.failureRc]).toEqual([0, 1]);
    expect(install.isolated.filter(row => row.disposable).map(row => row.host).sort()).toEqual(['spot-1', 'spot-2', 'spot-3', 'spot-4']);
    expect(install.installed.filter(host => install.spots.includes(host))).toEqual([]);
    expect(install.spots.filter(host => install.errors.some(line => line.includes(host)))).toEqual(['spot-1', 'spot-2', 'spot-3', 'spot-4']);
    expect(install.queued).toBe(true);
    expect(install.canary?.reason).toBe('ok');
    expect(install.canary?.host && install.installed.includes(install.canary.host) && !install.spots.includes(install.canary.host)).toBe(true);
    expect([install.firstPin, install.lastPin]).toEqual([install.sha, install.sha]);
    const spot = await majoritySpots(join(parent, 'spots'));
    expect([spot.initial, spot.rc, spot.failed]).toEqual([0, 0, 1]);
    expect(spot.names).toEqual(['spot-1', 'spot-2', 'spot-3', 'spot-4']);
    expect(spot.excluded).toEqual(['spot-1', 'spot-2', 'spot-3', 'spot-4']);
    expect(spot.replacementReasons).toEqual([
      'its copy of the source does not have this commit: replace the server',
      'its copy of the source does not have this commit: replace the server',
      'its copy of the source does not have this commit: replace the server',
      'its copy of the source does not have this commit: replace the server',
    ]);
    expect(spot.leftBehind).toEqual([['spot-1', spot.sha], ['spot-2', spot.sha], ['spot-3', spot.sha], ['spot-4', spot.sha]]);
    expect(spot.received).toBe(true);
    expect([spot.installedPin, spot.afterFailure]).toEqual([spot.sha, spot.sha]);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);

test('overlapping majority spot receipts stay isolated', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'merged-majority-overlap-'));
  try {
    const [left, right] = await Promise.all([
      majoritySpots(join(parent, 'left')),
      majoritySpots(join(parent, 'right')),
    ]);
    expect([left.received, right.received]).toEqual([true, true]);
    expect([left.failed, right.failed]).toEqual([1, 1]);
    expect(left.afterFailure).toBe(left.sha);
    expect(right.afterFailure).toBe(right.sha);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);

test('spot canary publishes without a global git identity', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'spot-no-git-identity-'));
  const keys = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_COUNT', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL'];
  const previous = keys.map(key => process.env[key]);
  try {
    const config = join(parent, 'empty-gitconfig');
    await Bun.write(config, '');
    for (const key of keys) delete process.env[key];
    process.env.GIT_CONFIG_GLOBAL = config;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    const spot = await majoritySpots(join(parent, 'spots'));
    expect(spot.received).toBe(true);
    expect([spot.initial, spot.rc, spot.failed]).toEqual([0, 0, 1]);
    expect([spot.installedPin, spot.afterFailure]).toEqual([spot.sha, spot.sha]);
  } finally {
    keys.forEach((key, i) => {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    });
    rmSync(parent, { recursive: true, force: true });
  }
// source: #60533 — the existing end-to-end scene uses this same timeout.
}, 120_000);
