// Keep the ops board run and the desktop contract on the same installed-app proof without duplicating desktop's scene id.
import type { SimWorldScenario } from '../types.js';

const DESKTOP_SCENARIO_MODULE = new URL(['..', 'desktop', 'atelier-installer-studio-mcp.js'].join('/'), import.meta.url).href;

export async function loadDesktopAtelierScenario(): Promise<SimWorldScenario> {
  const mod = (await import(DESKTOP_SCENARIO_MODULE)) as { simWorldScenarios?: readonly SimWorldScenario[] };
  const scenario = mod.simWorldScenarios?.[0];
  if (!scenario) throw new Error('desktop/atelier-installer-studio-mcp did not export a scenario');
  return scenario;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-INSTALLER-STUDIO-MCP-OPS',
  title: 'Atelier installer ships elanous-studio entry.cjs, locates and connects as owner atelier, serves gen3d and image, and restores config byte-for-byte',
  async run(ctx) {
    const desktop = await loadDesktopAtelierScenario();
    return desktop.run(ctx);
  },
}];
