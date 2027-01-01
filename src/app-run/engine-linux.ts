import { applyContainerEngine, removeContainerEngine, type ContainerEngineInput, type ContainerEngineResult } from '../cli/container-engine-step.js';

/** The Linux app's engine card. Looking never grants permission to install. */
export async function linuxEngineCard(part: string, reason: string, input: Omit<ContainerEngineInput, 'platform'> = {}) {
  const result = await applyContainerEngine({ ...input, platform: 'linux', confirmed: false });
  if (!result.ok) return { result, text: `${result.reason} Use a lower step or run this app on another supported computer.` };
  if (result.state === 'ready') return { result, text: 'The existing engine and compose are ready; nothing will be installed.' };
  if (result.state !== 'planned') return { result, text: 'The engine step returned an unexpected result.' };
  return { result, text: [
    `${part} needs a container engine: ${reason}`,
    result.text,
    'Administrator rights are needed for installation. In a terminal sudo may ask you for your password; otherwise start this step from a terminal. No password is stored by this app.',
    'To remove what this step added, use the engine removal action; it keeps packages that were already present.',
  ].join('\n') };
}

/** Call only after the person presses the install button on the card. */
export function installLinuxEngine(input: Omit<ContainerEngineInput, 'platform'> = {}): Promise<ContainerEngineResult> {
  return applyContainerEngine({ ...input, platform: 'linux', confirmed: true });
}

/** Removal also requires a separate, explicit confirmation by the caller. */
export function removeLinuxEngine(confirmed: boolean, input: Omit<ContainerEngineInput, 'platform'> = {}): Promise<ContainerEngineResult> {
  return removeContainerEngine({ ...input, platform: 'linux', confirmed });
}
