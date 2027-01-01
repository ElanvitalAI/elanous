// GOAL-FU-MAIN-6C9BF1714BFD2BBA5AD9-PROOF — Prove FU-MAIN-6C9BF1714BFD2BBA5AD9: missing account pack falls back to legacy home pick only when named pack file does not exist
import { strict as assert } from 'node:assert';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LiveCodexHomePorts } from '../../../agent-mission/codex-cli-home.js';
import { decideLlmAccounts } from '../../../kit/resource-facts/llm-decide.js';
import type { LlmAccountDecision } from '../../../kit/resource-facts/llm-decide.js';
import { codexBackend, runAgentMission } from '../../../agent-mission/driver.js';
import type { PtyHandle } from '../../../pty-shell/registry.js';
import type { SimWorldScenario } from '../types.js';

interface MissionProbeResult {
  readonly ok: boolean;
  readonly ptyCalls: number;
  readonly spawnedCodexHome: string | undefined;
  readonly spawnedAccount: string | undefined;
  readonly error: string | null;
}

const unavailableAccountDecision: LlmAccountDecision = {
  pack: 'synthetic-unavailable', revision: null,
  phase: { value: 'normal', winner: null, claims: [], since: null, pending: null },
  fallbackIndex: { value: 0, winner: null, claims: [] },
  implementation: { value: 'normal', winner: null, claims: [] },
  accounts: [], route: {}, creditRoute: {}, fallback: [],
  grokWeeklyCapPercent: null, fallbackModel: null,
  overrides: { active: [], expired: [] }, conflicts: [], stateAt: null,
  stateStale: null, decidedAt: '2026-12-28T00:00:00.000Z', ledgerReadAt: null, warnings: [],
};

async function runCodexMissionWithPackEnv(
  root: string,
  packPath: string | undefined,
  suffix: string,
): Promise<MissionProbeResult> {
  const workDir = join(root, `mission-worktree-${suffix}`);
  const simCodexHome = join(root, `sim-codex-home-${suffix}`);
  mkdirSync(workDir, { recursive: true });
  mkdirSync(simCodexHome, { recursive: true });
  writeFileSync(join(simCodexHome, 'auth.json'), '{}');

  const prevPack = process.env.LLM_ACCOUNT_POLICY_PACK;
  const prevCodexHome = process.env.CODEX_HOME;
  const prevCodexAccount = process.env.ELANOUS_CODEX_ACCOUNT;
  if (packPath === undefined) delete process.env.LLM_ACCOUNT_POLICY_PACK;
  else process.env.LLM_ACCOUNT_POLICY_PACK = packPath;
  delete process.env.CODEX_HOME;
  delete process.env.ELANOUS_CODEX_ACCOUNT;

  let ptyCalls = 0;
  let spawnedCodexHome: string | undefined;
  let spawnedAccount: string | undefined;

  const codexHomePorts: LiveCodexHomePorts = {
    decision: () => {
      const decision = decideLlmAccounts({
        loaded: { pack: null, revision: null, packPath: '', overlayPath: '', overlayApplied: false, leafSources: {}, changedAtMs: 0, errors: [], warnings: [] },
        state: null, events: [], now: new Date('2026-01-01T00:00:00Z'),
      });
      return decision.pack === null ? unavailableAccountDecision : decision;
    },
    accounts: () => [{ account: 'sim-codex', homes: [simCodexHome] }],
    pace: () => ({ 'openai-codex:sim-codex': { pace: 0.2 } }),
    hasLogin: (home) => home === simCodexHome,
    home: () => root,
  };

  try {
    const result = await runAgentMission(
      {
        mission: 'Verify FU-MAIN-6C9BF1714BFD2BBA5AD9 legacy home pick on absent pack',
        repo: workDir,
        branch: 'fixture',
        agent: codexBackend,
        evidence: { kind: 'doc', dirRel: 'docs', glob: /fixture/ },
        memory: false,
        enhance: false,
        resources: 'off',
        commit: false,
        screensDir: join(root, `screens-${suffix}`),
      },
      {
        codexHomePorts,
        createWorktree: (() => ({ path: workDir, branch: 'fixture', base: 'HEAD' })) as never,
        recordWorktreeProvenance: () => {},
        startPty: (opts) => {
          ptyCalls += 1;
          spawnedCodexHome = opts.env?.CODEX_HOME;
          spawnedAccount = opts.env?.ELANOUS_CODEX_ACCOUNT;
          const handle: PtyHandle = {
            id: opts.id!, kind: opts.kind!, nickname: 'fixture', cmd: 'codex', pid: process.pid,
            workdir: workDir, startedAt: Date.now(), cols: 80, rows: 24, lastActivityAt: Date.now(),
            detach: false, exitCode: null, exitSignal: undefined, lastWriteActor: null,
            accessMode: 'auto', transitionPolicy: 'open',
            setAccessMode: () => true, setTransitionPolicy: () => {}, setNickname: () => {},
            isAlive: () => true, canWrite: () => true, write: () => {}, writeAll: async () => {},
            drainDelta: () => '', snapshot: () => '', bracketedPasteEnabled: () => false,
            kill: () => {}, renderScreen: async () => 'ready', renderScreenPng: async () => null,
            onExit: () => ({ dispose: () => {} }), appendOutput: () => {},
            resize: () => {},
          };
          return handle;
        },
        runControlLoop: async () => ({ termination: { kind: 'success' }, steps: 1 }) as never,
        checkEvidence: () => ({ ok: true, path: workDir }),
      },
    );
    return {
      ok: result.ok,
      ptyCalls,
      spawnedCodexHome,
      spawnedAccount,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      ptyCalls,
      spawnedCodexHome,
      spawnedAccount,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (prevPack === undefined) delete process.env.LLM_ACCOUNT_POLICY_PACK;
    else process.env.LLM_ACCOUNT_POLICY_PACK = prevPack;
    if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevCodexHome;
    if (prevCodexAccount === undefined) delete process.env.ELANOUS_CODEX_ACCOUNT;
    else process.env.ELANOUS_CODEX_ACCOUNT = prevCodexAccount;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-6C9BF1714BFD2BBA5AD9-PROOF',
    title: 'Prove FU-MAIN-6C9BF1714BFD2BBA5AD9: missing account pack falls back to legacy home pick only when named pack file does not exist',
    async run(ctx) {
      const absentPack = join(ctx.universeRoot, 'absent-pack.yaml');
      const existingEmptyPack = join(ctx.universeRoot, 'existing-invalid-pack.yaml');
      writeFileSync(existingEmptyPack, 'invalid: true\n');

      // C1: absent named pack file falls back to legacy home pick and launches fake PTY
      const first = await runCodexMissionWithPackEnv(ctx.universeRoot, absentPack, 'absent-1');
      assert.equal(first.error, null, `expected absent pack to succeed, got: ${first.error}`);
      assert.equal(first.ok, true);
      assert.equal(first.ptyCalls, 1);
      assert.equal(first.spawnedCodexHome, join(ctx.universeRoot, 'sim-codex-home-absent-1'));
      assert.equal(first.spawnedAccount, 'sim-codex');

      // Repeated call with same absent pack stays consistent
      const second = await runCodexMissionWithPackEnv(ctx.universeRoot, absentPack, 'absent-2');
      assert.equal(second.error, null);
      assert.equal(second.ok, true);
      assert.equal(second.ptyCalls, 1);
      assert.equal(second.spawnedCodexHome, join(ctx.universeRoot, 'sim-codex-home-absent-2'));
      assert.equal(second.spawnedAccount, 'sim-codex');

      // Failure is not a success: unset pack or existing invalid pack with null revision refuses launch
      const unsetPack = await runCodexMissionWithPackEnv(ctx.universeRoot, undefined, 'unset');
      assert.equal(unsetPack.ok, false);
      assert.equal(unsetPack.ptyCalls, 0);
      assert.match(unsetPack.error ?? '', /Codex launch refused: account policy unavailable/);

      const existingInvalid = await runCodexMissionWithPackEnv(ctx.universeRoot, existingEmptyPack, 'existing');
      assert.equal(existingInvalid.ok, false);
      assert.equal(existingInvalid.ptyCalls, 0);
      assert.match(existingInvalid.error ?? '', /Codex launch refused: account policy unavailable/);

      rmSync(existingEmptyPack, { force: true });

      ctx.recorder.event('fu-main-6c9bf1714bfd2bba5ad9.legacy-home-pick', {
        firstOk: first.ok,
        secondOk: second.ok,
        unsetRefused: unsetPack.ptyCalls === 0,
        existingInvalidRefused: existingInvalid.ptyCalls === 0,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 4,
        completed: 4,
        hints: 0,
        calls: 4,
      });
      return { ok: true };
    },
  },
];
