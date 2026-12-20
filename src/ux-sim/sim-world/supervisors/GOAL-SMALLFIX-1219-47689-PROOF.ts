// GOAL-SMALLFIX-1219-47689-PROOF — verifies PR #47689's repaired ATELIER-STUDIO-MCP-IMAGE after merging origin/main.
// C1: ATELIER-STUDIO-MCP-IMAGE has a single owner in desktop/atelier-mcp-surface-min.yaml (no duplicate ops pack).
// E1: The registered stdio module exercises image generation, seat credit, preflight refusals, and relay/runner failures.
// U1: desktop/ATELIER-STUDIO-MCP-IMAGE expectation and studio-mcp stdio entry remain green on the merged head.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SMALLFIX-1219-47689-PROOF',
  title: 'PR #47689 repaired head keeps single owner for ATELIER-STUDIO-MCP-IMAGE and passes stdio image + failure paths',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const root = join(import.meta.dir, '../../../..');
    const failures: string[] = [];

    const desktopPackPath = join(root, 'src/ux-sim/worlds/packs/desktop/atelier-mcp-surface-min.yaml');
    const opsPackPath = join(root, 'src/ux-sim/worlds/packs/ops/atelier-studio-mcp-image.yaml');
    const opsExpectPath = join(root, 'src/ux-sim/worlds/expect/ops/atelier-studio-mcp-image.json');
    const desktopPack = readFileSync(desktopPackPath, 'utf8');
    if (existsSync(opsPackPath)) {
      failures.push('duplicate-ops-pack-still-exists');
    }
    if (existsSync(opsExpectPath)) {
      failures.push('duplicate-ops-expect-still-exists');
    }
    const match = desktopPack.match(/-\s*id:\s*ATELIER-STUDIO-MCP-IMAGE\s*\n\s*module:\s*(\S+)/);
    const registeredModule = match?.[1] ?? '';
    if (registeredModule !== 'src/ux-sim/sim-world/ops/atelier-studio-mcp-image.ts') {
      failures.push(`unexpected-desktop-scene-module:${registeredModule || 'missing'}`);
    }

    const expectPath = join(root, 'src/ux-sim/worlds/expect/desktop/atelier-mcp-surface-min.json');
    const expected = JSON.parse(readFileSync(expectPath, 'utf8')) as { entries?: Record<string, { expect?: string }> };
    if (expected.entries?.['desktop/ATELIER-STUDIO-MCP-IMAGE']?.expect !== 'green') {
      failures.push('desktop-expect-not-green');
    }

    if (failures.length === 0) {
      const modUrl = pathToFileURL(join(root, registeredModule)).href;
      const mod = await import(modUrl) as { simWorldScenarios?: readonly SimWorldScenario[] };
      const scene = mod.simWorldScenarios?.find((s) => s.id === 'ATELIER-STUDIO-MCP-IMAGE');
      if (!scene) {
        failures.push('registered-module-missing-scene');
      } else {
        const runRoot = mkdtempSync(join(tmpdir(), 'smallfix-47689-'));
        try {
          const outcome = await scene.run({
            ...ctx,
            universeRoot: runRoot,
            recorder: ctx.recorder ?? { event: () => {} },
          });
          if (!outcome.ok) {
            failures.push(`stdio-image-scene-failed:${outcome.reason}`);
          }
        } finally {
          rmSync(runRoot, { recursive: true, force: true });
        }
      }
    }

    ctx.recorder?.event('smallfix-47689-studio-image-proof', {
      ok: failures.length === 0,
      singleOwner: 'desktop/atelier-mcp-surface-min.yaml',
      registeredModule,
      failures,
    });
    if (failures.length > 0) {
      const detail = failures.join(', ');
      return simWorldFailure(detail, detail);
    }
    return { ok: true };
  },
}];
