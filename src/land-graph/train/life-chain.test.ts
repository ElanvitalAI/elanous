import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt } from '../../git-fs/smart-run.js';
import { appendReceiptRow, readReceiptRows } from '../../kit/receipt/index.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy } from '../../kit/receipt-identity/index.js';
import type { LandDeps } from '../land-graph.js';
import { OpsValueStore } from '../../kit/ops-values/store.js';
import { livePorts, loadLandTrainPolicyFile, trainLifeIdentity } from './live.js';
import { parseLandTrainPolicy } from './plan.js';

const odi = 'a'.repeat(40);
const currentOdi = 'b'.repeat(40);
const row = { kind: 'contract', goal: 'goal-one', pr: 17, odi, head: 'old-head' };

test('live land port records a batch landing only when the land command succeeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-life-port-'));
  const repo = join(root, 'repo');
  const stateRoot = join(root, 'state');
  const tools = join(root, 'tools');
  mkdirSync(repo); mkdirSync(tools); mkdirSync(join(stateRoot, 'land-graph', 'train-receipts'), { recursive: true });
  const git = (...args: string[]) => {
    const out = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (out.status !== 0) throw new Error(out.stderr);
    return out.stdout.trim();
  };
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(repo, 'base'), 'base\n'); git('add', 'base'); git('commit', '-qm', 'base');
    const main = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', main);
    git('checkout', '-qb', 'change'); writeFileSync(join(repo, 'own'), 'change\n'); git('add', 'own'); git('commit', '-qm', 'own');
    const head = git('rev-parse', 'HEAD');
    const measured = createReceiptIdentity({ git: gitAt(repo), policy: loadReceiptIdentityPolicy }).of(head);
    if (!measured.ok) throw new Error(measured.reason);
    const ledger = join(stateRoot, 'land-graph', 'receipts.jsonl');
    const orderLedger = join(stateRoot, 'land-order-ledger.jsonl');
    git('remote', 'add', 'origin', repo);
    git('update-ref', 'refs/pull/17/head', head);
    let body = '## CONTRACT\n```yaml\ncontract: goal-contract@1\ngoal: goal-one\ncore:\n  - id: C1\n    claim: same chain\n    security4: none\n    proof: { kind: test, ref: test/example.test.ts, status: exists }\nedges: []\nedges_none_reason: none\n```\n';
    const deps = {
      stateRoot,
      prNow: async () => ({ number: 17, head, state: 'OPEN', draft: false, base: 'main', body }),
      receipt: () => ({ dir: 'green' }),
      reviewHold: () => ({ admit: true, via: 'clear' }),
    } as unknown as LandDeps;
    const tool = join(tools, 'op-direct-land-v2.sh');
    writeFileSync(tool, 'exit 1\n');
  // the system lands only what the operator opened: its share, the kinds and how many
  {
    const store = OpsValueStore.open(stateRoot)!;
    try { for (const [key, value] of [['system_share_pct', 100], ['system_lands.named', 'other'], ['system_lands.left', 9]] as const) store.set(`land-train.yaml#${key}`, value, 'OP', 'sim', null, new Date().toISOString()); } finally { store.close(); }
  }
    const ports = livePorts(parseLandTrainPolicy(loadLandTrainPolicyFile()), {
      stateRoot, seatState: root, tools, repo, ledgerFile: join(root, 'train.jsonl'), landLock: join(root, 'land.lock'),
      predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md'),
    }, () => {}, deps);
    const car = { pr: 17, head, files: ['own'], changedLines: 1, priorRefusals: 0, receipt: 'green' };
    const receipt = { main, commit: head, prs: { '17': head }, checks: 'fixture', unmeasured: 'pre-tsc: timeout' };
    if (!ports.verifyReceipt) throw new Error('live receipt verification unavailable');
    expect(await ports.verifyReceipt(car)).not.toHaveProperty('why');
    expect(await ports.verifyReceipt(car)).not.toHaveProperty('why');
    expect(readReceiptRows<{ kind: string }>(ledger).map(row => row.kind)).toEqual(['contract']);
    expect((await ports.land(car, receipt)).landed).toBe(false);
    expect(existsSync(orderLedger)).toBe(false);
    expect(readReceiptRows<{ kind: string }>(ledger).map(row => row.kind)).toEqual(['contract', 'train']);
    const argsFile = join(root, 'landing-args.json');
    writeFileSync(tool, `printf '%s' "$3" > '${argsFile}'\nexit 0\n`);
    expect((await ports.land(car, receipt)).landed).toBe(true);
    expect(readFileSync(argsFile, 'utf8')).toContain('NOT MEASURED (pre-tsc: timeout)');
    expect(JSON.parse(readFileSync(join(stateRoot, 'land-graph', 'train-receipts', `${head.slice(0, 12)}.json`), 'utf8')).unmeasured).toBe('pre-tsc: timeout');
    expect(readFileSync(orderLedger, 'utf8').trim().split('\n').map(line => JSON.parse(line))).toEqual([{
      pr: 17,
      head,
      gateBase: main,
      cardId: '',
      reviewVerdict: 'missing',
      mustFix: null,
      landOk: true,
      landClass: null,
      at: expect.any(String),
    }]);
    const rows = readReceiptRows<{ kind: string; goal: string; pr: number; odi: string }>(ledger);
    expect(rows.map(row => row.kind)).toEqual(['contract', 'train', 'train', 'land']);
    expect(rows.every(row => row.goal === 'goal-one' && row.pr === 17 && row.odi === measured.patchId)).toBe(true);
    appendReceiptRow(ledger, { kind: 'contract', goal: 'goal-two', pr: 17, odi: measured.patchId, head });
    body = body.replace('goal-one', 'goal-three');
    expect(await ports.verifyReceipt(car)).not.toHaveProperty('why');
    expect(readReceiptRows<{ goal: string }>(ledger).some(row => row.goal === 'goal-three')).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90_000);

test('train carries the contract identity across an equal own-change-lines head', () => {
  const actual = trainLifeIdentity([row], 17, 'new-head', currentOdi, (a, b) => a === 'old-head' && b === 'new-head');
  expect(actual).toEqual({ goal: 'goal-one', pr: 17, odi });
});

test('train rejects changed or ambiguous contract identities', () => {
  expect(trainLifeIdentity([row], 17, 'new-head', currentOdi, () => false)).toBeNull();
  expect(trainLifeIdentity([row, { ...row, goal: 'other' }], 17, 'new-head', odi, () => true)).toBeNull();
  expect(trainLifeIdentity([row], 18, 'new-head', odi, () => true)).toBeNull();
});
