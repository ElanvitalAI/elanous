import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { judgeReadiness, loadReadinessPolicy, parseProbe, probeScript, sceneToolInventory } from '../../../kit/host-readiness/index.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { declaredToolsMissing } from '../scene-tools.js';
import type { SimWorldScenario } from '../types.js';

const BOOM = 'SCENE-TOOL-ROUTED-BEFORE-RUN-REST-E1-IMPORTED';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-TOOL-ROUTED-BEFORE-RUN-REST-E1',
  title: 'A missing declared tool is answered before the scene module loads',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'routed');
    const inventoryRoot = join(ctx.universeRoot, 'inventory');
    const bin = join(ctx.universeRoot, 'bin');
    const runDir = join(ctx.universeRoot, 'run');
    mkdirSync(join(root, 'expect', 'tools'), { recursive: true });
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(root, 'packs', 'tools'), { recursive: true });
    const absentRel = 'src/ux-sim/sim-world/supervisors/scene-tool-routed-before-run-rest-e1-absent.ts';
    const presentRel = 'src/ux-sim/sim-world/supervisors/scene-tool-routed-before-run-rest-e1-present.ts';
    mkdirSync(join(root, 'src/ux-sim/sim-world/supervisors'), { recursive: true });
    writeFileSync(join(root, 'packs', 'tools', 'missing.yaml'), [
      'schema: 1',
      'world: tools',
      'scenarios:',
      `  - { id: NEEDS-ABSENT, module: "${absentRel}", tools: [elanous-scene-tool-absent] }`,
      `  - { id: HAS-PRESENT, module: "${presentRel}", tools: [sh] }`,
      '',
    ].join('\n'));
    mkdirSync(inventoryRoot, { recursive: true });
    writeFileSync(join(inventoryRoot, 'sim-world-tools.yaml'), [
      'schema: 1',
      'world: tools',
      'scenarios:',
      '  - { id: ONE, module: src/ux-sim/sim-world/tools/one.ts, tools: [typst, custom-tool] }',
      '  - { id: TWO, module: src/ux-sim/sim-world/tools/two.ts, tools: [pwsh, typst] }',
      '',
    ].join('\n'));
    writeFileSync(join(root, 'expect', 'tools', 'missing.json'), JSON.stringify({ schema: 1, entries: {} }));
    writeFileSync(join(bin, 'typst'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

    const absentFile = join(root, absentRel);
    const presentFile = join(root, presentRel);
    writeFileSync(absentFile, `throw new Error(${JSON.stringify(BOOM)});\n`);
    writeFileSync(presentFile, [
      'export const simWorldScenarios = [{',
      "  id: 'HAS-PRESENT', title: 'present tool',",
      '  async run() { return { ok: true }; },',
      '}];',
      '',
    ].join('\n'));
    try {
    const inventory = sceneToolInventory(inventoryRoot).tools;
    const policy = { ...loadReadinessPolicy(), toolchainBinaries: inventory };
    const line = probeScript(policy).split('\n').find(s => s.startsWith('for tool in custom-tool '))!;
    const probe = spawnSync('/bin/sh', ['-c', line], { env: { ...process.env, PATH: bin }, encoding: 'utf8' });
    const facts = judgeReadiness(parseProbe(probe.stdout), policy, 0, 0).toolchain;
    const liveTools = loadReadinessPolicy().toolchainBinaries;
    const prior = declaredToolsMissing(['typst', 'pwsh'], t => t === 'typst' ? '/bin/typst' : null);
    const which = (tool: string) => tool === 'sh' ? '/bin/sh' : null;
    const routed = await runSimWorldPackInProcess({
      world: 'tools', seed: 1, engine: 'legacy', only: null, runDir, packRoot: root, sourceRoot: root,
      expectFile: join(root, 'expect', 'tools', 'missing.json'), expectBaseFile: null,
    }, undefined);
    const absentRow = routed.rows.find(row => row.scenario === 'NEEDS-ABSENT');
    const presentRow = routed.rows.find(row => row.scenario === 'HAS-PRESENT');
    const actual = {
      wired: ['typst', 'pwsh', 'zstd'].map(t => liveTools.includes(t)),
      inventory, rc: probe.status, tools: facts?.tools, prior,
      before: routed.events.filter(event => event.kind === 'tool-missing-before-run' && event.detail.startsWith('NEEDS-ABSENT')).map(event => event.detail),
      loaded: routed.events.some(event => event.kind === 'module-load-failed' && event.detail.includes(BOOM)),
      absent: absentRow ? { actual: absentRow.actual, diff: absentRow.diffFirstLine } : null,
      present: presentRow ? presentRow.actual : null,
      declared: declaredToolsMissing(['elanous-scene-tool-absent'], which),
    };
    ctx.recorder.event('scene-tool-routed-before-run', actual);
    const expected = {
      wired: [true, true, true],
      inventory: ['custom-tool', 'pwsh', 'typst'],
      rc: 0,
      tools: { 'custom-tool': false, pwsh: false, typst: true },
      prior: 'tool missing: pwsh',
      before: ['NEEDS-ABSENT: tool missing: elanous-scene-tool-absent'],
      loaded: false,
      absent: { actual: 'infra-error', diff: 'tool missing: elanous-scene-tool-absent' },
      present: 'pass',
      declared: 'tool missing: elanous-scene-tool-absent',
    };
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
    } finally {
      rmSync(absentFile, { force: true });
      rmSync(presentFile, { force: true });
    }
  },
}];
