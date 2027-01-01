import {
  applyContainerEngine,
  probeContainerEngine,
  type ContainerEngineInput,
  type ContainerEngineProbe,
  type ContainerEngineState,
  type ContainerPlatform,
} from '../cli/container-engine-step.js';

export type ContainersStep = 'wsl' | 'linux' | 'engine';

export interface ContainersCardChoice {
  readonly id: 'install-engine' | 'start-engine' | 'cancel';
  readonly label: string;
  readonly kind: 'primary' | 'secondary';
}

export interface ContainersReadOnlyChecks {
  readonly readOnly: true;
  readonly platform: ContainerPlatform;
  readonly probeState: ContainerEngineState;
  readonly distribution: string | null;
  readonly user: string | null;
  readonly systemd: boolean | null;
  readonly compose: boolean;
  readonly version: string | null;
  readonly source: 'docker' | 'distribution' | 'other' | null;
  readonly summary: string;
}

export interface ContainersPlan {
  readonly steps: readonly ContainersStep[];
  readonly packages: readonly string[];
  readonly downloadMb: number;
  readonly diskMb: number;
  readonly sizeLabel: string;
}

export interface ContainersDecision {
  readonly status: 'ready' | 'needs-confirmation' | 'unavailable';
  readonly reason: string;
  readonly checks: ContainersReadOnlyChecks;
  readonly plan: ContainersPlan;
  readonly warnings: readonly string[];
  readonly choices: readonly ContainersCardChoice[];
  readonly message: string;
}

export interface ContainersCard {
  readonly title: string;
  readonly status: ContainersDecision['status'];
  readonly reason: string;
  readonly checks: string;
  readonly readOnlyChecks: ContainersReadOnlyChecks;
  readonly platformWarning: string;
  readonly warnings: readonly string[];
  readonly steps: readonly ContainersStep[];
  readonly packages: readonly string[];
  readonly downloadMb: number;
  readonly diskMb: number;
  readonly sizeLabel: string;
  readonly choices: readonly string[];
  readonly choiceItems: readonly ContainersCardChoice[];
  readonly message: string;
}

export interface ContainersDecisionInput extends ContainerEngineInput {
  readonly reason?: string;
}

const DEFAULT_REASON = 'This app needs a container engine to run.';

function formatSizeLabel(downloadMb: number, diskMb: number): string {
  if (downloadMb === 0 && diskMb === 0) return '0 MB download, 0 MB on disk';
  return `${downloadMb} MB download, ${diskMb} MB on disk`;
}

function platformBaseWarning(platform: ContainerPlatform): string {
  return platform === 'wsl'
    ? 'The engine runs inside a WSL Linux system, not Docker Desktop.'
    : 'The engine runs on this Linux system and may require administrator permission.';
}

function buildWarnings(platform: ContainerPlatform, probe: ContainerEngineProbe): readonly string[] {
  const warnings: string[] = [platformBaseWarning(platform)];
  if (platform === 'wsl') warnings.push('No Docker Desktop, no other tool, and no restart of Windows.');
  if (probe.state !== 'ready' && probe.user && probe.user !== 'root') {
    const scope = platform === 'wsl' ? (probe.distribution ?? 'this WSL system') : 'this Linux system';
    warnings.push(`The user ${probe.user} may then use the engine, which is as strong as administrator rights inside ${scope}.`);
  }
  if ((probe.state === 'absent' || probe.state === 'present-not-answering') && probe.systemd === false) {
    warnings.push(platform === 'wsl'
      ? 'This WSL system does not run systemd, which starts the engine. Enable [boot] systemd=true in /etc/wsl.conf and run wsl --shutdown first.'
      : 'This Linux system does not run systemd, which starts the engine.');
  }
  return warnings;
}

function buildChecksSummary(platform: ContainerPlatform, probe: ContainerEngineProbe): string {
  const target = platform === 'wsl'
    ? (probe.distribution ? `WSL system ${probe.distribution}` : 'WSL environment')
    : 'this Linux system';
  const systemdNote = probe.systemd === undefined ? '' : probe.systemd ? ', systemd active' : ', systemd inactive';
  return `Checked ${target} without installing anything (${probe.state}${systemdNote}).`;
}

function buildChecks(platform: ContainerPlatform, probe: ContainerEngineProbe): ContainersReadOnlyChecks {
  return {
    readOnly: true,
    platform,
    probeState: probe.state,
    distribution: probe.distribution ?? null,
    user: probe.user ?? null,
    systemd: probe.systemd ?? null,
    compose: probe.compose,
    version: probe.version ?? null,
    source: probe.source ?? null,
    summary: buildChecksSummary(platform, probe),
  };
}

function stepsForProbe(probe: ContainerEngineProbe): readonly ContainersStep[] {
  if (probe.state === 'no-wsl') return ['wsl', 'linux', 'engine'];
  if (probe.state === 'no-distribution') return ['linux', 'engine'];
  if (probe.state === 'ready' && probe.compose) return [];
  return ['engine'];
}

function unavailableDecision(
  reason: string,
  checks: ContainersReadOnlyChecks,
  steps: readonly ContainersStep[],
  warnings: readonly string[],
  message: string,
): ContainersDecision {
  return {
    status: 'unavailable',
    reason,
    checks,
    plan: { steps, packages: [], downloadMb: 0, diskMb: 0, sizeLabel: formatSizeLabel(0, 0) },
    warnings,
    choices: [{ id: 'cancel', label: 'Cancel', kind: 'secondary' }],
    message,
  };
}

/** Decide what container engine action is needed using read-only checks only. */
export async function decideContainers(input: ContainersDecisionInput): Promise<ContainersDecision> {
  const reason = input.reason ?? DEFAULT_REASON;
  let probe: ContainerEngineProbe;
  try {
    probe = await probeContainerEngine(input);
  } catch (error) {
    const checks: ContainersReadOnlyChecks = {
      readOnly: true,
      platform: input.platform,
      probeState: input.platform === 'wsl' ? 'wsl-silent' : 'unsupported-system',
      distribution: input.distribution ?? null,
      user: null,
      systemd: null,
      compose: false,
      version: null,
      source: null,
      summary: 'Read-only container environment check failed. Nothing was installed.',
    };
    const message = error instanceof Error && error.message ? error.message : 'The container environment check failed.';
    return unavailableDecision(reason, checks, [], [platformBaseWarning(input.platform)], message);
  }

  const checks = buildChecks(input.platform, probe);
  const warnings = buildWarnings(input.platform, probe);
  const steps = stepsForProbe(probe);

  if (probe.state === 'ready' && probe.compose) {
    return {
      status: 'ready',
      reason,
      checks,
      plan: { steps: [], packages: [], downloadMb: 0, diskMb: 0, sizeLabel: formatSizeLabel(0, 0) },
      warnings,
      choices: [],
      message: 'The container engine and compose are ready.',
    };
  }

  if ((probe.state === 'absent' || probe.state === 'present-not-answering') && probe.systemd === false) {
    const systemdMessage = input.platform === 'wsl'
      ? 'This WSL system does not run systemd, which starts the engine. Switch it on in /etc/wsl.conf ([boot] systemd=true), run «wsl --shutdown» in Windows, then try again. Nothing was changed.'
      : 'This Linux system does not run systemd, which starts the engine. Nothing was changed.';
    return unavailableDecision(reason, checks, steps, warnings, systemdMessage);
  }

  const result = await applyContainerEngine({ ...input, confirmed: false });
  if (!result.ok) {
    return unavailableDecision(reason, checks, steps, warnings, result.reason);
  }
  if (result.state === 'ready') {
    return {
      status: 'ready',
      reason,
      checks,
      plan: { steps: [], packages: [], downloadMb: 0, diskMb: 0, sizeLabel: formatSizeLabel(0, 0) },
      warnings,
      choices: [],
      message: 'The container engine and compose are ready.',
    };
  }
  if (result.state !== 'planned') {
    return unavailableDecision(reason, checks, steps, warnings, 'The installation plan is unavailable.');
  }

  const primaryChoice: ContainersCardChoice = result.packages.length > 0
    ? { id: 'install-engine', label: 'Install engine', kind: 'primary' }
    : { id: 'start-engine', label: 'Start engine', kind: 'primary' };

  return {
    status: 'needs-confirmation',
    reason,
    checks,
    plan: {
      steps,
      packages: result.packages,
      downloadMb: result.downloadMb,
      diskMb: result.diskMb,
      sizeLabel: formatSizeLabel(result.downloadMb, result.diskMb),
    },
    warnings,
    choices: [primaryChoice, { id: 'cancel', label: 'Cancel', kind: 'secondary' }],
    message: result.text,
  };
}

/** Format a container decision into a pre-install card for display. */
export function buildContainersCard(decision: ContainersDecision): ContainersCard {
  const title = decision.status === 'ready'
    ? 'Container engine ready'
    : decision.status === 'unavailable'
      ? 'Container engine unavailable'
      : decision.plan.packages.length > 0
        ? 'Install container engine'
        : 'Start container engine';
  return {
    title,
    status: decision.status,
    reason: decision.reason,
    checks: decision.checks.summary,
    readOnlyChecks: decision.checks,
    platformWarning: decision.warnings[0] ?? platformBaseWarning(decision.checks.platform),
    warnings: decision.warnings,
    steps: decision.plan.steps,
    packages: decision.plan.packages,
    downloadMb: decision.plan.downloadMb,
    diskMb: decision.plan.diskMb,
    sizeLabel: decision.plan.sizeLabel,
    choices: decision.choices.map(choice => choice.label),
    choiceItems: decision.choices,
    message: decision.message,
  };
}

/** Prepare a decision and card without installing anything. A caller must explicitly handle the choice. */
export async function prepareContainersCard(input: ContainersDecisionInput): Promise<ContainersCard> {
  const decision = await decideContainers(input);
  return buildContainersCard(decision);
}
