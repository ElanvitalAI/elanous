import { strict as assert } from 'node:assert';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { headSceneTools } from '../../../kit/gate-desk/scene-tool-routing.js';
import { builderSetup, checkImage } from '../../../../scripts/dr/golden-worker.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { judgeReadiness, loadReadinessPolicy, parseProbe, probeScript, sceneToolInventory } from '../../../kit/host-readiness/index.js';
import { declaredToolsMissing } from '../scene-tools.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-TOOL-ROUTED-BEFORE-RUN-REST-C1',
  title: 'Readiness inventories scene executables',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const fixture = mkdtempSync(join(ctx.universeRoot, 'c1-fixture-'));
    try {
    const root = join(fixture, 'worlds');
    const bin = join(fixture, 'bin');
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
    const missing = checkImage('tool_typst=missing\ntool_pwsh=missing\n', 1, '0.4.29', 1000);
    assert.equal(missing.failed.includes('scene tool: typst'), true, `missing typst refuses the image: expected true, observed ${missing.failed.includes('scene tool: typst')}`);
    assert.equal(missing.failed.includes('scene tool: pwsh'), true, 'missing pwsh refuses the image');
    const unknown = checkImage('', 1, '0.4.29', 1000);
    assert.equal(unknown.failed.includes('scene tool: typst'), true, 'unread typst refuses the image');
    assert.equal(unknown.failed.includes('scene tool: pwsh'), true, 'unread pwsh refuses the image');
    const present = checkImage('tool_typst=ok\ntool_pwsh=ok\n', 1, '0.4.29', 1000);
    assert.equal(present.failed.includes('scene tool: typst'), false, 'present typst is accepted');
    assert.equal(present.failed.includes('scene tool: pwsh'), false, 'present pwsh is accepted');
    const setup = builderSetup();
    assert.equal(setup.includes('sudo -n tar -xzf "$T/pwsh.tgz" -C /opt/pwsh'), true, 'builder installs pwsh');
    assert.equal(setup.includes('sudo -n install -m 755 "$T/typst-x86_64-unknown-linux-musl/typst" /usr/local/bin/typst'), true, 'builder installs typst');
    assert.equal(setup.includes('pwsh -NoLogo -NoProfile -Command exit; typst --version'), true, 'builder checks both tools');
    const repo = join(fixture, 'c1-scene-routing-repo');
    const dir = join(repo, 'src/ux-sim/worlds/packs/example');
    mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(['git', '-C', repo, ...args], { env: { ...process.env, GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' } });
      assert.equal(r.exitCode, 0, `git ${args[0]}: ${r.stderr.toString()}`);
      return r.stdout.toString().trim();
    };
    git('init', '-q');
    writeFileSync(join(dir, 'example.yaml'), 'schema: 1\nworld: example\nscenarios:\n  - id: EXAMPLE\n    module: src/ux-sim/sim-world/example/example.ts\n    tools: [typst, pwsh]\n');
    git('add', '.'); git('commit', '-qm', 'tools'); const head = git('rev-parse', 'HEAD');
    writeFileSync(join(dir, 'example.yaml'), 'schema: 1\nworld: example\nscenarios:\n  - id: EXAMPLE\n    module: src/ux-sim/sim-world/example/example.ts\n    tools: [typst]\n');
    git('add', '.'); git('commit', '-qm', 'changed tools');
    const now = 1700000000000, kinds = loadJobKinds(), store = fileDeskStore(join(fixture, 'c1-routing-desk'), () => now);
    submit(store, kinds, { kind: 'sim-scene', by: 'sim', params: { world: 'example', scene: 'EXAMPLE', pr: '1', head } }, now);
    const started: string[] = [];
    const deps = { nowMs: now, runnerHost: 'hq', sceneTools: headSceneTools(repo), alive: () => true, kill: () => {}, launch: (j: { host?: string }) => { started.push(j.host ?? ''); return 123; } };
    const incomplete = { host: 'no-pwsh', free: 8, tags: ['capability:userns'], toolchain: { typst: true, pwsh: false } };
    const full = { host: 'complete', free: 4, tags: ['capability:userns'], toolchain: { typst: true, pwsh: true } };
    const refused = dispatchOnce(store, kinds, { ...deps, room: () => [incomplete] });
    assert.deepEqual(started, [], `missing tool never starts a run: expected [], observed ${JSON.stringify(started)}`);
    assert.equal(refused.waiting?.[0]?.why.includes('missing tool: pwsh'), true, 'the head-specific missing tool is named');
    const routed = dispatchOnce(store, kinds, { ...deps, room: () => [incomplete, full] });
    assert.deepEqual(routed.launched.map(j => j.host), ['complete'], 'only the host with every declared tool is selected');
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  },
}];
