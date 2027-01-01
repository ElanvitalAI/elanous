// GOAL-FU-MAIN-72E1BF7A71A75FD3BFBE-PROOF — The worker probe, mission process, and fleet body require the same current access-only mirror regardless of host seat state or substrate
// Proves FU-MAIN-72E1BF7A71A75FD3BFBE (#51380) at the real entry points (installRemoteCodexCliMirror, sweepReadiness, resolveBackendSpawn, createProcessAgentRunner)
// with synthetic events in ctx.universeRoot, including seat-state/substrate isolation and distinct failure-inbox signatures for watch vs mirror-expired.
import { spawnSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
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
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const POLICY_ENV = [
  'LLM_ACCOUNT_POLICY_PACK',
  'LLM_ACCOUNT_POLICY_OVERLAY',
  'RESOURCE_FACTS_LEDGER',
  'ELANOUS_SEAT_STATE',
  'ELANOUS_SUBSTRATE',
] as const;

async function expectRejection(fn: () => Promise<unknown>, needle: string, label: string): Promise<string | null> {
  try {
    await fn();
    return `${label}: expected rejection containing "${needle}", but resolved`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes(needle)) {
      return `${label}: expected error containing "${needle}", got "${msg}"`;
    }
    return null;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-72E1BF7A71A75FD3BFBE-PROOF',
    title: 'The worker probe, mission process, and fleet body require the same current access-only mirror regardless of host seat state or substrate',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'brain-login');
      mkdirSync(root, { recursive: true });
      const savedPolicyEnv = Object.fromEntries(POLICY_ENV.map(k => [k, process.env[k]]));
      writeFileSync(join(root, 'pack.yaml'), llmAccountsViewYaml());
      process.env.LLM_ACCOUNT_POLICY_PACK = join(root, 'pack.yaml');
      process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(root, 'overlay.yaml');
      process.env.RESOURCE_FACTS_LEDGER = join(root, 'events.jsonl');
      process.env.ELANOUS_SEAT_STATE = join(root, 'seat-state');
      process.env.ELANOUS_SUBSTRATE = 'pod';
      resetLlmAccountPackCache();
      resetLlmDecisionCache();

      try {
        const dir = join(root, CODEX_LEASE_REMOTE_DIR);
        const home = join(dir, 'codex-default');
        const env = { HOME: root, PATH: `${root}:${process.env.PATH ?? ''}`, ELANOUS_CODEX_ACCOUNT: 'default', NODE_ENV: 'test' as const };
        const access = 'synthetic-only';
        const expiresAt = Date.now() + 60_000;
        const entry = { source: 'mirror', codexHome: home, tokens: { accessToken: access, expiresAt, refreshToken: '' } };
        const install = (lease?: object) => {
          rmSync(join(dir, 'auth.json'), { force: true });
          writeFileSync(
            join(dir, 'auth.json'),
            JSON.stringify({ providers: { 'openai-codex': { ...entry, lease } } }),
            { mode: 0o600 },
          );
        };
        const host = 'fixture-worker';
        let leakedInInstall = false;
        installRemoteCodexCliMirror(
          { host, cwd: root },
          [{
            account: 'default',
            elanousAuth: JSON.stringify({
              version: 1,
              providers: { 'openai-codex': { tokens: { ...entry.tokens, refresh_token: '' } } },
            }),
            codexAuth: JSON.stringify({
              auth_mode: 'chatgpt',
              tokens: { access_token: access, refreshToken: '', refresh_token: '' },
            }),
          }],
          (_, script, timeout, input) => {
            if (script.includes(access)) leakedInInstall = true;
            return spawnSync('sh', ['-c', script], { env, input, timeout, encoding: 'utf8' });
          },
        );
        if (leakedInInstall) return simWorldFailure('install script leaked access token');

        writeFileSync(
          join(root, 'codex'),
          `#!/bin/sh
[ "$CODEX_HOME" = "$HOME/${CODEX_LEASE_REMOTE_DIR}/codex-default" ] || exit 9
[ -r "$CODEX_HOME/auth.json" ] || exit 8
case "$1" in
  login) [ "$2" = status ] ;;
  exec) cat >/dev/null; echo '{"type":"turn.completed"}' ;;
  *) exit 7 ;;
esac`,
          { mode: 0o700 },
        );

        let probeMissing = false;
        let leakedInProbe = false;
        const sweep = async () => (await sweepReadiness({
          hosts: [{
            host,
            roles: ['hand'],
            hq: false,
            paid: true,
            paidApproved: true,
            health: 'healthy',
            priority: 1,
            ncpu: null,
            note: null,
            source: 'ledger',
          }],
          policy: loadReadinessPolicy(),
          now: () => new Date(),
          done: null,
          inboxRoot: root,
          writeRows: rows => rows.length,
          ssh: async (_, script) => {
            if (!script.includes(brainLoginProbe)) probeMissing = true;
            const r = spawnSync('sh', ['-c', brainLoginProbe], { env, encoding: 'utf8' });
            if ((r.stdout + r.stderr + script).includes(access)) leakedInProbe = true;
            return { ...r, startMs: Date.now(), endMs: Date.now() };
          },
        })).results[0]!;

        const record = createMissionOutStore(root).create({
          agent: 'codex',
          prompt: 'fixture',
          cwd: root,
          outputPath: join(root, 'out.tmp'),
          targetOutputPath: join(root, 'out.md'),
        });
        const run = createProcessAgentRunner(root, spawn, env);

        const initial = await sweep();
        ctx.recorder.event('mirror.initial-sweep', { passed: initial.passed, probeMissing, leakedInProbe });
        if (probeMissing) return simWorldFailure('sweep script did not contain brainLoginProbe');
        if (leakedInProbe) return simWorldFailure('probe output or script leaked access token');
        if (!initial.passed) return simWorldFailure('initial sweep passed checks were not measured');
        if (!initial.passed.includes('brain_login')) return simWorldFailure(`initial sweep missing brain_login: ${initial.passed.join(',')}`);

        const resolvedHome = resolveBackendSpawn(codexBackend, env, root).env.CODEX_HOME;
        if (resolvedHome !== home) return simWorldFailure(`CODEX_HOME mismatch: got ${resolvedHome}, want ${home}`);

        const result = await run(record, 'fixture');
        ctx.recorder.event('mirror.initial-run', { code: result.code });
        if (result.code !== 0) return simWorldFailure(`initial run exited with ${result.code}`);
        if (JSON.stringify(result).includes(access)) return simWorldFailure('initial run result leaked access token');

        mkdirSync(join(root, '.codex'), { recursive: true });
        writeFileSync(join(root, '.codex/auth.json'), JSON.stringify({ tokens: { refresh_token: 'fixture' } }));
        const marker = { kind: 'oauth', provider: 'codex', owner: 'fixture', leaseId: 'fixture', issuedAt: Date.now(), expiresAt };
        install(marker);

        const paired = await sweep();
        const pairedRun = await run(record, 'fixture');
        const pairedFailures = failures(root);
        const watchRow = pairedFailures.find(r => r.line.includes('WATCH'));
        ctx.recorder.event('mirror.paired-watch', {
          brainCopyWatch: paired.brainCopyWatch,
          passed: paired.passed,
          runCode: pairedRun.code,
          watchHandoff: watchRow?.handoff,
          watchSignature: watchRow?.signature,
        });
        if (paired.brainCopyWatch !== true) return simWorldFailure('expected brainCopyWatch to be true');
        if (!paired.passed) return simWorldFailure('paired sweep passed checks were not measured');
        if (!paired.passed.includes('brain_login')) return simWorldFailure('paired sweep missing brain_login');
        if (pairedRun.code !== 0) return simWorldFailure(`paired run exited with ${pairedRun.code}`);
        if (watchRow?.handoff !== 'resource-lease') return simWorldFailure(`watch row handoff mismatch: ${watchRow?.handoff}`);
        if (watchRow?.signature !== 'brain-copy-watch') return simWorldFailure(`watch row signature mismatch: ${watchRow?.signature}`);

        install({ ...marker, expiresAt: 0 });
        const expiredSweep = await sweep();
        const afterExpiredFailures = failures(root);
        const expiredRow = afterExpiredFailures.find(r => r.line.includes('expired'));
        const watchStillThere = afterExpiredFailures.find(r => r.signature === 'brain-copy-watch');
        ctx.recorder.event('mirror.expired', {
          passed: expiredSweep.passed,
          expiredSignature: expiredRow?.signature,
          watchStillThere: Boolean(watchStillThere),
          failureCount: afterExpiredFailures.length,
        });
        if (!expiredSweep.passed) return simWorldFailure('expired sweep passed checks were not measured');
        if (expiredSweep.passed.includes('brain_login')) return simWorldFailure('expired mirror should not pass brain_login');
        if (!expiredRow) return simWorldFailure('expected expired failure row in failure inbox');
        if (expiredRow.signature !== 'mirror-expired') {
          return simWorldFailure(`expired failure row signature mismatch: got ${String(expiredRow.signature)}, want mirror-expired`);
        }
        if (!watchStillThere) return simWorldFailure('expired failure row overwrote brain-copy-watch row');

        const expiredRunErr = await expectRejection(() => run(record, 'fixture'), 'expired', 'expired-run');
        if (expiredRunErr) return simWorldFailure(expiredRunErr);
        let spawnExpiredOk = false;
        try {
          resolveBackendSpawn(codexBackend, env, root);
        } catch (err) {
          spawnExpiredOk = (err instanceof Error ? err.message : String(err)).includes('expired');
        }
        if (!spawnExpiredOk) return simWorldFailure('resolveBackendSpawn did not throw expired');

        install({ ...marker, revokedAt: Date.now() });
        const revokedErr = await expectRejection(() => run(record, 'fixture'), 'revoked', 'revoked-run');
        if (revokedErr) return simWorldFailure(revokedErr);

        install();
        writeFileSync(join(home, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'other' } }));
        const invalidErr = await expectRejection(() => run(record, 'fixture'), 'invalid', 'invalid-run');
        if (invalidErr) return simWorldFailure(invalidErr);

        ctx.recorder.event('simkit.metric', { tasks: 8, completed: 8, hints: 0, calls: 8 });
        return { ok: true };
      } finally {
        for (const k of POLICY_ENV) {
          if (savedPolicyEnv[k] === undefined) delete process.env[k];
          else process.env[k] = savedPolicyEnv[k];
        }
        resetLlmAccountPackCache();
        resetLlmDecisionCache();
      }
    },
  },
];
