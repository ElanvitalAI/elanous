import { video, type VideoRunner } from './commands/video.js';
import { image, type ImageRunner } from './commands/image.js';
import { type AppBridgeOptions } from './app-bridge.js';
import { openInAtelier } from './commands/open-in-atelier.js';
import { boothPlace } from './commands/booth-place.js';
import { boothRender } from './commands/booth-render.js';
import { exportPsd } from './commands/export-psd.js';
import { panelGenerate } from './commands/panel-generate.js';
import { gen3d, type Gen3dRunner } from './commands/gen3d.js';
import { studioMcpPolicy, type StudioLocale, type StudioText } from './connect.js';

export interface StudioContext {
  cwd: string;
  runner: Gen3dRunner;
  imageRunner?: ImageRunner;
  videoRunner?: VideoRunner;
  locale?: StudioLocale;
  signal?: AbortSignal;
  appBridge?: AppBridgeOptions;
}

export interface StudioCommand {
  id: string;
  title: StudioText;
  where?: 'app';
  validate?(args: unknown): args is Record<string, unknown>;
  input: { type: 'object'; properties: Record<string, unknown>; additionalProperties: false; required?: string[] };
  output?: Record<string, unknown>;
  run(ctx: StudioContext, args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export function createStudioRegistry(): ReadonlyMap<string, StudioCommand> {
  const implementations = new Map([gen3d, openInAtelier, boothPlace, boothRender, exportPsd, panelGenerate, image, video].map(command => [command.id, command]));
  return new Map(studioMcpPolicy.commands.map((id) => {
    const command = implementations.get(id);
    if (!command) throw new Error('Studio MCP policy references an unknown command');
    return [id, command];
  }));
}
