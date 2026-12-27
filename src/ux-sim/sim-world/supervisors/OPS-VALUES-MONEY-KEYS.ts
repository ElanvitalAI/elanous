import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runOpsValuesGate } from '../../../../scripts/ratchets/ops-values-yaml-only.js';
import {
  buildCache,
  opsCachePath,
  opsRegistryPath,
  resetOpsValuesMemo,
  snapshotState,
  writeCacheFile,
} from '../../../kit/ops-values/reader.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { moneyScene } from './GOAL-OPS-VALUES-MONEY-KEYS-PROOF.js';

function exerciseSnapshotFailClosed(root: string): {
  matched: string;
  stale: string;
  edited: string;
  absent: string;
} {
  mkdirSync(root, { recursive: true });
  const store = OpsValueStore.open(root)!;
  try {
    const rev = store.set(
      'vm-budget.yaml#monthly_cap_krw',
      2800000,
      'CROWN',
      'CEO «snapshot fail-closed check»',
      null,
      '2026-12-23T00:00:00.000Z',
    );
    const rows = store.current();
    assert.equal(rev, store.rev());
    writeCacheFile(root, buildCache(rows, rev, new Date('2026-12-23T00:00:00.000Z'), 'ledger@sim'));
    const matched = snapshotState(root, rev);
    assert.equal(matched, `matches rev ${rev}`);

    const stale = snapshotState(root, rev + 1);
    assert.match(stale, /^stale \(rev /);

    const cacheFile = opsCachePath(root);
    writeFileSync(cacheFile, readFileSync(cacheFile, 'utf8').replace('2800000', '9999999'));
    const edited = snapshotState(root, rev);
    assert.match(edited, /^edited \(checksum mismatch\)/);

    rmSync(cacheFile, { force: true });
    const absent = snapshotState(root, rev);
    assert.equal(absent, 'absent');

    return { matched, stale, edited, absent };
  } finally {
    store.close();
    resetOpsValuesMemo();
  }
}

export function exerciseMoneyYamlRatchet(cwd: string): string[] {
  const policies = join(cwd, 'graphs/policies');
  mkdirSync(policies, { recursive: true });
  copyFileSync(opsRegistryPath(), join(policies, 'ops-values.yaml'));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Sim',
        '-c',
        'user.email=sim@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      { cwd },
    );
  git('init', '-q');
  const vmBudget = join(policies, 'vm-budget.yaml');
  writeFileSync(vmBudget, 'monthly_cap_krw: 5600000\n');
  git('add', 'graphs');
  git('commit', '-qm', 'baseline');

  const log: string[] = [];
  const gate = (base: string) => runOpsValuesGate({ cwd, base, prBody: '', log: line => log.push(line) });
  assert.equal(gate('HEAD'), 0);

  writeFileSync(vmBudget, 'monthly_cap_krw: 2800000\n');
  git('commit', '-qam', 'move money key in yaml');
  assert.equal(gate('HEAD^'), 1);
  assert.equal(runOpsValuesGate({ cwd, base: 'HEAD^', prBody: 'ops-default-change: new baseline for every install', log: line => log.push(line) }), 1);
  assert.ok(log.some(line => line.includes('vm-budget.yaml#monthly_cap_krw')));
  return log;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OPS-VALUES-MONEY-KEYS',
    title: 'Money keys require CEO signature, snapshots fail-closed on stale/edited/absent, and YAML ratchet blocks moves',
    async run(ctx) {
      try {
        const ledger = await moneyScene(join(ctx.universeRoot, 'ledger'));
        const snapshot = exerciseSnapshotFailClosed(join(ctx.universeRoot, 'snapshot'));
        const ratchetLog = exerciseMoneyYamlRatchet(join(ctx.universeRoot, 'ratchet'));
        ctx.recorder.event('ops-values-money-keys.verified', {
          scene: ctx.scenarioId,
          ledger,
          snapshot,
          ratchetRefused: ratchetLog.length > 0,
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.message : String(error));
      }
    },
  },
];
