import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { carryProof } from '../../ux-sim/sim-world/supervisors/GOAL-TRAIN-CHEAP-CHECK-CARRY-ACROSS-MAIN-V2-PROOF.js';
import type { LandDeps } from '../land-graph.js';
import { OpsValueStore } from '../../kit/ops-values/store.js';
import { livePorts, loadLandTrainPolicyFile } from './live.js';
import { parseLandTrainPolicy } from './plan.js';

test('cheap checks follow the parked head through serveQueue', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cheap-carry-'));
  try {
    const result = await carryProof(root);
    expect(result.ok, JSON.stringify(result)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('the live merge door keeps a GREEN across an unrelated main commit and refuses an overlapping one', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-outlives-main-'));
  const origin = join(root, 'origin'), repo = join(root, 'repo'), tools = join(root, 'tools');
  const run = (cwd: string, ...args: string[]) => {
    const r = Bun.spawnSync(['git', '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd });
    if (r.exitCode) throw Error(r.stderr.toString());
    return r.stdout.toString().trim();
  };
  const commit = (path: string, text: string) => {
    writeFileSync(join(origin, path), text); run(origin, 'add', '.'); run(origin, 'commit', '-qm', path);
    return run(origin, 'rev-parse', 'HEAD');
  };
  try {
    for (const dir of [origin, tools]) mkdirSync(dir);
    run(origin, 'init', '-qb', 'main');
    const main = commit('own.ts', 'one\n');
    run(origin, 'checkout', '-qb', 'change');
    const head = commit('own.ts', 'two\n');
    run(origin, 'checkout', '-q', 'main');
    run(root, 'clone', '-q', origin, repo);
    writeFileSync(join(tools, 'op-direct-land-v2.sh'), 'exit 0\n');
  // the system lands only what the operator opened: its share, the kinds and how many
  {
    const store = OpsValueStore.open(join(root, 'state'))!;
    try { for (const [key, value] of [['system_share_pct', 100], ['system_lands.named', 'other'], ['system_lands.left', 9]] as const) store.set(`land-train.yaml#${key}`, value, 'OP', 'sim', null, new Date().toISOString()); } finally { store.close(); }
  }
    const ports = livePorts(parseLandTrainPolicy(loadLandTrainPolicyFile()), {
      stateRoot: join(root, 'state'), seatState: root, tools, repo, ledgerFile: join(root, 'train.jsonl'), landLock: join(root, 'land.lock'),
      predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md'),
    }, () => {}, { stateRoot: join(root, 'state') } as LandDeps);
    const car = { pr: 17, head, files: ['own.ts'], changedLines: 1, priorRefusals: 0, receipt: 'green', boarding: true } as never;
    const land = async () => (await ports.land(car, { main, commit: head, prs: { 17: head }, checks: 'fixture' })).landed;
    commit('other.ts', 'main moved\n'); // not fetched yet: the door has to read it from origin
    expect(await land()).toBe(true);
    commit('own.test.ts', 'main paired a test\n');
    expect(await land()).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
