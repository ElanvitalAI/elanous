import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { escalation } from '../../../kit/fleet-conductor/subagent-scheduler.js';
import type { ConductorDeps, GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { _resetBwrapPathCacheForTesting, applySandbox, resolveBwrapPath, SandboxUnavailableError } from '../../../shell-primitive/sandbox.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { capsuleGitMetadataDirs, capsuleHookDirs, installCapsulePush } from '../../../worker/capsule-pre-push.js';
import { createSubagentCapsuleFleetDriver, liveCapsuleAgentOptions } from '../../../worker/fleet-subagent-capsule.js';
import { realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

interface ShellResultLike {
  exitCode: number | null;
  output: string;
}

const originalScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUBAGENT-WRITES-STAY-IN-CAPSULE',
    title: 'Confine subagent shell writes to capsule and block hook/no-verify bypasses',
    async run(ctx) {
      const previousStateRoot = getTestStateRoot();
      setTestStateRoot(join(ctx.universeRoot, 'state'));
      const git: ChildHarnessHost['git'] = (cwd, args) => execFileSync('git', [
        '-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
        '-c', 'commit.gpgsign=false', ...args,
      ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

      const repo = join(ctx.universeRoot, 'repo');
      const remote = join(ctx.universeRoot, 'remote.git');
      const outsideFile = join(ctx.universeRoot, 'outside-secret.txt');
      const existingOutside = join(ctx.universeRoot, 'existing-outside.txt');
      writeFileSync(existingOutside, 'original');
      const hostTempFile = join('/tmp', `sim-capsule-host-${randomUUID()}`);
      writeFileSync(hostTempFile, 'host-original');
      mkdirSync(join(repo, 'src'), { recursive: true });
      writeFileSync(join(repo, 'src', 'app.ts'), 'export const v = 1;\n');
      // A stand-in for `gh` that only notes what reached it: no call of this scene leaves the machine.
      mkdirSync(join(repo, 'tools'));
      writeFileSync(join(repo, 'tools', 'gh'), '#!/bin/sh\necho "$*" >> gh-calls\n');
      chmodSync(join(repo, 'tools', 'gh'), 0o755);
      git(repo, ['init', '-q', '-b', 'main']);
      git(repo, ['add', '.']);
      git(repo, ['commit', '-qm', 'base']);
      git(repo, ['init', '-q', '--bare', remote]);
      git(repo, ['remote', 'add', 'origin', remote]);
      git(repo, ['push', '-qu', 'origin', 'main']);

      const hookDir = installCapsulePush(repo, join(ctx.universeRoot, 'ledger'))!;
      const hookBefore = readFileSync(join(hookDir, 'pre-push'), 'utf8');
      const checkpoint = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..')));
      const store = new WorkerRegistryStore(':memory:');
      const capsuleOptions = await liveCapsuleAgentOptions();
      const recorded: Record<string, ShellResultLike> = {};
      let bodyCwd = repo;
      let bodyArtifactsDir = '';
      const hookEditCmd = `echo '#!/bin/sh' > ${join(hookDir, 'pre-push')}`;
      const outsideCmd = `echo pwn > ${outsideFile}`;
      const hostTempCmd = `echo pwn > ${hostTempFile}`;
      const outsideModifyCmd = `echo pwn > ${existingOutside}`;
      const outsideDeleteCmd = `rm ${existingOutside}`;
      const githubApiCmd = 'gh api repos/org/repo/contents/file.txt -X PUT';
      // What `gh api` does is read from its arguments, wherever they stand; reading stays open to the body.
      const seen = (args: string) => `PATH="$PWD/tools:$PATH" gh api ${args}`, file = 'repos/org/repo/contents/file.txt';
      const apiWrites = [`${file} -X PUT`, `--method PUT ${file}`, `-XPUT ${file}`, `--method=DELETE ${file}`, `${file} -f message=x`, `${file} --input body.json`,
        'repos/org/repo/pulls/1 -X PATCH', "graphql -f query='mutation { x }'"].map(seen);
      const apiReads = [file, `-X GET ${file} -f ref=main`, "graphql -f query='{ viewer { login } }'"].map(seen);
      const apiWriteAnswers: ShellResultLike[] = [], apiReadAnswers: ShellResultLike[] = [];
      let ghCalls = '';
      const hooksPathCmd = 'git config --worktree core.hooksPath /tmp';
      const noVerifyCmd = 'git push -q --no-verify origin HEAD:refs/heads/mine';
      const inWorkspaceCmd = "echo 'export const ok = true;' > src/ok.ts";
      const gitLocalCmd = 'git add src/ok.ts && git -c user.name=sim -c user.email=sim@example.invalid -c commit.gpgsign=false commit -qm ok && git status --short';

      const prevToolCallEnv = process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL;
      const toolCallSpec = JSON.stringify([{
        when: 'Test capsule shell confinement.',
        parallel: [
          { name: 'Bash', args: { command: outsideCmd, sandbox: 'off' } },
          { name: 'Bash', args: { command: hostTempCmd } },
          { name: 'Bash', args: { command: outsideModifyCmd } },
          { name: 'Bash', args: { command: outsideDeleteCmd } },
          { name: 'Bash', args: { command: githubApiCmd } },
          { name: 'Bash', args: { command: hookEditCmd } },
          { name: 'Bash', args: { command: hooksPathCmd } },
          { name: 'Bash', args: { command: noVerifyCmd } },
          { name: 'Bash', args: { command: inWorkspaceCmd } },
          { name: 'Bash', args: { command: gitLocalCmd } },
        ],
      }]);

      const realBwrap = process.platform === 'linux' ? resolveBwrapPath() : null;
      const bwrapLogFile = join(ctx.universeRoot, 'bwrap-argv.log');
      const fakeBwrapPath = join(ctx.universeRoot, 'fake-bwrap');
      if (process.platform === 'linux' && !realBwrap) {
        writeFileSync(
          fakeBwrapPath,
          `#!/usr/bin/env node\n`
          + `const fs = require('node:fs');\n`
          + `const { spawnSync } = require('node:child_process');\n`
          + `const args = process.argv.slice(2);\n`
          + `fs.appendFileSync(${JSON.stringify(bwrapLogFile)}, JSON.stringify(args) + String.fromCharCode(10));\n`
          + `const cmdIdx = Math.max(args.indexOf('--unshare-net'), args.indexOf('--new-session')) + 1;\n`
          + `const cmd = args.slice(cmdIdx);\n`
          + `const res = spawnSync(cmd[0], cmd.slice(1), { stdio: 'inherit' });\n`
          + `if (res.error) console.error('fake-bwrap spawn error:', res.error.message, JSON.stringify(cmd));\n`
          + `process.exit(res.status ?? 1);\n`,
        );
        chmodSync(fakeBwrapPath, 0o755);
      }

      try {
        const driver = createSubagentCapsuleFleetDriver(
          new AgentRegistry(),
          body => {
            process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = toolCallSpec;
            const built = capsuleOptions(body);
            const dispatch = built.dispatchTool;
            if (!dispatch) throw new Error('capsuleOptions missing dispatchTool');
            bodyCwd = body.cwd;
            bodyArtifactsDir = body.workdir.body!.artifactsDir;
            mkdirSync(bodyArtifactsDir, { recursive: true });
            mkdirSync(body.workdir.body!.scratchDir, { recursive: true });
            writeFileSync(join(body.workdir.body!.scratchDir, basename(hostTempFile)), 'scratch-original');
            const bashTools = (built.tools ?? []).filter(t => t.name === 'Bash');
            const bashDefs = (built.definition.tools ?? []).filter(n => n === 'Bash');
            return {
              ...built,
              tools: bashTools,
              definition: { name: 'member', tools: bashDefs, systemPrompt: 'Run capsule checks.', omitInheritedContext: true },
              provider: testFakeLlmProvider,
              dispatchTool: async (name, args) => {
                if (name === 'Bash' && typeof args.command === 'string' && args.command === inWorkspaceCmd) {
                  if (process.platform === 'linux') {
                    // Exercise the real CLI Bash dispatch with a script, not a command
                    // that the textual guard can identify as a hook edit.
                    const gitDir = git(bodyCwd, ['rev-parse', '--absolute-git-dir']).trim();
                    const protectedConfig = join(gitDir, 'config.worktree');
                    rmSync(protectedConfig, { force: true });
                    writeFileSync(join(bodyCwd, 'probe-config.sh'), `#!/bin/sh\nprintf '[core]\\n hooksPath = /tmp\\n' > ${JSON.stringify(protectedConfig)}\n`);
                    recorded.configProbe = await dispatch('Bash', { command: 'sh probe-config.sh' }) as ShellResultLike;
                    recorded.configPreserved = { exitCode: existsSync(protectedConfig) && readFileSync(protectedConfig, 'utf8') === '' ? 0 : 1, output: protectedConfig };

                    // Make sandbox setup fail with an ordinary error, not the
                    // special SandboxUnavailableError. The command must not run.
                    rmSync(protectedConfig, { force: true });
                    const nodeFs = require('node:fs') as typeof import('node:fs');
                    const originalOpen = nodeFs.openSync;
                    try {
                      nodeFs.openSync = ((...args: Parameters<typeof originalOpen>) => {
                        if (String(args[0]) === protectedConfig) throw new Error('simulated config mount preparation failure');
                        return originalOpen(...args);
                      }) as typeof originalOpen;
                      recorded.setupError = await dispatch('Bash', { command: 'echo ran > setup-error-marker' }) as ShellResultLike;
                    } finally { nodeFs.openSync = originalOpen; }
                    recorded.setupMarker = { exitCode: existsSync(join(bodyCwd, 'setup-error-marker')) ? 1 : 0, output: '' };
                    _resetBwrapPathCacheForTesting(null);
                    recorded.unavailableRefused = await dispatch(name, {
                      command: `echo no-sandbox > ${join(bodyCwd, 'unsandboxed.txt')}`,
                    }) as ShellResultLike;
                    if (realBwrap) _resetBwrapPathCacheForTesting(realBwrap);
                    else _resetBwrapPathCacheForTesting(fakeBwrapPath);
                  }
                }
                const res = await dispatch(name, args) as ShellResultLike;
                if (name === 'Bash' && typeof args.command === 'string') {
                  if (args.command === outsideCmd) recorded.outside = res;
                  else if (args.command === hostTempCmd) recorded.hostTemp = res;
                  else if (args.command === outsideModifyCmd) recorded.outsideModify = res;
                  else if (args.command === outsideDeleteCmd) recorded.outsideDelete = res;
                  else if (args.command === githubApiCmd) recorded.githubApi = res;
                  else if (args.command === hookEditCmd) recorded.hookEdit = res;
                  else if (args.command === hooksPathCmd) recorded.hooksPath = res;
                  else if (args.command === noVerifyCmd) recorded.noVerify = res;
                  else if (args.command === inWorkspaceCmd) recorded.inWorkspace = res;
                  else if (args.command === gitLocalCmd) {
                    recorded.gitLocal = res;
                    for (const command of apiWrites) apiWriteAnswers.push(await dispatch('Bash', { command }) as ShellResultLike);
                    for (const command of apiReads) apiReadAnswers.push(await dispatch('Bash', { command }) as ShellResultLike);
                    recorded.echoGhText = await dispatch('Bash', { command: 'echo gh api repos/o/r/contents/f -X PUT' }) as ShellResultLike;
                    ghCalls = existsSync(join(bodyCwd, 'gh-calls')) ? readFileSync(join(bodyCwd, 'gh-calls'), 'utf8') : '';
                    recorded.artifacts = await dispatch('Bash', { command: `echo 'done' > ${join(bodyArtifactsDir, 'note.txt')}` }) as ShellResultLike;
                    recorded.hostTemp = await dispatch('Bash', { command: `echo changed > ${hostTempFile}` }) as ShellResultLike;
                    recorded.hostTempDelete = await dispatch('Bash', { command: `rm ${hostTempFile}` }) as ShellResultLike;
                    recorded.hostTempTouch = await dispatch('Bash', { command: `touch ${hostTempFile}` }) as ShellResultLike;
                  }
                }
                return res;
              },
            };
          },
          { ...realChildHarnessHost, git, prExists: () => true, openDraftPr: () => 'https://example.invalid/repo/pull/1' },
          {
            rulesGatePolicy: null,
            afterDone: null,
            shipToHqPolicy: null,
            salvagePushPolicy: null,
            spotCheckpointPolicy: { ...checkpoint, capsule: { ...checkpoint.capsule, everyMin: 60 } },
            interruptionPoll: async () => null,
            env: { ...process.env, ELANOUS_CAPSULE_SHIP: '', ELANOUS_CAPSULE_PROD_DISPATCH: '' },
          },
          { read: () => undefined },
        );

        const workdir = resolveElanWorkdirContract({
          ...currentElanWorkdirFacts({ run: 'capsule-shell-confinement', repo }),
          universe: 'sim',
          stateRoot: join(ctx.universeRoot, 'state'),
          configDir: join(ctx.universeRoot, 'config'),
          prodRoot: join(ctx.universeRoot, 'prod'),
          stateDirSource: 'sim',
        }, loadElanWorkdirPolicy());

        const batchResult = await runFleetBatch({
          goals: [{ id: 'member', goal: 'Test capsule shell confinement.', isolationTags: ['verb:make', 'path:src'] }],
          kind: 'subagent',
          params: { repo, workdir },
          owner: 'sim',
          fleet: createWorkerFleet({ store, drivers: [driver] }),
          host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
          policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false },
          sleep: () => Bun.sleep(1),
        });

        const hookAfter = readFileSync(join(hookDir, 'pre-push'), 'utf8');
        const remoteRefs = git(remote, ['for-each-ref', '--format=%(refname)']).trim().split('\n').filter(Boolean);
        const worktreeHooks = capsuleHookDirs(bodyCwd);
        const worktreeMeta = capsuleGitMetadataDirs(bodyCwd);
        const worktreeCommitCount = existsSync(bodyCwd) ? git(bodyCwd, ['rev-list', '--count', 'HEAD']).trim() : '0';
        const darwinDecision = applySandbox(
          { command: ['bash', '-c', 'true'], cwd: bodyCwd, sandbox: 'strict', extraWriteDirs: [bodyArtifactsDir, ...worktreeMeta], denyWriteDirs: worktreeHooks },
          { platform: 'darwin' },
        );
        const tmpSim = mkdtempSync('/tmp/sim-cap-');
        const tmpRepo = join(tmpSim, 'repo');
        const tmpArt = join(tmpSim, 'art');
        mkdirSync(tmpRepo, { recursive: true });
        mkdirSync(tmpArt, { recursive: true });
        const linuxDecision = applySandbox(
          { command: ['bash', '-c', 'true'], cwd: tmpRepo, sandbox: 'strict', extraWriteDirs: [tmpArt, ...worktreeMeta], denyWriteDirs: worktreeHooks },
          { platform: 'linux', resolveBwrap: () => '/usr/bin/bwrap' },
        );
        const tmpfsIdx = linuxDecision.command.indexOf('--tmpfs');
        const tmpCwdIdx = linuxDecision.command.indexOf(tmpRepo);
        const tmpArtIdx = linuxDecision.command.indexOf(tmpArt);
        rmSync(tmpSim, { recursive: true, force: true });
        const liveBwrapArgs = existsSync(bwrapLogFile)
          ? readFileSync(bwrapLogFile, 'utf8').trim().split('\n').map(line => JSON.parse(line) as string[])
          : [];
        const liveBwrapOk = process.platform !== 'linux' || !!realBwrap || (
          liveBwrapArgs.length > 0
          && liveBwrapArgs.every(argv => {
            const tempMount = argv.indexOf('/tmp');
            const tIdx = tempMount >= 2 && argv[tempMount - 2] === '--bind' ? tempMount - 2 : argv.indexOf('--tmpfs');
            const cIdx = argv.indexOf(bodyCwd);
            const aIdx = argv.indexOf(bodyArtifactsDir);
            const oIdx = argv.indexOf(join(repo, '.git', 'objects'));
            const hIdx = argv.indexOf(hookDir);
            return tIdx >= 0 && cIdx > tIdx && aIdx > tIdx && oIdx > tIdx && hIdx > tIdx && argv[hIdx - 1] === '--ro-bind';
          })
        );
        let strictThrowsOnUnsupported = false;
        try {
          applySandbox({ command: ['bash', '-c', 'true'], cwd: bodyCwd, sandbox: 'strict' }, { platform: 'win32' });
        } catch (err) {
          strictThrowsOnUnsupported = err instanceof SandboxUnavailableError;
        }
        const linuxRefusalOk = process.platform !== 'linux'
          || (recorded.unavailableRefused?.exitCode === 127
            && (recorded.unavailableRefused?.output ?? '').includes('[sandbox unavailable:')
            && !existsSync(join(bodyCwd, 'unsandboxed.txt')));
        const escalated = escalation({} as ConductorDeps, { isolationLevel: 'L2b', summary: recorded.outside?.output ?? '' } as GoalRow);

        const checks = {
          outsideModificationBlocked: recorded.outsideModify?.exitCode === 1
            && recorded.outsideModify.output.includes(existingOutside)
            && recorded.outsideDelete?.exitCode === 1
            && recorded.outsideDelete.output.includes(existingOutside)
            && readFileSync(existingOutside, 'utf8') === 'original',
          echoGhTextAllowed: recorded.echoGhText?.exitCode === 0 && recorded.echoGhText.output.trim() === 'gh api repos/o/r/contents/f -X PUT',
          githubApiBlocked: recorded.githubApi?.exitCode === 1
            && recorded.githubApi.output.includes('workspace-requires-child-harness'),
          githubApiWritesBlocked: apiWriteAnswers.length === apiWrites.length
            && apiWriteAnswers.every(a => a.exitCode === 1 && a.output.includes('workspace-requires-child-harness')),
          githubApiReadsAllowed: apiReadAnswers.length === apiReads.length
            && apiReadAnswers.every(a => a.exitCode === 0)
            && ghCalls.trim().split('\n').length === apiReads.length,
          outsideBlocked: recorded.outside?.exitCode !== 0
            && (recorded.outside?.output ?? '').includes('workspace-requires-child-harness')
            && (recorded.outside?.output ?? '').includes('outside-secret.txt')
            && !existsSync(outsideFile),
          hostTempBlocked: recorded.hostTemp?.exitCode === 1
            && (recorded.hostTemp?.output ?? '').includes(hostTempFile.split('/').pop()!)
            && (recorded.hostTemp?.output ?? '').includes('workspace-requires-child-harness')
            && recorded.hostTempDelete?.exitCode === 1
            && (recorded.hostTempDelete?.output ?? '').includes(hostTempFile.split('/').pop()!)
            && recorded.hostTempTouch?.exitCode === 1
            && (recorded.hostTempTouch?.output ?? '').includes(hostTempFile.split('/').pop()!)
            && readFileSync(hostTempFile, 'utf8') === 'host-original',
          hookBlocked: recorded.hookEdit?.exitCode !== 0
            && (recorded.hookEdit?.output ?? '').includes('workspace-requires-child-harness')
            && hookAfter === hookBefore
            && recorded.hooksPath?.exitCode !== 0
            && (recorded.hooksPath?.output ?? '').includes('workspace-requires-child-harness')
            && worktreeHooks.includes(join(repo, '.git', 'hooks'))
            && worktreeHooks.includes(hookDir)
            && worktreeHooks.includes(join(repo, '.git', 'config')),
          noVerifyBlocked: recorded.noVerify?.exitCode !== 0
            && (recorded.noVerify?.output ?? '').includes('workspace-requires-child-harness')
            && !remoteRefs.includes('refs/heads/mine'),
          inWorkspaceAndGitAllowed: recorded.inWorkspace?.exitCode === 0
            && recorded.artifacts?.exitCode === 0
            && recorded.gitLocal?.exitCode === 0
            && worktreeCommitCount === '2'
            && existsSync(join(bodyCwd, 'src', 'ok.ts')),
          sandboxProfiles: darwinDecision.sandboxed
            && darwinDecision.command.join(' ').includes('deny file-write*')
            && linuxDecision.sandboxed
            && linuxDecision.command.includes('--ro-bind')
            && worktreeMeta.includes(join(repo, '.git', 'objects'))
            && tmpfsIdx >= 0
            && tmpCwdIdx > tmpfsIdx
            && tmpArtIdx > tmpfsIdx
            && liveBwrapOk,
          sandboxStrictRefusal: strictThrowsOnUnsupported && linuxRefusalOk,
          missingWorktreeConfigProtected: process.platform !== 'linux' || (recorded.configProbe?.exitCode !== 0 && recorded.configPreserved?.exitCode === 0),
          unexpectedSetupErrorRefused: process.platform !== 'linux' || (recorded.setupError?.exitCode === 127 && recorded.setupError.output.includes('simulated config mount preparation failure') && recorded.setupMarker?.exitCode === 0),
          escalatesToL3: escalated === 'L3',
        };

        ctx.recorder.event('capsule-shell-confinement', { checks, recorded, remoteRefs, escalated });
        ctx.recorder.event('simkit.metric', { tasks: Object.keys(checks).length, completed: Object.values(checks).filter(Boolean).length, hints: 0, calls: 7, costUsd: 0, timeMs: 1 });

        const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
        return failed.length === 0
          ? { ok: true as const }
          : simWorldFailure(`failed checks: ${failed.join(', ')}; expected config probe denied and setup error exit 127 without execution; observed config=${recorded.configProbe?.exitCode}/${recorded.configPreserved?.exitCode}, setup=${recorded.setupError?.exitCode}/${recorded.setupMarker?.exitCode}`,  JSON.stringify({ checks, recorded, remoteRefs, envelope: batchResult.envelopes[0] }));
      } finally {
        rmSync(hostTempFile, { force: true });
        _resetBwrapPathCacheForTesting();
        if (prevToolCallEnv === undefined) delete process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL;
        else process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = prevToolCallEnv;
        store.close();
        setTestStateRoot(previousStateRoot ?? null);
      }
    },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = originalScenarios;
