import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { OpsValueStore } from '../../kit/ops-values/store.js';
import type { PreparedLand } from './body.js';
import type { LandDeps } from '../land-graph.js';
import { FAST_CHECKS } from './fast-lane.js';
import { livePorts, loadLandTrainPolicyFile } from './live.js';
import { parseLandTrainPolicy } from './plan.js';

test('prepared guards run before the lock and the merge door rechecks a hold', async () => {
  const root = mkdtempSync(join(tmpdir(), 'prepare-land-test-'));
  try {
    const repo = join(root, 'repo'), stateRoot = join(root, 'state'), tools = join(root, 'tools');
    mkdirSync(repo); mkdirSync(tools);
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(['git', '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo });
      if (r.exitCode) throw Error(r.stderr.toString());
      return r.stdout.toString().trim();
    };
    git('init', '-qb', 'main'); writeFileSync(join(repo, 'base'), 'base'); git('add', '.'); git('commit', '-qm', 'base');
    const main = git('rev-parse', 'HEAD');
    git('checkout', '-qb', 'change'); writeFileSync(join(repo, 'own'), 'change'); git('add', '.'); git('commit', '-qm', 'change');
    const head = git('rev-parse', 'HEAD'); git('update-ref', 'refs/pull/17/head', head); git('remote', 'add', 'origin', repo);
    git('update-ref', 'refs/remotes/origin/main', main);
    const script = join(root, 'child.sh'), runDir = join(root, 'run'), merged = join(root, 'merged'), rc = join(root, 'rc');
    mkdirSync(runDir); writeFileSync(join(runDir, 'main'), main);
    const go = resolve(import.meta.dir, '../../land-guard/land-go.ts');
    writeFileSync(script, `#!/bin/sh\necho child >> '${root}/starts'\n[ -e /dev/fd/3 ] && echo locked >> '${root}/lock-inherited'\n[ -f '${root}/refuse' ] && { echo 'REFUSE guard'; exit 1; }\nOPS_IN_PR=17 OPS_IN_HEAD='${head}' OPS_RUN_DIR='${runDir}' bun '${go}'\nrc=$?\necho "$rc" > '${rc}'\n[ "$rc" = 0 ] || exit "$rc"\necho merge >> '${merged}'\n`);
    const store = OpsValueStore.open(stateRoot)!;
    try { for (const [key, value] of [['system_share_pct', 100], ['system_lands.named', 'other'], ['system_lands.left', 9]] as const) store.set(`land-train.yaml#${key}`, value, 'OP', 'sim', null, new Date().toISOString()); } finally { store.close(); }
    const deps = { stateRoot, reviewHold: () => ({ admit: true, via: 'clear' }) } as unknown as LandDeps;
    const ports = livePorts(parseLandTrainPolicy(loadLandTrainPolicyFile()), { stateRoot, seatState: root, tools, repo,
      ledgerFile: join(root, 'train.jsonl'), landLock: join(root, 'land.lock'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md'), landDirect: ['sh', script] }, () => {}, deps,
      { spacingMs: 0, now: Date.now, cooldownUntil: () => 0, wait: async ms => { await Bun.sleep(ms); } });
    const car = { pr: 17, head, files: ['own'], changedLines: 1, priorRefusals: 0, receipt: 'green' };
    const receipt = { main, commit: head, prs: { 17: head }, checks: FAST_CHECKS };
    writeFileSync(join(root, 'refuse'), '1');
    const mergePrepared = async (p: PreparedLand) => 'result' in p ? p.result : p.merge();
    const refused = await ports.prepareLand!(car, receipt);
    expect((await mergePrepared(refused)).landed).toBe(false);
    expect(existsSync(join(root, 'land.lock'))).toBe(false);
    rmSync(join(root, 'refuse'));
    const held = await ports.prepareLand!(car, receipt);
    writeFileSync(join(stateRoot, 'land-graph', 'holds.json'), JSON.stringify({ 17: { by: 'OP', reason: 'hold' } }));
    expect((await mergePrepared(held)).landed).toBe(false);
    expect(readFileSync(rc, 'utf8').trim()).toBe('75');
    expect(existsSync(merged)).toBe(false);
    writeFileSync(join(stateRoot, 'land-graph', 'holds.json'), '{}');
    const passed = await ports.prepareLand!(car, receipt);
    expect((await mergePrepared(passed)).landed).toBe(true);
    expect(readFileSync(merged, 'utf8').trim().split('\n')).toHaveLength(1);
    expect((await ports.land(car, receipt)).landed).toBe(true);
    expect(readFileSync(merged, 'utf8').trim().split('\n')).toHaveLength(2);
    expect(readFileSync(join(root, 'starts'), 'utf8').trim().split('\n')).toHaveLength(4);
    expect(readFileSync(join(root, 'lock-inherited'), 'utf8').trim().split('\n')).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
