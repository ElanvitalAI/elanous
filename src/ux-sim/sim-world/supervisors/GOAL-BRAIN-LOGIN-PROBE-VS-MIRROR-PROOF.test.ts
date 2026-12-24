// Test universe. Process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd) is out of scope.
import { test, expect } from 'bun:test';
import { spawnSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMissionOutStore, createProcessAgentRunner } from '../../../agent-mission/mission-out.js';
import { codexBackend, resolveBackendSpawn } from '../../../agent-mission/backends.js';
import { CODEX_LEASE_REMOTE_DIR, brainLoginProbe } from '../../../secret/codex-cli-mirror.js';
import { installRemoteCodexCliMirror } from '../../../task-agent/parent-host.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import { resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';

test('the worker probe, mission process and fleet body require the same current access-only mirror', async () => {
  const root = mkdtempSync(join(tmpdir(), 'brain-login-'));
  // Codex launches apply the account policy before any mirror: give this universe the shipped pack (no live ledger, so every
  // account is at L0) — the mirror must still be the one verified home, and its expired/revoked/invalid states still refuse.
  const POLICY_ENV = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_SEAT_STATE', 'ELANOUS_SUBSTRATE'] as const;
  const savedPolicyEnv = Object.fromEntries(POLICY_ENV.map(k => [k, process.env[k]]));
  writeFileSync(join(root, 'pack.yaml'), llmAccountsViewYaml());
  process.env.LLM_ACCOUNT_POLICY_PACK = join(root, 'pack.yaml');
  process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(root, 'overlay.yaml');
  process.env.RESOURCE_FACTS_LEDGER = join(root, 'events.jsonl');
  process.env.ELANOUS_SEAT_STATE = join(root, 'seat-state');
  process.env.ELANOUS_SUBSTRATE = 'pod';
  resetLlmAccountPackCache(); resetLlmDecisionCache();
  try {
    const dir = join(root, CODEX_LEASE_REMOTE_DIR);
    const home = join(dir, 'codex-default');
    const env = { HOME: root, PATH: root + ':' + process.env.PATH, ELANOUS_CODEX_ACCOUNT: 'default' }; // the fixture host borrows only default, so the launch names it
    const access = 'synthetic-only';
    const expiresAt = Date.now() + 60_000;
    const entry = { source: 'mirror', codexHome: home, tokens: { accessToken: access, expiresAt, refreshToken: '' } };
    const install = (lease?: object) => {
      rmSync(join(dir, 'auth.json'), { force: true });
      writeFileSync(join(dir, 'auth.json'),
        JSON.stringify({ providers: { 'openai-codex': { ...entry, lease } } }), { mode: 0o600 });
    };
    const host = 'fixture-worker';
    installRemoteCodexCliMirror({ host, cwd: root }, [{
      account: 'default',
      elanousAuth: JSON.stringify({ version: 1, providers: { 'openai-codex': {
        tokens: { ...entry.tokens, refresh_token: '' } } } }),
      codexAuth: JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: access, refreshToken: '', refresh_token: '' } }),
    }], (_, script, timeout, input) => {
      expect(script).not.toContain(access);
      return spawnSync('sh', ['-c', script], { env, input, timeout, encoding: 'utf8' });
    });
    writeFileSync(join(root, 'codex'), `#!/bin/sh
[ "$CODEX_HOME" = "$HOME/${CODEX_LEASE_REMOTE_DIR}/codex-default" ] || exit 9
[ -r "$CODEX_HOME/auth.json" ] || exit 8
case "$1" in
  login) [ "$2" = status ] ;;
  exec) cat >/dev/null; echo '{"type":"turn.completed"}' ;;
  *) exit 7 ;;
esac`, { mode: 0o700 });
    const sweep = async () => (await sweepReadiness({
      hosts: [{ host, roles: ['hand'], hq: false, paid: true, paidApproved: true,
        health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger' }],
      policy: loadReadinessPolicy(), now: () => new Date(), done: null, inboxRoot: root, writeRows: rows => rows.length,
      ssh: async (_, script) => {
        expect(script).toContain(brainLoginProbe);
        const r = spawnSync('sh', ['-c', brainLoginProbe], { env, encoding: 'utf8' });
        expect(r.stdout + r.stderr + script).not.toContain(access);
        return { ...r, startMs: Date.now(), endMs: Date.now() };
      },
    })).results[0]!;
    const record = createMissionOutStore(root).create({ agent: 'codex', prompt: 'fixture', cwd: root,
      outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
    const run = createProcessAgentRunner(root, spawn, env);
    expect((await sweep()).passed).toContain('brain_login');
    expect(resolveBackendSpawn(codexBackend, env, root).env.CODEX_HOME).toBe(home);
    const result = await run(record, 'fixture');
    expect(result.code).toBe(0);
    expect(JSON.stringify(result)).not.toContain(access);
    mkdirSync(join(root, '.codex'), { recursive: true }); // not every server makes this folder on its own
    writeFileSync(join(root, '.codex/auth.json'), JSON.stringify({ tokens: { refresh_token: 'fixture' } }));
    const marker = { kind: 'oauth', provider: 'codex', owner: 'fixture', leaseId: 'fixture', issuedAt: Date.now(), expiresAt };
    install(marker);
    const paired = await sweep();
    expect(paired.brainCopyWatch).toBe(true);
    expect(paired.passed).toContain('brain_login');
    expect((await run(record, 'fixture')).code).toBe(0);
    expect(failures(root).find(r => r.line.includes('WATCH'))?.handoff).toBe('resource-lease');
    install({ ...marker, expiresAt: 0 });
    expect((await sweep()).passed).not.toContain('brain_login');
    expect(failures(root).some(r => r.line.includes('expired'))).toBe(true);
    await expect(run(record, 'fixture')).rejects.toThrow('expired');
    expect(() => resolveBackendSpawn(codexBackend, env, root)).toThrow('expired');
    install({ ...marker, revokedAt: Date.now() });
    await expect(run(record, 'fixture')).rejects.toThrow('revoked');
    install();
    writeFileSync(join(home, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'other' } }));
    await expect(run(record, 'fixture')).rejects.toThrow('invalid');
  } finally {
    for (const k of POLICY_ENV) { if (savedPolicyEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedPolicyEnv[k]; }
    resetLlmAccountPackCache(); resetLlmDecisionCache();
    rmSync(root, { recursive: true, force: true });
  }
});
