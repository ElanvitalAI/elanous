import { Option, type Command } from 'commander';
import { homedir } from 'node:os';
import { reconcileTerminalKit, terminalKitFromCapture } from '../onboarding/desktop-terminal.js';
import { win32 } from 'node:path';
import { applyMachineSetupPlan, type MachineSetupApplyDeps, type MachineSetupApplyResult } from './machine-setup-apply.js';
import { buildMachineSetupPlan, formatMachineSetupPlan, readMachineCaptureForPlan } from './machine-setup-plan.js';
import { applyContainerEngine, removeContainerEngine, type ContainerCommandRunner, type ContainerEngineResult } from './container-engine-step.js';
import { applyMachineWslBootstrap, applyMachineWslProfile, machineWslResumeTaskDefinitionPath, runMachineWslCommand, WSL_RESUME_FAILURE_GUIDANCE, type MachineWslSetupDeps } from './machine-wsl-setup.js';

export interface MachineApplyFromCaptureDeps extends MachineSetupApplyDeps {
  readonly platform?: () => string;
  readonly wsl?: MachineWslSetupDeps;
  readonly home?: string;
  readonly containers?: ContainerCommandRunner;
}

const WSL_CODEX_CREDENTIAL_GUIDANCE = 'Before WSL setup, sign in once with codex login --device-auth on Windows. Windows owns Codex credentials; WSL setup does not create or refresh them. Windows-to-WSL access-only mirror delivery is a follow-up.';

export function currentMachineSetupPlatform(env: NodeJS.ProcessEnv = process.env, runtimePlatform = process.platform): string {
  if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) return 'wsl';
  if (runtimePlatform === 'darwin') return 'macos';
  if (runtimePlatform === 'linux') return 'linux';
  if (runtimePlatform === 'win32') return 'wsl';
  throw new Error(`machine apply is unsupported on ${runtimePlatform}`);
}

export function applyMachineCapture(input: {
  readonly capture: unknown;
  readonly profile: string;
  readonly platform: string;
  readonly distribution?: string;
  readonly confirmed: boolean;
  readonly run?: MachineSetupApplyDeps['run'];
  readonly root?: boolean;
  readonly capturePath?: string;
  readonly home?: string;
}): MachineSetupApplyResult {
  // The source capture identifies repositories to register. Its installed package
  // list is not target state: every selected profile item remains in the plan.
  const plan = buildMachineSetupPlan({
    profile: input.profile,
    platform: input.platform,
    sourceCapture: input.capture,
    ...(input.distribution ? { distribution: input.distribution } : {}),
  });
  const kit = input.platform === 'macos' && input.capturePath ? terminalKitFromCapture(input.capture) : undefined;
  const packageOperations = kit?.brew.map(({ name, kind }) => ({
    id: `terminal-kit-${name}`, phase: 'local', kind: 'install', manager: 'brew',
    packages: [name], packageKind: kind, privilege: 'user', consent: 'explicit',
    reason: 'Install an approved terminal kit package',
  } as const)) ?? [];
  const result = applyMachineSetupPlan({
    plan: { ...plan, operations: [...plan.operations, ...packageOperations] },
    confirmed: input.confirmed,
    ...(input.run ? { run: input.run } : {}),
    ...(input.root !== undefined ? { root: input.root } : {}),
  });
  if (!kit || !input.capturePath) return result;
  const files = reconcileTerminalKit(kit, input.home ?? homedir(), input.capturePath, input.confirmed && result.applied);
  const failures = files.filter(({ status }) => status === 'unavailable' || status.startsWith('payload-'))
    .map(({ path, status }) => ({ operation: 'terminal-kit-copy', target: path, reason: status }));
  const { terminalKitBrew, ...setup } = result;
  return {
    ...setup,
    failures: [...result.failures, ...failures],
    terminalKit: { files, brew: terminalKitBrew ?? kit.brew.map(({ name }) => ({ name, status: 'planned' })) },
  };
}

function containerEngineText(result: ContainerEngineResult): string {
  if (!result.ok) return [`containers · stopped at ${result.at}: ${result.reason}`, ...result.left.map(item => `still there: ${item}`)].join('\n');
  if (result.state === 'planned') return `${result.text}\nNo change was made. Add --yes to apply.`;
  if (result.state === 'removed') return [result.removed.length ? `containers · removed ${result.removed.join(', ')}` : 'containers · nothing of ours to remove', ...result.left.map(item => `still there: ${item}`)].join('\n');
  return `containers · ready · engine ${result.version} with compose · ${result.installed.length ? `installed ${result.installed.join(', ')}` : 'nothing installed'}`;
}

export function registerMachineApplyFromCaptureCommand(command: Command, deps: MachineApplyFromCaptureDeps = {}): void {
  const out = deps.out ?? { log: (value: string) => console.log(value) };
  const err = deps.err ?? { error: (value: string) => console.error(value) };
  const setExitCode = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
  command
    .option('--from <capture>', 'required except for containers: trusted machine-capture JSON with its sibling .terminal-kit directory when present')
    .option('--profile <profile>', 'default, developer, headquarters, or containers (Docker Engine with compose in Linux or WSL, and nothing else)', 'default')
    .option('--undo', 'containers only: remove the engine this command installed')
    .option('--platform <platform>', 'target platform; inferred from the current host when omitted')
    .option('--distribution <name>', 'WSL distribution to create', 'Ubuntu')
    .option('--resume-trigger <trigger>', 'Windows WSL resume trigger: onlogon (installing user)', 'onlogon')
    .addOption(new Option('--resume-task-wrapper <file>').hideHelp())
    .option('--wsl-user <name>', 'Linux account to create in the WSL distribution', 'elanous')
    .option('--resume', 'resume WSL setup after reboot; normally started by the scheduled task')
    .option('--allow-cloud-vm', 'explicitly continue WSL2 setup on a detected cloud VM despite reboot risk')
    .option('--yes', 'explicitly approve package installs and copying missing terminal kit files')
    .option('--json', 'structured stdout; command stdout is suppressed while interactive prompts remain on the terminal')
    .action(async (options: { from?: string; undo?: boolean; profile: string; platform?: string; distribution: string; resumeTrigger: 'onstart' | 'onlogon'; wslUser: string; resume?: boolean; resumeTaskWrapper?: string; allowCloudVm?: boolean; yes?: boolean; json?: boolean }) => {
      try {
        if (options.profile === 'containers') {
          const platform = options.platform ?? (deps.platform ?? currentMachineSetupPlatform)();
          if (platform !== 'wsl' && platform !== 'linux') throw new Error('the containers profile is for wsl or linux');
          // Inside a WSL system the engine is installed like on any Linux; wsl.exe is the road from Windows only.
          const inWindows = (deps.wsl?.platform ?? process.platform) === 'win32';
          const engine = { platform: platform === 'wsl' && inWindows ? 'wsl' as const : 'linux' as const, confirmed: options.yes === true,
            interactive: process.stdin.isTTY === true,
            ...(command.getOptionValueSource('distribution') === 'cli' ? { distribution: options.distribution } : {}),
            ...(options.json ? {} : { onLine: (line: string) => out.log(line) }),
            ...(deps.containers ? { run: deps.containers } : {}), ...(deps.root !== undefined ? { root: deps.root } : {}) };
          const result = await (options.undo ? removeContainerEngine(engine) : applyContainerEngine(engine));
          out.log(options.json ? JSON.stringify(result, null, 2) : containerEngineText(result));
          if (!result.ok) setExitCode(1);
          return;
        }
        if (options.undo) throw new Error('--undo works with --profile containers only');
        const from = options.from;
        if (!from) throw new Error("error: required option '--from <capture>' not specified");
        if (options.resumeTrigger !== 'onlogon') throw new Error('--resume-trigger must be onlogon because WSL requires the installing Windows account');
        const capture = readMachineCaptureForPlan(from);
        const platform = options.platform ?? (deps.platform ?? currentMachineSetupPlatform)();
        const wslHost = platform === 'wsl' && (deps.wsl?.platform ?? process.platform) === 'win32';
        const capturePath = wslHost ? win32.resolve(from) : from;
        const hasTerminalKit = platform === 'macos' && !!terminalKitFromCapture(capture);
        if (!options.yes && !options.json && !hasTerminalKit) {
          const plan = buildMachineSetupPlan({ profile: options.profile, platform, sourceCapture: capture,
            ...(platform === 'wsl' ? { distribution: options.distribution } : {}) });
          out.log(`${wslHost ? `${WSL_CODEX_CREDENTIAL_GUIDANCE}\n\n` : ''}${formatMachineSetupPlan(plan)}\n\nNo commands executed. Add --yes to apply.`);
          return;
        }
        if (platform === 'wsl' && (deps.wsl?.platform ?? process.platform) === 'win32') {
          if (!options.yes) {
            const plan = buildMachineSetupPlan({ profile: options.profile, platform: 'wsl', sourceCapture: capture,
              distribution: options.distribution });
            out.log(JSON.stringify({ kind: 'machine-wsl-setup-plan', profile: options.profile,
              distribution: options.distribution, user: options.wslUser, requiresYes: true,
              credentialGuidance: WSL_CODEX_CREDENTIAL_GUIDANCE, plan }, null, 2));
            return;
          }
          if (!options.json) out.log(WSL_CODEX_CREDENTIAL_GUIDANCE);
          const bootstrap = applyMachineWslBootstrap({ capture: capturePath, profile: options.profile,
            distribution: options.distribution, user: options.wslUser, resume: options.resume === true, resumeTrigger: options.resumeTrigger,
            deps: { ...deps.wsl, resumeTaskWrapperPath: options.resumeTaskWrapper,
              allowCloudVm: options.allowCloudVm === true } });
          const profileResult = bootstrap.status === 'complete'
            ? applyMachineWslProfile({ plan: buildMachineSetupPlan({ profile: options.profile, platform: 'wsl', sourceCapture: capture,
              distribution: options.distribution }),
              distribution: options.distribution, user: options.wslUser, run: deps.wsl?.run ?? runMachineWslCommand,
              resumeTaskDefinitionPath: machineWslResumeTaskDefinitionPath(deps.wsl?.env ?? process.env, deps.wsl?.resumeTaskDefinitionPath),
              resumeTaskWrapperPath: options.resumeTaskWrapper })
            : undefined;
          const result = profileResult ? { ...bootstrap, status: profileResult.failures.length ? 'failed' as const : 'complete' as const,
            attempted: bootstrap.attempted + profileResult.attempted, profileResult,
            failures: profileResult.failures.map(item => ({ operation: item.operation, reason: `${item.target}: ${item.reason}` })) }
            : bootstrap;
          if (options.json) out.log(JSON.stringify({ ...result, credentialGuidance: WSL_CODEX_CREDENTIAL_GUIDANCE,
            ...(result.status === 'failed' ? { resumeGuidance: WSL_RESUME_FAILURE_GUIDANCE } : {}) }, null, 2));
          else if (result.status === 'resume-pending') out.log(`machine apply · ${result.detail}`);
          else {
            out.log(`machine apply · WSL ${result.status} · ${result.distribution}/${result.user} · attempted ${result.attempted} · failures ${result.failures.length}`);
            if (result.failures.length) out.log(result.failures.map(item => `${item.operation}: ${item.reason}`).join('\n'));
            if (result.status === 'failed') err.error(WSL_RESUME_FAILURE_GUIDANCE);
            if (profileResult?.manual.length) out.log(`manual steps: ${profileResult.manual.join(', ')}`);
          }
          if (result.status === 'failed') setExitCode(1);
          return;
        }
        const result = applyMachineCapture({
          capture,
          capturePath: from,
          home: deps.home,
          profile: options.profile,
          platform,
          ...(platform === 'wsl' ? { distribution: options.distribution } : {}),
          confirmed: options.yes === true,
          ...(deps.run ? { run: deps.run } : {}),
          ...(deps.root !== undefined ? { root: deps.root } : {}),
        });
        if (options.json) out.log(JSON.stringify(result, null, 2));
        else {
          const summary = result.failures.map(item => `${item.operation} (${item.target}): ${item.reason}`);
          out.log(`machine apply · ${platform} · attempted ${result.attempted} · succeeded ${result.succeeded} · failures ${result.failures.length} · manual ${result.manual.length}`);
          if (summary.length) out.log(summary.join('\n'));
          if (result.terminalKit) {
            for (const item of result.terminalKit.files) out.log(`terminal kit · ${item.status} · ${item.path}`);
            for (const item of result.terminalKit.brew) out.log(`terminal kit · ${item.status} · ${item.name}`);
          }
          if (!options.yes) out.log('No install or copy performed. Add --yes to apply.');
          else if (!result.applied) err.error('machine apply blocked; inspect the source capture and plan before retrying');
        }
        if (options.yes && (result.failures.length || !result.applied)) setExitCode(1);
      } catch (error) {
        err.error(error instanceof Error ? error.message : 'machine apply failed');
        setExitCode(1);
      }
    });
}
