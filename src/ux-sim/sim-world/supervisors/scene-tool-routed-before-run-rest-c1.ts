import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { judgeReadiness, loadReadinessPolicy, parseProbe, probeScript, sceneToolInventory } from '../../../kit/host-readiness/index.js';
import { declaredToolsMissing } from '../scene-tools.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-TOOL-ROUTED-BEFORE-RUN-REST-C1',
  title: 'Readiness inventories scene executables',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'worlds');
    const bin = join(ctx.universeRoot, 'bin');
    mkdirSync(bin, { recursive: true });
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'sim-world-tools.yaml'), 'schema: 1\nworld: tools\nscenarios:\n  - { id: ONE, module: src/ux-sim/sim-world/tools/one.ts, tools: [typst, custom-tool] }\n  - { id: TWO, module: src/ux-sim/sim-world/tools/two.ts, tools: [pwsh, typst] }\n');
    writeFileSync(join(bin, 'typst'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const inventory = sceneToolInventory(root).tools;
    const policy = { ...loadReadinessPolicy(), toolchainBinaries: inventory };
    const line = probeScript(policy).split('\n').find(s => s.startsWith('for tool in custom-tool '))!;
    const probe = spawnSync('/bin/sh', ['-c', line], { env: { ...process.env, PATH: bin }, encoding: 'utf8' });
    const facts = judgeReadiness(parseProbe(probe.stdout), policy, 0, 0).toolchain;
    const liveTools = loadReadinessPolicy().toolchainBinaries;
    const actual = { wired: ['typst', 'pwsh', 'zstd'].map(t => liveTools.includes(t)), inventory, rc: probe.status, tools: facts?.tools, prior: declaredToolsMissing(['typst', 'pwsh'], t => t === 'typst' ? '/bin/typst' : null) };
    ctx.recorder.event('scene-tool-inventory', actual);
    const expected = { wired: [true, true, true], inventory: ['custom-tool', 'pwsh', 'typst'], rc: 0, tools: { 'custom-tool': false, pwsh: false, typst: true }, prior: 'tool missing: pwsh' };
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  },
}];
