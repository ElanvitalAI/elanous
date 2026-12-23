import { expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runHandConvergeTick } from '../../../kit/hand-spawn/converge-tick.js';
import { loadClaudeHandsPolicy } from '../../../kit/claude-hands/index.js';
import { latestHandSupply, liveActivePool } from '../../../kit/resource-facts/active-pool-dynamic.js';
import { loadLlmAccountPack } from '../../../kit/resource-facts/llm-accounts.js';
import { decideLlmAccounts } from '../../../kit/resource-facts/llm-decide.js';
import { loadMix, packPacingCaps, paceRowsWithBudgets } from '../../../kit/resource-facts/llm-mix.js';
import { llmActivePool, llmPackDir } from '../../../kit/resource-facts/llm-pack.js';

test('Only measured ACP supply survives a policy outage, and only until its original expiry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'supply-')), dir = join(root, 'pack'), file = join(dir, 'hands.yaml');
  const keys = ['ELANOUS_STATE_DIR', 'LLM_POLICY_PACK_DIR', 'LLM_ACCOUNT_POLICY_PACK'];
  const before = keys.map(k => process.env[k]);
  try {
    cpSync(llmPackDir(), dir, { recursive: true });
    keys.forEach((k, i) => { process.env[k] = i ? dir : root; });
    let now = Date.now();
    const doc = readFileSync(file, 'utf8'), pool = llmActivePool()!, policy = loadMix().policy!;
    const fuel = loadClaudeHandsPolicy(), provider = fuel.participation!.payer;
    const handAccount = Object.keys(fuel.accounts).find(k => fuel.accounts[k]!.hands)!;
    const decision = decideLlmAccounts({ loaded: loadLlmAccountPack(), state: null, events: [], now: new Date(now) });
    const rows = paceRowsWithBudgets([{ provider, account: 'window', status: 'ok', usedPercent: 0,
      resetsAt: now + 84 * 3_600_000 }], packPacingCaps().caps, policy, now, now, {});
    const host = root.split('/').pop()!, opened: string[] = [];
    const tick = (measured = true) => runHandConvergeTick({
      stateRoot: root, healthRoot: root, now: () => now, desired: () => 1,
      supply: { decision, handAccount, pace: { policy, rows: measured ? rows : [], factors: {}, opPhase: null, phase: 'subscription', order: [] } },
      hosts: () => [{ host, roles: ['hand'], tags: [], ncpu: 8, load1: 1, loadAt: new Date(now).toISOString(),
        paid: false, paidApproved: false, health: 'healthy', source: 'ledger', hq: false, priority: 1, note: null,
        readiness: { at: new Date(now).toISOString(), verdict: 'ready', failed: [] } }],
      panes: async () => [], federation: { read: () => JSON.stringify({ hosts: { [host]: {} } }) }, openCell: () => null,
      spawn: async (_, word) => { opened.push(word); return { outcome: 'spawned', seat: 'HAND-1', line: word }; },
      stop: async () => { throw Error('unexpected stop'); },
    });
    rmSync(file);
    expect((await tick()).refused.join(' ')).toContain('no fresh mix');
    expect(opened).toEqual([]);
    expect(liveActivePool({ stateRoot: root })?.size).toBe(0);
    const acp = Object.keys(pool.modelSpecs).filter(k => pool.modelSpecs[k]!.provider === provider);
    expect(acp[0]).toBeDefined();
    const limited = doc.replace('models: {}', 'models: ' + JSON.stringify({ [acp[0]!]: 1 }));
    writeFileSync(file, limited);
    await tick(false);
    expect(opened).toEqual([]);
    for (const key of acp) expect(latestHandSupply(root)!.models[key]).toBe(0);
    await tick();
    expect(acp).toContain(opened[0]!);
    const end = now + pool.ttlMs!;
    expect(latestHandSupply(root)!.expiresAt).toBe(new Date(end).toISOString());
    writeFileSync(file, limited.replace(/ttl_minutes: \d+/, 'ttl_minutes: -1'));
    now = end - 1;
    expect((await tick()).refused.join(' ')).toContain('using fresh paced mix');
    expect(opened).toEqual([opened[0]!, opened[0]!]);
    expect(liveActivePool({ stateRoot: root })?.size).toBe(1);
    now = end;
    expect((await tick()).refused.join(' ')).toContain('no fresh mix');
    expect(opened).toHaveLength(2);
    expect(latestHandSupply(root, now)).toBeNull();
    expect(liveActivePool({ stateRoot: root, now })?.size).toBe(0);
    writeFileSync(file, limited);
    expect(liveActivePool({ stateRoot: root, now })?.size).toBe(0);
    await tick();
    expect(opened).toHaveLength(3);
  } finally {
    keys.forEach((k, i) => { if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i]; });
    rmSync(root, { recursive: true, force: true });
  }
});
