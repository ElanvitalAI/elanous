import { projectOpen, projectList, projectSave } from './commands/project.js';
import { conceptChoose, conceptPropose } from './commands/concept.js';
import { pavilionWeave } from './commands/pavilion-weave.js';
import { promoMake } from './commands/promo.js';
import { video, type VideoRunner } from './commands/video.js';
import { image, type ImageRunner } from './commands/image.js';
import { type AppBridgeOptions } from './app-bridge.js';
import { openInAtelier } from './commands/open-in-atelier.js';
import { boothPlace } from './commands/booth-place.js';
import { boothEdit } from './commands/booth-edit.js';
import { boothState } from './commands/booth-state.js';
import { boothRender } from './commands/booth-render.js';
import { exportPsd } from './commands/export-psd.js';
import { panelGenerate } from './commands/panel-generate.js';
import { gen3d, type Gen3dRunner } from './commands/gen3d.js';
import { proposalMake } from './commands/proposal.js';
import { studioMcpPolicy, type StudioLocale, type StudioText } from './connect.js';

export interface StudioContext {
  cwd: string;
  runner: Gen3dRunner;
  imageRunner?: ImageRunner;
  videoRunner?: VideoRunner;
  locale?: StudioLocale;
  signal?: AbortSignal;
  /** The chat of Elanous asked: what it does stays on this PC. */
  chat?: boolean;
  appBridge?: AppBridgeOptions;
}

export interface StudioCommand {
  id: string;
  title: StudioText;
  where?: 'app';
  validate?(args: unknown): args is Record<string, unknown>;
  input: { type: 'object'; properties: Record<string, unknown>; additionalProperties: false; required?: readonly string[] };
  output?: Record<string, unknown>;
  run(ctx: StudioContext, args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

/** What the chat of Elanous may call by itself. Only commands that run in the app window of this PC can be on the list, whatever the policy says. */
export function chatCommands(registry = createStudioRegistry()): string[] {
  return Object.keys(studioMcpPolicy.chat).filter(id => registry.get(id)?.where === 'app');
}

export function createStudioRegistry(): ReadonlyMap<string, StudioCommand & { paid: boolean }> {
  const implementations = new Map([gen3d, openInAtelier, boothPlace, boothRender, exportPsd, panelGenerate, image, video, promoMake, conceptPropose, conceptChoose, projectOpen, projectList, projectSave, proposalMake, boothEdit, boothState, pavilionWeave].map(command => [command.id, command]));
  return new Map(studioMcpPolicy.commands.map((id) => {
    const command = implementations.get(id);
    if (!command) throw new Error('Studio MCP policy references an unknown command');
    return [id, Object.assign(command, { paid: !(id in studioMcpPolicy.chat && command.where === 'app') })];
  }));
}
