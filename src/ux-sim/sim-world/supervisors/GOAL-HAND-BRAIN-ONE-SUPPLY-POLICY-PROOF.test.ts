import { expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runHandConvergeTick } from '../../../kit/hand-spawn/converge-tick.js';
import { CODEX_PROVIDER, loadHandsModels, loadHandSpawnPolicy, resolveModel } from '../../../kit/hand-spawn/policy.js';
import { agentArgv } from '../../../kit/hand-spawn/index.js';
import { accountHome, loadClaudeHandsPolicy } from '../../../kit/claude-hands/index.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { latestHandSupply, liveActivePool } from '../../../kit/resource-facts/active-pool-dynamic.js';
import { loadLlmAccountPack } from '../../../kit/resource-facts/llm-accounts.js';
import { decideLlmAccounts } from '../../../kit/resource-facts/llm-decide.js';
import { loadMix, packPacingCaps, paceRowsWithBudgets, payerFactors } from '../../../kit/resource-facts/llm-mix.js';
import { filterByActivePool, llmPackDir } from '../../../kit/resource-facts/llm-pack.js';

test('Guardian convergence → catalog launch, DSP admission and one audited mix per tick', async () => {
  const root = mkdtempSync(join(tmpdir(), 'supply-'));
  const dir = join(root, 'pack');
  const keys = ['ELANOUS_STATE_DIR', 'LLM_POLICY_PACK_DIR', 'LLM_ACCOUNT_POLICY_PACK'];
  const before = keys.map(k => process.env[k]);
  try {
    cpSync(llmPackDir(), dir, { recursive: true });
    process.env.ELANOUS_STATE_DIR = root;
    process.env.LLM_POLICY_PACK_DIR = dir;
    process.env.LLM_ACCOUNT_POLICY_PACK = dir;
    const now = Date.now(), policy = loadMix().policy!, loaded = loadLlmAccountPack();
    expect(loaded.errors).toEqual([]);
    const decision = decideLlmAccounts({ loaded, state: null, events: [], now: new Date(now) });
    const { caps, prepaidBudgets } = packPacingCaps();
    const agy = Object.keys(loaded.pack!.acpWindows!).find(p => policy.payers['agy-hand']?.split(':')[0] === p)!;
    const hands = loadHandsModels(), spawnPolicy = loadHandSpawnPolicy();
    const fuel = loadClaudeHandsPolicy();
    const tick = async (out = false, handAccount: string | null = null) => {
      // Separate pools require explicit usage evidence; a parent window cannot identify a model's capacity.
      const poolCaps = Object.fromEntries(Object.values(policy.payers).filter(p => p.startsWith(agy + ':')).map(p => [p, caps[agy]]));
      const events = Object.entries({ ...caps, ...poolCaps }).map(([id, cap]) => {
        const [provider, account = 'window'] = id.split(':');
        const burn = handAccount && provider === fuel.participation?.payer ? 0 : out ? 1 : provider === agy ? 0.05 : provider === CODEX_PROVIDER ? 0.45 : 1;
        return { provider: provider!, account, status: 'ok', usedPercent: cap === null ? null : cap * burn,
          resetsAt: now + 84 * 3_600_000, ...(cap === null ? { spentTodayUsd: 0, leftUsd: 100 } : {}) };
      });
      const rows = paceRowsWithBudgets(events, caps, policy, now, now, prepaidBudgets);
      const opened: string[] = [], host = root.split('/').pop()!;
      const at = new Date(now).toISOString();
      const gate = host + '-gate';
      const snapshot = await runHandConvergeTick({ stateRoot: root, healthRoot: root, now: () => now, desired: () => 1,
        supply: { decision, handAccount, pace: { policy, rows, factors: payerFactors(rows, policy, null), opPhase: null, phase: 'subscription', order: [] } },
        hosts: () => [gate, host].map(name => ({
          host: name, roles: ['hand'], tags: name === gate ? ['role:gate'] : [], ncpu: 8, load1: name === gate ? 0 : 1, loadAt: at,
          paid: false, paidApproved: false, health: 'healthy', source: 'ledger', hq: false, priority: 1, note: null,
          readiness: { at, verdict: 'ready', failed: [] },
        })),
        panes: async () => [], federation: { read: () => JSON.stringify({ hosts: { [gate]: {}, [host]: {} } }) }, openCell: () => null,
        spawn: async (target, word) => { expect(target).toBe(host); opened.push(word); return { outcome: 'spawned', seat: 'HAND-1', line: word }; },
        stop: async () => { throw Error('unexpected stop'); } });
      if (!opened.length) expect(snapshot.refused.join(' ')).toContain('no hand supply available');
      return opened;
    };
    const [first] = await tick();
    const plan = resolveModel(first!, spawnPolicy, hands);
    expect(plan.modelId.startsWith(agy + ':')).toBe(true);
    const pool = liveActivePool({ stateRoot: root });
    expect(filterByActivePool([{ seat: 'HAND-1', state: 'idle', model: plan.modelId, pacedBy: 'own-window' }], {}, pool).eligible).toHaveLength(1);
    expect(latestHandSupply(root)!.why.join(' ')).toContain('pace 0.9');
    expect(latestHandSupply(root)!.why.join(' ')).toContain('pace 0.1');
    expect(await tick(true)).toEqual([]);
    expect(filterByActivePool([{ seat: 'HAND-1', state: 'idle', model: plan.modelId, pacedBy: 'own-window' }], {}, liveActivePool({ stateRoot: root })).eligible).toHaveLength(0);
    const logins = Object.keys(fuel.accounts);
    expect(await tick(true, logins.find(k => !fuel.accounts[k]!.hands)!)).toEqual([]);
    const eligible = logins.find(k => fuel.accounts[k]!.hands)!;
    const [acp] = await tick(true, eligible);
    expect(hands.models[acp!]!.model.split(':')[0]).toBe(fuel.participation!.payer);
    expect(latestHandSupply(root)!.why.join(' ')).toContain(eligible);
    const input = { seat: 'HAND-1', host: root.split('/').pop()!, home: root, dir, platform: 'linux' as const,
      plan: resolveModel(acp!, spawnPolicy, hands), account: eligible };
    expect(agentArgv(input, spawnPolicy).env).toContain(`CLAUDE_CONFIG_DIR=${accountHome(eligible, fuel, root)}`);
    expect(() => agentArgv({ ...input, account: undefined }, spawnPolicy)).toThrow('eligible login');
    const file = join(dir, 'hands.yaml');
    writeFileSync(file, readFileSync(file, 'utf8').replace('paid: off', 'paid: allow'));
    expect(await tick()).toEqual([first!]);
    const [paid] = await tick(true);
    expect(hands.models[paid!]!.provider).toBe(policy.pacing.spillTo[0]!);
    const override = Object.keys(hands.models).find(k => hands.models[k]!.provider === CODEX_PROVIDER)!;
    expect((await setOpsValue({ key: 'llm/hands.yaml#active_pool.models', value: JSON.stringify({ [override]: 1 }), by: 'GUARDIAN', why: 'exercise override' }, { stateRoot: root })).ok).toBe(true);
    expect(await tick()).toEqual([override]);
    expect(latestHandSupply(root)!.why.join(' ')).toContain('exercise override');
    expect(readFileSync(join(root, 'loop-agents', 'guardian', 'active-pool.jsonl'), 'utf8').trim().split('\n')).toHaveLength(7);
  } finally {
    keys.forEach((k, i) => { if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i]; });
    rmSync(root, { recursive: true, force: true });
  }
});
