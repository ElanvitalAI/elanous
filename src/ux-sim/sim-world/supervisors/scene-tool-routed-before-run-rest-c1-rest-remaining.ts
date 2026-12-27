import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { headSceneTools } from '../../../kit/gate-desk/scene-tool-routing.js';
import { builderSetup, checkImage } from '../../../../scripts/dr/golden-worker.js';
import { simWorldScenarios as prior } from './scene-tool-routed-before-run-rest-c1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-TOOL-ROUTED-BEFORE-RUN-REST-C1-REST-REMAINING',
  title: 'Golden image refuses missing scene tools',
  async run(ctx) {
    const previous = await prior[0]!.run(ctx);
    assert.equal(previous.ok, true, 'the existing readiness inventory remains green');
    const missing = checkImage('tool_typst=missing\ntool_pwsh=missing\n', 1, '0.4.29', 1000);
    assert.equal(missing.failed.includes('scene tool: typst'), true, 'missing typst refuses the image');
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
    const repo = join(ctx.universeRoot, 'scene-routing-repo');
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
    const now = 1700000000000, kinds = loadJobKinds(), store = fileDeskStore(join(ctx.universeRoot, 'routing-desk'), () => now);
    submit(store, kinds, { kind: 'sim-scene', by: 'sim', params: { world: 'example', scene: 'EXAMPLE', pr: '1', head } }, now);
    const started: string[] = [];
    const deps = { nowMs: now, runnerHost: 'hq', sceneTools: headSceneTools(repo), alive: () => true, kill: () => {}, launch: (j: { host?: string }) => { started.push(j.host ?? ''); return 123; } };
    const incomplete = { host: 'no-pwsh', free: 8, tags: ['capability:userns'], toolchain: { typst: true, pwsh: false } };
    const full = { host: 'complete', free: 4, tags: ['capability:userns'], toolchain: { typst: true, pwsh: true } };
    const refused = dispatchOnce(store, kinds, { ...deps, room: () => [incomplete] });
    assert.deepEqual(started, [], 'missing tool never starts a run');
    assert.equal(refused.waiting?.[0]?.why.includes('missing tool: pwsh'), true, 'the head-specific missing tool is named');
    const routed = dispatchOnce(store, kinds, { ...deps, room: () => [incomplete, full] });
    assert.deepEqual(routed.launched.map(j => j.host), ['complete'], 'only the host with every declared tool is selected');
    const c1 = { inventory: previous.ok, started, missingNamed: refused.waiting?.[0]?.why.includes('missing tool: pwsh'), hosts: routed.launched.map(j => j.host), pwsh: setup.includes('sudo -n tar -xzf "$T/pwsh.tgz" -C /opt/pwsh'), typst: setup.includes('sudo -n install -m 755 "$T/typst-x86_64-unknown-linux-musl/typst" /usr/local/bin/typst') };
    assert.deepEqual(c1, { inventory: true, started: ['complete'], missingNamed: true, hosts: ['complete'], pwsh: true, typst: true }, 'C1 inventory, refusal, routing and provisioning');
    ctx.recorder.event('golden-scene-tools', { missing: ['typst', 'pwsh'], verified: true });
    return { ok: true };
  },
}];
