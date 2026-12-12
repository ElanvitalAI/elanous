// DESIGN-SYSTEM-ONE-TOKEN (0.4.13 P0 · 대표 12-12 · ELANOUS-DESIGN §3) — proof scene for the cell contract.
// The product path landed in #45556 (`apply-design-system` mutation · POST /v1/design/boards/<id>); this scene drives it for real:
//   C1 — a test-universe project picks one bundled system (seeded pick from docs/design/systems) through the REAL board route →
//        the frame layer's fill token value equals that system's tokens.css value, the canvas preview (resolveLayerVisual)
//        draws it from the token, GET reopens the same value, and the design gate passes on the project with that direction.
//   E1 — an unknown system id → 400 and the saved board bytes stay exactly as before (the previous system is kept).
//   U1 — the apply is a synthetic event into a temporary project under the test universe (no repo writes).
// Seeds: each run drives three seeds (ctx.seed, +1, +2) — each picks a different system.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createDesignBoard, DESIGN_DEVICE_SPECS, type DesignBoard } from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore } from '../../../../apps/desktop/src/design/design-store.js';
import { resolveLayerVisual } from '../../../../apps/desktop/src/design/layer-style-edit.js';
import { applyDesignDirection } from '../../../design/apply-direction.js';
import { runDesignGate } from '../../../design/design-gate.js';
import { defaultDesignSystemsDir, listDesignSystems } from '../../../design/design-systems.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { DESIGN_BOARD_PATH_PREFIX } from '../../../nexus/api/rest-route-paths.js';
import type { SimWorldScenario } from '../types.js';

const pack = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/desktop/design-system-one-token.yaml'), 'utf8')) as {
  policy: { token: string; invalidSystem: string; seeds: number };
};

function cssValue(css: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\n)\\s*${escaped}\\s*:\\s*([^;]+);`).exec(css)?.[1]?.trim();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-SYSTEM-ONE-TOKEN',
  title: 'Apply a bundled design system to a board — layer token value equals the system tokens.css · unknown id refused · board kept',
  async run(ctx) {
    const { token, invalidSystem, seeds } = pack.policy;
    const systemsDir = defaultDesignSystemsDir();
    const systems = listDesignSystems(systemsDir).map(s => s.id)
      .filter(id => cssValue(readFileSync(join(systemsDir, id, 'tokens.css'), 'utf8'), token) !== undefined)
      .sort();
    const failures: string[] = [];
    let checks = 0;
    const check = (seed: number, name: string, actual: unknown, expected: unknown): void => {
      checks += 1;
      ctx.recorder.event('design.one-token.check', { seed, name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`seed ${seed} ${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
    };
    if (systems.length < seeds) return { ok: false, diff: `only ${systems.length} bundled systems carry ${token}` };
    const picked: string[] = [];
    for (let i = 0; i < seeds; i += 1) {
      const seed = ctx.seed + i;
      const systemId = systems[((seed * 7919) % systems.length + systems.length) % systems.length]!;
      picked.push(systemId);
      const root = join(ctx.universeRoot, `one-token-seed-${seed}`);
      mkdirSync(root, { recursive: true });
      const deps = { resolveRepository: () => ({ repoRoot: root, repoSource: 'config' as const }) };
      const boardId = `one-token-${seed}`;
      const store = createDesignStore({ projectRoot: root });
      store.saveBoard(createDesignBoard({
        id: boardId, projectId: `one-token-project-${seed}`, title: boardId, themeTokens: { [token]: '#000000' },
        frames: [{ id: 'frame', title: 'Frame', stepId: null, device: 'desktop',
          width: DESIGN_DEVICE_SPECS.desktop.width, height: DESIGN_DEVICE_SPECS.desktop.height,
          layers: [{ id: 'layer', name: 'Layer', kind: 'button', dataEl: 'design.one-token.layer', tokenRefs: { fill: token } }] }],
      }));
      const path = DESIGN_BOARD_PATH_PREFIX + boardId;
      const url = `http://localhost${path}`;
      const expected = cssValue(readFileSync(join(systemsDir, systemId, 'tokens.css'), 'utf8'), token);

      // C1 · U1 — apply through the real route.
      const applied = await handleDesignBoards(new Request(url, { method: 'POST', body: JSON.stringify({ systemId }) }), path, deps);
      check(seed, 'apply status', applied.status, 200);
      const board = (await applied.json() as { board?: DesignBoard }).board;
      const layer = board?.frames[0]?.layers[0];
      check(seed, 'layer token value = tokens.css', layer ? board!.themeTokens[layer.tokenRefs.fill!] : null, expected);
      const visual = board && layer ? resolveLayerVisual(board, layer) : null;
      check(seed, 'canvas preview fill', visual ? [visual.fill, visual.fillSource] : null, [expected, 'token']);
      const reopened = await handleDesignBoards(new Request(url), path, deps);
      const reBoard = (await reopened.json() as { board?: DesignBoard }).board;
      check(seed, 'reopen keeps value', reBoard?.themeTokens[token], expected);

      // E1 — unknown system refused, board bytes kept.
      const before = readFileSync(store.boardPath(boardId), 'utf8');
      const refused = await handleDesignBoards(new Request(url, { method: 'POST', body: JSON.stringify({ systemId: invalidSystem }) }), path, deps);
      check(seed, 'unknown system status', refused.status, 400);
      check(seed, 'board bytes kept', readFileSync(store.boardPath(boardId), 'utf8') === before, true);

      // Design gate on the project that declares this system.
      writeFileSync(join(root, 'DESIGN.md'), '# Design\n');
      check(seed, 'direction applied', applyDesignDirection(join(root, 'DESIGN.md'), systemId).ok, true);
      writeFileSync(join(root, 'index.html'), '<h1>Title</h1>\n');
      check(seed, 'design gate', runDesignGate({ projectDir: root }).verdict, 'pass');
    }
    ctx.recorder.event('design.one-token.observed', { seeds, systems: picked, checks, failed: failures.length });
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
