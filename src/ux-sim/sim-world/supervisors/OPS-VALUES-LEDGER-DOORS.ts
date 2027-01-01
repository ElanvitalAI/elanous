import { sceneClient } from './GOAL-MONEY-LEDGER-NEXUS-CRUD-PROOF.js';
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { runOpsValuesGate } from '../../../../scripts/ratchets/ops-values-yaml-only.js';
import { elanousStateRoot } from '../../../autopilot/state-paths.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { registerOpsValueCommands } from '../../../cli/ops-value-cli.js';
import { loadClaudeHandsPolicy } from '../../../kit/claude-hands/index.js';
import { liveHandPoolScalePolicy } from '../../../kit/hand-pool-scale/live.js';
import { llmActivePool, resetLlmPackCache } from '../../../kit/resource-facts/llm-pack.js';
import { loadMix, resetLivePacing } from '../../../kit/resource-facts/llm-mix.js';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { opsRegistryPath, resetOpsValuesMemo, opsCachePath, resolveOpsValues, setOpsValue, showRows, syncSnapshot, unsetOpsValue, withOpsValues } from '../../../kit/ops-values/live.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MAX = 'burst-actuators.yaml#hand_pool.max_hands';
const MIN = 'burst-actuators.yaml#hand_pool.min_hands';

async function exerciseCli(root: string) {
  const previous = process.env.ELANOUS_STATE_DIR;
  const previousConfig = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  const exit = process.exitCode;
  process.env.ELANOUS_STATE_DIR = root;
  setElanousConfigDir(root);
  try {
    assert.equal(elanousStateRoot(), root);
    const set = async (key: string, value: string, status = 0, by = 'GUARDIAN', why = 'synthetic demand') => {
      const cli = new Command();
      registerOpsValueCommands(cli, () => sceneClient());
      process.exitCode = 0;
      await cli.parseAsync(['ops-value', 'set', key, value, '--by', by, '--why', why, '--json'], { from: 'user' });
      assert.equal(process.exitCode, status, key);
    };
    const budget = 'burst-actuators.yaml#hand_pool.budget_usd_per_day';
    const paid = 'llm/hands.yaml#claude_code.scale.max';
    const shares = () => loadMix().policy?.mix['hand-easy']?.subscription;
    assert.notEqual(liveHandPoolScalePolicy().maxHands, 53);
    assert.notEqual(llmActivePool()?.size, 17);
    assert.notEqual(llmActivePool()?.models['claude-acp'], 3);
    assert.notEqual(shares()?.luna, 40);
    await set(MAX, '53');
    await set('llm/hands.yaml#active_pool.size', '17');
    await set('llm/hands.yaml#active_pool.models', '{"claude-acp":3,"gemini-acp":14}');
    await set('llm/mix.yaml#mix.hand-easy.subscription', '{"luna":40,"glm-flash":30,"grok":20,"or-glm-flash":5,"or-luna":3,"or-glm":2}');
    await set(MAX, '999', 3);
    await set(budget, '900', 3);
    const signed = 'CEO «synthetic paid hand limit»';
    const ceiling = () => loadClaudeHandsPolicy().scale.max;
    assert.equal(ceiling(), 0);
    await set(paid, '2', 3, 'DIRECTOR');
    await set(paid, '2', 3, 'GUARDIAN', signed);
    await set(paid, '2.5', 3, 'DIRECTOR', signed);
    await set(paid, '5', 3, 'DIRECTOR', signed);
    assert.equal(ceiling(), 0);
    await set(paid, '2', 0, 'DIRECTOR', signed);
    assert.equal(ceiling(), 2);
    assert.equal(liveHandPoolScalePolicy().maxHands, 53);
    assert.equal(llmActivePool()?.size, 17);
    assert.equal(llmActivePool()?.models['claude-acp'], 3);
    assert.deepEqual(shares(), { luna: 40, 'glm-flash': 30, grok: 20, 'or-glm-flash': 5, 'or-luna': 3, 'or-glm': 2 });
    await set(budget, '10001', 3, 'DIRECTOR', signed);
    const store = OpsValueStore.open(root, { readonly: true })!;
    try {
      const moneyOutOfRange = store.history().filter(row => row.type === 'rejected')[0];
      assert.equal(moneyOutOfRange?.key, budget);
      assert.match(moneyOutOfRange!.error!, /outside/);
      const audit = store.history().filter(row => row.type === 'rejected').reverse();
      audit.pop();
      assert.deepEqual(audit.map(row => row.key), [MAX, budget, paid, paid, paid, paid]);
      assert.match(audit[0]!.error!, /outside/);
      assert.match(audit[1]!.error!, /CEO quote/);
      assert.match(audit[2]!.error!, /CEO quote/);
      assert.match(audit[3]!.error!, /CEO quote/);
      assert.match(audit[4]!.error!, /whole number/);
      assert.match(audit[5]!.error!, /outside/);
      assert.equal(resolveOpsValues(root).rows.length, 5);
      return { maxHands: liveHandPoolScalePolicy().maxHands, activePool: llmActivePool()?.size, lunaShare: shares()?.luna, claudeHands: ceiling(), refused: audit.map(row => row.key) };
    } finally { store.close(); }
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
    if (previousConfig === undefined) resetElanousConfigDir();
    else setElanousConfigDir(previousConfig, previousSource);
    process.exitCode = exit ?? 0;
    resetOpsValuesMemo();
    resetLlmPackCache();
    resetLivePacing();
  }
}

function exerciseRatchet(cwd: string) {
  const policies = join(cwd, 'graphs/policies');
  mkdirSync(policies, { recursive: true });
  copyFileSync(opsRegistryPath(), join(policies, 'ops-values.yaml'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd });
  git('init', '-q');
  const file = join(policies, 'burst-actuators.yaml');
  writeFileSync(file, 'hand_pool: { max_hands: 30 }');
  mkdirSync(join(policies, 'llm'));
  const hands = join(policies, 'llm/hands.yaml');
  writeFileSync(hands, 'claude_code: { scale: { max: 0 } }');
  git('add', 'graphs');
  git('commit', '-qm', 'baseline');
  const log: string[] = [];
  const gate = (base: string) => runOpsValuesGate({ cwd, base, prBody: '', log: line => log.push(line) });
  assert.equal(gate('HEAD'), 0);
  writeFileSync(hands, 'claude_code: { scale: { max: 2 } }');
  const registry = join(policies, 'ops-values.yaml');
  writeFileSync(registry, readFileSync(registry, 'utf8').split('\n')
    .filter(line => !line.includes('llm/hands.yaml#claude_code.scale.max')).join('\n'));
  git('commit', '-qam', 'drop paid rule and raise ceiling');
  assert.equal(gate('HEAD^'), 1);
  assert.ok(log.some(line => line.includes('llm/hands.yaml#claude_code.scale.max')));
  log.length = 0;
  writeFileSync(file, 'hand_pool: { max_hands: 53 }');
  git('commit', '-qam', 'raise pool');
  assert.equal(gate('HEAD^'), 1);
  assert.ok(log.some(line => line.includes("eln ops-value set burst-actuators.yaml#hand_pool.max_hands '53'")));
}

/** Synthetic operator events exercise the same ledger doors and reader hook as production. */
export async function runOpsValuesLedgerDoors(stateRoot: string) {
  const now = new Date('2026-12-18T12:00:00Z');
  const deps = { stateRoot, now };
  const doc = { hand_pool: { max_hands: 30, min_hands: 2 } };
  assert.equal(withOpsValues('burst-actuators.yaml', doc, deps), doc);
  const set = (key: string, value: number, by = 'OP', why = 'synthetic pressure', untilMs?: number) =>
    setOpsValue({ key, value, by, why, untilMs }, deps);
  assert.equal((await set(MAX, 60, 'OP', 'temporary pressure', now.getTime() + 3600000)).ok, true);
  assert.equal((withOpsValues('burst-actuators.yaml', doc, deps) as typeof doc).hand_pool.max_hands, 60);
  const refusals = [
    await set(MAX, 999),
    await set(MAX, 40, 'HAND-07'),
    await set(MAX, 40, 'OP', ' '),
    await set('burst-actuators.yaml#hand_pool.quarantine_h', 1),
    await set('burst-actuators.yaml#hand_pool.budget_usd_per_day', 900, 'GUARDIAN'),
    await set(MIN, 45),
  ];
  for (const r of refusals) assert.equal(r.ok, false);
  assert.match(refusals[5]!.error!, /after the expiry/);
  assert.equal((await set(MIN, 45, 'OP', 'temporary pressure', now.getTime() + 1800000)).ok, true);
  assert.equal((await unsetOpsValue(MAX, 'OP', 'synthetic unset', deps)).ok, false);
  const store = OpsValueStore.open(stateRoot)!;
  const rejected = store.history().filter(row => row.type === 'rejected');
  store.close();
  assert.equal(rejected.length, 7);
  assert.equal(resolveOpsValues(stateRoot).rows.length, 2);
  const cache = opsCachePath(stateRoot);
  writeFileSync(cache, readFileSync(cache, 'utf8').replace('value: 60', 'value: 150'));
  assert.match(showRows(deps).snapshot, /edited/);
  assert.equal((withOpsValues('burst-actuators.yaml', doc, deps) as typeof doc).hand_pool.max_hands, 60);
  const synced = syncSnapshot(deps);
  assert.equal(showRows(deps).snapshot, `matches rev ${synced.rev}`);
  const cli = await exerciseCli(join(stateRoot, 'cli'));
  exerciseRatchet(join(stateRoot, 'pr'));
  return { cli, rejected: rejected.length, rows: synced.values, rev: synced.rev };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPS-VALUES-LEDGER-DOORS',
  title: 'CLI writes change live pools and mix, audit refusals and block YAML value moves',
  async run(ctx) {
    try {
      ctx.recorder.event('ops-values.ledger-doors', await runOpsValuesLedgerDoors(ctx.universeRoot));
      return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(`Ledger door assertion failed: ${JSON.stringify({ actual: error.actual, expected: error.expected, stack: error.stack })}`);
      throw error;
    }
  },
}];
